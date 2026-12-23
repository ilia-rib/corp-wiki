import { audit } from '../audit.mjs';
import { revokeUserSessions } from '../auth.mjs';
import { getDb, tx } from '../db.mjs';
import {
  buildUnitIndex,
  canCreateUser,
  canManageUser,
  descendantIds,
  listUnits,
} from '../permissions.mjs';
import { generateTempPassword, hashPassword, validatePassword } from '../security.mjs';
import { register } from '../router.mjs';
import { sendJson } from '../api.mjs';
import {
  HttpError,
  normalizeLogin,
  nowIso,
  publicUser,
  stringField,
  toInt,
} from '../util.mjs';
import { ROLE_LABELS } from '../security.mjs';

function validateEmail(value) {
  const email = stringField(value ?? '', { field: 'Email', max: 160 });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'VALIDATION_ERROR', 'Некорректный email');
  return email;
}

function createOptionsFor(actor, index) {
  const db = getDb();
  const units = listUnits();
  const options = [];
  for (const unit of units) {
    if (canCreateUser(actor, 'employee', unit.id, index)) {
      options.push({ role: 'employee', unit_id: unit.id, unit_name: unit.name, label: `${ROLE_LABELS.employee} · ${unit.name}` });
    }
    if (canCreateUser(actor, 'manager', unit.id, index) && !unit.head_user_id) {
      options.push({ role: 'manager', unit_id: unit.id, unit_name: unit.name, label: `${ROLE_LABELS.manager} · ${unit.name}` });
    }
  }
  if (actor.role === 'admin') {
    options.push({ role: 'admin', unit_id: null, unit_name: null, label: `${ROLE_LABELS.admin} · без подразделения` });
  }
  return options;
}

function userRowFor(actor, row, index, users, rolesHeadMap) {
  const unit = row.unit_id ? index.byId.get(row.unit_id) : null;
  const headedUnitId = rolesHeadMap.get(row.id) ?? null;
  const headedUnit = headedUnitId ? index.byId.get(headedUnitId) : null;
  const target = { ...row };
  return {
    ...publicUser(row),
    locked_until: row.locked_until ?? null,
    failed_attempts: row.failed_attempts ?? 0,
    password_changed_at: row.password_changed_at ?? null,
    unit_id: row.unit_id ?? null,
    unit_name: unit?.name ?? null,
    headed_unit_id: headedUnitId,
    headed_unit_name: headedUnit?.name ?? null,
    is_self: actor.id === row.id,
    can_manage: canManageUser(actor, target, index),
    can_reset_2fa: actor.role === 'admin' && actor.id !== row.id && Boolean(row.totp_enabled),
  };
}

register('GET', '/api/users', async (ctx) => {
  if (!['admin', 'manager'].includes(ctx.user.role)) {
    throw new HttpError(403, 'FORBIDDEN', 'Раздел пользователей доступен администраторам и руководителям');
  }
  const db = getDb();
  const index = buildUnitIndex(listUnits());
  const allUsers = db.prepare('SELECT * FROM users').all();
  const headRows = db.prepare('SELECT id, head_user_id FROM units WHERE head_user_id IS NOT NULL').all();
  const rolesHeadMap = new Map(headRows.map((u) => [u.head_user_id, u.id]));
  let scoped;
  if (ctx.user.role === 'admin') {
    scoped = allUsers;
  } else {
    const ids = descendantIds(ctx.user.unit_id, index);
    scoped = allUsers.filter((u) => u.role !== 'admin' && u.unit_id && ids.has(u.unit_id));
  }
  const items = scoped
    .map((u) => userRowFor(ctx.user, u, index, allUsers, rolesHeadMap))
    .sort((a, b) => a.full_name.localeCompare(b.full_name, 'ru'));
  sendJson(ctx.res, 200, {
    items,
    capabilities: {
      create: createOptionsFor(ctx.user, index),
      can_edit_roles: ctx.user.role === 'admin',
      scope_unit_id: ctx.user.role === 'manager' ? ctx.user.unit_id : null,
    },
  });
});

register('POST', '/api/users', async (ctx) => {
  if (!['admin', 'manager'].includes(ctx.user.role)) {
    throw new HttpError(403, 'FORBIDDEN', 'Создавать пользователей могут только администраторы и руководители');
  }
  const db = getDb();
  const index = buildUnitIndex(listUnits());
  const login = normalizeLogin(ctx.body.login);
  const fullName = stringField(ctx.body.full_name, { field: 'ФИО', required: true, min: 2, max: 120 });
  const title = stringField(ctx.body.title ?? '', { field: 'Должность', max: 120 });
  const email = validateEmail(ctx.body.email);
  const role = String(ctx.body.role ?? 'employee');
  const allowedRoles = ctx.user.role === 'admin' ? ['employee', 'manager', 'admin'] : ['employee', 'manager'];
  if (!allowedRoles.includes(role)) {
    throw new HttpError(400, 'VALIDATION_ERROR', ctx.user.role === 'admin'
      ? 'Некорректная роль пользователя'
      : 'Руководитель может создавать только сотрудников и руководителей подчинённых подразделений');
  }
  const unitId = role === 'admin' ? null : toInt(ctx.body.unit_id);
  if (role !== 'admin' && (!unitId || !index.byId.has(unitId))) throw new HttpError(400, 'VALIDATION_ERROR', 'Выберите подразделение');
  if (!canCreateUser(ctx.user, role, unitId, index)) {
    throw new HttpError(403, 'FORBIDDEN', 'Недостаточно прав для создания пользователя с этой ролью в выбранном подразделении');
  }
  const unit = unitId ? index.byId.get(unitId) : null;
  if (role === 'manager' && unit?.head_user_id) {
    throw new HttpError(409, 'UNIT_HAS_HEAD', 'В выбранном подразделении уже есть руководитель. Сначала снимите или переведите текущего руководителя');
  }
  const existing = db.prepare('SELECT id FROM users WHERE login = ? COLLATE NOCASE').get(login);
  if (existing) throw new HttpError(409, 'LOGIN_TAKEN', `Логин «${login}» уже занят`);
  let password = typeof ctx.body.password === 'string' && ctx.body.password.length > 0
    ? ctx.body.password
    : generateTempPassword(role);
  const generated = !(typeof ctx.body.password === 'string' && ctx.body.password.length > 0);
  validatePassword(password, role, { login, fullName });
  const hash = await hashPassword(password);
  const now = nowIso();
  let newId;
  try {
    tx(() => {
      const res = db
        .prepare(
          `INSERT INTO users (login, full_name, title, email, role, unit_id, password_hash, must_change_password,
                              is_active, password_changed_at, created_at, updated_at, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?)`
        )
        .run(login, fullName, title, email, role, unitId, hash, now, now, now, ctx.user.id);
      newId = Number(res.lastInsertRowid);
      if (role === 'manager') {
        db.prepare('UPDATE units SET head_user_id = ?, updated_at = ? WHERE id = ?').run(newId, now, unitId);
      }
    });
  } catch (err) {
    if (/UNIQUE constraint failed: users.login/i.test(String(err.message))) {
      throw new HttpError(409, 'LOGIN_TAKEN', `Логин «${login}» уже занят`);
    }
    throw err;
  }
  audit({
    actor: ctx.user,
    action: 'user.created',
    category: 'users',
    entityType: 'user',
    entityId: newId,
    message: `Создан пользователь «${fullName}» (${ROLE_LABELS[role]}${unit ? `, ${unit.name}` : ''})`,
    metadata: { login, role, unitId, generatedPassword: generated, mustChangePassword: true },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  const created = db.prepare('SELECT * FROM users WHERE id = ?').get(newId);
  sendJson(ctx.res, 201, {
    item: publicUser(created),
    temporaryPassword: password,
    generated,
    must_change_password: true,
  });
});

register('PATCH', '/api/users/:id', async (ctx) => {
  const id = toInt(ctx.params.id);
  const db = getDb();
  const target = id ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) : null;
  if (!target) throw new HttpError(404, 'NOT_FOUND', 'Пользователь не найден');
  const index = buildUnitIndex(listUnits());
  if (target.id === ctx.user.id) {
    throw new HttpError(403, 'FORBIDDEN', 'Свой профиль редактируется в разделе «Настройки»');
  }
  if (!canManageUser(ctx.user, target, index)) {
    throw new HttpError(403, 'FORBIDDEN', 'Недостаточно прав для изменения этого пользователя');
  }
  const isAdmin = ctx.user.role === 'admin';
  const body = ctx.body;
  let fullName = target.full_name;
  let title = target.title;
  let email = target.email;
  let login = target.login;
  let role = target.role;
  let unitId = target.unit_id;
  let isActive = Boolean(target.is_active);

  if (body.full_name !== undefined) fullName = stringField(body.full_name, { field: 'ФИО', required: true, min: 2, max: 120 });
  if (body.title !== undefined) title = stringField(body.title ?? '', { field: 'Должность', max: 120 });
  if (body.email !== undefined) email = validateEmail(body.email);
  if (body.login !== undefined && body.login !== target.login) {
    if (!isAdmin) throw new HttpError(403, 'FORBIDDEN', 'Изменять логин может только администратор');
    login = normalizeLogin(body.login);
    const clash = db.prepare('SELECT id FROM users WHERE login = ? COLLATE NOCASE AND id != ?').get(login, target.id);
    if (clash) throw new HttpError(409, 'LOGIN_TAKEN', `Логин «${login}» уже занят`);
  }
  if (body.role !== undefined && body.role !== target.role) {
    if (!isAdmin) throw new HttpError(403, 'FORBIDDEN', 'Изменять роль может только администратор');
    if (!['admin', 'manager', 'employee'].includes(body.role)) throw new HttpError(400, 'VALIDATION_ERROR', 'Некорректная роль');
    role = body.role;
  }
  if (body.unit_id !== undefined) {
    const rawUnit = body.unit_id === null || body.unit_id === '' ? null : toInt(body.unit_id);
    if (rawUnit !== target.unit_id) {
      if (!isAdmin) throw new HttpError(403, 'FORBIDDEN', 'Переводить пользователя в другое подразделение может только администратор');
      unitId = rawUnit;
    }
  }
  if (body.is_active !== undefined) {
    if (typeof body.is_active !== 'boolean') throw new HttpError(400, 'VALIDATION_ERROR', 'is_active: ожидается true или false');
    isActive = body.is_active;
  }

  if (role === 'admin') {
    unitId = null;
  } else {
    if (!unitId || !index.byId.has(unitId)) throw new HttpError(400, 'VALIDATION_ERROR', 'Для этой роли необходимо выбрать подразделение');
  }
  const activeAdmins = Number(db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND is_active = 1").get().n);
  if (target.role === 'admin' && target.is_active && (role !== 'admin' || !isActive) && activeAdmins <= 1) {
    throw new HttpError(409, 'LAST_ADMIN', 'Нельзя отключить или понизить последнего активного администратора');
  }
  if (role === 'manager' && isActive && unitId !== null) {
    const targetUnit = index.byId.get(unitId);
    if (targetUnit.head_user_id && targetUnit.head_user_id !== target.id) {
      throw new HttpError(409, 'UNIT_HAS_HEAD', 'В выбранном подразделении уже есть руководитель');
    }
  }
  const now = nowIso();
  const changes = [];
  if (fullName !== target.full_name) changes.push('full_name');
  if (title !== target.title) changes.push('title');
  if (email !== target.email) changes.push('email');
  if (login !== target.login) changes.push('login');
  if (role !== target.role) changes.push('role');
  if (unitId !== target.unit_id) changes.push('unit_id');
  if (isActive !== Boolean(target.is_active)) changes.push('is_active');
  const roleOrUnitChanged = role !== target.role || unitId !== target.unit_id;

  try {
    tx(() => {
      if (role === 'manager' && isActive && unitId !== null) {
        // Пользователь возглавляет выбранное подразделение; прежние места руководства освобождаем.
        db.prepare('UPDATE units SET head_user_id = NULL, updated_at = ? WHERE head_user_id = ? AND id != ?').run(now, target.id, unitId);
        db.prepare('UPDATE units SET head_user_id = ?, updated_at = ? WHERE id = ?').run(target.id, now, unitId);
      } else {
        db.prepare('UPDATE units SET head_user_id = NULL, updated_at = ? WHERE head_user_id = ?').run(now, target.id);
      }
      db.prepare(
        `UPDATE users SET login = ?, full_name = ?, title = ?, email = ?, role = ?, unit_id = ?, is_active = ?, updated_at = ? WHERE id = ?`
      ).run(login, fullName, title, email, role, unitId, isActive ? 1 : 0, now, target.id);
    });
  } catch (err) {
    if (/UNIQUE constraint failed: users.login/i.test(String(err.message))) {
      throw new HttpError(409, 'LOGIN_TAKEN', `Логин «${login}» уже занят`);
    }
    throw err;
  }
  if (!isActive || roleOrUnitChanged) revokeUserSessions(target.id);
  audit({
    actor: ctx.user,
    action: isActive === Boolean(target.is_active) ? 'user.updated' : isActive ? 'user.activated' : 'user.deactivated',
    category: 'users',
    severity: isActive === Boolean(target.is_active) ? 'info' : 'warn',
    entityType: 'user',
    entityId: target.id,
    message: `Изменён пользователь «${fullName}»`,
    metadata: {
      login,
      changed: changes,
      previousRole: target.role,
      role,
      previousUnitId: target.unit_id,
      unitId,
      isActive,
      sessionsRevoked: !isActive || roleOrUnitChanged,
    },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(target.id);
  sendJson(ctx.res, 200, { user: publicUser(updated), sessions_revoked: !isActive || roleOrUnitChanged });
});

register('POST', '/api/users/:id/reset-password', async (ctx) => {
  const id = toInt(ctx.params.id);
  const db = getDb();
  const target = id ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) : null;
  if (!target) throw new HttpError(404, 'NOT_FOUND', 'Пользователь не найден');
  const index = buildUnitIndex(listUnits());
  if (target.id === ctx.user.id) throw new HttpError(400, 'USE_PASSWORD_CHANGE', 'Для смены собственного пароля используйте раздел «Настройки»');
  if (!canManageUser(ctx.user, target, index)) throw new HttpError(403, 'FORBIDDEN', 'Недостаточно прав для сброса пароля этого пользователя');
  const password = generateTempPassword(target.role);
  const hash = await hashPassword(password);
  const now = nowIso();
  db.prepare(
    `UPDATE users SET password_hash = ?, must_change_password = 1, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?`
  ).run(hash, now, target.id);
  revokeUserSessions(target.id);
  audit({
    actor: ctx.user,
    action: 'user.password_reset',
    category: 'users',
    severity: 'security',
    entityType: 'user',
    entityId: target.id,
    message: `Сброшен пароль пользователя «${target.full_name}»; все его сессии завершены`,
    metadata: { login: target.login, mustChangePassword: true },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  sendJson(ctx.res, 200, { temporaryPassword: password, must_change_password: true, sessions_revoked: true });
});

register('POST', '/api/users/:id/reset-2fa', async (ctx) => {
  if (ctx.user.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'Сбросить двухфакторную аутентификацию может только администратор');
  const id = toInt(ctx.params.id);
  const db = getDb();
  const target = id ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) : null;
  if (!target) throw new HttpError(404, 'NOT_FOUND', 'Пользователь не найден');
  if (target.id === ctx.user.id) throw new HttpError(400, 'FORBIDDEN', 'Нельзя сбросить 2FA самому себе через этот метод');
  db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL, updated_at = ? WHERE id = ?').run(nowIso(), target.id);
  revokeUserSessions(target.id);
  audit({
    actor: ctx.user,
    action: 'user.2fa_reset',
    category: 'users',
    severity: 'security',
    entityType: 'user',
    entityId: target.id,
    message: `Сброшена двухфакторная аутентификация пользователя «${target.full_name}»`,
    metadata: { login: target.login },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  sendJson(ctx.res, 200, { ok: true, totp_enabled: false });
});

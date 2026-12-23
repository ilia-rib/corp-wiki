import { audit } from '../audit.mjs';
import { getDb, tx } from '../db.mjs';
import {
  breadcrumbsFor,
  buildUnitIndex,
  canRenameUnit,
  descendantIds,
  getUnit,
  isAncestor,
  listUnits,
  wouldCreateCycle,
} from '../permissions.mjs';
import { getNavData, getNotifications, markAllRead } from '../nav.mjs';
import { UNIT_TYPES } from '../security.mjs';
import { register } from '../router.mjs';
import { sendJson } from '../api.mjs';
import { HttpError, nowIso, publicUserBrief, stringField, toInt } from '../util.mjs';

export function enrichUnits(actor) {
  const db = getDb();
  const units = listUnits();
  const index = buildUnitIndex(units);
  const users = db.prepare('SELECT * FROM users').all();
  const userById = new Map(users.map((u) => [u.id, u]));
  const articleRows = db.prepare('SELECT unit_id, status, COUNT(*) AS n FROM articles GROUP BY unit_id, status').all();
  const articleCounts = new Map();
  for (const row of articleRows) articleCounts.set(row.unit_id, (articleCounts.get(row.unit_id) ?? 0) + Number(row.n));
  const userCounts = new Map();
  for (const user of users) {
    if (user.unit_id) userCounts.set(user.unit_id, (userCounts.get(user.unit_id) ?? 0) + 1);
  }
  const childCounts = new Map();
  for (const u of units) if (u.parent_id) childCounts.set(u.parent_id, (childCounts.get(u.parent_id) ?? 0) + 1);

  return units.map((u) => {
    const head = u.head_user_id ? userById.get(u.head_user_id) : null;
    const canEdit = actor.role === 'admin' || canRenameUnit(actor, u.id, index);
    const canDelete =
      actor.role === 'admin' &&
      !(childCounts.get(u.id) > 0) &&
      !(userCounts.get(u.id) > 0) &&
      !(articleCounts.get(u.id) > 0) &&
      !u.head_user_id;
    return {
      id: u.id,
      name: u.name,
      type: u.type,
      type_label: UNIT_TYPES[u.type] ?? u.type,
      description: u.description,
      parent_id: u.parent_id,
      sort_order: u.sort_order,
      head_user_id: u.head_user_id,
      head: head ? publicUserBrief(head) : null,
      breadcrumbs: breadcrumbsFor(u.id, index),
      user_count: userCounts.get(u.id) ?? 0,
      child_count: childCounts.get(u.id) ?? 0,
      article_count: articleCounts.get(u.id) ?? 0,
      can_edit: canEdit,
      can_rename: canEdit,
      can_delete: canDelete,
      created_at: u.created_at,
      updated_at: u.updated_at,
    };
  });
}

function validateUnitType(value) {
  const type = String(value ?? 'division');
  if (!Object.hasOwn(UNIT_TYPES, type)) throw new HttpError(400, 'VALIDATION_ERROR', 'Некорректный тип подразделения');
  return type;
}

register('GET', '/api/nav', async (ctx) => {
  sendJson(ctx.res, 200, getNavData(ctx.user));
});

register('GET', '/api/directory', async (ctx) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT u.id, u.full_name, u.login, u.role, u.title, u.unit_id, un.name AS unit_name
       FROM users u LEFT JOIN units un ON un.id = u.unit_id
       WHERE u.is_active = 1 ORDER BY u.full_name COLLATE NOCASE`
    )
    .all();
  sendJson(ctx.res, 200, {
    items: rows.map((r) => ({
      id: r.id,
      full_name: r.full_name,
      login: r.login,
      role: r.role,
      title: r.title,
      unit_id: r.unit_id,
      unit_name: r.unit_name,
    })),
  });
});

register('GET', '/api/notifications', async (ctx) => {
  const limit = Math.min(100, Math.max(1, toInt(ctx.url.searchParams.get('limit'), 30) ?? 30));
  sendJson(ctx.res, 200, getNotifications(ctx.user, limit));
});

register('POST', '/api/notifications/read-all', async (ctx) => {
  const rawUnit = ctx.body.unit_id;
  let unitId = null;
  if (rawUnit !== undefined && rawUnit !== null && rawUnit !== '') {
    unitId = toInt(rawUnit);
    if (!unitId) throw new HttpError(400, 'VALIDATION_ERROR', 'Некорректное подразделение');
  }
  const marked = markAllRead(ctx.user, unitId);
  audit({
    actor: ctx.user,
    action: 'notifications.read_all',
    category: 'notifications',
    entityType: 'unit',
    entityId: unitId,
    message: unitId ? `Отмечены прочитанными все новые статьи в подразделении #${unitId}` : 'Отмечены прочитанными все новые статьи',
    metadata: { unitId, marked },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  sendJson(ctx.res, 200, { ok: true, marked });
});

register('GET', '/api/units', async (ctx) => {
  const items = enrichUnits(ctx.user);
  let managers = [];
  if (ctx.user.role === 'admin') {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT u.id, u.full_name, u.login, u.title, u.role, u.unit_id, un.name AS headed_unit_name, un.id AS headed_unit_id
         FROM users u LEFT JOIN units un ON un.head_user_id = u.id
         WHERE u.role = 'manager' AND u.is_active = 1 ORDER BY u.full_name COLLATE NOCASE`
      )
      .all();
    managers = rows.map((r) => ({
      id: r.id,
      full_name: r.full_name,
      login: r.login,
      title: r.title,
      unit_id: r.headed_unit_id ?? null,
      headed_unit_name: r.headed_unit_name ?? null,
    }));
  }
  sendJson(ctx.res, 200, {
    items,
    managers,
    unit_types: Object.entries(UNIT_TYPES).map(([value, label]) => ({ value, label })),
    is_admin: ctx.user.role === 'admin',
  });
});

register('GET', '/api/units/:id', async (ctx) => {
  const id = toInt(ctx.params.id);
  const index = buildUnitIndex(listUnits());
  if (!id || !index.byId.has(id)) throw new HttpError(404, 'NOT_FOUND', 'Подразделение не найдено');
  const items = enrichUnits(ctx.user);
  const item = items.find((u) => u.id === id);
  sendJson(ctx.res, 200, {
    item,
    breadcrumbs: breadcrumbsFor(id, index),
    children: items.filter((u) => u.parent_id === id),
    parent_id: index.byId.get(id).parent_id,
  });
});

register('POST', '/api/units', async (ctx) => {
  if (ctx.user.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'Создавать подразделения может только администратор');
  const name = stringField(ctx.body.name, { field: 'Название', required: true, min: 2, max: 120 });
  const type = validateUnitType(ctx.body.type);
  const description = stringField(ctx.body.description ?? '', { field: 'Описание', max: 600 });
  const parentId = ctx.body.parent_id === null || ctx.body.parent_id === undefined || ctx.body.parent_id === ''
    ? null
    : toInt(ctx.body.parent_id);
  if (parentId !== null) {
    const parent = getUnit(parentId);
    if (!parent) throw new HttpError(400, 'VALIDATION_ERROR', 'Родительское подразделение не найдено');
  }
  const sortOrder = toInt(ctx.body.sort_order, 0) ?? 0;
  const now = nowIso();
  const res = getDb()
    .prepare(
      `INSERT INTO units (name, type, description, parent_id, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(name, type, description, parentId, sortOrder, now, now);
  const id = Number(res.lastInsertRowid);
  audit({
    actor: ctx.user,
    action: 'unit.created',
    category: 'structure',
    entityType: 'unit',
    entityId: id,
    message: `Создано подразделение «${name}» (${UNIT_TYPES[type]})`,
    metadata: { parentId, type },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  sendJson(ctx.res, 201, { item: enrichUnits(ctx.user).find((u) => u.id === id) });
});

function sameNullableInt(a, b) {
  const na = a === null || a === undefined || a === '' ? null : Number(a);
  const nb = b === null || b === undefined || b === '' ? null : Number(b);
  return na === nb;
}

register('PATCH', '/api/units/:id', async (ctx) => {
  const id = toInt(ctx.params.id);
  const unit = id ? getUnit(id) : null;
  if (!unit) throw new HttpError(404, 'NOT_FOUND', 'Подразделение не найдено');
  const index = buildUnitIndex(listUnits());
  const isAdmin = ctx.user.role === 'admin';
  if (!isAdmin && !canRenameUnit(ctx.user, unit.id, index)) {
    throw new HttpError(403, 'FORBIDDEN', 'Недостаточно прав для изменения этого подразделения');
  }
  const body = ctx.body;
  let name = unit.name;
  let description = unit.description;
  let type = unit.type;
  let parentId = unit.parent_id;
  let headUserId = unit.head_user_id;
  const wantsType = body.type !== undefined && body.type !== unit.type;
  const wantsParent = body.parent_id !== undefined && !sameNullableInt(body.parent_id, unit.parent_id);
  const wantsHead = body.head_user_id !== undefined && !sameNullableInt(body.head_user_id, unit.head_user_id);
  if (!isAdmin && (wantsType || wantsParent || wantsHead)) {
    throw new HttpError(403, 'FORBIDDEN', 'Изменять тип, вышестоящее подразделение и руководителя может только администратор');
  }
  if (body.name !== undefined) name = stringField(body.name, { field: 'Название', required: true, min: 2, max: 120 });
  if (body.description !== undefined) description = stringField(body.description ?? '', { field: 'Описание', max: 600 });
  if (isAdmin && body.type !== undefined) type = validateUnitType(body.type);
  if (isAdmin && body.parent_id !== undefined) {
    parentId = body.parent_id === null || body.parent_id === '' ? null : toInt(body.parent_id);
    if (parentId !== null) {
      if (!index.byId.has(parentId)) throw new HttpError(400, 'VALIDATION_ERROR', 'Родительское подразделение не найдено');
      if (wouldCreateCycle(unit.id, parentId, index)) {
        throw new HttpError(400, 'CYCLE', 'Нельзя переместить подразделение внутрь самого себя или своего подчинённого подразделения');
      }
    }
  }
  if (isAdmin && body.head_user_id !== undefined) {
    headUserId = body.head_user_id === null || body.head_user_id === '' ? null : toInt(body.head_user_id);
    if (headUserId !== null) {
      const target = getDb().prepare('SELECT * FROM users WHERE id = ?').get(headUserId);
      if (!target || !target.is_active) throw new HttpError(400, 'VALIDATION_ERROR', 'Пользователь не найден или отключён');
      if (target.role !== 'manager') {
        throw new HttpError(400, 'VALIDATION_ERROR', 'Назначить руководителем подразделения можно только пользователя с ролью «Руководитель». Создайте или повысьте пользователя в разделе «Пользователи»');
      }
    }
  }
  const db = getDb();
  const now = nowIso();
  tx(() => {
    if (headUserId !== unit.head_user_id) {
      if (unit.head_user_id && unit.head_user_id !== headUserId) {
        const oldHead = db.prepare('SELECT * FROM users WHERE id = ?').get(unit.head_user_id);
        if (oldHead && oldHead.role === 'manager') {
          db.prepare('UPDATE users SET unit_id = NULL, updated_at = ? WHERE id = ?').run(now, oldHead.id);
        }
      }
      if (headUserId) {
        const newHead = db.prepare('SELECT * FROM users WHERE id = ?').get(headUserId);
        // Если руководитель возглавлял другое подразделение — снимаем его оттуда.
        db.prepare('UPDATE units SET head_user_id = NULL, updated_at = ? WHERE head_user_id = ? AND id != ?').run(now, headUserId, unit.id);
        db.prepare('UPDATE users SET unit_id = ?, updated_at = ? WHERE id = ?').run(unit.id, now, headUserId);
      }
    }
    db.prepare(
      `UPDATE units SET name = ?, type = ?, description = ?, parent_id = ?, head_user_id = ?, updated_at = ? WHERE id = ?`
    ).run(name, type, description, parentId, headUserId, now, unit.id);
  });
  audit({
    actor: ctx.user,
    action: 'unit.updated',
    category: 'structure',
    severity: wantsParent ? 'warn' : 'info',
    entityType: 'unit',
    entityId: unit.id,
    message: `Изменено подразделение «${name}»`,
    metadata: {
      previousName: unit.name,
      name,
      fromParentId: unit.parent_id,
      toParentId: parentId,
      fromHeadId: unit.head_user_id,
      toHeadId: headUserId,
      type,
    },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  sendJson(ctx.res, 200, { item: enrichUnits(ctx.user).find((u) => u.id === unit.id) });
});

register('DELETE', '/api/units/:id', async (ctx) => {
  if (ctx.user.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'Удалять подразделения может только администратор');
  const id = toInt(ctx.params.id);
  const unit = id ? getUnit(id) : null;
  if (!unit) throw new HttpError(404, 'NOT_FOUND', 'Подразделение не найдено');
  const db = getDb();
  const children = Number(db.prepare('SELECT COUNT(*) AS n FROM units WHERE parent_id = ?').get(id).n);
  const users = Number(db.prepare('SELECT COUNT(*) AS n FROM users WHERE unit_id = ?').get(id).n);
  const articles = Number(db.prepare('SELECT COUNT(*) AS n FROM articles WHERE unit_id = ?').get(id).n);
  if (children || users || articles) {
    throw new HttpError(
      409,
      'UNIT_NOT_EMPTY',
      'Нельзя удалить подразделение, пока в нём есть вложенные подразделения, сотрудники или статьи. Переместите или удалите их сначала'
    );
  }
  const localTagCount = Number(db.prepare('SELECT COUNT(*) AS n FROM tags WHERE unit_id = ?').get(id).n);
  if (localTagCount > 0) db.prepare('DELETE FROM tags WHERE unit_id = ?').run(id);
  db.prepare('DELETE FROM units WHERE id = ?').run(id);
  audit({
    actor: ctx.user,
    action: 'unit.deleted',
    category: 'structure',
    severity: 'warn',
    entityType: 'unit',
    entityId: id,
    message: `Удалено подразделение «${unit.name}»`,
    metadata: { name: unit.name, type: unit.type, localTagsRemoved: localTagCount },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  sendJson(ctx.res, 200, { ok: true });
});

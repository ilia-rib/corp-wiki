import {
  createSession,
  clearSessionCookie,
  revokeUserSessions,
  setSessionCookie,
} from '../auth.mjs';
import { audit } from '../audit.mjs';
import { getDb } from '../db.mjs';
import {
  ROLE_LABELS,
  ROLE_SECURITY,
  SlidingWindowLimiter,
  generateTotpSecret,
  hashPassword,
  otpauthUri,
  passwordRequirements,
  validatePassword,
  verifyPassword,
  verifyTotp,
} from '../security.mjs';
import { HttpError, nowIso, publicUser, randomToken, sha256, stringField } from '../util.mjs';
import { register } from '../router.mjs';
import { sendJson } from '../api.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../config.mjs';

const ipLimiter = new SlidingWindowLimiter(200, 10 * 60 * 1000);
const pairLimiter = new SlidingWindowLimiter(12, 10 * 60 * 1000);
const challenges = new Map();

function pruneChallenges() {
  const now = Date.now();
  for (const [key, val] of challenges) {
    if (val.expiresAt < now) challenges.delete(key);
  }
}

export function securityInfo(user, session = null) {
  const cfg = ROLE_SECURITY[user.role];
  return {
    role_label: ROLE_LABELS[user.role],
    totp_enabled: Boolean(user.totp_enabled),
    password_requirements: passwordRequirements(user.role),
    session: session
      ? {
          idle_minutes: cfg.idleMinutes,
          absolute_minutes: cfg.absoluteMinutes,
          expires_at: session.expires_at,
        }
      : {
          idle_minutes: cfg.idleMinutes,
          absolute_minutes: cfg.absoluteMinutes,
        },
    allow_remember: Boolean(cfg.allowRemember),
  };
}

function authResponse(user, session) {
  return {
    user: publicUser(user),
    csrfToken: session.csrf,
    mustChangePassword: Boolean(user.must_change_password),
    security: securityInfo(user, session),
  };
}

function finalizeLogin(ctx, user, { remember = false } = {}) {
  const db = getDb();
  const now = nowIso();
  db.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = ?, updated_at = ? WHERE id = ?').run(now, now, user.id);
  const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
  const session = createSession(fresh, {
    ip: ctx.ip,
    userAgent: String(ctx.req.headers['user-agent'] ?? ''),
    remember,
  });
  setSessionCookie(ctx.req, ctx.res, session.raw, {
    remember: session.remember,
    maxAgeSeconds: sessionPolicyFor(fresh.role).absoluteMinutes * 60,
  });
  pairLimiter.reset(`${ctx.ip}|${fresh.login}`);
  audit({
    actor: fresh,
    action: 'auth.login',
    category: 'auth',
    entityType: 'user',
    entityId: fresh.id,
    message: 'Успешный вход в систему',
    metadata: { remember: session.remember, role: fresh.role },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  return {
    ...authResponse(fresh, session),
    session: { expires_at: session.expiresAt, idle_minutes: session.idleMinutes },
  };
}

function sessionPolicyFor(role) {
  return ROLE_SECURITY[role] ?? ROLE_SECURITY.employee;
}

register(
  'POST',
  '/api/auth/login',
  async (ctx) => {
    const ipCheck = ipLimiter.check(ctx.ip);
    if (!ipCheck.allowed) {
      audit({
        action: 'auth.rate_limited',
        category: 'auth',
        severity: 'security',
        message: 'Превышен лимит попыток входа с IP',
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      throw new HttpError(429, 'RATE_LIMITED', 'Слишком много попыток входа. Попробуйте позже');
    }
    pruneChallenges();
    const db = getDb();

    // Второй шаг входа: проверка одноразового TOTP-кода.
    if (ctx.body.challengeToken) {
      const key = sha256(String(ctx.body.challengeToken));
      const challenge = challenges.get(key);
      if (!challenge || challenge.expiresAt < Date.now()) {
        challenges.delete(key);
        throw new HttpError(401, 'CHALLENGE_EXPIRED', 'Сессия подтверждения истекла. Войдите заново');
      }
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(challenge.userId);
      if (!user || !user.is_active || !user.totp_enabled) {
        challenges.delete(key);
        throw new HttpError(401, 'INVALID_CREDENTIALS', 'Неверный логин или пароль');
      }
      if (challenge.attempts >= 5) {
        challenges.delete(key);
        throw new HttpError(429, 'TOO_MANY_CODES', 'Слишком много неверных кодов. Войдите заново');
      }
      if (!verifyTotp(user.totp_secret, ctx.body.totp)) {
        challenge.attempts += 1;
        audit({
          actor: user,
          action: 'auth.2fa_failed',
          category: 'auth',
          severity: 'security',
          entityType: 'user',
          entityId: user.id,
          message: 'Неверный код двухфакторной аутентификации',
          ip: ctx.ip,
          requestId: ctx.requestId,
        });
        throw new HttpError(401, 'INVALID_2FA_CODE', 'Неверный код подтверждения. Проверьте время на устройстве');
      }
      challenges.delete(key);
      const payload = finalizeLogin(ctx, user, { remember: Boolean(challenge.remember) });
      sendJson(ctx.res, 200, payload);
      return;
    }

    const login = String(ctx.body.login ?? '').trim().toLowerCase();
    const password = typeof ctx.body.password === 'string' ? ctx.body.password : '';
    if (!login || !password || login.length > 64 || password.length > 200) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Введите логин и пароль');
    }
    const pairKey = `${ctx.ip}|${login}`;
    const pairCheck = pairLimiter.check(pairKey);
    if (!pairCheck.allowed) {
      audit({
        action: 'auth.rate_limited',
        category: 'auth',
        severity: 'security',
        message: 'Превышен лимит попыток входа для учётной записи',
        metadata: { login: login.slice(0, 40) },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      throw new HttpError(429, 'RATE_LIMITED', 'Слишком много попыток входа. Повторите через несколько минут');
    }
    const user = db.prepare('SELECT * FROM users WHERE login = ? COLLATE NOCASE').get(login);
    if (!user) {
      // Хэш-пустышка выравнивает время ответа и затрудняет перебор логинов.
      await verifyPassword(password, await (await import('../security.mjs')).dummyPasswordHash());
      audit({
        action: 'auth.login_failed',
        category: 'auth',
        severity: 'security',
        message: 'Неудачная попытка входа: учётная запись не найдена',
        metadata: { login: login.slice(0, 40) },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Неверный логин или пароль');
    }
    if (user.locked_until && Date.parse(user.locked_until) > Date.now()) {
      const minutes = Math.max(1, Math.ceil((Date.parse(user.locked_until) - Date.now()) / 60000));
      audit({
        actor: user,
        action: 'auth.login_locked',
        category: 'auth',
        severity: 'security',
        entityType: 'user',
        entityId: user.id,
        message: 'Попытка входа в заблокированную учётную запись',
        metadata: { minutes },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      throw new HttpError(423, 'ACCOUNT_LOCKED', `Аккаунт временно заблокирован из-за неудачных попыток. Повторите через ${minutes} мин.`);
    }
    const ok = await verifyPassword(password, user.password_hash);
    if (!ok) {
      const cfg = ROLE_SECURITY[user.role] ?? ROLE_SECURITY.employee;
      let attempts = user.failed_attempts + 1;
      let lockedUntil = null;
      if (attempts >= cfg.lockAfter) {
        lockedUntil = new Date(Date.now() + cfg.lockMinutes * 60000).toISOString();
        attempts = 0;
      }
      db.prepare('UPDATE users SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?').run(attempts, lockedUntil, nowIso(), user.id);
      audit({
        actor: user,
        action: 'auth.login_failed',
        category: 'auth',
        severity: 'security',
        entityType: 'user',
        entityId: user.id,
        message: lockedUntil ? 'Неудачная попытка входа; аккаунт временно заблокирован' : 'Неудачная попытка входа: неверный пароль',
        metadata: { locked: Boolean(lockedUntil), failedAttempts: attempts },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Неверный логин или пароль');
    }
    if (!user.is_active) {
      audit({
        actor: user,
        action: 'auth.login_inactive',
        category: 'auth',
        severity: 'security',
        entityType: 'user',
        entityId: user.id,
        message: 'Попытка входа в отключённую учётную запись',
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Неверный логин или пароль');
    }
    const remember = Boolean(ctx.body.remember);
    if (user.totp_enabled) {
      const token = randomToken(24);
      challenges.set(sha256(token), { userId: user.id, expiresAt: Date.now() + 5 * 60000, attempts: 0, remember });
      audit({
        actor: user,
        action: 'auth.2fa_challenge',
        category: 'auth',
        entityType: 'user',
        entityId: user.id,
        message: 'Пароль верный, запрошен код двухфакторной аутентификации',
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      sendJson(ctx.res, 200, { requires2fa: true, challengeToken: token });
      return;
    }
    const payload = finalizeLogin(ctx, user, { remember });
    sendJson(ctx.res, 200, payload);
  },
  { public: true, skipPasswordGuard: true }
);

register(
  'GET',
  '/api/auth/me',
  async (ctx) => {
    sendJson(ctx.res, 200, {
      ...authResponse(ctx.user, ctx.session),
      mustChangePassword: Boolean(ctx.user.must_change_password),
    });
  },
  { skipPasswordGuard: true }
);

register(
  'POST',
  '/api/auth/logout',
  async (ctx) => {
    getDb().prepare('DELETE FROM sessions WHERE id = ?').run(ctx.session.id);
    clearSessionCookie(ctx.req, ctx.res);
    audit({
      actor: ctx.user,
      action: 'auth.logout',
      category: 'auth',
      entityType: 'user',
      entityId: ctx.user.id,
      message: 'Выход из системы',
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    sendJson(ctx.res, 200, { ok: true });
  },
  { skipPasswordGuard: true }
);

register(
  'POST',
  '/api/auth/change-password',
  async (ctx) => {
    const db = getDb();
    const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
    const currentPassword = String(ctx.body.currentPassword ?? '');
    const newPassword = String(ctx.body.newPassword ?? '');
    if (!(await verifyPassword(currentPassword, fresh.password_hash))) {
      audit({
        actor: fresh,
        action: 'auth.password_change_failed',
        category: 'auth',
        severity: 'security',
        entityType: 'user',
        entityId: fresh.id,
        message: 'Неверный текущий пароль при смене пароля',
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      throw new HttpError(400, 'INVALID_CURRENT_PASSWORD', 'Текущий пароль указан неверно');
    }
    if (currentPassword === newPassword) throw new HttpError(400, 'VALIDATION_ERROR', 'Новый пароль должен отличаться от текущего');
    validatePassword(newPassword, fresh.role, { login: fresh.login, fullName: fresh.full_name });
    const hash = await hashPassword(newPassword);
    const now = nowIso();
    db.prepare(
      `UPDATE users SET password_hash = ?, must_change_password = 0, password_changed_at = ?, updated_at = ? WHERE id = ?`
    ).run(hash, now, now, fresh.id);
    revokeUserSessions(fresh.id, ctx.session.id);
    db.prepare('DELETE FROM sessions WHERE id = ?').run(ctx.session.id);
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(fresh.id);
    // Первичный пароль администратора больше не нужен после его смены.
    if (updated.role === 'admin') {
      try { fs.unlinkSync(path.join(getConfig().dataDir, 'initial-admin.txt')); } catch { /* файла могло не быть */ }
    }
    const session = createSession(updated, { ip: ctx.ip, userAgent: String(ctx.req.headers['user-agent'] ?? ''), remember: false });
    setSessionCookie(ctx.req, ctx.res, session.raw);
    audit({
      actor: updated,
      action: 'auth.password_changed',
      category: 'auth',
      severity: 'security',
      entityType: 'user',
      entityId: updated.id,
      message: 'Пароль изменён; остальные сессии завершены',
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    sendJson(ctx.res, 200, {
      ...authResponse(updated, session),
      mustChangePassword: false,
      session: { expires_at: session.expiresAt, idle_minutes: session.idleMinutes },
    });
  },
  { skipPasswordGuard: true }
);

register('PATCH', '/api/auth/profile', async (ctx) => {
  const fullName = ctx.body.full_name !== undefined
    ? stringField(ctx.body.full_name, { field: 'ФИО', required: true, min: 2, max: 120 })
    : ctx.user.full_name;
  const title = ctx.body.title !== undefined
    ? stringField(ctx.body.title, { field: 'Должность', max: 120 })
    : ctx.user.title;
  const email = ctx.body.email !== undefined ? stringField(ctx.body.email, { field: 'Email', max: 160 }) : ctx.user.email;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'VALIDATION_ERROR', 'Некорректный email');
  getDb().prepare('UPDATE users SET full_name = ?, title = ?, email = ?, updated_at = ? WHERE id = ?').run(fullName, title, email, nowIso(), ctx.user.id);
  const updated = getDb().prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
  audit({
    actor: updated,
    action: 'auth.profile_updated',
    category: 'auth',
    entityType: 'user',
    entityId: updated.id,
    message: 'Обновлён профиль пользователя',
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  sendJson(ctx.res, 200, { user: publicUser(updated) });
});

register('POST', '/api/auth/2fa/setup', async (ctx) => {
  const db = getDb();
  const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
  if (fresh.totp_enabled) throw new HttpError(409, 'TWO_FACTOR_ALREADY_ENABLED', 'Двухфакторная аутентификация уже включена');
  const secret = generateTotpSecret();
  db.prepare('UPDATE users SET totp_secret = ?, totp_enabled = 0, updated_at = ? WHERE id = ?').run(secret, nowIso(), fresh.id);
  audit({
    actor: fresh,
    action: 'auth.2fa_setup_started',
    category: 'auth',
    severity: 'info',
    entityType: 'user',
    entityId: fresh.id,
    message: 'Начата настройка двухфакторной аутентификации',
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  sendJson(ctx.res, 200, {
    secret,
    otpauthUri: otpauthUri(secret, fresh.login),
    issuer: 'КорпВики',
    account: fresh.login,
  });
});

register('POST', '/api/auth/2fa/enable', async (ctx) => {
  const db = getDb();
  const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
  if (fresh.totp_enabled) throw new HttpError(409, 'TWO_FACTOR_ALREADY_ENABLED', 'Двухфакторная аутентификация уже включена');
  if (!fresh.totp_secret) throw new HttpError(400, 'SETUP_REQUIRED', 'Сначала начните настройку двухфакторной аутентификации');
  if (!verifyTotp(fresh.totp_secret, ctx.body.code)) {
    throw new HttpError(400, 'INVALID_2FA_CODE', 'Код не подошёл. Проверьте время на устройстве и повторите');
  }
  db.prepare('UPDATE users SET totp_enabled = 1, updated_at = ? WHERE id = ?').run(nowIso(), fresh.id);
  audit({
    actor: fresh,
    action: 'auth.2fa_enabled',
    category: 'auth',
    severity: 'security',
    entityType: 'user',
    entityId: fresh.id,
    message: 'Двухфакторная аутентификация включена',
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  sendJson(ctx.res, 200, { ok: true, totp_enabled: true });
});

register('POST', '/api/auth/2fa/disable', async (ctx) => {
  const db = getDb();
  const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
  if (!fresh.totp_enabled) throw new HttpError(409, 'TWO_FACTOR_NOT_ENABLED', 'Двухфакторная аутентификация не включена');
  if (!(await verifyPassword(String(ctx.body.currentPassword ?? ''), fresh.password_hash))) {
    throw new HttpError(400, 'INVALID_CURRENT_PASSWORD', 'Текущий пароль указан неверно');
  }
  if (!verifyTotp(fresh.totp_secret, ctx.body.code)) throw new HttpError(400, 'INVALID_2FA_CODE', 'Неверный код подтверждения');
  db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL, updated_at = ? WHERE id = ?').run(nowIso(), fresh.id);
  audit({
    actor: fresh,
    action: 'auth.2fa_disabled',
    category: 'auth',
    severity: 'security',
    entityType: 'user',
    entityId: fresh.id,
    message: 'Двухфакторная аутентификация отключена',
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  sendJson(ctx.res, 200, { ok: true, totp_enabled: false });
});

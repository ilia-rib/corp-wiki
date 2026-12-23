import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from './db.mjs';
import { ROLE_SECURITY, validatePassword, hashPassword, dummyPasswordHash, generateTempPassword } from './security.mjs';
import { addMinutes, HttpError, nowIso, parseCookies, randomToken, sha256 } from './util.mjs';
import { logger } from './logger.mjs';

export const SESSION_COOKIE = 'wiki_session';

export function sessionPolicy(role) {
  return ROLE_SECURITY[role] ?? ROLE_SECURITY.employee;
}

export function createSession(user, { ip = null, userAgent = '', remember = false } = {}) {
  const db = getDb();
  const raw = randomToken(32);
  const id = sha256(raw);
  const csrf = randomToken(24);
  const now = new Date();
  const policy = sessionPolicy(user.role);
  // «Запомнить меня» доступно руководителям и сотрудникам; администратору — никогда.
  const idleMinutes = remember && policy.allowRemember ? policy.absoluteMinutes : policy.idleMinutes;
  const absolute = new Date(now.getTime() + policy.absoluteMinutes * 60000);
  db.prepare(
    `INSERT INTO sessions (id, user_id, csrf_token, created_at, last_seen_at, expires_at, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, user.id, csrf, now.toISOString(), now.toISOString(), absolute.toISOString(), ip, String(userAgent).slice(0, 400));
  db.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?').run(now.toISOString(), now.toISOString(), user.id);
  return { raw, id, csrf, idleMinutes, expiresAt: absolute.toISOString(), remember: Boolean(remember && policy.allowRemember) };
}

export function setSessionCookie(req, res, rawToken, { remember = false, maxAgeSeconds = null } = {}) {
  const secure = process.env.COOKIE_SECURE === 'true' || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
  ];
  if (secure) parts.push('Secure');
  if (remember && maxAgeSeconds) parts.push(`Max-Age=${Math.floor(maxAgeSeconds)}`);
  appendSetCookie(res, parts.join('; '));
}

export function clearSessionCookie(req, res) {
  const secure = process.env.COOKIE_SECURE === 'true' || req.headers['x-forwarded-proto'] === 'https';
  appendSetCookie(res, `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`);
}

function appendSetCookie(res, value) {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) res.setHeader('Set-Cookie', [value]);
  else res.setHeader('Set-Cookie', Array.isArray(existing) ? [...existing, value] : [existing, value]);
}

export function authenticate(req) {
  const cookies = parseCookies(req.headers.cookie);
  const raw = cookies[SESSION_COOKIE];
  if (!raw || raw.length > 300) return null;
  const db = getDb();
  const id = sha256(raw);
  const row = db
    .prepare(
      `SELECT s.id AS session_id, s.user_id, s.csrf_token, s.created_at AS session_created_at,
              s.last_seen_at, s.expires_at, s.ip AS session_ip, s.user_agent,
              u.*
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id = ?`
    )
    .get(id);
  if (!row) return null;
  const now = Date.now();
  const policy = sessionPolicy(row.role);
  const lastSeen = Date.parse(row.last_seen_at);
  const absolute = Date.parse(row.expires_at);
  if (!Number.isFinite(lastSeen) || !Number.isFinite(absolute) || now > absolute || now - lastSeen > policy.idleMinutes * 60000) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return null;
  }
  if (!row.is_active) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return null;
  }
  // Скользящее продление активности, но не дальше абсолютного срока.
  db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(new Date(now).toISOString(), id);
  const user = {
    id: row.user_id,
    login: row.login,
    full_name: row.full_name,
    title: row.title,
    email: row.email,
    role: row.role,
    unit_id: row.unit_id,
    is_active: row.is_active,
    totp_enabled: row.totp_enabled,
    totp_secret: row.totp_secret,
    must_change_password: row.must_change_password,
    password_hash: row.password_hash,
    last_login_at: row.last_login_at ?? null,
    created_at: row.created_at,
  };
  return {
    user,
    session: {
      id: row.session_id,
      csrf: row.csrf_token,
      created_at: row.session_created_at,
      last_seen_at: row.last_seen_at,
      expires_at: row.expires_at,
    },
    rawToken: raw,
  };
}

export function revokeUserSessions(userId, exceptSessionId = null) {
  const db = getDb();
  if (exceptSessionId) db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(userId, exceptSessionId);
  else db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

export function rotateSession(auth, req, res, { ip = null, userAgent = '' } = {}) {
  const db = getDb();
  db.prepare('DELETE FROM sessions WHERE id = ?').run(auth.session.id);
  const next = createSession(auth.user, { ip, userAgent, remember: false });
  setSessionCookie(req, res, next.raw);
  return next;
}

export function writeGeneratedCredentials(dataDir, login, password) {
  const file = path.join(dataDir, 'initial-admin.txt');
  const content = [
    'КорпВики — первичная учётная запись администратора',
    `Логин: ${login}`,
    `Пароль: ${password}`,
    '',
    'Войдите в систему и сразу смените пароль. После этого удалите этот файл.',
    'Рекомендуется включить двухфакторную аутентификацию в разделе «Настройки».',
    '',
  ].join('\r\n');
  fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o600 });
  return file;
}

/**
 * Создаёт первую учётную запись администратора, только если администраторов ещё нет.
 * Если ADMIN_PASSWORD не задан, генерируется стойкий пароль, который печатается в консоль
 * и один раз сохраняется в data/initial-admin.txt.
 */
export async function ensureInitialAdmin({ dataDir }) {
  const db = getDb();
  const existing = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
  if (existing) return null;
  const login = String(process.env.ADMIN_LOGIN || 'admin').trim().toLowerCase();
  let password = process.env.ADMIN_PASSWORD || '';
  let generated = false;
  try {
    validatePassword(password, 'admin', { login, fullName: 'Администратор' });
  } catch (err) {
    if (password) logger.warn('admin.env_password_rejected', { reason: err.message });
    password = generateTempPassword('admin');
    generated = true;
    validatePassword(password, 'admin', { login, fullName: 'Администратор' });
  }
  const now = nowIso();
  const hash = await hashPassword(password);
  const forceChange = generated || process.env.ADMIN_FORCE_PASSWORD_CHANGE === 'true';
  db.prepare(
    `INSERT INTO users (login, full_name, title, email, role, unit_id, password_hash, must_change_password,
                        is_active, password_changed_at, created_at, updated_at)
     VALUES (?, 'Администратор системы', 'Администратор', '', 'admin', NULL, ?, ?, 1, ?, ?, ?)`
  ).run(login, hash, forceChange ? 1 : 0, now, now, now);
  if (generated) {
    try {
      writeGeneratedCredentials(dataDir, login, password);
    } catch (err) {
      logger.error('admin.credentials_file_write_failed', { error: err.message });
    }
  }
  // Пароль выводится только если он был сгенерирован (ADMIN_PASSWORD не задан).
  if (generated) {
    console.log('\n============================================================');
    console.log('  КорпВики: создана первичная учётная запись администратора');
    console.log(`  Логин:  ${login}`);
    console.log(`  Пароль: ${password}`);
    console.log('  Файл:   data/initial-admin.txt (удалите после первого входа)');
    console.log('============================================================\n');
  } else {
    console.log(`КорпВики: администратор «${login}» создан из ADMIN_PASSWORD.`);
  }
  logger.info('admin.bootstrap', { login, generated, mustChangePassword: forceChange });
  return { login, generated };
}

export async function verifyUserPassword(user, password) {
  if (!user) {
    await dummyPasswordHash();
    return false;
  }
  return verifyPasswordSafe(password, user.password_hash);
}

async function verifyPasswordSafe(password, stored) {
  const { verifyPassword } = await import('./security.mjs');
  return verifyPassword(password, stored);
}

export function cleanupSessions() {
  const db = getDb();
  const now = Date.now();
  const rows = db.prepare('SELECT id, user_id, last_seen_at, expires_at FROM sessions').all();
  const users = new Map(db.prepare('SELECT id, role FROM users').all().map((u) => [u.id, u]));
  for (const row of rows) {
    const role = users.get(row.user_id)?.role ?? 'employee';
    const policy = sessionPolicy(role);
    if (Date.parse(row.expires_at) < now || now - Date.parse(row.last_seen_at) > policy.idleMinutes * 60000) {
      db.prepare('DELETE FROM sessions WHERE id = ?').run(row.id);
    }
  }
}

export function newCsrfToken() {
  return randomToken(24);
}

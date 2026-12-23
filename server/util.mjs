import crypto from 'node:crypto';
import path from 'node:path';

export class HttpError extends Error {
  constructor(status, code, message, details = null) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function nowIso() {
  return new Date().toISOString();
}

export function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60000).toISOString();
}

export function toInt(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isInteger(n) ? n : fallback;
}

export function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function stringField(value, { min = 0, max = 255, field = 'Поле', required = false } = {}) {
  if (value === null || value === undefined) value = '';
  if (typeof value !== 'string') {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field}: ожидается строка`);
  }
  const text = value.trim();
  if (required && !text) throw new HttpError(400, 'VALIDATION_ERROR', `${field}: поле обязательно`);
  if (text.length < min) throw new HttpError(400, 'VALIDATION_ERROR', `${field}: минимум ${min} символов`);
  if (text.length > max) throw new HttpError(400, 'VALIDATION_ERROR', `${field}: максимум ${max} символов`);
  return text;
}

export function normalizeLogin(value) {
  const login = String(value ?? '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(login)) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'Логин: от 3 до 32 символов, латинские буквы, цифры, точка, дефис или подчёркивание'
    );
  }
  return login;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
  й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '',
  э: 'e', ю: 'yu', я: 'ya',
};

export function slugify(text, fallback = 'file') {
  const result = String(text ?? '')
    .toLowerCase()
    .split('')
    .map((ch) => TRANSLIT[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70);
  return result || fallback;
}

export function safeFilename(name, fallback = 'file') {
  const base = path.basename(String(name ?? '').replaceAll('\\', '/'));
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 180);
  return cleaned || fallback;
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function requestIp(req, trustProxy = false) {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  }
  return (req.socket?.remoteAddress ?? 'unknown').replace(/^::ffff:/, '');
}

export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    login: row.login,
    full_name: row.full_name,
    title: row.title || '',
    email: row.email || '',
    role: row.role,
    unit_id: row.unit_id ?? null,
    is_active: Boolean(row.is_active),
    totp_enabled: Boolean(row.totp_enabled),
    must_change_password: Boolean(row.must_change_password),
    last_login_at: row.last_login_at ?? null,
    created_at: row.created_at,
  };
}

export function publicUserBrief(row) {
  if (!row) return null;
  return {
    id: row.id,
    login: row.login,
    full_name: row.full_name,
    title: row.title || '',
    role: row.role,
    unit_id: row.unit_id ?? null,
  };
}

export function parseDateRange(fromRaw, toRaw, defaultDays = 30) {
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  const today = new Date();
  const defaultTo = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const defaultFromDate = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (defaultDays - 1));
  const defaultFrom = `${defaultFromDate.getFullYear()}-${String(defaultFromDate.getMonth() + 1).padStart(2, '0')}-${String(defaultFromDate.getDate()).padStart(2, '0')}`;
  const from = fromRaw ? String(fromRaw) : defaultFrom;
  const to = toRaw ? String(toRaw) : defaultTo;
  if (!dateRe.test(from) || !dateRe.test(to)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Дата должна быть в формате ГГГГ-ММ-ДД');
  }
  const fromDate = new Date(`${from}T00:00:00`);
  const toDate = new Date(`${to}T23:59:59.999`);
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Некорректная дата');
  }
  if (fromDate > toDate) throw new HttpError(400, 'VALIDATION_ERROR', 'Дата начала больше даты окончания');
  if (toDate.getTime() - fromDate.getTime() > 366 * 5 * 86400000) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Слишком большой период (максимум 5 лет)');
  }
  return {
    from,
    to,
    fromIso: fromDate.toISOString(),
    toIso: toDate.toISOString(),
    fromTime: fromDate.getTime(),
    toTime: toDate.getTime(),
  };
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace('.', ',')} КБ`;
  return `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} МБ`;
}

export function csvEscape(value) {
  const s = String(value ?? '');
  return /[";\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function uniqueStrings(values) {
  return [...new Set(values.filter((v) => typeof v === 'string' && v.length > 0))];
}

export function percent(part, total) {
  if (!total) return 0;
  return Math.round((part / total) * 100);
}

import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError } from './util.mjs';

const scryptAsync = promisify(crypto.scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 };

export const ROLE_LABELS = {
  admin: 'Администратор',
  manager: 'Руководитель',
  employee: 'Сотрудник',
};

export const UNIT_TYPES = {
  department: 'Департамент',
  direction: 'Направление',
  division: 'Отдел',
  sector: 'Сектор',
  team: 'Группа',
};

// Чем выше уровень доступа, тем строже требования к паролю и короче жизнь сессии.
export const ROLE_SECURITY = {
  admin: {
    minPassword: 14,
    minClasses: 3,
    idleMinutes: 20,
    absoluteMinutes: 8 * 60,
    allowRemember: false,
    lockAfter: 4,
    lockMinutes: 20,
  },
  manager: {
    minPassword: 10,
    minClasses: 3,
    idleMinutes: 60,
    absoluteMinutes: 16 * 60,
    allowRemember: true,
    lockAfter: 5,
    lockMinutes: 15,
  },
  employee: {
    minPassword: 8,
    minClasses: 2,
    idleMinutes: 4 * 60,
    absoluteMinutes: 24 * 60,
    allowRemember: true,
    lockAfter: 5,
    lockMinutes: 10,
  },
};

export function passwordRequirements(role) {
  const cfg = ROLE_SECURITY[role] ?? ROLE_SECURITY.employee;
  return {
    minLength: cfg.minPassword,
    minClasses: cfg.minClasses,
    description: `Не менее ${cfg.minPassword} символов и ${cfg.minClasses} групп символов (строчные, заглавные, цифры, спецсимволы).`,
  };
}

export function validatePassword(password, role, context = {}) {
  const value = typeof password === 'string' ? password : '';
  const cfg = ROLE_SECURITY[role] ?? ROLE_SECURITY.employee;
  if (value.length < cfg.minPassword) {
    throw new HttpError(400, 'WEAK_PASSWORD', `Пароль слишком короткий: нужно не менее ${cfg.minPassword} символов`);
  }
  if (value.length > 200) throw new HttpError(400, 'WEAK_PASSWORD', 'Пароль слишком длинный');
  const groups = [/[a-zа-яё]/, /[A-ZА-ЯЁ]/, /\d/, /[^A-Za-zА-Яа-яЁё0-9\s]/].filter((re) => re.test(value)).length;
  if (groups < cfg.minClasses) {
    throw new HttpError(400, 'WEAK_PASSWORD', `Пароль должен содержать не менее ${cfg.minClasses} групп символов: строчные, заглавные, цифры, спецсимволы`);
  }
  if (/\s/.test(value)) throw new HttpError(400, 'WEAK_PASSWORD', 'Пароль не должен содержать пробелы');
  const lower = value.toLowerCase();
  const common = ['password', 'qwerty', '123456', 'admin123', 'letmein', 'welcom', 'пароль', 'йцукен'];
  if (common.some((word) => lower.includes(word))) {
    throw new HttpError(400, 'WEAK_PASSWORD', 'Пароль содержит распространённую последовательность. Придумайте более стойкий пароль');
  }
  const login = String(context.login ?? '').toLowerCase();
  if (login.length >= 4 && lower.includes(login)) {
    throw new HttpError(400, 'WEAK_PASSWORD', 'Пароль не должен содержать логин');
  }
  const pieces = String(context.fullName ?? '').toLowerCase().split(/\s+/).filter((p) => p.length >= 4);
  if (pieces.some((p) => lower.includes(p))) {
    throw new HttpError(400, 'WEAK_PASSWORD', 'Пароль не должен содержать имя пользователя');
  }
  return true;
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT.keylen, {
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p,
    maxmem: SCRYPT.maxmem,
  });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${Buffer.from(key).toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  try {
    const parts = String(stored).split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const [, n, r, p, saltB64, hashB64] = parts;
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const actual = await scryptAsync(password, salt, expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
      maxmem: SCRYPT.maxmem,
    });
    return crypto.timingSafeEqual(Buffer.from(actual), expected);
  } catch {
    return false;
  }
}

// Хэш-пустышка для выравнивания времени ответа при несуществующем логине.
let dummyHashPromise = null;
export function dummyPasswordHash() {
  if (!dummyHashPromise) dummyHashPromise = hashPassword('Dummy-Value-For-Timing-Only-71!');
  return dummyHashPromise;
}

export function generateTempPassword(role) {
  const length = role === 'admin' ? 22 : role === 'manager' ? 18 : 16;
  const lower = 'abcdefghjkmnpqrstuvwxyz';
  const upper = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  const digits = '23456789';
  const symbols = '!@#$%&*?+-_';
  const all = lower + upper + digits + symbols;
  const chars = [
    lower[crypto.randomInt(lower.length)],
    upper[crypto.randomInt(upper.length)],
    digits[crypto.randomInt(digits.length)],
    symbols[crypto.randomInt(symbols.length)],
  ];
  while (chars.length < length) chars.push(all[crypto.randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  let result = chars.join('');
  if (role === 'admin' && !/[a-z]/.test(result)) result = `a${result.slice(1)}`;
  return result;
}

// ---------- TOTP (RFC 6238) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += B32[(value << (5 - bits)) & 31];
  return output;
}

function base32Decode(input) {
  const clean = String(input).toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx === -1) throw new Error('Invalid base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

export function totpCode(secret, timestampMs = Date.now()) {
  const counter = Math.floor(timestampMs / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = ((hmac[offset] & 0x7f) << 24) | ((hmac[offset + 1] & 0xff) << 16) | ((hmac[offset + 2] & 0xff) << 8) | (hmac[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

export function verifyTotp(secret, token, window = 1) {
  if (!secret) return false;
  const code = String(token ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(code)) return false;
  for (let offset = -window; offset <= window; offset += 1) {
    const expected = totpCode(secret, Date.now() + offset * 30_000);
    const a = Buffer.from(expected);
    const b = Buffer.from(code);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  return false;
}

export function otpauthUri(secret, login, issuer = 'КорпВики') {
  const label = encodeURIComponent(`${issuer}:${login}`);
  const params = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: '6', period: '30' });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export function roleHomeLabel(role) {
  return role === 'admin' ? 'Администратор' : role === 'manager' ? 'Руководитель' : 'Сотрудник';
}

// Простое скользящее окно для защиты чувствительных endpoint'ов от перебора.
export class SlidingWindowLimiter {
  constructor(limit, windowMs) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
  }

  check(key) {
    const now = Date.now();
    const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    arr.push(now);
    this.hits.set(key, arr);
    if (this.hits.size > 5000) {
      for (const [k, v] of this.hits) {
        if (!v.some((t) => now - t < this.windowMs)) this.hits.delete(k);
      }
    }
    return { allowed: arr.length <= this.limit, remaining: Math.max(0, this.limit - arr.length), retryAfter: Math.ceil(this.windowMs / 1000) };
  }

  reset(key) {
    this.hits.delete(key);
  }
}

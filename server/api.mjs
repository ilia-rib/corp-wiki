import { authenticate } from './auth.mjs';
import { HttpError, nowIso, requestIp } from './util.mjs';
import { matchRoute } from './router.mjs';
import { logger } from './logger.mjs';
import './routes/auth.mjs';
import './routes/org.mjs';
import './routes/users.mjs';
import './routes/articles.mjs';
import './routes/files.mjs';
import './routes/reports.mjs';
import './routes/misc.mjs';
import './routes/tags.mjs';

const MAX_JSON_BYTES = 2 * 1024 * 1024;

export function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, status, code, message, details = null, requestId = null) {
  const headers = requestId ? { 'X-Request-Id': requestId } : {};
  sendJson(res, status, { error: { code, message, ...(details ? { details } : {}), requestId } }, headers);
}

export function readBody(req, limit = MAX_JSON_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let finished = false;
    req.on('data', (chunk) => {
      if (finished) return;
      size += chunk.length;
      if (size > limit) {
        finished = true;
        reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', `Слишком большой запрос (максимум ${Math.round(limit / 1024 / 1024)} МБ)`));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (finished) return;
      finished = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (finished) return;
      finished = true;
      reject(err);
    });
  });
}

export async function readJson(req) {
  const type = String(req.headers['content-type'] ?? '').toLowerCase();
  const buf = await readBody(req, MAX_JSON_BYTES);
  if (buf.length === 0) return {};
  if (!type.includes('application/json') && !type.includes('+json')) {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Ожидается Content-Type: application/json');
  }
  try {
    const parsed = JSON.parse(buf.toString('utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not object');
    }
    return parsed;
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Некорректный JSON в теле запроса');
  }
}

export async function handleApi(req, res, url, { requestId, trustProxy = false }) {
  const method = req.method.toUpperCase();
  const ip = requestIp(req, trustProxy);
  const matched = matchRoute(method, url.pathname);
  if (!matched) {
    sendError(res, 404, 'NOT_FOUND', 'Метод API не найден', null, requestId);
    return;
  }
  const { route, params } = matched;
  let auth = null;
  try {
    auth = authenticate(req);
  } catch (err) {
    logger.error('auth.session_error', { error: err.message, requestId });
  }
  if (!route.public && !auth) {
    sendError(res, 401, 'AUTH_REQUIRED', 'Требуется вход в систему', null, requestId);
    return;
  }
  if (auth) res._wikiUserId = auth.user.id;
  const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  if (!route.public && unsafe) {
    const provided = String(req.headers['x-csrf-token'] ?? '');
    if (!provided || provided.length !== auth.session.csrf.length || !timingSafeEqual(provided, auth.session.csrf)) {
      sendError(res, 403, 'CSRF_INVALID', 'Сессия устарела. Обновите страницу и повторите действие', null, requestId);
      return;
    }
  }
  if (auth && auth.user.must_change_password && !route.skipPasswordGuard) {
    sendError(res, 403, 'PASSWORD_CHANGE_REQUIRED', 'Сначала смените временный пароль', null, requestId);
    return;
  }
  let body = {};
  if (!route.rawBody) {
    try {
      if (unsafe) body = await readJson(req);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      sendError(res, status, err.code ?? 'BAD_REQUEST', err.message ?? 'Некорректное тело запроса', err.details, requestId);
      return;
    }
  }
  const ctx = {
    req,
    res,
    url,
    params,
    body,
    user: auth?.user ?? null,
    session: auth?.session ?? null,
    auth,
    ip,
    requestId,
    auditMeta: { ip, requestId },
    now: nowIso(),
  };
  try {
    await route.handler(ctx);
    if (!res.writableEnded) {
      sendError(res, 500, 'EMPTY_RESPONSE', 'Обработчик не сформировал ответ', null, requestId);
    }
  } catch (err) {
    if (res.headersSent) {
      logger.error('api.error_after_headers', { requestId, path: url.pathname, error: err.message });
      try {
        res.end();
      } catch {
        /* ignore */
      }
      return;
    }
    if (err instanceof HttpError) {
      sendError(res, err.status, err.code, err.message, err.details, requestId);
      return;
    }
    logger.error('api.unhandled_error', {
      requestId,
      method,
      path: url.pathname,
      userId: auth?.user?.id ?? null,
      error: err.message,
      stack: err.stack,
    });
    sendError(res, 500, 'INTERNAL_ERROR', 'Внутренняя ошибка сервера. Сообщите администратору код запроса', { requestId }, requestId);
  }
}

function timingSafeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  // Локальная реализация без импорта: сравнение с постоянным временем по всем байтам.
  let diff = 0;
  for (let i = 0; i < ba.length; i += 1) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

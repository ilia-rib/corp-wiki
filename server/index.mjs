import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { getConfig } from './config.mjs';
import { initLogger, logger } from './logger.mjs';
import { initDb, closeDb } from './db.mjs';
import { cleanupSessions, ensureInitialAdmin } from './auth.mjs';
import { handleApi } from './api.mjs';
import { requestIp } from './util.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function applySecurityHeaders(res, requestId) {
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-XSS-Protection', '0');
}

function sendText(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function serveFile(req, res, filePath, stat) {
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME_TYPES[ext] ?? 'application/octet-stream';
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
    res.end();
    return;
  }
  const isHtml = ext === '.html';
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': isHtml ? 'no-cache' : 'no-cache',
    ETag: etag,
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', (err) => {
    logger.error('static.read_failed', { filePath, error: err.message });
    if (!res.headersSent) sendText(res, 500, 'Ошибка чтения файла');
    else res.destroy();
  });
  stream.pipe(res);
}

function serveStatic(req, res, url, config) {
  if (!['GET', 'HEAD'].includes(req.method)) {
    sendText(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    sendText(res, 400, 'Некорректный путь');
    return;
  }
  if (pathname.includes('\0')) {
    sendText(res, 400, 'Некорректный путь');
    return;
  }
  if (pathname === '/favicon.ico') pathname = '/favicon.svg';
  const relative = pathname.replace(/^\/+/, '');
  let filePath = path.resolve(config.publicDir, relative || 'index.html');
  const publicRoot = config.publicDir.endsWith(path.sep) ? config.publicDir : config.publicDir + path.sep;
  if (!(filePath === config.publicDir || filePath.startsWith(publicRoot))) {
    sendText(res, 403, 'Доступ запрещён');
    return;
  }
  let stat = null;
  try {
    stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      const idx = path.join(filePath, 'index.html');
      if (fs.existsSync(idx)) {
        filePath = idx;
        stat = fs.statSync(idx);
      } else stat = null;
    }
  } catch {
    stat = null;
  }
  if (stat && stat.isFile()) {
    serveFile(req, res, filePath, stat);
    return;
  }
  // SPA fallback только для клиентских маршрутов, но не для отсутствующих ассетов.
  const assetLike = /^\/(js|css|assets|fonts|images)\//.test(pathname) || /\.[a-z0-9]{2,8}$/i.test(pathname);
  if (!assetLike) {
    const indexPath = path.join(config.publicDir, 'index.html');
    try {
      const indexStat = fs.statSync(indexPath);
      serveFile(req, res, indexPath, indexStat);
    } catch {
      sendText(res, 404, 'Интерфейс не найден');
    }
    return;
  }
  sendText(res, 404, 'Файл не найден');
}

export async function createApp() {
  const config = getConfig();
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.uploadsDir, { recursive: true });
  initLogger(config.logsDir);
  initDb(config.dbPath);
  await ensureInitialAdmin({ dataDir: config.dataDir });
  cleanupSessions();

  const server = http.createServer((req, res) => {
    const requestId = crypto.randomUUID();
    const started = Date.now();
    applySecurityHeaders(res, requestId);
    let url;
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      sendText(res, 400, 'Некорректный URL');
      return;
    }
    if (req.method === 'GET' && (url.pathname === '/healthz' || url.pathname === '/api/health')) {
      const body = JSON.stringify({ status: 'ok', service: 'corp-wiki', time: new Date().toISOString() });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
      res.end(body);
      return;
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      res.on('finish', () => {
        if (url.pathname === '/api/health') return;
        logger.info('http.request', {
          requestId,
          method: req.method,
          path: url.pathname,
          status: res.statusCode,
          durationMs: Date.now() - started,
          userId: res._wikiUserId ?? null,
          ip: requestIp(req, config.trustProxy),
        });
      });
      handleApi(req, res, url, { requestId, trustProxy: config.trustProxy }).catch((err) => {
        logger.error('api.fatal', { requestId, error: err.message, stack: err.stack });
        if (!res.headersSent) sendText(res, 500, 'Внутренняя ошибка сервера');
        else res.destroy();
      });
      return;
    }
    serveStatic(req, res, url, config);
  });
  server.requestTimeout = 0;
  server.headersTimeout = 30_000;
  server.keepAliveTimeout = 65_000;

  const cleanupTimer = setInterval(() => {
    try { cleanupSessions(); } catch (err) { logger.warn('sessions.cleanup_failed', { error: err.message }); }
  }, 10 * 60 * 1000);
  cleanupTimer.unref?.();

  server.on('clientError', (err, socket) => {
    logger.warn('http.client_error', { error: err.message });
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  return { server, config };
}

async function main() {
  const { server, config } = await createApp();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => resolve());
  });
  const shownHost = config.host === '0.0.0.0' || config.host === '::' ? 'localhost' : config.host;
  console.log('');
  console.log('  КорпВики запущена');
  console.log(`  Локально:  http://${shownHost}:${config.port}`);
  const lanUrls = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family === 'IPv4' && !net.internal) lanUrls.push(`http://${net.address}:${config.port}`);
    }
  }
  if (lanUrls.length && (config.host === '0.0.0.0' || config.host === '::')) {
    console.log(`  В сети:    ${lanUrls.join(', ')}`);
  }
  console.log(`  Данные:    ${config.dataDir}`);
  console.log(`  Журналы:   ${config.logsDir}`);
  console.log('');
  logger.info('server.started', { host: config.host, port: config.port, dataDir: config.dataDir, version: '1.0.0' });

  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    logger.info('server.stopping', { signal });
    server.close(() => {
      closeDb();
      logger.info('server.stopped', { signal });
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('uncaughtException', (err) => {
    logger.error('process.uncaught_exception', { error: err.message, stack: err.stack });
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('process.unhandled_rejection', { error: String(reason), stack: reason?.stack });
  });
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntry) {
  main().catch((err) => {
    console.error('Не удалось запустить КорпВики:', err);
    try { logger.error('server.start_failed', { error: err.message, stack: err.stack }); } catch { /* ignore */ }
    process.exit(1);
  });
}

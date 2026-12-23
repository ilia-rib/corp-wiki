import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { audit } from '../audit.mjs';
import { getDb } from '../db.mjs';
import { readBody, sendJson } from '../api.mjs';
import { getConfig } from '../config.mjs';
import { logger } from '../logger.mjs';
import { generatePdfBuffer } from '../pdf.mjs';
import {
  articleDetailFor,
  getArticle,
  getUser,
  listAllUnitsIndex,
  serializeAttachment,
} from '../articles.mjs';
import {
  canDownloadFiles,
  canViewArticle,
  permissionsForArticle,
} from '../permissions.mjs';
import { register } from '../router.mjs';
import { HttpError, nowIso, safeFilename, sha256, slugify, toInt } from '../util.mjs';

const BLOCKED_EXTENSIONS = new Set([
  'exe', 'msi', 'com', 'bat', 'cmd', 'scr', 'pif', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'mjs', 'cjs',
  'jar', 'lnk', 'reg', 'hta', 'cpl', 'msc', 'wsf', 'wsh', 'gadget', 'application', 'appref-ms',
]);

const INLINE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp', 'image/avif']);

const MIME_BY_EXT = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  bmp: 'image/bmp', avif: 'image/avif', svg: 'image/svg+xml', pdf: 'application/pdf', txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8', csv: 'text/csv; charset=utf-8', json: 'application/json', zip: 'application/zip',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', ogg: 'audio/ogg',
};

function extOf(filename) {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx + 1).toLowerCase() : '';
}

function safeMimeHeader(value) {
  const mime = String(value ?? '').split(';')[0].trim().toLowerCase();
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mime) ? mime : 'application/octet-stream';
}

function normalizedMime(filename, headerMime) {
  const clean = safeMimeHeader(headerMime);
  if (clean && clean !== 'application/octet-stream') return clean;
  return safeMimeHeader(MIME_BY_EXT[extOf(filename)] ?? clean);
}

function loadAttachment(id) {
  const row = getDb()
    .prepare(
      `SELECT att.*, a.unit_id AS article_unit_id, a.author_id AS article_author_id, a.status AS article_status,
              a.read_policy, a.export_policy, a.files_policy
       FROM attachments att JOIN articles a ON a.id = att.article_id WHERE att.id = ?`
    )
    .get(id);
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'Вложение не найдено');
  const article = getArticle(row.article_id);
  const author = article ? getUser(article.author_id) : null;
  return { att: row, article, author };
}

function contentDisposition(kind, filename, id) {
  const fallbackRaw = slugify(filename, `file-${id}`);
  const ext = extOf(filename).replace(/[^a-z0-9]/g, '').slice(0, 10);
  const fallback = ext && !fallbackRaw.endsWith(`.${ext}`) ? `${fallbackRaw}.${ext}` : fallbackRaw;
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${fallback.replace(/["\\]/g, '_')}"; filename*=UTF-8''${encoded}`;
}

register(
  'POST',
  '/api/articles/:id/attachments',
  async (ctx) => {
    const id = toInt(ctx.params.id);
    const article = id ? getArticle(id) : null;
    if (!article) throw new HttpError(404, 'NOT_FOUND', 'Статья не найдена');
    const author = getUser(article.author_id);
    const index = listAllUnitsIndex();
    if (!author || !canViewArticle(ctx.user, article, author, index)) throw new HttpError(404, 'NOT_FOUND', 'Статья не найдена или недоступна');
    const perms = permissionsForArticle(ctx.user, article, author, index);
    if (!perms.can_manage_attachments) {
      throw new HttpError(403, 'FORBIDDEN', article.status === 'published'
        ? 'Опубликованная статья: вложения изменяются только при согласованном редактировании'
        : 'Сейчас нельзя изменять вложения этой статьи');
    }
    let originalName;
    try {
      originalName = safeFilename(decodeURIComponent(String(ctx.req.headers['x-file-name'] ?? '')), 'file');
    } catch {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Некорректное имя файла');
    }
    if (!ctx.req.headers['x-file-name']) throw new HttpError(400, 'VALIDATION_ERROR', 'Не указано имя файла');
    const ext = extOf(originalName);
    if (BLOCKED_EXTENSIONS.has(ext)) {
      throw new HttpError(415, 'FILE_TYPE_BLOCKED', 'Исполняемые и потенциально опасные файлы нельзя загружать как вложения');
    }
    const cfg = getConfig();
    const declared = Number(ctx.req.headers['content-length']);
    if (Number.isFinite(declared) && declared > cfg.maxUploadBytes) {
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `Файл слишком большой. Максимум: ${Math.round(cfg.maxUploadBytes / 1024 / 1024)} МБ`);
    }
    let buf;
    try {
      buf = await readBody(ctx.req, cfg.maxUploadBytes);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, 'UPLOAD_FAILED', 'Не удалось принять файл');
    }
    if (!buf || buf.length === 0) throw new HttpError(400, 'VALIDATION_ERROR', 'Файл пустой');
    if (buf.length > cfg.maxUploadBytes) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Файл слишком большой');
    const mime = normalizedMime(originalName, ctx.req.headers['content-type']);
    const storedName = `${crypto.randomUUID()}.bin`;
    fs.mkdirSync(cfg.uploadsDir, { recursive: true });
    const diskPath = path.join(cfg.uploadsDir, storedName);
    fs.writeFileSync(diskPath, buf, { flag: 'wx' });
    const now = nowIso();
    let attachmentId;
    try {
      const res = getDb()
        .prepare(
          `INSERT INTO attachments (article_id, original_name, stored_name, mime, size, sha256, uploaded_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(article.id, originalName, storedName, mime, buf.length, sha256(buf), ctx.user.id, now);
      attachmentId = Number(res.lastInsertRowid);
    } catch (err) {
      try { fs.unlinkSync(diskPath); } catch { /* ignore */ }
      throw err;
    }
    audit({
      actor: ctx.user,
      action: 'attachment.uploaded',
      category: 'files',
      entityType: 'attachment',
      entityId: attachmentId,
      message: `Загружено вложение «${originalName}» (${buf.length} байт) к статье #${article.id}`,
      metadata: { articleId: article.id, fileName: originalName, mime, size: buf.length, sha256: sha256(buf) },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    const row = getDb().prepare('SELECT * FROM attachments WHERE id = ?').get(attachmentId);
    sendJson(ctx.res, 201, { attachment: serializeAttachment(row, true) });
  },
  { rawBody: true }
);

register('GET', '/api/attachments/:id', async (ctx) => {
  const id = toInt(ctx.params.id);
  const { att, article, author } = loadAttachment(id ?? 0);
  const index = listAllUnitsIndex();
  if (!article || !author || !canViewArticle(ctx.user, article, author, index)) {
    audit({
      actor: ctx.user,
      action: 'attachment.denied',
      category: 'access',
      severity: 'warn',
      entityType: 'attachment',
      entityId: id,
      message: 'Отказано в доступе к вложению: статья недоступна',
      metadata: { articleId: article?.id ?? att.article_id },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    throw new HttpError(404, 'NOT_FOUND', 'Вложение не найдено или недоступно');
  }
  if (!canDownloadFiles(ctx.user, article, author, index)) {
    audit({
      actor: ctx.user,
      action: 'attachment.denied',
      category: 'access',
      severity: 'warn',
      entityType: 'attachment',
      entityId: id,
      message: 'Отказано в скачивании вложения: политика доступа к файлам',
      metadata: { articleId: article.id, fileName: att.original_name },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    throw new HttpError(403, 'FILES_FORBIDDEN', 'У вас есть доступ к тексту статьи, но скачивание вложенных файлов ограничено автором');
  }
  const cfg = getConfig();
  const diskPath = path.join(cfg.uploadsDir, path.basename(att.stored_name));
  let buf;
  try {
    buf = fs.readFileSync(diskPath);
  } catch {
    throw new HttpError(404, 'FILE_MISSING', 'Файл вложения отсутствует в хранилище');
  }
  const wantDownload = ctx.url.searchParams.get('download') === '1';
  const inline = !wantDownload && INLINE_IMAGE_MIMES.has(String(att.mime).toLowerCase());
  const headers = {
    'Content-Type': inline ? att.mime : safeMimeHeader(att.mime),
    'Content-Length': buf.length,
    'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', att.original_name, att.id),
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Request-Id': ctx.requestId,
  };
  audit({
    actor: ctx.user,
    action: inline ? 'attachment.viewed' : 'attachment.downloaded',
    category: 'files',
    entityType: 'attachment',
    entityId: att.id,
    message: `${inline ? 'Просмотр' : 'Скачивание'} вложения «${att.original_name}»`,
    metadata: { articleId: article.id, fileName: att.original_name, size: buf.length, inline },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  ctx.res.writeHead(200, headers);
  ctx.res.end(buf);
});

register('DELETE', '/api/attachments/:id', async (ctx) => {
  const id = toInt(ctx.params.id);
  const { att, article, author } = loadAttachment(id ?? 0);
  if (!article || !author) throw new HttpError(404, 'NOT_FOUND', 'Вложение не найдено');
  const index = listAllUnitsIndex();
  const perms = permissionsForArticle(ctx.user, article, author, index);
  if (!perms.can_manage_attachments) throw new HttpError(403, 'FORBIDDEN', 'Недостаточно прав для удаления вложения');
  getDb().prepare('DELETE FROM attachments WHERE id = ?').run(att.id);
  try {
    fs.unlinkSync(path.join(getConfig().uploadsDir, path.basename(att.stored_name)));
  } catch {
    /* запись уже удалена — файл мог отсутствовать */
  }
  audit({
    actor: ctx.user,
    action: 'attachment.deleted',
    category: 'files',
    severity: 'warn',
    entityType: 'attachment',
    entityId: att.id,
    message: `Удалено вложение «${att.original_name}» из статьи #${article.id}`,
    metadata: { articleId: article.id, fileName: att.original_name },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  sendJson(ctx.res, 200, { ok: true });
});

register('GET', '/api/articles/:id/export.pdf', async (ctx) => {
  const id = toInt(ctx.params.id);
  if (!id || id < 1) throw new HttpError(404, 'NOT_FOUND', 'Статья не найдена');
  let detail;
  try {
    detail = articleDetailFor(ctx.user, id);
  } catch {
    throw new HttpError(404, 'NOT_FOUND', 'Статья не найдена или недоступна');
  }
  if (!detail.permissions.can_export) {
    audit({
      actor: ctx.user,
      action: 'pdf.export_denied',
      category: 'access',
      severity: 'warn',
      entityType: 'article',
      entityId: id,
      message: 'Отказано в выгрузке PDF: политика автора',
      metadata: { title: detail.article.title },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    throw new HttpError(403, 'EXPORT_FORBIDDEN', 'У вас есть доступ к статье, но выгрузка PDF ограничена автором');
  }
  const exportedAt = nowIso();
  try {
    const pdf = await generatePdfBuffer(detail, { actorName: ctx.user.full_name, exportedAt });
    const filename = `${slugify(detail.article.title, `article-${id}`)}-v${detail.article.current_version ?? 0}.pdf`;
    audit({
      actor: ctx.user,
      action: 'pdf.exported',
      category: 'files',
      entityType: 'article',
      entityId: id,
      message: `Статья «${detail.article.title}» выгружена в PDF`,
      metadata: { title: detail.article.title, version: detail.article.current_version, bytes: pdf.length },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    ctx.res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Length': pdf.length,
      'Content-Disposition': contentDisposition('attachment', filename, id),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Request-Id': ctx.requestId,
    });
    ctx.res.end(pdf);
  } catch (err) {
    logger.error('pdf.generate_failed', { articleId: id, requestId: ctx.requestId, error: err.message });
    audit({
      actor: ctx.user,
      action: 'pdf.export_failed',
      category: 'files',
      severity: 'error',
      entityType: 'article',
      entityId: id,
      message: 'Не удалось сформировать PDF',
      metadata: { error: String(err.message).slice(0, 300) },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    throw new HttpError(503, 'PDF_FAILED', 'Не удалось сформировать PDF. Администратору следует проверить наличие Chromium/Edge и журнал ошибок');
  }
});

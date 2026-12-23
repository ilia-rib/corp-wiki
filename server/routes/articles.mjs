import fs from 'node:fs';
import path from 'node:path';
import { audit } from '../audit.mjs';
import { getDb } from '../db.mjs';
import {
  approvePendingArticle,
  approveProposal,
  articleCard,
  articleDetailFor,
  assertDraftEditable,
  createArticle,
  createOrUpdateProposal,
  directEditPublished,
  getArticle,
  getProposal,
  getUser,
  listAllUnitsIndex,
  rejectPendingArticle,
  rejectProposal,
  safeArticleContent,
  safeArticleSummary,
  safeArticleTitle,
  submitArticle,
  updateArticleDraft,
  withdrawArticle,
} from '../articles.mjs';
import { markArticleRead } from '../nav.mjs';
import {
  canCreateArticleInUnit,
  canModerateArticle,
  canViewArticle,
  descendantIds,
  directEditAllowed,
  listUnits,
  normalizePolicy,
  permissionsForArticle,
  validatePolicyReferences,
} from '../permissions.mjs';
import { getConfig } from '../config.mjs';
import { register } from '../router.mjs';
import { sendJson } from '../api.mjs';
import { HttpError, nowIso, parseJson, stringField, toInt } from '../util.mjs';
import { stripMarkdown } from '../../public/js/markdown.js';
import { getArticleTagRefs, parseTagIdsQuery } from '../tags.mjs';

function loadArticleOr404(id) {
  const article = getArticle(id);
  if (!article) throw new HttpError(404, 'NOT_FOUND', 'Статья не найдена');
  return article;
}

function loadViewable(actor, id) {
  const article = loadArticleOr404(id);
  const author = getUser(article.author_id);
  const index = listAllUnitsIndex();
  if (!author || !canViewArticle(actor, article, author, index)) {
    throw new HttpError(404, 'NOT_FOUND', 'Статья не найдена или недоступна');
  }
  return { article, author, index };
}

function normalizeAccessInput(body) {
  const out = {};
  for (const key of ['read_policy', 'export_policy', 'files_policy']) {
    if (body[key] !== undefined) out[key] = normalizePolicy(body[key]);
  }
  for (const policy of Object.values(out)) validatePolicyReferences(policy);
  return out;
}

const ACCESS_KEYS = ['read_policy', 'export_policy', 'files_policy'];
const CONTENT_KEYS = ['title', 'summary', 'content', 'tags', 'unit_id', 'change_note'];

function filterRowsByTags(rows, tagIds, mode) {
  if (!tagIds.length) return rows;
  const links = getDb().prepare('SELECT article_id, tag_id FROM article_tags').all();
  const byArticle = new Map();
  for (const link of links) {
    if (!byArticle.has(link.article_id)) byArticle.set(link.article_id, new Set());
    byArticle.get(link.article_id).add(link.tag_id);
  }
  return rows.filter((article) => {
    const set = byArticle.get(article.id);
    if (!set) return false;
    return mode === 'any' ? tagIds.some((id) => set.has(id)) : tagIds.every((id) => set.has(id));
  });
}

register('GET', '/api/articles', async (ctx) => {
  const db = getDb();
  const index = listAllUnitsIndex();
  const authorMap = new Map(db.prepare('SELECT * FROM users').all().map((u) => [u.id, u]));
  const mine = ctx.url.searchParams.get('mine') === '1';
  const q = String(ctx.url.searchParams.get('q') ?? '').trim().toLowerCase().slice(0, 120);
  const statusFilter = String(ctx.url.searchParams.get('status') ?? '').trim();
  const unitFilter = toInt(ctx.url.searchParams.get('unit_id'));
  const authorFilter = toInt(ctx.url.searchParams.get('author_id'));
  const includeChildren = ctx.url.searchParams.get('include_children') !== '0';
  const sort = String(ctx.url.searchParams.get('sort') ?? (mine ? 'updated' : 'recent'));
  const limit = Math.min(100, Math.max(1, toInt(ctx.url.searchParams.get('limit'), 30) ?? 30));
  const offset = Math.max(0, toInt(ctx.url.searchParams.get('offset'), 0) ?? 0);
  const tagIds = parseTagIdsQuery(ctx.url.searchParams.get('tag_ids') || ctx.url.searchParams.get('tag_id'));
  const tagMode = ctx.url.searchParams.get('tag_mode') === 'any' ? 'any' : 'all';

  let unitIds = null;
  if (unitFilter) {
    if (!index.byId.has(unitFilter)) throw new HttpError(404, 'NOT_FOUND', 'Подразделение не найдено');
    unitIds = includeChildren ? descendantIds(unitFilter, index) : new Set([unitFilter]);
  }

  let rows = db.prepare('SELECT * FROM articles').all();
  if (mine) {
    rows = rows.filter((a) => a.author_id === ctx.user.id);
    if (statusFilter && ['draft', 'pending', 'published', 'rejected'].includes(statusFilter)) {
      rows = rows.filter((a) => a.status === statusFilter);
    }
  } else {
    rows = rows.filter((a) => a.status === 'published');
    rows = rows.filter((a) => {
      const author = authorMap.get(a.author_id);
      return author && canViewArticle(ctx.user, a, author, index);
    });
  }
  if (unitIds) rows = rows.filter((a) => unitIds.has(a.unit_id));
  if (authorFilter) rows = rows.filter((a) => a.author_id === authorFilter);
  rows = filterRowsByTags(rows, tagIds, tagMode);
  if (q) {
    rows = rows.filter((a) => {
      const author = authorMap.get(a.author_id);
      const unit = index.byId.get(a.unit_id);
      const hay = `${a.title} ${a.summary} ${a.content} ${a.tags} ${author?.full_name ?? ''} ${unit?.name ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }
  const collator = new Intl.Collator('ru');
  if (sort === 'title') rows.sort((a, b) => collator.compare(a.title, b.title));
  else if (sort === 'oldest') rows.sort((a, b) => String(a.first_published_at ?? a.created_at).localeCompare(String(b.first_published_at ?? b.created_at)));
  else if (sort === 'updated') rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  else rows.sort((a, b) => String(b.first_published_at ?? b.created_at).localeCompare(String(a.first_published_at ?? a.created_at)));

  const total = rows.length;
  const page = rows.slice(offset, offset + limit);
  const versionStmt = db.prepare('SELECT COALESCE(MAX(revision_number), 0) AS n FROM article_revisions WHERE article_id = ?');
  const items = page.map((a) => {
    const card = articleCard(a, index);
    card.version = versionStmt.get(a.id).n;
    return card;
  });
  sendJson(ctx.res, 200, { items, total, limit, offset, tag_ids: tagIds, tag_mode: tagMode });
});

register('GET', '/api/articles/:id', async (ctx) => {
  const id = toInt(ctx.params.id);
  if (!id || id < 1) throw new HttpError(404, 'NOT_FOUND', 'Статья не найдена');
  sendJson(ctx.res, 200, articleDetailFor(ctx.user, id));
});

register('POST', '/api/articles', async (ctx) => {
  const index = listAllUnitsIndex();
  const unitId = toInt(ctx.body.unit_id);
  if (!unitId || !index.byId.has(unitId)) throw new HttpError(400, 'VALIDATION_ERROR', 'Выберите подразделение для статьи');
  if (!canCreateArticleInUnit(ctx.user, unitId, index)) {
    throw new HttpError(403, 'FORBIDDEN', 'Вы не можете создавать статьи в этом подразделении');
  }
  const access = normalizeAccessInput(ctx.body);
  const article = createArticle(ctx.user, { ...ctx.body, ...access, unit_id: unitId }, ctx.auditMeta);
  sendJson(ctx.res, 201, articleDetailFor(ctx.user, article.id));
});

register('PATCH', '/api/articles/:id', async (ctx) => {
  const id = toInt(ctx.params.id);
  const article = loadArticleOr404(id);
  const author = getUser(article.author_id);
  const index = listAllUnitsIndex();
  if (!author || !canViewArticle(ctx.user, article, author, index)) {
    throw new HttpError(404, 'NOT_FOUND', 'Статья не найдена или недоступна');
  }
  const perms = permissionsForArticle(ctx.user, article, author, index);
  const bodyKeys = Object.keys(ctx.body || {});
  const onlyAccessChange = bodyKeys.length > 0 && bodyKeys.every((key) => ACCESS_KEYS.includes(key));
  if (onlyAccessChange) {
    // Автор может менять видимость уже опубликованной статьи напрямую: это не меняет
    // текст и не создаёт новую версию. Для статьи на модерации настройки заморожены.
    if (article.status === 'pending') {
      throw new HttpError(409, 'ARTICLE_ON_MODERATION', 'Статья на модерации: дождитесь решения или отзовите её, чтобы изменить доступ');
    }
    if (!perms.can_change_access) {
      throw new HttpError(403, 'FORBIDDEN', 'Настройки видимости может изменять только автор или администратор');
    }
    const access = normalizeAccessInput(ctx.body);
    const sets = [];
    const params = [];
    if (access.read_policy) { sets.push('read_policy = ?'); params.push(JSON.stringify(access.read_policy)); }
    if (access.export_policy) { sets.push('export_policy = ?'); params.push(JSON.stringify(access.export_policy)); }
    if (access.files_policy) { sets.push('files_policy = ?'); params.push(JSON.stringify(access.files_policy)); }
    if (sets.length) {
      params.push(nowIso(), article.id);
      getDb().prepare(`UPDATE articles SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...params);
      audit({
        actor: ctx.user,
        action: 'article.access_changed',
        category: 'access',
        severity: 'warn',
        entityType: 'article',
        entityId: article.id,
        message: `Изменены права доступа к статье «${article.title}»`,
        metadata: { policies: access, direct: true },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
    }
    sendJson(ctx.res, 200, articleDetailFor(ctx.user, article.id));
    return;
  }
  if (!perms.can_edit) {
    if (article.status === 'published' && ctx.user.id === article.author_id) {
      throw new HttpError(409, 'USE_PROPOSAL', 'Опубликованная статья редактируется через предложение изменений руководителю');
    }
    if (article.status === 'pending') throw new HttpError(409, 'ARTICLE_ON_MODERATION', 'Статья на модерации: дождитесь решения или отзовите её');
    throw new HttpError(403, 'FORBIDDEN', 'Недостаточно прав для редактирования статьи');
  }
  const hasAccessChanges = ACCESS_KEYS.some((key) => ctx.body[key] !== undefined);
  if (hasAccessChanges && !perms.can_change_access) {
    throw new HttpError(403, 'FORBIDDEN', 'Настройки видимости может изменять только автор или администратор');
  }
  const access = normalizeAccessInput(ctx.body);

  if (article.status === 'published') {
    const updated = directEditPublished(ctx.user, article, ctx.body, ctx.auditMeta);
    if (Object.keys(access).length) {
      const sets = [];
      const params = [];
      if (access.read_policy) { sets.push('read_policy = ?'); params.push(JSON.stringify(access.read_policy)); }
      if (access.export_policy) { sets.push('export_policy = ?'); params.push(JSON.stringify(access.export_policy)); }
      if (access.files_policy) { sets.push('files_policy = ?'); params.push(JSON.stringify(access.files_policy)); }
      params.push(nowIso(), article.id);
      getDb().prepare(`UPDATE articles SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...params);
      audit({
        actor: ctx.user,
        action: 'article.access_changed',
        category: 'access',
        severity: 'warn',
        entityType: 'article',
        entityId: article.id,
        message: `Изменены права доступа к статье «${updated.title}»`,
        metadata: { policies: access },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
    }
  } else {
    assertDraftEditable(article);
    updateArticleDraft(ctx.user, article, { ...ctx.body, ...access }, ctx.auditMeta);
    if (hasAccessChanges) {
      audit({
        actor: ctx.user,
        action: 'article.access_changed',
        category: 'access',
        severity: 'warn',
        entityType: 'article',
        entityId: article.id,
        message: `Изменены права доступа к черновику «${article.title}»`,
        metadata: { policies: access },
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
    }
  }
  sendJson(ctx.res, 200, articleDetailFor(ctx.user, article.id));
});

register('DELETE', '/api/articles/:id', async (ctx) => {
  const id = toInt(ctx.params.id);
  const { article, author, index } = loadViewable(ctx.user, id);
  const perms = permissionsForArticle(ctx.user, article, author, index);
  if (!perms.can_delete) throw new HttpError(403, 'FORBIDDEN', 'Удалить можно только черновик или отклонённую статью; опубликованные статьи удаляет администратор');
  const attachments = getDb().prepare('SELECT stored_name FROM attachments WHERE article_id = ?').all(article.id);
  getDb().prepare('DELETE FROM articles WHERE id = ?').run(article.id);
  const uploadsDir = getConfig().uploadsDir;
  for (const att of attachments) {
    try {
      fs.unlinkSync(path.join(uploadsDir, path.basename(att.stored_name)));
    } catch {
      /* файл мог быть уже удалён — не мешаем удалению записи */
    }
  }
  audit({
    actor: ctx.user,
    action: 'article.deleted',
    category: 'articles',
    severity: 'warn',
    entityType: 'article',
    entityId: article.id,
    message: `Удалена статья «${article.title}» (статус: ${article.status})`,
    metadata: { title: article.title, status: article.status, authorId: article.author_id, attachments: attachments.length },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  sendJson(ctx.res, 200, { ok: true });
});

register('POST', '/api/articles/:id/submit', async (ctx) => {
  const id = toInt(ctx.params.id);
  const { article, author, index } = loadViewable(ctx.user, id);
  const perms = permissionsForArticle(ctx.user, article, author, index);
  if (!perms.can_submit) throw new HttpError(403, 'FORBIDDEN', 'Отправить статью на публикацию может только автор или администратор');
  const result = submitArticle(ctx.user, article, ctx.auditMeta);
  sendJson(ctx.res, 200, { ...result, ...articleDetailFor(ctx.user, article.id) });
});

register('POST', '/api/articles/:id/withdraw', async (ctx) => {
  const id = toInt(ctx.params.id);
  const { article, author, index } = loadViewable(ctx.user, id);
  const perms = permissionsForArticle(ctx.user, article, author, index);
  if (!perms.can_withdraw) throw new HttpError(403, 'FORBIDDEN', 'Отозвать статью может только её автор');
  withdrawArticle(ctx.user, article, ctx.auditMeta);
  sendJson(ctx.res, 200, articleDetailFor(ctx.user, article.id));
});

register('POST', '/api/articles/:id/approve', async (ctx) => {
  const id = toInt(ctx.params.id);
  const { article, author, index } = loadViewable(ctx.user, id);
  const perms = permissionsForArticle(ctx.user, article, author, index);
  if (!perms.can_moderate) throw new HttpError(403, 'FORBIDDEN', 'Вы не можете модерировать эту статью');
  const result = approvePendingArticle(ctx.user, article, ctx.body.comment ?? '', ctx.auditMeta);
  // После публикации проверяющий может потерять доступ, если автор ограничил чтение.
  // Само решение при этом успешно; интерфейс вернёт проверяющего в очередь модерации.
  let detail = null;
  try {
    detail = articleDetailFor(ctx.user, article.id);
  } catch {
    detail = null;
  }
  sendJson(ctx.res, 200, detail ? { ...result, ...detail } : { ...result, article: null, permissions: null, hidden_after_publish: true });
});

register('POST', '/api/articles/:id/reject', async (ctx) => {
  const id = toInt(ctx.params.id);
  const { article, author, index } = loadViewable(ctx.user, id);
  const perms = permissionsForArticle(ctx.user, article, author, index);
  if (!perms.can_moderate) throw new HttpError(403, 'FORBIDDEN', 'Вы не можете модерировать эту статью');
  rejectPendingArticle(ctx.user, article, ctx.body.comment ?? '', ctx.auditMeta);
  sendJson(ctx.res, 200, articleDetailFor(ctx.user, article.id));
});

register('POST', '/api/articles/:id/read', async (ctx) => {
  const id = toInt(ctx.params.id);
  loadViewable(ctx.user, id);
  const marked = markArticleRead(ctx.user.id, id);
  sendJson(ctx.res, 200, { ok: true, marked });
});

register('GET', '/api/articles/:id/revisions', async (ctx) => {
  const id = toInt(ctx.params.id);
  const { article, author, index } = loadViewable(ctx.user, id);
  if (!author) throw new HttpError(404, 'NOT_FOUND', 'Автор не найден');
  const rows = getDb()
    .prepare(
      `SELECT r.id, r.article_id, r.revision_number, r.title, r.summary, r.content, r.tags, r.author_id, r.created_by,
              r.change_note, r.created_at, r.published_at, u.full_name AS created_by_name
       FROM article_revisions r LEFT JOIN users u ON u.id = r.created_by
       WHERE r.article_id = ? ORDER BY r.revision_number DESC LIMIT 100`
    )
    .all(article.id);
  const items = rows.map((r) => ({
    id: r.id,
    revision_number: r.revision_number,
    title: r.title,
    summary: r.summary,
    content: r.content,
    tags: parseJson(r.tags, []),
    created_by: r.created_by,
    created_by_name: r.created_by_name,
    change_note: r.change_note,
    created_at: r.created_at,
    published_at: r.published_at,
    is_current: r.id === article.published_revision_id,
    is_original_author_revision: r.author_id === article.author_id,
  }));
  sendJson(ctx.res, 200, { items, published_revision_id: article.published_revision_id, permissions: permissionsForArticle(ctx.user, article, author, index) });
});

register('POST', '/api/articles/:id/proposals', async (ctx) => {
  const id = toInt(ctx.params.id);
  const { article, author, index } = loadViewable(ctx.user, id);
  if (article.status !== 'published') throw new HttpError(409, 'INVALID_STATE', 'Предложить изменение можно только для опубликованной статьи');
  if (ctx.user.id !== article.author_id) throw new HttpError(403, 'FORBIDDEN', 'Предложить изменение может только автор статьи');
  if (directEditAllowed(ctx.user, article, author, index)) {
    throw new HttpError(409, 'DIRECT_EDIT_ALLOWED', 'Вы можете отредактировать статью напрямую');
  }
  const input = {};
  if (ctx.body.title !== undefined) input.title = safeArticleTitle(ctx.body.title);
  if (ctx.body.summary !== undefined) input.summary = safeArticleSummary(ctx.body.summary);
  if (ctx.body.content !== undefined) input.content = safeArticleContent(ctx.body.content);
  if (ctx.body.tags !== undefined) input.tags = ctx.body.tags;
  if (ctx.body.tag_ids !== undefined) input.tag_ids = ctx.body.tag_ids;
  input.comment = stringField(ctx.body.comment ?? '', { field: 'Комментарий к правке', max: 1000 });
  const proposal = createOrUpdateProposal(ctx.user, article, input, ctx.auditMeta);
  sendJson(ctx.res, 201, { proposal: { id: proposal.id, status: proposal.status, created_at: proposal.created_at }, ...articleDetailFor(ctx.user, article.id) });
});

register('GET', '/api/articles/:id/proposals', async (ctx) => {
  const id = toInt(ctx.params.id);
  loadViewable(ctx.user, id);
  const rows = getDb()
    .prepare(
      `SELECT p.*, u.full_name AS proposer_name, r.full_name AS reviewer_name
       FROM edit_proposals p
       LEFT JOIN users u ON u.id = p.proposer_id
       LEFT JOIN users r ON r.id = p.reviewed_by
       WHERE p.article_id = ? ORDER BY p.id DESC LIMIT 50`
    )
    .all(id);
  sendJson(ctx.res, 200, {
    items: rows.map((p) => ({
      id: p.id,
      status: p.status,
      comment: p.comment,
      created_at: p.created_at,
      reviewed_at: p.reviewed_at,
      review_comment: p.review_comment,
      proposer_name: p.proposer_name,
      reviewer_name: p.reviewer_name,
      title: p.title,
      tags: parseJson(p.tags, []),
    })),
  });
});

register('POST', '/api/proposals/:id/approve', async (ctx) => {
  const id = toInt(ctx.params.id);
  const proposal = id ? getProposal(id) : null;
  if (!proposal) throw new HttpError(404, 'NOT_FOUND', 'Предложение не найдено');
  approveProposal(ctx.user, proposal, ctx.body.comment ?? '', ctx.auditMeta);
  sendJson(ctx.res, 200, { ok: true, ...articleDetailFor(ctx.user, proposal.article_id) });
});

register('POST', '/api/proposals/:id/reject', async (ctx) => {
  const id = toInt(ctx.params.id);
  const proposal = id ? getProposal(id) : null;
  if (!proposal) throw new HttpError(404, 'NOT_FOUND', 'Предложение не найдено');
  rejectProposal(ctx.user, proposal, ctx.body.comment, ctx.auditMeta);
  sendJson(ctx.res, 200, { ok: true, ...articleDetailFor(ctx.user, proposal.article_id) });
});

register('GET', '/api/moderation', async (ctx) => {
  if (!['admin', 'manager'].includes(ctx.user.role)) {
    throw new HttpError(403, 'FORBIDDEN', 'Очередь модерации доступна только руководителям и администраторам');
  }
  const db = getDb();
  const index = listAllUnitsIndex();
  const allUsers = db.prepare('SELECT * FROM users').all();
  const userMap = new Map(allUsers.map((u) => [u.id, u]));
  const pendingArticles = db.prepare("SELECT * FROM articles WHERE status = 'pending' ORDER BY submitted_at ASC").all();
  const reviewArticles = [];
  for (const article of pendingArticles) {
    const author = userMap.get(article.author_id);
    if (!author || !canModerateArticle(ctx.user, article, author, index)) continue;
    const unit = index.byId.get(article.unit_id);
    reviewArticles.push({
      id: article.id,
      title: article.title,
      summary: article.summary,
      author_id: author.id,
      author_name: author.full_name,
      author_title: author.title,
      author_role: author.role,
      unit_id: article.unit_id,
      unit_name: unit?.name ?? '',
      submitted_at: article.submitted_at,
      created_at: article.created_at,
      updated_at: article.updated_at,
    });
  }
  const proposals = db
    .prepare(
      `SELECT p.*, a.title AS article_title, a.unit_id AS article_unit_id, a.author_id AS article_author_id,
              u.full_name AS proposer_name, u.title AS proposer_title, u.role AS proposer_role
       FROM edit_proposals p JOIN articles a ON a.id = p.article_id JOIN users u ON u.id = p.proposer_id
       WHERE p.status = 'pending' ORDER BY p.created_at ASC`
    )
    .all();
  const reviewProposals = [];
  for (const proposal of proposals) {
    const article = getArticle(proposal.article_id);
    const author = article ? userMap.get(article.author_id) : null;
    if (!article || !author || article.status !== 'published') continue;
    if (!canModerateArticle(ctx.user, article, author, index)) continue;
    const unit = index.byId.get(article.unit_id);
    reviewProposals.push({
      id: proposal.id,
      article_id: proposal.article_id,
      article_title: proposal.article_title,
      title: proposal.title,
      comment: proposal.comment,
      created_at: proposal.created_at,
      proposer_id: proposal.proposer_id,
      proposer_name: proposal.proposer_name,
      proposer_title: proposal.proposer_title,
      proposer_role: proposal.proposer_role,
      unit_id: article.unit_id,
      unit_name: unit?.name ?? '',
      article_unit_id: article.unit_id,
    });
  }
  sendJson(ctx.res, 200, {
    pending_articles: reviewArticles,
    pending_proposals: reviewProposals,
    total: reviewArticles.length + reviewProposals.length,
  });
});

register('GET', '/api/search', async (ctx) => {
  const sp = ctx.url.searchParams;
  const q = String(sp.get('q') ?? '').trim().replace(/^#+/, '').trim().slice(0, 120);
  const tagIds = parseTagIdsQuery(sp.get('tag_ids') || sp.get('tag_id'));
  const tagMode = sp.get('tag_mode') === 'any' ? 'any' : 'all';
  if (q.length < 2 && tagIds.length === 0) {
    sendJson(ctx.res, 200, { query: q, tag_ids: tagIds, tag_mode: tagMode, items: [], total: 0 });
    return;
  }
  const db = getDb();
  const index = listAllUnitsIndex();
  const users = new Map(db.prepare('SELECT * FROM users').all().map((u) => [u.id, u]));
  const needle = q.toLowerCase();
  const rows = db.prepare("SELECT * FROM articles WHERE status = 'published'").all();
  const results = [];
  for (const article of rows) {
    const author = users.get(article.author_id);
    if (!author || !canViewArticle(ctx.user, article, author, index)) continue;
    if (tagIds.length) {
      const articleTagIds = new Set(getArticleTagRefs(article.id).map((tag) => tag.id));
      const ok = tagMode === 'any' ? tagIds.some((id) => articleTagIds.has(id)) : tagIds.every((id) => articleTagIds.has(id));
      if (!ok) continue;
    }
    const unit = index.byId.get(article.unit_id);
    const tagRefs = getArticleTagRefs(article.id);
    const tagNames = tagRefs.map((tag) => tag.name);
    const tagHaystack = tagNames.join(' ').toLowerCase();
    let score = 0;
    if (q.length >= 2) {
      const title = article.title.toLowerCase();
      const summary = article.summary.toLowerCase();
      const content = article.content.toLowerCase();
      const authorName = author.full_name.toLowerCase();
      if (![title, summary, content, tagHaystack, authorName, (unit?.name ?? '').toLowerCase()].some((s) => s.includes(needle))) continue;
      if (title.includes(needle)) score += 10;
      if (title.startsWith(needle)) score += 5;
      if (summary.includes(needle)) score += 4;
      if (tagNames.some((name) => name.toLowerCase() === needle)) score += 8;
      else if (tagHaystack.includes(needle)) score += 3;
      if (content.includes(needle)) score += 1;
    }
    const plain = stripMarkdown(article.content);
    const pos = q.length >= 2 ? plain.toLowerCase().indexOf(needle) : -1;
    let snippet = '';
    if (pos >= 0) {
      const start = Math.max(0, pos - 70);
      const end = Math.min(plain.length, pos + needle.length + 120);
      snippet = `${start > 0 ? '…' : ''}${plain.slice(start, end)}${end < plain.length ? '…' : ''}`;
    } else if (article.summary) snippet = article.summary.slice(0, 190);
    else snippet = plain.slice(0, 190);
    results.push({
      ...articleCard(article, index),
      snippet,
      score,
    });
  }
  results.sort((a, b) => b.score - a.score || String(b.first_published_at ?? '').localeCompare(String(a.first_published_at ?? '')));
  sendJson(ctx.res, 200, { query: q, tag_ids: tagIds, tag_mode: tagMode, items: results.slice(0, 50), total: results.length });
});

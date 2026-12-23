import { audit } from './audit.mjs';
import { getDb, tx } from './db.mjs';
import {
  breadcrumbsFor,
  canDownloadFiles,
  canExportArticle,
  canModerateArticle,
  canViewArticle,
  descendantIds,
  describePolicy,
  getUnit,
  listUnits,
  normalizePolicy,
  permissionsForArticle,
  policyAllows,
  supervisorUserId,
  validatePolicyReferences,
  buildUnitIndex,
} from './permissions.mjs';
import { HttpError, normalizeLogin, nowIso, parseJson, publicUserBrief, stringField, toInt, uniqueStrings } from './util.mjs';
import {
  filterIdsForUnit,
  getArticleTagIds,
  getArticleTagRefs,
  getTagRefsByIds,
  getTagNamesByIds,
  parseTagIdsInput,
  replaceArticleTags,
  resolveLegacyTagNames,
  resolveTagInputForUnit,
  validateTagIdsForUnit,
} from './tags.mjs';

export function getUser(id) {
  return getDb().prepare('SELECT * FROM users WHERE id = ?').get(id) ?? null;
}

export function listAllUnitsIndex() {
  return buildUnitIndex(listUnits());
}

export function parseTags(raw) {
  let values = [];
  if (Array.isArray(raw)) values = raw;
  else if (typeof raw === 'string') values = raw.split(',');
  const tags = [];
  const seen = new Set();
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const tag = value.trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 40);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length >= 12) break;
  }
  return tags;
}

export function safeArticleContent(value, field = 'Текст статьи') {
  if (typeof value !== 'string') throw new HttpError(400, 'VALIDATION_ERROR', `${field}: ожидается строка`);
  if (value.length > 200000) throw new HttpError(400, 'VALIDATION_ERROR', `${field}: максимум 200 000 символов`);
  return value.replace(/\r\n?/g, '\n');
}

export function safeArticleTitle(value) {
  return stringField(value, { field: 'Заголовок', required: true, min: 3, max: 160 });
}

export function safeArticleSummary(value) {
  return stringField(value ?? '', { field: 'Краткое описание', max: 400 });
}

export function assertDraftEditable(article) {
  if (article.status === 'pending') {
    throw new HttpError(409, 'ARTICLE_ON_MODERATION', 'Статья находится на модерации. Сначала отзовите её с модерации');
  }
}

export function createArticle(actor, input, meta = {}) {
  const index = listAllUnitsIndex();
  if (!index.byId.has(input.unit_id)) throw new HttpError(400, 'VALIDATION_ERROR', 'Подразделение не найдено');
  const title = safeArticleTitle(input.title);
  const summary = safeArticleSummary(input.summary);
  const content = safeArticleContent(input.content ?? '');
  const resolvedTagIds = resolveTagInputForUnit(actor, input.unit_id, input, { existingIds: [] }) ?? [];
  const readPolicy = normalizePolicy(input.read_policy, { level: 'all' });
  const exportPolicy = normalizePolicy(input.export_policy, { level: 'unit' });
  const filesPolicy = normalizePolicy(input.files_policy, { level: 'unit' });
  validatePolicyReferences(readPolicy);
  validatePolicyReferences(exportPolicy);
  validatePolicyReferences(filesPolicy);
  const now = nowIso();
  const result = getDb()
    .prepare(
      `INSERT INTO articles
       (unit_id, author_id, title, summary, content, tags, status, read_policy, export_policy, files_policy, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`
    )
    .run(
      input.unit_id,
      actor.id,
      title,
      summary,
      content,
      '[]',
      JSON.stringify(readPolicy),
      JSON.stringify(exportPolicy),
      JSON.stringify(filesPolicy),
      now,
      now
    );
  const id = Number(result.lastInsertRowid);
  if (resolvedTagIds.length) replaceArticleTags(id, resolvedTagIds, actor.id, input.unit_id);
  audit({
    actor,
    action: 'article.created',
    category: 'articles',
    entityType: 'article',
    entityId: id,
    message: `Создан черновик «${title}»`,
    metadata: { unitId: input.unit_id, status: 'draft' },
    ip: meta.ip,
    requestId: meta.requestId,
  });
  return getArticle(id);
}

export function getArticle(id) {
  return getDb().prepare('SELECT * FROM articles WHERE id = ?').get(id) ?? null;
}

export function updateArticleDraft(actor, article, input, meta = {}) {
  assertDraftEditable(article);
  const title = input.title !== undefined ? safeArticleTitle(input.title) : article.title;
  const summary = input.summary !== undefined ? safeArticleSummary(input.summary) : article.summary;
  const content = input.content !== undefined ? safeArticleContent(input.content) : article.content;
  let readPolicy = parseJson(article.read_policy, { level: 'all' });
  let exportPolicy = parseJson(article.export_policy, { level: 'unit' });
  let filesPolicy = parseJson(article.files_policy, { level: 'unit' });
  const accessChanged =
    input.read_policy !== undefined ||
    input.export_policy !== undefined ||
    input.files_policy !== undefined;
  if (accessChanged && !(actor.id === article.author_id || actor.role === 'admin')) {
    throw new HttpError(403, 'FORBIDDEN', 'Изменять настройки видимости может только автор или администратор');
  }
  if (input.read_policy !== undefined) readPolicy = normalizePolicy(input.read_policy, readPolicy);
  if (input.export_policy !== undefined) exportPolicy = normalizePolicy(input.export_policy, exportPolicy);
  if (input.files_policy !== undefined) filesPolicy = normalizePolicy(input.files_policy, filesPolicy);
  validatePolicyReferences(readPolicy);
  validatePolicyReferences(exportPolicy);
  validatePolicyReferences(filesPolicy);
  let unitId = article.unit_id;
  if (input.unit_id !== undefined && Number(input.unit_id) !== article.unit_id) {
    const index = listAllUnitsIndex();
    const newUnit = toInt(input.unit_id);
    if (!index.byId.has(newUnit)) throw new HttpError(400, 'VALIDATION_ERROR', 'Подразделение не найдено');
    const allowed =
      actor.role === 'admin' ||
      (actor.role === 'manager' && actor.unit_id && descendantIds(actor.unit_id, index).has(newUnit)) ||
      (actor.id === article.author_id && newUnit === actor.unit_id);
    if (!allowed) throw new HttpError(403, 'FORBIDDEN', 'Недостаточно прав для перемещения статьи в это подразделение');
    unitId = newUnit;
  }
  const finalTagIds =
    input.tag_ids !== undefined || input.tags !== undefined
      ? resolveTagInputForUnit(actor, unitId, input, { existingIds: getArticleTagIds(article.id) })
      : filterIdsForUnit(getArticleTagIds(article.id), unitId);
  const now = nowIso();
  getDb()
    .prepare(
      `UPDATE articles SET unit_id = ?, title = ?, summary = ?, content = ?,
       read_policy = ?, export_policy = ?, files_policy = ?, updated_at = ? WHERE id = ?`
    )
    .run(
      unitId,
      title,
      summary,
      content,
      JSON.stringify(readPolicy),
      JSON.stringify(exportPolicy),
      JSON.stringify(filesPolicy),
      now,
      article.id
    );
  replaceArticleTags(article.id, finalTagIds ?? [], actor.id, unitId);
  audit({
    actor,
    action: 'article.updated',
    category: 'articles',
    entityType: 'article',
    entityId: article.id,
    message: `Обновлён черновик «${title}»`,
    metadata: { unitId, accessChanged },
    ip: meta.ip,
    requestId: meta.requestId,
  });
  return getArticle(article.id);
}

export function nextRevisionNumber(articleId) {
  const row = getDb().prepare('SELECT COALESCE(MAX(revision_number), 0) AS n FROM article_revisions WHERE article_id = ?').get(articleId);
  return Number(row.n) + 1;
}

function insertRevision(article, actorId, { changeNote = '', publishedAt = null } = {}) {
  const revisionNumber = nextRevisionNumber(article.id);
  const createdAt = nowIso();
  const result = getDb()
    .prepare(
      `INSERT INTO article_revisions
       (article_id, revision_number, title, summary, content, tags, author_id, created_by, change_note, created_at, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      article.id,
      revisionNumber,
      article.title,
      article.summary,
      article.content,
      article.tags,
      article.author_id,
      actorId,
      String(changeNote ?? '').slice(0, 400),
      createdAt,
      publishedAt
    );
  return Number(result.lastInsertRowid);
}

export function recordPublishedRevision(article, actorId, {
  eventType, // 'publish' | 'update'
  changeNote = '',
  reviewerId = null,
  reviewComment = null,
} = {}, meta = {}) {
  const db = getDb();
  return tx(() => {
    const now = nowIso();
    const revisionId = insertRevision(article, actorId, { changeNote, publishedAt: now });
    if (eventType === 'publish') {
      db.prepare(
        `UPDATE articles SET status = 'published', published_revision_id = ?, published_at = ?, first_published_at = COALESCE(first_published_at, ?),
         reviewed_by = ?, reviewed_at = ?, review_comment = ?, updated_at = ? WHERE id = ?`
      ).run(revisionId, now, now, reviewerId, now, reviewComment, now, article.id);
    } else {
      db.prepare(
        `UPDATE articles SET published_revision_id = ?, published_at = ?, updated_at = ? WHERE id = ?`
      ).run(revisionId, now, now, article.id);
    }
    db.prepare(
      `INSERT INTO publication_events (article_id, revision_id, event_type, published_at, author_id, unit_id, title, published_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(article.id, revisionId, eventType, now, article.author_id, article.unit_id, article.title, actorId);
    return { revisionId, publishedAt: now };
  });
}

export function notifyReaders(article) {
  const db = getDb();
  const index = listAllUnitsIndex();
  const author = getUser(article.author_id);
  if (!author) return 0;
  const users = db.prepare('SELECT * FROM users WHERE is_active = 1').all();
  const now = nowIso();
  const stmt = db.prepare('INSERT OR IGNORE INTO notifications (user_id, article_id, created_at) VALUES (?, ?, ?)');
  let count = 0;
  for (const user of users) {
    if (user.id === author.id) continue;
    if (!canViewArticle(user, article, author, index)) continue;
    const res = stmt.run(user.id, article.id, now);
    if (res.changes > 0) count += 1;
  }
  return count;
}

export function submitArticle(actor, article, meta = {}) {
  if (article.status !== 'draft' && article.status !== 'rejected') {
    throw new HttpError(409, 'INVALID_STATE', 'Отправить на публикацию можно только черновик или отклонённую статью');
  }
  if (!(actor.id === article.author_id || actor.role === 'admin')) {
    throw new HttpError(403, 'FORBIDDEN', 'Отправить статью может только её автор');
  }
  if (!article.title || article.title.trim().length < 3) throw new HttpError(400, 'VALIDATION_ERROR', 'Добавьте заголовок статьи');
  if (!article.content || article.content.trim().length < 10) throw new HttpError(400, 'VALIDATION_ERROR', 'Текст статьи слишком короткий (минимум 10 символов)');
  const index = listAllUnitsIndex();
  const author = getUser(article.author_id);
  const supervisorId = supervisorUserId(author, index);
  // Без проверяющего публикуются только материалы администратора и руководителя
  // верхнего уровня. Статья сотрудника всегда проходит модерацию: если руководитель
  // не назначен, её увидит в очереди администратор.
  const canAutoPublish = !supervisorId && author.role !== 'employee';
  if (canAutoPublish) {
    const res = recordPublishedRevision(article, actor.id, {
      eventType: 'publish',
      reviewerId: null,
      reviewComment: 'Опубликовано без предварительной модерации: проверяющий не назначен',
    }, meta);
    const published = getArticle(article.id);
    const notified = notifyReaders(published);
    audit({
      actor,
      action: 'article.published',
      category: 'moderation',
      entityType: 'article',
      entityId: article.id,
      message: `Статья «${article.title}» опубликована без модерации (нет вышестоящего руководителя)`,
      metadata: { revisionId: res.revisionId, notified },
      ip: meta.ip,
      requestId: meta.requestId,
    });
    return { status: 'published', notified };
  }
  const now = nowIso();
  getDb()
    .prepare(
      `UPDATE articles SET status = 'pending', submitted_at = ?, reviewed_by = NULL, reviewed_at = NULL, review_comment = NULL, updated_at = ? WHERE id = ?`
    )
    .run(now, now, article.id);
  audit({
    actor,
    action: 'article.submitted',
    category: 'moderation',
    entityType: 'article',
    entityId: article.id,
    message: `Статья «${article.title}» отправлена на модерацию`,
    metadata: { supervisorId: supervisorId ?? null, adminQueue: supervisorId ? false : true },
    ip: meta.ip,
    requestId: meta.requestId,
  });
  return { status: 'pending' };
}

export function withdrawArticle(actor, article, meta = {}) {
  if (article.status !== 'pending') throw new HttpError(409, 'INVALID_STATE', 'Отозвать можно только статью на модерации');
  if (actor.id !== article.author_id) throw new HttpError(403, 'FORBIDDEN', 'Отозвать статью может только её автор');
  const now = nowIso();
  getDb()
    .prepare(
      `UPDATE articles SET status = 'draft', submitted_at = NULL, reviewed_by = NULL, reviewed_at = NULL, review_comment = NULL, updated_at = ? WHERE id = ?`
    )
    .run(now, article.id);
  audit({
    actor,
    action: 'article.withdrawn',
    category: 'moderation',
    entityType: 'article',
    entityId: article.id,
    message: `Статья «${article.title}» отозвана с модерации`,
    ip: meta.ip,
    requestId: meta.requestId,
  });
  return getArticle(article.id);
}

export function approvePendingArticle(actor, article, comment, meta = {}) {
  if (article.status !== 'pending') throw new HttpError(409, 'INVALID_STATE', 'Статья уже не находится на модерации');
  const index = listAllUnitsIndex();
  const author = getUser(article.author_id);
  if (!canModerateArticle(actor, article, author, index)) {
    throw new HttpError(403, 'FORBIDDEN', 'Вы не являетесь проверяющим этой статьи');
  }
  const cleanComment = stringField(comment ?? '', { field: 'Комментарий', max: 1000 }) || null;
  const res = recordPublishedRevision(article, actor.id, {
    eventType: 'publish',
    reviewerId: actor.id,
    reviewComment: cleanComment,
  }, meta);
  const published = getArticle(article.id);
  const notified = notifyReaders(published);
  audit({
    actor,
    action: 'article.approved',
    category: 'moderation',
    severity: 'info',
    entityType: 'article',
    entityId: article.id,
    message: `Статья «${article.title}» допущена к публикации`,
    metadata: { revisionId: res.revisionId, comment: cleanComment, notified },
    ip: meta.ip,
    requestId: meta.requestId,
  });
  return { status: 'published', notified };
}

export function rejectPendingArticle(actor, article, comment, meta = {}) {
  if (article.status !== 'pending') throw new HttpError(409, 'INVALID_STATE', 'Статья уже не находится на модерации');
  const index = listAllUnitsIndex();
  const author = getUser(article.author_id);
  if (!canModerateArticle(actor, article, author, index)) {
    throw new HttpError(403, 'FORBIDDEN', 'Вы не являетесь проверяющим этой статьи');
  }
  const cleanComment = stringField(comment, { field: 'Комментарий', required: true, min: 3, max: 1000 });
  const now = nowIso();
  getDb()
    .prepare(
      `UPDATE articles SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_comment = ?, updated_at = ? WHERE id = ?`
    )
    .run(actor.id, now, cleanComment, now, article.id);
  audit({
    actor,
    action: 'article.rejected',
    category: 'moderation',
    severity: 'warn',
    entityType: 'article',
    entityId: article.id,
    message: `Статья «${article.title}» отклонена`,
    metadata: { comment: cleanComment },
    ip: meta.ip,
    requestId: meta.requestId,
  });
  return getArticle(article.id);
}

export function directEditPublished(actor, article, input, meta = {}) {
  const db = getDb();
  const title = input.title !== undefined ? safeArticleTitle(input.title) : article.title;
  const summary = input.summary !== undefined ? safeArticleSummary(input.summary) : article.summary;
  const content = input.content !== undefined ? safeArticleContent(input.content) : article.content;
  let unitId = article.unit_id;
  if (input.unit_id !== undefined && Number(input.unit_id) !== article.unit_id) {
    const index = listAllUnitsIndex();
    const newUnit = toInt(input.unit_id);
    if (!newUnit || !index.byId.has(newUnit)) throw new HttpError(400, 'VALIDATION_ERROR', 'Подразделение не найдено');
    if (actor.role === 'admin') unitId = newUnit;
    else if (actor.role === 'manager' && actor.unit_id) {
      // Руководитель может перемещать статью только внутри своего подразделения (включая вложенные).
      let cur = index.byId.get(newUnit);
      let ok = false;
      while (cur) {
        if (cur.id === actor.unit_id) {
          ok = true;
          break;
        }
        cur = cur.parent_id ? index.byId.get(cur.parent_id) : null;
      }
      if (!ok) throw new HttpError(403, 'FORBIDDEN', 'Перемещение доступно только в рамках своего подразделения');
      unitId = newUnit;
    } else throw new HttpError(403, 'FORBIDDEN', 'Недостаточно прав для перемещения статьи');
  }
  const finalTagIds =
    input.tag_ids !== undefined || input.tags !== undefined
      ? resolveTagInputForUnit(actor, unitId, input, { existingIds: getArticleTagIds(article.id) })
      : filterIdsForUnit(getArticleTagIds(article.id), unitId);
  const now = nowIso();
  db.prepare(
    `UPDATE articles SET unit_id = ?, title = ?, summary = ?, content = ?, updated_at = ? WHERE id = ?`
  ).run(unitId, title, summary, content, now, article.id);
  replaceArticleTags(article.id, finalTagIds ?? [], actor.id, unitId);
  const updated = getArticle(article.id);
  const res = recordPublishedRevision(updated, actor.id, {
    eventType: 'update',
    changeNote: String(input.change_note ?? '').slice(0, 400),
  }, meta);
  audit({
    actor,
    action: 'article.edited_published',
    category: 'articles',
    entityType: 'article',
    entityId: article.id,
    message: `Опубликованная статья «${title}» отредактирована`,
    metadata: { revisionId: res.revisionId, unitId },
    ip: meta.ip,
    requestId: meta.requestId,
  });
  return getArticle(article.id);
}

export function createOrUpdateProposal(actor, article, input, meta = {}) {
  const db = getDb();
  const title = input.title !== undefined ? safeArticleTitle(input.title) : article.title;
  const summary = input.summary !== undefined ? safeArticleSummary(input.summary) : article.summary;
  const content = input.content !== undefined ? safeArticleContent(input.content) : article.content;
  const comment = stringField(input.comment ?? '', { field: 'Комментарий к правке', max: 1000 });
  const now = nowIso();
  const existing = db.prepare("SELECT * FROM edit_proposals WHERE article_id = ? AND proposer_id = ? AND status = 'pending'").get(article.id, actor.id);
  let finalTagIds;
  if (input.tag_ids !== undefined || input.tags !== undefined) {
    finalTagIds = resolveTagInputForUnit(actor, article.unit_id, input, { existingIds: getArticleTagIds(article.id) }) ?? [];
  } else if (existing) {
    const existingIds = parseJson(existing.tag_ids, []);
    finalTagIds = existingIds.length
      ? validateTagIdsForUnit(article.unit_id, existingIds)
      : validateTagIdsForUnit(article.unit_id, resolveLegacyTagNames(actor, article.unit_id, parseJson(existing.tags, [])));
  } else {
    finalTagIds = getArticleTagIds(article.id);
  }
  const tagNames = getTagNamesByIds(finalTagIds);
  let id;
  if (existing) {
    db.prepare(
      `UPDATE edit_proposals SET title = ?, summary = ?, content = ?, tags = ?, tag_ids = ?, comment = ?, created_at = ? WHERE id = ?`
    ).run(title, summary, content, JSON.stringify(tagNames), JSON.stringify(finalTagIds), comment, now, existing.id);
    id = existing.id;
  } else {
    const res = db
      .prepare(
        `INSERT INTO edit_proposals (article_id, proposer_id, title, summary, content, tags, tag_ids, comment, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
      )
      .run(article.id, actor.id, title, summary, content, JSON.stringify(tagNames), JSON.stringify(finalTagIds), comment, now);
    id = Number(res.lastInsertRowid);
  }
  audit({
    actor,
    action: existing ? 'proposal.updated' : 'proposal.created',
    category: 'moderation',
    entityType: 'proposal',
    entityId: id,
    message: `Предложено изменение опубликованной статьи «${article.title}»`,
    metadata: { articleId: article.id },
    ip: meta.ip,
    requestId: meta.requestId,
  });
  return getProposal(id);
}

export function getProposal(id) {
  return getDb().prepare('SELECT * FROM edit_proposals WHERE id = ?').get(id) ?? null;
}

export function approveProposal(actor, proposal, comment, meta = {}) {
  if (proposal.status !== 'pending') throw new HttpError(409, 'INVALID_STATE', 'Предложение уже обработано');
  const article = getArticle(proposal.article_id);
  if (!article || article.status !== 'published') throw new HttpError(409, 'INVALID_STATE', 'Статья не опубликована');
  const index = listAllUnitsIndex();
  const author = getUser(article.author_id);
  if (!canModerateArticle(actor, article, author, index)) throw new HttpError(403, 'FORBIDDEN', 'Вы не являетесь проверяющим этой статьи');
  const cleanComment = stringField(comment ?? '', { field: 'Комментарий', max: 1000 }) || null;
  const now = nowIso();
  const db = getDb();
  const proposalTagIds = parseJson(proposal.tag_ids, []);
  const finalTagIds = validateTagIdsForUnit(
    article.unit_id,
    proposalTagIds.length ? proposalTagIds : resolveLegacyTagNames(actor, article.unit_id, parseJson(proposal.tags, []))
  );
  tx(() => {
    db.prepare(
      `UPDATE articles SET title = ?, summary = ?, content = ?, updated_at = ? WHERE id = ?`
    ).run(proposal.title, proposal.summary, proposal.content, now, article.id);
    replaceArticleTags(article.id, finalTagIds, actor.id, article.unit_id);
  });
  const updatedArticle = getArticle(article.id);
  const res = recordPublishedRevision(updatedArticle, actor.id, { eventType: 'update', changeNote: proposal.comment }, meta);
  db.prepare(
    `UPDATE edit_proposals SET status = 'approved', reviewed_by = ?, reviewed_at = ?, review_comment = ? WHERE id = ?`
  ).run(actor.id, now, cleanComment, proposal.id);
  audit({
    actor,
    action: 'proposal.approved',
    category: 'moderation',
    entityType: 'proposal',
    entityId: proposal.id,
    message: `Изменение статьи «${article.title}» одобрено`,
    metadata: { articleId: article.id, revisionId: res.revisionId, comment: cleanComment },
    ip: meta.ip,
    requestId: meta.requestId,
  });
  return { status: 'approved' };
}

export function rejectProposal(actor, proposal, comment, meta = {}) {
  if (proposal.status !== 'pending') throw new HttpError(409, 'INVALID_STATE', 'Предложение уже обработано');
  const article = getArticle(proposal.article_id);
  const index = listAllUnitsIndex();
  const author = article ? getUser(article.author_id) : null;
  if (!article || !canModerateArticle(actor, article, author, index)) throw new HttpError(403, 'FORBIDDEN', 'Вы не являетесь проверяющим этой статьи');
  const cleanComment = stringField(comment, { field: 'Комментарий', required: true, min: 3, max: 1000 });
  const now = nowIso();
  getDb()
    .prepare(`UPDATE edit_proposals SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_comment = ? WHERE id = ?`)
    .run(actor.id, now, cleanComment, proposal.id);
  audit({
    actor,
    action: 'proposal.rejected',
    category: 'moderation',
    severity: 'warn',
    entityType: 'proposal',
    entityId: proposal.id,
    message: `Изменение статьи «${article.title}» отклонено`,
    metadata: { articleId: article.id, comment: cleanComment },
    ip: meta.ip,
    requestId: meta.requestId,
  });
  return { status: 'rejected' };
}

export function listAttachments(articleId) {
  return getDb().prepare('SELECT * FROM attachments WHERE article_id = ? ORDER BY id ASC').all(articleId);
}

export function serializeAttachment(row, canDownload) {
  return {
    id: row.id,
    article_id: row.article_id,
    original_name: row.original_name,
    mime: row.mime,
    size: row.size,
    created_at: row.created_at,
    uploaded_by: row.uploaded_by,
    can_download: Boolean(canDownload),
    is_image: /^image\/(png|jpeg|gif|webp|bmp|avif)$/i.test(row.mime),
  };
}

export function articleDetailFor(actor, articleId) {
  const article = getArticle(articleId);
  if (!article) throw new HttpError(404, 'NOT_FOUND', 'Статья не найдена');
  const db = getDb();
  const author = getUser(article.author_id);
  const index = listAllUnitsIndex();
  if (!author || !canViewArticle(actor, article, author, index)) {
    throw new HttpError(404, 'NOT_FOUND', 'Статья не найдена или недоступна');
  }
  const unit = getUnit(article.unit_id);
  const reviewer = article.reviewed_by ? getUser(article.reviewed_by) : null;
  const supervisorId = article.status === 'pending' ? supervisorUserId(author, index) : null;
  const moderator = reviewer ?? (supervisorId ? getUser(supervisorId) : null);
  const permissions = permissionsForArticle(actor, article, author, index);
  const tagRefs = getArticleTagRefs(article.id);
  const tagIds = tagRefs.map((tag) => tag.id);
  const tags = tagRefs.map((tag) => tag.name);
  const readPolicy = parseJson(article.read_policy, { level: 'all' });
  const exportPolicy = parseJson(article.export_policy, { level: 'unit' });
  const filesPolicy = parseJson(article.files_policy, { level: 'unit' });
  const attachments = listAttachments(article.id).map((a) => serializeAttachment(a, permissions.can_download_files));
  const pendingProposal = db
    .prepare(
      `SELECT p.*, u.full_name AS proposer_name, u.login AS proposer_login
       FROM edit_proposals p JOIN users u ON u.id = p.proposer_id
       WHERE p.article_id = ? AND p.status = 'pending' ORDER BY p.id DESC LIMIT 1`
    )
    .get(article.id);
  const currentRevisionId = article.published_revision_id;
  const currentRevision = currentRevisionId
    ? db.prepare('SELECT revision_number FROM article_revisions WHERE id = ?').get(currentRevisionId)
    : null;
  const maxRevision = db.prepare('SELECT COALESCE(MAX(revision_number), 0) AS n FROM article_revisions WHERE article_id = ?').get(article.id);
  const isAuthor = actor.id === article.author_id;

  return {
    article: {
      id: article.id,
      unit_id: article.unit_id,
      author_id: article.author_id,
      title: article.title,
      summary: article.summary,
      content: article.content,
      tags,
      tag_ids: tagIds,
      tag_refs: tagRefs,
      status: article.status,
      created_at: article.created_at,
      updated_at: article.updated_at,
      submitted_at: article.submitted_at,
      reviewed_by: article.reviewed_by,
      reviewed_at: article.reviewed_at,
      review_comment: article.review_comment,
      published_at: article.published_at,
      first_published_at: article.first_published_at,
      version: maxRevision.n,
      current_version: currentRevision?.revision_number ?? null,
      is_author: isAuthor,
      author: {
        ...publicUserBrief(author),
        email: author.email || '',
        unit_id: author.unit_id,
      },
      unit: unit ? { id: unit.id, name: unit.name, type: unit.type } : null,
      breadcrumbs: breadcrumbsFor(article.unit_id, index),
      reviewer: reviewer ? publicUserBrief(reviewer) : null,
      moderator: moderator ? publicUserBrief(moderator) : null,
      policies: { read: readPolicy, export: exportPolicy, files: filesPolicy },
      access_labels: {
        read: describePolicy(readPolicy, index, article.unit_id),
        export: describePolicy(exportPolicy, index, article.unit_id),
        files: describePolicy(filesPolicy, index, article.unit_id),
        owner_unit: unit?.name ?? '',
      },
      attachments,
      proposal: (() => {
        if (!pendingProposal) return null;
        let proposalTagIds = parseJson(pendingProposal.tag_ids, []);
        if (!proposalTagIds.length) {
          const names = parseJson(pendingProposal.tags, []);
          proposalTagIds = resolveLegacyTagNames(actor, article.unit_id, names);
        }
        const proposalTagRefs = getTagRefsByIds(proposalTagIds);
        const proposalTagNames = proposalTagRefs.length ? proposalTagRefs.map((t) => t.name) : parseJson(pendingProposal.tags, []);
        return {
            id: pendingProposal.id,
            proposer_id: pendingProposal.proposer_id,
            proposer_name: pendingProposal.proposer_name,
            title: pendingProposal.title,
            summary: pendingProposal.summary,
            content: pendingProposal.content,
            tags: proposalTagNames,
            tag_ids: proposalTagIds,
            tag_refs: proposalTagRefs,
            comment: pendingProposal.comment,
            created_at: pendingProposal.created_at,
          };
      })(),
    },
    permissions,
  };
}

export function articleCard(article, index = null) {
  const idx = index ?? listAllUnitsIndex();
  const author = getUser(article.author_id);
  const unit = idx.byId.get(article.unit_id);
  const summary = article.summary || '';
  const tagRefs = getArticleTagRefs(article.id);
  return {
    id: article.id,
    title: article.title,
    summary,
    status: article.status,
    unit_id: article.unit_id,
    unit_name: unit?.name ?? 'Без подразделения',
    unit_type: unit?.type ?? 'division',
    author_id: article.author_id,
    author_name: author?.full_name ?? 'Неизвестный автор',
    author_title: author?.title ?? '',
    tags: tagRefs.length ? tagRefs.map((tag) => tag.name) : parseJson(article.tags, []),
    tag_ids: tagRefs.map((tag) => tag.id),
    tag_refs: tagRefs,
    published_at: article.published_at,
    first_published_at: article.first_published_at,
    created_at: article.created_at,
    updated_at: article.updated_at,
    submitted_at: article.submitted_at,
    reviewed_at: article.reviewed_at,
    review_comment: article.review_comment,
    version: 0,
  };
}

export function canAccessPublished(article, actor, index = null) {
  const idx = index ?? listAllUnitsIndex();
  const author = getUser(article.author_id);
  return Boolean(author && canViewArticle(actor, article, author, idx));
}

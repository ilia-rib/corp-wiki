import { audit } from './audit.mjs';
import { getDb } from './db.mjs';
import { HttpError, nowIso, stringField } from './util.mjs';
import {
  buildUnitIndex,
  canCreateArticleInUnit,
  descendantIds,
  listUnits,
} from './permissions.mjs';

export const MAX_ARTICLE_TAGS = 20;

export function normalizeTagName(value) {
  const raw = typeof value === 'string' ? value : '';
  const name = raw.trim().replace(/^#+/, '').replace(/\s+/g, ' ');
  if (name.length < 2) throw new HttpError(400, 'VALIDATION_ERROR', 'Название метки: минимум 2 символа');
  if (name.length > 40) throw new HttpError(400, 'VALIDATION_ERROR', 'Название метки: максимум 40 символов');
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new HttpError(400, 'VALIDATION_ERROR', 'Название метки содержит недопустимые символы');
  return { name, nameKey: name.toLocaleLowerCase('ru-RU') };
}

export function getTagRow(id) {
  return getDb().prepare('SELECT * FROM tags WHERE id = ?').get(id) ?? null;
}

export function tagScope(row) {
  return row.unit_id === 0 ? 'global' : 'local';
}

function serializeTagRow(row, actor = null) {
  const canonical = row.scope ?? tagScope(row);
  return {
    id: row.id,
    name: row.name,
    scope: canonical,
    unit_id: row.unit_id,
    unit_name: row.unit_id === 0 ? null : row.unit_name ?? null,
    description: row.description ?? '',
    usage_count: Number(row.usage_count ?? 0),
    created_by: row.created_by ?? null,
    created_by_name: row.created_by_name ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    can_manage: actor ? canManageTag(actor, row) : false,
  };
}

export function canManageTag(actor, tag) {
  if (!actor) return false;
  if (actor.role === 'admin') return true;
  if (actor.role !== 'manager' || !actor.unit_id || tag.unit_id === 0) return false;
  const index = buildUnitIndex(listUnits());
  return descendantIds(actor.unit_id, index).has(tag.unit_id);
}

export function canCreateLocalTag(actor, unitId) {
  if (!actor || !Number.isInteger(unitId) || unitId <= 0) return false;
  const index = buildUnitIndex(listUnits());
  if (!index.byId.has(unitId)) return false;
  return canCreateArticleInUnit(actor, unitId, index);
}

export function listTagsForUser(actor) {
  const rows = getDb()
    .prepare(
      `SELECT t.id, t.name, t.name_key, t.unit_id, t.description, t.created_by, t.created_at, t.updated_at,
              un.name AS unit_name, cu.full_name AS created_by_name, COUNT(at.article_id) AS usage_count,
              CASE WHEN t.unit_id = 0 THEN 'global' ELSE 'local' END AS scope
       FROM tags t
       LEFT JOIN units un ON un.id = t.unit_id
       LEFT JOIN users cu ON cu.id = t.created_by
       LEFT JOIN article_tags at ON at.tag_id = t.id
       GROUP BY t.id
       ORDER BY CASE WHEN t.unit_id = 0 THEN 0 ELSE 1 END, t.name_key COLLATE NOCASE`
    )
    .all();
  return rows.map((row) => serializeTagRow(row, actor));
}

export function getArticleTagRefs(articleId) {
  const rows = getDb()
    .prepare(
      `SELECT t.id, t.name, t.unit_id, t.description, un.name AS unit_name, at.created_at AS attached_at,
              CASE WHEN t.unit_id = 0 THEN 'global' ELSE 'local' END AS scope
       FROM article_tags at
       JOIN tags t ON t.id = at.tag_id
       LEFT JOIN units un ON un.id = t.unit_id
       WHERE at.article_id = ?
       ORDER BY CASE WHEN t.unit_id = 0 THEN 0 ELSE 1 END, t.name_key COLLATE NOCASE`
    )
    .all(articleId);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    scope: row.scope,
    unit_id: row.unit_id,
    unit_name: row.unit_id === 0 ? null : row.unit_name ?? null,
    description: row.description ?? '',
  }));
}

export function getArticleTagIds(articleId) {
  return getDb().prepare('SELECT tag_id FROM article_tags WHERE article_id = ? ORDER BY tag_id').all(articleId).map((r) => r.tag_id);
}

export function getTagNamesByIds(tagIds) {
  const db = getDb();
  const names = [];
  for (const id of tagIds) {
    const row = db.prepare('SELECT name FROM tags WHERE id = ?').get(id);
    if (row) names.push(row.name);
  }
  return names;
}

export function getTagRefsByIds(tagIds) {
  const db = getDb();
  const refs = [];
  for (const id of tagIds) {
    const row = db
      .prepare(
        `SELECT t.id, t.name, t.unit_id, t.description, un.name AS unit_name,
                CASE WHEN t.unit_id = 0 THEN 'global' ELSE 'local' END AS scope
         FROM tags t LEFT JOIN units un ON un.id = t.unit_id WHERE t.id = ?`
      )
      .get(id);
    if (row) refs.push({ id: row.id, name: row.name, scope: row.scope, unit_id: row.unit_id, unit_name: row.unit_id === 0 ? null : row.unit_name ?? null, description: row.description ?? '' });
  }
  return refs;
}

/** Строгий разбор tag_ids из JSON-тела запроса. */
export function parseTagIdsInput(raw) {
  if (raw === undefined || raw === null) return [];
  let values;
  if (Array.isArray(raw)) values = raw;
  else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try { values = JSON.parse(trimmed); } catch { throw new HttpError(400, 'VALIDATION_ERROR', 'Некорректный список меток'); }
    } else values = trimmed.split(',');
  } else if (typeof raw === 'number') values = [raw];
  else throw new HttpError(400, 'VALIDATION_ERROR', 'Некорректный список меток');
  if (!Array.isArray(values)) throw new HttpError(400, 'VALIDATION_ERROR', 'Некорректный список меток');
  const result = [];
  const seen = new Set();
  for (const value of values) {
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'VALIDATION_ERROR', 'Некорректный идентификатор метки');
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  if (result.length > MAX_ARTICLE_TAGS) throw new HttpError(400, 'VALIDATION_ERROR', `К статье можно применить не более ${MAX_ARTICLE_TAGS} меток`);
  return result;
}

/** Мягкий разбор tag_ids из query-параметров списков и поиска. */
export function parseTagIdsQuery(raw) {
  if (!raw) return [];
  return [...new Set(String(raw).split(',').map((v) => Number(v.trim())).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 30);
}

export function validateTagIdsForUnit(unitId, tagIds) {
  if (!tagIds.length) return [];
  const db = getDb();
  const result = [];
  for (const id of tagIds) {
    const row = db.prepare('SELECT * FROM tags WHERE id = ?').get(id);
    if (!row) throw new HttpError(400, 'TAG_NOT_FOUND', `Метка #${id} не найдена`);
    if (row.unit_id !== 0 && row.unit_id !== unitId) {
      const unit = db.prepare('SELECT name FROM units WHERE id = ?').get(row.unit_id);
      throw new HttpError(400, 'TAG_SCOPE_INVALID', `Локальная метка «${row.name}» относится к подразделению «${unit?.name ?? 'другое'}» и не может применяться вне него`);
    }
    result.push(id);
  }
  return result;
}

/**
 * Совместимость со старыми клиентами и импортом: массив имён превращается
 * в идентификаторы. Существующая глобальная метка находится по имени; если
 * её нет — создаётся локальная метка подразделения статьи. Пользователь может
 * делать это только в тех подразделениях, где ему разрешено создавать статьи.
 */
export function resolveLegacyTagNames(actor, unitId, rawNames) {
  let names = [];
  if (Array.isArray(rawNames)) names = rawNames;
  else if (typeof rawNames === 'string') names = rawNames.split(',');
  else if (rawNames !== undefined && rawNames !== null) throw new HttpError(400, 'VALIDATION_ERROR', 'Некорректный список меток');
  const db = getDb();
  const ids = [];
  const seen = new Set();
  for (const raw of names) {
    if (typeof raw !== 'string') continue;
    const trimmedRaw = raw.trim().replace(/^#+/, '');
    if (!trimmedRaw) continue;
    const { name, nameKey } = normalizeTagName(trimmedRaw);
    let tag = db.prepare('SELECT * FROM tags WHERE name_key = ? AND unit_id IN (0, ?) ORDER BY CASE WHEN unit_id = 0 THEN 0 ELSE 1 END LIMIT 1').get(nameKey, unitId);
    if (!tag) {
      if (!canCreateLocalTag(actor, unitId)) throw new HttpError(403, 'FORBIDDEN', 'Недостаточно прав для создания локальной метки в этом подразделении');
      const now = nowIso();
      try {
        const res = db
          .prepare('INSERT INTO tags (name, name_key, unit_id, description, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(name, nameKey, unitId, '', actor?.id ?? null, now, now);
        tag = getTagRow(Number(res.lastInsertRowid));
        audit({
          actor,
          action: 'tag.created',
          category: 'tags',
          entityType: 'tag',
          entityId: tag.id,
          message: `Создана локальная метка «${name}»`,
          metadata: { unitId, name, auto: true },
        });
      } catch (err) {
        if (!/UNIQUE constraint failed/i.test(String(err.message))) throw err;
        tag = db.prepare('SELECT * FROM tags WHERE name_key = ? AND unit_id = ?').get(nameKey, unitId);
      }
    }
    if (tag && !seen.has(tag.id)) {
      seen.add(tag.id);
      ids.push(tag.id);
    }
    if (ids.length > MAX_ARTICLE_TAGS) throw new HttpError(400, 'VALIDATION_ERROR', `К статье можно применить не более ${MAX_ARTICLE_TAGS} меток`);
  }
  return ids;
}

/** Возвращает итоговый набор id меток для статьи или null, если поле не передано. */
export function resolveTagInputForUnit(actor, unitId, input, { existingIds = [] } = {}) {
  if (input.tag_ids !== undefined) return validateTagIdsForUnit(unitId, parseTagIdsInput(input.tag_ids));
  if (input.tags !== undefined) return validateTagIdsForUnit(unitId, resolveLegacyTagNames(actor, unitId, input.tags));
  return null;
}

/** Заменяет набор меток статьи и синхронизирует кэш имён в articles.tags. */
export function replaceArticleTags(articleId, tagIds, actorId, unitId) {
  const db = getDb();
  const finalIds = [...new Set(tagIds)];
  const rows = [];
  for (const id of finalIds) {
    const row = getTagRow(id);
    if (!row) throw new HttpError(400, 'TAG_NOT_FOUND', `Метка #${id} не найдена`);
    if (row.unit_id !== 0 && row.unit_id !== unitId) throw new HttpError(400, 'TAG_SCOPE_INVALID', `Локальная метка «${row.name}» не относится к подразделению статьи`);
    rows.push(row);
  }
  db.prepare('DELETE FROM article_tags WHERE article_id = ?').run(articleId);
  const now = nowIso();
  const insert = db.prepare('INSERT INTO article_tags (article_id, tag_id, created_at, added_by) VALUES (?, ?, ?, ?)');
  for (const row of rows) insert.run(articleId, row.id, now, actorId);
  const names = getArticleTagRefs(articleId).map((tag) => tag.name);
  db.prepare('UPDATE articles SET tags = ? WHERE id = ?').run(JSON.stringify(names), articleId);
  return names;
}

export function filterIdsForUnit(tagIds, unitId) {
  const db = getDb();
  const result = [];
  for (const id of tagIds) {
    const row = db.prepare('SELECT unit_id FROM tags WHERE id = ?').get(id);
    if (row && (row.unit_id === 0 || row.unit_id === unitId)) result.push(id);
  }
  return result;
}

export function createTagRow({ actor, unitId, name: rawName, description = '' }) {
  const db = getDb();
  const { name, nameKey } = normalizeTagName(rawName);
  const descriptionText = stringField(description ?? '', { field: 'Описание метки', max: 300 });
  if (unitId === 0) {
    const localConflict = db.prepare('SELECT id, name FROM tags WHERE name_key = ? AND unit_id != 0 LIMIT 1').get(nameKey);
    if (localConflict) throw new HttpError(409, 'TAG_NAME_CONFLICT', `Имя «${name}» уже используется локальной меткой. Переименуйте её перед созданием глобальной`);
  } else {
    const globalConflict = db.prepare('SELECT id FROM tags WHERE name_key = ? AND unit_id = 0').get(nameKey);
    if (globalConflict) throw new HttpError(409, 'TAG_NAME_CONFLICT', `Имя «${name}» уже занято глобальной меткой`);
  }
  const existing = db.prepare('SELECT id FROM tags WHERE unit_id = ? AND name_key = ?').get(unitId, nameKey);
  if (existing) throw new HttpError(409, 'TAG_EXISTS', unitId === 0 ? `Глобальная метка «${name}» уже существует` : `Локальная метка «${name}» уже есть в этом подразделении`);
  const now = nowIso();
  const res = db
    .prepare('INSERT INTO tags (name, name_key, unit_id, description, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(name, nameKey, unitId, descriptionText, actor?.id ?? null, now, now);
  return getTagRow(Number(res.lastInsertRowid));
}

export function updateTagRow({ actor, tag, name: rawName, description }) {
  const db = getDb();
  const { name, nameKey } = normalizeTagName(rawName);
  const descriptionText = description === undefined
    ? tag.description
    : stringField(description ?? '', { field: 'Описание метки', max: 300 });
  if (tag.unit_id === 0) {
    const localConflict = db.prepare('SELECT id, name FROM tags WHERE name_key = ? AND unit_id != 0 AND id != ? LIMIT 1').get(nameKey, tag.id);
    if (localConflict) throw new HttpError(409, 'TAG_NAME_CONFLICT', `Имя «${name}» уже используется локальной меткой. Переименуйте её перед переименованием глобальной`);
  } else {
    const globalConflict = db.prepare('SELECT id FROM tags WHERE name_key = ? AND unit_id = 0 AND id != ?').get(nameKey, tag.id);
    if (globalConflict) throw new HttpError(409, 'TAG_NAME_CONFLICT', `Имя «${name}» уже занято глобальной меткой`);
  }
  const duplicate = db.prepare('SELECT id FROM tags WHERE unit_id = ? AND name_key = ? AND id != ?').get(tag.unit_id, nameKey, tag.id);
  if (duplicate) throw new HttpError(409, 'TAG_EXISTS', 'Метка с таким названием уже существует в этой области');
  db.prepare('UPDATE tags SET name = ?, name_key = ?, description = ?, updated_at = ? WHERE id = ?').run(name, nameKey, descriptionText, nowIso(), tag.id);
  const updated = getTagRow(tag.id);
  // Обновляем кэш имён в статьях, где используется метка.
  const articleIds = db.prepare('SELECT article_id FROM article_tags WHERE tag_id = ?').all(tag.id);
  for (const { article_id: articleId } of articleIds) {
    const names = getArticleTagRefs(articleId).map((t) => t.name);
    db.prepare('UPDATE articles SET tags = ? WHERE id = ?').run(JSON.stringify(names), articleId);
  }
  return updated;
}

export function deleteTagRow(tag) {
  const db = getDb();
  const usage = Number(db.prepare('SELECT COUNT(*) AS n FROM article_tags WHERE tag_id = ?').get(tag.id).n);
  const affectedIds = db.prepare('SELECT article_id FROM article_tags WHERE tag_id = ?').all(tag.id).map((r) => r.article_id);
  db.prepare('DELETE FROM tags WHERE id = ?').run(tag.id);
  // После каскадного удаления article_tags обновляем кэш имён затронутых статей.
  for (const id of affectedIds) {
    const names = getArticleTagRefs(id).map((t) => t.name);
    db.prepare('UPDATE articles SET tags = ? WHERE id = ?').run(JSON.stringify(names), id);
  }
  return usage;
}

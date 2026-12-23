import { getDb } from './db.mjs';
import { HttpError, parseJson, toInt, uniqueStrings } from './util.mjs';

export const POLICY_LEVELS = ['all', 'unit', 'management', 'author', 'custom'];

export function listUnits() {
  return getDb().prepare('SELECT * FROM units ORDER BY sort_order ASC, id ASC').all();
}

export function getUnit(id) {
  return getDb().prepare('SELECT * FROM units WHERE id = ?').get(id) ?? null;
}

export function buildUnitIndex(units = listUnits()) {
  const byId = new Map(units.map((u) => [u.id, u]));
  const children = new Map();
  for (const u of units) {
    const key = u.parent_id ?? 0;
    if (!children.has(key)) children.set(key, []);
    children.get(key).push(u);
  }
  return { byId, children, units };
}

export function descendantIds(unitId, index) {
  const result = new Set();
  const stack = [unitId];
  while (stack.length) {
    const id = stack.pop();
    if (result.has(id)) continue;
    result.add(id);
    for (const child of index.children.get(id) ?? []) stack.push(child.id);
  }
  return result;
}

export function isAncestor(ancestorId, descendantId, index) {
  let current = index.byId.get(descendantId);
  let guard = 0;
  while (current && guard < 1000) {
    if (current.id === ancestorId) return true;
    current = current.parent_id ? index.byId.get(current.parent_id) : null;
    guard += 1;
  }
  return false;
}

export function unitChain(unitId, index) {
  const result = [];
  let current = index.byId.get(unitId);
  let guard = 0;
  while (current && guard < 1000) {
    result.push(current);
    current = current.parent_id ? index.byId.get(current.parent_id) : null;
    guard += 1;
  }
  return result;
}

export function breadcrumbsFor(unitId, index) {
  return unitChain(unitId, index)
    .reverse()
    .map((u) => ({ id: u.id, name: u.name, type: u.type }));
}

export function wouldCreateCycle(unitId, newParentId, index) {
  if (!unitId || !newParentId) return false;
  if (unitId === newParentId) return true;
  let current = index.byId.get(newParentId);
  let guard = 0;
  while (current && guard < 1000) {
    if (current.id === unitId) return true;
    current = current.parent_id ? index.byId.get(current.parent_id) : null;
    guard += 1;
  }
  return false;
}

/**
 * Ближайший руководитель, который модерирует материалы пользователя.
 * Для сотрудника — руководитель его подразделения (или ближайшего родительского),
 * для руководителя — руководитель родительского подразделения.
 * У администратора и руководителя верхнего уровня проверяющего нет.
 */
export function supervisorUserId(user, index) {
  if (!user || user.role === 'admin') return null;
  if (!user.unit_id) return null;
  let current = index.byId.get(user.unit_id);
  if (user.role === 'manager') {
    current = current?.parent_id ? index.byId.get(current.parent_id) : null;
  }
  let guard = 0;
  while (current && guard < 1000) {
    if (current.head_user_id && current.head_user_id !== user.id) return current.head_user_id;
    current = current.parent_id ? index.byId.get(current.parent_id) : null;
    guard += 1;
  }
  return null;
}

export function normalizePolicy(input, fallback = { level: 'all' }) {
  const src = input && typeof input === 'object' ? input : fallback;
  const level = POLICY_LEVELS.includes(src.level) ? src.level : fallback.level;
  const policy = { level };
  if (level === 'custom') {
    // Нормализуем числовые идентификаторы.
    policy.unit_ids = uniqueStrings(
      (Array.isArray(src.unit_ids) ? src.unit_ids : [])
        .map((v) => toInt(v))
        .filter((v) => Number.isInteger(v) && v > 0)
        .map(String)
    ).map(Number).slice(0, 200);
    policy.user_ids = uniqueStrings(
      (Array.isArray(src.user_ids) ? src.user_ids : [])
        .map((v) => toInt(v))
        .filter((v) => Number.isInteger(v) && v > 0)
        .map(String)
    ).map(Number).slice(0, 500);
    if (policy.unit_ids.length === 0 && policy.user_ids.length === 0) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Для выбранного доступа укажите хотя бы одно подразделение или сотрудника');
    }
  }
  return policy;
}

export function validatePolicyReferences(policy) {
  if (policy.level !== 'custom') return;
  const db = getDb();
  for (const id of policy.unit_ids ?? []) {
    if (!db.prepare('SELECT 1 FROM units WHERE id = ?').get(id)) {
      throw new HttpError(400, 'VALIDATION_ERROR', `Подразделение #${id} не найдено`);
    }
  }
  for (const id of policy.user_ids ?? []) {
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) {
      throw new HttpError(400, 'VALIDATION_ERROR', `Пользователь #${id} не найден`);
    }
  }
}

/**
 * Проверка политики доступа (чтение / экспорт PDF / скачивание файлов).
 * Администратор и автор всегда имеют доступ; руководители подчинённых
 * подразделений входят в «своё подразделение» и в «руководство».
 */
export function policyAllows(policyInput, actor, author, articleUnitId, index) {
  if (!actor) return false;
  if (actor.role === 'admin') return true;
  if (author && actor.id === author.id) return true;
  const policy = typeof policyInput === 'string' ? parseJson(policyInput, { level: 'author' }) : policyInput ?? { level: 'author' };
  const actorUnitId = actor.unit_id;
  switch (policy.level) {
    case 'all':
      return true;
    case 'unit': {
      if (!actorUnitId) return false;
      if (isAncestor(articleUnitId, actorUnitId, index)) return true;
      if (actor.role === 'manager' && isAncestor(actorUnitId, articleUnitId, index)) return true;
      return false;
    }
    case 'management': {
      if (!actorUnitId || actor.role !== 'manager') return false;
      return isAncestor(actorUnitId, articleUnitId, index);
    }
    case 'author':
      return false;
    case 'custom': {
      if ((policy.user_ids ?? []).includes(actor.id)) return true;
      if (actorUnitId) {
        for (const unitId of policy.unit_ids ?? []) {
          if (index.byId.has(unitId) && isAncestor(unitId, actorUnitId, index)) return true;
        }
        if (actor.role === 'manager') {
          for (const unitId of policy.unit_ids ?? []) {
            if (index.byId.has(unitId) && isAncestor(actorUnitId, unitId, index)) return true;
          }
        }
      }
      return false;
    }
    default:
      return false;
  }
}

export function describePolicy(policyInput, index, authorUnitId) {
  const policy = typeof policyInput === 'string' ? parseJson(policyInput, { level: 'author' }) : policyInput ?? { level: 'author' };
  switch (policy.level) {
    case 'all':
      return 'Все сотрудники';
    case 'unit': {
      const unit = index.byId.get(authorUnitId);
      return unit ? `Сотрудники «${unit.name}» (с вложенными) и руководство` : 'Сотрудники подразделения автора';
    }
    case 'management':
      return 'Только руководство и автор';
    case 'author':
      return 'Только автор';
    case 'custom':
      return `Выбранные подразделения (${(policy.unit_ids ?? []).length}) и сотрудники (${(policy.user_ids ?? []).length})`;
    default:
      return 'Недоступно';
  }
}

export function canModerateArticle(actor, article, author, index) {
  if (!actor) return false;
  if (actor.role === 'admin') return true;
  if (actor.role !== 'manager' || actor.id === article.author_id) return false;
  return supervisorUserId(author, index) === actor.id;
}

export function canViewArticle(actor, article, author, index) {
  if (!actor) return false;
  if (actor.role === 'admin') return true;
  if (actor.id === article.author_id) return true;
  if (article.status !== 'published') return canModerateArticle(actor, article, author, index);
  return policyAllows(article.read_policy, actor, author, article.unit_id, index);
}

export function canExportArticle(actor, article, author, index) {
  if (!canViewArticle(actor, article, author, index)) return false;
  if (article.status !== 'published') {
    return actor.role === 'admin' || actor.id === article.author_id || canModerateArticle(actor, article, author, index);
  }
  return policyAllows(article.export_policy, actor, author, article.unit_id, index);
}

export function canDownloadFiles(actor, article, author, index) {
  if (!canViewArticle(actor, article, author, index)) return false;
  if (article.status !== 'published') return true;
  return policyAllows(article.files_policy, actor, author, article.unit_id, index);
}

export function directEditAllowed(actor, article, author, index) {
  if (!actor) return false;
  if (actor.role === 'admin') return true;
  if (article.status !== 'published') {
    return actor.id === article.author_id || canModerateArticle(actor, article, author, index);
  }
  if (actor.id === article.author_id) return supervisorUserId(author, index) === null;
  return canModerateArticle(actor, article, author, index) && canViewArticle(actor, article, author, index);
}

export function permissionsForArticle(actor, article, author, index) {
  const isAuthor = actor.id === article.author_id;
  const canView = canViewArticle(actor, article, author, index);
  const canModerate = canModerateArticle(actor, article, author, index);
  const directEdit = canView && directEditAllowed(actor, article, author, index);
  const published = article.status === 'published';
  const editable = directEdit && article.status !== 'pending';
  return {
    can_view: canView,
    can_edit: editable,
    can_propose_edit: Boolean(canView && published && isAuthor && !directEdit),
    can_submit: (article.status === 'draft' || article.status === 'rejected') && (isAuthor || actor.role === 'admin'),
    can_withdraw: article.status === 'pending' && isAuthor,
    // Право проверять материалы в рамках своей зоны (включая предложенные правки опубликованных статей).
    can_moderate: canModerate,
    can_delete: actor.role === 'admin' || (isAuthor && (article.status === 'draft' || article.status === 'rejected')),
    can_export: canExportArticle(actor, article, author, index),
    can_download_files: canDownloadFiles(actor, article, author, index),
    // Видимость опубликованной статьи автор может менять напрямую, не дожидаясь правки текста.
    can_change_access: (isAuthor || actor.role === 'admin') && article.status !== 'pending',
    can_manage_attachments: editable,
  };
}

export function canCreateUser(actor, role, unitId, index) {
  if (!actor) return false;
  if (actor.role === 'admin') {
    if (role === 'admin') return true;
    if (!['employee', 'manager'].includes(role)) return false;
    return Number.isInteger(unitId) && index.byId.has(unitId);
  }
  if (!['employee', 'manager'].includes(role)) return false;
  if (!Number.isInteger(unitId) || !index.byId.has(unitId)) return false;
  if (actor.role !== 'manager' || !actor.unit_id) return false;
  if (!descendantIds(actor.unit_id, index).has(unitId)) return false;
  if (role === 'manager') return unitId !== actor.unit_id;
  return true;
}

export function canManageUser(actor, target, index) {
  if (!actor || !target || actor.id === target.id) return false;
  if (actor.role === 'admin') return true;
  if (actor.role !== 'manager' || !actor.unit_id || target.role === 'admin' || !target.unit_id) return false;
  if (!descendantIds(actor.unit_id, index).has(target.unit_id)) return false;
  if (target.role === 'manager' && target.unit_id === actor.unit_id) return false;
  return true;
}

export function canRenameUnit(actor, unitId, index) {
  if (!actor) return false;
  if (actor.role === 'admin') return true;
  if (actor.role !== 'manager' || !actor.unit_id) return false;
  return descendantIds(actor.unit_id, index).has(unitId);
}

export function canCreateArticleInUnit(actor, unitId, index) {
  if (!actor || !index.byId.has(unitId)) return false;
  if (actor.role === 'admin') return true;
  if (!actor.unit_id) return false;
  if (actor.role === 'manager') return descendantIds(actor.unit_id, index).has(unitId);
  return actor.unit_id === unitId;
}

export function moderationAuthorFilter(actor, index) {
  if (actor.role === 'admin') return () => true;
  if (actor.role !== 'manager') return () => false;
  return (author) => supervisorUserId(author, index) === actor.id;
}

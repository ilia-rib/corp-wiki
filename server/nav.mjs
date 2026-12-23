import { getDb } from './db.mjs';
import {
  buildUnitIndex,
  canModerateArticle,
  canViewArticle,
  descendantIds,
  listUnits,
} from './permissions.mjs';
import { nowIso, parseJson } from './util.mjs';

export function getNavData(user) {
  const db = getDb();
  const units = listUnits();
  const index = buildUnitIndex(units);
  const users = db.prepare('SELECT * FROM users').all();
  const userById = new Map(users.map((u) => [u.id, u]));
  const articles = db.prepare('SELECT * FROM articles').all();
  const published = articles.filter((a) => a.status === 'published');

  const directCounts = new Map();
  for (const unit of units) directCounts.set(unit.id, 0);
  for (const article of published) {
    const author = userById.get(article.author_id);
    if (author && canViewArticle(user, article, author, index)) {
      directCounts.set(article.unit_id, (directCounts.get(article.unit_id) ?? 0) + 1);
    }
  }

  const directUnread = new Map();
  const unreadRows = db
    .prepare(
      `SELECT n.id, n.article_id, n.created_at, a.unit_id, a.author_id, a.status, a.read_policy
       FROM notifications n JOIN articles a ON a.id = n.article_id
       WHERE n.user_id = ? AND n.read_at IS NULL`
    )
    .all(user.id);
  for (const row of unreadRows) {
    if (row.status !== 'published') continue;
    const author = userById.get(row.author_id);
    if (!author || !canViewArticle(user, row, author, index)) continue;
    directUnread.set(row.unit_id, (directUnread.get(row.unit_id) ?? 0) + 1);
  }

  // Агрегируем непрочитанные по поддереву снизу вверх.
  const unreadSubtree = new Map();
  function calcUnread(unitId) {
    let total = directUnread.get(unitId) ?? 0;
    for (const child of index.children.get(unitId) ?? []) total += calcUnread(child.id);
    unreadSubtree.set(unitId, total);
    return total;
  }
  for (const root of index.children.get(0) ?? []) calcUnread(root.id);

  const headById = new Map(users.map((u) => [u.id, u]));
  const navUnits = units.map((u) => {
    const head = u.head_user_id ? headById.get(u.head_user_id) : null;
    return {
      id: u.id,
      name: u.name,
      type: u.type,
      parent_id: u.parent_id,
      description: u.description ?? '',
      head_user_id: u.head_user_id,
      head_name: head?.full_name ?? null,
      unread: unreadSubtree.get(u.id) ?? 0,
      direct_unread: directUnread.get(u.id) ?? 0,
      article_count: directCounts.get(u.id) ?? 0,
      children_count: (index.children.get(u.id) ?? []).length,
    };
  });

  let moderationCount = 0;
  for (const article of articles) {
    if (article.status !== 'pending') continue;
    const author = userById.get(article.author_id);
    if (author && canModerateArticle(user, article, author, index)) moderationCount += 1;
  }
  const pendingProposals = db
    .prepare("SELECT p.id, p.article_id FROM edit_proposals p WHERE p.status = 'pending'")
    .all();
  for (const proposal of pendingProposals) {
    const article = articles.find((a) => a.id === proposal.article_id);
    if (!article) continue;
    const author = userById.get(article.author_id);
    if (author && canModerateArticle(user, article, author, index)) moderationCount += 1;
  }

  const unreadTotal = (index.children.get(0) ?? []).reduce((sum, root) => sum + (unreadSubtree.get(root.id) ?? 0), 0);
  const accessiblePublished = published.reduce((acc, article) => {
    const author = userById.get(article.author_id);
    return acc + (author && canViewArticle(user, article, author, index) ? 1 : 0);
  }, 0);
  const ownWork = articles.filter((a) => a.author_id === user.id).length;

  return {
    units: navUnits,
    unread_total: unreadTotal,
    moderation_count: moderationCount,
    published_count: accessiblePublished,
    own_articles_count: ownWork,
    unit_count: units.length,
  };
}

export function getNotifications(user, limit = 30) {
  const db = getDb();
  const index = buildUnitIndex(listUnits());
  const rows = db
    .prepare(
      `SELECT n.id, n.article_id, n.created_at, n.read_at, a.title, a.summary, a.unit_id, a.author_id, a.status, a.read_policy, a.published_at,
              u.full_name AS author_name
       FROM notifications n
       JOIN articles a ON a.id = n.article_id
       JOIN users u ON u.id = a.author_id
       WHERE n.user_id = ?
       ORDER BY (n.read_at IS NULL) DESC, n.created_at DESC`
    )
    .all(user.id);
  const authors = new Map(db.prepare('SELECT * FROM users').all().map((u) => [u.id, u]));
  const visible = rows.filter((row) => {
    const author = authors.get(row.author_id);
    return row.status === 'published' && author && canViewArticle(user, row, author, index);
  });
  const unread = visible.filter((r) => !r.read_at).length;
  const items = visible.slice(0, limit).map((row) => {
    const unit = index.byId.get(row.unit_id);
    return {
      id: row.id,
      article_id: row.article_id,
      title: row.title,
      summary: row.summary,
      unit_id: row.unit_id,
      unit_name: unit?.name ?? '',
      author_name: row.author_name,
      created_at: row.created_at,
      read_at: row.read_at,
    };
  });
  return { items, unread };
}

export function markAllRead(user, unitId = null) {
  const db = getDb();
  const index = buildUnitIndex(listUnits());
  let allowedUnitIds = null;
  if (unitId !== null) {
    if (!index.byId.has(unitId)) return 0;
    allowedUnitIds = descendantIds(unitId, index);
  }
  const authors = new Map(db.prepare('SELECT * FROM users').all().map((u) => [u.id, u]));
  const rows = db
    .prepare(
      `SELECT n.id AS notification_id, n.article_id, n.created_at, a.* 
       FROM notifications n JOIN articles a ON a.id = n.article_id
       WHERE n.user_id = ? AND n.read_at IS NULL`
    )
    .all(user.id);
  const now = nowIso();
  const stmt = db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND read_at IS NULL');
  let changed = 0;
  for (const row of rows) {
    if (allowedUnitIds && !allowedUnitIds.has(row.unit_id)) continue;
    if (row.status !== 'published') continue;
    const author = authors.get(row.author_id);
    if (!author || !canViewArticle(user, row, author, index)) continue;
    changed += stmt.run(now, row.notification_id).changes;
  }
  return changed;
}

export function markArticleRead(userId, articleId) {
  const res = getDb()
    .prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND article_id = ? AND read_at IS NULL')
    .run(nowIso(), userId, articleId);
  return res.changes > 0;
}

export function unreadCountForUser(userId) {
  const row = getDb().prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(userId);
  return Number(row?.n ?? 0);
}

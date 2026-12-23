import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let db = null;

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS units (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'division',
  description TEXT NOT NULL DEFAULT '',
  parent_id INTEGER REFERENCES units(id) ON DELETE RESTRICT,
  head_user_id INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  login TEXT NOT NULL COLLATE NOCASE UNIQUE,
  full_name TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('admin','manager','employee')),
  unit_id INTEGER REFERENCES units(id) ON DELETE SET NULL,
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  totp_secret TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT,
  password_changed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  created_by INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT
);

CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER NOT NULL REFERENCES units(id) ON DELETE RESTRICT,
  author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','published','rejected')),
  read_policy TEXT NOT NULL DEFAULT '{"level":"all"}',
  export_policy TEXT NOT NULL DEFAULT '{"level":"unit"}',
  files_policy TEXT NOT NULL DEFAULT '{"level":"unit"}',
  published_revision_id INTEGER,
  published_at TEXT,
  first_published_at TEXT,
  submitted_at TEXT,
  reviewed_by INTEGER,
  reviewed_at TEXT,
  review_comment TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS article_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  revision_number INTEGER NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  author_id INTEGER NOT NULL,
  created_by INTEGER NOT NULL,
  change_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  published_at TEXT,
  UNIQUE(article_id, revision_number)
);

CREATE TABLE IF NOT EXISTS edit_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  proposer_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  tag_ids TEXT NOT NULL DEFAULT '[]',
  comment TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','withdrawn')),
  reviewed_by INTEGER,
  reviewed_at TEXT,
  review_comment TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL DEFAULT 'application/octet-stream',
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  uploaded_by INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  read_at TEXT,
  UNIQUE(user_id, article_id)
);

CREATE TABLE IF NOT EXISTS publication_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  revision_id INTEGER NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('publish','update')),
  published_at TEXT NOT NULL,
  author_id INTEGER NOT NULL,
  unit_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  published_by INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info',
  category TEXT NOT NULL DEFAULT 'system',
  action TEXT NOT NULL,
  actor_id INTEGER,
  actor_login TEXT,
  actor_name TEXT,
  ip TEXT,
  request_id TEXT,
  entity_type TEXT,
  entity_id TEXT,
  message TEXT NOT NULL DEFAULT '',
  metadata TEXT NOT NULL DEFAULT '{}'
);

-- Справочник меток: unit_id = 0 — глобальная метка (создаёт администратор),
-- unit_id > 0 — локальная метка подразделения (действует только в нём).
CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  unit_id INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT '',
  created_by INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(unit_id, name_key)
);

CREATE TABLE IF NOT EXISTS article_tags (
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  added_by INTEGER,
  PRIMARY KEY(article_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_units_parent ON units(parent_id);
CREATE INDEX IF NOT EXISTS idx_users_unit ON users(unit_id);
CREATE INDEX IF NOT EXISTS idx_articles_unit_status ON articles(unit_id, status);
CREATE INDEX IF NOT EXISTS idx_articles_author ON articles(author_id);
CREATE INDEX IF NOT EXISTS idx_articles_published ON articles(published_at);
CREATE INDEX IF NOT EXISTS idx_revisions_article ON article_revisions(article_id);
CREATE INDEX IF NOT EXISTS idx_proposals_article ON edit_proposals(article_id, status);
CREATE INDEX IF NOT EXISTS idx_attachments_article ON attachments(article_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at);
CREATE INDEX IF NOT EXISTS idx_publication_events_date ON publication_events(published_at, unit_id);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_category ON audit_log(category, severity);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_tags_unit ON tags(unit_id, name_key);
CREATE INDEX IF NOT EXISTS idx_article_tags_tag ON article_tags(tag_id);
`;

function ensureColumn(database, table, column, definition) {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((c) => c.name === column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

/**
 * Обновление существующей базы прошлой версии: добавляет tag_ids в предложения
 * и один раз переносит свободные метки статей в справочник как глобальные.
 */
function migrateLegacyTags(database) {
  ensureColumn(database, 'edit_proposals', 'tag_ids', "TEXT NOT NULL DEFAULT '[]'");
  const done = database.prepare("SELECT 1 AS ok FROM settings WHERE key = 'migration_tags_v1'").get();
  if (done) return;
  const now = new Date().toISOString();
  const admin = database.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get();
  const insertTag = database.prepare('INSERT OR IGNORE INTO tags (name, name_key, unit_id, description, created_by, created_at, updated_at) VALUES (?, ?, 0, ?, ?, ?, ?)');
  const findTag = database.prepare('SELECT id FROM tags WHERE unit_id = 0 AND name_key = ?');
  const link = database.prepare('INSERT OR IGNORE INTO article_tags (article_id, tag_id, created_at, added_by) VALUES (?, ?, ?, ?)');
  const articles = database.prepare('SELECT id, tags FROM articles').all();
  for (const article of articles) {
    let values;
    try { values = JSON.parse(article.tags || '[]'); } catch { values = []; }
    if (!Array.isArray(values)) continue;
    for (const raw of values) {
      if (typeof raw !== 'string') continue;
      const name = raw.trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 40);
      if (!name) continue;
      const key = name.toLocaleLowerCase('ru-RU');
      let tag = findTag.get(key);
      if (!tag) {
        insertTag.run(name, key, 'Перенесено из свободных меток предыдущей версии', admin?.id ?? null, now, now);
        tag = findTag.get(key);
      }
      if (tag) link.run(article.id, tag.id, now, admin?.id ?? null);
    }
  }
  database.prepare("INSERT INTO settings (key, value) VALUES ('migration_tags_v1', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(now);
}

export function initDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  migrateLegacyTags(db);
  return db;
}

export function getDb() {
  if (!db) throw new Error('Database is not initialized');
  return db;
}

export function closeDb() {
  if (db) {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
  db = null;
}

export function tx(fn) {
  const d = getDb();
  d.exec('BEGIN IMMEDIATE');
  try {
    const result = fn(d);
    d.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      d.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}

export function getSetting(key, fallback = null) {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(key, value) {
  getDb()
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

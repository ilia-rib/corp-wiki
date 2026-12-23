-- Время везде хранится в секундах Unix.

CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Оргструктура: дерево произвольной глубины (департамент > направление > отдел > ...).
CREATE TABLE units(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_id INTEGER REFERENCES units(id),
  kind TEXT NOT NULL DEFAULT 'Отдел',
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX units_parent ON units(parent_id);

CREATE TABLE users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  login TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN('admin','head','employee')),
  unit_id INTEGER REFERENCES units(id),
  last_name TEXT NOT NULL,
  first_name TEXT NOT NULL DEFAULT '',
  middle_name TEXT NOT NULL DEFAULT '',
  job_title TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  perms TEXT NOT NULL DEFAULT '',            -- список прав через запятую
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 1,
  totp_secret BLOB,                          -- зашифрован ключом из data/secret.key
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  totp_last_step INTEGER NOT NULL DEFAULT 0, -- защита от повторного использования кода
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL,
  last_login_at INTEGER,
  read_baseline INTEGER NOT NULL DEFAULT 0,  -- статьи старше этой отметки не считаются новыми
  CHECK((role='admin') = (unit_id IS NULL))
);
CREATE INDEX users_unit ON users(unit_id);

CREATE TABLE recovery_codes(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hash TEXT NOT NULL,
  PRIMARY KEY(user_id, hash)
);

CREATE TABLE sessions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  elevated_until INTEGER NOT NULL DEFAULT 0,
  ip TEXT NOT NULL,
  user_agent TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE login_throttle(
  key TEXT PRIMARY KEY,
  fails INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  locked_until INTEGER NOT NULL
);
CREATE TABLE known_ips(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ip TEXT NOT NULL,
  last_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, ip)
);

CREATE TABLE articles(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER NOT NULL REFERENCES units(id),
  section_user_id INTEGER REFERENCES users(id),  -- NULL: общий раздел подразделения, иначе раздел сотрудника
  author_id INTEGER NOT NULL REFERENCES users(id),
  parent_id INTEGER REFERENCES articles(id),
  position INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,                           -- заголовок опубликованной версии, до публикации рабочей
  live_rev_id INTEGER REFERENCES revisions(id),  -- NULL: статья не опубликована
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  published_at INTEGER,                          -- первая публикация
  views INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER,
  deleted_by INTEGER REFERENCES users(id)
);
CREATE INDEX articles_unit ON articles(unit_id);
CREATE INDEX articles_author ON articles(author_id);
CREATE INDEX articles_parent ON articles(parent_id);

-- Любое изменение статьи проходит через ревизию. Открытая (не approved) ревизия у статьи не более одной.
CREATE TABLE revisions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  access TEXT NOT NULL,                          -- JSON с правилами чтения и выгрузки
  state TEXT NOT NULL CHECK(state IN('draft','review','rejected','approved')),
  lock INTEGER NOT NULL DEFAULT 1,               -- оптимистическая блокировка
  editor_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  submitted_at INTEGER,
  decided_by INTEGER REFERENCES users(id),
  decided_at INTEGER,
  decision_comment TEXT NOT NULL DEFAULT '',
  UNIQUE(article_id, number)
);
CREATE UNIQUE INDEX revisions_one_open ON revisions(article_id) WHERE state<>'approved';
CREATE INDEX revisions_state ON revisions(state);

-- Правила доступа опубликованной версии. Строки объединяются по ИЛИ.
CREATE TABLE article_access(
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  perm TEXT NOT NULL CHECK(perm IN('read','export')),
  subject TEXT NOT NULL CHECK(subject IN('all','own','heads','unit','user')),
  subject_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(article_id, perm, subject, subject_id)
) WITHOUT ROWID;

CREATE TABLE attachments(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  size INTEGER NOT NULL,
  mime TEXT NOT NULL,
  is_image INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL,
  path TEXT NOT NULL,
  uploaded_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  published INTEGER NOT NULL DEFAULT 0,          -- читатели видят только published=1
  remove_pending INTEGER NOT NULL DEFAULT 0,     -- будет удалено при одобрении правки
  UNIQUE(article_id, name)
);

CREATE TABLE comments(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX comments_article ON comments(article_id);

CREATE TABLE reads(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  rev_number INTEGER NOT NULL,
  read_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, article_id)
) WITHOUT ROWID;

CREATE TABLE favorites(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  PRIMARY KEY(user_id, article_id)
) WITHOUT ROWID;

-- История решений: основа отчётов. Подразделение фиксируется на момент события.
CREATE TABLE moderation_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  revision_id INTEGER,
  rev_number INTEGER NOT NULL DEFAULT 0,
  action TEXT NOT NULL CHECK(action IN('submitted','recalled','published','updated','rejected','unpublished')),
  actor_id INTEGER NOT NULL REFERENCES users(id),
  author_id INTEGER NOT NULL REFERENCES users(id),
  unit_id INTEGER NOT NULL REFERENCES units(id),
  comment TEXT NOT NULL DEFAULT '',
  wait_seconds INTEGER,                          -- сколько ревизия ждала решения
  at INTEGER NOT NULL
);
CREATE INDEX moderation_log_at ON moderation_log(at);
CREATE INDEX moderation_log_article ON moderation_log(article_id);

CREATE TABLE notifications(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  article_id INTEGER REFERENCES articles(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX notifications_user ON notifications(user_id, read_at);

-- Журнал действий связан цепочкой хешей: правка или удаление строки задним числом обнаруживается проверкой.
CREATE TABLE audit(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor_id INTEGER,
  actor TEXT NOT NULL,
  ip TEXT NOT NULL,
  action TEXT NOT NULL,
  object TEXT NOT NULL DEFAULT '',
  object_id INTEGER NOT NULL DEFAULT 0,
  details TEXT NOT NULL DEFAULT '',
  hash TEXT NOT NULL
);
CREATE INDEX audit_at ON audit(at);
CREATE INDEX audit_action ON audit(action);

-- Ошибки сервера и браузера, одинаковые сгруппированы.
CREATE TABLE errors(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL,
  message TEXT NOT NULL,
  stack TEXT NOT NULL DEFAULT '',
  place TEXT NOT NULL DEFAULT '',
  user_id INTEGER,
  request_id TEXT NOT NULL DEFAULT '',
  count INTEGER NOT NULL DEFAULT 1,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT ''
);

-- Поиск: в индексе лежат основы слов (стеммер), rowid = articles.id.
CREATE VIRTUAL TABLE article_fts USING fts5(title, body, tokenize='unicode61 remove_diacritics 2');

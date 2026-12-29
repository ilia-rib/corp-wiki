-- Обратная связь: ошибки и пожелания. Имя автора хранится отдельно: обращение остаётся и после удаления учётной записи.
CREATE TABLE feedback(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  user_name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN('bug','feature')),
  priority TEXT NOT NULL CHECK(priority IN('must','should','could')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  done_at INTEGER                                -- NULL: открыто, иначе в архиве
);
CREATE INDEX feedback_user ON feedback(user_id);

CREATE TABLE feedback_comments(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  feedback_id INTEGER NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  user_name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX feedback_comments_item ON feedback_comments(feedback_id);
CREATE INDEX feedback_comments_user ON feedback_comments(user_id);

ALTER TABLE notifications ADD COLUMN feedback_id INTEGER REFERENCES feedback(id) ON DELETE CASCADE;
CREATE INDEX notifications_feedback ON notifications(feedback_id);

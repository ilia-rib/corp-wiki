-- unit_id NULL: глобальный тег. Иначе тег действует в подразделении и вложенных в него.
CREATE TABLE tags(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER REFERENCES units(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX tags_unit ON tags(unit_id);

-- Теги входят в ревизию и проходят модерацию вместе с текстом. JSON-массив номеров.
ALTER TABLE revisions ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';

-- Теги опубликованной версии: для отбора и подсчёта.
CREATE TABLE article_tags(
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  PRIMARY KEY(tag_id, article_id)
) WITHOUT ROWID;
CREATE INDEX article_tags_article ON article_tags(article_id);

-- Пароль не проходит обычную проверку: он принят, пока простые пароли разрешены роли.
ALTER TABLE users ADD COLUMN simple_password INTEGER NOT NULL DEFAULT 0;

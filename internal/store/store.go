// Package store открывает базу SQLite и применяет миграции.
package store

import (
	"database/sql"
	"embed"
	"fmt"
	"net/url"
	"path/filepath"
	"sort"
	"strings"

	_ "modernc.org/sqlite" // чистый Go, без CGO: бинарник собирается под любую ОС
)

//go:embed migrations/*.sql
var migrations embed.FS

// Q выполняется и на *sql.DB, и на *sql.Tx.
type Q interface {
	Exec(query string, args ...any) (sql.Result, error)
	Query(query string, args ...any) (*sql.Rows, error)
	QueryRow(query string, args ...any) *sql.Row
}

type DB struct{ *sql.DB }

func Open(path string) (*DB, error) {
	v := url.Values{}
	for _, p := range []string{"journal_mode(WAL)", "synchronous(NORMAL)", "foreign_keys(ON)", "busy_timeout(10000)", "secure_delete(ON)"} {
		v.Add("_pragma", p)
	}
	v.Set("_txlock", "immediate")
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(path)+"?"+v.Encode())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(16)
	d := &DB{db}
	if err := d.migrate(); err != nil {
		db.Close()
		return nil, fmt.Errorf("миграция базы: %w", err)
	}
	return d, nil
}

func (d *DB) migrate() error {
	if _, err := d.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations(name TEXT PRIMARY KEY, at INTEGER NOT NULL DEFAULT (unixepoch()))`); err != nil {
		return err
	}
	files, err := migrations.ReadDir("migrations")
	if err != nil {
		return err
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Name() < files[j].Name() })
	for _, f := range files {
		name := f.Name()
		if !strings.HasSuffix(name, ".sql") {
			continue
		}
		err := d.Tx(func(tx *sql.Tx) error {
			var n int
			if err := tx.QueryRow(`SELECT count(*) FROM schema_migrations WHERE name=?`, name).Scan(&n); err != nil || n > 0 {
				return err
			}
			body, err := migrations.ReadFile("migrations/" + name)
			if err != nil {
				return err
			}
			if _, err := tx.Exec(string(body)); err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
			_, err = tx.Exec(`INSERT INTO schema_migrations(name) VALUES(?)`, name)
			return err
		})
		if err != nil {
			return err
		}
	}
	return nil
}

// Tx выполняет fn в транзакции; ошибка или паника откатывает изменения.
func (d *DB) Tx(fn func(*sql.Tx) error) error {
	tx, err := d.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

func (d *DB) Setting(key, def string) string {
	var v string
	if d.QueryRow(`SELECT value FROM settings WHERE key=?`, key).Scan(&v) != nil {
		return def
	}
	return v
}

func SetSetting(q Q, key, value string) error {
	_, err := q.Exec(`INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, value)
	return err
}

// Snapshot делает согласованную копию базы без остановки сервера.
func (d *DB) Snapshot(path string) error {
	_, err := d.Exec(`VACUUM INTO ?`, path)
	return err
}

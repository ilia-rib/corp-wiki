package server

import (
	"archive/zip"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/ilia-rib/corp-wiki/internal/store"
)

// ---- журнал действий ----

type auditRow struct {
	ID       int64  `json:"id"`
	At       int64  `json:"at"`
	ActorID  int64  `json:"actor_id"`
	Actor    string `json:"actor"`
	IP       string `json:"ip"`
	Action   string `json:"action"`
	Object   string `json:"object"`
	ObjectID int64  `json:"object_id"`
	Details  string `json:"details"`
}

func (c *Ctx) auditQuery(limit int) ([]auditRow, error) {
	q := c.R.URL.Query()
	cond, args := "1", []any{}
	if s := q.Get("action"); s != "" {
		cond += ` AND action LIKE ? ESCAPE '\'`
		args = append(args, strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(s)+"%")
	}
	if id := c.QInt("actor_id"); id != 0 {
		cond += " AND actor_id=?"
		args = append(args, id)
	}
	for _, p := range []struct{ name, op string }{{"from", ">="}, {"to", "<"}} {
		if t, err := time.ParseInLocation("2006-01-02", q.Get(p.name), time.Local); err == nil {
			if p.name == "to" {
				t = t.AddDate(0, 0, 1)
			}
			cond += " AND at" + p.op + "?"
			args = append(args, t.Unix())
		}
	}
	if s := strings.TrimSpace(q.Get("q")); s != "" {
		cond += " AND (instr(details,?)>0 OR instr(actor,?)>0 OR ip=?)"
		args = append(args, s, s, s)
	}
	if b := c.QInt("before"); b != 0 {
		cond += " AND id<?"
		args = append(args, b)
	}
	rows, err := c.db.Query(`SELECT id,at,coalesce(actor_id,0),actor,ip,action,object,object_id,details FROM audit WHERE `+cond+` ORDER BY id DESC LIMIT `+strconv.Itoa(limit), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []auditRow{}
	for rows.Next() {
		var r auditRow
		if err := rows.Scan(&r.ID, &r.At, &r.ActorID, &r.Actor, &r.IP, &r.Action, &r.Object, &r.ObjectID, &r.Details); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (c *Ctx) auditList() error {
	r, err := c.auditQuery(200)
	if err != nil {
		return err
	}
	return c.JSON(r)
}

func (c *Ctx) auditExport() error {
	list, err := c.auditQuery(100000)
	if err != nil {
		return err
	}
	rows := make([][]any, len(list))
	for i, r := range list {
		rows[i] = []any{r.ID, dateTime(r.At), r.Actor, r.IP, r.Action, r.Object, r.ObjectID, r.Details}
	}
	return c.send("Журнал "+date(c.ts())+".csv", "text/csv; charset=utf-8", writeCSV([]string{"№", "Время", "Кто", "Адрес", "Действие", "Объект", "Номер объекта", "Подробности"}, rows))
}

// auditVerify пересчитывает цепочку подписей. Правка любой строки в обход программы ломает все последующие.
func (c *Ctx) auditVerify() error {
	rows, err := c.db.Query(`SELECT id,at,actor_id,actor,ip,action,object,object_id,details,hash FROM audit ORDER BY id`)
	if err != nil {
		return err
	}
	defer rows.Close()
	prev, n, last := "", 0, int64(0)
	for rows.Next() {
		var id, at, oid int64
		var actor sql.NullInt64
		var name, ip, action, object, details, hash string
		if err := rows.Scan(&id, &at, &actor, &name, &ip, &action, &object, &oid, &details, &hash); err != nil {
			return err
		}
		uid := any(nil)
		if actor.Valid {
			uid = actor.Int64
		}
		if id != last+1 || c.box.MAC(auditLine(prev, at, uid, name, ip, action, object, oid, details)) != hash {
			return c.JSON(map[string]any{"ok": false, "checked": n, "broken_id": id, "at": at})
		}
		prev, last = hash, id
		n++
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return c.JSON(map[string]any{"ok": true, "checked": n})
}

// ---- журнал ошибок ----

func (c *Ctx) errorList() error {
	resolved := c.R.URL.Query().Get("resolved") == "1"
	rows, err := c.db.Query(`SELECT id,source,message,stack,place,coalesce(user_id,0),request_id,count,first_at,last_at,resolved,note FROM errors WHERE resolved=? ORDER BY last_at DESC LIMIT 300`, resolved)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, uid, count, first, last int64
		var source, msg, stack, place, req, note string
		var res bool
		if err := rows.Scan(&id, &source, &msg, &stack, &place, &uid, &req, &count, &first, &last, &res, &note); err != nil {
			return err
		}
		user := ""
		if uid != 0 {
			user = c.name(uid)
		}
		out = append(out, map[string]any{"id": id, "source": source, "message": msg, "stack": stack, "place": place, "user": user, "request_id": req, "count": count, "first_at": first, "last_at": last, "resolved": res, "note": note})
	}
	return c.JSON(out)
}

func (c *Ctx) updateError() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	var in struct {
		Resolved bool
		Note     string
	}
	if err := c.Body(&in); err != nil {
		return err
	}
	if _, err := c.db.Exec(`UPDATE errors SET resolved=?,note=? WHERE id=?`, in.Resolved, clip(in.Note, 4000), id); err != nil {
		return err
	}
	return c.OK()
}

// clientError принимает ошибки из браузера, чтобы администратор узнал о них без звонка пользователя.
func (c *Ctx) clientError() error {
	var in struct{ Message, Stack, Place string }
	if err := c.Body(&in); err != nil {
		return err
	}
	if err := c.reserve(fmt.Sprintf("clienterr:%d", c.U.ID), 30, 600); err != nil {
		return err
	}
	if in.Message != "" {
		c.recordError("browser", clip(in.Message, 1000), in.Stack, clip(in.Place, 300), c.U.ID, c.ID)
	}
	return c.OK()
}

func (c *Ctx) downloadLogs() error {
	c.W.Header().Set("Content-Type", "application/zip")
	c.W.Header().Set("Content-Disposition", disposition("logs-"+c.now().Format("20060102-1504")+".zip"))
	z := zip.NewWriter(c.W)
	if err := addDir(z, filepath.Join(c.cfg.Data, "logs"), "logs"); err != nil {
		return err
	}
	return ignoreWrite(z.Close())
}

func addDir(z *zip.Writer, dir, prefix string) error {
	return filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, err := filepath.Rel(dir, p)
		if err != nil {
			return err
		}
		return addFile(z, p, prefix+"/"+filepath.ToSlash(rel))
	})
}

func addFile(z *zip.Writer, path, name string) error {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil // файл удалили, пока шло копирование
	} else if err != nil {
		return err
	}
	defer f.Close()
	w, err := z.Create(name)
	if err != nil {
		return err
	}
	_, err = io.Copy(w, f)
	return err
}

// ---- настройки ----

// Значения по умолчанию перечисляют и сами допустимые ключи.
var settings = map[string]string{
	"org_name": "Корпоративная вики", "review_heads": "1", "require_2fa_admin": "1", "require_2fa_heads": "0", "require_2fa_employees": "0",
	"simple_passwords_heads": "0", "simple_passwords_employees": "0",
	"admin_networks": "", "max_upload_mb": "100", "auto_backup": "1", "backup_keep": "7",
	"ai_enabled": "0", "ai_kind": "openai", "ai_url": "", "ai_model": "",
}

func (c *Ctx) getSettings() error {
	out := map[string]any{"your_ip": c.IP, "ai_key_set": c.db.Setting("ai_key", "") != ""}
	for k, def := range settings {
		out[k] = c.db.Setting(k, def)
	}
	return c.JSON(out)
}

func (c *Ctx) putSettings() error {
	var in map[string]string
	if err := c.Body(&in); err != nil {
		return err
	}
	if v, ok := in["admin_networks"]; ok {
		list, err := parseNetworks(v)
		if err != nil {
			return bad("%s", err)
		}
		if len(list) > 0 && !networksContain(list, c.IP) {
			return bad("Ваш текущий адрес %s не входит в список: вы потеряли бы доступ", c.IP)
		}
	}
	for k, lim := range map[string][2]int{"max_upload_mb": {1, 4096}, "backup_keep": {1, 365}} {
		if v, ok := in[k]; ok {
			if n, err := strconv.Atoi(v); err != nil || n < lim[0] || n > lim[1] {
				return bad("Допустимо число от %d до %d", lim[0], lim[1])
			}
		}
	}
	if v, ok := in["org_name"]; ok && trim(v) == "" {
		return bad("Укажите название организации")
	}
	err := c.db.Tx(func(tx *sql.Tx) error {
		var changed []string
		for k, v := range in {
			if k == "ai_key" {
				if v == "" {
					continue // пустое поле оставляет прежний ключ
				}
				if v == "-" {
					v = ""
				} else {
					v = hex.EncodeToString(c.box.Seal([]byte(v)))
				}
				changed = append(changed, k)
			} else if def, ok := settings[k]; ok {
				var old string
				if err := tx.QueryRow(`SELECT value FROM settings WHERE key=?`, k).Scan(&old); err != nil {
					old = def
				}
				v = strings.TrimSpace(v)
				if old == v {
					continue
				}
				changed = append(changed, fmt.Sprintf("%s: «%s» → «%s»", k, old, v))
			} else {
				continue
			}
			if err := store.SetSetting(tx, k, v); err != nil {
				return err
			}
		}
		if len(changed) == 0 {
			return nil
		}
		sort.Strings(changed)
		return c.audit(tx, "settings_changed", "settings", 0, strings.Join(changed, "; "))
	})
	if err != nil {
		return err
	}
	if err := c.reloadOrg(); err != nil {
		return err
	}
	return c.OK()
}

// ---- резервные копии ----

var backupRe = regexp.MustCompile(`^wiki-\d{8}-\d{6}\.zip$`)

// Backup складывает базу, файлы и ключ в один архив. Копия согласованная, сервер не останавливается.
func (a *App) Backup() (string, error) {
	a.backupMu.Lock()
	defer a.backupMu.Unlock()
	dir := filepath.Join(a.cfg.Data, "backups")
	name := "wiki-" + a.now().Format("20060102-150405") + ".zip"
	snap := filepath.Join(dir, name+".db")
	tmp := filepath.Join(dir, name+".part")
	defer os.Remove(snap)
	defer os.Remove(tmp)
	if err := a.db.Snapshot(snap); err != nil {
		return "", err
	}
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return "", err
	}
	defer f.Close()
	z := zip.NewWriter(f)
	for _, err := range []error{
		addFile(z, snap, "wiki.db"), addFile(z, filepath.Join(a.cfg.Data, "secret.key"), "secret.key"),
		addDir(z, filepath.Join(a.cfg.Data, "files"), "files"), z.Close(), f.Sync(), f.Close(),
	} {
		if err != nil {
			return "", err
		}
	}
	return name, os.Rename(tmp, filepath.Join(dir, name))
}

type backupInfo struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
	At   int64  `json:"at"`
}

func (a *App) backups() ([]backupInfo, error) {
	list, err := os.ReadDir(filepath.Join(a.cfg.Data, "backups"))
	if err != nil {
		return nil, err
	}
	out := []backupInfo{}
	for _, e := range list {
		if st, err := e.Info(); err == nil && backupRe.MatchString(e.Name()) {
			out = append(out, backupInfo{e.Name(), st.Size(), st.ModTime().Unix()})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name > out[j].Name })
	return out, nil
}

func (a *App) autoBackup() {
	if a.db.Setting("auto_backup", "1") != "1" || len(a.org.Load().Users) == 0 {
		return
	}
	list, err := a.backups()
	if err == nil && (len(list) == 0 || a.ts()-list[0].At >= 24*3600) {
		if _, err = a.Backup(); err == nil {
			list, err = a.backups()
		}
	}
	if err != nil {
		a.recordError("server", err.Error(), "", "резервное копирование", 0, "")
		return
	}
	keep, _ := strconv.Atoi(a.db.Setting("backup_keep", "7"))
	for i := max(1, keep); i < len(list); i++ {
		_ = os.Remove(filepath.Join(a.cfg.Data, "backups", list[i].Name))
	}
}

func (c *Ctx) listBackups() error {
	l, err := c.backups()
	if err != nil {
		return err
	}
	return c.JSON(l)
}

func (c *Ctx) createBackup() error {
	_ = http.NewResponseController(c.W).SetWriteDeadline(time.Now().Add(time.Hour))
	name, err := c.Backup()
	if err != nil {
		return err
	}
	if err := c.db.Tx(func(tx *sql.Tx) error { return c.audit(tx, "backup_created", "backup", 0, name) }); err != nil {
		return err
	}
	return c.JSON(map[string]string{"name": name})
}

func (c *Ctx) downloadBackup() error {
	name := c.R.PathValue("name")
	if !backupRe.MatchString(name) {
		return errNotFound
	}
	p := filepath.Join(c.cfg.Data, "backups", name)
	if _, err := os.Stat(p); err != nil {
		return errNotFound
	}
	if err := c.db.Tx(func(tx *sql.Tx) error { return c.audit(tx, "backup_downloaded", "backup", 0, name) }); err != nil {
		return err
	}
	c.W.Header().Set("Content-Disposition", disposition(name))
	http.ServeFile(c.W, c.R, p)
	return nil
}

// Restore разворачивает копию в пустой каталог данных.
func Restore(archive, data string) error {
	if _, err := os.Stat(filepath.Join(data, "wiki.db")); err == nil {
		return fmt.Errorf("в каталоге %s уже есть база. Переименуйте его или укажите другой, чтобы не потерять текущие данные", data)
	}
	z, err := zip.OpenReader(archive)
	if err != nil {
		return err
	}
	defer z.Close()
	found := false
	for _, f := range z.File {
		if !filepath.IsLocal(f.Name) || strings.HasSuffix(f.Name, "/") {
			return fmt.Errorf("недопустимое имя в архиве: %s", f.Name)
		}
		found = found || f.Name == "wiki.db"
	}
	if !found {
		return errors.New("это не резервная копия вики")
	}
	for _, f := range z.File {
		if err := extract(f, filepath.Join(data, filepath.FromSlash(f.Name))); err != nil {
			return err
		}
	}
	return nil
}

func extract(f *zip.File, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	r, err := f.Open()
	if err != nil {
		return err
	}
	defer r.Close()
	w, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(w, r); err != nil {
		w.Close()
		return err
	}
	return w.Close()
}

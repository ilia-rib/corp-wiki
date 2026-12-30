// Package server — HTTP API и бизнес-логика вики.
package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"

	"github.com/ilia-rib/corp-wiki/internal/auth"
	"github.com/ilia-rib/corp-wiki/internal/org"
	"github.com/ilia-rib/corp-wiki/internal/store"
)

type Config struct {
	Data       string
	Version    string
	Secure     bool           // сервер отдаёт HTTPS (сам или через прокси)
	TrustProxy []netip.Prefix // от этих адресов принимаем X-Forwarded-For
	Web        fs.FS
	Log        *slog.Logger
	Port       PortControl // nil, если порт сменить нельзя
}

type App struct {
	cfg       Config
	db        *store.DB
	box       *auth.Box
	log       *slog.Logger
	org       atomic.Pointer[org.Org]
	orgMu     sync.Mutex
	version   atomic.Int64 // растёт при каждом изменении, по нему клиенты узнают об обновлениях
	setupMu   sync.Mutex
	setupCode string
	backupMu  sync.Mutex
	now       func() time.Time
}

func New(cfg Config) (*App, error) {
	for _, d := range []string{"", "files", "logs", "backups"} {
		if err := os.MkdirAll(filepath.Join(cfg.Data, d), 0o700); err != nil {
			return nil, err
		}
	}
	db, err := store.Open(filepath.Join(cfg.Data, "wiki.db"))
	if err != nil {
		return nil, err
	}
	box, err := auth.OpenBox(filepath.Join(cfg.Data, "secret.key"))
	if err != nil {
		db.Close()
		return nil, err
	}
	if cfg.Log == nil {
		cfg.Log = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	a := &App{cfg: cfg, db: db, box: box, log: cfg.Log, now: time.Now}
	a.version.Store(time.Now().UnixMilli())
	if err := a.reloadOrg(); err != nil {
		db.Close()
		return nil, err
	}
	if len(a.org.Load().Admins()) == 0 {
		// Код переживает перезапуски и обновления: администратор мог его уже записать.
		file := filepath.Join(cfg.Data, "setup-code.txt")
		b, _ := os.ReadFile(file)
		if a.setupCode = strings.TrimSpace(string(b)); len(a.setupCode) < 11 {
			a.setupCode = strings.ToUpper(auth.NewRecoveryCodes()[0])
			_ = os.WriteFile(file, []byte(a.setupCode+"\n"), 0o600)
		}
	}
	return a, nil
}

func (a *App) Close() error { return a.db.Close() }

func (a *App) SetupCode() string { return a.setupCode }

func (a *App) ts() int64 { return a.now().Unix() }

func (a *App) bump() { a.version.Add(1) }

// reloadOrg перечитывает структуру после любых правок подразделений, людей, тегов или политики модерации.
func (a *App) reloadOrg() error {
	a.orgMu.Lock()
	defer a.orgMu.Unlock()
	o := &org.Org{Units: map[int64]*org.Unit{}, Users: map[int64]*org.User{}, Tags: map[int64]*org.Tag{}, ReviewHeads: a.db.Setting("review_heads", "1") == "1"}
	rows, err := a.db.Query(`SELECT id,coalesce(parent_id,0),kind,name,description,position FROM units`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		u := &org.Unit{}
		if err := rows.Scan(&u.ID, &u.ParentID, &u.Kind, &u.Name, &u.Desc, &u.Position); err != nil {
			return err
		}
		o.Units[u.ID] = u
	}
	if err := rows.Err(); err != nil {
		return err
	}
	ur, err := a.db.Query(`SELECT id,login,role,coalesce(unit_id,0),last_name,first_name,middle_name,job_title,email,phone,perms,active,totp_enabled,must_change_password,simple_password,coalesce(last_login_at,0),created_at,read_baseline FROM users`)
	if err != nil {
		return err
	}
	defer ur.Close()
	for ur.Next() {
		u := &org.User{}
		var perms string
		if err := ur.Scan(&u.ID, &u.Login, &u.Role, &u.UnitID, &u.Last, &u.First, &u.Middle, &u.JobTitle, &u.Email, &u.Phone, &perms, &u.Active, &u.TOTP, &u.MustChange, &u.SimplePass, &u.LastLogin, &u.CreatedAt, &u.Baseline); err != nil {
			return err
		}
		u.Perms = org.ParsePerms(perms)
		o.Users[u.ID] = u
	}
	if err := ur.Err(); err != nil {
		return err
	}
	tr, err := a.db.Query(`SELECT id,coalesce(unit_id,0),name FROM tags`)
	if err != nil {
		return err
	}
	defer tr.Close()
	for tr.Next() {
		t := &org.Tag{}
		if err := tr.Scan(&t.ID, &t.Unit, &t.Name); err != nil {
			return err
		}
		o.Tags[t.ID] = t
	}
	if err := tr.Err(); err != nil {
		return err
	}
	a.org.Store(o)
	a.bump()
	return nil
}

// ---- ошибки, понятные пользователю ----

type apiError struct {
	Status int    `json:"-"`
	Code   string `json:"code"`
	Msg    string `json:"error"`
	Extra  any    `json:"extra,omitempty"`
}

func (e *apiError) Error() string { return e.Msg }

func bad(format string, v ...any) error {
	msg := []rune(fmt.Sprintf(format, v...))
	if len(msg) > 0 {
		msg[0] = unicode.ToUpper(msg[0])
	}
	return &apiError{Status: 400, Code: "bad_request", Msg: string(msg)}
}
func conflict(format string, v ...any) error {
	return &apiError{Status: 409, Code: "conflict", Msg: fmt.Sprintf(format, v...)}
}
func forbidden(format string, v ...any) error {
	return &apiError{Status: 403, Code: "forbidden", Msg: fmt.Sprintf(format, v...)}
}

var errNotFound = &apiError{Status: 404, Code: "not_found", Msg: "Не найдено или нет доступа"}

// ---- контекст запроса ----

type Ctx struct {
	*App
	W    http.ResponseWriter
	R    *http.Request
	U    *org.User
	Sess *session
	Org  *org.Org
	IP   string
	ID   string // номер запроса, показывается пользователю при ошибке и пишется в журнал
}

func (c *Ctx) JSON(v any) error {
	c.W.Header().Set("Content-Type", "application/json; charset=utf-8")
	c.W.Header().Set("Cache-Control", "no-store")
	enc := json.NewEncoder(c.W)
	return ignoreWrite(enc.Encode(v))
}

func (c *Ctx) OK() error { return c.JSON(map[string]bool{"ok": true}) }

// ignoreWrite: клиент закрыл соединение, это не ошибка сервера.
func ignoreWrite(err error) error {
	var ne net.Error
	var ute *json.UnsupportedTypeError
	var uve *json.UnsupportedValueError
	if errors.As(err, &ute) || errors.As(err, &uve) {
		return err
	}
	_ = errors.As(err, &ne)
	return nil
}

func (c *Ctx) Body(v any) error {
	if ct := c.R.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		return bad("ожидается JSON")
	}
	d := json.NewDecoder(http.MaxBytesReader(c.W, c.R.Body, 8<<20))
	if err := d.Decode(v); err != nil {
		return bad("неверный формат запроса")
	}
	return nil
}

func (c *Ctx) PathID(name string) (int64, error) {
	id, err := strconv.ParseInt(c.R.PathValue(name), 10, 64)
	if err != nil || id <= 0 {
		return 0, errNotFound
	}
	return id, nil
}

func (c *Ctx) QInt(name string) int64 {
	n, _ := strconv.ParseInt(c.R.URL.Query().Get(name), 10, 64)
	return n
}

type level int

const (
	public   level = iota
	session0       // есть сессия, но пользователь ещё обязан сменить пароль или включить 2FA
	member         // полноценный вход
	adminOnly
	elevated // администратор + недавнее повторное подтверждение паролем
)

func (a *App) handle(mux *http.ServeMux, pattern string, lv level, fn func(*Ctx) error) {
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		c := &Ctx{App: a, W: w, R: r, Org: a.org.Load(), IP: a.clientIP(r), ID: reqID(r)}
		defer func() {
			if p := recover(); p != nil {
				if p == http.ErrAbortHandler {
					panic(p)
				}
				a.recordError("server", fmt.Sprint(p), string(debug.Stack()), r.Method+" "+r.URL.Path, c.uid(), c.ID)
				c.fail(errors.New("panic"))
			}
		}()
		if err := c.authorize(lv); err != nil {
			c.fail(err)
			return
		}
		if err := fn(c); err != nil {
			var ae *apiError
			if !errors.As(err, &ae) && !errors.Is(err, context.Canceled) {
				a.recordError("server", err.Error(), "", r.Method+" "+r.Pattern, c.uid(), c.ID)
			}
			c.fail(err)
		}
	})
}

func (c *Ctx) uid() int64 {
	if c.U == nil {
		return 0
	}
	return c.U.ID
}

func (c *Ctx) fail(err error) {
	var ae *apiError
	if errors.Is(err, sql.ErrNoRows) {
		ae = errNotFound
	} else if !errors.As(err, &ae) {
		ae = &apiError{Status: 500, Code: "internal", Msg: "Внутренняя ошибка. Номер для администратора: " + c.ID}
	}
	c.W.Header().Set("Content-Type", "application/json; charset=utf-8")
	c.W.Header().Set("Cache-Control", "no-store")
	c.W.WriteHeader(ae.Status)
	_ = json.NewEncoder(c.W).Encode(ae)
}

func (a *App) clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip, err := netip.ParseAddr(host)
	if err != nil {
		return host
	}
	ip = ip.Unmap().WithZone("")
	trusted := func(x netip.Addr) bool {
		for _, p := range a.cfg.TrustProxy {
			if p.Contains(x) {
				return true
			}
		}
		return false
	}
	if trusted(ip) {
		// Идём справа налево и берём первый адрес, который добавил не доверенный прокси.
		parts := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
		for i := len(parts) - 1; i >= 0; i-- {
			x, err := netip.ParseAddr(strings.TrimSpace(parts[i]))
			if err != nil {
				break
			}
			ip = x.Unmap()
			if !trusted(ip) {
				break
			}
		}
	}
	return ip.String()
}

// ---- журналы ----

// audit пишет действие в журнал. Вызывается внутри той же транзакции, что и само действие.
func (c *Ctx) audit(q store.Q, action, object string, id int64, details string) error {
	name, uid := "—", any(nil)
	if c.U != nil {
		name, uid = c.U.FullName(), c.U.ID
	}
	return c.auditAs(q, uid, name, c.IP, action, object, id, details)
}

func (a *App) auditAs(q store.Q, uid any, name, ip, action, object string, id int64, details string) error {
	var prev string
	if err := q.QueryRow(`SELECT hash FROM audit ORDER BY id DESC LIMIT 1`).Scan(&prev); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	at := a.ts()
	hash := a.box.MAC(auditLine(prev, at, uid, name, ip, action, object, id, details))
	_, err := q.Exec(`INSERT INTO audit(at,actor_id,actor,ip,action,object,object_id,details,hash) VALUES(?,?,?,?,?,?,?,?,?)`,
		at, uid, name, ip, action, object, id, details, hash)
	a.log.Info("audit", "action", action, "actor", name, "ip", ip, "object", object, "id", id, "details", details)
	return err
}

func auditLine(prev string, at int64, uid any, name, ip, action, object string, id int64, details string) string {
	b, _ := json.Marshal([]any{prev, at, uid, name, ip, action, object, id, details})
	return string(b)
}

func (a *App) recordError(source, msg, stack, place string, uid int64, req string) {
	a.log.Error(msg, "source", source, "place", place, "user", uid, "request", req, "stack", stack)
	key := sha256.Sum256([]byte(source + "|" + place + "|" + msg))
	var user any
	if uid != 0 {
		user = uid
	}
	now := a.ts()
	_, err := a.db.Exec(`INSERT INTO errors(fingerprint,source,message,stack,place,user_id,request_id,first_at,last_at) VALUES(?,?,?,?,?,?,?,?,?)
		ON CONFLICT(fingerprint) DO UPDATE SET count=count+1,last_at=excluded.last_at,user_id=excluded.user_id,request_id=excluded.request_id,stack=excluded.stack,resolved=0`,
		hex.EncodeToString(key[:]), source, clip(msg, 2000), clip(stack, 16000), clip(place, 500), user, req, now, now)
	if err != nil {
		a.log.Error("не удалось записать ошибку в базу", "err", err)
	}
}

func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return strings.ToValidUTF8(s[:n], "") + "…"
}

func (a *App) notify(q store.Q, user int64, kind string, article int64, text string) error {
	var art any
	if article != 0 {
		art = article
	}
	_, err := q.Exec(`INSERT INTO notifications(user_id,kind,article_id,text,created_at) VALUES(?,?,?,?,?)`, user, kind, art, text, a.ts())
	return err
}

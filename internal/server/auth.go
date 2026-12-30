package server

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"rsc.io/qr"

	"github.com/ilia-rib/corp-wiki/internal/auth"
	"github.com/ilia-rib/corp-wiki/internal/org"
	"github.com/ilia-rib/corp-wiki/internal/store"
)

func withID(r *http.Request, id string) context.Context {
	return context.WithValue(r.Context(), reqIDKey, id)
}

type session struct {
	ID       int64
	Created  int64
	LastSeen int64
	Elevated int64
	IP       string
}

// Чем выше полномочия, тем короче живёт сессия (секунды).
type sessionPolicy struct{ idle, absolute int64 }

func policyFor(role string) sessionPolicy {
	switch role {
	case org.Admin:
		return sessionPolicy{30 * 60, 10 * 3600}
	case org.Head:
		return sessionPolicy{8 * 3600, 3 * 86400}
	}
	return sessionPolicy{24 * 3600, 14 * 86400}
}

const elevation = 10 * 60

func (a *App) cookieName() string {
	if a.cfg.Secure {
		return "__Host-wiki"
	}
	return "wiki"
}

func (c *Ctx) setCookie(token string, age int) {
	http.SetCookie(c.W, &http.Cookie{Name: c.cookieName(), Value: token, Path: "/", HttpOnly: true, Secure: c.cfg.Secure, SameSite: http.SameSiteStrictMode, MaxAge: age})
}

var errLogin = &apiError{Status: 401, Code: "unauthorized", Msg: "Требуется вход"}

func (c *Ctx) authorize(lv level) error {
	if lv == public {
		return nil
	}
	ck, err := c.R.Cookie(c.cookieName())
	if err != nil {
		return errLogin
	}
	s := &session{}
	var uid int64
	err = c.db.QueryRow(`SELECT id,user_id,created_at,last_seen,elevated_until,ip FROM sessions WHERE token_hash=?`, auth.HashToken(ck.Value)).
		Scan(&s.ID, &uid, &s.Created, &s.LastSeen, &s.Elevated, &s.IP)
	if errors.Is(err, sql.ErrNoRows) {
		return errLogin
	} else if err != nil {
		return err
	}
	u, now := c.Org.Users[uid], c.ts()
	if u == nil || !u.Active {
		return errLogin
	}
	p := policyFor(u.Role)
	drop := now-s.LastSeen > p.idle || now-s.Created > p.absolute
	if u.Role == org.Admin && (s.IP != c.IP || !c.adminNetworkOK(c.IP)) {
		drop = true // сессия администратора привязана к адресу: украденная cookie на другом ПК бесполезна
	}
	if drop {
		_, _ = c.db.Exec(`DELETE FROM sessions WHERE id=?`, s.ID)
		c.setCookie("", -1)
		return errLogin
	}
	// Фоновый опрос не продлевает сессию, иначе открытая вкладка держала бы её вечно.
	if c.R.URL.Path != "/api/pulse" && now-s.LastSeen > 30 {
		_, _ = c.db.Exec(`UPDATE sessions SET last_seen=? WHERE id=?`, now, s.ID)
	}
	c.U, c.Sess = u, s
	if lv == session0 {
		return nil
	}
	if need := c.pending(); need != "" {
		return &apiError{Status: 403, Code: "setup_required", Msg: "Завершите настройку входа", Extra: need}
	}
	if lv >= adminOnly && u.Role != org.Admin {
		return forbidden("Доступно только администратору")
	}
	if lv == elevated {
		return c.requireElevated()
	}
	return nil
}

func (c *Ctx) requireElevated() error {
	if c.Sess.Elevated < c.ts() {
		return &apiError{Status: 403, Code: "elevation_required", Msg: "Подтвердите действие паролем"}
	}
	return nil
}

// pending: что пользователь обязан сделать до начала работы.
func (c *Ctx) pending() string {
	if c.U.MustChange || c.U.SimplePass && !c.simplePasswords(c.U.Role) {
		return "password"
	}
	if c.totpRequired(c.U.Role) && !c.U.TOTP {
		return "totp"
	}
	return ""
}

func (a *App) totpRequired(role string) bool {
	switch role {
	case org.Admin:
		return a.db.Setting("require_2fa_admin", "1") == "1"
	case org.Head:
		return a.db.Setting("require_2fa_heads", "0") == "1"
	}
	return a.db.Setting("require_2fa_employees", "0") == "1"
}

// simplePasswords: можно ли роли пользоваться паролем вроде «123». Администратору нельзя никогда.
func (a *App) simplePasswords(role string) bool {
	switch role {
	case org.Admin:
		return false
	case org.Head:
		return a.db.Setting("simple_passwords_heads", "0") == "1"
	}
	return a.db.Setting("simple_passwords_employees", "0") == "1"
}

// checkPassword проверяет новый пароль. simple: он слабый, но роли это разрешено.
func (a *App) checkPassword(role, login, password string) (simple bool, err error) {
	err = auth.ValidatePassword(role, login, password)
	if err == nil {
		return false, nil
	}
	if a.simplePasswords(role) && strings.TrimSpace(password) != "" && len(password) <= 512 {
		return true, nil
	}
	return false, bad("%s", err)
}

func parseNetworks(s string) ([]netip.Prefix, error) {
	var out []netip.Prefix
	for _, f := range strings.FieldsFunc(s, func(r rune) bool { return r == ',' || r == ' ' || r == '\n' || r == ';' }) {
		if p, err := netip.ParsePrefix(f); err == nil {
			out = append(out, p.Masked())
		} else if ip, err := netip.ParseAddr(f); err == nil {
			out = append(out, netip.PrefixFrom(ip, ip.BitLen()))
		} else {
			return nil, fmt.Errorf("неверный адрес или сеть: %s", f)
		}
	}
	return out, nil
}

func networksContain(list []netip.Prefix, ip string) bool {
	addr, err := netip.ParseAddr(ip)
	if err != nil {
		return false
	}
	for _, p := range list {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}

func (a *App) adminNetworkOK(ip string) bool {
	list, err := parseNetworks(a.db.Setting("admin_networks", ""))
	return err == nil && (len(list) == 0 || networksContain(list, ip))
}

// ---- защита от подбора ----

func tooMany(until, now int64) error {
	min := (until-now)/60 + 1
	return &apiError{Status: 429, Code: "throttled", Msg: fmt.Sprintf("Слишком много попыток. Повторите через %d мин.", min)}
}

// reserve засчитывает попытку до проверки пароля: параллельные запросы не обходят счётчик.
func (a *App) reserve(key string, limit int, window int64) error {
	now := a.ts()
	return a.db.Tx(func(tx *sql.Tx) error {
		var fails int
		var last, locked int64
		err := tx.QueryRow(`SELECT fails,last_at,locked_until FROM login_throttle WHERE key=?`, key).Scan(&fails, &last, &locked)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if locked > now {
			return tooMany(locked, now)
		}
		if now-last > window {
			fails = 0
		}
		fails++
		locked = 0
		if over := fails - limit; over >= 0 { // 1, 2, 4 … 60 минут
			locked = now + min(3600, int64(60)<<min(over, 6))
		}
		_, err = tx.Exec(`INSERT INTO login_throttle VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET fails=excluded.fails,last_at=excluded.last_at,locked_until=excluded.locked_until`, key, fails, now, locked)
		return err
	})
}

func (a *App) release(keys ...string) {
	for _, k := range keys {
		_, _ = a.db.Exec(`DELETE FROM login_throttle WHERE key=?`, k)
	}
}

var errBadLogin = &apiError{Status: 401, Code: "bad_credentials", Msg: "Неверный логин, пароль или код"}

func (c *Ctx) login() error {
	var in struct{ Login, Password, Code string }
	if err := c.Body(&in); err != nil {
		return err
	}
	in.Login = strings.ToLower(strings.TrimSpace(in.Login))
	if in.Login == "" || in.Password == "" || len(in.Login) > 100 || len(in.Password) > 512 {
		return errBadLogin
	}
	ipKey := "ip:" + c.IP
	if err := c.reserve(ipKey, 60, 15*60); err != nil {
		return err
	}
	pair, account := "pair:"+in.Login+"|"+c.IP, "acct:"+in.Login
	if err := c.reserve(pair, 6, 3600); err != nil {
		return err
	}
	var u *org.User
	for _, x := range c.Org.Users {
		if x.Login == in.Login {
			u = x
		}
	}
	if u == nil || !u.Active || u.Role == org.Admin && !c.adminNetworkOK(c.IP) {
		auth.BurnPassword(in.Password)
		return c.loginFailed(u)
	}
	// Распределённый подбор: общий счётчик на учётную запись. Адреса, с которых владелец уже входил,
	// он не блокирует, поэтому злоумышленник не может закрыть администратору доступ.
	var known int
	_ = c.db.QueryRow(`SELECT count(*) FROM known_ips WHERE user_id=? AND ip=? AND last_at>?`, u.ID, c.IP, c.ts()-90*86400).Scan(&known)
	if known == 0 {
		limit := 20
		if u.Role == org.Admin {
			limit = 10
		}
		if err := c.reserve(account, limit, 3600); err != nil {
			return err
		}
	}
	var hash string
	var secret []byte
	var last int64
	if err := c.db.QueryRow(`SELECT password_hash,totp_secret,totp_last_step FROM users WHERE id=?`, u.ID).Scan(&hash, &secret, &last); err != nil {
		return err
	}
	if !auth.CheckPassword(hash, in.Password) {
		return c.loginFailed(u)
	}
	if u.TOTP {
		if strings.TrimSpace(in.Code) == "" {
			c.release(pair, ipKey) // пароль верный, это не попытка подбора
			return c.JSON(map[string]bool{"need_code": true})
		}
		if ok, err := c.checkSecondFactor(u, secret, last, in.Code); err != nil {
			return err
		} else if !ok {
			return c.loginFailed(u)
		}
	}
	c.release(pair, account)
	c.U = u
	token, now := auth.NewToken(), c.ts()
	err := c.db.Tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`DELETE FROM sessions WHERE user_id=? AND last_seen<?`, u.ID, now-policyFor(u.Role).idle); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO sessions(token_hash,user_id,created_at,last_seen,ip,user_agent) VALUES(?,?,?,?,?,?)`,
			auth.HashToken(token), u.ID, now, now, c.IP, clip(c.R.UserAgent(), 300)); err != nil {
			return err
		}
		if _, err := tx.Exec(`UPDATE users SET last_login_at=? WHERE id=?`, now, u.ID); err != nil {
			return err
		}
		if known == 0 && u.LastLogin != 0 && u.Role != org.Employee {
			if err := c.notify(tx, u.ID, "security", 0, "Вход с нового адреса "+c.IP+". Если это были не вы, смените пароль и завершите чужие сессии."); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(`INSERT INTO known_ips VALUES(?,?,?) ON CONFLICT DO UPDATE SET last_at=excluded.last_at`, u.ID, c.IP, now); err != nil {
			return err
		}
		return c.audit(tx, "login", "user", u.ID, "")
	})
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	c.setCookie(token, int(policyFor(u.Role).absolute))
	return c.OK()
}

func (c *Ctx) loginFailed(u *org.User) error {
	err := c.db.Tx(func(tx *sql.Tx) error {
		if u == nil {
			// Введённый логин не пишем: туда по ошибке вводят пароль.
			return c.auditAs(tx, nil, "неизвестный логин", c.IP, "login_failed", "", 0, "")
		}
		if err := c.auditAs(tx, nil, u.FullName(), c.IP, "login_failed", "user", u.ID, ""); err != nil {
			return err
		}
		if u.Role != org.Admin {
			return nil
		}
		var fails int
		if err := tx.QueryRow(`SELECT count(*) FROM audit WHERE action='login_failed' AND object='user' AND object_id=? AND at>?`, u.ID, c.ts()-3600).Scan(&fails); err != nil {
			return err
		}
		if fails == 5 {
			for _, ad := range c.Org.Admins() {
				if err := c.notify(tx, ad.ID, "security", 0, "Пять неудачных попыток входа в учётную запись администратора за час. Последний адрес: "+c.IP); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	return errBadLogin
}

// checkSecondFactor принимает код приложения или одноразовый код восстановления.
func (c *Ctx) checkSecondFactor(u *org.User, sealed []byte, last int64, code string) (bool, error) {
	secret, err := c.box.Open(sealed)
	if err != nil {
		return false, fmt.Errorf("секрет 2FA пользователя %d: %w", u.ID, err)
	}
	if st, ok := auth.CheckTOTP(secret, code, last, c.now()); ok {
		r, err := c.db.Exec(`UPDATE users SET totp_last_step=? WHERE id=? AND totp_last_step<?`, st, u.ID, st)
		if err != nil {
			return false, err
		}
		n, _ := r.RowsAffected()
		return n == 1, nil
	}
	r, err := c.db.Exec(`DELETE FROM recovery_codes WHERE user_id=? AND hash=?`, u.ID, auth.HashToken(auth.NormalizeRecovery(code)))
	if err != nil {
		return false, err
	}
	n, _ := r.RowsAffected()
	if n > 0 {
		_ = c.notify(c.db, u.ID, "security", 0, "Использован код восстановления. Если это были не вы, срочно смените пароль.")
	}
	return n > 0, nil
}

// verifySelf повторно проверяет владельца сессии перед опасным действием.
func (c *Ctx) verifySelf(password, code string, second bool) error {
	key := fmt.Sprintf("self:%d", c.U.ID)
	if err := c.reserve(key, 6, 3600); err != nil {
		return err
	}
	var hash string
	var secret []byte
	var last int64
	if err := c.db.QueryRow(`SELECT password_hash,totp_secret,totp_last_step FROM users WHERE id=?`, c.U.ID).Scan(&hash, &secret, &last); err != nil {
		return err
	}
	wrong := &apiError{Status: 403, Code: "bad_credentials", Msg: "Неверный пароль или код"}
	if len(password) > 512 || !auth.CheckPassword(hash, password) {
		return wrong
	}
	if second && c.U.TOTP {
		ok, err := c.checkSecondFactor(c.U, secret, last, code)
		if err != nil {
			return err
		}
		if !ok {
			return wrong
		}
	}
	c.release(key)
	return nil
}

func (c *Ctx) elevate() error {
	var in struct{ Password, Code string }
	if err := c.Body(&in); err != nil {
		return err
	}
	if err := c.verifySelf(in.Password, in.Code, true); err != nil {
		return err
	}
	if _, err := c.db.Exec(`UPDATE sessions SET elevated_until=? WHERE id=?`, c.ts()+elevation, c.Sess.ID); err != nil {
		return err
	}
	return c.OK()
}

func (c *Ctx) logout() error {
	_, err := c.db.Exec(`DELETE FROM sessions WHERE id=?`, c.Sess.ID)
	if err != nil {
		return err
	}
	c.setCookie("", -1)
	return c.OK()
}

func (c *Ctx) bootstrap() error {
	return c.JSON(map[string]any{
		"needs_setup": len(c.Org.Admins()) == 0,
		"org_name":    c.db.Setting("org_name", "Корпоративная вики"),
		"version":     c.cfg.Version,
	})
}

func (c *Ctx) health() error {
	if err := c.db.Ping(); err != nil {
		return err
	}
	return c.OK()
}

var loginRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._\-]{2,49}$`)

func cleanLogin(s string) (string, error) {
	s = strings.ToLower(strings.TrimSpace(s))
	if !loginRe.MatchString(s) {
		return "", bad("Логин: от 3 до 50 символов, латинские буквы, цифры, точка, дефис, подчёркивание")
	}
	return s, nil
}

func (c *Ctx) setup() error {
	var in struct {
		Code, Login, Password, Last, First, Middle string
		OrgName                                    string `json:"org_name"`
	}
	if err := c.Body(&in); err != nil {
		return err
	}
	if err := c.reserve("setup:"+c.IP, 10, 3600); err != nil {
		return err
	}
	c.setupMu.Lock()
	defer c.setupMu.Unlock()
	if len(c.App.org.Load().Admins()) > 0 {
		return conflict("Система уже настроена")
	}
	if c.setupCode == "" || subtle.ConstantTimeCompare([]byte(strings.ToUpper(strings.TrimSpace(in.Code))), []byte(c.setupCode)) != 1 {
		return bad("Неверный код установки. Он напечатан в консоли сервера и лежит в файле setup-code.txt в каталоге данных")
	}
	login, err := cleanLogin(in.Login)
	if err != nil {
		return err
	}
	if strings.TrimSpace(in.Last) == "" {
		return bad("Укажите фамилию")
	}
	if err := auth.ValidatePassword(org.Admin, login, in.Password); err != nil {
		return bad("%s", err)
	}
	hash := auth.HashPassword(in.Password)
	err = c.db.Tx(func(tx *sql.Tx) error {
		now := c.ts()
		r, err := tx.Exec(`INSERT INTO users(login,password_hash,role,last_name,first_name,middle_name,must_change_password,created_at,read_baseline) VALUES(?,?,'admin',?,?,?,0,?,?)`,
			login, hash, trim(in.Last), trim(in.First), trim(in.Middle), now, now)
		if err != nil {
			return err
		}
		id, _ := r.LastInsertId()
		if n := trim(in.OrgName); n != "" {
			if err := store.SetSetting(tx, "org_name", n); err != nil {
				return err
			}
		}
		return c.auditAs(tx, id, trim(in.Last+" "+in.First), c.IP, "setup", "user", id, "Первый запуск, создан администратор")
	})
	if err != nil {
		return err
	}
	c.setupCode = ""
	_ = os.Remove(filepath.Join(c.cfg.Data, "setup-code.txt"))
	if err := c.reloadOrg(); err != nil {
		return err
	}
	return c.OK()
}

func trim(s string) string { return clip(strings.Join(strings.Fields(s), " "), 400) }

func (c *Ctx) me() error {
	u := c.U
	return c.JSON(map[string]any{
		"id": u.ID, "login": u.Login, "name": u.FullName(), "short": u.ShortName(), "role": u.Role, "unit_id": u.UnitID,
		"unit_path": c.Org.UnitPath(u.UnitID), "job_title": u.JobTitle, "email": u.Email, "phone": u.Phone,
		"perms": permsOf(u), "totp": u.TOTP, "totp_required": c.totpRequired(u.Role), "pending": c.pending(),
		"min_password": auth.MinLength(u.Role), "simple_password": c.simplePasswords(u.Role), "must_change": u.MustChange, "elevated": c.Sess.Elevated > c.ts(),
		"org_name": c.db.Setting("org_name", "Корпоративная вики"), "version": c.cfg.Version,
		"ai": c.db.Setting("ai_enabled", "0") == "1",
	})
}

func permsOf(u *org.User) []string {
	if u.Role == org.Admin {
		return org.HeadPerms
	}
	return u.PermList()
}

func (c *Ctx) updateMe() error {
	var in struct{ Email, Phone string }
	if err := c.Body(&in); err != nil {
		return err
	}
	if _, err := c.db.Exec(`UPDATE users SET email=?,phone=? WHERE id=?`, trim(in.Email), trim(in.Phone), c.U.ID); err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.OK()
}

func (c *Ctx) changePassword() error {
	var in struct{ Old, New string }
	if err := c.Body(&in); err != nil {
		return err
	}
	if err := c.verifySelf(in.Old, "", false); err != nil {
		return err
	}
	if in.Old == in.New {
		return bad("Новый пароль совпадает со старым")
	}
	simple, err := c.checkPassword(c.U.Role, c.U.Login, in.New)
	if err != nil {
		return err
	}
	hash := auth.HashPassword(in.New)
	err = c.db.Tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`UPDATE users SET password_hash=?,must_change_password=0,simple_password=? WHERE id=?`, hash, simple, c.U.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM sessions WHERE user_id=? AND id<>?`, c.U.ID, c.Sess.ID); err != nil {
			return err
		}
		return c.audit(tx, "password_changed", "user", c.U.ID, "")
	})
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.OK()
}

func (c *Ctx) totpStart() error {
	if c.U.TOTP {
		return conflict("Двухфакторная защита уже включена")
	}
	if c.pending() == "password" {
		return forbidden("Сначала смените временный пароль")
	}
	secret := auth.NewTOTPSecret()
	if _, err := c.db.Exec(`UPDATE users SET totp_secret=?,totp_last_step=0 WHERE id=? AND totp_enabled=0`, c.box.Seal(secret), c.U.ID); err != nil {
		return err
	}
	uri := auth.TOTPURI(c.db.Setting("org_name", "Wiki"), c.U.Login, secret)
	code, err := qr.Encode(uri, qr.M)
	if err != nil {
		return err
	}
	return c.JSON(map[string]string{"secret": auth.SecretText(secret), "uri": uri, "qr": "data:image/png;base64," + base64.StdEncoding.EncodeToString(code.PNG())})
}

func (c *Ctx) totpConfirm() error {
	var in struct{ Code string }
	if err := c.Body(&in); err != nil {
		return err
	}
	if c.U.TOTP {
		return conflict("Двухфакторная защита уже включена")
	}
	if err := c.reserve(fmt.Sprintf("totp:%d", c.U.ID), 10, 3600); err != nil {
		return err
	}
	var sealed []byte
	if err := c.db.QueryRow(`SELECT totp_secret FROM users WHERE id=?`, c.U.ID).Scan(&sealed); err != nil {
		return err
	}
	if sealed == nil {
		return bad("Сначала получите QR-код")
	}
	secret, err := c.box.Open(sealed)
	if err != nil {
		return err
	}
	st, ok := auth.CheckTOTP(secret, in.Code, 0, c.now())
	if !ok {
		return bad("Код не подошёл. Проверьте, что время на телефоне и на сервере совпадает")
	}
	codes := auth.NewRecoveryCodes()
	err = c.db.Tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`UPDATE users SET totp_enabled=1,totp_last_step=? WHERE id=?`, st, c.U.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM recovery_codes WHERE user_id=?`, c.U.ID); err != nil {
			return err
		}
		for _, x := range codes {
			if _, err := tx.Exec(`INSERT INTO recovery_codes VALUES(?,?)`, c.U.ID, auth.HashToken(x)); err != nil {
				return err
			}
		}
		return c.audit(tx, "totp_enabled", "user", c.U.ID, "")
	})
	if err != nil {
		return err
	}
	c.release(fmt.Sprintf("totp:%d", c.U.ID))
	_ = c.reloadOrg()
	return c.JSON(map[string]any{"recovery": codes})
}

func (c *Ctx) totpDisable() error {
	var in struct{ Password, Code string }
	if err := c.Body(&in); err != nil {
		return err
	}
	if c.totpRequired(c.U.Role) {
		return forbidden("Для вашей роли двухфакторная защита обязательна")
	}
	if err := c.verifySelf(in.Password, in.Code, true); err != nil {
		return err
	}
	err := c.db.Tx(func(tx *sql.Tx) error { return c.clearTOTP(tx, c.U.ID) })
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.OK()
}

func (c *Ctx) clearTOTP(tx *sql.Tx, uid int64) error {
	if _, err := tx.Exec(`UPDATE users SET totp_enabled=0,totp_secret=NULL,totp_last_step=0 WHERE id=?`, uid); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM recovery_codes WHERE user_id=?`, uid); err != nil {
		return err
	}
	return c.audit(tx, "totp_disabled", "user", uid, "")
}

func (c *Ctx) sessions() error {
	rows, err := c.db.Query(`SELECT id,created_at,last_seen,ip,user_agent FROM sessions WHERE user_id=? AND last_seen>? ORDER BY last_seen DESC`, c.U.ID, c.ts()-policyFor(c.U.Role).idle)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, created, seen int64
		var ip, ua string
		if err := rows.Scan(&id, &created, &seen, &ip, &ua); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": id, "created_at": created, "last_seen": seen, "ip": ip, "user_agent": ua, "current": id == c.Sess.ID})
	}
	return c.JSON(out)
}

func (c *Ctx) dropSession() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	if _, err := c.db.Exec(`DELETE FROM sessions WHERE id=? AND user_id=?`, id, c.U.ID); err != nil {
		return err
	}
	return c.OK()
}

// ResetAdmin восстанавливает доступ с консоли сервера: новый временный пароль, 2FA сброшена.
func (a *App) ResetAdmin(login string) (string, error) {
	login = strings.ToLower(strings.TrimSpace(login))
	for _, u := range a.org.Load().Users {
		if u.Login == login && u.Role == org.Admin {
			pass := auth.GeneratePassword()
			c := &Ctx{App: a, IP: "консоль сервера", Org: a.org.Load()}
			err := a.db.Tx(func(tx *sql.Tx) error {
				if err := c.clearTOTP(tx, u.ID); err != nil {
					return err
				}
				for _, q := range []string{`DELETE FROM sessions WHERE user_id=?`, `UPDATE users SET active=1,must_change_password=1 WHERE id=?`} {
					if _, err := tx.Exec(q, u.ID); err != nil {
						return err
					}
				}
				if _, err := tx.Exec(`UPDATE users SET password_hash=?,simple_password=0 WHERE id=?`, auth.HashPassword(pass), u.ID); err != nil {
					return err
				}
				if _, err := tx.Exec(`DELETE FROM login_throttle`); err != nil {
					return err
				}
				if err := store.SetSetting(tx, "admin_networks", ""); err != nil {
					return err
				}
				return c.audit(tx, "admin_reset", "user", u.ID, "Сброс через консоль сервера")
			})
			return pass, err
		}
	}
	return "", errors.New("администратор с таким логином не найден")
}

// Maintenance: ежедневная копия и уборка устаревших записей.
func (a *App) Maintenance(ctx context.Context) {
	t := time.NewTicker(10 * time.Minute)
	defer t.Stop()
	for {
		now := a.ts()
		_, _ = a.db.Exec(`DELETE FROM sessions WHERE created_at<?`, now-14*86400)
		_, _ = a.db.Exec(`DELETE FROM login_throttle WHERE last_at<?`, now-86400)
		_, _ = a.db.Exec(`DELETE FROM notifications WHERE read_at IS NOT NULL AND created_at<?`, now-180*86400)
		a.autoBackup()
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

package server

import (
	"archive/zip"
	"bytes"
	"encoding/base32"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/ilia-rib/corp-wiki/internal/auth"
)

type env struct {
	t   *testing.T
	app *App
	srv *httptest.Server
	now time.Time
}

type client struct {
	*env
	http   *http.Client
	login  string
	pass   string
	secret []byte
	id     int64
}

type M = map[string]any

const pass1 = "Kedr-7-Sosna-42x"

func newEnv(t *testing.T) *env {
	t.Helper()
	app, err := New(Config{Data: t.TempDir(), Version: "test", Web: fstest.MapFS{"index.html": {Data: []byte("<html></html>")}}})
	if err != nil {
		t.Fatal(err)
	}
	e := &env{t: t, app: app, now: time.Now()}
	app.now = func() time.Time { return e.now }
	e.srv = httptest.NewServer(app.Handler())
	t.Cleanup(func() { e.srv.Close(); app.Close() })
	return e
}

func (e *env) client() *client {
	jar, _ := cookiejar.New(nil)
	return &client{env: e, http: &http.Client{Jar: jar}}
}

func (c *client) raw(method, path string, body any) (*http.Response, []byte) {
	c.t.Helper()
	var r io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		r = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, c.srv.URL+path, r)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.http.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res, b
}

// do выполняет запрос и требует код ответа.
func (c *client) do(want int, method, path string, body any) M {
	c.t.Helper()
	res, b := c.raw(method, path, body)
	if res.StatusCode != want {
		c.t.Fatalf("%s %s от %s: код %d вместо %d: %s", method, path, c.login, res.StatusCode, want, b)
	}
	var m M
	_ = json.Unmarshal(b, &m)
	return m
}

func (c *client) list(path string) []M {
	c.t.Helper()
	res, b := c.raw("GET", path, nil)
	if res.StatusCode != 200 {
		c.t.Fatalf("GET %s: %d %s", path, res.StatusCode, b)
	}
	var l []M
	_ = json.Unmarshal(b, &l)
	return l
}

func (c *client) code() string {
	c.now = c.now.Add(31 * time.Second) // каждый код одноразовый
	return auth.TOTPCode(c.secret, c.now)
}

func id(m M) int64 { return int64(m["id"].(float64)) }

func (e *env) admin() *client {
	e.t.Helper()
	c := e.client()
	c.login, c.pass = "root", pass1
	c.do(200, "POST", "/api/setup", M{"code": e.app.SetupCode(), "login": "root", "password": pass1, "last": "Главный", "first": "Админ", "org_name": "Тест"})
	c.do(200, "POST", "/api/login", M{"login": "root", "password": pass1})
	// До включения 2FA администратору недоступно ничего, кроме настройки входа.
	if m := c.do(403, "GET", "/api/tree", nil); m["code"] != "setup_required" {
		e.t.Fatal(m)
	}
	c.enroll()
	c.id = id(c.do(200, "GET", "/api/me", nil))
	c.do(200, "POST", "/api/elevate", M{"password": pass1, "code": c.code()})
	return c
}

func (c *client) enroll() []any {
	c.t.Helper()
	m := c.do(200, "POST", "/api/me/2fa/start", M{})
	c.secret, _ = base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(m["secret"].(string))
	return c.do(200, "POST", "/api/me/2fa/confirm", M{"code": c.code()})["recovery"].([]any)
}

func (c *client) unit(parent int64, kind, name string) int64 {
	c.t.Helper()
	return id(c.do(200, "POST", "/api/units", M{"parent_id": parent, "kind": kind, "name": name}))
}

var allPerms = []string{"write", "comment", "upload", "export", "moderate", "users", "reports"}

// user создаёт пользователя от имени c, входит под ним и меняет временный пароль.
func (c *client) user(login, role string, unit int64) *client {
	c.t.Helper()
	m := c.do(200, "POST", "/api/users", M{"login": login, "role": role, "unit_id": unit, "last": login, "first": "Имя", "perms": allPerms})
	n := c.env.client()
	n.login, n.pass, n.id = login, pass1, id(m)
	n.do(200, "POST", "/api/login", M{"login": login, "password": m["password"]})
	n.do(403, "GET", "/api/tree", nil)
	n.do(200, "POST", "/api/me/password", M{"old": m["password"], "new": pass1})
	return n
}

func (c *client) draft(unit, section int64, title string) int64 {
	c.t.Helper()
	n := id(c.do(200, "POST", "/api/articles", M{"unit_id": unit, "section_user_id": section, "title": title}))
	c.save(n, title, "Текст статьи "+title, nil)
	return n
}

func (c *client) save(n int64, title, text string, access M) {
	c.t.Helper()
	b := M{"title": title, "content": text, "lock": c.lock(n)}
	if access != nil {
		b["access"] = access
	}
	c.do(200, "PUT", art(n, "/draft"), b)
}

func art(n int64, s string) string { return fmt.Sprintf("/api/articles/%d%s", n, s) }

func (c *client) lock(n int64) any {
	c.t.Helper()
	o, _ := c.do(200, "GET", art(n, "?view=working"), nil)["open"].(M)
	return o["lock"]
}

func (c *client) publish(want int, n int64) {
	c.t.Helper()
	c.do(want, "POST", art(n, "/publish"), M{"lock": c.lock(n)})
}

// world: департамент → направление → два отдела, и люди на каждом уровне.
type world struct {
	*env
	root, dirHead, headA, headB, empA, empB *client
	dep, dir, a, b                          int64
}

func newWorld(t *testing.T) *world {
	e := newEnv(t)
	w := &world{env: e, root: e.admin()}
	w.dep = w.root.unit(0, "Департамент", "ИТ")
	w.dir = w.root.unit(w.dep, "Направление", "Разработка")
	w.a = w.root.unit(w.dir, "Отдел", "Отдел А")
	w.b = w.root.unit(w.dir, "Отдел", "Отдел Б")
	w.dirHead = w.root.user("dirhead", "head", w.dir)
	w.headA = w.root.user("heada", "head", w.a)
	w.headB = w.root.user("headb", "head", w.b)
	w.empA = w.headA.user("empa", "employee", w.a)
	w.empB = w.headB.user("empb", "employee", w.b)
	return w
}

func TestModerationFlow(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	n := w.empA.draft(w.a, w.empA.id, "Регламент")

	// Черновик виден только автору (и администратору).
	for _, c := range []*client{w.headA, w.headB, w.empB, w.dirHead} {
		c.do(404, "GET", art(n, ""), nil)
	}
	w.empA.do(403, "POST", art(n, "/publish"), M{"lock": w.empA.lock(n)})
	w.empA.do(200, "POST", art(n, "/submit"), M{})
	w.empA.do(403, "PUT", art(n, "/draft"), M{"title": "x", "content": "x", "lock": w.empA.lock(n)})

	// Модерирует руководитель своего отдела и вышестоящий, но не соседний и не сам автор.
	w.headB.do(404, "GET", art(n, ""), nil)
	w.headB.do(404, "POST", art(n, "/publish"), M{"lock": 1})
	if q := w.headA.list("/api/moderation"); len(q) != 1 || q[0]["direct"] != true {
		t.Fatal(q)
	}
	if q := w.dirHead.list("/api/moderation"); len(q) != 1 || q[0]["direct"] != false {
		t.Fatal(q)
	}
	w.headA.do(400, "POST", art(n, "/reject"), M{"comment": "  "})
	w.headA.do(200, "POST", art(n, "/reject"), M{"comment": "Нет даты"})
	m := w.empA.do(200, "GET", art(n, ""), nil)
	if m["status"] != "rejected" || m["open"].(M)["comment"] != "Нет даты" {
		t.Fatal(m)
	}
	w.empA.save(n, "Регламент", "Исправлено, дата указана", nil)
	w.empA.do(200, "POST", art(n, "/submit"), M{})
	w.headA.do(409, "POST", art(n, "/publish"), M{"lock": 1}) // решение по устаревшей версии
	w.headA.publish(200, n)

	// После публикации сотрудник меняет текст только через руководителя.
	if s := w.empB.do(200, "GET", art(n, ""), nil); !strings.Contains(s["html"].(string), "Исправлено") || s["content"] != nil {
		t.Fatal(s)
	}
	w.empA.do(200, "POST", art(n, "/edit"), M{})
	w.empA.save(n, "Регламент 2", "Новая редакция", nil)
	w.empA.do(403, "POST", art(n, "/publish"), M{"lock": w.empA.lock(n)})
	w.empA.do(200, "POST", art(n, "/submit"), M{})
	if s := w.empB.do(200, "GET", art(n, "?view=working"), nil); s["title"] != "Регламент" || s["open"] != nil {
		t.Fatal("чужой видит неопубликованную правку", s)
	}
	w.headA.publish(200, n)
	if s := w.empB.do(200, "GET", art(n, ""), nil); s["title"] != "Регламент 2" {
		t.Fatal(s)
	}
	w.empA.do(403, "POST", art(n, "/unpublish"), M{})
	w.empA.do(403, "DELETE", art(n, ""), nil)
	w.empA.do(403, "POST", art(n, "/move"), M{"unit_id": w.a})
}

func TestHeadIsModeratedByHigherHead(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	n := w.headA.draft(w.a, 0, "Статья руководителя")
	w.headA.do(403, "POST", art(n, "/publish"), M{"lock": w.headA.lock(n)})
	w.headA.do(200, "POST", art(n, "/submit"), M{})
	w.dirHead.publish(200, n)
	// Над руководителем направления никого нет, он публикует сам.
	n = w.dirHead.draft(w.dir, 0, "Статья направления")
	w.dirHead.publish(200, n)
	// Нижестоящий не управляет статьями вышестоящего.
	w.headA.do(403, "POST", art(n, "/unpublish"), M{"comment": "x"})
	// Администратор может отключить модерацию руководителей.
	w.root.do(200, "PUT", "/api/settings", M{"review_heads": "0"})
	w.headA.publish(200, w.headA.draft(w.a, 0, "Без модерации"))
}

func TestUserManagementBoundaries(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	mk := func(login, role string, unit int64) M {
		return M{"login": login, "role": role, "unit_id": unit, "last": "Т", "perms": []string{"write"}}
	}
	w.headA.do(403, "POST", "/api/users", mk("user1", "employee", w.b)) // чужой отдел
	w.headA.do(403, "POST", "/api/users", mk("user2", "head", w.a))     // себе равный
	w.headA.do(403, "POST", "/api/users", mk("user3", "admin", 0))
	w.empA.do(403, "POST", "/api/users", mk("user4", "employee", w.a))
	w.dirHead.do(200, "POST", "/api/users", mk("user5", "head", w.b)) // вышестоящий назначает руководителя ниже
	w.dirHead.do(403, "POST", "/api/users", mk("user6", "head", w.dir))
	for _, c := range []*client{w.headA, w.dirHead, w.empA} {
		c.do(403, "POST", fmt.Sprintf("/api/users/%d/password", w.root.id), M{})
		c.do(403, "POST", "/api/units", M{"name": "Свой отдел"})
		c.do(403, "GET", "/api/settings", nil)
		c.do(403, "GET", "/api/audit", nil)
	}
	w.headA.do(403, "POST", fmt.Sprintf("/api/users/%d/password", w.empB.id), M{})
	w.headA.do(403, "POST", fmt.Sprintf("/api/users/%d/active", w.dirHead.id), M{"active": false})
	// Повышение через правку: сотрудник не станет администратором, перевод в чужой отдел запрещён.
	w.headA.do(403, "PATCH", fmt.Sprintf("/api/users/%d", w.empA.id), M{"last": "Т", "role": "admin"})
	w.headA.do(403, "PATCH", fmt.Sprintf("/api/users/%d", w.empA.id), M{"last": "Т", "role": "head", "unit_id": w.a})
	w.headA.do(403, "PATCH", fmt.Sprintf("/api/users/%d", w.empA.id), M{"last": "Т", "role": "employee", "unit_id": w.b})
	w.headA.do(403, "PATCH", fmt.Sprintf("/api/users/%d", w.headA.id), M{"last": "Т", "role": "head", "unit_id": w.dep})
	// Логины видны только тому, кто управляет пользователем.
	for _, u := range w.empA.list("/api/users") {
		if u["login"] != nil && id(u) != w.empA.id {
			t.Fatal("сотрудник видит чужой логин", u)
		}
	}
	// Переименование подразделения: своё можно, соседнее нельзя.
	w.headA.do(200, "PATCH", fmt.Sprintf("/api/units/%d", w.a), M{"name": "Отдел Альфа"})
	w.headA.do(403, "PATCH", fmt.Sprintf("/api/units/%d", w.b), M{"name": "Захват"})
	// Блокировка сразу обрывает сессию.
	w.headA.do(200, "POST", fmt.Sprintf("/api/users/%d/active", w.empA.id), M{"active": false})
	w.empA.do(401, "GET", "/api/tree", nil)
	// Последнего администратора нельзя ни заблокировать, ни понизить.
	w.root.do(403, "POST", fmt.Sprintf("/api/users/%d/active", w.root.id), M{"active": false})
}

func (c *client) upload(want int, n int64, name string, data []byte) M {
	c.t.Helper()
	var b bytes.Buffer
	mw := multipart.NewWriter(&b)
	f, _ := mw.CreateFormFile("file", name)
	_, _ = f.Write(data)
	mw.Close()
	res, err := c.http.Post(c.srv.URL+art(n, "/attachments"), mw.FormDataContentType(), &b)
	if err != nil {
		c.t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	if res.StatusCode != want {
		c.t.Fatalf("загрузка: %d %s", res.StatusCode, raw)
	}
	var m M
	_ = json.Unmarshal(raw, &m)
	return m
}

var pixel = []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\rIDATx\x9cc\xf8\xcf\xc0\xf0\x1f\x00\x05\x00\x01\xff\x89\x99=\x1d\x00\x00\x00\x00IEND\xaeB`\x82")

// Пример из ТЗ: читают все, а PDF и файлы выгружает только свой отдел.
func TestReadForAllExportForOwn(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	n := w.empA.draft(w.a, w.empA.id, "Инструкция")
	doc := w.empA.upload(200, n, "план.docx", []byte("doc"))["url"].(string)
	img := w.empA.upload(200, n, "схема.png", pixel)["url"].(string)
	hidden := w.empA.upload(200, n, "невставленная.png", pixel)["url"].(string)
	w.empA.save(n, "Инструкция", "![s](схема.png)", nil)
	w.empA.do(200, "POST", art(n, "/submit"), M{})
	w.empB.do(404, "GET", doc, nil)
	w.headA.publish(200, n)

	mate := w.headA.user("mate", "employee", w.a)
	for _, p := range []string{art(n, "/pdf"), art(n, "/md"), doc, img + "?download=1"} {
		if res, b := mate.raw("GET", p, nil); res.StatusCode != 200 || !strings.HasPrefix(res.Header.Get("Content-Disposition"), "attachment") {
			t.Fatal(p, res.StatusCode, string(b))
		}
		w.empB.do(403, "GET", p, nil)
	}
	w.empB.do(200, "GET", art(n, ""), nil)
	if res, _ := w.empB.raw("GET", img, nil); res.StatusCode != 200 || !strings.Contains(res.Header.Get("Content-Security-Policy"), "sandbox") {
		t.Fatal("картинка в тексте должна отображаться")
	}
	w.empB.do(403, "GET", hidden, nil)
	if res, b := mate.raw("GET", art(n, "/pdf"), nil); !bytes.HasPrefix(b, []byte("%PDF")) || res.Header.Get("Content-Type") != "application/pdf" {
		t.Fatal("не PDF")
	}
	// Право пользователя «выгрузка» сильнее разрешения статьи.
	w.headA.do(200, "PATCH", fmt.Sprintf("/api/users/%d", mate.id), M{"last": "Т", "role": "employee", "unit_id": w.a, "perms": []string{"write"}})
	mate.do(403, "GET", art(n, "/pdf"), nil)
}

func TestVisibilityRules(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	sees := func(c *client, n int64) bool {
		res, _ := c.raw("GET", art(n, ""), nil)
		in := false
		for _, a := range c.do(200, "GET", "/api/tree", nil)["articles"].([]any) {
			in = in || id(a.(M)) == n
		}
		found := false
		for _, a := range c.list("/api/search?q=" + url.QueryEscape("уникальнейший")) {
			found = found || id(a) == n
		}
		if in != (res.StatusCode == 200) || in != found {
			t.Fatalf("%s: дерево=%v статья=%d поиск=%v", c.login, in, res.StatusCode, found)
		}
		return in
	}
	r := func(s string, i int64) []M { return []M{{"subject": s, "id": i}} }
	for name, x := range map[string]struct {
		read []M
		want string // empB, headB, dirHead, headA
	}{
		"все":            {r("all", 0), "1111"},
		"свой отдел":     {r("own", 0), "0011"},
		"руководители":   {r("heads", 0), "0111"},
		"отдел Б":        {r("unit", w.b), "1111"},
		"конкретный":     {r("user", w.empB.id), "1011"},
		"только автор":   {[]M{}, "0011"},
		"рук. отдела Б":  {r("heads", w.b), "0111"},
		"всё направл-ие": {r("unit", w.dir), "1111"},
	} {
		n := w.empA.draft(w.a, 0, "Уникальнейший документ")
		w.empA.save(n, "Уникальнейший документ", "текст", M{"read": x.read, "export": []M{}})
		w.empA.do(200, "POST", art(n, "/submit"), M{})
		w.headA.publish(200, n)
		got := ""
		for _, c := range []*client{w.empB, w.headB, w.dirHead, w.headA} {
			if sees(c, n) {
				got += "1"
			} else {
				got += "0"
			}
		}
		if got != x.want || !sees(w.empA, n) || !sees(w.root, n) {
			t.Errorf("%s: %s вместо %s", name, got, x.want)
		}
	}
}

func TestMoveAndStructure(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	p := w.empA.draft(w.a, 0, "Родитель")
	k := id(w.empA.do(200, "POST", "/api/articles", M{"parent_id": p, "title": "Дочерняя"}))
	w.empA.do(200, "POST", art(p, "/submit"), M{})
	w.headA.publish(200, p)
	w.headA.do(403, "POST", art(p, "/move"), M{"unit_id": w.b}) // только внутри своего отдела
	w.headA.do(200, "POST", art(p, "/move"), M{"unit_id": w.a, "section_user_id": w.empA.id})
	w.dirHead.do(200, "POST", art(p, "/move"), M{"unit_id": w.b})
	if m := w.empA.do(200, "GET", art(k, ""), nil); int64(m["unit_id"].(float64)) != w.b {
		t.Fatal("вложенная статья не переехала", m)
	}
	w.root.do(400, "POST", art(p, "/move"), M{"parent_id": k})
	w.root.do(400, "POST", fmt.Sprintf("/api/units/%d/move", w.dep), M{"parent_id": w.a})
	w.root.do(409, "DELETE", fmt.Sprintf("/api/units/%d", w.a), nil)
	w.empB.do(403, "POST", "/api/articles", M{"unit_id": w.a, "title": "Чужой отдел"})
	w.empA.do(403, "POST", "/api/articles", M{"unit_id": w.a, "section_user_id": w.headA.id, "title": "Чужой раздел"})
	// Новый уровень над существующими.
	top := w.root.unit(0, "Дирекция", "Технологии")
	w.root.do(200, "POST", fmt.Sprintf("/api/units/%d/move", w.dep), M{"parent_id": top})
}

func TestUnreadBadges(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	w.now = w.now.Add(time.Hour)
	var list []int64
	for i := range 3 {
		n := w.empA.draft(w.a, 0, fmt.Sprint("Статья ", i))
		w.empA.do(200, "POST", art(n, "/submit"), M{})
		w.headA.publish(200, n)
		list = append(list, n)
	}
	unread := func(c *client) (n int) {
		for _, a := range c.do(200, "GET", "/api/tree", nil)["articles"].([]any) {
			if a.(M)["unread"] == true {
				n++
			}
		}
		return
	}
	if unread(w.empB) != 3 || unread(w.empA) != 0 || unread(w.headA) != 0 {
		t.Fatal(unread(w.empB), unread(w.empA), unread(w.headA))
	}
	w.empB.do(200, "GET", art(list[0], ""), nil)
	if unread(w.empB) != 2 {
		t.Fatal(unread(w.empB))
	}
	w.empB.do(200, "POST", "/api/read-all", M{"unit_id": w.b})
	if unread(w.empB) != 2 {
		t.Fatal("отметка в другом отделе не должна влиять")
	}
	w.empB.do(200, "POST", "/api/read-all", M{})
	if unread(w.empB) != 0 {
		t.Fatal(unread(w.empB))
	}
	if n := w.headA.user("newbie", "employee", w.a); unread(n) != 0 {
		t.Fatal("новичку старые статьи не показываются новыми")
	}
}

func TestReports(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	n := w.empA.draft(w.a, 0, "=1+1 Статья")
	w.empA.do(200, "POST", art(n, "/submit"), M{})
	w.headA.do(200, "POST", art(n, "/reject"), M{"comment": "исправить"})
	w.empA.do(200, "POST", art(n, "/submit"), M{})
	w.headA.publish(200, n)
	d := w.now.Format("2006-01-02")
	q := "/api/reports?from=" + d + "&to=" + d
	r := w.headA.do(200, "GET", q, nil)["sum"].(M)
	if r["published"] != 1.0 || r["rejected"] != 1.0 || r["submitted"] != 2.0 {
		t.Fatal(r)
	}
	if r := w.headB.do(200, "GET", q, nil)["sum"].(M); r["published"] != 0.0 {
		t.Fatal("чужие показатели", r)
	}
	w.headB.do(403, "GET", q+fmt.Sprintf("&unit_id=%d", w.a), nil)
	w.empA.do(403, "GET", q, nil)
	for f, magic := range map[string]string{"xlsx": "PK", "csv": "\ufeff", "pdf": "%PDF"} {
		res, b := w.root.raw("GET", strings.Replace(q, "reports", "reports/export", 1)+"&format="+f, nil)
		if res.StatusCode != 200 || !bytes.HasPrefix(b, []byte(magic)) {
			t.Fatal(f, res.StatusCode, string(b[:min(200, len(b))]))
		}
	}
}

func TestLoginProtection(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	root := e.admin()
	c := e.client()
	if m := c.do(200, "POST", "/api/login", M{"login": "root", "password": pass1}); m["need_code"] != true {
		t.Fatal(m)
	}
	c.do(401, "GET", "/api/me", nil)
	code := root.code()
	c.do(200, "POST", "/api/login", M{"login": "root", "password": pass1, "code": code})
	e.client().do(401, "POST", "/api/login", M{"login": "root", "password": pass1, "code": code}) // повтор кода
	x := e.client()
	for range 5 {
		x.raw("POST", "/api/login", M{"login": "root", "password": "неверный"})
	}
	if m := x.do(429, "POST", "/api/login", M{"login": "root", "password": pass1, "code": root.code()}); m["code"] != "throttled" {
		t.Fatal(m)
	}
	// Простой 31 минуту завершает сессию администратора.
	root.do(200, "GET", "/api/tree", nil)
	e.now = e.now.Add(31 * time.Minute)
	root.do(401, "GET", "/api/tree", nil)
}

func TestElevationAndCSRF(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	root := e.admin()
	root.do(200, "PUT", "/api/settings", M{"org_name": "Новое имя"})
	e.now = e.now.Add(11 * time.Minute)
	if m := root.do(403, "PUT", "/api/settings", M{"org_name": "x"}); m["code"] != "elevation_required" {
		t.Fatal(m)
	}
	root.do(403, "POST", "/api/users", M{"login": "second", "role": "admin", "last": "Второй"})
	root.do(200, "POST", "/api/elevate", M{"password": pass1, "code": root.code()})
	root.do(200, "POST", "/api/users", M{"login": "second", "role": "admin", "last": "Второй"})
	root.do(400, "PUT", "/api/settings", M{"admin_networks": "10.99.0.0/16"}) // отрезал бы сам себя

	req, _ := http.NewRequest("POST", e.srv.URL+"/api/units", strings.NewReader(`{"name":"x"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://evil.example")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	res, err := root.http.Do(req)
	if err != nil || res.StatusCode != 403 {
		t.Fatal(err, res.StatusCode)
	}
	res.Body.Close()
}

func TestAuditTamperEvident(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	root := e.admin()
	root.unit(0, "Отдел", "Первый")
	root.unit(0, "Отдел", "Второй")
	if m := root.do(200, "GET", "/api/audit/verify", nil); m["ok"] != true {
		t.Fatal(m)
	}
	if _, err := e.app.db.Exec(`UPDATE audit SET details='подмена' WHERE action='unit_created' AND details LIKE '%Первый%'`); err != nil {
		t.Fatal(err)
	}
	if m := root.do(200, "GET", "/api/audit/verify", nil); m["ok"] != false {
		t.Fatal("подмена не обнаружена")
	}
}

func TestBackupRestore(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	n := w.empA.draft(w.a, 0, "Сохранить меня")
	w.empA.upload(200, n, "f.txt", []byte("содержимое"))
	name := w.root.do(200, "POST", "/api/backups", M{})["name"].(string)
	w.dirHead.do(403, "GET", "/api/backups/"+name, nil)
	w.root.do(404, "GET", "/api/backups/"+url.PathEscape("../secret.key"), nil)
	dst := filepath.Join(t.TempDir(), "new")
	src := filepath.Join(w.app.cfg.Data, "backups", name)
	if err := Restore(src, dst); err != nil {
		t.Fatal(err)
	}
	if Restore(src, dst) == nil {
		t.Fatal("восстановление поверх живой базы должно быть запрещено")
	}
	app, err := New(Config{Data: dst})
	if err != nil {
		t.Fatal(err)
	}
	defer app.Close()
	var title string
	if err := app.db.QueryRow(`SELECT title FROM articles`).Scan(&title); err != nil || title != "Сохранить меня" {
		t.Fatal(err, title)
	}
	// Архив с выходом за пределы каталога отклоняется.
	evil := filepath.Join(t.TempDir(), "evil.zip")
	f, _ := os.Create(evil)
	z := zip.NewWriter(f)
	for _, s := range []string{"wiki.db", "../../evil"} {
		_, _ = z.Create(s)
	}
	z.Close()
	f.Close()
	if Restore(evil, filepath.Join(t.TempDir(), "x")) == nil {
		t.Fatal("zip slip")
	}
}

func TestDeleteRestoreAndTransfer(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	n := w.empA.draft(w.a, w.empA.id, "Черновик")
	w.empA.do(200, "DELETE", art(n, ""), nil)
	w.empA.do(404, "GET", art(n, ""), nil)
	w.root.do(200, "POST", art(n, "/restore"), M{})
	w.empA.do(200, "POST", art(n, "/submit"), M{})
	w.headA.publish(200, n)
	// Перевод сотрудника: статьи остаются отделу, автор сохраняется.
	w.dirHead.do(200, "PATCH", fmt.Sprintf("/api/users/%d", w.empA.id), M{"last": "empa", "first": "Имя", "role": "employee", "unit_id": w.b, "perms": allPerms})
	m := w.empB.do(200, "GET", art(n, ""), nil)
	if int64(m["unit_id"].(float64)) != w.a || m["section_user_id"] != 0.0 || id(m["author"].(M)) != w.empA.id {
		t.Fatal(m)
	}
	w.headA.do(200, "POST", art(n, "/unpublish"), M{"comment": "устарело"})
	w.empB.do(404, "GET", art(n, ""), nil)
	w.headA.do(200, "DELETE", art(n, ""), nil)
	w.headA.do(403, "DELETE", art(n, ""), nil) // окончательно удаляет только администратор
	w.root.do(200, "DELETE", art(n, ""), nil)
	w.root.do(404, "GET", art(n, ""), nil)
	w.root.do(409, "DELETE", fmt.Sprintf("/api/users/%d", w.headA.id), nil)
}

func TestSetupCodeSurvivesRestart(t *testing.T) {
	dir, codes := t.TempDir(), []string{}
	for range 2 {
		app, err := New(Config{Data: dir})
		if err != nil {
			t.Fatal(err)
		}
		codes = append(codes, app.SetupCode())
		app.Close()
	}
	if len(codes[0]) != 11 || codes[0] != codes[1] {
		t.Fatalf("код установки сменился: %q", codes)
	}
}

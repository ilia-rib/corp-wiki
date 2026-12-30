package server

import (
	"fmt"
	"testing"
)

func TestSimplePasswords(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	root, emp, head := w.root, w.empA, w.headA
	set := func(k, v string) { t.Helper(); root.do(200, "PUT", "/api/settings", M{k: v}) }
	pass := func(c *client, code int, p string) {
		t.Helper()
		c.do(code, "POST", "/api/me/password", M{"old": c.pass, "new": p})
		if code == 200 {
			c.pass = p
		}
	}
	pending := func(c *client) any { t.Helper(); return c.do(200, "GET", "/api/me", nil)["pending"] }

	// По умолчанию действуют прежние правила, разрешение даёт только администратор.
	pass(emp, 400, "123")
	head.do(403, "PUT", "/api/settings", M{"simple_passwords_employees": "1"})
	set("simple_passwords_employees", "1")
	if m := emp.do(200, "GET", "/api/me", nil); m["simple_password"] != true {
		t.Fatal(m)
	}
	pass(emp, 400, "  ")
	pass(emp, 200, "123")
	pass(emp, 200, "1")
	pass(head, 400, "123") // роли разрешаются отдельно
	pass(root, 400, "123") // администратору простой пароль недоступен
	again := w.env.client()
	again.do(200, "POST", "/api/login", M{"login": "empa", "password": "1"})
	again.do(200, "GET", "/api/tree", nil)

	// Руководитель может выдать простой временный пароль, при входе его всё равно меняют.
	m := head.do(200, "POST", fmt.Sprintf("/api/users/%d/password", emp.id), M{"password": "77"})
	emp.do(200, "POST", "/api/login", M{"login": "empa", "password": m["password"]})
	if emp.pass = "77"; pending(emp) != "password" {
		t.Fatal("временный пароль не потребовали сменить")
	}
	pass(emp, 200, "1")

	// Разрешение снято: простой пароль нужно заменить, строгие никого не касаются.
	set("simple_passwords_employees", "0")
	if pending(emp) != "password" || pending(w.empB) != "" || pending(head) != "" {
		t.Fatal(pending(emp), pending(w.empB), pending(head))
	}
	emp.do(403, "GET", "/api/tree", nil)
	pass(emp, 400, "2")
	pass(emp, 200, "Sosna-8-Kedr-44x")
	emp.do(200, "GET", "/api/tree", nil)

	// С простым паролем нельзя остаться, получив роль, которой он не разрешён.
	set("simple_passwords_employees", "1")
	pass(emp, 200, "5")
	root.do(200, "PATCH", fmt.Sprintf("/api/users/%d", emp.id), M{"role": "head", "unit_id": w.a, "last": "empa", "first": "Имя"})
	emp.do(200, "POST", "/api/login", M{"login": "empa", "password": "5"})
	if pending(emp) != "password" {
		t.Fatal("руководитель остался с простым паролем")
	}
	set("simple_passwords_heads", "1")
	if pending(emp) != "" {
		t.Fatal("разрешение руководителям не действует")
	}
}

func TestAdminWithoutTOTP(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	root := e.admin()
	off := func(code int) {
		t.Helper()
		root.do(code, "POST", "/api/me/2fa/disable", M{"password": pass1, "code": root.code()})
	}
	off(403) // требование действует, пока его не сняли
	root.do(200, "PUT", "/api/settings", M{"require_2fa_admin": "0"})
	root.do(403, "POST", "/api/me/2fa/disable", M{"password": pass1, "code": "000000"})
	off(200)

	c := e.client()
	if m := c.do(200, "POST", "/api/login", M{"login": "root", "password": pass1}); m["need_code"] == true {
		t.Fatal(m)
	}
	if m := c.do(200, "GET", "/api/me", nil); m["pending"] != "" || m["totp_required"] != false {
		t.Fatal(m)
	}
	c.do(403, "PUT", "/api/settings", M{"org_name": "x"}) // важные действия по-прежнему подтверждаются паролем
	c.do(200, "POST", "/api/elevate", M{"password": pass1})

	// Второй администратор тоже входит без телефона, пока требование снято.
	m := c.do(200, "POST", "/api/users", M{"login": "root2", "role": "admin", "last": "Второй", "first": "Админ"})
	d := e.client()
	d.do(200, "POST", "/api/login", M{"login": "root2", "password": m["password"]})
	d.do(200, "POST", "/api/me/password", M{"old": m["password"], "new": pass1})
	d.do(200, "GET", "/api/audit", nil)

	c.do(200, "PUT", "/api/settings", M{"require_2fa_admin": "1"})
	for _, x := range []*client{c, d} {
		if m := x.do(200, "GET", "/api/me", nil); m["pending"] != "totp" {
			t.Fatal(m)
		}
	}
}

package server

import (
	"fmt"
	"strings"
	"testing"
)

func TestFeedback(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	root, a, b := w.root, w.empA, w.empB
	req := func(kind, prio, title string) M {
		return M{"kind": kind, "priority": prio, "title": title, "body": "шаги"}
	}
	one := id(a.do(200, "POST", "/api/feedback", req("bug", "must", "Сбой печати")))
	two := id(b.do(200, "POST", "/api/feedback", req("feature", "could", "Тёмный PDF")))
	for _, x := range []M{req("bug", "urgent", "x"), req("idea", "must", "x"), req("bug", "must", "  "), req("bug", "must", strings.Repeat("я", 201))} {
		a.do(400, "POST", "/api/feedback", x)
	}
	find := func(c *client, id int64) M {
		for _, f := range c.list("/api/feedback") {
			if int64(f["id"].(float64)) == id {
				return f
			}
		}
		return nil
	}
	notes := func(c *client) (out []string) {
		for _, n := range c.list("/api/notifications") {
			if n["feedback_id"].(float64) != 0 {
				out = append(out, fmt.Sprintf("%s:%v", n["kind"], n["feedback_id"]))
			}
		}
		return
	}
	if len(notes(root)) != 2 {
		t.Fatal("администратор не узнал о новых обращениях", notes(root))
	}

	// Список видят все, правит автор до завершения и администратор.
	if f := find(b, one); f == nil || f["can_edit"] != false || f["title"] != "Сбой печати" {
		t.Fatal(f)
	}
	path := fmt.Sprintf("/api/feedback/%d", one)
	b.do(403, "PUT", path, req("bug", "should", "x"))
	a.do(200, "PUT", path, req("bug", "should", "Сбой печати PDF"))
	root.do(200, "PUT", path, req("bug", "must", "Сбой печати PDF"))

	// Комментарии и упоминания: автору и упомянутому по одному уведомлению, адрес почты упоминанием не считается.
	name := find(a, one)["user"].(string)
	b.do(200, "POST", path+"/comments", M{"text": "Повторилось, @" + strings.ToUpper(name) + ", проверьте x@" + name})
	root.do(400, "POST", path+"/comments", M{"text": " "})
	if got := notes(a); len(got) != 1 || got[0] != fmt.Sprintf("mention:%d", one) {
		t.Fatal(got)
	}
	root.do(200, "POST", path+"/comments", M{"text": "Смотрим"})
	if got := notes(a); len(got) != 2 || got[0] != fmt.Sprintf("feedback:%d", one) {
		t.Fatal(got)
	}
	cs := find(a, one)["comments"].([]any)
	if len(cs) != 2 || cs[0].(M)["can_delete"] != false || find(b, one)["comments"].([]any)[0].(M)["can_delete"] != true {
		t.Fatal(cs)
	}
	a.do(403, "DELETE", fmt.Sprintf("/api/feedback-comments/%d", id(cs[0].(M))), nil)
	b.do(200, "DELETE", fmt.Sprintf("/api/feedback-comments/%d", id(cs[0].(M))), nil)

	// Архив с датами: только администратор, повтор ничего не меняет, автор правит лишь открытое.
	both := M{"ids": []int64{one, two, 999}, "done": true}
	a.do(403, "POST", "/api/feedback/status", both)
	w.headA.do(403, "POST", "/api/feedback/delete", both)
	if n := root.do(200, "POST", "/api/feedback/status", both)["changed"]; n != 2.0 {
		t.Fatal(n)
	}
	if n := root.do(200, "POST", "/api/feedback/status", both)["changed"]; n != 0.0 {
		t.Fatal(n)
	}
	if f := find(a, one); f["done_at"].(float64) == 0 || f["at"].(float64) == 0 || f["can_edit"] != false {
		t.Fatal(f)
	}
	a.do(403, "PUT", path, req("bug", "should", "x"))
	root.do(200, "POST", "/api/feedback/status", M{"ids": []int64{one}, "done": false})
	if find(a, one)["done_at"].(float64) != 0 {
		t.Fatal("не вернулось в открытые")
	}

	// Обращение остаётся после удаления автора, комментарии удаляются вместе с обращением.
	root.do(200, "DELETE", fmt.Sprintf("/api/users/%d", b.id), nil)
	if f := find(root, two); f == nil || f["user"] == "" {
		t.Fatal("обращение пропало вместе с автором")
	}
	root.do(400, "POST", "/api/feedback/delete", M{"ids": []int64{}})
	root.do(200, "POST", "/api/feedback/delete", M{"ids": []int64{one, two}})
	var n int
	if err := w.app.db.QueryRow(`SELECT (SELECT count(*) FROM feedback)+(SELECT count(*) FROM feedback_comments)+(SELECT count(*) FROM notifications WHERE feedback_id IS NOT NULL)`).Scan(&n); err != nil || n != 0 {
		t.Fatal(n, err)
	}
	a.do(404, "POST", path+"/comments", M{"text": "x"})
	if m := root.do(200, "GET", "/api/audit/verify", nil); m["ok"] != true {
		t.Fatal(m)
	}
}

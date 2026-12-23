package server

import (
	"fmt"
	"slices"
	"strings"
	"testing"
)

func (c *client) tag(unit int64, name string) int64 {
	c.t.Helper()
	return id(c.do(200, "POST", "/api/tags", M{"unit_id": unit, "name": name}))
}

func tagPath(n int64) string { return fmt.Sprintf("/api/tags/%d", n) }

// tags сохраняет черновик с тегами и возвращает то, что приняла система.
func (c *client) tags(n int64, ids ...int64) []int64 {
	c.t.Helper()
	w := c.do(200, "GET", art(n, "?view=working"), nil)
	c.do(200, "PUT", art(n, "/draft"), M{"title": w["title"], "content": w["content"], "tags": ids, "lock": c.lock(n)})
	return c.shown(n, "?view=working")
}

func ints(v any) []int64 {
	out := []int64{}
	for _, x := range v.([]any) {
		out = append(out, int64(x.(float64)))
	}
	return out
}

func (c *client) shown(n int64, view string) []int64 {
	c.t.Helper()
	return ints(c.do(200, "GET", art(n, view), nil)["tags"])
}

func (c *client) found(path string) []string {
	c.t.Helper()
	out := []string{}
	for _, x := range c.list(path) {
		out = append(out, x["title"].(string))
	}
	slices.Sort(out)
	return out
}

// known: видимые теги «название:число статей».
func (c *client) known() []string {
	c.t.Helper()
	out := []string{}
	for _, x := range c.do(200, "GET", "/api/tree", nil)["tags"].([]any) {
		m := x.(M)
		out = append(out, fmt.Sprintf("%v:%v", m["name"], m["count"]))
	}
	return out
}

func same[T comparable](t *testing.T, what string, got []T, want ...T) {
	t.Helper()
	if !slices.Equal(got, want) {
		t.Fatalf("%s: %v вместо %v", what, got, want)
	}
}

func TestTagManagement(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	safety := w.root.tag(0, "  Охрана   труда ")
	w.headA.do(403, "POST", "/api/tags", M{"name": "Глобальный"})
	w.empA.do(403, "POST", "/api/tags", M{"name": "Стенд", "unit_id": w.a})
	w.headA.do(403, "POST", "/api/tags", M{"name": "Стенд", "unit_id": w.b})
	w.headA.do(403, "POST", "/api/tags", M{"name": "Стенд", "unit_id": w.dir})
	w.root.do(403, "POST", "/api/tags", M{"name": "Стенд", "unit_id": 9999})
	for _, bad := range []string{"", " # ", strings.Repeat("я", 51)} {
		w.root.do(400, "POST", "/api/tags", M{"name": bad})
	}
	a := w.headA.tag(w.a, "Стенд")
	b := w.headB.tag(w.b, "стенд") // в соседнем отделе своё слово
	dir := w.dirHead.tag(w.dir, "Релиз")

	// Одинаковых названий там, где теги видны вместе, не бывает.
	w.headA.do(409, "POST", "/api/tags", M{"name": "охрана труда", "unit_id": w.a})
	w.headA.do(409, "POST", "/api/tags", M{"name": "РЕЛИЗ", "unit_id": w.a})
	w.dirHead.do(409, "POST", "/api/tags", M{"name": "Стенд", "unit_id": w.dir})
	w.root.do(409, "POST", "/api/tags", M{"name": "Стенд"})
	w.headA.do(409, "PATCH", tagPath(a), M{"name": "Охрана труда"})

	// Чужой тег не виден, видимый чужой менять нельзя.
	same(t, "отдел А", w.empA.known(), "Охрана труда:0", "Релиз:0", "Стенд:0")
	w.headB.do(404, "PATCH", tagPath(a), M{"name": "Взлом"})
	w.headB.do(404, "DELETE", tagPath(a), nil)
	w.headA.do(403, "DELETE", tagPath(dir), nil)
	w.headA.do(403, "PATCH", tagPath(safety), M{"name": "Взлом"})
	w.empA.do(403, "DELETE", tagPath(a), nil)
	w.headA.do(403, "PATCH", tagPath(a), M{"name": "Стенд", "global": true})
	w.headA.do(200, "PATCH", tagPath(a), M{"name": "СТЕНД"}) // регистр своего тега менять можно

	// Повышение до глобального объединяет одноимённые теги, статьи тег сохраняют.
	na, nb := w.headA.draft(w.a, 0, "Статья А"), w.headB.draft(w.b, 0, "Статья Б")
	w.headA.tags(na, a)
	w.headB.tags(nb, b, safety)
	w.root.publish(200, na)
	w.root.publish(200, nb)
	w.root.do(200, "PATCH", tagPath(a), M{"name": "Стенд", "global": true})
	same(t, "после объединения", w.empB.known(), "Охрана труда:1", "Стенд:2", "Релиз:0")
	same(t, "теги Б", w.empA.shown(nb, ""), safety, a)
	same(t, "отбор", w.empB.found(fmt.Sprintf("/api/articles?tags=%d", a)), "Статья А", "Статья Б")

	// Удаление снимает тег со статей.
	w.root.do(200, "DELETE", tagPath(a), nil)
	same(t, "после удаления", w.empA.shown(nb, ""), safety)
	if m := w.root.do(200, "GET", "/api/audit/verify", nil); m["ok"] != true {
		t.Fatal(m)
	}
}

func TestTagsOnArticles(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	safety, order := w.root.tag(0, "Охрана труда"), w.root.tag(0, "Приказ")
	a, b, dir := w.headA.tag(w.a, "Стенд"), w.headB.tag(w.b, "Сборка"), w.dirHead.tag(w.dir, "Релиз")

	// Сотрудник сочетает глобальные теги с тегами своего отдела; чужие и несуществующие не принимаются.
	n := w.empA.draft(w.a, w.empA.id, "Памятка")
	same(t, "принятые теги", w.empA.tags(n, a, safety, b, dir, 9999, safety), safety, dir, a)
	w.empA.do(200, "POST", art(n, "/submit"), M{})
	same(t, "до публикации не считаются", w.empA.known(), "Охрана труда:0", "Приказ:0", "Релиз:0", "Стенд:0")
	w.headA.publish(200, n)
	same(t, "после публикации", w.empA.known(), "Охрана труда:1", "Приказ:0", "Релиз:1", "Стенд:1")

	// Соседний отдел читает статью, но тегов чужого отдела не видит и найти по ним не может.
	same(t, "соседний отдел", w.empB.shown(n, ""), safety, dir)
	same(t, "теги соседа", w.empB.known(), "Охрана труда:1", "Приказ:0", "Релиз:1", "Сборка:0")
	same(t, "отбор чужим тегом", w.empB.found(fmt.Sprintf("/api/articles?tags=%d", a)))
	same(t, "поиск чужого тега", w.empB.found("/api/search?q="+"стенд"))

	// Смена тегов опубликованной статьи тоже проходит модерацию.
	w.empA.do(200, "POST", art(n, "/edit"), M{})
	same(t, "правка", w.empA.tags(n, order), order)
	same(t, "читатели видят прежние", w.empA.shown(n, ""), safety, dir, a)
	w.empA.do(200, "POST", art(n, "/submit"), M{})
	same(t, "руководитель видит новые", w.headA.shown(n, "?view=working"), order)
	w.headA.publish(200, n)
	same(t, "опубликованы новые", w.empB.shown(n, ""), order)
	if m := w.headA.do(200, "GET", art(n, "/revisions/1"), nil); !slices.Equal(ints(m["tags"]), []int64{safety, dir, a}) {
		t.Fatal("в старой версии прежние теги", m["tags"])
	}
	// Сохранение без поля tags теги не трогает.
	w.empA.do(200, "POST", art(n, "/edit"), M{})
	w.empA.save(n, "Памятка", "Новый текст", nil)
	same(t, "без поля", w.empA.shown(n, "?view=working"), order)
	w.empA.do(200, "POST", art(n, "/discard"), M{})

	many := []int64{}
	for i := range 21 {
		many = append(many, w.root.tag(0, fmt.Sprintf("Тег %02d", i)))
	}
	n2 := w.empA.draft(w.a, 0, "Много")
	w.empA.do(400, "PUT", art(n2, "/draft"), M{"title": "Много", "content": "x", "tags": many, "lock": w.empA.lock(n2)})
}

func TestTagsMoveAndHidden(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	safety, a, dir := w.root.tag(0, "Охрана труда"), w.headA.tag(w.a, "Стенд"), w.dirHead.tag(w.dir, "Релиз")
	n := w.headA.draft(w.a, 0, "Памятка")
	w.headA.tags(n, safety, a, dir)
	w.root.publish(200, n)

	// В чужом отделе тег прежнего не действует ни на странице, ни в отборе, ни в счётчике.
	w.dirHead.do(200, "POST", art(n, "/move"), M{"unit_id": w.b})
	same(t, "после переноса", w.root.shown(n, ""), safety, dir)
	same(t, "отбор после переноса", w.root.found(fmt.Sprintf("/api/articles?tags=%d", a)))
	same(t, "счётчик после переноса", w.empA.known(), "Охрана труда:1", "Релиз:1", "Стенд:0")
	w.dirHead.do(200, "POST", art(n, "/move"), M{"unit_id": w.a})
	same(t, "вернулась", w.root.shown(n, ""), safety, dir, a)

	// Автор ушёл в другой отдел: невидимый ему тег при правке не теряется.
	w.root.do(200, "POST", art(n, "/author"), M{"author_id": w.empB.id})
	w.empB.do(200, "POST", art(n, "/edit"), M{})
	same(t, "автор из другого отдела", w.empB.tags(n, dir), dir)
	same(t, "руководитель видит всё", w.dirHead.shown(n, "?view=working"), dir, a)

	// Удалённое подразделение уносит свои теги.
	tmp := w.root.unit(w.dir, "Отдел", "Временный")
	w.root.tag(tmp, "Временное")
	w.root.do(200, "DELETE", fmt.Sprintf("/api/units/%d", tmp), nil)
	same(t, "теги", w.root.known(), "Охрана труда:1", "Релиз:1", "Стенд:1")
}

func TestTagSearch(t *testing.T) {
	t.Parallel()
	w := newWorld(t)
	safety, order, local := w.root.tag(0, "Охрана труда"), w.root.tag(0, "Приказ"), w.headA.tag(w.a, "Стенд")
	add := func(unit int64, title string, access M, tags ...int64) {
		n := w.root.draft(unit, 0, title)
		if access != nil {
			w.root.save(n, title, "Текст статьи "+title, access)
		}
		w.root.tags(n, tags...)
		w.root.publish(200, n)
	}
	add(w.a, "Каски", nil, safety, order, local)
	add(w.a, "Перчатки", nil, safety)
	add(w.b, "График", nil, order)
	add(w.b, "Охрана периметра и труда", nil)
	add(w.b, "Секрет", M{"read": []M{}, "export": []M{}}, safety)

	q := func(c *client, query string) []string { return c.found("/api/search?" + query) }
	tags := func(ids ...int64) string {
		return "tags=" + strings.ReplaceAll(strings.Trim(fmt.Sprint(ids), "[]"), " ", ",")
	}
	same(t, "один тег", q(w.empA, tags(safety)), "Каски", "Перчатки")
	same(t, "все теги сразу", q(w.empA, tags(safety, order)), "Каски")
	same(t, "глобальный с местным", q(w.empA, tags(order, local)), "Каски")
	same(t, "тег и текст", q(w.empA, "q=перчатка&"+tags(safety)), "Перчатки")
	same(t, "тег и чужой текст", q(w.empA, "q=график&"+tags(safety)))
	same(t, "название тега", q(w.empA, "q=охраны+труда"), "Каски", "Охрана периметра и труда", "Перчатки")
	same(t, "название местного тега", q(w.empA, "q=стенды"), "Каски")
	same(t, "название тега с отбором", q(w.empA, "q=приказ&"+tags(safety)), "Каски")
	same(t, "закрытая статья видна руководству", q(w.headB, tags(safety)), "Каски", "Перчатки", "Секрет")
	same(t, "отдел и тег", w.empA.found(fmt.Sprintf("/api/articles?unit_id=%d&%s", w.b, tags(order))), "График")
	same(t, "пустой поиск", q(w.empA, "q="))
	same(t, "нет такого тега", q(w.empA, tags(9999)))
	w.empA.do(400, "GET", "/api/search?tags=1)+OR+1", nil)
	w.empA.do(400, "GET", "/api/articles?tags=x", nil)

	// Теги попадают в выгрузку, но чужие отделу — нет.
	n := w.root.draft(w.a, 0, "Выгрузка")
	w.root.save(n, "Выгрузка", "Текст", M{"read": []M{{"subject": "all"}}, "export": []M{{"subject": "all"}}})
	w.root.tags(n, safety, local)
	w.root.publish(200, n)
	if _, b := w.empA.raw("GET", art(n, "/md"), nil); !strings.Contains(string(b), "> Теги: Охрана труда, Стенд\n") {
		t.Fatal(string(b))
	}
	if _, b := w.empB.raw("GET", art(n, "/md"), nil); !strings.Contains(string(b), "> Теги: Охрана труда\n") {
		t.Fatal(string(b))
	}
}

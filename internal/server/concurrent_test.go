package server

import (
	"encoding/json"
	"fmt"
	"sort"
	"sync"
	"testing"
	"time"
)

// Сорок сотрудников, руководитель и администратор работают одновременно, каждый в своём сеансе.
func TestConcurrentWork(t *testing.T) {
	e := newEnv(t)
	adm := e.admin()
	unit := adm.unit(0, "Отдел", "Отдел")
	head := adm.user("head.main", "head", unit)
	staff := make([]*client, 40)
	for i := range staff {
		staff[i] = adm.user(fmt.Sprintf("worker.%d", i), "employee", unit)
	}
	var mu sync.Mutex
	var took []time.Duration
	var bad []string
	call := func(c *client, method, path string, body any) M {
		start := time.Now()
		res, b := c.raw(method, path, body)
		mu.Lock()
		defer mu.Unlock()
		took = append(took, time.Since(start))
		if res.StatusCode != 200 {
			bad = append(bad, fmt.Sprintf("%s %s %s: %d %s", c.login, method, path, res.StatusCode, b))
			return nil
		}
		var m M
		_ = json.Unmarshal(b, &m)
		return m
	}
	const saves = 5
	var wg sync.WaitGroup
	for i, c := range staff {
		wg.Go(func() {
			m := call(c, "POST", "/api/articles", M{"unit_id": unit, "section_user_id": c.id, "parent_id": 0, "title": fmt.Sprintf("Статья %d", i)})
			if m == nil {
				return
			}
			n := id(m)
			w := call(c, "GET", art(n, "?view=working"), nil)
			if w == nil {
				return
			}
			lock := w["open"].(M)["lock"]
			for k := range saves {
				r := call(c, "PUT", art(n, "/draft"), M{"title": fmt.Sprintf("Статья %d", i), "content": fmt.Sprintf("Текст %d, правка %d", i, k), "access": w["access"], "lock": lock})
				if r == nil {
					return
				}
				lock = r["lock"]
				call(c, "GET", "/api/pulse", nil)
			}
			call(c, "POST", art(n, "/submit"), M{})
			call(head, "POST", art(n, "/publish"), M{"lock": call(head, "GET", art(n, "?view=working"), nil)["open"].(M)["lock"]})
			call(adm, "GET", "/api/tree", nil)
			if got := call(c, "GET", art(n, ""), nil); got["content"] != fmt.Sprintf("Текст %d, правка %d", i, saves-1) {
				mu.Lock()
				bad = append(bad, fmt.Sprintf("%s: чужой или старый текст: %v", c.login, got["content"]))
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	for _, s := range bad {
		t.Error(s)
	}
	sort.Slice(took, func(i, j int) bool { return took[i] < took[j] })
	t.Logf("запросов %d, медиана %v, 95%% быстрее %v, самый долгий %v", len(took), took[len(took)/2], took[len(took)*95/100], took[len(took)-1])
	if r := adm.do(200, "GET", "/api/audit/verify", nil); r["ok"] != true {
		t.Error("цепочка журнала нарушена", r)
	}
	if n := len(adm.list("/api/articles")); n != len(staff) {
		t.Errorf("опубликовано %d статей вместо %d", n, len(staff))
	}
}

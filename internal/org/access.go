package org

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// Rule — одна строка настройки доступа. Строки складываются по ИЛИ.
//
//	all    все пользователи системы
//	own    подразделение статьи вместе с вложенными (следует за статьёй при переносе)
//	heads  руководители (id=0 — все, иначе только внутри подразделения id)
//	unit   конкретное подразделение вместе с вложенными
//	user   конкретный пользователь
//
// Автор, руководство автора и администратор имеют доступ всегда. Пустой список = только они.
type Rule struct {
	Subject string `json:"subject"`
	ID      int64  `json:"id"`
}

type Access struct {
	Read   []Rule `json:"read"`
	Export []Rule `json:"export"`
}

func DefaultAccess() Access {
	return Access{Read: []Rule{{"all", 0}}, Export: []Rule{{"own", 0}}}
}

func ParseAccess(s string) Access {
	var a Access
	if json.Unmarshal([]byte(s), &a) != nil {
		return Access{} // при повреждённых данных закрываем доступ, а не открываем
	}
	return a
}

func (a Access) JSON() string { b, _ := json.Marshal(a); return string(b) }

func (o *Org) ValidateAccess(a *Access) error {
	for _, list := range []*[]Rule{&a.Read, &a.Export} {
		seen := map[Rule]bool{}
		out := []Rule{}
		for _, r := range *list {
			switch r.Subject {
			case "all", "own":
				r.ID = 0
			case "heads":
				if r.ID != 0 && o.Units[r.ID] == nil {
					continue
				}
			case "unit":
				if o.Units[r.ID] == nil {
					continue // подразделение удалено: правило больше никому ничего не даёт
				}
			case "user":
				if o.Users[r.ID] == nil {
					continue
				}
			default:
				return fmt.Errorf("неизвестное правило доступа %q", r.Subject)
			}
			if !seen[r] {
				seen[r] = true
				out = append(out, r)
			}
		}
		if len(out) > 200 {
			return errors.New("слишком много правил доступа")
		}
		*list = out
	}
	return nil
}

func (o *Org) match(u *User, rules []Rule, articleUnit int64) bool {
	for _, r := range rules {
		switch r.Subject {
		case "all":
			return true
		case "own":
			if o.Within(u.UnitID, articleUnit) {
				return true
			}
		case "heads":
			if u.Role == Head && (r.ID == 0 || o.Within(u.UnitID, r.ID)) {
				return true
			}
		case "unit":
			if o.Within(u.UnitID, r.ID) {
				return true
			}
		case "user":
			if u.ID == r.ID {
				return true
			}
		}
	}
	return false
}

// CanRead: доступ к опубликованной версии.
func (o *Org) CanRead(u *User, authorID, articleUnit int64, a Access) bool {
	return u.ID == authorID || o.Governs(u, articleUnit) || o.match(u, a.Read, articleUnit)
}

// CanExport: выгрузка PDF, исходника и файлов. Требует и права пользователя, и разрешения статьи.
func (o *Org) CanExport(u *User, authorID, articleUnit int64, a Access) bool {
	if !u.Can(PermExport) || !o.CanRead(u, authorID, articleUnit, a) {
		return false
	}
	return u.ID == authorID || o.Governs(u, articleUnit) || o.match(u, a.Export, articleUnit)
}

// IDs — список для SQL-условия IN.
func IDs(list []int64) string {
	if len(list) == 0 {
		return "(0)"
	}
	return "(" + strings.Trim(strings.ReplaceAll(fmt.Sprint(list), " ", ","), "[]") + ")"
}

// ReadableSQL — то же правило, что CanRead, в виде условия для списков.
// a — алиас articles. В строку попадают только целые числа из снимка структуры.
func (o *Org) ReadableSQL(u *User) string {
	const live = "a.deleted_at IS NULL AND a.live_rev_id IS NOT NULL"
	if u.Role == Admin {
		return "(" + live + ")"
	}
	chain := IDs(o.Chain(u.UnitID))
	cond := fmt.Sprintf(`a.author_id=%d OR EXISTS(SELECT 1 FROM article_access x WHERE x.article_id=a.id AND x.perm='read' AND (
		x.subject='all'
		OR x.subject='own' AND a.unit_id IN %s
		OR x.subject='unit' AND x.subject_id IN %s
		OR x.subject='user' AND x.subject_id=%d`, u.ID, chain, chain, u.ID)
	if u.Role == Head {
		cond += fmt.Sprintf(` OR x.subject='heads' AND (x.subject_id=0 OR x.subject_id IN %s)`, chain)
	}
	cond += "))"
	if u.Role == Head {
		cond += " OR a.unit_id IN " + IDs(o.Subtree(u.UnitID))
	}
	return "(" + live + " AND (" + cond + "))"
}

// Package org хранит снимок оргструктуры и все правила «кто над кем».
// Проверки полномочий собраны здесь, чтобы их можно было читать и тестировать отдельно от HTTP.
package org

import "strings"

const (
	Admin    = "admin"
	Head     = "head"
	Employee = "employee"
)

// Права, которые выдаются пользователю при создании.
const (
	PermWrite    = "write"    // создавать статьи
	PermComment  = "comment"  // комментировать
	PermUpload   = "upload"   // прикладывать файлы
	PermExport   = "export"   // выгружать PDF и файлы (если разрешает и сама статья)
	PermModerate = "moderate" // модерировать (руководители)
	PermUsers    = "users"    // управлять подчинёнными (руководители)
	PermReports  = "reports"  // отчёты (руководители)
)

var EmployeePerms = []string{PermWrite, PermComment, PermUpload, PermExport}
var HeadPerms = append(append([]string{}, EmployeePerms...), PermModerate, PermUsers, PermReports)

type Unit struct {
	ID       int64  `json:"id"`
	ParentID int64  `json:"parent_id"`
	Kind     string `json:"kind"`
	Name     string `json:"name"`
	Desc     string `json:"description"`
	Position int64  `json:"position"`
}

type User struct {
	ID         int64
	Login      string
	Role       string
	UnitID     int64
	Last       string
	First      string
	Middle     string
	JobTitle   string
	Email      string
	Phone      string
	Perms      map[string]bool
	Active     bool
	SimplePass bool // пароль слабый, принят по разрешению администратора
	TOTP       bool
	MustChange bool
	LastLogin  int64
	CreatedAt  int64
	Baseline   int64
}

func (u *User) FullName() string {
	return strings.TrimSpace(strings.Join(strings.Fields(u.Last+" "+u.First+" "+u.Middle), " "))
}

func (u *User) ShortName() string {
	s := u.Last
	for _, p := range []string{u.First, u.Middle} {
		if r := []rune(p); len(r) > 0 {
			if !strings.HasSuffix(s, ".") {
				s += " "
			}
			s += string(r[0]) + "."
		}
	}
	return s
}

func (u *User) Can(perm string) bool { return u.Role == Admin || u.Perms[perm] }

func (u *User) PermList() []string {
	out := []string{}
	for _, p := range HeadPerms {
		if u.Perms[p] {
			out = append(out, p)
		}
	}
	return out
}

func ParsePerms(s string) map[string]bool {
	m := map[string]bool{}
	for _, p := range strings.Split(s, ",") {
		if p != "" {
			m[p] = true
		}
	}
	return m
}

// Org — неизменяемый снимок. После правок структуры сервер строит новый.
type Org struct {
	Units map[int64]*Unit
	Users map[int64]*User
	Tags  map[int64]*Tag
	// ReviewHeads: статьи руководителя проходят модерацию вышестоящего руководителя.
	ReviewHeads bool
}

// Chain: подразделение и все его предки, от ближнего к корню.
func (o *Org) Chain(unit int64) []int64 {
	var out []int64
	for i := 0; unit != 0 && i < 100; i++ {
		u := o.Units[unit]
		if u == nil {
			break
		}
		out = append(out, unit)
		unit = u.ParentID
	}
	return out
}

// Within: unit совпадает с root или лежит внутри него.
func (o *Org) Within(unit, root int64) bool {
	if root == 0 {
		return false
	}
	for _, id := range o.Chain(unit) {
		if id == root {
			return true
		}
	}
	return false
}

func (o *Org) Subtree(root int64) []int64 {
	var out []int64
	for id := range o.Units {
		if o.Within(id, root) {
			out = append(out, id)
		}
	}
	return out
}

func (o *Org) UnitPath(unit int64) string {
	c := o.Chain(unit)
	names := make([]string, 0, len(c))
	for i := len(c) - 1; i >= 0; i-- {
		names = append(names, o.Units[c[i]].Name)
	}
	return strings.Join(names, " / ")
}

// Governs: пользователь руководит этим подразделением (администратор — любым).
func (o *Org) Governs(u *User, unit int64) bool {
	return u.Role == Admin || u.Role == Head && o.Within(unit, u.UnitID)
}

// above: actor стоит выше пары «роль в подразделении».
// Руководитель выше сотрудников своего поддерева и руководителей строго нижестоящих подразделений.
func (o *Org) above(actor *User, role string, unit int64) bool {
	if actor.Role == Admin {
		return true
	}
	if actor.Role != Head || !o.Within(unit, actor.UnitID) {
		return false
	}
	return role == Employee || role == Head && unit != actor.UnitID
}

func (o *Org) Above(actor, target *User) bool {
	return actor.ID != target.ID && o.above(actor, target.Role, target.UnitID)
}

// CanAssign: может ли actor создать или перевести пользователя с такой ролью в это подразделение.
func (o *Org) CanAssign(actor *User, role string, unit int64) bool {
	return actor.Can(PermUsers) && o.above(actor, role, unit)
}

func (o *Org) CanManage(actor, target *User) bool {
	return actor.Can(PermUsers) && o.Above(actor, target)
}

// CanModerate: actor вправе решать судьбу чужой статьи.
func (o *Org) CanModerate(actor *User, author *User, articleUnit int64) bool {
	if actor.Role == Admin {
		return true
	}
	if actor.ID == author.ID || !actor.Can(PermModerate) || !o.Governs(actor, articleUnit) {
		return false
	}
	switch author.Role {
	case Employee:
		return true // в том числе статьи сотрудников, позже переведённых в другой отдел
	case Head:
		return o.Above(actor, author)
	}
	return false
}

// CanSelfPublish: автор публикует собственную статью без чужого решения.
func (o *Org) CanSelfPublish(u *User, articleUnit int64) bool {
	if u.Role == Admin {
		return true
	}
	if u.Role != Head || !u.Can(PermModerate) || !o.Governs(u, articleUnit) {
		return false
	}
	return !o.ReviewHeads || len(o.Moderators(u, articleUnit)) == 0
}

func (o *Org) CanPublish(actor, author *User, articleUnit int64) bool {
	if actor.ID == author.ID {
		return o.CanSelfPublish(actor, articleUnit)
	}
	return o.CanModerate(actor, author, articleUnit)
}

// Moderators: ближайшие действующие руководители, которые вправе решать по статье.
// Пустой список означает, что решать может только администратор.
func (o *Org) Moderators(author *User, articleUnit int64) []*User {
	for _, unit := range o.Chain(articleUnit) {
		var found []*User
		for _, u := range o.Users {
			if u.Role == Head && u.Active && u.UnitID == unit && o.CanModerate(u, author, articleUnit) {
				found = append(found, u)
			}
		}
		if len(found) > 0 {
			return found
		}
	}
	return nil
}

func (o *Org) Admins() []*User {
	var out []*User
	for _, u := range o.Users {
		if u.Role == Admin && u.Active {
			out = append(out, u)
		}
	}
	return out
}

package server

import (
	"database/sql"
	"fmt"
	"sort"
	"strings"

	"github.com/ilia-rib/corp-wiki/internal/auth"
	"github.com/ilia-rib/corp-wiki/internal/org"
)

// ---- подразделения ----

type unitInput struct {
	ParentID    int64  `json:"parent_id"`
	Kind        string `json:"kind"`
	Name        string `json:"name"`
	Description string `json:"description"`
	BeforeID    int64  `json:"before_id"`
}

func null(id int64) any {
	if id == 0 {
		return nil
	}
	return id
}

func (c *Ctx) createUnit() error {
	var in unitInput
	if err := c.Body(&in); err != nil {
		return err
	}
	in.Name, in.Kind = trim(in.Name), trim(in.Kind)
	if in.Name == "" {
		return bad("Укажите название подразделения")
	}
	if in.Kind == "" {
		in.Kind = "Отдел"
	}
	if in.ParentID != 0 && c.Org.Units[in.ParentID] == nil {
		return bad("Вышестоящее подразделение не найдено")
	}
	if len(c.Org.Chain(in.ParentID)) >= 12 {
		return bad("Слишком большая вложенность")
	}
	var id int64
	err := c.db.Tx(func(tx *sql.Tx) error {
		r, err := tx.Exec(`INSERT INTO units(parent_id,kind,name,description,position,created_at) VALUES(?,?,?,?,(SELECT coalesce(max(position),0)+1 FROM units WHERE parent_id IS ?),?)`,
			null(in.ParentID), in.Kind, in.Name, clip(strings.TrimSpace(in.Description), 2000), null(in.ParentID), c.ts())
		if err != nil {
			return err
		}
		id, _ = r.LastInsertId()
		return c.audit(tx, "unit_created", "unit", id, in.Kind+" «"+in.Name+"»")
	})
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.JSON(map[string]int64{"id": id})
}

// updateUnit: администратор правит любое подразделение, руководитель — своё и вложенные.
func (c *Ctx) updateUnit() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	u := c.Org.Units[id]
	if u == nil {
		return errNotFound
	}
	if !c.Org.Governs(c.U, id) {
		return forbidden("Можно менять только своё подразделение")
	}
	var in unitInput
	if err := c.Body(&in); err != nil {
		return err
	}
	in.Name, in.Kind = trim(in.Name), trim(in.Kind)
	if in.Name == "" {
		return bad("Укажите название подразделения")
	}
	if in.Kind == "" || c.U.Role != org.Admin {
		in.Kind = u.Kind
	}
	err = c.db.Tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`UPDATE units SET name=?,kind=?,description=? WHERE id=?`, in.Name, in.Kind, clip(strings.TrimSpace(in.Description), 2000), id); err != nil {
			return err
		}
		return c.audit(tx, "unit_updated", "unit", id, fmt.Sprintf("%s «%s» → %s «%s»", u.Kind, u.Name, in.Kind, in.Name))
	})
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.OK()
}

func (c *Ctx) moveUnit() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	u := c.Org.Units[id]
	if u == nil {
		return errNotFound
	}
	var in unitInput
	if err := c.Body(&in); err != nil {
		return err
	}
	if in.ParentID != 0 {
		if c.Org.Units[in.ParentID] == nil {
			return bad("Вышестоящее подразделение не найдено")
		}
		if c.Org.Within(in.ParentID, id) {
			return bad("Нельзя переместить подразделение внутрь самого себя")
		}
	}
	err = c.db.Tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`UPDATE units SET parent_id=? WHERE id=?`, null(in.ParentID), id); err != nil {
			return err
		}
		if err := reorder(tx, "units", `parent_id IS ?`, []any{null(in.ParentID)}, id, in.BeforeID); err != nil {
			return err
		}
		return c.audit(tx, "unit_moved", "unit", id, "«"+u.Name+"» → "+orDash(c.Org.UnitPath(in.ParentID), "верхний уровень"))
	})
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.OK()
}

func orDash(s, def string) string {
	if s == "" {
		return def
	}
	return s
}

// reorder ставит id перед before (или в конец) среди соседей и перенумеровывает их.
func reorder(tx *sql.Tx, table, where string, args []any, id, before int64) error {
	rows, err := tx.Query(`SELECT id FROM `+table+` WHERE `+where+` ORDER BY position,id`, args...)
	if err != nil {
		return err
	}
	var list []int64
	placed := false
	for rows.Next() {
		var x int64
		if err := rows.Scan(&x); err != nil {
			rows.Close()
			return err
		}
		if x == id {
			continue
		}
		if x == before {
			list = append(list, id)
			placed = true
		}
		list = append(list, x)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	if !placed {
		list = append(list, id)
	}
	for i, x := range list {
		if _, err := tx.Exec(`UPDATE `+table+` SET position=? WHERE id=?`, i+1, x); err != nil {
			return err
		}
	}
	return nil
}

func (c *Ctx) deleteUnit() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	u := c.Org.Units[id]
	if u == nil {
		return errNotFound
	}
	err = c.db.Tx(func(tx *sql.Tx) error {
		for _, chk := range []struct{ q, msg string }{
			{`SELECT count(*) FROM units WHERE parent_id=?`, "вложенные подразделения"},
			{`SELECT count(*) FROM users WHERE unit_id=?`, "пользователи"},
			{`SELECT count(*) FROM articles WHERE unit_id=?`, "статьи (возможно, в корзине)"},
			{`SELECT count(*) FROM moderation_log WHERE unit_id=?`, "записи в истории публикаций, на которых строятся отчёты"},
		} {
			var n int
			if err := tx.QueryRow(chk.q, id).Scan(&n); err != nil {
				return err
			}
			if n > 0 {
				return conflict("Подразделение нельзя удалить: в нём есть %s", chk.msg)
			}
		}
		if _, err := tx.Exec(`DELETE FROM article_access WHERE subject IN('unit','heads') AND subject_id=?`, id); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM units WHERE id=?`, id); err != nil {
			return err
		}
		return c.audit(tx, "unit_deleted", "unit", id, u.Kind+" «"+u.Name+"»")
	})
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.OK()
}

// ---- пользователи ----

type userView struct {
	ID        int64    `json:"id"`
	Login     string   `json:"login,omitempty"`
	Name      string   `json:"name"`
	Short     string   `json:"short"`
	Last      string   `json:"last"`
	First     string   `json:"first"`
	Middle    string   `json:"middle"`
	Role      string   `json:"role"`
	UnitID    int64    `json:"unit_id"`
	JobTitle  string   `json:"job_title"`
	Email     string   `json:"email"`
	Phone     string   `json:"phone"`
	Active    bool     `json:"active"`
	Perms     []string `json:"perms,omitempty"`
	TOTP      *bool    `json:"totp,omitempty"`
	LastLogin int64    `json:"last_login_at,omitempty"`
	Manage    bool     `json:"can_manage"`
}

// view: служебные поля видны только тому, кто управляет пользователем.
func (c *Ctx) view(u *org.User) userView {
	v := userView{ID: u.ID, Name: u.FullName(), Short: u.ShortName(), Last: u.Last, First: u.First, Middle: u.Middle, Role: u.Role, UnitID: u.UnitID,
		JobTitle: u.JobTitle, Email: u.Email, Phone: u.Phone, Active: u.Active, Manage: c.Org.CanManage(c.U, u)}
	if v.Manage || u.ID == c.U.ID {
		v.Login, v.Perms, v.TOTP, v.LastLogin = u.Login, permsOf(u), &u.TOTP, u.LastLogin
	}
	return v
}

func (c *Ctx) listUsers() error {
	out := []userView{}
	for _, u := range c.Org.Users {
		out = append(out, c.view(u))
	}
	rank := map[string]int{org.Admin: 0, org.Head: 1, org.Employee: 2}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Role != out[j].Role {
			return rank[out[i].Role] < rank[out[j].Role]
		}
		if out[i].Name != out[j].Name {
			return out[i].Name < out[j].Name
		}
		return out[i].ID < out[j].ID
	})
	return c.JSON(out)
}

type userInput struct {
	Login        string   `json:"login"`
	Password     string   `json:"password"`
	Role         string   `json:"role"`
	UnitID       int64    `json:"unit_id"`
	Last         string   `json:"last"`
	First        string   `json:"first"`
	Middle       string   `json:"middle"`
	JobTitle     string   `json:"job_title"`
	Email        string   `json:"email"`
	Phone        string   `json:"phone"`
	Perms        []string `json:"perms"`
	MoveArticles bool     `json:"move_articles"`
}

func (in *userInput) clean() error {
	in.Last, in.First, in.Middle, in.JobTitle, in.Email, in.Phone = trim(in.Last), trim(in.First), trim(in.Middle), trim(in.JobTitle), trim(in.Email), trim(in.Phone)
	if in.Last == "" {
		return bad("Укажите фамилию")
	}
	return nil
}

// allowed проверяет место в структуре и набор прав: выдать можно только то, что есть у самого.
func (c *Ctx) allowed(in *userInput) (string, error) {
	switch in.Role {
	case org.Admin:
		if c.U.Role != org.Admin {
			return "", forbidden("Администраторов создаёт только администратор")
		}
		in.UnitID = 0
		return "", c.requireElevated()
	case org.Head, org.Employee:
		if c.Org.Units[in.UnitID] == nil {
			return "", bad("Выберите подразделение")
		}
	default:
		return "", bad("Неизвестная роль")
	}
	if !c.Org.CanAssign(c.U, in.Role, in.UnitID) {
		if in.Role == org.Head {
			return "", forbidden("Руководителя назначает администратор или руководитель вышестоящего подразделения")
		}
		return "", forbidden("Можно управлять сотрудниками только своего подразделения")
	}
	valid := org.EmployeePerms
	if in.Role == org.Head {
		valid = org.HeadPerms
	}
	var out []string
	for _, p := range valid {
		for _, x := range in.Perms {
			if x == p {
				if !c.U.Can(p) {
					return "", forbidden("Нельзя выдать право, которого нет у вас")
				}
				out = append(out, p)
				break
			}
		}
	}
	return strings.Join(out, ","), nil
}

func (c *Ctx) createUser() error {
	var in userInput
	if err := c.Body(&in); err != nil {
		return err
	}
	if err := in.clean(); err != nil {
		return err
	}
	perms, err := c.allowed(&in)
	if err != nil {
		return err
	}
	login, err := cleanLogin(in.Login)
	if err != nil {
		return err
	}
	simple := false
	if in.Password == "" {
		in.Password = auth.GeneratePassword()
	} else if simple, err = c.checkPassword(in.Role, login, in.Password); err != nil {
		return err
	}
	for _, u := range c.Org.Users {
		if u.Login == login {
			return conflict("Логин «%s» уже занят", login)
		}
	}
	hash := auth.HashPassword(in.Password)
	var id int64
	err = c.db.Tx(func(tx *sql.Tx) error {
		now := c.ts()
		r, err := tx.Exec(`INSERT INTO users(login,password_hash,role,unit_id,last_name,first_name,middle_name,job_title,email,phone,perms,created_by,created_at,read_baseline,simple_password) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			login, hash, in.Role, null(in.UnitID), in.Last, in.First, in.Middle, in.JobTitle, in.Email, in.Phone, perms, c.U.ID, now, now, simple)
		if err != nil {
			if strings.Contains(err.Error(), "UNIQUE") {
				return conflict("Логин «%s» уже занят", login)
			}
			return err
		}
		id, _ = r.LastInsertId()
		return c.audit(tx, "user_created", "user", id, fmt.Sprintf("%s %s, роль %s, %s, права: %s", in.Last, in.First, in.Role, c.Org.UnitPath(in.UnitID), perms))
	})
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.JSON(map[string]any{"id": id, "login": login, "password": in.Password})
}

// managed возвращает пользователя, которым вправе управлять текущий.
func (c *Ctx) managed() (*org.User, error) {
	id, err := c.PathID("id")
	if err != nil {
		return nil, err
	}
	t := c.Org.Users[id]
	if t == nil {
		return nil, errNotFound
	}
	if !c.Org.CanManage(c.U, t) {
		return nil, forbidden("Нет полномочий на управление этим пользователем")
	}
	if t.Role == org.Admin {
		if err := c.requireElevated(); err != nil {
			return nil, err
		}
	}
	return t, nil
}

func (c *Ctx) updateUser() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	t := c.Org.Users[id]
	if t == nil {
		return errNotFound
	}
	var in userInput
	if err := c.Body(&in); err != nil {
		return err
	}
	if err := in.clean(); err != nil {
		return err
	}
	perms := ""
	if self := id == c.U.ID; self {
		// Администратор может поправить собственные ФИО, но не роль.
		if c.U.Role != org.Admin {
			return forbidden("Свои данные меняет вышестоящий руководитель или администратор")
		}
		in.Role, in.UnitID = org.Admin, 0
	} else {
		if t, err = c.managed(); err != nil {
			return err
		}
		if in.Role == "" {
			in.Role = t.Role
		}
		if t.Role == org.Admin && in.Role != org.Admin && t.Active && len(c.Org.Admins()) < 2 {
			return conflict("Должен остаться хотя бы один администратор")
		}
		if in.Role != t.Role && (in.Role == org.Admin || t.Role == org.Admin) {
			if err := c.requireElevated(); err != nil {
				return err
			}
		}
		if perms, err = c.allowed(&in); err != nil {
			return err
		}
	}
	err = c.db.Tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`UPDATE users SET role=?,unit_id=?,last_name=?,first_name=?,middle_name=?,job_title=?,email=?,phone=?,perms=? WHERE id=?`,
			in.Role, null(in.UnitID), in.Last, in.First, in.Middle, in.JobTitle, in.Email, in.Phone, perms, id); err != nil {
			return err
		}
		if in.UnitID != t.UnitID {
			if in.MoveArticles && in.UnitID != 0 {
				if _, err := tx.Exec(`UPDATE articles SET unit_id=? WHERE section_user_id=? AND unit_id=?`, in.UnitID, id, t.UnitID); err != nil {
					return err
				}
			} else if _, err := tx.Exec(`UPDATE articles SET section_user_id=NULL WHERE section_user_id=? AND unit_id=?`, id, t.UnitID); err != nil {
				return err // статьи остаются отделу и переходят в общий раздел
			}
			// Связь «внутри статьи» не должна пересекать границу раздела.
			if _, err := tx.Exec(`UPDATE articles SET parent_id=NULL WHERE parent_id IS NOT NULL AND EXISTS(SELECT 1 FROM articles p WHERE p.id=articles.parent_id AND (p.unit_id<>articles.unit_id OR p.section_user_id IS NOT articles.section_user_id))`); err != nil {
				return err
			}
		}
		if in.Role != t.Role {
			if _, err := tx.Exec(`DELETE FROM sessions WHERE user_id=?`, id); err != nil {
				return err
			}
		}
		return c.audit(tx, "user_updated", "user", id, fmt.Sprintf("%s → %s %s %s, роль %s → %s, %s → %s, права: %s", t.FullName(), in.Last, in.First, in.Middle, t.Role, in.Role, orDash(c.Org.UnitPath(t.UnitID), "—"), orDash(c.Org.UnitPath(in.UnitID), "—"), perms))
	})
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.OK()
}

func (c *Ctx) resetPassword() error {
	t, err := c.managed()
	if err != nil {
		return err
	}
	var in struct{ Password string }
	if err := c.Body(&in); err != nil {
		return err
	}
	simple := false
	if in.Password == "" {
		in.Password = auth.GeneratePassword()
	} else if simple, err = c.checkPassword(t.Role, t.Login, in.Password); err != nil {
		return err
	}
	hash := auth.HashPassword(in.Password)
	err = c.db.Tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`UPDATE users SET password_hash=?,must_change_password=1,simple_password=? WHERE id=?`, hash, simple, t.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM sessions WHERE user_id=?`, t.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM login_throttle WHERE key=? OR key LIKE ? ESCAPE '\'`, "acct:"+t.Login, "pair:"+strings.ReplaceAll(t.Login, "_", `\_`)+"|%"); err != nil {
			return err
		}
		return c.audit(tx, "password_reset", "user", t.ID, t.FullName())
	})
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.JSON(map[string]string{"login": t.Login, "password": in.Password})
}

func (c *Ctx) resetTOTP() error {
	t, err := c.managed()
	if err != nil {
		return err
	}
	err = c.db.Tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`DELETE FROM sessions WHERE user_id=?`, t.ID); err != nil {
			return err
		}
		return c.clearTOTP(tx, t.ID)
	})
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.OK()
}

func (c *Ctx) setActive() error {
	t, err := c.managed()
	if err != nil {
		return err
	}
	var in struct{ Active bool }
	if err := c.Body(&in); err != nil {
		return err
	}
	if t.Role == org.Admin && !in.Active && t.Active && len(c.Org.Admins()) < 2 {
		return conflict("Должен остаться хотя бы один администратор")
	}
	err = c.db.Tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`UPDATE users SET active=? WHERE id=?`, in.Active, t.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM sessions WHERE user_id=?`, t.ID); err != nil {
			return err
		}
		action := "user_blocked"
		if in.Active {
			action = "user_unblocked"
		}
		return c.audit(tx, action, "user", t.ID, t.FullName())
	})
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.OK()
}

// deleteUser удаляет только ошибочно созданные записи. Автора статей можно лишь заблокировать:
// пометки об авторстве и отчёты должны сохраниться.
func (c *Ctx) deleteUser() error {
	t, err := c.managed()
	if err != nil {
		return err
	}
	if t.Role == org.Admin && len(c.Org.Admins()) < 2 {
		return conflict("Должен остаться хотя бы один администратор")
	}
	err = c.db.Tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`DELETE FROM article_access WHERE subject='user' AND subject_id=?`, t.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM users WHERE id=?`, t.ID); err != nil {
			if strings.Contains(err.Error(), "FOREIGN KEY") {
				return conflict("За пользователем числятся статьи или действия. Заблокируйте учётную запись вместо удаления")
			}
			return err
		}
		return c.audit(tx, "user_deleted", "user", t.ID, t.FullName())
	})
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.OK()
}

// ---- дерево ----

type treeArticle struct {
	ID       int64   `json:"id"`
	Title    string  `json:"title"`
	Unit     int64   `json:"unit_id"`
	Section  int64   `json:"section_user_id"`
	Parent   int64   `json:"parent_id"`
	Author   int64   `json:"author_id"`
	Status   string  `json:"status"`
	Unread   bool    `json:"unread"`
	Updated  bool    `json:"updated"`
	Favorite bool    `json:"favorite"`
	Pos      int64   `json:"pos"`
	Tags     []int64 `json:"tags"`
}

const unreadSQL = `(a.author_id<>%d AND a.published_at>%d AND r.rev_number IS NULL)`

func (c *Ctx) unread() string { return fmt.Sprintf(unreadSQL, c.U.ID, c.U.Baseline) }

func (c *Ctx) tree() error {
	version := c.version.Load()
	parents := map[int64]int64{}
	pr, err := c.db.Query(`SELECT id,coalesce(parent_id,0) FROM articles`)
	if err != nil {
		return err
	}
	for pr.Next() {
		var id, p int64
		if err := pr.Scan(&id, &p); err != nil {
			pr.Close()
			return err
		}
		parents[id] = p
	}
	pr.Close()
	rows, err := c.db.Query(`SELECT a.id,a.title,a.unit_id,coalesce(a.section_user_id,0),coalesce(a.parent_id,0),a.author_id,
		CASE WHEN a.live_rev_id IS NOT NULL THEN 'published' ELSE coalesce(o.state,'draft') END,
		a.live_rev_id IS NOT NULL AND `+c.unread()+`,
		a.live_rev_id IS NOT NULL AND r.rev_number IS NOT NULL AND r.rev_number<l.number,
		f.user_id IS NOT NULL, a.position, coalesce(l.tags,o.tags,'[]')
		FROM articles a LEFT JOIN revisions l ON l.id=a.live_rev_id LEFT JOIN revisions o ON o.article_id=a.id AND o.state<>'approved'
		LEFT JOIN reads r ON r.article_id=a.id AND r.user_id=? LEFT JOIN favorites f ON f.article_id=a.id AND f.user_id=?
		WHERE `+c.Org.ReadableSQL(c.U)+` OR (a.deleted_at IS NULL AND a.live_rev_id IS NULL AND a.author_id=?)
		ORDER BY a.position,a.id`, c.U.ID, c.U.ID, c.U.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	list := []*treeArticle{}
	byID := map[int64]*treeArticle{}
	for rows.Next() {
		t := &treeArticle{}
		var tags string
		if err := rows.Scan(&t.ID, &t.Title, &t.Unit, &t.Section, &t.Parent, &t.Author, &t.Status, &t.Unread, &t.Updated, &t.Favorite, &t.Pos, &tags); err != nil {
			return err
		}
		t.Tags = c.Org.VisibleTags(c.U, t.Unit, org.ParseTags(tags))
		list = append(list, t)
		byID[t.ID] = t
	}
	if err := rows.Err(); err != nil {
		return err
	}
	// Если родительская статья читателю не видна, поднимаем к ближайшей видимой.
	for _, t := range list {
		p := t.Parent
		for i := 0; p != 0 && byID[p] == nil && i < 1000; i++ {
			p = parents[p]
		}
		if byID[p] == nil {
			p = 0
		}
		t.Parent = p
	}
	units := []*org.Unit{}
	for _, u := range c.Org.Units {
		units = append(units, u)
	}
	sort.Slice(units, func(i, j int) bool {
		if units[i].Position != units[j].Position {
			return units[i].Position < units[j].Position
		}
		return units[i].ID < units[j].ID
	})
	type person struct {
		ID     int64  `json:"id"`
		Name   string `json:"name"`
		Short  string `json:"short"`
		Role   string `json:"role"`
		Unit   int64  `json:"unit_id"`
		Job    string `json:"job_title"`
		Active bool   `json:"active"`
	}
	people := []person{}
	for _, u := range c.Org.Users {
		people = append(people, person{u.ID, u.FullName(), u.ShortName(), u.Role, u.UnitID, u.JobTitle, u.Active})
	}
	sort.Slice(people, func(i, j int) bool {
		if people[i].Name != people[j].Name {
			return people[i].Name < people[j].Name
		}
		return people[i].ID < people[j].ID
	})
	tags, err := c.tagRows()
	if err != nil {
		return err
	}
	return c.JSON(map[string]any{"version": version, "units": units, "people": people, "articles": list, "tags": tags})
}

// pulse — лёгкий опрос раз в несколько секунд: номер версии и счётчики.
func (c *Ctx) pulse() error {
	var notif int
	if err := c.db.QueryRow(`SELECT count(*) FROM notifications WHERE user_id=? AND read_at IS NULL`, c.U.ID).Scan(&notif); err != nil {
		return err
	}
	out := map[string]any{"version": c.version.Load(), "notifications": notif, "elevated": c.Sess.Elevated > c.ts()}
	if c.cfg.Port != nil {
		if p := c.cfg.Port.Moved(LocalPort(c.R.Context())); p != 0 {
			out["moved_port"] = p
		}
	}
	if c.U.Role != org.Employee {
		q, err := c.queue()
		if err != nil {
			return err
		}
		n := 0
		for _, x := range q {
			if x.Direct {
				n++
			}
		}
		out["moderation"] = n
	}
	if c.U.Role == org.Admin {
		var e int
		if err := c.db.QueryRow(`SELECT count(*) FROM errors WHERE resolved=0`).Scan(&e); err != nil {
			return err
		}
		out["errors"] = e
	}
	return c.JSON(out)
}

// readAll помечает прочитанными все видимые статьи: везде, в подразделении с вложенными или в разделе сотрудника.
func (c *Ctx) readAll() error {
	var in struct {
		UnitID    int64 `json:"unit_id"`
		SectionID int64 `json:"section_user_id"`
	}
	if err := c.Body(&in); err != nil {
		return err
	}
	where := ""
	if in.UnitID != 0 {
		list := []string{"0"}
		for _, id := range c.Org.Subtree(in.UnitID) {
			list = append(list, fmt.Sprint(id))
		}
		where += " AND a.unit_id IN (" + strings.Join(list, ",") + ")"
	}
	if in.SectionID != 0 {
		where += fmt.Sprintf(" AND a.section_user_id=%d", in.SectionID)
	}
	_, err := c.db.Exec(`INSERT INTO reads SELECT ?,a.id,l.number,? FROM articles a JOIN revisions l ON l.id=a.live_rev_id WHERE `+c.Org.ReadableSQL(c.U)+where+
		` ON CONFLICT(user_id,article_id) DO UPDATE SET rev_number=excluded.rev_number,read_at=excluded.read_at WHERE excluded.rev_number>reads.rev_number`, c.U.ID, c.ts())
	if err != nil {
		return err
	}
	return c.OK()
}

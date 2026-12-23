package server

import (
	"database/sql"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/ilia-rib/corp-wiki/internal/org"
)

type tagInput struct {
	Name   string `json:"name"`
	UnitID int64  `json:"unit_id"`
	Global bool   `json:"global"` // сделать тег подразделения глобальным
}

func tagName(s string) (string, error) {
	s = strings.TrimSpace(strings.TrimLeft(strings.Join(strings.Fields(s), " "), "# "))
	if s == "" {
		return "", bad("Укажите название тега")
	}
	if utf8.RuneCountInString(s) > 50 {
		return "", bad("Название тега длиннее 50 символов")
	}
	return s, nil
}

// scope — подпись области тега для журнала и сообщений.
func (c *Ctx) scope(unit int64) string {
	if unit == 0 {
		return "глобальный"
	}
	return c.Org.UnitPath(unit)
}

func (c *Ctx) checkSameTag(name string, unit, except int64) error {
	t := c.Org.SameTag(name, unit, except)
	switch {
	case t == nil:
		return nil
	case t.Unit == 0:
		return conflict("Глобальный тег «%s» уже есть", t.Name)
	case unit == 0:
		return conflict("Тег «%s» уже есть в подразделении «%s». Его можно сделать глобальным", t.Name, c.Org.UnitPath(t.Unit))
	}
	return conflict("Тег «%s» уже есть в подразделении «%s»", t.Name, c.Org.UnitPath(t.Unit))
}

func (c *Ctx) createTag() error {
	var in tagInput
	if err := c.Body(&in); err != nil {
		return err
	}
	name, err := tagName(in.Name)
	if err != nil {
		return err
	}
	if !c.Org.CanManageTags(c.U, in.UnitID) {
		if in.UnitID == 0 {
			return forbidden("Глобальные теги задаёт администратор")
		}
		return forbidden("Теги подразделения задаёт его руководитель")
	}
	if err := c.checkSameTag(name, in.UnitID, 0); err != nil {
		return err
	}
	var id int64
	err = c.db.Tx(func(tx *sql.Tx) error {
		r, err := tx.Exec(`INSERT INTO tags(unit_id,name,created_at) VALUES(?,?,?)`, null(in.UnitID), name, c.ts())
		if err != nil {
			return err
		}
		id, _ = r.LastInsertId()
		return c.audit(tx, "tag_created", "tag", id, "«"+name+"», "+c.scope(in.UnitID))
	})
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.JSON(map[string]int64{"id": id})
}

// managedTag: чужой тег неотличим от несуществующего, видимый, но чужой — запрещён.
func (c *Ctx) managedTag() (*org.Tag, error) {
	id, err := c.PathID("id")
	if err != nil {
		return nil, err
	}
	t := c.Org.Tags[id]
	if t == nil || !c.Org.SeesTag(c.U, t) {
		return nil, errNotFound
	}
	if !c.Org.CanManageTags(c.U, t.Unit) {
		return nil, forbidden("Глобальные теги меняет администратор, теги подразделения — его руководитель")
	}
	return t, nil
}

func (c *Ctx) updateTag() error {
	t, err := c.managedTag()
	if err != nil {
		return err
	}
	var in tagInput
	if err := c.Body(&in); err != nil {
		return err
	}
	name, err := tagName(in.Name)
	if err != nil {
		return err
	}
	if in.Global && t.Unit != 0 {
		return c.promoteTag(t, name)
	}
	if err := c.checkSameTag(name, t.Unit, t.ID); err != nil {
		return err
	}
	err = c.db.Tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`UPDATE tags SET name=? WHERE id=?`, name, t.ID); err != nil {
			return err
		}
		return c.audit(tx, "tag_renamed", "tag", t.ID, fmt.Sprintf("«%s» → «%s», %s", t.Name, name, c.scope(t.Unit)))
	})
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.OK()
}

// promoteTag делает тег подразделения глобальным. Одноимённые теги других подразделений вливаются в него,
// их статьи тег не теряют.
func (c *Ctx) promoteTag(t *org.Tag, name string) error {
	if !c.Org.CanManageTags(c.U, 0) {
		return forbidden("Глобальные теги задаёт администратор")
	}
	var same []*org.Tag
	for _, x := range c.Org.Tags {
		if x.ID == t.ID || !strings.EqualFold(x.Name, name) {
			continue
		}
		if x.Unit == 0 {
			return conflict("Глобальный тег «%s» уже есть", x.Name)
		}
		same = append(same, x)
	}
	err := c.db.Tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`UPDATE tags SET unit_id=NULL,name=? WHERE id=?`, name, t.ID); err != nil {
			return err
		}
		details := fmt.Sprintf("«%s», %s", name, c.scope(t.Unit))
		for _, x := range same {
			for _, s := range []string{
				`INSERT OR IGNORE INTO article_tags(tag_id,article_id) SELECT ?1,article_id FROM article_tags WHERE tag_id=?2`,
				`UPDATE revisions SET tags=(SELECT json_group_array(DISTINCT CASE value WHEN ?2 THEN ?1 ELSE value END) FROM json_each(revisions.tags)) WHERE EXISTS(SELECT 1 FROM json_each(revisions.tags) WHERE value=?2)`,
			} {
				if _, err := tx.Exec(s, t.ID, x.ID); err != nil {
					return err
				}
			}
			if _, err := tx.Exec(`DELETE FROM tags WHERE id=?`, x.ID); err != nil {
				return err
			}
			details += "; объединён с тегом: " + c.scope(x.Unit)
		}
		return c.audit(tx, "tag_promoted", "tag", t.ID, details)
	})
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.OK()
}

func (c *Ctx) deleteTag() error {
	t, err := c.managedTag()
	if err != nil {
		return err
	}
	err = c.db.Tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`DELETE FROM tags WHERE id=?`, t.ID); err != nil {
			return err
		}
		return c.audit(tx, "tag_deleted", "tag", t.ID, "«"+t.Name+"», "+c.scope(t.Unit))
	})
	if err != nil {
		return err
	}
	_ = c.reloadOrg()
	return c.OK()
}

type tagRow struct {
	ID     int64  `json:"id"`
	Name   string `json:"name"`
	Unit   int64  `json:"unit_id"`
	Count  int    `json:"count"` // опубликованные статьи, доступные пользователю
	Manage bool   `json:"can_manage"`
}

// tagRows — видимые пользователю теги для дерева.
func (c *Ctx) tagRows() ([]tagRow, error) {
	rows, err := c.db.Query(`SELECT x.tag_id,a.unit_id,count(*) FROM article_tags x JOIN articles a ON a.id=x.article_id WHERE ` + c.Org.ReadableSQL(c.U) + ` GROUP BY 1,2`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	count := map[int64]int{}
	for rows.Next() {
		var id, unit int64
		var n int
		if err := rows.Scan(&id, &unit, &n); err != nil {
			return nil, err
		}
		if t := c.Org.Tags[id]; t != nil && c.Org.TagApplies(t, unit) {
			count[id] += n
		}
	}
	out := []tagRow{}
	for _, t := range c.Org.SortedTags(c.U) {
		out = append(out, tagRow{t.ID, t.Name, t.Unit, count[t.ID], c.Org.CanManageTags(c.U, t.Unit)})
	}
	return out, rows.Err()
}

// tagSQL — условие «на статье стоит этот тег и действует».
func (c *Ctx) tagSQL(t *org.Tag) string {
	s := fmt.Sprintf(`EXISTS(SELECT 1 FROM article_tags x WHERE x.article_id=a.id AND x.tag_id=%d)`, t.ID)
	if t.Unit != 0 {
		s += " AND a.unit_id IN " + org.IDs(c.Org.Subtree(t.Unit))
	}
	return "(" + s + ")"
}

// tagFilter разбирает ?tags=1,2: статья должна нести все перечисленные теги.
// Неизвестный или невидимый тег ничего не находит.
func (c *Ctx) tagFilter() (string, error) {
	cond := ""
	for _, s := range strings.FieldsFunc(c.R.URL.Query().Get("tags"), func(r rune) bool { return r == ',' }) {
		id, err := strconv.ParseInt(s, 10, 64)
		if err != nil {
			return "", bad("Неверный список тегов")
		}
		t := c.Org.Tags[id]
		if t == nil || !c.Org.SeesTag(c.U, t) {
			return " AND 0", nil
		}
		cond += " AND " + c.tagSQL(t)
	}
	return cond, nil
}

package server

import (
	"database/sql"
	"fmt"
	"strings"

	"github.com/ilia-rib/corp-wiki/internal/store"
)

// Обратная связь: сотрудники описывают ошибки и пожелания, администратор разбирает список и отмечает сделанное.

type feedbackComment struct {
	ID        int64  `json:"id"`
	User      string `json:"user"`
	Text      string `json:"text"`
	At        int64  `json:"at"`
	CanDelete bool   `json:"can_delete"`
}

type feedbackRow struct {
	ID       int64             `json:"id"`
	author   int64             // 0, если учётная запись удалена
	User     string            `json:"user"`
	Kind     string            `json:"kind"`
	Priority string            `json:"priority"`
	Title    string            `json:"title"`
	Body     string            `json:"body"`
	At       int64             `json:"at"`
	DoneAt   int64             `json:"done_at"`
	CanEdit  bool              `json:"can_edit"`
	Comments []feedbackComment `json:"comments"`
}

func (c *Ctx) feedbackRows(q store.Q, where string, args ...any) ([]*feedbackRow, error) {
	rows, err := q.Query(`SELECT id,coalesce(user_id,0),user_name,kind,priority,title,body,created_at,coalesce(done_at,0) FROM feedback `+where+` ORDER BY id DESC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*feedbackRow{}
	for rows.Next() {
		f := &feedbackRow{Comments: []feedbackComment{}}
		if err := rows.Scan(&f.ID, &f.author, &f.User, &f.Kind, &f.Priority, &f.Title, &f.Body, &f.At, &f.DoneAt); err != nil {
			return nil, err
		}
		f.CanEdit = c.Org.CanEditFeedback(c.U, f.author, f.DoneAt != 0)
		out = append(out, f)
	}
	return out, rows.Err()
}

func (c *Ctx) feedbackByID(q store.Q, id int64) (*feedbackRow, error) {
	l, err := c.feedbackRows(q, "WHERE id=?", id)
	if err != nil {
		return nil, err
	}
	if len(l) == 0 {
		return nil, &apiError{Status: 404, Code: "not_found", Msg: "Обращение не найдено, возможно, его удалили"}
	}
	return l[0], nil
}

func (c *Ctx) listFeedback() error {
	list, err := c.feedbackRows(c.db, "")
	if err != nil {
		return err
	}
	byID := map[int64]*feedbackRow{}
	for _, f := range list {
		byID[f.ID] = f
	}
	rows, err := c.db.Query(`SELECT id,feedback_id,coalesce(user_id,0),user_name,text,created_at FROM feedback_comments ORDER BY id`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var x feedbackComment
		var item, author int64
		if err := rows.Scan(&x.ID, &item, &author, &x.User, &x.Text, &x.At); err != nil {
			return err
		}
		x.CanDelete = c.Org.CanDeleteFeedbackComment(c.U, author)
		if f := byID[item]; f != nil {
			f.Comments = append(f.Comments, x)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return c.JSON(list)
}

type feedbackInput struct{ Kind, Priority, Title, Body string }

func (c *Ctx) feedbackBody() (in feedbackInput, err error) {
	if err := c.Body(&in); err != nil {
		return in, err
	}
	in.Title, in.Body = trim(in.Title), strings.TrimSpace(in.Body)
	switch {
	case in.Kind != "bug" && in.Kind != "feature":
		return in, bad("Укажите, что это: ошибка или доработка")
	case in.Priority != "must" && in.Priority != "should" && in.Priority != "could":
		return in, bad("Укажите важность обращения")
	case in.Title == "":
		return in, bad("Опишите суть обращения")
	case len([]rune(in.Title)) > 200:
		return in, bad("Суть обращения не длиннее 200 знаков, остальное напишите в подробностях")
	case len([]rune(in.Body)) > 10000:
		return in, bad("Подробности не длиннее 10 000 знаков")
	}
	return in, nil
}

func (c *Ctx) createFeedback() error {
	in, err := c.feedbackBody()
	if err != nil {
		return err
	}
	var id int64
	err = c.db.Tx(func(tx *sql.Tx) error {
		res, err := tx.Exec(`INSERT INTO feedback(user_id,user_name,kind,priority,title,body,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`,
			c.U.ID, c.U.FullName(), in.Kind, in.Priority, in.Title, in.Body, c.ts(), c.ts())
		if err != nil {
			return err
		}
		id, _ = res.LastInsertId()
		for _, a := range c.Org.Admins() {
			if err := c.notifyFeedback(tx, a.ID, "feedback", id, fmt.Sprintf("Новое обращение от %s: «%s»", c.U.ShortName(), in.Title)); err != nil {
				return err
			}
		}
		return c.audit(tx, "feedback_created", "feedback", id, in.Title)
	})
	if err != nil {
		return err
	}
	return c.JSON(map[string]int64{"id": id})
}

func (c *Ctx) updateFeedback() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	in, err := c.feedbackBody()
	if err != nil {
		return err
	}
	err = c.db.Tx(func(tx *sql.Tx) error {
		f, err := c.feedbackByID(tx, id)
		if err != nil {
			return err
		}
		if !f.CanEdit {
			return forbidden("Изменить обращение может администратор, а автор, пока оно не завершено")
		}
		if _, err := tx.Exec(`UPDATE feedback SET kind=?,priority=?,title=?,body=?,updated_at=? WHERE id=?`, in.Kind, in.Priority, in.Title, in.Body, c.ts(), id); err != nil {
			return err
		}
		return c.audit(tx, "feedback_updated", "feedback", id, in.Title)
	})
	if err != nil {
		return err
	}
	return c.OK()
}

// eachFeedback выполняет действие над выбранными обращениями целиком или никак. Удалённые к этому времени пропускаются.
func (c *Ctx) eachFeedback(ids []int64, fn func(tx *sql.Tx, f *feedbackRow) (bool, error)) error {
	if len(ids) == 0 || len(ids) > 5000 {
		return bad("Выберите обращения")
	}
	changed := 0
	err := c.db.Tx(func(tx *sql.Tx) error {
		for _, id := range ids {
			l, err := c.feedbackRows(tx, "WHERE id=?", id)
			if err != nil {
				return err
			}
			if len(l) == 0 {
				continue
			}
			done, err := fn(tx, l[0])
			if err != nil {
				return err
			}
			if done {
				changed++
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	return c.JSON(map[string]int{"changed": changed})
}

// feedbackStatus переносит обращения в архив с датой реализации или возвращает их в открытые.
func (c *Ctx) feedbackStatus() error {
	var in struct {
		IDs  []int64
		Done bool
	}
	if err := c.Body(&in); err != nil {
		return err
	}
	return c.eachFeedback(in.IDs, func(tx *sql.Tx, f *feedbackRow) (bool, error) {
		if (f.DoneAt != 0) == in.Done {
			return false, nil
		}
		action, at, text := "feedback_reopened", any(nil), "Обращение «%s» снова открыто"
		if in.Done {
			action, at, text = "feedback_done", c.ts(), "Выполнено ваше обращение «%s»"
		}
		if _, err := tx.Exec(`UPDATE feedback SET done_at=?,updated_at=? WHERE id=?`, at, c.ts(), f.ID); err != nil {
			return false, err
		}
		if f.author != 0 && f.author != c.U.ID {
			if err := c.notifyFeedback(tx, f.author, "feedback", f.ID, fmt.Sprintf(text, f.Title)); err != nil {
				return false, err
			}
		}
		return true, c.audit(tx, action, "feedback", f.ID, f.Title)
	})
}

func (c *Ctx) deleteFeedback() error {
	var in struct{ IDs []int64 }
	if err := c.Body(&in); err != nil {
		return err
	}
	return c.eachFeedback(in.IDs, func(tx *sql.Tx, f *feedbackRow) (bool, error) {
		if _, err := tx.Exec(`DELETE FROM feedback WHERE id=?`, f.ID); err != nil {
			return false, err
		}
		return true, c.audit(tx, "feedback_deleted", "feedback", f.ID, f.Title)
	})
}

func (c *Ctx) commentFeedback() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	var in struct{ Text string }
	if err := c.Body(&in); err != nil {
		return err
	}
	in.Text = strings.TrimSpace(in.Text)
	if in.Text == "" {
		return bad("Пустой комментарий")
	}
	if len([]rune(in.Text)) > 5000 {
		return bad("Комментарий не длиннее 5000 знаков")
	}
	err = c.db.Tx(func(tx *sql.Tx) error {
		f, err := c.feedbackByID(tx, id)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO feedback_comments(feedback_id,user_id,user_name,text,created_at) VALUES(?,?,?,?,?)`, id, c.U.ID, c.U.FullName(), in.Text, c.ts()); err != nil {
			return err
		}
		told := map[int64]bool{c.U.ID: true, 0: true}
		for _, u := range c.Org.Mentioned(in.Text) {
			if !told[u] {
				told[u] = true
				if err := c.notifyFeedback(tx, u, "mention", id, fmt.Sprintf("%s упомянул(а) вас в обращении «%s»: %s", c.U.ShortName(), f.Title, clip(in.Text, 200))); err != nil {
					return err
				}
			}
		}
		if !told[f.author] {
			if err := c.notifyFeedback(tx, f.author, "feedback", id, fmt.Sprintf("%s прокомментировал(а) обращение «%s»: %s", c.U.ShortName(), f.Title, clip(in.Text, 200))); err != nil {
				return err
			}
		}
		return c.audit(tx, "feedback_commented", "feedback", id, f.Title)
	})
	if err != nil {
		return err
	}
	return c.OK()
}

func (c *Ctx) deleteFeedbackComment() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	err = c.db.Tx(func(tx *sql.Tx) error {
		var author, item int64
		if err := tx.QueryRow(`SELECT coalesce(user_id,0),feedback_id FROM feedback_comments WHERE id=?`, id).Scan(&author, &item); err != nil {
			return err
		}
		if !c.Org.CanDeleteFeedbackComment(c.U, author) {
			return forbidden("Можно удалить только свой комментарий")
		}
		if _, err := tx.Exec(`DELETE FROM feedback_comments WHERE id=?`, id); err != nil {
			return err
		}
		return c.audit(tx, "feedback_comment_deleted", "feedback", item, "")
	})
	if err != nil {
		return err
	}
	return c.OK()
}

func (c *Ctx) notifyFeedback(q store.Q, user int64, kind string, id int64, text string) error {
	if u := c.Org.Users[user]; u == nil || !u.Active || user == c.U.ID {
		return nil
	}
	_, err := q.Exec(`INSERT INTO notifications(user_id,kind,feedback_id,text,created_at) VALUES(?,?,?,?,?)`, user, kind, id, text, c.ts())
	return err
}

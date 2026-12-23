package server

import (
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"sort"
	"strings"

	"github.com/ilia-rib/corp-wiki/internal/md"
	"github.com/ilia-rib/corp-wiki/internal/org"
	"github.com/ilia-rib/corp-wiki/internal/store"
)

type rev struct {
	ID, Number         int64
	Title, Content     string
	Access             org.Access
	Tags               []int64
	State              string
	Lock               int64
	Editor             int64
	Created, Updated   int64
	Submitted, Decided int64
	DecidedBy          int64
	Comment            string
}

type article struct {
	ID, Unit, Section, Author, Parent int64
	Title                             string
	Created, Updated, Published       int64
	Views, Deleted                    int64
	Live, Open                        *rev
}

func (a *article) status() string {
	if a.Live != nil {
		return "published"
	}
	if a.Open != nil {
		return a.Open.State
	}
	return "draft"
}

const revCols = `id,number,title,content,access,state,lock,editor_id,created_at,updated_at,coalesce(submitted_at,0),coalesce(decided_at,0),coalesce(decided_by,0),decision_comment,tags`

func scanRev(row interface{ Scan(...any) error }) (*rev, error) {
	r := &rev{}
	var acc, tags string
	if err := row.Scan(&r.ID, &r.Number, &r.Title, &r.Content, &acc, &r.State, &r.Lock, &r.Editor, &r.Created, &r.Updated, &r.Submitted, &r.Decided, &r.DecidedBy, &r.Comment, &tags); err != nil {
		return nil, err
	}
	r.Access, r.Tags = org.ParseAccess(acc), org.ParseTags(tags)
	return r, nil
}

func loadArticle(q store.Q, id int64) (*article, error) {
	a := &article{}
	var live int64
	err := q.QueryRow(`SELECT id,unit_id,coalesce(section_user_id,0),author_id,coalesce(parent_id,0),title,created_at,updated_at,coalesce(published_at,0),views,coalesce(deleted_at,0),coalesce(live_rev_id,0) FROM articles WHERE id=?`, id).
		Scan(&a.ID, &a.Unit, &a.Section, &a.Author, &a.Parent, &a.Title, &a.Created, &a.Updated, &a.Published, &a.Views, &a.Deleted, &live)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errNotFound
	} else if err != nil {
		return nil, err
	}
	if live != 0 {
		if a.Live, err = scanRev(q.QueryRow(`SELECT `+revCols+` FROM revisions WHERE id=?`, live)); err != nil {
			return nil, err
		}
	}
	a.Open, err = scanRev(q.QueryRow(`SELECT `+revCols+` FROM revisions WHERE article_id=? AND state<>'approved'`, id))
	if errors.Is(err, sql.ErrNoRows) {
		a.Open, err = nil, nil
	}
	return a, err
}

// rights — все решения «что этому пользователю можно с этой статьёй» в одном месте.
// Их же получает интерфейс, поэтому кнопки и проверки сервера не расходятся.
type rights struct {
	Read      bool `json:"read"`      // опубликованная версия
	Working   bool `json:"working"`   // неопубликованная версия
	Edit      bool `json:"edit"`      // менять текст (для опубликованной статьи — предложить правку)
	Submit    bool `json:"submit"`    // отправить на модерацию
	Recall    bool `json:"recall"`    // отозвать с модерации
	Publish   bool `json:"publish"`   // опубликовать или одобрить
	Reject    bool `json:"reject"`    // отклонить с комментарием
	Discard   bool `json:"discard"`   // отменить правку опубликованной статьи
	Unpublish bool `json:"unpublish"` // снять с публикации
	Delete    bool `json:"delete"`
	Restore   bool `json:"restore"`
	Move      bool `json:"move"`
	Comment   bool `json:"comment"`
	Export    bool `json:"export"`
	Upload    bool `json:"upload"`
	Author    bool `json:"change_author"`
	Direct    bool `json:"direct"` // публикует без чужого решения
}

func (c *Ctx) rights(a *article) rights {
	u, o := c.U, c.Org
	author := o.Users[a.Author]
	if author == nil {
		author = &org.User{ID: a.Author, Role: org.Admin}
	}
	mine := a.Author == u.ID
	admin := u.Role == org.Admin
	pub := o.CanPublish(u, author, a.Unit)
	mod := !mine && pub
	write := u.Can(org.PermWrite)
	r := rights{Direct: pub}

	if a.Deleted != 0 {
		r.Restore = pub
		r.Working = pub
		r.Read = pub && a.Live != nil
		r.Delete = admin // окончательное удаление
		return r
	}
	if a.Live != nil {
		r.Read = o.CanRead(u, a.Author, a.Unit, a.Live.Access)
		r.Export = o.CanExport(u, a.Author, a.Unit, a.Live.Access)
		r.Comment = r.Read && u.Can(org.PermComment)
		r.Unpublish = pub
	}
	if op := a.Open; op != nil {
		// Черновик, который автор ещё никому не показывал, руководителю не виден.
		private := op.State == "draft" && a.Live == nil
		r.Working = mine || admin || op.Editor == u.ID && pub || mod && !private
		switch op.State {
		case "review":
			r.Edit = pub
			r.Recall = mine
			r.Reject = mod
		default:
			r.Edit = r.Working && (mine && write || pub)
			r.Submit = mine && write && !pub
			r.Discard = a.Live != nil && (mine || pub)
		}
		r.Publish = pub && r.Working
		r.Export = r.Export || a.Live == nil && r.Working && u.Can(org.PermExport)
		r.Comment = r.Comment || a.Live == nil && r.Working && u.Can(org.PermComment)
	} else {
		r.Edit = a.Live != nil && (mine && write || pub)
	}
	r.Upload = r.Edit && u.Can(org.PermUpload)
	r.Delete = pub && (r.Read || r.Working) || mine && a.Published == 0 && (a.Open == nil || a.Open.State != "review")
	r.Move = o.Governs(u, a.Unit) && u.Can(org.PermModerate) && (r.Read || r.Working) || mine && a.Live == nil && u.UnitID == a.Unit
	r.Author = admin
	return r
}

// open загружает статью и проверяет, что пользователь видит её хотя бы в одной версии.
// Для остальных ответ одинаков: «не найдено», чтобы номер статьи не раскрывал её существование.
func (c *Ctx) open(q store.Q, id int64) (*article, rights, error) {
	a, err := loadArticle(q, id)
	if err != nil {
		return nil, rights{}, err
	}
	r := c.rights(a)
	if !r.Read && !r.Working {
		return nil, r, errNotFound
	}
	return a, r, nil
}

func (c *Ctx) name(id int64) string {
	if u := c.Org.Users[id]; u != nil {
		return u.FullName()
	}
	return "—"
}

func (c *Ctx) person(id int64) map[string]any {
	u := c.Org.Users[id]
	if u == nil {
		return nil
	}
	return map[string]any{"id": u.ID, "name": u.FullName(), "short": u.ShortName(), "job_title": u.JobTitle, "unit": c.Org.UnitPath(u.UnitID), "active": u.Active}
}

type attachment struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Size     int64  `json:"size"`
	Mime     string `json:"mime"`
	Image    bool   `json:"is_image"`
	Pub      bool   `json:"published"`
	Removing bool   `json:"remove_pending"`
	URL      string `json:"url"`
	path     string
	article  int64
}

func attachments(q store.Q, article int64) ([]*attachment, error) {
	rows, err := q.Query(`SELECT id,name,size,mime,is_image,published,remove_pending,path,article_id FROM attachments WHERE article_id=? ORDER BY name`, article)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*attachment{}
	for rows.Next() {
		t := &attachment{}
		if err := rows.Scan(&t.ID, &t.Name, &t.Size, &t.Mime, &t.Image, &t.Pub, &t.Removing, &t.path, &t.article); err != nil {
			return nil, err
		}
		t.URL = fmt.Sprintf("/api/attachments/%d/%s", t.ID, url.PathEscape(t.Name))
		out = append(out, t)
	}
	return out, rows.Err()
}

// forView: набор файлов для опубликованной или рабочей версии.
func forView(list []*attachment, working bool) []*attachment {
	out := []*attachment{}
	for _, t := range list {
		if working && !t.Removing || !working && t.Pub {
			out = append(out, t)
		}
	}
	return out
}

func fileMap(list []*attachment) md.Files {
	f := md.Files{}
	for _, t := range list {
		f[t.Name] = t.URL
	}
	return f
}

func (c *Ctx) getArticle() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	a, r, err := c.open(c.db, id)
	if err != nil {
		return err
	}
	working := c.R.URL.Query().Get("view") == "working"
	if working && (a.Open == nil || !r.Working) {
		if !r.Read {
			return errNotFound
		}
		working = false
	}
	if !working && !r.Read {
		working = true
	}
	v := a.Live
	if working {
		v = a.Open
	}
	if v == nil {
		return errNotFound
	}
	files, err := attachments(c.db, id)
	if err != nil {
		return err
	}
	files = forView(files, working)
	html, err := md.Render([]byte(v.Content), fileMap(files))
	if err != nil {
		return err
	}
	if !working && a.Deleted == 0 {
		if _, err := c.db.Exec(`UPDATE articles SET views=views+1 WHERE id=? AND author_id<>?`, id, c.U.ID); err != nil {
			return err
		}
		if _, err := c.db.Exec(`INSERT INTO reads VALUES(?,?,?,?) ON CONFLICT(user_id,article_id) DO UPDATE SET rev_number=excluded.rev_number,read_at=excluded.read_at`, c.U.ID, id, v.Number, c.ts()); err != nil {
			return err
		}
	}
	var fav, comments int
	if err := c.db.QueryRow(`SELECT (SELECT count(*) FROM favorites WHERE user_id=? AND article_id=?),(SELECT count(*) FROM comments WHERE article_id=?)`, c.U.ID, id, id).Scan(&fav, &comments); err != nil {
		return err
	}
	out := map[string]any{
		"id": a.ID, "unit_id": a.Unit, "unit_path": c.Org.UnitPath(a.Unit), "section_user_id": a.Section, "parent_id": a.Parent,
		"author": c.person(a.Author), "status": a.status(), "created_at": a.Created, "published_at": a.Published, "views": a.Views,
		"deleted": a.Deleted != 0, "favorite": fav > 0, "comments": comments, "can": r,
		"working": working, "title": v.Title, "html": html.HTML, "toc": html.TOC, "number": v.Number, "updated_at": v.Updated,
		"editor": c.person(v.Editor), "access": v.Access, "tags": c.Org.VisibleTags(c.U, a.Unit, v.Tags), "attachments": files,
	}
	if !working && v.DecidedBy != 0 {
		out["approved_by"], out["approved_at"] = c.person(v.DecidedBy), v.Decided
	}
	if r.Edit {
		out["content"], out["lock"] = v.Content, v.Lock
	}
	if r.Working && a.Open != nil {
		out["open"] = map[string]any{"state": a.Open.State, "number": a.Open.Number, "editor": c.person(a.Open.Editor), "updated_at": a.Open.Updated,
			"submitted_at": a.Open.Submitted, "decided_at": a.Open.Decided, "decided_by": c.person(a.Open.DecidedBy), "comment": a.Open.Comment, "lock": a.Open.Lock}
		if a.Open.State == "review" {
			names := []string{}
			for _, m := range c.Org.Moderators(c.Org.Users[a.Author], a.Unit) {
				names = append(names, m.ShortName())
			}
			if len(names) == 0 {
				names = append(names, "администратор")
			}
			out["moderators"] = names
		}
	}
	return c.JSON(out)
}

type place struct {
	UnitID   int64 `json:"unit_id"`
	Section  int64 `json:"section_user_id"`
	ParentID int64 `json:"parent_id"`
	BeforeID int64 `json:"before_id"`
}

// checkPlace: раздел и родитель существуют и доступны для размещения.
func (c *Ctx) checkPlace(q store.Q, p *place) error {
	if p.ParentID != 0 {
		parent, _, err := c.open(q, p.ParentID)
		if err != nil || parent.Deleted != 0 {
			return bad("Родительская статья не найдена")
		}
		p.UnitID, p.Section = parent.Unit, parent.Section
	}
	if c.Org.Units[p.UnitID] == nil {
		return bad("Выберите раздел")
	}
	if p.Section != 0 {
		s := c.Org.Users[p.Section]
		if s == nil || s.UnitID != p.UnitID {
			return bad("Этот сотрудник не работает в выбранном подразделении")
		}
	}
	if c.Org.Governs(c.U, p.UnitID) {
		return nil
	}
	if c.U.UnitID != p.UnitID {
		return forbidden("Размещать статьи можно только в своём подразделении")
	}
	if p.Section != 0 && p.Section != c.U.ID {
		return forbidden("Нельзя размещать статьи в разделе другого сотрудника")
	}
	return nil
}

func siblings(p place) (string, []any) {
	return `unit_id=? AND section_user_id IS ? AND parent_id IS ?`, []any{p.UnitID, null(p.Section), null(p.ParentID)}
}

func (c *Ctx) createArticle() error {
	var in struct {
		place
		Title string `json:"title"`
	}
	if err := c.Body(&in); err != nil {
		return err
	}
	if !c.U.Can(org.PermWrite) {
		return forbidden("У вас нет права создавать статьи")
	}
	in.Title = trim(in.Title)
	if in.Title == "" {
		return bad("Укажите заголовок")
	}
	var id int64
	err := c.db.Tx(func(tx *sql.Tx) error {
		if err := c.checkPlace(tx, &in.place); err != nil {
			return err
		}
		now := c.ts()
		r, err := tx.Exec(`INSERT INTO articles(unit_id,section_user_id,author_id,parent_id,title,created_at,updated_at) VALUES(?,?,?,?,?,?,?)`,
			in.UnitID, null(in.Section), c.U.ID, null(in.ParentID), in.Title, now, now)
		if err != nil {
			return err
		}
		id, _ = r.LastInsertId()
		w, args := siblings(in.place)
		if err := reorder(tx, "articles", w, args, id, 0); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO revisions(article_id,number,title,access,state,editor_id,created_at,updated_at) VALUES(?,1,?,?,'draft',?,?,?)`,
			id, in.Title, org.DefaultAccess().JSON(), c.U.ID, now, now); err != nil {
			return err
		}
		return c.audit(tx, "article_created", "article", id, in.Title)
	})
	if err != nil {
		return err
	}
	c.bump()
	return c.JSON(map[string]int64{"id": id})
}

// change — общая оболочка действий над статьёй: транзакция, проверка права, обновление клиентов.
func (c *Ctx) change(allowed func(rights) bool, fn func(*sql.Tx, *article, rights) error) error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	err = c.db.Tx(func(tx *sql.Tx) error {
		a, r, err := c.open(tx, id)
		if err != nil {
			return err
		}
		if !allowed(r) {
			return forbidden("Действие недоступно для этой статьи")
		}
		return fn(tx, a, r)
	})
	if err != nil {
		return err
	}
	c.bump()
	return nil
}

// ensureOpen создаёт рабочую ревизию из опубликованной, если её ещё нет.
func (c *Ctx) ensureOpen(tx *sql.Tx, a *article) error {
	if a.Open != nil {
		return nil
	}
	now := c.ts()
	_, err := tx.Exec(`INSERT INTO revisions(article_id,number,title,content,access,tags,state,editor_id,created_at,updated_at)
		VALUES(?,(SELECT max(number)+1 FROM revisions WHERE article_id=?),?,?,?,?,'draft',?,?,?)`,
		a.ID, a.ID, a.Live.Title, a.Live.Content, a.Live.Access.JSON(), org.TagsJSON(a.Live.Tags), c.U.ID, now, now)
	if err != nil {
		return err
	}
	a.Open, err = scanRev(tx.QueryRow(`SELECT `+revCols+` FROM revisions WHERE article_id=? AND state<>'approved'`, a.ID))
	return err
}

func (c *Ctx) startEdit() error {
	err := c.change(func(r rights) bool { return r.Edit }, func(tx *sql.Tx, a *article, _ rights) error { return c.ensureOpen(tx, a) })
	if err != nil {
		return err
	}
	return c.OK()
}

func (c *Ctx) saveDraft() error {
	var in struct {
		Title   string      `json:"title"`
		Content string      `json:"content"`
		Access  *org.Access `json:"access"`
		Tags    *[]int64    `json:"tags"`
		Lock    int64       `json:"lock"`
	}
	if err := c.Body(&in); err != nil {
		return err
	}
	in.Title = trim(in.Title)
	if in.Title == "" {
		return bad("Укажите заголовок")
	}
	if len(in.Content) > 4<<20 {
		return bad("Текст статьи слишком большой (более 4 МБ). Вынесите часть в отдельные статьи или файлы")
	}
	var lock int64
	err := c.change(func(r rights) bool { return r.Edit }, func(tx *sql.Tx, a *article, _ rights) error {
		if a.Open == nil {
			return conflict("Правка уже опубликована или отменена. Откройте статью заново")
		}
		if in.Lock != a.Open.Lock {
			return &apiError{Status: 409, Code: "stale", Msg: "Статью уже изменил " + c.name(a.Open.Editor) + ". Скопируйте свой текст и откройте статью заново"}
		}
		acc := a.Open.Access
		if in.Access != nil {
			acc = *in.Access
			if err := c.Org.ValidateAccess(&acc); err != nil {
				return bad("%s", err)
			}
		}
		tags := a.Open.Tags
		if in.Tags != nil {
			if tags = c.Org.ChooseTags(c.U, a.Unit, tags, *in.Tags); len(tags) > org.MaxTags {
				return bad("У статьи может быть не больше %d тегов", org.MaxTags)
			}
		}
		lock = a.Open.Lock + 1
		if _, err := tx.Exec(`UPDATE revisions SET title=?,content=?,access=?,tags=?,lock=?,editor_id=?,updated_at=? WHERE id=?`,
			in.Title, in.Content, acc.JSON(), org.TagsJSON(tags), lock, c.U.ID, c.ts(), a.Open.ID); err != nil {
			return err
		}
		if a.Live == nil {
			_, err := tx.Exec(`UPDATE articles SET title=?,updated_at=? WHERE id=?`, in.Title, c.ts(), a.ID)
			return err
		}
		return nil
	})
	if err != nil {
		return err
	}
	return c.JSON(map[string]int64{"lock": lock})
}

func (c *Ctx) logModeration(tx *sql.Tx, a *article, r *rev, action, comment string) error {
	var wait any
	if r.State == "review" && action != "submitted" && r.Submitted != 0 {
		wait = c.ts() - r.Submitted
	}
	_, err := tx.Exec(`INSERT INTO moderation_log(article_id,revision_id,rev_number,action,actor_id,author_id,unit_id,comment,wait_seconds,at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
		a.ID, r.ID, r.Number, action, c.U.ID, a.Author, a.Unit, comment, wait, c.ts())
	if err != nil {
		return err
	}
	d := r.Title
	if comment != "" {
		d += ". Комментарий: " + comment
	}
	return c.audit(tx, "article_"+action, "article", a.ID, d)
}

func (c *Ctx) submit() error {
	err := c.change(func(r rights) bool { return r.Submit }, func(tx *sql.Tx, a *article, _ rights) error {
		if strings.TrimSpace(a.Open.Content) == "" {
			return bad("Статья пустая: добавьте текст")
		}
		if _, err := tx.Exec(`UPDATE revisions SET state='review',submitted_at=?,lock=lock+1 WHERE id=?`, c.ts(), a.Open.ID); err != nil {
			return err
		}
		mods := c.Org.Moderators(c.U, a.Unit)
		if len(mods) == 0 {
			mods = c.Org.Admins()
		}
		what := "отправил(а) статью"
		if a.Live != nil {
			what = "предлагает правку статьи"
		}
		for _, m := range mods {
			if err := c.notify(tx, m.ID, "review", a.ID, fmt.Sprintf("%s %s «%s» на модерацию", c.U.ShortName(), what, a.Open.Title)); err != nil {
				return err
			}
		}
		return c.logModeration(tx, a, a.Open, "submitted", "")
	})
	if err != nil {
		return err
	}
	return c.OK()
}

func (c *Ctx) recall() error {
	err := c.change(func(r rights) bool { return r.Recall }, func(tx *sql.Tx, a *article, _ rights) error {
		if _, err := tx.Exec(`UPDATE revisions SET state='draft',lock=lock+1 WHERE id=?`, a.Open.ID); err != nil {
			return err
		}
		return c.logModeration(tx, a, a.Open, "recalled", "")
	})
	if err != nil {
		return err
	}
	return c.OK()
}

func (c *Ctx) publish() error {
	var in struct {
		Comment string `json:"comment"`
		Lock    int64  `json:"lock"`
	}
	if err := c.Body(&in); err != nil {
		return err
	}
	in.Comment = clip(strings.TrimSpace(in.Comment), 5000)
	var gone []string
	err := c.change(func(r rights) bool { return r.Publish }, func(tx *sql.Tx, a *article, _ rights) error {
		r := a.Open
		if in.Lock != r.Lock {
			return &apiError{Status: 409, Code: "stale", Msg: "Пока вы читали, статья изменилась. Просмотрите новую версию перед публикацией"}
		}
		if strings.TrimSpace(r.Content) == "" {
			return bad("Статья пустая: добавьте текст")
		}
		var err error
		gone, err = c.approve(tx, a, in.Comment)
		return err
	})
	if err != nil {
		return err
	}
	c.removeFiles(gone)
	return c.OK()
}

// approve делает рабочую ревизию опубликованной. Возвращает пути файлов, которые больше не нужны.
func (c *Ctx) approve(tx *sql.Tx, a *article, comment string) ([]string, error) {
	r, now := a.Open, c.ts()
	exec := func(err *error, q string, args ...any) {
		if *err == nil {
			_, *err = tx.Exec(q, args...)
		}
	}
	gone, err := paths(tx, `SELECT path FROM attachments WHERE article_id=? AND remove_pending=1`, a.ID)
	if err != nil {
		return nil, err
	}
	exec(&err, `UPDATE revisions SET state='approved',decided_by=?,decided_at=?,decision_comment=?,lock=lock+1 WHERE id=?`, c.U.ID, now, comment, r.ID)
	exec(&err, `UPDATE articles SET live_rev_id=?,title=?,updated_at=?,published_at=coalesce(published_at,?) WHERE id=?`, r.ID, r.Title, now, now, a.ID)
	exec(&err, `DELETE FROM attachments WHERE article_id=? AND remove_pending=1`, a.ID)
	exec(&err, `UPDATE attachments SET published=1 WHERE article_id=?`, a.ID)
	exec(&err, `DELETE FROM article_access WHERE article_id=?`, a.ID)
	for perm, list := range map[string][]org.Rule{"read": r.Access.Read, "export": r.Access.Export} {
		for _, x := range list {
			exec(&err, `INSERT OR IGNORE INTO article_access VALUES(?,?,?,?)`, a.ID, perm, x.Subject, x.ID)
		}
	}
	exec(&err, `DELETE FROM article_tags WHERE article_id=?`, a.ID)
	exec(&err, `INSERT INTO article_tags(tag_id,article_id) SELECT id,? FROM tags WHERE id IN `+org.IDs(r.Tags), a.ID)
	exec(&err, `DELETE FROM article_fts WHERE rowid=?`, a.ID)
	exec(&err, `INSERT INTO article_fts(rowid,title,body) VALUES(?,?,?)`, a.ID, md.Stems(r.Title), md.Stems(md.Plain([]byte(r.Content))))
	exec(&err, `INSERT INTO reads VALUES(?,?,?,?) ON CONFLICT(user_id,article_id) DO UPDATE SET rev_number=excluded.rev_number,read_at=excluded.read_at`, c.U.ID, a.ID, r.Number, now)
	if err != nil {
		return nil, err
	}
	action := "updated"
	if a.Published == 0 {
		action = "published"
	}
	if err := c.logModeration(tx, a, r, action, comment); err != nil {
		return nil, err
	}
	if a.Author != c.U.ID {
		text := fmt.Sprintf("%s опубликовал(а) вашу статью «%s»", c.U.ShortName(), r.Title)
		if a.Live != nil {
			text = fmt.Sprintf("%s опубликовал(а) правку вашей статьи «%s»", c.U.ShortName(), r.Title)
		}
		if comment != "" {
			text += ": " + comment
		}
		return gone, c.notify(tx, a.Author, "approved", a.ID, text)
	}
	return gone, nil
}

func paths(q store.Q, query string, args ...any) ([]string, error) {
	rows, err := q.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (a *App) removeFiles(list []string) {
	for _, p := range list {
		if err := os.Remove(a.filePath(p)); err != nil && !errors.Is(err, os.ErrNotExist) {
			a.recordError("server", err.Error(), "", "удаление файла", 0, "")
		}
	}
}

func (c *Ctx) reject() error {
	var in struct{ Comment string }
	if err := c.Body(&in); err != nil {
		return err
	}
	in.Comment = clip(strings.TrimSpace(in.Comment), 5000)
	if in.Comment == "" {
		return bad("Напишите, что нужно исправить: без комментария отклонить нельзя")
	}
	err := c.change(func(r rights) bool { return r.Reject }, func(tx *sql.Tx, a *article, _ rights) error {
		if _, err := tx.Exec(`UPDATE revisions SET state='rejected',decided_by=?,decided_at=?,decision_comment=?,lock=lock+1 WHERE id=?`, c.U.ID, c.ts(), in.Comment, a.Open.ID); err != nil {
			return err
		}
		if err := c.notify(tx, a.Author, "rejected", a.ID, fmt.Sprintf("%s отклонил(а) «%s»: %s", c.U.ShortName(), a.Open.Title, in.Comment)); err != nil {
			return err
		}
		return c.logModeration(tx, a, a.Open, "rejected", in.Comment)
	})
	if err != nil {
		return err
	}
	return c.OK()
}

func (c *Ctx) discard() error {
	var gone []string
	err := c.change(func(r rights) bool { return r.Discard }, func(tx *sql.Tx, a *article, _ rights) (err error) {
		if gone, err = paths(tx, `SELECT path FROM attachments WHERE article_id=? AND published=0`, a.ID); err != nil {
			return err
		}
		for _, q := range []string{`DELETE FROM attachments WHERE article_id=? AND published=0`, `UPDATE attachments SET remove_pending=0 WHERE article_id=?`, `DELETE FROM revisions WHERE article_id=? AND state<>'approved'`} {
			if _, err := tx.Exec(q, a.ID); err != nil {
				return err
			}
		}
		return c.audit(tx, "article_edit_discarded", "article", a.ID, a.Open.Title)
	})
	if err != nil {
		return err
	}
	c.removeFiles(gone)
	return c.OK()
}

// unpublish возвращает статью автору на доработку.
func (c *Ctx) unpublish() error {
	var in struct{ Comment string }
	if err := c.Body(&in); err != nil {
		return err
	}
	in.Comment = clip(strings.TrimSpace(in.Comment), 5000)
	err := c.change(func(r rights) bool { return r.Unpublish }, func(tx *sql.Tx, a *article, _ rights) error {
		if a.Author != c.U.ID && in.Comment == "" {
			return bad("Укажите причину снятия с публикации")
		}
		if err := c.ensureOpen(tx, a); err != nil {
			return err
		}
		state := "rejected"
		if a.Author == c.U.ID {
			state = "draft"
		}
		if _, err := tx.Exec(`UPDATE revisions SET state=?,decided_by=?,decided_at=?,decision_comment=?,lock=lock+1 WHERE id=?`, state, c.U.ID, c.ts(), in.Comment, a.Open.ID); err != nil {
			return err
		}
		for _, q := range []string{`UPDATE articles SET live_rev_id=NULL WHERE id=?`, `DELETE FROM article_access WHERE article_id=?`, `DELETE FROM article_tags WHERE article_id=?`, `DELETE FROM article_fts WHERE rowid=?`} {
			if _, err := tx.Exec(q, a.ID); err != nil {
				return err
			}
		}
		if a.Author != c.U.ID {
			if err := c.notify(tx, a.Author, "rejected", a.ID, fmt.Sprintf("%s снял(а) с публикации «%s»: %s", c.U.ShortName(), a.Title, in.Comment)); err != nil {
				return err
			}
		}
		return c.logModeration(tx, a, a.Live, "unpublished", in.Comment)
	})
	if err != nil {
		return err
	}
	return c.OK()
}

func (c *Ctx) deleteArticle() error {
	var gone []string
	err := c.change(func(r rights) bool { return r.Delete }, func(tx *sql.Tx, a *article, r rights) (err error) {
		// Вложенные статьи не исчезают вместе с родительской, а поднимаются на уровень выше.
		if _, err := tx.Exec(`UPDATE articles SET parent_id=? WHERE parent_id=?`, null(a.Parent), a.ID); err != nil {
			return err
		}
		if a.Deleted != 0 {
			if err := c.requireElevated(); err != nil {
				return err
			}
			if gone, err = paths(tx, `SELECT path FROM attachments WHERE article_id=?`, a.ID); err != nil {
				return err
			}
			for _, q := range []string{`DELETE FROM article_fts WHERE rowid=?`, `UPDATE articles SET live_rev_id=NULL WHERE id=?`, `DELETE FROM articles WHERE id=?`} {
				if _, err := tx.Exec(q, a.ID); err != nil {
					return err
				}
			}
			return c.audit(tx, "article_purged", "article", a.ID, a.Title)
		}
		if _, err := tx.Exec(`UPDATE articles SET deleted_at=?,deleted_by=?,parent_id=NULL WHERE id=?`, c.ts(), c.U.ID, a.ID); err != nil {
			return err
		}
		return c.audit(tx, "article_deleted", "article", a.ID, a.Title)
	})
	if err != nil {
		return err
	}
	c.removeFiles(gone)
	return c.OK()
}

func (c *Ctx) restoreArticle() error {
	err := c.change(func(r rights) bool { return r.Restore }, func(tx *sql.Tx, a *article, _ rights) error {
		section := a.Section
		if s := c.Org.Users[section]; s == nil || s.UnitID != a.Unit {
			section = 0
		}
		if _, err := tx.Exec(`UPDATE articles SET deleted_at=NULL,deleted_by=NULL,section_user_id=? WHERE id=?`, null(section), a.ID); err != nil {
			return err
		}
		return c.audit(tx, "article_restored", "article", a.ID, a.Title)
	})
	if err != nil {
		return err
	}
	return c.OK()
}

func (c *Ctx) moveArticle() error {
	var in place
	if err := c.Body(&in); err != nil {
		return err
	}
	err := c.change(func(r rights) bool { return r.Move }, func(tx *sql.Tx, a *article, _ rights) error {
		if err := c.checkPlace(tx, &in); err != nil {
			return err
		}
		// Статья переезжает вместе со всеми вложенными.
		all, err := paths(tx, `WITH RECURSIVE t(id) AS (SELECT ? UNION SELECT a.id FROM articles a JOIN t ON a.parent_id=t.id) SELECT CAST(id AS TEXT) FROM t`, a.ID)
		if err != nil {
			return err
		}
		list := strings.Join(all, ",")
		for _, x := range all {
			if x == fmt.Sprint(in.ParentID) {
				return bad("Нельзя переместить статью внутрь самой себя")
			}
		}
		if _, err := tx.Exec(`UPDATE articles SET unit_id=?,section_user_id=? WHERE id IN (`+list+`)`, in.UnitID, null(in.Section)); err != nil {
			return err
		}
		if _, err := tx.Exec(`UPDATE articles SET parent_id=? WHERE id=?`, null(in.ParentID), a.ID); err != nil {
			return err
		}
		w, args := siblings(in)
		if err := reorder(tx, "articles", w, args, a.ID, in.BeforeID); err != nil {
			return err
		}
		if in.UnitID == a.Unit && in.Section == a.Section && in.ParentID == a.Parent {
			return nil // изменился только порядок
		}
		return c.audit(tx, "article_moved", "article", a.ID, fmt.Sprintf("«%s»: %s → %s", a.Title, c.Org.UnitPath(a.Unit), c.Org.UnitPath(in.UnitID)))
	})
	if err != nil {
		return err
	}
	return c.OK()
}

func (c *Ctx) changeAuthor() error {
	var in struct {
		AuthorID int64 `json:"author_id"`
	}
	if err := c.Body(&in); err != nil {
		return err
	}
	if c.Org.Users[in.AuthorID] == nil {
		return bad("Пользователь не найден")
	}
	err := c.change(func(r rights) bool { return r.Author }, func(tx *sql.Tx, a *article, _ rights) error {
		if _, err := tx.Exec(`UPDATE articles SET author_id=? WHERE id=?`, in.AuthorID, a.ID); err != nil {
			return err
		}
		return c.audit(tx, "article_author_changed", "article", a.ID, fmt.Sprintf("«%s»: %s → %s", a.Title, c.name(a.Author), c.name(in.AuthorID)))
	})
	if err != nil {
		return err
	}
	return c.OK()
}

func (c *Ctx) favorite() error {
	var in struct{ On bool }
	if err := c.Body(&in); err != nil {
		return err
	}
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	if _, _, err := c.open(c.db, id); err != nil {
		return err
	}
	q := `DELETE FROM favorites WHERE user_id=? AND article_id=?`
	if in.On {
		q = `INSERT OR IGNORE INTO favorites VALUES(?,?)`
	}
	if _, err := c.db.Exec(q, c.U.ID, id); err != nil {
		return err
	}
	return c.OK()
}

// ---- списки ----

type listItem struct {
	ID        int64   `json:"id"`
	Title     string  `json:"title"`
	Status    string  `json:"status"`
	OpenState string  `json:"open_state"`
	AuthorID  int64   `json:"author_id"`
	Author    string  `json:"author"`
	UnitID    int64   `json:"unit_id"`
	Unit      string  `json:"unit"`
	Updated   int64   `json:"updated_at"`
	Published int64   `json:"published_at"`
	Comment   string  `json:"comment"`
	Unread    bool    `json:"unread"`
	Tags      []int64 `json:"tags"`
	Snippet   string  `json:"snippet,omitempty"`
}

const listFrom = ` FROM articles a LEFT JOIN revisions l ON l.id=a.live_rev_id LEFT JOIN revisions o ON o.article_id=a.id AND o.state<>'approved'
	LEFT JOIN reads r ON r.article_id=a.id AND r.user_id=%d `

func (c *Ctx) list(cond, order string, args ...any) ([]listItem, error) {
	rows, err := c.db.Query(`SELECT a.id,CASE WHEN a.live_rev_id IS NULL THEN coalesce(o.title,a.title) ELSE a.title END,
		CASE WHEN a.live_rev_id IS NOT NULL THEN 'published' ELSE coalesce(o.state,'draft') END,coalesce(o.state,''),
		a.author_id,a.unit_id,max(a.updated_at,coalesce(o.updated_at,0)),coalesce(a.published_at,0),coalesce(o.decision_comment,''),
		a.live_rev_id IS NOT NULL AND `+c.unread()+`,coalesce(l.tags,o.tags,'[]')`+fmt.Sprintf(listFrom, c.U.ID)+` WHERE `+cond+` ORDER BY `+order, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []listItem{}
	for rows.Next() {
		var x listItem
		var tags string
		if err := rows.Scan(&x.ID, &x.Title, &x.Status, &x.OpenState, &x.AuthorID, &x.UnitID, &x.Updated, &x.Published, &x.Comment, &x.Unread, &tags); err != nil {
			return nil, err
		}
		x.Author, x.Unit = c.name(x.AuthorID), c.Org.UnitPath(x.UnitID)
		x.Tags = c.Org.VisibleTags(c.U, x.UnitID, org.ParseTags(tags))
		if x.AuthorID != c.U.ID && c.U.Role != org.Admin {
			x.OpenState, x.Comment = "", ""
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

func (c *Ctx) listArticles() error {
	q := c.R.URL.Query()
	var out []listItem
	var err error
	switch q.Get("filter") {
	case "mine":
		out, err = c.list(`a.author_id=? AND a.deleted_at IS NULL`, `7 DESC LIMIT 1000`, c.U.ID)
	case "favorite":
		out, err = c.list(c.Org.ReadableSQL(c.U)+` AND EXISTS(SELECT 1 FROM favorites f WHERE f.article_id=a.id AND f.user_id=?)`, `a.title LIMIT 1000`, c.U.ID)
	case "unread":
		out, err = c.list(c.Org.ReadableSQL(c.U)+` AND `+c.unread(), `a.published_at DESC LIMIT 500`)
	case "trash":
		if c.U.Role == org.Employee {
			return forbidden("Корзина доступна руководителям")
		}
		var all []listItem
		all, err = c.list(`a.deleted_at IS NOT NULL`, `a.deleted_at DESC LIMIT 2000`)
		out = []listItem{}
		for _, x := range all {
			if au := c.Org.Users[x.AuthorID]; au != nil && c.Org.CanPublish(c.U, au, x.UnitID) {
				out = append(out, x)
			}
		}
	default:
		var tags string
		if tags, err = c.tagFilter(); err != nil {
			return err
		}
		cond, args := c.Org.ReadableSQL(c.U)+tags, []any{}
		if id := c.QInt("unit_id"); id != 0 {
			cond += " AND a.unit_id IN " + org.IDs(c.Org.Subtree(id))
		}
		if id := c.QInt("author_id"); id != 0 {
			cond += " AND a.author_id=?"
			args = append(args, id)
		}
		out, err = c.list(cond, `a.updated_at DESC LIMIT 100`, args...)
	}
	if err != nil {
		return err
	}
	return c.JSON(out)
}

func (c *Ctx) search() error {
	text := clip(c.R.URL.Query().Get("q"), 300)
	fq := md.Query(text)
	tags, err := c.tagFilter()
	if err != nil {
		return err
	}
	if fq == "" { // отбор только по тегам
		out := []listItem{}
		if tags != "" {
			out, err = c.list(c.Org.ReadableSQL(c.U)+tags, `a.updated_at DESC LIMIT 200`)
		}
		if err != nil {
			return err
		}
		return c.JSON(out)
	}
	rows, err := c.db.Query(`SELECT a.id,l.content FROM article_fts JOIN articles a ON a.id=article_fts.rowid JOIN revisions l ON l.id=a.live_rev_id
		WHERE article_fts MATCH ? AND `+c.Org.ReadableSQL(c.U)+tags+` ORDER BY bm25(article_fts,8,1) LIMIT 50`, fq)
	if err != nil {
		return err
	}
	order, body := map[int64]int{}, map[int64]string{}
	var ids []string
	for rows.Next() {
		var id int64
		var content string
		if err := rows.Scan(&id, &content); err != nil {
			rows.Close()
			return err
		}
		order[id], body[id] = len(ids), content
		ids = append(ids, fmt.Sprint(id))
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	out, err := c.list(`a.id IN (`+strings.Join(append(ids, "0"), ",")+`)`, `a.id`)
	if err != nil {
		return err
	}
	for i := range out {
		out[i].Snippet = md.Snippet(md.Plain([]byte(body[out[i].ID])), text, 40)
	}
	// Запрос может быть названием тега: такие статьи идут следом, даже если в тексте этих слов нет.
	var named []string
	for _, t := range c.Org.SortedTags(c.U) {
		if md.Matches(t.Name, text) && len(named) < 100 {
			named = append(named, c.tagSQL(t))
		}
	}
	if len(named) > 0 {
		more, err := c.list(c.Org.ReadableSQL(c.U)+tags+` AND (`+strings.Join(named, " OR ")+`)`, `a.updated_at DESC LIMIT 100`)
		if err != nil {
			return err
		}
		for _, x := range more {
			if _, ok := order[x.ID]; !ok {
				order[x.ID] = len(order)
				out = append(out, x)
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return order[out[i].ID] < order[out[j].ID] })
	return c.JSON(out)
}

type queueItem struct {
	ID        int64  `json:"id"`
	Title     string `json:"title"`
	Author    string `json:"author"`
	Unit      string `json:"unit"`
	Submitted int64  `json:"submitted_at"`
	Edit      bool   `json:"is_edit"`
	Direct    bool   `json:"direct"` // решение ждут именно от меня
	Who       string `json:"moderators"`
}

func (c *Ctx) queue() ([]queueItem, error) {
	rows, err := c.db.Query(`SELECT a.id,o.title,a.author_id,a.unit_id,coalesce(o.submitted_at,0),a.live_rev_id IS NOT NULL FROM revisions o JOIN articles a ON a.id=o.article_id WHERE o.state='review' AND a.deleted_at IS NULL ORDER BY o.submitted_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []queueItem{}
	for rows.Next() {
		var x queueItem
		var author, unit int64
		if err := rows.Scan(&x.ID, &x.Title, &author, &unit, &x.Submitted, &x.Edit); err != nil {
			return nil, err
		}
		au := c.Org.Users[author]
		if au == nil || !c.Org.CanModerate(c.U, au, unit) {
			continue
		}
		mods := c.Org.Moderators(au, unit)
		x.Direct = len(mods) == 0 && c.U.Role == org.Admin
		names := []string{}
		for _, m := range mods {
			names = append(names, m.ShortName())
			x.Direct = x.Direct || m.ID == c.U.ID
		}
		x.Author, x.Unit, x.Who = au.FullName(), c.Org.UnitPath(unit), strings.Join(names, ", ")
		out = append(out, x)
	}
	return out, rows.Err()
}

func (c *Ctx) moderationQueue() error {
	q, err := c.queue()
	if err != nil {
		return err
	}
	return c.JSON(q)
}

// history: версии и решения. Незавершённые шаги видят только автор и модераторы.
func (c *Ctx) history() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	a, r, err := c.open(c.db, id)
	if err != nil {
		return err
	}
	full := a.Author == c.U.ID || r.Direct
	rows, err := c.db.Query(`SELECT action,rev_number,actor_id,comment,at,EXISTS(SELECT 1 FROM revisions v WHERE v.id=m.revision_id AND v.state='approved') FROM moderation_log m WHERE article_id=? ORDER BY id DESC`, id)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var action, comment string
		var num, actor, at int64
		var viewable bool
		if err := rows.Scan(&action, &num, &actor, &comment, &at, &viewable); err != nil {
			return err
		}
		pub := action == "published" || action == "updated"
		if !full && !pub {
			continue
		}
		if !full {
			comment = ""
		}
		out = append(out, map[string]any{"action": action, "number": num, "actor": c.name(actor), "comment": comment, "at": at, "viewable": viewable && pub && full})
	}
	return c.JSON(out)
}

// revision: старые версии доступны автору и модераторам, в них мог остаться текст, убранный намеренно.
func (c *Ctx) revision() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	num, err := c.PathID("number")
	if err != nil {
		return err
	}
	a, r, err := c.open(c.db, id)
	if err != nil {
		return err
	}
	if a.Author != c.U.ID && !r.Direct {
		return errNotFound
	}
	v, err := scanRev(c.db.QueryRow(`SELECT `+revCols+` FROM revisions WHERE article_id=? AND number=? AND state='approved'`, id, num))
	if err != nil {
		return err
	}
	files, err := attachments(c.db, id)
	if err != nil {
		return err
	}
	html, err := md.Render([]byte(v.Content), fileMap(files))
	if err != nil {
		return err
	}
	return c.JSON(map[string]any{"number": v.Number, "title": v.Title, "content": v.Content, "html": html.HTML, "tags": c.Org.VisibleTags(c.U, a.Unit, v.Tags), "editor": c.name(v.Editor), "at": v.Decided})
}

func (c *Ctx) render() error {
	var in struct {
		ID      int64  `json:"article_id"`
		Content string `json:"content"`
	}
	if err := c.Body(&in); err != nil {
		return err
	}
	files := md.Files{}
	if in.ID != 0 {
		_, r, err := c.open(c.db, in.ID)
		if err != nil {
			return err
		}
		if r.Edit {
			list, err := attachments(c.db, in.ID)
			if err != nil {
				return err
			}
			files = fileMap(forView(list, true))
		}
	}
	res, err := md.Render([]byte(in.Content), files)
	if err != nil {
		return err
	}
	return c.JSON(res)
}

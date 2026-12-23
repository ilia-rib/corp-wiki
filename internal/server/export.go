package server

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/hex"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/ilia-rib/corp-wiki/internal/ai"
	"github.com/ilia-rib/corp-wiki/internal/org"
	"github.com/ilia-rib/corp-wiki/internal/pdf"
)

func date(ts int64) string {
	if ts == 0 {
		return "—"
	}
	return time.Unix(ts, 0).Format("02.01.2006")
}
func dateTime(ts int64) string {
	if ts == 0 {
		return "—"
	}
	return time.Unix(ts, 0).Format("02.01.2006 15:04")
}

func (c *Ctx) send(name, ctype string, b []byte) error {
	h := c.W.Header()
	h.Set("Content-Type", ctype)
	h.Set("Content-Disposition", disposition(cleanFileName(name)))
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Length", fmt.Sprint(len(b)))
	_, err := c.W.Write(b)
	return ignoreWrite(err)
}

func signature(u *org.User) string {
	s := u.FullName()
	if u.JobTitle != "" {
		s += ", " + u.JobTitle
	}
	return s
}

// exportable: версия для выгрузки и проверка права. Черновик выгружают только те, кто с ним работает.
func (c *Ctx) exportable() (*article, *rev, error) {
	id, err := c.PathID("id")
	if err != nil {
		return nil, nil, err
	}
	a, r, err := c.open(c.db, id)
	if err != nil {
		return nil, nil, err
	}
	if !r.Export {
		return nil, nil, forbidden("Автор статьи не разрешил вам выгрузку")
	}
	if a.Live != nil && c.R.URL.Query().Get("view") != "working" {
		return a, a.Live, nil
	}
	if a.Open == nil || !r.Working {
		return nil, nil, errNotFound
	}
	return a, a.Open, nil
}

func (c *Ctx) tagLine(a *article, v *rev) string {
	return strings.Join(c.Org.TagNames(c.Org.VisibleTags(c.U, a.Unit, v.Tags)), ", ")
}

func (c *Ctx) exportPDF() error {
	a, v, err := c.exportable()
	if err != nil {
		return err
	}
	author := c.Org.Users[a.Author]
	unit := c.Org.UnitPath(a.Unit)
	// Автор мог перейти в другой отдел: статья подписана подразделением, которому принадлежит.
	d := pdf.Doc{Title: v.Title, Content: v.Content, Org: c.db.Setting("org_name", "Корпоративная вики"), Author: signature(author), Unit: unit}
	if v.State == "approved" {
		d.Meta = append(d.Meta, fmt.Sprintf("Опубликовано: %s. Версия %d от %s", date(a.Published), v.Number, date(v.Decided)))
		if ap := c.Org.Users[v.DecidedBy]; ap != nil && ap.ID != author.ID {
			d.Meta = append(d.Meta, "Утвердил(а): "+ap.FullName())
		}
	} else {
		d.Stamp = "НЕ ОПУБЛИКОВАНО"
		d.Meta = append(d.Meta, "Рабочая версия от "+dateTime(v.Updated)+", не опубликована")
	}
	if tags := c.tagLine(a, v); tags != "" {
		d.Meta = append(d.Meta, "Теги: "+tags)
	}
	d.Meta = append(d.Meta, "Выгрузил(а): "+c.U.FullName()+", "+dateTime(c.ts()))
	scheme := "http://"
	if c.cfg.Secure {
		scheme = "https://"
	}
	d.URL = fmt.Sprintf("%s%s/a/%d", scheme, c.R.Host, a.ID)
	list, err := attachments(c.db, a.ID)
	if err != nil {
		return err
	}
	d.Files = map[string]string{}
	for _, t := range forView(list, v.State != "approved") {
		if t.Image {
			d.Files[t.Name] = c.filePath(t.path)
		}
	}
	var b bytes.Buffer
	if err := pdf.Write(&b, d); err != nil {
		return err
	}
	if err := c.db.Tx(func(tx *sql.Tx) error { return c.audit(tx, "article_exported", "article", a.ID, "PDF: "+v.Title) }); err != nil {
		return err
	}
	return c.send(v.Title+".pdf", "application/pdf", b.Bytes())
}

func (c *Ctx) exportMD() error {
	a, v, err := c.exportable()
	if err != nil {
		return err
	}
	author := c.Org.Users[a.Author]
	tags := c.tagLine(a, v)
	if tags != "" {
		tags = "  \n> Теги: " + tags
	}
	text := fmt.Sprintf("# %s\n\n> Автор: %s  \n> Подразделение: %s  \n> Версия %d от %s%s\n\n%s\n", v.Title, signature(author), c.Org.UnitPath(a.Unit), v.Number, date(max(v.Decided, v.Updated)), tags, v.Content)
	if err := c.db.Tx(func(tx *sql.Tx) error { return c.audit(tx, "article_exported", "article", a.ID, "MD: "+v.Title) }); err != nil {
		return err
	}
	return c.send(v.Title+".md", "text/markdown; charset=utf-8", []byte(text))
}

// ---- ИИ ----

func (a *App) provider() (ai.Provider, error) {
	key := ""
	if s := a.db.Setting("ai_key", ""); s != "" {
		sealed, err := hex.DecodeString(s)
		if err != nil {
			return nil, err
		}
		b, err := a.box.Open(sealed)
		if err != nil {
			return nil, fmt.Errorf("ключ модели не расшифрован: %w", err)
		}
		key = string(b)
	}
	return ai.New(ai.Config{Kind: a.db.Setting("ai_kind", "openai"), BaseURL: a.db.Setting("ai_url", ""), Model: a.db.Setting("ai_model", ""), Key: key})
}

func (c *Ctx) longRequest() (context.Context, context.CancelFunc) {
	// Ответ модели может идти минуты, дольше обычного предела сервера.
	_ = http.NewResponseController(c.W).SetWriteDeadline(time.Now().Add(6 * time.Minute))
	return context.WithTimeout(c.R.Context(), 5*time.Minute)
}

func (c *Ctx) aiRun() error {
	var in struct {
		ID      int64  `json:"article_id"`
		Task    string `json:"task"`
		Content string `json:"content"`
	}
	if err := c.Body(&in); err != nil {
		return err
	}
	if c.db.Setting("ai_enabled", "0") != "1" {
		return forbidden("Помощник ИИ выключен администратором")
	}
	t, ok := ai.Tasks[in.Task]
	if !ok {
		return bad("Неизвестная задача")
	}
	_, r, err := c.open(c.db, in.ID)
	if err != nil {
		return err
	}
	if !r.Edit {
		return forbidden("Помощник доступен только при редактировании")
	}
	if strings.TrimSpace(in.Content) == "" {
		return bad("Статья пустая")
	}
	if len(in.Content) > 200_000 {
		return bad("Статья слишком большая для проверки")
	}
	p, err := c.provider()
	if err != nil {
		return bad("Помощник не настроен: %s", err)
	}
	if err := c.db.Tx(func(tx *sql.Tx) error { return c.audit(tx, "ai_request", "article", in.ID, t.Title) }); err != nil {
		return err
	}
	ctx, cancel := c.longRequest()
	defer cancel()
	out, err := p.Complete(ctx, t.Prompt, "<article>\n"+in.Content+"\n</article>")
	if err != nil {
		c.recordError("ai", err.Error(), "", "Помощник ИИ", c.U.ID, c.ID)
		return &apiError{Status: 502, Code: "ai", Msg: "Помощник не ответил: " + err.Error()}
	}
	return c.JSON(map[string]string{"text": out})
}

func (c *Ctx) aiTest() error {
	p, err := c.provider()
	if err != nil {
		return bad("%s", err)
	}
	ctx, cancel := c.longRequest()
	defer cancel()
	out, err := p.Complete(ctx, "Отвечай одним словом.", "Напиши слово: готово")
	if err != nil {
		return &apiError{Status: 502, Code: "ai", Msg: err.Error()}
	}
	return c.JSON(map[string]string{"text": clip(out, 200)})
}

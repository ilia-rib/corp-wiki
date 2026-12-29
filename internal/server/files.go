package server

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode"

	"github.com/ilia-rib/corp-wiki/internal/auth"
	"github.com/ilia-rib/corp-wiki/internal/org"
)

func (a *App) filePath(rel string) string { return filepath.Join(a.cfg.Data, "files", rel) }

func (a *App) maxUpload() int64 {
	n, _ := strconv.ParseInt(a.db.Setting("max_upload_mb", "100"), 10, 64)
	if n <= 0 {
		n = 100
	}
	return n << 20
}

func cleanFileName(s string) string {
	s = strings.ReplaceAll(s, "\\", "/")
	s = s[strings.LastIndex(s, "/")+1:]
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || strings.ContainsRune(`<>:"|?*()[]`, r) {
			return '_'
		}
		return r
	}, s)
	s = strings.Trim(strings.TrimSpace(s), ".")
	if r := []rune(s); len(r) > 120 {
		ext := []rune(filepath.Ext(s))
		if len(ext) > 12 {
			ext = nil
		}
		s = string(r[:120-len(ext)]) + string(ext)
	}
	if s == "" {
		s = "файл"
	}
	return s
}

// sniff определяет тип по содержимому; расширению верим только для SVG.
func sniff(head []byte, name string) (string, bool) {
	t := http.DetectContentType(head)
	switch t {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		return t, true
	}
	if strings.EqualFold(filepath.Ext(name), ".svg") && strings.Contains(string(head), "<svg") {
		return "image/svg+xml", true
	}
	if m := mime.TypeByExtension(strings.ToLower(filepath.Ext(name))); m != "" {
		return m, false
	}
	return t, false
}

func (c *Ctx) upload() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	check := func(a *article, r rights) error {
		if !r.Upload || a.Open == nil {
			return forbidden("Файлы можно добавлять только при редактировании статьи")
		}
		return nil
	}
	art, r, err := c.open(c.db, id)
	if err != nil {
		return err
	}
	if err := check(art, r); err != nil {
		return err
	}
	limit := c.maxUpload()
	c.R.Body = http.MaxBytesReader(c.W, c.R.Body, limit+1<<20)
	mr, err := c.R.MultipartReader()
	if err != nil {
		return bad("Ожидается файл")
	}
	part, err := mr.NextPart()
	if err != nil {
		return bad("Файл не получен")
	}
	name := cleanFileName(part.FileName())
	rel := filepath.Join(fmt.Sprintf("%02d", id%100), auth.HashToken(auth.NewToken())[:32])
	dst := c.filePath(rel)
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	keep := false
	defer func() {
		f.Close()
		if !keep {
			os.Remove(dst)
		}
	}()
	head := make([]byte, 4096)
	n, err := io.ReadFull(part, head)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		return bad("Файл получен не полностью")
	}
	head = head[:n]
	h := sha256.New()
	w := io.MultiWriter(f, h)
	if _, err := w.Write(head); err != nil {
		return err
	}
	rest, err := io.Copy(w, part)
	size := rest + int64(n)
	var tooBig *http.MaxBytesError
	if errors.As(err, &tooBig) || size > limit {
		return &apiError{Status: 413, Code: "too_large", Msg: fmt.Sprintf("Файл больше %d МБ", limit>>20)}
	}
	if err != nil {
		if errors.Is(err, io.ErrUnexpectedEOF) {
			return bad("Файл получен не полностью")
		}
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	mt, img := sniff(head, name)
	var out *attachment
	err = c.db.Tx(func(tx *sql.Tx) error {
		a, r, err := c.open(tx, id)
		if err != nil {
			return err
		}
		if err := check(a, r); err != nil {
			return err
		}
		ext := filepath.Ext(name)
		base := strings.TrimSuffix(name, ext)
		for i := 1; ; i++ { // «схема.png», «схема-1.png», …
			var busy int
			if err := tx.QueryRow(`SELECT count(*) FROM attachments WHERE article_id=? AND name=?`, id, name).Scan(&busy); err != nil {
				return err
			}
			if busy == 0 {
				break
			}
			name = fmt.Sprintf("%s-%d%s", base, i, ext)
		}
		if _, err := tx.Exec(`INSERT INTO attachments(article_id,name,size,mime,is_image,sha256,path,uploaded_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
			id, name, size, mt, img, hex.EncodeToString(h.Sum(nil)), rel, c.U.ID, c.ts()); err != nil {
			return err
		}
		list, err := attachments(tx, id)
		if err != nil {
			return err
		}
		for _, t := range list {
			if t.Name == name {
				out = t
			}
		}
		return c.audit(tx, "file_uploaded", "article", id, fmt.Sprintf("%s, %d байт", name, size))
	})
	if err != nil {
		return err
	}
	keep = true
	return c.JSON(out)
}

func loadAttachment(q interface {
	QueryRow(string, ...any) *sql.Row
}, id int64) (*attachment, error) {
	t := &attachment{}
	err := q.QueryRow(`SELECT id,name,size,mime,is_image,published,remove_pending,path,article_id FROM attachments WHERE id=?`, id).
		Scan(&t.ID, &t.Name, &t.Size, &t.Mime, &t.Image, &t.Pub, &t.Removing, &t.path, &t.article)
	return t, err
}

// download. Картинка, вставленная в текст, — часть текста: её видит каждый, кто может читать.
// Всё остальное отдаётся только тем, кому автор разрешил выгрузку.
func (c *Ctx) download() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	t, err := loadAttachment(c.db, id)
	if err != nil {
		return err
	}
	a, r, err := c.open(c.db, t.article)
	if err != nil {
		return err
	}
	if !(t.Pub && r.Read) && !r.Working {
		return errNotFound
	}
	inline := t.Image && c.R.URL.Query().Get("download") == ""
	if inline && !r.Export {
		used := func(v *rev) bool {
			return v != nil && (strings.Contains(v.Content, t.Name) || strings.Contains(v.Content, url.PathEscape(t.Name)))
		}
		inline = r.Working || used(a.Live)
	}
	if !inline && !r.Export {
		return forbidden("Автор статьи не разрешил вам выгружать файлы")
	}
	f, err := os.Open(c.filePath(t.path))
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return err
	}
	h := c.W.Header()
	h.Set("Content-Type", t.Mime)
	h.Set("Cache-Control", "private, no-cache")
	// Файл, открытый напрямую, не может выполнить скрипт от имени вики.
	h.Set("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'")
	if inline {
		h.Set("Content-Disposition", "inline")
	} else {
		h.Set("Content-Disposition", disposition(t.Name))
		if c.R.Header.Get("Range") == "" {
			if err := c.db.Tx(func(tx *sql.Tx) error {
				return c.audit(tx, "file_downloaded", "article", a.ID, t.Name)
			}); err != nil {
				return err
			}
		}
	}
	http.ServeContent(c.W, c.R, "", st.ModTime(), f)
	return nil
}

func disposition(name string) string {
	return "attachment; filename*=UTF-8''" + strings.ReplaceAll(url.PathEscape(name), "'", "%27")
}

// removeAttachment: новый файл удаляется сразу, опубликованный — при одобрении правки.
func (c *Ctx) removeAttachment() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	var gone []string
	err = c.db.Tx(func(tx *sql.Tx) error {
		t, err := loadAttachment(tx, id)
		if err != nil {
			return err
		}
		a, r, err := c.open(tx, t.article)
		if err != nil {
			return err
		}
		if !r.Edit || a.Open == nil {
			return forbidden("Файлы можно удалять только при редактировании статьи")
		}
		if t.Pub {
			_, err = tx.Exec(`UPDATE attachments SET remove_pending=1 WHERE id=?`, id)
		} else {
			gone = append(gone, t.path)
			_, err = tx.Exec(`DELETE FROM attachments WHERE id=?`, id)
		}
		if err != nil {
			return err
		}
		return c.audit(tx, "file_removed", "article", a.ID, t.Name)
	})
	if err != nil {
		return err
	}
	c.removeFiles(gone)
	return c.OK()
}

// ---- комментарии ----

func (c *Ctx) comments() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	a, _, err := c.open(c.db, id)
	if err != nil {
		return err
	}
	rows, err := c.db.Query(`SELECT id,user_id,text,created_at,coalesce(updated_at,0) FROM comments WHERE article_id=? ORDER BY id`, id)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var cid, uid, at, upd int64
		var text string
		if err := rows.Scan(&cid, &uid, &text, &at, &upd); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": cid, "user": c.person(uid), "text": text, "at": at, "updated_at": upd, "mine": uid == c.U.ID, "can_delete": uid == c.U.ID || c.Org.Governs(c.U, a.Unit) && c.U.Can(org.PermModerate)})
	}
	return c.JSON(out)
}

func (c *Ctx) addComment() error {
	id, err := c.PathID("id")
	if err != nil {
		return err
	}
	var in struct{ Text string }
	if err := c.Body(&in); err != nil {
		return err
	}
	in.Text = clip(strings.TrimSpace(in.Text), 10000)
	if in.Text == "" {
		return bad("Пустой комментарий")
	}
	err = c.db.Tx(func(tx *sql.Tx) error {
		a, r, err := c.open(tx, id)
		if err != nil {
			return err
		}
		if !r.Comment {
			return forbidden("Комментирование недоступно")
		}
		if _, err := tx.Exec(`INSERT INTO comments(article_id,user_id,text,created_at) VALUES(?,?,?,?)`, id, c.U.ID, in.Text, c.ts()); err != nil {
			return err
		}
		if a.Author == c.U.ID {
			return nil
		}
		return c.notify(tx, a.Author, "comment", id, fmt.Sprintf("%s прокомментировал(а) «%s»: %s", c.U.ShortName(), a.Title, clip(in.Text, 200)))
	})
	if err != nil {
		return err
	}
	return c.OK()
}

func (c *Ctx) ownComment(remove bool) (int64, error) {
	id, err := c.PathID("id")
	if err != nil {
		return 0, err
	}
	var art, uid int64
	if err := c.db.QueryRow(`SELECT article_id,user_id FROM comments WHERE id=?`, id).Scan(&art, &uid); err != nil {
		return 0, err
	}
	a, r, err := c.open(c.db, art)
	if err != nil {
		return 0, err
	}
	if uid == c.U.ID && r.Comment || remove && (uid == c.U.ID || c.Org.Governs(c.U, a.Unit) && c.U.Can(org.PermModerate)) {
		return id, nil
	}
	return 0, forbidden("Нельзя изменить чужой комментарий")
}

func (c *Ctx) editComment() error {
	id, err := c.ownComment(false)
	if err != nil {
		return err
	}
	var in struct{ Text string }
	if err := c.Body(&in); err != nil {
		return err
	}
	in.Text = clip(strings.TrimSpace(in.Text), 10000)
	if in.Text == "" {
		return bad("Пустой комментарий")
	}
	if _, err := c.db.Exec(`UPDATE comments SET text=?,updated_at=? WHERE id=?`, in.Text, c.ts(), id); err != nil {
		return err
	}
	return c.OK()
}

func (c *Ctx) deleteComment() error {
	id, err := c.ownComment(true)
	if err != nil {
		return err
	}
	err = c.db.Tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`DELETE FROM comments WHERE id=?`, id); err != nil {
			return err
		}
		return c.audit(tx, "comment_deleted", "comment", id, "")
	})
	if err != nil {
		return err
	}
	return c.OK()
}

// ---- уведомления ----

func (c *Ctx) notifications() error {
	rows, err := c.db.Query(`SELECT id,kind,coalesce(article_id,0),coalesce(feedback_id,0),text,created_at,read_at IS NOT NULL FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 100`, c.U.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, art, fb, at int64
		var kind, text string
		var read bool
		if err := rows.Scan(&id, &kind, &art, &fb, &text, &at, &read); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": id, "kind": kind, "article_id": art, "feedback_id": fb, "text": text, "at": at, "read": read})
	}
	return c.JSON(out)
}

func (c *Ctx) readNotifications() error {
	var in struct{ ID int64 }
	if err := c.Body(&in); err != nil {
		return err
	}
	if _, err := c.db.Exec(`UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL AND (?=0 OR id=?)`, c.ts(), c.U.ID, in.ID, in.ID); err != nil {
		return err
	}
	return c.OK()
}

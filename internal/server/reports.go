package server

import (
	"bytes"
	"database/sql"
	"encoding/csv"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/xuri/excelize/v2"

	"github.com/ilia-rib/corp-wiki/internal/org"
	"github.com/ilia-rib/corp-wiki/internal/pdf"
)

type reportRow struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Unit      string `json:"unit"`
	Published int    `json:"published"` // новые статьи
	Updated   int    `json:"updated"`   // опубликованные правки
	Submitted int    `json:"submitted"`
	Rejected  int    `json:"rejected"`
	WaitHours string `json:"wait_hours"` // среднее ожидание решения
	Total     int    `json:"total"`      // опубликовано сейчас
	Views     int64  `json:"views"`
	wait      int64
	waits     int
}

type reportArticle struct {
	ID     int64  `json:"id"`
	Title  string `json:"title"`
	Author string `json:"author"`
	Unit   string `json:"unit"`
	At     int64  `json:"at"`
	Action string `json:"action"`
	Note   string `json:"comment"`
	Actor  string `json:"actor"`
}

type reportData struct {
	From, To   string          `json:"-"`
	Period     string          `json:"period"`
	Scope      string          `json:"scope"`
	Users      []*reportRow    `json:"users"`
	Units      []*reportRow    `json:"units"`
	Timeline   []*reportRow    `json:"timeline"`
	Articles   []reportArticle `json:"articles"`
	Rejections []reportArticle `json:"rejections"`
	Sum        reportRow       `json:"sum"`
}

// buildReport считает показатели по журналу решений. Подразделение берётся на момент события,
// поэтому перевод сотрудника не меняет прошлые отчёты.
func (c *Ctx) buildReport() (*reportData, error) {
	if c.U.Role == org.Employee || !c.U.Can(org.PermReports) {
		return nil, forbidden("Отчёты доступны руководителям и администратору")
	}
	q := c.R.URL.Query()
	from, err1 := time.ParseInLocation("2006-01-02", q.Get("from"), time.Local)
	to, err2 := time.ParseInLocation("2006-01-02", q.Get("to"), time.Local)
	if err1 != nil || err2 != nil || to.Before(from) {
		return nil, bad("Укажите период: дата начала не позже даты окончания")
	}
	end := to.AddDate(0, 0, 1)
	d := &reportData{Period: from.Format("02.01.2006") + " – " + to.Format("02.01.2006"), Scope: "Все подразделения",
		Users: []*reportRow{}, Units: []*reportRow{}, Timeline: []*reportRow{}, Articles: []reportArticle{}, Rejections: []reportArticle{}}

	root := c.QInt("unit_id")
	if root == 0 && c.U.Role != org.Admin {
		root = c.U.UnitID
	}
	allowed := map[int64]bool{}
	if root == 0 {
		for id := range c.Org.Units {
			allowed[id] = true
		}
	} else {
		if c.Org.Units[root] == nil || !c.Org.Governs(c.U, root) {
			return nil, forbidden("Отчёт доступен только по своему подразделению")
		}
		for _, id := range c.Org.Subtree(root) {
			allowed[id] = true
		}
		d.Scope = c.Org.UnitPath(root)
	}
	author := c.QInt("author_id")

	users, units, days := map[int64]*reportRow{}, map[int64]*reportRow{}, map[string]*reportRow{}
	user := func(id int64) *reportRow {
		if users[id] == nil {
			r := &reportRow{ID: id, Name: c.name(id)}
			if u := c.Org.Users[id]; u != nil {
				r.Unit = c.Org.UnitPath(u.UnitID)
			}
			users[id] = r
			d.Users = append(d.Users, r)
		}
		return users[id]
	}
	unit := func(id int64) *reportRow {
		if units[id] == nil {
			units[id] = &reportRow{ID: id, Name: c.Org.UnitPath(id)}
			d.Units = append(d.Units, units[id])
		}
		return units[id]
	}
	layout := "01.2006"
	step := func(t time.Time) time.Time { return time.Date(t.Year(), t.Month()+1, 1, 0, 0, 0, 0, time.Local) }
	if to.Sub(from) <= 62*24*time.Hour {
		layout, step = "02.01", func(t time.Time) time.Time { return t.AddDate(0, 0, 1) }
	}
	for t := from; t.Before(end) && len(d.Timeline) < 600; t = step(t) {
		r := &reportRow{Name: t.Format(layout)}
		days[r.Name] = r
		d.Timeline = append(d.Timeline, r)
	}

	rows, err := c.db.Query(`SELECT m.action,m.author_id,m.unit_id,m.actor_id,m.at,m.comment,m.wait_seconds,a.id,coalesce(v.title,a.title)
		FROM moderation_log m JOIN articles a ON a.id=m.article_id LEFT JOIN revisions v ON v.id=m.revision_id WHERE m.at>=? AND m.at<? ORDER BY m.at DESC`, from.Unix(), end.Unix())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var action, comment, title string
		var au, un, actor, at, art int64
		var wait sql.NullInt64
		if err := rows.Scan(&action, &au, &un, &actor, &at, &comment, &wait, &art, &title); err != nil {
			return nil, err
		}
		if !allowed[un] || author != 0 && au != author {
			continue
		}
		targets := []*reportRow{user(au), unit(un), &d.Sum}
		if day := days[time.Unix(at, 0).Format(layout)]; day != nil {
			targets = append(targets, day)
		}
		for _, r := range targets {
			switch action {
			case "published":
				r.Published++
			case "updated":
				r.Updated++
			case "submitted":
				r.Submitted++
			case "rejected":
				r.Rejected++
			}
			if wait.Valid && action != "recalled" {
				r.wait += wait.Int64
				r.waits++
			}
		}
		x := reportArticle{art, title, c.name(au), c.Org.UnitPath(un), at, action, comment, c.name(actor)}
		switch action {
		case "published", "updated":
			d.Articles = append(d.Articles, x)
		case "rejected", "unpublished":
			d.Rejections = append(d.Rejections, x)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	tr, err := c.db.Query(`SELECT author_id,unit_id,count(*),sum(views) FROM articles WHERE live_rev_id IS NOT NULL AND deleted_at IS NULL GROUP BY 1,2`)
	if err != nil {
		return nil, err
	}
	defer tr.Close()
	for tr.Next() {
		var au, un, views int64
		var n int
		if err := tr.Scan(&au, &un, &n, &views); err != nil {
			return nil, err
		}
		if !allowed[un] || author != 0 && au != author {
			continue
		}
		for _, r := range []*reportRow{user(au), unit(un), &d.Sum} {
			r.Total += n
			r.Views += views
		}
	}
	if err := tr.Err(); err != nil {
		return nil, err
	}
	// Сотрудники без единой статьи тоже попадают в отчёт: нули важны.
	if author == 0 {
		for _, u := range c.Org.Users {
			if u.Active && allowed[u.UnitID] {
				user(u.ID)
			}
		}
	}
	less := func(l []*reportRow) {
		sort.Slice(l, func(i, j int) bool {
			if l[i].Published != l[j].Published {
				return l[i].Published > l[j].Published
			}
			if l[i].Total != l[j].Total {
				return l[i].Total > l[j].Total
			}
			return l[i].Name < l[j].Name
		})
	}
	less(d.Users)
	less(d.Units)
	for _, l := range [][]*reportRow{d.Users, d.Units, {&d.Sum}} {
		for _, r := range l {
			r.WaitHours = "—"
			if r.waits > 0 {
				r.WaitHours = strings.Replace(fmt.Sprintf("%.1f", float64(r.wait)/float64(r.waits)/3600), ".", ",", 1)
			}
		}
	}
	return d, nil
}

func (c *Ctx) report() error {
	d, err := c.buildReport()
	if err != nil {
		return err
	}
	return c.JSON(d)
}

type sheet struct {
	name  string
	title string
	head  []string
	rows  [][]any
}

var actions = map[string]string{"published": "новая статья", "updated": "правка", "rejected": "отклонена", "unpublished": "снята с публикации"}

func (d *reportData) sheets() []sheet {
	nums := []string{"Новых статей", "Правок", "Отправлено", "Отклонено", "Ожидание решения, ч", "Опубликовано сейчас", "Просмотров"}
	vals := func(r *reportRow) []any {
		return []any{r.Published, r.Updated, r.Submitted, r.Rejected, r.WaitHours, r.Total, r.Views}
	}
	u := sheet{"Сотрудники", "По сотрудникам", append([]string{"Сотрудник", "Подразделение"}, nums...), nil}
	for _, r := range d.Users {
		u.rows = append(u.rows, append([]any{r.Name, r.Unit}, vals(r)...))
	}
	n := sheet{"Подразделения", "По подразделениям", append([]string{"Подразделение"}, nums...), nil}
	for _, r := range d.Units {
		n.rows = append(n.rows, append([]any{r.Name}, vals(r)...))
	}
	a := sheet{"Публикации", "Публикации за период", []string{"Дата", "Статья", "Тип", "Автор", "Подразделение", "Опубликовал"}, nil}
	for _, x := range d.Articles {
		a.rows = append(a.rows, []any{dateTime(x.At), x.Title, actions[x.Action], x.Author, x.Unit, x.Actor})
	}
	r := sheet{"Замечания", "Отклонения и замечания", []string{"Дата", "Статья", "Решение", "Автор", "Кто решил", "Комментарий"}, nil}
	for _, x := range d.Rejections {
		r.rows = append(r.rows, []any{dateTime(x.At), x.Title, actions[x.Action], x.Author, x.Actor, x.Note})
	}
	return []sheet{u, n, a, r}
}

func (c *Ctx) exportReport() error {
	d, err := c.buildReport()
	if err != nil {
		return err
	}
	format := c.R.URL.Query().Get("format")
	if err := c.db.Tx(func(tx *sql.Tx) error {
		return c.audit(tx, "report_exported", "report", 0, format+", "+d.Period+", "+d.Scope)
	}); err != nil {
		return err
	}
	name := "Отчёт " + strings.ReplaceAll(d.Period, " – ", "–")
	switch format {
	case "xlsx":
		b, err := writeXLSX(d.sheets(), "Период: "+d.Period+". "+d.Scope)
		if err != nil {
			return err
		}
		return c.send(name+".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", b)
	case "csv":
		return c.send(name+".csv", "text/csv; charset=utf-8", writeCSV(d.sheets()[0].head, d.sheets()[0].rows))
	case "pdf":
		var b strings.Builder
		for _, s := range d.sheets() {
			if len(s.rows) == 0 {
				continue
			}
			fmt.Fprintf(&b, "## %s\n\n| %s |\n|%s\n", s.title, strings.Join(s.head, " | "), strings.Repeat("---|", len(s.head)))
			for _, r := range s.rows {
				b.WriteString("|")
				for _, v := range r {
					b.WriteString(" " + mdCell(fmt.Sprint(v)) + " |")
				}
				b.WriteString("\n")
			}
			b.WriteString("\n")
		}
		var out bytes.Buffer
		err := pdf.Write(&out, pdf.Doc{Title: "Отчёт по статьям", Content: b.String(), Org: c.db.Setting("org_name", "Корпоративная вики"),
			Author: signature(c.U), Unit: d.Scope, Meta: []string{"Период: " + d.Period, "Сформирован " + dateTime(c.ts())}, Landsc: true})
		if err != nil {
			return err
		}
		return c.send(name+".pdf", "application/pdf", out.Bytes())
	}
	return bad("Неизвестный формат")
}

func mdCell(s string) string {
	r := strings.NewReplacer("\\", "\\\\", "|", "\\|", "\n", " ", "*", "\\*", "_", "\\_", "`", "\\`", "[", "\\[", "<", "\\<", "~", "\\~")
	return r.Replace(s)
}

// safeCell: Excel выполняет ячейку, начинающуюся с =, +, -, @. Заголовок статьи не должен стать формулой.
func safeCell(v any) any {
	if s, ok := v.(string); ok && s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return v
}

func writeCSV(head []string, rows [][]any) []byte {
	var b bytes.Buffer
	b.WriteString("\ufeff") // чтобы Excel распознал UTF-8
	w := csv.NewWriter(&b)
	w.Comma = ';'
	_ = w.Write(head)
	for _, r := range rows {
		rec := make([]string, len(r))
		for i, v := range r {
			rec[i] = fmt.Sprint(safeCell(v))
		}
		_ = w.Write(rec)
	}
	w.Flush()
	return b.Bytes()
}

func writeXLSX(sheets []sheet, caption string) ([]byte, error) {
	f := excelize.NewFile()
	defer f.Close()
	bold, err := f.NewStyle(&excelize.Style{Font: &excelize.Font{Bold: true}, Fill: excelize.Fill{Type: "pattern", Pattern: 1, Color: []string{"E8EEF7"}}, Alignment: &excelize.Alignment{WrapText: true, Vertical: "center"}})
	if err != nil {
		return nil, err
	}
	for i, s := range sheets {
		if i == 0 {
			err = f.SetSheetName("Sheet1", s.name)
		} else {
			_, err = f.NewSheet(s.name)
		}
		if err != nil {
			return nil, err
		}
		_ = f.SetCellValue(s.name, "A1", caption)
		width := make([]int, len(s.head))
		for col, h := range s.head {
			cell, _ := excelize.CoordinatesToCellName(col+1, 3)
			_ = f.SetCellValue(s.name, cell, h)
			_ = f.SetCellStyle(s.name, cell, cell, bold)
			width[col] = min(16, len([]rune(h)))
		}
		for r, row := range s.rows {
			for col, v := range row {
				cell, _ := excelize.CoordinatesToCellName(col+1, r+4)
				if err := f.SetCellValue(s.name, cell, v); err != nil { // строки пишутся как текст, не как формулы
					return nil, err
				}
				width[col] = max(width[col], len([]rune(fmt.Sprint(v))))
			}
		}
		for col, w := range width {
			name, _ := excelize.ColumnNumberToName(col + 1)
			_ = f.SetColWidth(s.name, name, name, float64(min(60, w+3)))
		}
		_ = f.SetPanes(s.name, &excelize.Panes{Freeze: true, YSplit: 3, TopLeftCell: "A4", ActivePane: "bottomLeft"})
		last, _ := excelize.CoordinatesToCellName(len(s.head), len(s.rows)+3)
		_ = f.AutoFilter(s.name, "A3:"+last, nil)
	}
	b, err := f.WriteToBuffer()
	if err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

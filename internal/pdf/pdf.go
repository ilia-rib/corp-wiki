// Package pdf печатает статью в PDF по дереву Markdown. Внешние программы не нужны.
package pdf

import (
	"bytes"
	_ "embed"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	_ "image/gif" // декодеры картинок
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"strconv"
	"strings"
	"sync"

	"github.com/go-pdf/fpdf"
	"github.com/yuin/goldmark/ast"
	east "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/util"
	"golang.org/x/image/font/sfnt"
	_ "golang.org/x/image/webp"

	"github.com/ilia-rib/corp-wiki/internal/md"
)

//go:embed fonts/regular.ttf
var fRegular []byte

//go:embed fonts/bold.ttf
var fBold []byte

//go:embed fonts/italic.ttf
var fItalic []byte

//go:embed fonts/bolditalic.ttf
var fBoldItalic []byte

//go:embed fonts/mono.ttf
var fMono []byte

//go:embed fonts/fallback.ttf
var fFallback []byte

// Doc — содержание и обязательные сведения об авторстве.
type Doc struct {
	Title   string
	Content string
	Org     string
	Author  string   // автор и должность
	Unit    string   // полный путь подразделения
	Meta    []string // дополнительные строки шапки: даты, версия, кто выгрузил
	Stamp   string   // «НЕ ОПУБЛИКОВАНО» для черновиков
	Files   map[string]string
	URL     string
	Landsc  bool
}

const (
	left, right, top, bottom = 20.0, 15.0, 18.0, 20.0
	body                     = 10.5
	lineK                    = 0.52 // мм высоты строки на пункт кегля
)

type style struct {
	bold, italic, mono, strike bool
	size                       float64
	link                       string
	rgb                        [3]int
}

type run struct {
	text string
	st   style
	img  *ast.Image
	br   bool
}

type printer struct {
	*fpdf.Fpdf
	src    []byte
	files  map[string]string
	images map[string]*fpdf.ImageInfoType
	marks  map[string]int // якоря заголовков
	depth  int
}

var glyphs = sync.OnceValues(func() (*sfnt.Font, *sfnt.Font) {
	a, err1 := sfnt.Parse(fRegular)
	b, err2 := sfnt.Parse(fFallback)
	if err1 != nil || err2 != nil {
		panic(fmt.Sprint(err1, err2))
	}
	return a, b
})

func has(f *sfnt.Font, r rune) bool {
	var buf sfnt.Buffer
	i, err := f.GlyphIndex(&buf, r)
	return err == nil && i != 0
}

func Write(w io.Writer, d Doc) error {
	orient := "P"
	if d.Landsc {
		orient = "L"
	}
	f := fpdf.New(orient, "mm", "A4", "")
	f.AddUTF8FontFromBytes("main", "", fRegular)
	f.AddUTF8FontFromBytes("main", "B", fBold)
	f.AddUTF8FontFromBytes("main", "I", fItalic)
	f.AddUTF8FontFromBytes("main", "BI", fBoldItalic)
	f.AddUTF8FontFromBytes("mono", "", fMono)
	f.AddUTF8FontFromBytes("alt", "", fFallback)
	f.SetMargins(left, top, right)
	f.SetAutoPageBreak(false, bottom)
	f.SetTitle(d.Title, true)
	f.SetAuthor(d.Author+", "+d.Unit, true)
	f.SetCreator(d.Org, true)
	f.AliasNbPages("{pages}")
	p := &printer{Fpdf: f, src: []byte(d.Content), files: d.Files, images: map[string]*fpdf.ImageInfoType{}, marks: map[string]int{}, depth: -1}
	pw, ph := f.GetPageSize()
	width := pw - left - right

	// Авторство повторяется на каждой странице: отдельный лист остаётся подписанным.
	f.SetFooterFunc(func() {
		f.SetDrawColor(210, 214, 220)
		f.SetLineWidth(0.2)
		f.Line(left, ph-15, pw-right, ph-15)
		f.SetTextColor(110, 118, 129)
		f.SetFont("main", "", 8)
		pages := fmt.Sprintf("%d / {pages}", f.PageNo())
		f.SetXY(left, ph-13.5)
		f.CellFormat(width-25, 4, p.fit("Автор: "+clean(d.Author)+"  ·  "+clean(d.Unit), width-27), "", 0, "L", false, 0, "")
		f.CellFormat(25, 4, pages, "", 0, "R", false, 0, "")
		f.SetXY(left, ph-9.5)
		f.CellFormat(width, 4, p.fit(clean(d.Org+"  ·  "+d.Title), width-2), "", 0, "L", false, 0, d.URL)
		if d.Stamp != "" {
			f.SetTextColor(232, 200, 200)
			f.SetFont("main", "B", 46)
			f.TransformBegin()
			f.TransformRotate(35, pw/2, ph/2)
			tw := f.GetStringWidth(d.Stamp)
			f.Text(pw/2-tw/2, ph/2, d.Stamp)
			f.TransformEnd()
		}
	})
	f.AddPage()

	f.SetXY(left, top)
	p.lines([]run{{text: d.Title, st: style{bold: true, size: 20, rgb: ink}}}, left, width, "L")
	f.Ln(2)
	p.header(d, width)
	f.Ln(4)

	files := md.Files{}
	for name := range d.Files {
		files[name] = name
	}
	root := md.Parse(p.src, files)
	p.blocks(root, left, width, base())
	if err := f.Error(); err != nil {
		return err
	}
	return f.Output(w)
}

var ink = [3]int{31, 35, 40}
var muted = [3]int{95, 103, 115}

func base() style { return style{size: body, rgb: ink} }

func (p *printer) header(d Doc, width float64) {
	rows := append([]string{"Автор: " + d.Author, "Подразделение: " + d.Unit}, d.Meta...)
	st := style{size: 9, rgb: muted}
	y := p.GetY()
	p.SetFillColor(48, 110, 232)
	start := y + 1
	p.SetXY(left, start)
	for i, r := range rows {
		s := st
		if i < 2 {
			s.rgb, s.bold = ink, true
		}
		p.lines([]run{{text: r, st: s}}, left+4, width-4, "L")
	}
	if p.GetY() > start {
		p.Rect(left, start, 0.9, p.GetY()-start, "F")
	}
	p.Ln(1)
}

func (p *printer) fit(s string, w float64) string {
	r := []rune(s)
	if p.GetStringWidth(s) <= w {
		return s
	}
	for len(r) > 1 && p.GetStringWidth(string(r)+"…") > w {
		r = r[:len(r)-1]
	}
	return string(r) + "…"
}

// clean убирает символы вне основной плоскости (эмодзи): шрифтов для них нет, а библиотека на них ломается.
func clean(s string) string {
	return strings.Map(func(r rune) rune {
		if r > 0xFFFF || r == 0xFE0F || r == 0x200D {
			return -1
		}
		if r == '\t' || r == 0xA0 {
			return ' '
		}
		return r
	}, s)
}

func (p *printer) use(s style, alt bool) {
	fam, st := "main", ""
	if s.bold {
		st += "B"
	}
	if s.italic {
		st += "I"
	}
	if s.mono {
		fam, st = "mono", ""
	}
	if alt {
		fam, st = "alt", ""
	}
	p.SetFont(fam, st, s.size)
	p.SetTextColor(s.rgb[0], s.rgb[1], s.rgb[2])
}

type piece struct {
	text string
	st   style
	alt  bool // нет в основном шрифте, печатаем запасным
	w    float64
	sp   bool
}

// split режет текст на слова и пробелы, а внутри слова — по шрифтам.
func (p *printer) split(r run) [][]piece {
	mainF, altF := glyphs()
	var words [][]piece
	var word []piece
	flush := func() {
		if len(word) > 0 {
			words = append(words, word)
			word = nil
		}
	}
	for _, ch := range clean(r.text) {
		if ch == ' ' || ch == '\n' {
			flush()
			words = append(words, []piece{{text: " ", st: r.st, sp: true}})
			continue
		}
		alt := !r.st.mono && !has(mainF, ch) && has(altF, ch)
		if n := len(word); n > 0 && word[n-1].alt == alt {
			word[n-1].text += string(ch)
		} else {
			word = append(word, piece{text: string(ch), st: r.st, alt: alt})
		}
	}
	flush()
	for _, w := range words {
		for i := range w {
			p.use(w[i].st, w[i].alt)
			w[i].w = p.GetStringWidth(w[i].text)
		}
	}
	return words
}

type line struct {
	parts []piece
	w, h  float64
}

func (p *printer) wrap(runs []run, width float64) []line {
	var out []line
	cur := line{}
	minH := body * lineK
	if len(runs) > 0 && runs[0].st.size > 0 {
		minH = runs[0].st.size * lineK
	}
	push := func() {
		for len(cur.parts) > 0 && cur.parts[len(cur.parts)-1].sp {
			cur.w -= cur.parts[len(cur.parts)-1].w
			cur.parts = cur.parts[:len(cur.parts)-1]
		}
		if cur.h == 0 {
			cur.h = minH
		}
		out = append(out, cur)
		cur = line{}
	}
	add := func(w []piece) {
		for _, x := range w {
			cur.parts = append(cur.parts, x)
			cur.w += x.w
			cur.h = max(cur.h, x.st.size*lineK)
		}
	}
	// Слова склеиваются через границы стилей: «**жир**ный» не рвётся посередине.
	var pending []piece
	pw := 0.0
	commit := func() {
		if len(pending) == 0 {
			return
		}
		if cur.w+pw > width && len(cur.parts) > 0 {
			push()
		}
		if pw > width { // слово длиннее строки режем по буквам
			for _, x := range pending {
				p.use(x.st, x.alt)
				buf := ""
				bw := 0.0
				for _, ch := range x.text {
					cw := p.GetStringWidth(string(ch))
					if cur.w+bw+cw > width && (buf != "" || len(cur.parts) > 0) {
						if buf != "" {
							add([]piece{{text: buf, st: x.st, alt: x.alt, w: bw}})
						}
						push()
						buf, bw = "", 0
					}
					buf += string(ch)
					bw += cw
				}
				add([]piece{{text: buf, st: x.st, alt: x.alt, w: bw}})
			}
		} else {
			add(pending)
		}
		pending, pw = nil, 0
	}
	for _, r := range runs {
		if r.br {
			commit()
			push()
			continue
		}
		for _, w := range p.split(r) {
			if w[0].sp {
				commit()
				if len(cur.parts) > 0 {
					add(w)
				}
				continue
			}
			for _, x := range w {
				pending = append(pending, x)
				pw += x.w
			}
		}
	}
	commit()
	if len(cur.parts) > 0 || len(out) == 0 {
		push()
	}
	return out
}

func (p *printer) room(h float64) bool {
	_, ph := p.GetPageSize()
	return p.GetY()+h <= ph-bottom
}

func (p *printer) need(h float64) {
	if !p.room(h) && p.GetY() > top+1 {
		p.AddPage()
		p.SetY(top)
	}
}

func (p *printer) drawLine(l line, x, width float64, align string) {
	y := p.GetY()
	switch align {
	case "C":
		x += (width - l.w) / 2
	case "R":
		x += width - l.w
	}
	base := y + l.h*0.74
	for _, s := range l.parts {
		p.use(s.st, s.alt)
		if s.st.mono && !s.sp {
			p.SetFillColor(240, 242, 245)
			p.Rect(x-0.2, y+l.h*0.08, s.w+0.4, l.h*0.86, "F")
		}
		p.Text(x, base, s.text)
		if s.st.link != "" {
			p.SetDrawColor(s.st.rgb[0], s.st.rgb[1], s.st.rgb[2])
			p.SetLineWidth(0.12)
			p.Line(x, base+0.6, x+s.w, base+0.6)
			if id, ok := strings.CutPrefix(s.st.link, "#"); ok {
				p.Link(x, y, s.w, l.h, p.mark(id))
			} else {
				p.LinkString(x, y, s.w, l.h, s.st.link)
			}
		}
		if s.st.strike {
			p.SetDrawColor(s.st.rgb[0], s.st.rgb[1], s.st.rgb[2])
			p.SetLineWidth(0.2)
			p.Line(x, base-s.st.size*0.1, x+s.w, base-s.st.size*0.1)
		}
		x += s.w
	}
	p.SetXY(left, y+l.h)
}

func (p *printer) mark(id string) int {
	if n, ok := p.marks[id]; ok {
		return n
	}
	p.marks[id] = p.AddLink()
	return p.marks[id]
}

func (p *printer) lines(runs []run, x, width float64, align string) {
	for _, l := range p.wrap(runs, width) {
		p.need(l.h)
		p.drawLine(l, x, width, align)
	}
}

// inline превращает содержимое абзаца в последовательность фрагментов.
func (p *printer) inline(n ast.Node, st style) []run {
	var out []run
	for c := n.FirstChild(); c != nil; c = c.NextSibling() {
		switch t := c.(type) {
		case *ast.Text:
			out = append(out, run{text: string(util.UnescapePunctuations(util.ResolveNumericReferences(util.ResolveEntityNames(t.Segment.Value(p.src))))), st: st})
			if t.HardLineBreak() {
				out = append(out, run{br: true, st: st})
			} else if t.SoftLineBreak() {
				out = append(out, run{text: " ", st: st})
			}
		case *ast.String:
			out = append(out, run{text: string(t.Value), st: st})
		case *ast.CodeSpan:
			s := st
			s.mono, s.size = true, st.size*0.9
			var b strings.Builder
			for x := t.FirstChild(); x != nil; x = x.NextSibling() {
				if tx, ok := x.(*ast.Text); ok {
					b.Write(tx.Segment.Value(p.src))
				}
			}
			out = append(out, run{text: strings.ReplaceAll(b.String(), "\n", " "), st: s})
		case *ast.Emphasis:
			s := st
			if t.Level == 2 {
				s.bold = true
			} else {
				s.italic = true
			}
			out = append(out, p.inline(t, s)...)
		case *east.Strikethrough:
			s := st
			s.strike = true
			out = append(out, p.inline(t, s)...)
		case *ast.Link:
			s := st
			s.link, s.rgb = safeLink(string(t.Destination)), [3]int{30, 90, 200}
			if s.link == "" {
				s = st
			}
			out = append(out, p.inline(t, s)...)
		case *ast.AutoLink:
			s := st
			s.link, s.rgb = safeLink(string(t.URL(p.src))), [3]int{30, 90, 200}
			out = append(out, run{text: string(t.Label(p.src)), st: s})
		case *ast.Image:
			out = append(out, run{img: t, st: st})
		case *east.TaskCheckBox:
			mark := "☐ "
			if t.IsChecked {
				mark = "☑ "
			}
			out = append(out, run{text: mark, st: st})
		case *east.FootnoteLink:
			s := st
			s.size *= 0.75
			out = append(out, run{text: "[" + strconv.Itoa(t.Index) + "]", st: s})
		case *east.FootnoteBacklink, *ast.RawHTML:
		default:
			out = append(out, p.inline(c, st)...)
		}
	}
	return out
}

func safeLink(s string) string {
	for _, pre := range []string{"http://", "https://", "mailto:", "tel:", "#"} {
		if strings.HasPrefix(strings.ToLower(s), pre) {
			return s
		}
	}
	return "" // ссылки на файлы и страницы вики вне системы не работают
}

func (p *printer) paragraph(n ast.Node, x, width float64, st style) {
	var buf []run
	flush := func() {
		for _, r := range buf {
			if r.br || strings.TrimSpace(r.text) != "" {
				p.lines(buf, x, width, "L")
				break
			}
		}
		buf = nil
	}
	for _, r := range p.inline(n, st) {
		if r.img != nil {
			flush()
			p.image(r.img, x, width)
			continue
		}
		buf = append(buf, r)
	}
	flush()
}

func (p *printer) blocks(n ast.Node, x, width float64, st style) {
	for c := n.FirstChild(); c != nil; c = c.NextSibling() {
		p.block(c, x, width, st)
	}
}

func (p *printer) block(n ast.Node, x, width float64, st style) {
	const gap = 2.4
	switch t := n.(type) {
	case *ast.Heading:
		s := st
		s.bold = true
		s.size = []float64{17, 14.5, 12.5, 11.5, 11, 10.5}[t.Level-1]
		p.Ln(1.6)
		p.need(s.size*lineK + 14) // заголовок не остаётся внизу страницы без текста
		if id, ok := t.AttributeString("id"); ok {
			if b, ok := id.([]byte); ok {
				p.SetLink(p.mark(string(b)), p.GetY(), p.PageNo())
			}
		}
		p.depth = min(t.Level-1, p.depth+1) // оглавление не терпит пропуска уровней
		p.Bookmark(clean(md.InlineText(t, p.src)), p.depth, p.GetY())
		p.paragraph(t, x, width, s)
		p.Ln(1.4)
	case *ast.Paragraph:
		p.paragraph(t, x, width, st)
		p.Ln(gap)
	case *ast.TextBlock:
		p.paragraph(t, x, width, st)
		p.Ln(0.8)
	case *ast.ThematicBreak:
		p.need(6)
		p.SetDrawColor(210, 214, 220)
		p.SetLineWidth(0.3)
		p.Line(x, p.GetY()+2, x+width, p.GetY()+2)
		p.Ln(5)
	case *ast.Blockquote:
		page, y := p.PageNo(), p.GetY()
		s := st
		s.rgb = muted
		p.blocks(t, x+5, width-5, s)
		p.bar(page, y, x+1, [3]int{190, 197, 207})
	case *ast.List:
		p.list(t, x, width, st)
	case *ast.FencedCodeBlock:
		p.code(string(t.Lines().Value(p.src)), string(t.Language(p.src)), x, width)
	case *ast.CodeBlock:
		p.code(string(t.Lines().Value(p.src)), "", x, width)
	case *east.Table:
		p.table(t, x, width, st)
	case *ast.HTMLBlock:
	case *east.FootnoteList:
		p.SetDrawColor(210, 214, 220)
		p.Line(x, p.GetY()+1, x+40, p.GetY()+1)
		p.Ln(3)
		s := st
		s.size = 9
		for c := t.FirstChild(); c != nil; c = c.NextSibling() {
			if fn, ok := c.(*east.Footnote); ok {
				p.item(fn, strconv.Itoa(fn.Index)+".", x, width, s)
			}
		}
	case *east.DefinitionTerm:
		s := st
		s.bold = true
		p.paragraph(t, x, width, s)
	case *east.DefinitionDescription:
		p.blocks(t, x+6, width-6, st)
		p.Ln(1)
	default:
		p.blocks(n, x, width, st)
	}
}

// bar рисует вертикальную черту цитаты, в том числе через границу страниц.
func (p *printer) bar(page int, y, x float64, rgb [3]int) {
	end, ey := p.PageNo(), p.GetY()-2
	_, ph := p.GetPageSize()
	for i := page; i <= end; i++ {
		a, b := top, ph-bottom
		if i == page {
			a = y
		}
		if i == end {
			b = ey
		}
		if b > a {
			p.SetPage(i)
			p.SetFillColor(rgb[0], rgb[1], rgb[2])
			p.Rect(x, a, 0.8, b-a, "F")
		}
	}
	p.SetPage(end)
	p.SetXY(left, ey+2)
}

func (p *printer) list(t *ast.List, x, width float64, st style) {
	i := t.Start
	if i == 0 {
		i = 1
	}
	for c := t.FirstChild(); c != nil; c = c.NextSibling() {
		label := "•"
		if t.IsOrdered() {
			label = strconv.Itoa(i) + "."
			i++
		}
		p.item(c, label, x, width, st)
	}
	p.Ln(1.4)
}

func (p *printer) item(n ast.Node, label string, x, width float64, st style) {
	h := st.size * lineK
	p.need(h)
	y := p.GetY()
	p.use(st, false)
	lw := max(6, p.GetStringWidth(label)+2)
	p.Text(x+1, y+h*0.74, label)
	p.SetXY(left, y)
	p.blocks(n, x+lw, width-lw, st)
}

func (p *printer) code(s, lang string, x, width float64) {
	st := style{mono: true, size: 8.5, rgb: ink}
	if lang == "mermaid" {
		p.lines([]run{{text: "Схема в формате Mermaid (графический вид доступен в вики):", st: style{italic: true, size: 9, rgb: muted}}}, x, width, "L")
	}
	h := st.size * lineK
	p.need(h + 4)
	pad := func(d float64) {
		p.SetFillColor(246, 247, 249)
		p.Rect(x, p.GetY(), width, d, "F")
		p.SetXY(left, p.GetY()+d)
	}
	pad(1.6)
	p.use(st, false)
	cw := p.GetStringWidth("0")
	cols := max(10, int((width-6)/cw))
	for _, ln := range strings.Split(strings.TrimRight(clean(strings.ReplaceAll(s, "\t", "    ")), "\n"), "\n") {
		r := []rune(ln)
		for first := true; first || len(r) > 0; first = false {
			k := min(cols, len(r))
			p.need(h)
			y := p.GetY()
			p.SetFillColor(246, 247, 249)
			p.Rect(x, y, width, h+0.05, "F")
			p.use(st, false)
			p.Text(x+3, y+h*0.74, string(r[:k]))
			p.SetXY(left, y+h)
			r = r[k:]
		}
	}
	if p.room(1.6) {
		pad(1.6)
	}
	p.Ln(3)
}

func (p *printer) table(t *east.Table, x, width float64, st style) {
	st.size = 9
	type cell struct {
		runs  []run
		align string
	}
	var rows [][]cell
	cols := 0
	for r := t.FirstChild(); r != nil; r = r.NextSibling() {
		var row []cell
		_, head := r.(*east.TableHeader)
		for c := r.FirstChild(); c != nil; c = c.NextSibling() {
			s := st
			s.bold = head
			al := "L"
			if tc, ok := c.(*east.TableCell); ok {
				switch tc.Alignment {
				case east.AlignCenter:
					al = "C"
				case east.AlignRight:
					al = "R"
				}
			}
			var runs []run
			for _, x := range p.inline(c, s) {
				if x.img != nil {
					x = run{text: "[" + orText(md.InlineText(x.img, p.src), "рисунок") + "]", st: s}
				}
				runs = append(runs, x)
			}
			row = append(row, cell{runs, al})
		}
		cols = max(cols, len(row))
		rows = append(rows, row)
	}
	if cols == 0 {
		return
	}
	// Ширины: каждой колонке не меньше самого длинного слова, остаток делим по объёму текста.
	const pad = 1.6
	minW, natW := make([]float64, cols), make([]float64, cols)
	for _, row := range rows {
		for i, c := range row {
			total := 0.0
			for _, r := range c.runs {
				for _, w := range p.split(r) {
					ww := 0.0
					for _, x := range w {
						ww += x.w
					}
					minW[i] = max(minW[i], ww+2*pad+0.2)
					total += ww
				}
			}
			natW[i] = max(natW[i], total+2*pad+0.2)
		}
	}
	sum := func(a []float64) (s float64) {
		for _, v := range a {
			s += v
		}
		return
	}
	ws := make([]float64, cols)
	switch nat, mn := sum(natW), sum(minW); {
	case nat <= width:
		copy(ws, natW)
	case mn >= width:
		for i := range ws {
			ws[i] = minW[i] * width / mn
		}
	default:
		for i := range ws {
			ws[i] = minW[i] + (natW[i]-minW[i])*(width-mn)/(nat-mn)
		}
	}
	draw := func(row []cell, head bool, stripe bool) {
		cells := make([][]line, cols)
		h := 0.0
		for i := range cells {
			if i < len(row) {
				cells[i] = p.wrap(row[i].runs, ws[i]-2*pad)
			}
			ch := 0.0
			for _, l := range cells[i] {
				ch += l.h
			}
			h = max(h, ch)
		}
		h += 2 * pad
		// Очень высокая строка печатается частями на нескольких страницах.
		for {
			_, ph := p.GetPageSize()
			avail := ph - bottom - p.GetY()
			if h > avail && (h <= ph-bottom-top || avail < 25) {
				p.AddPage()
				p.SetY(top)
				avail = ph - bottom - top
			}
			part := min(h, avail)
			y, cx := p.GetY(), x
			for i := range cells {
				if head {
					p.SetFillColor(238, 241, 245)
				} else if stripe {
					p.SetFillColor(250, 251, 252)
				} else {
					p.SetFillColor(255, 255, 255)
				}
				p.SetDrawColor(205, 210, 217)
				p.SetLineWidth(0.15)
				p.Rect(cx, y, ws[i], part, "FD")
				p.SetXY(left, y+pad)
				used, k := 0.0, 0
				for ; k < len(cells[i]) && used+cells[i][k].h <= part-2*pad+0.01; k++ {
					p.drawLine(cells[i][k], cx+pad, ws[i]-2*pad, row[i].align)
					used += cells[i][k].h
				}
				cells[i] = cells[i][k:]
				cx += ws[i]
			}
			p.SetXY(left, y+part)
			h = 0
			for i := range cells {
				ch := 0.0
				for _, l := range cells[i] {
					ch += l.h
				}
				if ch > 0 {
					h = max(h, ch+2*pad)
				}
			}
			if h == 0 {
				return
			}
		}
	}
	for i, row := range rows {
		page := p.PageNo()
		if i > 0 && !p.room(9) {
			p.AddPage()
			p.SetY(top)
		}
		if i > 0 && p.PageNo() != page {
			draw(rows[0], true, false) // шапка повторяется на новой странице
		}
		draw(row, i == 0, i%2 == 0)
	}
	p.Ln(4)
}

func orText(s, def string) string {
	if strings.TrimSpace(s) == "" {
		return def
	}
	return s
}

const maxPixels = 40_000_000

// load приводит картинку к виду, который понимает библиотека: JPEG или PNG без прозрачности.
func (p *printer) load(name string) *fpdf.ImageInfoType {
	if i, ok := p.images[name]; ok {
		return i
	}
	p.images[name] = nil
	raw, err := os.ReadFile(p.files[name])
	if err != nil {
		return nil
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || cfg.Width*cfg.Height > maxPixels || cfg.Width == 0 || cfg.Height == 0 {
		return nil
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil
	}
	flat := image.NewRGBA(image.Rect(0, 0, cfg.Width, cfg.Height))
	draw.Draw(flat, flat.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
	draw.Draw(flat, flat.Bounds(), img, img.Bounds().Min, draw.Over)
	var buf bytes.Buffer
	kind := "PNG"
	if format == "jpeg" {
		kind = "JPG"
		err = jpeg.Encode(&buf, flat, &jpeg.Options{Quality: 88})
	} else {
		err = png.Encode(&buf, flat)
	}
	if err != nil {
		return nil
	}
	p.images[name] = p.RegisterImageOptionsReader("img:"+name, fpdf.ImageOptions{ImageType: kind}, &buf)
	return p.images[name]
}

func (p *printer) image(n *ast.Image, x, width float64) {
	name := ""
	if v, ok := n.AttributeString("data-file"); ok {
		b, _ := v.([]byte)
		name = string(b)
	}
	alt := md.InlineText(n, p.src)
	info := p.load(name)
	if info == nil {
		p.lines([]run{{text: "[Рисунок: " + orText(alt, orText(name, string(n.Destination))) + "]", st: style{italic: true, size: 9.5, rgb: muted}}}, x, width, "L")
		return
	}
	pxW, pxH := info.Width()*72/25.4, info.Height()*72/25.4 // библиотека считает 72 точки на дюйм
	w := pxW * 25.4 / 96
	if v, ok := n.AttributeString("width"); ok {
		b, _ := v.([]byte)
		if s, pct := strings.CutSuffix(string(b), "%"); pct {
			k, _ := strconv.ParseFloat(s, 64)
			w = width * min(k, 100) / 100
		} else if k, err := strconv.ParseFloat(string(b), 64); err == nil {
			w = k * 25.4 / 96
		}
	}
	w = max(5, min(w, width))
	h := w * pxH / pxW
	_, ph := p.GetPageSize()
	if limit := ph - top - bottom - 2; h > limit {
		w, h = w*limit/h, limit
	}
	p.need(h)
	y := p.GetY()
	p.ImageOptions("img:"+name, x, y, w, h, false, fpdf.ImageOptions{}, 0, "")
	p.SetXY(left, y+h+1.5)
}

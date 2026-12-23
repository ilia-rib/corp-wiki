// Package md разбирает Markdown один раз для трёх потребителей: веб-страницы, PDF и поиска.
package md

import (
	"bytes"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode"

	chromahtml "github.com/alecthomas/chroma/v2/formatters/html"
	"github.com/microcosm-cc/bluemonday"
	"github.com/yuin/goldmark"
	highlighting "github.com/yuin/goldmark-highlighting/v2"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	east "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

// Files сопоставляет имя вложения и ссылку на него: ![схема](схема.png), как в YouTrack.
type Files map[string]string

type Heading struct {
	Level int    `json:"level"`
	ID    string `json:"id"`
	Text  string `json:"text"`
}

type Result struct {
	HTML string    `json:"html"`
	TOC  []Heading `json:"toc"`
}

var filesKey = parser.NewContextKey()

var engine = goldmark.New(
	goldmark.WithExtensions(
		extension.GFM, extension.Footnote, extension.DefinitionList,
		highlighting.NewHighlighting(highlighting.WithFormatOptions(chromahtml.WithClasses(true))),
	),
	goldmark.WithParserOptions(
		parser.WithAutoHeadingID(),
		parser.WithASTTransformers(util.Prioritized(transformer{}, 100)),
	),
)

var policy = func() *bluemonday.Policy {
	p := bluemonday.UGCPolicy()
	p.AllowAttrs("class").Matching(regexp.MustCompile(`^[\w\- ]{1,80}$`)).OnElements("pre", "code", "span", "div", "a", "li", "ul", "sup", "hr", "section")
	p.AllowAttrs("id").Matching(regexp.MustCompile(`^[\p{L}\p{N}_:\-]{1,200}$`)).OnElements("h1", "h2", "h3", "h4", "h5", "h6", "li", "sup")
	p.AllowAttrs("type").Matching(regexp.MustCompile(`^checkbox$`)).OnElements("input")
	p.AllowAttrs("checked", "disabled").OnElements("input")
	p.AllowAttrs("width").Matching(regexp.MustCompile(`^\d{1,4}%?$`)).OnElements("img")
	p.AllowAttrs("style").OnElements("td", "th")
	p.AllowStyles("text-align").MatchingEnum("left", "right", "center").OnElements("td", "th")
	p.AllowRelativeURLs(true)
	p.RequireNoFollowOnLinks(false)
	p.AllowURLSchemes("http", "https", "mailto", "tel", "ftp")
	return p
}()

func context(files Files) parser.Context {
	ctx := parser.NewContext(parser.WithIDs(&slugs{used: map[string]int{}}))
	ctx.Set(filesKey, files)
	return ctx
}

// Parse возвращает дерево документа (для PDF).
func Parse(src []byte, files Files) ast.Node {
	return engine.Parser().Parse(text.NewReader(src), parser.WithContext(context(files)))
}

func Render(src []byte, files Files) (Result, error) {
	doc := Parse(src, files)
	res := Result{TOC: []Heading{}}
	_ = ast.Walk(doc, func(n ast.Node, in bool) (ast.WalkStatus, error) {
		if h, ok := n.(*ast.Heading); ok && in {
			id, _ := h.AttributeString("id")
			b, _ := id.([]byte)
			res.TOC = append(res.TOC, Heading{h.Level, string(b), InlineText(h, src)})
			return ast.WalkSkipChildren, nil
		}
		return ast.WalkContinue, nil
	})
	var buf bytes.Buffer
	if err := engine.Renderer().Render(&buf, src, doc); err != nil {
		return res, err
	}
	res.HTML = policy.Sanitize(buf.String())
	return res, nil
}

// InlineText собирает видимый текст узла без разметки.
func InlineText(n ast.Node, src []byte) string {
	var b strings.Builder
	_ = ast.Walk(n, func(c ast.Node, in bool) (ast.WalkStatus, error) {
		if !in {
			return ast.WalkContinue, nil
		}
		switch t := c.(type) {
		case *ast.Text:
			b.Write(util.UnescapePunctuations(t.Segment.Value(src)))
			if t.SoftLineBreak() || t.HardLineBreak() {
				b.WriteByte(' ')
			}
		case *ast.String:
			b.Write(t.Value)
		case *ast.AutoLink:
			b.Write(t.Label(src))
		}
		return ast.WalkContinue, nil
	})
	return b.String()
}

// Plain — текст статьи для поиска и сниппетов.
func Plain(src []byte) string {
	var b strings.Builder
	_ = ast.Walk(Parse(src, nil), func(n ast.Node, in bool) (ast.WalkStatus, error) {
		if !in {
			return ast.WalkContinue, nil
		}
		switch t := n.(type) {
		case *ast.FencedCodeBlock:
			b.Write(t.Lines().Value(src))
			return ast.WalkSkipChildren, nil
		case *ast.CodeBlock:
			b.Write(t.Lines().Value(src))
			return ast.WalkSkipChildren, nil
		case *ast.Paragraph, *ast.TextBlock, *ast.Heading, *east.TableCell:
			b.WriteString(InlineText(n, src))
			b.WriteByte('\n')
			return ast.WalkSkipChildren, nil
		}
		return ast.WalkContinue, nil
	})
	return b.String()
}

type transformer struct{}

var widthAttr = regexp.MustCompile(`^\{\s*width\s*=\s*"?(\d{1,4}(?:%|px)?)"?\s*\}`)

func (transformer) Transform(doc *ast.Document, reader text.Reader, pc parser.Context) {
	files, _ := pc.Get(filesKey).(Files)
	src := reader.Source()
	var external []*ast.Image
	_ = ast.Walk(doc, func(n ast.Node, in bool) (ast.WalkStatus, error) {
		if !in {
			return ast.WalkContinue, nil
		}
		switch t := n.(type) {
		case *ast.Image:
			if u, name, ok := lookup(files, t.Destination); ok {
				t.Destination = []byte(u)
				t.SetAttributeString("data-file", []byte(name))
			} else if !local(t.Destination) {
				external = append(external, t)
			}
			// ![](схема.png){width=60%}
			if next, ok := t.NextSibling().(*ast.Text); ok {
				if m := widthAttr.FindSubmatchIndex(next.Segment.Value(src)); m != nil {
					w := next.Segment.Value(src)[m[2]:m[3]]
					t.SetAttributeString("width", bytes.TrimSuffix(bytes.Clone(w), []byte("px")))
					next.Segment = next.Segment.WithStart(next.Segment.Start + m[1])
				}
			}
		case *ast.Link:
			if u, _, ok := lookup(files, t.Destination); ok {
				t.Destination = []byte(u)
			}
		}
		return ast.WalkContinue, nil
	})
	// Внешние картинки превращаем в ссылки: загрузка с чужого сервера выдаёт факт чтения
	// и не работает в закрытой сети.
	for _, img := range external {
		link := ast.NewLink()
		link.Destination = img.Destination
		label := InlineText(img, src)
		if label == "" {
			label = string(img.Destination)
		}
		link.AppendChild(link, ast.NewString([]byte("🖼 "+label)))
		img.Parent().ReplaceChild(img.Parent(), img, link)
	}
}

func local(dest []byte) bool {
	return bytes.HasPrefix(dest, []byte("/")) && !bytes.HasPrefix(dest, []byte("//"))
}

func lookup(files Files, dest []byte) (string, string, bool) {
	name := string(dest)
	if u, ok := files[name]; ok {
		return u, name, true
	}
	if un, err := url.PathUnescape(name); err == nil {
		if u, ok := files[un]; ok {
			return u, un, true
		}
	}
	return "", "", false
}

// slugs строит якоря заголовков с сохранением кириллицы.
type slugs struct{ used map[string]int }

func (s *slugs) Generate(value []byte, _ ast.NodeKind) []byte {
	var b strings.Builder
	for _, r := range strings.ToLower(string(value)) {
		switch {
		case unicode.IsLetter(r), unicode.IsDigit(r):
			b.WriteRune(r)
		case r == ' ' || r == '-' || r == '_':
			b.WriteByte('-')
		}
	}
	id := strings.Trim(b.String(), "-")
	if id == "" {
		id = "section"
	}
	if r := []rune(id); len(r) > 80 {
		id = string(r[:80])
	}
	n := s.used[id]
	s.used[id]++
	if n > 0 {
		id += "-" + strconv.Itoa(n)
	}
	return []byte(id)
}

func (s *slugs) Put(value []byte) { s.used[string(value)]++ }

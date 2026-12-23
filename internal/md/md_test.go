package md

import (
	"strings"
	"testing"
)

func render(t *testing.T, s string, f Files) string {
	t.Helper()
	r, err := Render([]byte(s), f)
	if err != nil {
		t.Fatal(err)
	}
	return r.HTML
}

func TestXSS(t *testing.T) {
	for _, s := range []string{
		`<script>alert(1)</script>`, `[x](javascript:alert(1))`, `<img src=x onerror=alert(1)>`,
		`![x](javascript:alert(1))`, "[x](data:text/html;base64,PHNjcmlwdD4=)", `[x](vbscript:msgbox)`,
		"```\"><script>alert(1)</script>\nx\n```", `<a href="jav&#x09;ascript:alert(1)">x</a>`,
	} {
		h := strings.ToLower(render(t, s, nil))
		for _, bad := range []string{"<script", "href=\"javascript", "onerror=", "href=\"data:", "href=\"vbscript", "src=\"javascript"} {
			if strings.Contains(h, bad) {
				t.Errorf("%q → %q", s, h)
			}
		}
	}
}

func TestAttachmentsAndWidth(t *testing.T) {
	h := render(t, "![Схема](схема сети.png){width=60%}\n\n![С](<схема сети.png>){width=60%} хвост\n\n[док](план.pdf)\n\n![ext](https://evil.example/p.png)",
		Files{"схема сети.png": "/api/attachments/5/x.png", "план.pdf": "/api/attachments/6/p.pdf"})
	for _, want := range []string{`src="/api/attachments/5/x.png"`, `width="60%"`, `href="/api/attachments/6/p.pdf"`, " хвост", `href="https://evil.example/p.png"`} {
		if !strings.Contains(h, want) {
			t.Errorf("нет %s в %s", want, h)
		}
	}
	if strings.Contains(h, `src="https://evil`) {
		t.Error("внешняя картинка не должна загружаться")
	}
}

func TestStructure(t *testing.T) {
	r, _ := Render([]byte("# Общие положения\n## Срок\n## Срок\n\n- [x] да\n\n|a|b|\n|-|:-:|\n|1|2|\n\n```go\nfunc x(){}\n```\n\n```mermaid\ngraph TD;A-->B\n```"), nil)
	if len(r.TOC) != 3 || r.TOC[0].ID != "общие-положения" || r.TOC[2].ID != "срок-1" {
		t.Errorf("%+v", r.TOC)
	}
	for _, want := range []string{`id="общие-положения"`, "checkbox", "text-align: center", `class="chroma"`, "language-mermaid"} {
		if !strings.Contains(r.HTML, want) {
			t.Errorf("нет %s в %s", want, r.HTML)
		}
	}
}

func TestSearch(t *testing.T) {
	if Stem("регламентами") != Stem("Регламент") {
		t.Error("стеммер")
	}
	s := Snippet("В отделе действуют новые регламенты охраны труда", "регламент", 20)
	if !strings.Contains(s, "\x01регламенты\x02") {
		t.Errorf("%q", s)
	}
}

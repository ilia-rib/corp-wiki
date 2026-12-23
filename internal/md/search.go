package md

import (
	"slices"
	"strings"
	"unicode"

	"github.com/kljensen/snowball/english"
	"github.com/kljensen/snowball/russian"
)

type word struct {
	start, end int // байты
	stem       string
}

func Stem(w string) string {
	w = strings.ReplaceAll(strings.ToLower(w), "ё", "е")
	for _, r := range w {
		if unicode.Is(unicode.Cyrillic, r) {
			return russian.Stem(w, false)
		}
		if r > 127 {
			return w
		}
	}
	return english.Stem(w, false)
}

func words(s string) []word {
	var out []word
	start := -1
	for i, r := range s {
		in := unicode.IsLetter(r) || unicode.IsDigit(r)
		if in && start < 0 {
			start = i
		}
		if !in && start >= 0 {
			out = append(out, word{start, i, Stem(s[start:i])})
			start = -1
		}
	}
	if start >= 0 {
		out = append(out, word{start, len(s), Stem(s[start:])})
	}
	return out
}

// Stems готовит текст для индекса: «регламенты», «регламентом» → одна основа.
func Stems(s string) string {
	ws := words(s)
	out := make([]string, len(ws))
	for i, w := range ws {
		out[i] = w.stem
	}
	return strings.Join(out, " ")
}

// Query строит запрос FTS5: все слова обязательны, последнее ищется как начало слова.
func Query(q string) string {
	ws := words(q)
	if len(ws) == 0 {
		return ""
	}
	if len(ws) > 12 {
		ws = ws[:12]
	}
	parts := make([]string, len(ws))
	for i, w := range ws {
		parts[i] = `"` + w.stem + `"*`
	}
	return strings.Join(parts, " AND ")
}

// Matches: все слова запроса начинают какие-то слова названия, формы слов не важны.
func Matches(name, q string) bool {
	have, want := words(name), words(q)
	for _, w := range want {
		if !slices.ContainsFunc(have, func(h word) bool { return strings.HasPrefix(h.stem, w.stem) }) {
			return false
		}
	}
	return len(want) > 0
}

// Snippet вырезает фрагмент вокруг первого совпадения; совпадения обрамлены \x01…\x02.
func Snippet(body, q string, width int) string {
	var stems []string
	for _, w := range words(q) {
		stems = append(stems, w.stem)
	}
	hit := func(w word) bool {
		for _, s := range stems {
			if strings.HasPrefix(w.stem, s) {
				return true
			}
		}
		return false
	}
	ws := words(body)
	from := 0
	for i, w := range ws {
		if hit(w) {
			from = max(0, i-8)
			break
		}
	}
	if len(ws) == 0 {
		return ""
	}
	to := min(len(ws), from+width)
	var b strings.Builder
	if from > 0 {
		b.WriteString("… ")
	}
	pos := ws[from].start
	for _, w := range ws[from:to] {
		b.WriteString(body[pos:w.start])
		if hit(w) {
			b.WriteString("\x01" + body[w.start:w.end] + "\x02")
		} else {
			b.WriteString(body[w.start:w.end])
		}
		pos = w.end
	}
	if to < len(ws) {
		b.WriteString(" …")
	}
	return strings.Join(strings.Fields(b.String()), " ")
}

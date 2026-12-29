package org

import (
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

// CanEditFeedback: обращение правит администратор, а автор, пока оно не завершено.
func (o *Org) CanEditFeedback(u *User, author int64, done bool) bool {
	return u.Role == Admin || u.ID == author && !done
}

// CanDeleteFeedbackComment: свой комментарий или любой, если это администратор.
func (o *Org) CanDeleteFeedbackComment(u *User, author int64) bool {
	return u.Role == Admin || u.ID == author
}

// Mentioned находит людей, упомянутых как «@Фамилия Имя Отчество». Из похожих имён выбирается самое длинное.
func (o *Org) Mentioned(text string) []int64 {
	if !strings.Contains(text, "@") {
		return nil
	}
	byName := map[string][]int64{}
	for _, u := range o.Users {
		if u.Active {
			n := strings.ToLower(u.FullName())
			byName[n] = append(byName[n], u.ID)
		}
	}
	names := make([]string, 0, len(byName))
	for n := range byName {
		names = append(names, n)
	}
	sort.Slice(names, func(i, j int) bool { return len(names[i]) > len(names[j]) })
	word := func(r rune) bool {
		return r != utf8.RuneError && (unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_')
	}
	seen, out, low := map[int64]bool{}, []int64{}, strings.ToLower(text)
	for i := 0; i < len(low); i++ {
		if low[i] != '@' {
			continue
		}
		if r, _ := utf8.DecodeLastRuneInString(low[:i]); word(r) {
			continue // адрес почты
		}
		for _, n := range names {
			rest, ok := strings.CutPrefix(low[i+1:], n)
			if r, _ := utf8.DecodeRuneInString(rest); !ok || word(r) {
				continue
			}
			for _, id := range byName[n] {
				if !seen[id] {
					seen[id] = true
					out = append(out, id)
				}
			}
			break
		}
	}
	return out
}

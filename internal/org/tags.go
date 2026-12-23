package org

import (
	"encoding/json"
	"slices"
	"sort"
	"strings"
)

// MaxTags — сколько тегов можно поставить одной статье.
const MaxTags = 20

// Tag — глобальный тег (Unit=0) или тег подразделения, действующий в нём и во вложенных.
type Tag struct {
	ID   int64
	Unit int64
	Name string
}

func ParseTags(s string) []int64 {
	var ids []int64
	_ = json.Unmarshal([]byte(s), &ids)
	return ids
}

func TagsJSON(ids []int64) string {
	if len(ids) == 0 {
		return "[]"
	}
	b, _ := json.Marshal(ids)
	return string(b)
}

// TagApplies: тег можно ставить статьям этого подразделения.
// После переноса статьи в чужое подразделение прежние местные теги перестают действовать.
func (o *Org) TagApplies(t *Tag, articleUnit int64) bool {
	return t.Unit == 0 || o.Within(articleUnit, t.Unit)
}

// SeesTag: тег подразделения видят его сотрудники (и вложенных) и вышестоящие руководители.
func (o *Org) SeesTag(u *User, t *Tag) bool {
	return t.Unit == 0 || o.Governs(u, t.Unit) || o.Within(u.UnitID, t.Unit)
}

// CanManageTags: глобальные ведёт администратор, теги подразделения — его руководство.
func (o *Org) CanManageTags(u *User, unit int64) bool {
	if unit == 0 {
		return u.Role == Admin
	}
	return o.Units[unit] != nil && o.Governs(u, unit)
}

// VisibleTags: номера тегов статьи, которые действуют и видны пользователю. Сначала глобальные, дальше по алфавиту.
func (o *Org) VisibleTags(u *User, articleUnit int64, ids []int64) []int64 {
	out := []int64{}
	for _, id := range ids {
		if t := o.Tags[id]; t != nil && o.TagApplies(t, articleUnit) && o.SeesTag(u, t) {
			out = append(out, id)
		}
	}
	sort.Slice(out, func(i, j int) bool { return o.tagLess(o.Tags[out[i]], o.Tags[out[j]]) })
	return out
}

func (o *Org) tagLess(a, b *Tag) bool {
	if (a.Unit == 0) != (b.Unit == 0) {
		return a.Unit == 0
	}
	x, y := strings.ToLower(a.Name), strings.ToLower(b.Name)
	if x != y {
		return x < y
	}
	return a.ID < b.ID
}

func (o *Org) TagNames(ids []int64) []string {
	out := []string{}
	for _, id := range ids {
		if t := o.Tags[id]; t != nil {
			out = append(out, t.Name)
		}
	}
	return out
}

// ChooseTags собирает новый набор тегов статьи. Недоступные теги не попадают в него,
// а уже стоящие, но невидимые редактору, сохраняются: он о них не знает и снять не мог.
func (o *Org) ChooseTags(u *User, articleUnit int64, had, want []int64) []int64 {
	out := o.VisibleTags(u, articleUnit, want)
	for _, id := range had {
		if t := o.Tags[id]; t != nil && o.TagApplies(t, articleUnit) && !o.SeesTag(u, t) {
			out = append(out, id)
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}

// SameTag ищет тег с тем же названием там, где они пересеклись бы и сбивали с толку.
func (o *Org) SameTag(name string, unit, except int64) *Tag {
	for _, t := range o.Tags {
		if t.ID != except && strings.EqualFold(t.Name, name) && (t.Unit == 0 || unit == 0 || o.Within(t.Unit, unit) || o.Within(unit, t.Unit)) {
			return t
		}
	}
	return nil
}

// SortedTags: все теги, которые видит пользователь.
func (o *Org) SortedTags(u *User) []*Tag {
	out := []*Tag{}
	for _, t := range o.Tags {
		if o.SeesTag(u, t) {
			out = append(out, t)
		}
	}
	sort.Slice(out, func(i, j int) bool { return o.tagLess(out[i], out[j]) })
	return out
}

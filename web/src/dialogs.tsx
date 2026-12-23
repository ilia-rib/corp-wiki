import { useMemo, useState } from 'react'
import { api, post, type TreeArticle, type Unit } from './api'
import { Button, Field, Modal, useUi } from './ui'
import { go, sectionKey, useApp } from './state'

export interface Place { unit_id: number; section_user_id: number; parent_id: number }

/** Список подразделений с отступами для <select>. */
export function useUnitOptions(allowed: (id: number) => boolean) {
  const { org } = useApp()
  return useMemo(() => {
    const out: { id: number; label: string }[] = []
    const walk = (parent: number, depth: number) => (org.childUnits.get(parent) ?? []).forEach(u => {
      if (allowed(u.id)) out.push({ id: u.id, label: `${'\u2003'.repeat(depth)}${u.name}` })
      walk(u.id, depth + 1)
    })
    walk(0, 0)
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org])
}

export function PlacePicker({ value, onChange, exclude }: { value: Place; onChange: (p: Place) => void; exclude?: number }) {
  const { org, me, governs } = useApp()
  const units = useUnitOptions(id => governs(id) || id === me.unit_id)
  const people = (org.staff.get(value.unit_id) ?? []).filter(p => p.active && (governs(value.unit_id) || p.id === me.id))
  const parents = useMemo(() => {
    const out: { id: number; label: string }[] = []
    const walk = (list: TreeArticle[] | undefined, depth: number) => list?.forEach(a => {
      if (a.id === exclude) return
      out.push({ id: a.id, label: `${'\u2003'.repeat(depth)}${a.title}` })
      walk(org.childArticles.get(`p${a.id}`), depth + 1)
    })
    walk(org.childArticles.get(sectionKey(value.unit_id, value.section_user_id, 0)), 0)
    return out
  }, [org, value.unit_id, value.section_user_id, exclude])
  return <>
    <Field label="Подразделение"><select value={value.unit_id} onChange={e => onChange({ unit_id: +e.target.value, section_user_id: 0, parent_id: 0 })}>
      {!value.unit_id && <option value={0}>Выберите…</option>}{units.map(u => <option key={u.id} value={u.id}>{u.label}</option>)}</select></Field>
    <Field label="Раздел"><select value={value.section_user_id} onChange={e => onChange({ ...value, section_user_id: +e.target.value, parent_id: 0 })}>
      <option value={0}>Общий раздел подразделения</option>{people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
    <Field label="Внутри статьи"><select value={value.parent_id} onChange={e => onChange({ ...value, parent_id: +e.target.value })}>
      <option value={0}>Нет, на верхнем уровне раздела</option>{parents.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</select></Field>
  </>
}

export function NewArticleDialog({ place, onClose }: { place: Place; onClose: () => void }) {
  const { reload } = useApp()
  const ui = useUi()
  const [title, setTitle] = useState('')
  const [p, setP] = useState(place)
  const [busy, setBusy] = useState(false)
  const create = async () => {
    setBusy(true)
    const ok = await ui.run(async () => {
      const { id } = await post<{ id: number }>('/api/articles', { ...p, title })
      await reload()
      onClose()
      await go(`/a/${id}/edit`)
    })
    if (!ok) setBusy(false)
  }
  return <Modal title="Новая статья" onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button kind="primary" disabled={!title.trim() || !p.unit_id || busy} onClick={() => void create()}>Создать</Button></>}>
    <Field label="Заголовок"><input autoFocus value={title} maxLength={200} onChange={e => setTitle(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && title.trim() && p.unit_id && !busy) void create() }} /></Field>
    <PlacePicker value={p} onChange={setP} />
  </Modal>
}

export function MoveDialog({ id, onClose, onDone }: { id: number; onClose: () => void; onDone?: () => void }) {
  const { org, reload } = useApp()
  const ui = useUi()
  const a = org.articles.get(id)
  const [p, setP] = useState<Place>({ unit_id: a?.unit_id ?? 0, section_user_id: a?.section_user_id ?? 0, parent_id: a?.parent_id ?? 0 })
  const [before, setBefore] = useState(0)
  const siblings = (org.childArticles.get(sectionKey(p.unit_id, p.section_user_id, p.parent_id)) ?? []).filter(x => x.id !== id)
  // Местные теги прежнего подразделения в новом не действуют: предупредим до переноса.
  const lost = useMemo(() => {
    const ids = new Set<number>()
    const walk = (x: TreeArticle) => { x.tags.forEach(t => { const u = org.tags.get(t)?.unit_id; if (u && p.unit_id && !org.within(p.unit_id, u)) ids.add(t) }); org.childArticles.get(`p${x.id}`)?.forEach(walk) }
    if (a) walk(a)
    return [...ids].map(t => `«${org.tags.get(t)!.name}»`).join(', ')
  }, [a, org, p.unit_id])
  return <Modal title="Переместить статью" onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button kind="primary" disabled={!p.unit_id} onClick={() => void ui.run(async () => {
    await post(`/api/articles/${id}/move`, { ...p, before_id: before }); await reload(); onDone?.(); onClose()
  }, 'Статья перемещена')}>Переместить</Button></>}>
    <p className="hint">Вложенные статьи переедут вместе с этой.</p>
    <PlacePicker value={p} onChange={v => { setP(v); setBefore(0) }} exclude={id} />
    {lost && <p className="warn-text">В новом подразделении не действуют теги: {lost}. Со статьи они исчезнут.</p>}
    <Field label="Порядок"><select value={before} onChange={e => setBefore(+e.target.value)}><option value={0}>В конце списка</option>{siblings.map(s => <option key={s.id} value={s.id}>Перед «{s.title}»</option>)}</select></Field>
  </Modal>
}

const kinds = ['Отдел', 'Направление', 'Департамент', 'Управление', 'Служба', 'Группа', 'Дирекция']

export function UnitDialog({ unit, parent, onClose }: { unit?: Unit; parent: number; onClose: () => void }) {
  const { org, reload, me } = useApp()
  const ui = useUi()
  const admin = me.role === 'admin'
  const [f, setF] = useState({ name: unit?.name ?? '', kind: unit?.kind ?? (parent ? 'Отдел' : 'Направление'), description: unit?.description ?? '' })
  const [par, setPar] = useState(parent)
  const options = useUnitOptions(id => !unit || !org.within(id, unit.id))
  const save = () => ui.run(async () => {
    if (unit) {
      await api('PATCH', `/api/units/${unit.id}`, f)
      if (par !== unit.parent_id) await post(`/api/units/${unit.id}/move`, { parent_id: par })
    } else await post('/api/units', { ...f, parent_id: par })
    await reload(); onClose()
  }, unit ? 'Сохранено' : 'Подразделение создано')
  return <Modal title={unit ? 'Подразделение' : 'Новое подразделение'} onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button kind="primary" disabled={!f.name.trim()} onClick={() => void save()}>{unit ? 'Сохранить' : 'Создать'}</Button></>}>
    <Field label="Название"><input autoFocus value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
    {admin && <Field label="Вид" hint="Выберите из списка или впишите свой"><input list="unit-kinds" value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })} /><datalist id="unit-kinds">{kinds.map(k => <option key={k} value={k} />)}</datalist></Field>}
    {admin && <Field label="Входит в" hint="Чтобы объединить направления в департамент, создайте департамент и перенесите их в него"><select value={par} onChange={e => setPar(+e.target.value)}><option value={0}>Верхний уровень</option>{options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></Field>}
    <Field label="Описание"><textarea rows={3} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></Field>
  </Modal>
}

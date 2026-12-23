import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check as CheckIcon, Globe, MoreHorizontal, Pencil, Plus, Trash2, X } from 'lucide-react'
import { api, plural, post, type ListItem, type Tag } from './api'
import { Button, Empty, Field, Menu, MenuItem, Modal, useUi } from './ui'
import { Link, useApp, type Org } from './state'
import { useUnitOptions } from './dialogs'

export const tagsUrl = (tags: number[], q = '') => `/search?${new URLSearchParams({ ...(q && { q }), ...(tags.length && { tags: tags.join(',') }) })}`
const scopeHint = (t: Tag, org: Org) => t.unit_id ? `Тег подразделения «${org.units.get(t.unit_id)?.name ?? ''}»` : 'Глобальный тег'
const known = (ids: number[], org: Org) => ids.flatMap(id => org.tags.get(id) ?? [])
const fits = (t: Tag, q: string) => q.toLowerCase().split(/\s+/).every(w => t.name.toLowerCase().includes(w))

/** Теги статьи. Щелчок открывает все статьи с этим тегом. */
export function Labels({ ids }: { ids: number[] }) {
  const { org } = useApp()
  const list = known(ids, org)
  return list.length ? <span className="labels">{list.map(t => <Link key={t.id} to={tagsUrl([t.id])} className={`label ${t.unit_id ? 'is-local' : ''}`} title={`${scopeHint(t, org)}. Показать статьи`}>{t.name}</Link>)}</span> : null
}

/** Набор выбранных тегов с кнопкой добавления. */
export function TagSet({ value, onChange, options, add = 'Тег', unit }: { value: number[]; onChange: (ids: number[]) => void; options: Tag[]; add?: string; unit?: number }) {
  const { org } = useApp()
  return <span className="labels">
    {known(value, org).map(t => <span key={t.id} className={`label ${t.unit_id ? 'is-local' : ''}`} title={scopeHint(t, org)}>{t.name}<button type="button" aria-label={`Убрать тег ${t.name}`} onClick={() => onChange(value.filter(x => x !== t.id))}><X size={12} /></button></span>)}
    <TagPicker value={value} onChange={onChange} options={options} label={add} unit={unit} />
  </span>
}

/** Выбор тегов. unit — подразделение статьи: его руководитель может завести новый тег прямо здесь. */
function TagPicker({ value, onChange, options, label, unit }: { value: number[]; onChange: (ids: number[]) => void; options: Tag[]; label: string; unit?: number }) {
  const { org, governs, reload } = useApp()
  const ui = useUi()
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number } | null>(null)
  const [q, setQ] = useState('')
  const btn = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const open = !!pos
  useEffect(() => {
    if (!open) return
    const off = (e: PointerEvent) => { if (!pop.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setPos(null) }
    document.addEventListener('pointerdown', off)
    return () => document.removeEventListener('pointerdown', off)
  }, [open])
  const show = () => {
    const r = btn.current!.getBoundingClientRect(), left = Math.max(8, Math.min(r.left, innerWidth - 308))
    setQ('')
    setPos(open ? null : r.bottom > innerHeight - 340 && r.top > 340 ? { left, bottom: innerHeight - r.top + 4 } : { left, top: r.bottom + 4 })
  }
  const text = q.trim().replace(/^#+\s*/, '')
  const list = options.filter(t => !text || fits(t, text))
  const toggle = (id: number) => onChange(value.includes(id) ? value.filter(x => x !== id) : [...value, id])
  const canCreate = !!unit && governs(unit) && !!text && !options.some(t => t.name.toLowerCase() === text.toLowerCase())
  const create = () => void ui.run(async () => {
    const { id } = await post<{ id: number }>('/api/tags', { name: text, unit_id: unit })
    await reload()
    onChange([...value, id])
    setQ('')
  })
  const group = (title: string, l: Tag[]) => l.length > 0 && <div key={title} role="group" aria-label={title}><h4>{title}</h4>
    {l.map(t => <button key={t.id} type="button" className="menu-item" aria-pressed={value.includes(t.id)} onClick={() => toggle(t.id)}><span className="grow">{t.name}</span>{value.includes(t.id) ? <CheckIcon size={15} /> : <small>{t.count || ''}</small>}</button>)}</div>
  const units = [...new Set(list.map(t => t.unit_id).filter(Boolean))]
  return <>
    <button type="button" ref={btn} className="label-add" aria-haspopup="dialog" aria-expanded={open} onClick={show}><Plus size={13} />{label}</button>
    {pos && createPortal(<div ref={pop} className="menu tag-menu" role="dialog" aria-label="Выбор тегов" style={pos} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setPos(null); btn.current?.focus() } }}>
      <input autoFocus type="search" value={q} placeholder="Найти тег" aria-label="Найти тег" onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key !== 'Enter') return; e.preventDefault(); if (list.length && text) { toggle(list[0].id); setQ('') } else if (canCreate) create() }} />
      <div className="tag-list">
        {group('Глобальные', list.filter(t => !t.unit_id))}
        {units.map(u => group(org.units.get(u)?.name ?? '', list.filter(t => t.unit_id === u)))}
        {list.length === 0 && !canCreate && <p className="hint pad">{options.length ? 'Такого тега нет' : 'Тегов пока нет. Глобальные заводит администратор, теги отдела — его руководитель.'}</p>}
      </div>
      {canCreate && <button type="button" className="menu-item tag-new" onClick={create}><Plus size={15} /><span>Создать «{text}» для «{org.units.get(unit!)?.name}»</span></button>}
    </div>, document.body)}
  </>
}

/** Теги, которые можно поставить статье подразделения. */
export function usableTags(org: Org, unit: number) { return [...org.tags.values()].filter(t => !t.unit_id || org.within(unit, t.unit_id)) }

/** Отбор уже загруженного списка по его же тегам. */
export function useTagFilter<T extends Pick<ListItem, 'tags'>>(items: T[] | null): [ReactNode, T[] | null] {
  const { org } = useApp()
  const [picked, setPicked] = useState<number[]>([])
  const options = useMemo(() => [...org.tags.values()].flatMap(t => { const count = items?.filter(x => x.tags.includes(t.id)).length ?? 0; return count || picked.includes(t.id) ? { ...t, count } : [] }), [org, items, picked])
  const bar = options.length > 0 && <div className="tag-bar"><span className="muted">Теги</span><TagSet value={picked} onChange={setPicked} options={options} add="Отобрать" /></div>
  return [bar, items && items.filter(x => picked.every(t => x.tags.includes(t)))]
}

export function TagsPage() {
  const { org, me, governs } = useApp()
  const [q, setQ] = useState('')
  const [form, setForm] = useState<Tag | 'new' | null>(null)
  const list = [...org.tags.values()].filter(t => !q.trim() || fits(t, q.trim()))
  const units = [...new Set(list.map(t => t.unit_id).filter(Boolean))].sort((a, b) => org.path(a).localeCompare(org.path(b), 'ru'))
  const boss = me.role === 'admin' || governs(me.unit_id)
  return <div className="page"><header className="page-head"><h1>Теги</h1>{boss && <Button kind="primary" icon={<Plus size={16} />} onClick={() => setForm('new')}>Добавить</Button>}</header>
    <p className="hint">Глобальные теги задаёт администратор, они действуют во всех подразделениях. Теги подразделения задаёт его руководитель, они действуют в нём и во вложенных. На статье их можно сочетать.</p>
    {org.tags.size > 8 && <div className="filters"><input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Найти тег" aria-label="Найти тег" /></div>}
    {list.length === 0 && <Empty title={q ? 'Такого тега нет' : 'Тегов пока нет'} />}
    <TagTable title="Глобальные" tags={list.filter(t => !t.unit_id)} onEdit={setForm} />
    {units.map(u => <TagTable key={u} title={org.path(u)} tags={list.filter(t => t.unit_id === u)} onEdit={setForm} />)}
    {form && <TagDialog tag={form === 'new' ? undefined : form} onClose={() => setForm(null)} />}
  </div>
}

function TagTable({ title, tags, onEdit }: { title: string; tags: Tag[]; onEdit: (t: Tag) => void }) {
  const { me, reload } = useApp()
  const ui = useUi()
  if (!tags.length) return null
  const remove = async (t: Tag) => {
    const text = t.count ? `Он снимется со статей: ${t.count}. Сами статьи останутся.` : 'Статей с этим тегом нет.'
    if (await ui.ask({ title: `Удалить тег «${t.name}»?`, text, ok: 'Удалить', danger: true }) !== null) await ui.run(async () => { await api('DELETE', `/api/tags/${t.id}`); await reload() }, 'Тег удалён')
  }
  const promote = async (t: Tag) => {
    if (await ui.ask({ title: `Сделать «${t.name}» глобальным?`, text: 'Тег станет доступен всем подразделениям. Одноимённые теги других подразделений объединятся с ним. Отменить это нельзя.', ok: 'Сделать глобальным' }) !== null) await ui.run(async () => { await api('PATCH', `/api/tags/${t.id}`, { name: t.name, global: true }); await reload() }, 'Тег стал глобальным')
  }
  return <section><h2>{title}</h2><ul className="rows tag-rows">{tags.map(t => <li key={t.id}>
    <div className="grow"><Link to={tagsUrl([t.id])} className={`label ${t.unit_id ? 'is-local' : ''}`}>{t.name}</Link></div>
    <span className="muted">{t.count ? plural(t.count, 'статья', 'статьи', 'статей') : 'нет статей'}</span>
    {t.can_manage && <Menu label={`Действия с тегом ${t.name}`} trigger={<MoreHorizontal size={16} />}>
      <MenuItem icon={<Pencil size={15} />} onClick={() => onEdit(t)}>Переименовать…</MenuItem>
      {me.role === 'admin' && t.unit_id > 0 && <MenuItem icon={<Globe size={15} />} onClick={() => void promote(t)}>Сделать глобальным…</MenuItem>}
      <MenuItem danger icon={<Trash2 size={15} />} onClick={() => void remove(t)}>Удалить…</MenuItem>
    </Menu>}</li>)}</ul></section>
}

function TagDialog({ tag, onClose }: { tag?: Tag; onClose: () => void }) {
  const { me, org, governs, reload } = useApp()
  const ui = useUi()
  const units = useUnitOptions(governs)
  const [name, setName] = useState(tag?.name ?? '')
  const [unit, setUnit] = useState(tag?.unit_id ?? me.unit_id)
  const save = () => void ui.run(async () => {
    if (tag) await api('PATCH', `/api/tags/${tag.id}`, { name }); else await post('/api/tags', { name, unit_id: unit })
    await reload(); onClose()
  }, tag ? 'Сохранено' : 'Тег добавлен')
  return <Modal title={tag ? 'Переименовать тег' : 'Новый тег'} onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button kind="primary" disabled={!name.trim()} onClick={save}>{tag ? 'Сохранить' : 'Добавить'}</Button></>}>
    <Field label="Название" hint={tag ? 'Новое название сразу появится на всех статьях с этим тегом' : undefined}><input autoFocus value={name} maxLength={50} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && name.trim()) save() }} /></Field>
    {!tag && <Field label="Где действует" hint={unit ? `В «${org.units.get(unit)?.name}» и вложенных подразделениях` : 'Во всех подразделениях'}><select value={unit} onChange={e => setUnit(+e.target.value)}>
      {me.role === 'admin' && <option value={0}>Везде (глобальный)</option>}{units.map(u => <option key={u.id} value={u.id}>{u.label}</option>)}</select></Field>}
  </Modal>
}

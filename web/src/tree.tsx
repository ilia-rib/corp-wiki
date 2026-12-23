import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { Building2, CheckCheck, ChevronRight, ChevronsDownUp, ChevronsUpDown, FilePen, FileText, FolderPlus, Layers, Link2, MoreHorizontal, Pencil, Plus, Star, UserPlus, UserRound, UserRoundCog, X } from 'lucide-react'
import { post, statusName, type Person, type TreeArticle, type Unit } from './api'
import { Badge, Button, Menu, MenuItem, useUi } from './ui'
import { go, Link, sectionKey, useApp, useLocation, useStored } from './state'
import { MoveDialog, NewArticleDialog, UnitDialog, type Place } from './dialogs'

type Dialog = { kind: 'article'; place: Place } | { kind: 'unit'; parent: number } | { kind: 'rename'; unit: Unit } | { kind: 'move'; id: number }
type Drop = { key: string; mode: 'into' | 'before' }

export function TreePanel({ onClose }: { onClose: () => void }) {
  const { org, me, reload, governs } = useApp()
  const ui = useUi()
  const loc = useLocation()
  const [open, setOpen] = useStored<string[] | null>('tree-open', null)
  const [filter, setFilter] = useState('')
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [drag, setDrag] = useState<number | null>(null)
  const [drop, setDrop] = useState<Drop | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const articleId = Number(/^\/a\/(\d+)/.exec(loc)?.[1] ?? 0)

  // Первый вход: раскрыта цепочка до своего подразделения, остальное свёрнуто.
  const expanded = useMemo(() => {
    if (open) return new Set(open)
    const s = new Set<string>()
    org.units.forEach(u => { if (!u.parent_id || me.unit_id && org.within(me.unit_id, u.id)) s.add(`u${u.id}`) })
    return s
  }, [open, org, me.unit_id])
  const save = useCallback((s: Set<string>) => setOpen([...s]), [setOpen])
  const toggle = (k: string) => { const s = new Set(expanded); if (!s.delete(k)) s.add(k); save(s) }

  // Открытая статья всегда видна в дереве.
  const revealed = useRef(0)
  useEffect(() => {
    const a = org.articles.get(articleId)
    if (!a) { revealed.current = 0; return }
    if (revealed.current === articleId) return
    revealed.current = articleId
    const s = new Set(expanded)
    for (let p = org.articles.get(a.parent_id); p; p = org.articles.get(p.parent_id)) s.add(`a${p.id}`)
    if (a.section_user_id) {
      s.add(`p${a.section_user_id}`)
      const heads = (org.staff.get(a.unit_id) ?? []).filter(x => x.role === 'head' && x.active)
      if (heads.length === 1) s.add(`p${heads[0].id}`)
    }
    for (let u = org.units.get(a.unit_id); u; u = org.units.get(u.parent_id)) s.add(`u${u.id}`)
    if (s.size !== expanded.size) save(s)
    setTimeout(() => box.current?.querySelector('.row.is-active')?.scrollIntoView({ block: 'nearest' }), 50)
  }, [articleId, org, expanded, save])

  // Непрочитанные суммируются снизу вверх, поэтому свёрнутая ветка показывает общий счётчик.
  const counts = useMemo(() => {
    const m = new Map<string, number>()
    const article = (a: TreeArticle): number => {
      const n = (a.unread ? 1 : 0) + (org.childArticles.get(`p${a.id}`) ?? []).reduce((s, x) => s + article(x), 0)
      m.set(`a${a.id}`, n)
      return n
    }
    const list = (k: string) => (org.childArticles.get(k) ?? []).reduce((s, a) => s + article(a), 0)
    const unit = (u: Unit): number => {
      let n = list(`u${u.id}`)
      for (const p of org.staff.get(u.id) ?? []) { const k = list(`s${p.id}`); m.set(`p${p.id}`, k); n += k }
      for (const c of org.childUnits.get(u.id) ?? []) n += unit(c)
      m.set(`u${u.id}`, n)
      return n
    }
    m.set('all', (org.childUnits.get(0) ?? []).reduce((s, u) => s + unit(u), 0))
    return m
  }, [org])

  const text = filter.trim().toLowerCase()
  const hits = useMemo(() => {
    if (!text) return null
    const s = new Set<string>()
    const up = (id: number) => { for (let u = org.units.get(id); u; u = org.units.get(u.parent_id)) s.add(`u${u.id}`) }
    const person = (p: Person) => {
      s.add(`p${p.id}`); up(p.unit_id)
      const heads = (org.staff.get(p.unit_id) ?? []).filter(x => x.role === 'head' && x.active)
      if (heads.length === 1) s.add(`p${heads[0].id}`)
    }
    org.units.forEach(u => { if (u.name.toLowerCase().includes(text)) up(u.id) })
    org.people.forEach(p => { if (p.unit_id && p.name.toLowerCase().includes(text)) person(p) })
    org.articles.forEach(a => {
      if (!a.title.toLowerCase().includes(text) && !a.tags.some(t => org.tags.get(t)?.name.toLowerCase().includes(text))) return
      for (let x: TreeArticle | undefined = a; x; x = org.articles.get(x.parent_id)) s.add(`a${x.id}`)
      const p = org.people.get(a.section_user_id)
      if (p) person(p)
      up(a.unit_id)
    })
    return s
  }, [text, org])
  const shown = (k: string) => !hits || hits.has(k)
  const isOpen = (k: string) => hits ? hits.has(k) : expanded.has(k)

  const canMove = (a: TreeArticle) => governs(a.unit_id) && me.perms.includes('moderate') || a.author_id === me.id && a.status !== 'published' && a.unit_id === me.unit_id
  const canPlace = (p: Place) => me.perms.includes('write') && (governs(p.unit_id) || p.unit_id === me.unit_id && (!p.section_user_id || p.section_user_id === me.id))

  const dropProps = (key: string, into: Place, before?: { place: Place; id: number }) => drag === null ? {} : {
    onDragOver: (e: DragEvent) => {
      const r = e.currentTarget.getBoundingClientRect()
      const mode = before && e.clientY - r.top < r.height * 0.3 ? 'before' : 'into'
      e.preventDefault()
      if (drop?.key !== key || drop.mode !== mode) setDrop({ key, mode })
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault()
      const id = drag, target = drop?.mode === 'before' && before ? { ...before.place, before_id: before.id } : into
      setDrag(null); setDrop(null)
      if (id !== null && before?.id !== id) void ui.run(async () => { await post(`/api/articles/${id}/move`, target); await reload() })
    },
  }
  const dropClass = (key: string) => drop?.key === key ? ` drop-${drop.mode}` : ''

  const row = (key: string, depth: number, o: { to: string; icon: ReactNode; label: ReactNode; title: string; count: number; kids: boolean; cls?: string; menu?: ReactNode; extra?: object }) => (
    <div className={`row ${o.cls ?? ''}${dropClass(key)}`} style={{ paddingLeft: 6 + depth * 16 }} {...o.extra}>
      {o.kids
        ? <button type="button" className={`twist ${isOpen(key) ? 'is-open' : ''}`} aria-label={isOpen(key) ? 'Свернуть' : 'Развернуть'} aria-expanded={isOpen(key)} onClick={() => toggle(key)}><ChevronRight size={14} /></button>
        : <span className="twist" />}
      <Link to={o.to} className="row-link" title={o.title} draggable={false}>{o.icon}<span className="row-label">{o.label}</span></Link>
      <Badge n={o.count} title="Непрочитанные статьи" />
      {o.menu && <Menu label="Действия" trigger={<MoreHorizontal size={15} />}>{o.menu}</Menu>}
    </div>)

  const article = (a: TreeArticle, depth: number): ReactNode => {
    const key = `a${a.id}`
    if (!shown(key)) return null
    const kids = org.childArticles.get(`p${a.id}`) ?? []
    const place: Place = { unit_id: a.unit_id, section_user_id: a.section_user_id, parent_id: a.id }
    const own = { unit_id: a.unit_id, section_user_id: a.section_user_id, parent_id: a.parent_id }
    const movable = canMove(a)
    return <div key={key}>
      {row(key, depth, {
        to: `/a/${a.id}`, title: a.title, kids: kids.length > 0, count: isOpen(key) ? (a.unread ? 1 : 0) : counts.get(key) ?? 0,
        cls: `row-article ${a.id === articleId ? 'is-active' : ''} ${a.unread ? 'is-unread' : ''}`,
        icon: a.status === 'published' ? <FileText size={15} /> : <FilePen size={15} className={`st-${a.status}`} />,
        label: <>{a.title}{a.updated && <i className="dot" title="Изменилась после прочтения" />}{a.status !== 'published' && <em className={`mini st-${a.status}`}>{statusName[a.status].toLowerCase()}</em>}</>,
        extra: { draggable: movable, onDragStart: (e: DragEvent) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', a.title); setDrag(a.id) }, onDragEnd: () => { setDrag(null); setDrop(null) }, ...dropProps(key, place, { place: own, id: a.id }) },
        menu: <>
          {canPlace(own) && <MenuItem icon={<Plus size={15} />} onClick={() => setDialog({ kind: 'article', place })}>Вложенная статья</MenuItem>}
          {movable && <MenuItem icon={<Layers size={15} />} onClick={() => setDialog({ kind: 'move', id: a.id })}>Переместить…</MenuItem>}
          <MenuItem icon={<Star size={15} />} onClick={() => void ui.run(async () => { await post(`/api/articles/${a.id}/favorite`, { on: !a.favorite }); await reload() })}>{a.favorite ? 'Убрать из избранного' : 'В избранное'}</MenuItem>
          <MenuItem icon={<Link2 size={15} />} onClick={() => void navigator.clipboard?.writeText(`${location.origin}/a/${a.id}`).then(() => ui.toast('Ссылка скопирована'))}>Копировать ссылку</MenuItem>
        </>,
      })}
      {isOpen(key) && kids.map(k => article(k, depth + 1))}
    </div>
  }

  const person = (p: Person, depth: number, under: Person[]): ReactNode => {
    const key = `p${p.id}`
    if (!shown(key) && !under.some(x => shown(`p${x.id}`))) return null
    const list = org.childArticles.get(`s${p.id}`) ?? []
    const place: Place = { unit_id: p.unit_id, section_user_id: p.id, parent_id: 0 }
    const sum = (counts.get(key) ?? 0) + (isOpen(key) ? 0 : under.reduce((s, x) => s + (counts.get(`p${x.id}`) ?? 0), 0))
    return <div key={key}>
      {row(key, depth, {
        to: `/person/${p.id}`, title: `${p.name}${p.job_title ? `, ${p.job_title}` : ''}`, kids: list.length + under.length > 0, count: sum,
        cls: `row-person ${loc === `/person/${p.id}` ? 'is-active' : ''} ${p.active ? '' : 'is-inactive'}`,
        icon: p.role === 'head' ? <UserRoundCog size={15} /> : <UserRound size={15} />,
        label: <>{p.short}{p.role === 'head' && <em className="mini">руководитель</em>}{!p.active && <em className="mini">заблокирован</em>}</>,
        extra: dropProps(key, place),
        menu: <>
          {canPlace(place) && p.active && <MenuItem icon={<Plus size={15} />} onClick={() => setDialog({ kind: 'article', place })}>Новая статья в разделе</MenuItem>}
          <MenuItem icon={<CheckCheck size={15} />} onClick={() => readAll({ section_user_id: p.id })}>Отметить прочитанным</MenuItem>
        </>,
      })}
      {isOpen(key) && <>{list.map(a => article(a, depth + 1))}{under.map(x => person(x, depth + 1, []))}</>}
    </div>
  }

  const unit = (u: Unit, depth: number): ReactNode => {
    const key = `u${u.id}`
    if (!shown(key)) return null
    const subs = org.childUnits.get(u.id) ?? []
    const visible = (org.staff.get(u.id) ?? []).filter(p => p.active || (org.childArticles.get(`s${p.id}`)?.length ?? 0) > 0)
    const heads = visible.filter(p => p.role === 'head' && p.active), rest = visible.filter(p => !heads.includes(p))
    const list = org.childArticles.get(sectionKey(u.id, 0, 0)) ?? []
    const place: Place = { unit_id: u.id, section_user_id: 0, parent_id: 0 }
    const admin = me.role === 'admin'
    return <div key={key}>
      {row(key, depth, {
        to: `/unit/${u.id}`, title: `${u.kind} «${u.name}»`, kids: subs.length + visible.length + list.length > 0, count: counts.get(key) ?? 0,
        cls: `row-unit ${loc === `/unit/${u.id}` ? 'is-active' : ''}`, icon: <Building2 size={15} />, label: <>{u.name}{!u.name.toLowerCase().includes(u.kind.toLowerCase()) && <em className="mini">{u.kind.toLowerCase()}</em>}</>,
        extra: dropProps(key, place),
        menu: <>
          {canPlace(place) && <MenuItem icon={<Plus size={15} />} onClick={() => setDialog({ kind: 'article', place })}>Новая статья</MenuItem>}
          {admin && <MenuItem icon={<FolderPlus size={15} />} onClick={() => setDialog({ kind: 'unit', parent: u.id })}>Вложенное подразделение</MenuItem>}
          {governs(u.id) && me.perms.includes('users') && <MenuItem icon={<UserPlus size={15} />} onClick={() => void go(`/people?unit=${u.id}&new=1`)}>Добавить пользователя</MenuItem>}
          {governs(u.id) && <MenuItem icon={<Pencil size={15} />} onClick={() => setDialog({ kind: 'rename', unit: u })}>Изменить название</MenuItem>}
          <MenuItem icon={<CheckCheck size={15} />} onClick={() => readAll({ unit_id: u.id })}>Отметить прочитанным</MenuItem>
        </>,
      })}
      {isOpen(key) && <>
        {subs.map(s => unit(s, depth + 1))}
        {heads.length === 1 ? person(heads[0], depth + 1, rest) : <>{heads.map(h => person(h, depth + 1, []))}{rest.map(p => person(p, depth + 1, []))}</>}
        {list.map(a => article(a, depth + 1))}
      </>}
    </div>
  }

  const readAll = (where: object) => void ui.run(async () => { await post('/api/read-all', where); await reload() }, 'Отмечено прочитанным')
  const expandUnits = () => { const s = new Set<string>(); org.units.forEach(u => { if (org.childUnits.has(u.id)) s.add(`u${u.id}`) }); save(s) }
  const expandAll = () => {
    const s = new Set<string>()
    org.units.forEach(u => s.add(`u${u.id}`)); org.people.forEach(p => s.add(`p${p.id}`)); org.articles.forEach(a => s.add(`a${a.id}`))
    save(s)
  }
  const roots = org.childUnits.get(0) ?? []
  const total = counts.get('all') ?? 0
  const mine: Place = me.role === 'employee' ? { unit_id: me.unit_id, section_user_id: me.id, parent_id: 0 } : { unit_id: me.unit_id, section_user_id: 0, parent_id: 0 }

  return <aside className="tree" aria-label="Структура">
    <div className="tree-head">
      <strong>База знаний</strong>
      <Button kind="ghost" className="only-narrow" icon={<X size={18} />} aria-label="Скрыть структуру" onClick={onClose} />
      {me.perms.includes('write') && org.units.size > 0 && <Button kind="primary" icon={<Plus size={16} />} onClick={() => setDialog({ kind: 'article', place: mine })}>Статья</Button>}
    </div>
    <div className="tree-tools">
      <input type="search" value={filter} onChange={e => setFilter(e.target.value)} placeholder="Найти в структуре" aria-label="Найти в структуре" />
      <Button kind="ghost" title="Свернуть всё" aria-label="Свернуть всё" icon={<ChevronsDownUp size={16} />} onClick={() => save(new Set())} />
      <Button kind="ghost" title="Показать только подразделения" aria-label="Показать только подразделения" icon={<Building2 size={16} />} onClick={expandUnits} />
      <Button kind="ghost" title="Развернуть всё" aria-label="Развернуть всё" icon={<ChevronsUpDown size={16} />} onClick={expandAll} />
    </div>
    {total > 0 && <div className="unread-bar"><Link to="/unread">Непрочитанных: {total}</Link><button type="button" className="link" onClick={() => readAll({})}><CheckCheck size={14} />Прочитать всё</button></div>}
    <div className="tree-body" ref={box}>
      {roots.map(u => unit(u, 0))}
      {hits && hits.size === 0 && <p className="hint pad">Ничего не нашлось. Поиск по тексту статей — в строке сверху.</p>}
      {roots.length === 0 && <p className="hint pad">{me.role === 'admin' ? 'Структура пуста. Создайте первое подразделение.' : 'Администратор ещё не создал подразделения.'}</p>}
    </div>
    {me.role === 'admin' && <button type="button" className="tree-foot" onClick={() => setDialog({ kind: 'unit', parent: 0 })}><FolderPlus size={15} />Подразделение верхнего уровня</button>}
    {dialog?.kind === 'article' && <NewArticleDialog place={dialog.place} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'unit' && <UnitDialog parent={dialog.parent} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'rename' && <UnitDialog unit={dialog.unit} parent={dialog.unit.parent_id} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'move' && <MoveDialog id={dialog.id} onClose={() => setDialog(null)} />}
  </aside>
}

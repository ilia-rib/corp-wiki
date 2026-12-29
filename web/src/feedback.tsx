import { useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { ArchiveRestore, Check as CheckIcon, Copy, Download, FileText, MessageSquare, Pencil, Plus, Send, Trash2 } from 'lucide-react'
import { api, ApiError, date, dateTime, plural, post, type Person } from './api'
import { Avatar, Button, Check, Empty, errorText, Field, Loading, Modal, useUi } from './ui'
import { go, useApp, useData } from './state'

type Kind = 'bug' | 'feature'
type Priority = 'must' | 'should' | 'could'
interface Comment { id: number; user: string; text: string; at: number; can_delete: boolean }
interface Item { id: number; user: string; kind: Kind; priority: Priority; title: string; body: string; at: number; done_at: number; can_edit: boolean; comments: Comment[] }

const kinds: Record<Kind, string> = { bug: 'Ошибка', feature: 'Доработка' }
const order: Priority[] = ['must', 'should', 'could']
const priorities: Record<Priority, { label: string; hint: string }> = {
  must: { label: 'Обязательно к исправлению', hint: 'Критические ошибки: без исправления работать нельзя' },
  should: { label: 'Желательно исправить или добавить', hint: 'Мешает работе, но не критично; доработка полезна уже сейчас' },
  could: { label: 'Необязательно', hint: 'Хотелось бы, но можно обойтись' },
}

// ---- упоминания ----

/** Режет текст на куски: строки и упомянутые имена. Правила те же, что на сервере: длинное имя важнее, адрес почты не считается. */
function split(text: string, names: string[]): (string | { name: string })[] {
  const low = text.toLowerCase(), out: (string | { name: string })[] = [], word = /[\p{L}\p{N}_]/u
  let from = 0
  for (let i = low.indexOf('@'); i >= 0; i = low.indexOf('@', i + 1)) {
    if (i < from || i && word.test(low[i - 1])) continue
    const n = names.find(x => low.startsWith(x.toLowerCase(), i + 1) && !word.test(low[i + 1 + x.length] ?? ''))
    if (!n) continue
    out.push(text.slice(from, i), { name: text.slice(i, i + 1 + n.length) })
    from = i + 1 + n.length
  }
  out.push(text.slice(from))
  return out
}
function useNames() {
  const { org } = useApp()
  return useMemo(() => [...org.people.values()].map(p => p.name).sort((a, b) => b.length - a.length), [org])
}
function Text({ children }: { children: string }) {
  const names = useNames()
  return <>{split(children, names).map((p, i): ReactNode => typeof p === 'string' ? p : <strong key={i} className="mention">{p.name}</strong>)}</>
}

/** Поле комментария: после «@» предлагает людей. */
function CommentBox({ onSend }: { onSend: (text: string) => Promise<boolean> }) {
  const { org, me } = useApp()
  const [text, setText] = useState('')
  const [at, setAt] = useState<{ start: number; q: string } | null>(null)
  const [pick, setPick] = useState(0)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  const list = at ? [...org.people.values()].filter(p => p.active && p.id !== me.id && p.name.toLowerCase().split(' ').some((_, i, w) => w.slice(i).join(' ').startsWith(at.q.toLowerCase()))).slice(0, 6) : []
  const look = (el: HTMLTextAreaElement) => {
    const m = /(?:^|[^\p{L}\p{N}_])@([\p{L}-]*(?: [\p{L}-]*)?)$/u.exec(el.value.slice(0, el.selectionStart))
    setAt(m ? { start: el.selectionStart - m[1].length, q: m[1] } : null); setPick(0)
  }
  const choose = (p: Person) => {
    const end = at!.start + at!.q.length, next = `${text.slice(0, at!.start)}${p.name} ${text.slice(end).replace(/^ /, '')}`, caret = at!.start + p.name.length + 1
    flushSync(() => { setText(next); setAt(null) }) // курсор ставим сразу, иначе следующие буквы попадут не туда
    ref.current?.focus(); ref.current?.setSelectionRange(caret, caret)
  }
  const send = async () => {
    if (!text.trim() || busy) return
    setBusy(true)
    try { if (await onSend(text)) { setText(''); setAt(null) } } finally { setBusy(false) }
  }
  return <form className="fb-write" onSubmit={e => { e.preventDefault(); void send() }}>
    <textarea ref={ref} rows={2} maxLength={5000} value={text} placeholder="Написать комментарий, @ — упомянуть человека" aria-label="Комментарий"
      onChange={e => { setText(e.target.value); look(e.target) }} onClick={e => look(e.currentTarget)} onBlur={() => setTimeout(() => setAt(null), 150)}
      onKeyDown={e => {
        if (list.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setPick((pick + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length) }
        else if (list.length && (e.key === 'Enter' && !e.ctrlKey || e.key === 'Tab')) { e.preventDefault(); choose(list[pick]) }
        else if (list.length && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setAt(null) }
        else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send() }
      }} />
    {list.length > 0 && <ul className="mention-list" role="listbox" aria-label="Кого упомянуть">{list.map((p, i) => <li key={p.id} role="option" aria-selected={i === pick}>
      <button type="button" onPointerDown={e => { e.preventDefault(); choose(p) }}><Avatar name={p.name} size={22} /><span>{p.name}<small>{org.path(p.unit_id) || 'Администратор'}</small></span></button></li>)}</ul>}
    <Button kind="primary" type="submit" disabled={!text.trim() || busy} icon={<Send size={15} />}>Отправить</Button>
  </form>
}

// ---- страница ----

function Marks({ f }: { f: Item }) {
  return <span className="fb-marks"><span className="tag">{kinds[f.kind]}</span><span className={`tag fb-${f.priority}`}>{priorities[f.priority].label}</span>{f.done_at > 0 && <span className="tag tag-published">Завершено</span>}</span>
}
const dates = (f: Item) => `предложено ${date(f.at)}${f.done_at ? ` · реализовано ${date(f.done_at)}` : ''}`

export function FeedbackPage({ open }: { open: number }) {
  const { me } = useApp()
  const ui = useUi()
  const admin = me.role === 'admin'
  const { data, error, reload } = useData<Item[]>('/api/feedback')
  const [tab, setTab] = useState<'open' | 'done'>('open')
  const [priority, setPriority] = useState('')
  const [kind, setKind] = useState('')
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [form, setForm] = useState<Item | 'new' | null>(null)
  const [text, setText] = useState<Item[] | null>(null)
  if (error) return <div className="page"><h1>Обратная связь</h1><p className="error">{error.message}</p></div>
  if (!data) return <Loading />

  const done = tab === 'done'
  const items = data.filter(f => (f.done_at > 0) === done && (!priority || f.priority === priority) && (!kind || f.kind === kind))
    .sort((a, b) => done ? b.done_at - a.done_at || b.id - a.id : order.indexOf(a.priority) - order.indexOf(b.priority) || b.id - a.id)
  const chosen = items.filter(f => picked.has(f.id)), n = chosen.length
  const current = data.find(f => f.id === open)
  const show = (id: number) => void go(id ? `/feedback?id=${id}` : '/feedback', !id)
  const flip = (id: number, on: boolean) => { const s = new Set(picked); if (on) s.add(id); else s.delete(id); setPicked(s) }
  const setDone = (ids: number[], v: boolean) => ui.run(async () => { await post('/api/feedback/status', { ids, done: v }); setPicked(new Set()); await reload() }, v ? 'Перенесено в архив' : 'Возвращено в открытые')
  const remove = async (list: Item[]) => {
    const title = list.length === 1 ? `Удалить «${list[0].title}»?` : `Удалить ${plural(list.length, 'обращение', 'обращения', 'обращений')}?`
    if (await ui.ask({ title, text: 'Комментарии тоже удалятся, вернуть их нельзя.', ok: 'Удалить', danger: true }) === null) return false
    return ui.run(async () => { await post('/api/feedback/delete', { ids: list.map(f => f.id) }); setPicked(new Set()); await reload() }, 'Удалено')
  }
  return <div className="page">
    <header className="page-head"><h1>Обратная связь</h1><Button kind="primary" icon={<Plus size={16} />} onClick={() => setForm('new')}>Новое обращение</Button></header>
    <p className="hint">Опишите ошибку или желаемую доработку. Администратор разбирает обращения и отмечает выполненные. Список видят все сотрудники, поэтому не пишите сюда закрытые сведения.</p>
    <div className="filters">
      <div className="seg fb-tabs"><button type="button" aria-pressed={!done} onClick={() => { setTab('open'); setPicked(new Set()) }}>Открытые · {data.filter(f => !f.done_at).length}</button><button type="button" aria-pressed={done} onClick={() => { setTab('done'); setPicked(new Set()) }}>Архив · {data.filter(f => f.done_at).length}</button></div>
      <select value={priority} onChange={e => setPriority(e.target.value)} aria-label="Важность"><option value="">Любая важность</option>{order.map(p => <option key={p} value={p}>{priorities[p].label}</option>)}</select>
      <select value={kind} onChange={e => setKind(e.target.value)} aria-label="Вид обращения"><option value="">Ошибки и доработки</option>{Object.entries(kinds).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
    </div>
    {admin && items.length > 0 && <div className="fb-bar">
      <Check checked={n === items.length} onChange={v => setPicked(new Set(v ? items.map(f => f.id) : []))}>Выбрать все</Check><span className="muted">Выбрано: {n}</span><span className="grow" />
      <Button disabled={!n} icon={<FileText size={15} />} onClick={() => setText(chosen)}>Выгрузить в шаблон</Button>
      <Button disabled={!n} icon={done ? <ArchiveRestore size={15} /> : <CheckIcon size={15} />} onClick={() => void setDone(chosen.map(f => f.id), !done)}>{done ? 'Вернуть в открытые' : 'Отметить выполненными'}</Button>
      <Button kind="danger" disabled={!n} icon={<Trash2 size={15} />} onClick={() => void remove(chosen)}>Удалить</Button></div>}
    {items.length === 0 ? <Empty title={priority || kind ? 'По этим условиям ничего нет' : done ? 'В архиве пусто' : 'Обращений нет'}>{priority || kind ? null : done ? 'Здесь появятся выполненные обращения с датами.' : 'Нашли ошибку или есть идея? Создайте обращение.'}</Empty>
      : <ul className="rows fb-rows">{items.map(f => <li key={f.id} className={f.done_at ? 'is-done' : ''}>
        {admin && <input type="checkbox" checked={picked.has(f.id)} onChange={e => flip(f.id, e.target.checked)} aria-label={`Выбрать «${f.title}»`} />}
        <button type="button" className="fb-main" onClick={() => show(f.id)}><Marks f={f} /><span className="fb-title">{f.title}</span>{f.body && <span className="fb-body">{f.body}</span>}
          <small>№{f.id} · {f.user} · {dates(f)}{f.comments.length > 0 && <> · <MessageSquare size={12} /> {plural(f.comments.length, 'комментарий', 'комментария', 'комментариев')}</>}</small></button>
      </li>)}</ul>}
    {open > 0 && !form && (current ? <View f={current} admin={admin} reload={reload} onClose={() => show(0)} onEdit={() => setForm(current)} onDone={() => void setDone([current.id], !current.done_at).then(ok => { if (ok) show(0) })} onRemove={() => void remove([current]).then(ok => { if (ok) show(0) })} />
      : <Modal title="Обращение" onClose={() => show(0)}><p>Обращение №{open} удалено.</p></Modal>)}
    {form && <Form f={form === 'new' ? undefined : form} onClose={() => setForm(null)} onSaved={async () => { if (form === 'new') { setTab('open'); setPriority(''); setKind('') } await reload(); setForm(null) }} />}
    {text && <Export items={text} onClose={() => setText(null)} />}
  </div>
}

function View({ f, admin, reload, onClose, onEdit, onDone, onRemove }: { f: Item; admin: boolean; reload: () => Promise<void>; onClose: () => void; onEdit: () => void; onDone: () => void; onRemove: () => void }) {
  const ui = useUi()
  const drop = async (c: Comment) => {
    if (await ui.ask({ title: 'Удалить комментарий?', text: 'Вернуть его нельзя.', ok: 'Удалить', danger: true }) !== null) await ui.run(async () => { await api('DELETE', `/api/feedback-comments/${c.id}`); await reload() })
  }
  return <Modal wide title={`Обращение №${f.id}`} onClose={onClose} footer={(admin || f.can_edit) && <>
    {admin && <Button kind="danger" icon={<Trash2 size={15} />} onClick={onRemove}>Удалить</Button>}<span className="grow" />
    {f.can_edit && <Button icon={<Pencil size={15} />} onClick={onEdit}>Изменить</Button>}
    {admin && <Button kind={f.done_at ? 'default' : 'primary'} icon={f.done_at ? <ArchiveRestore size={15} /> : <CheckIcon size={15} />} onClick={onDone}>{f.done_at ? 'Вернуть в открытые' : 'Выполнено'}</Button>}</>}>
    <Marks f={f} />
    <div><h3 className="fb-head">{f.title}</h3><p className="hint">{f.user} · предложено {dateTime(f.at)}{f.done_at > 0 && ` · реализовано ${dateTime(f.done_at)}`}</p></div>
    {f.body && <p className="pre">{f.body}</p>}
    <section className="comments"><h3><MessageSquare size={17} />Комментарии{f.comments.length > 0 && ` (${f.comments.length})`}</h3>
      {f.comments.map(c => <div key={c.id} className="comment"><Avatar name={c.user} /><div><header><strong>{c.user}</strong><time>{dateTime(c.at)}</time>
        {c.can_delete && <Button kind="ghost" aria-label="Удалить комментарий" title="Удалить комментарий" icon={<Trash2 size={14} />} onClick={() => void drop(c)} />}</header><p><Text>{c.text}</Text></p></div></div>)}
      <CommentBox onSend={text => ui.run(async () => { await post(`/api/feedback/${f.id}/comments`, { text }); await reload() })} /></section>
  </Modal>
}

function Form({ f, onClose, onSaved }: { f?: Item; onClose: () => void; onSaved: () => Promise<void> }) {
  const [v, setV] = useState({ kind: f?.kind ?? 'bug', priority: f?.priority ?? 'should', title: f?.title ?? '', body: f?.body ?? '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const ui = useUi()
  const save = async () => {
    setBusy(true)
    try { if (f) await api('PUT', `/api/feedback/${f.id}`, v); else await post('/api/feedback', v); await onSaved(); ui.toast(f ? 'Обращение изменено' : 'Обращение отправлено') }
    catch (e) { setError(errorText(e)); setBusy(false); if (!(e instanceof ApiError)) throw e }
  }
  const radio = <K extends 'kind' | 'priority'>(name: K, value: typeof v[K], label: string, hint?: string) => <label key={value} className="check"><input type="radio" name={name} checked={v[name] === value} onChange={() => setV({ ...v, [name]: value })} /><span>{label}{hint && <small className="hint">{hint}</small>}</span></label>
  return <Modal wide title={f ? 'Изменить обращение' : 'Новое обращение'} onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button kind="primary" disabled={!v.title.trim() || busy} onClick={() => void save()}>{f ? 'Сохранить' : 'Отправить'}</Button></>}>
    <fieldset><legend>Что это</legend>{radio('kind', 'bug', kinds.bug)}{radio('kind', 'feature', kinds.feature)}</fieldset>
    <fieldset><legend>Важность</legend>{order.map(p => radio('priority', p, priorities[p].label, priorities[p].hint))}</fieldset>
    <Field label="Коротко, в чём суть"><input value={v.title} maxLength={200} onChange={e => setV({ ...v, title: e.target.value })} /></Field>
    <Field label="Подробности"><textarea rows={6} maxLength={10000} value={v.body} onChange={e => setV({ ...v, body: e.target.value })} placeholder="Для ошибки: что вы делали, что получилось и что ожидали увидеть" /></Field>
    {error && <p className="error" role="alert">{error}</p>}
  </Modal>
}

/** Текст задания. Имена сотрудников в него не попадают: его отправляют за пределы организации. */
function template(items: Item[], version: string, names: string[]) {
  const hide = (s: string) => split(s, names).map(p => typeof p === 'string' ? p : '@сотрудник').join('')
  const lines = ['ЗАДАНИЕ НА ДОРАБОТКУ ПРИЛОЖЕНИЯ «КОРПОРАТИВНАЯ ВИКИ»', `Текущая версия: ${version}`, `Дата выгрузки: ${date(Date.now() / 1000)}`, `Пунктов: ${items.length}`, '',
    'Выполни все пункты ниже и собери новый релиз.', 'Требования к релизу:', '- новая версия совместима с данными и резервными копиями прежних версий;', '- обновление для пользователя максимально простое;', '- для каждого пункта есть проверка, в описании релиза перечислено, что сделано.']
  let i = 0
  for (const p of order) {
    const part = items.filter(f => f.priority === p)
    if (!part.length) continue
    lines.push('', `=== ${priorities[p].label.toUpperCase()} (${part.length}) ===`)
    for (const f of part) {
      lines.push('', `${++i}. [${kinds[f.kind]}] ${hide(f.title)}`, `   Обращение №${f.id} от ${date(f.at)}`)
      if (f.body) lines.push('   Описание:', ...hide(f.body).split(/\r?\n/).map(l => `     ${l}`))
      if (f.comments.length) lines.push('   Комментарии:', ...f.comments.map(c => `     - ${hide(c.text).replace(/\r?\n/g, ' ')}`))
    }
  }
  return lines.join('\n') + '\n'
}

function Export({ items, onClose }: { items: Item[]; onClose: () => void }) {
  const { me } = useApp()
  const names = useNames()
  const ui = useUi()
  const [text, setText] = useState(() => template(items, me.version, names))
  const area = useRef<HTMLTextAreaElement>(null)
  const copy = async () => {
    try { await navigator.clipboard.writeText(text) } catch { area.current?.select(); document.execCommand('copy') } // без HTTPS буфер обмена доступен только так
    ui.toast('Скопировано')
  }
  const save = () => {
    const d = new Date(), a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob(['\ufeff' + text.replace(/\r?\n/g, '\r\n')], { type: 'text/plain;charset=utf-8' }))
    a.download = `corp-wiki-zadanie-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.txt`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
  }
  return <Modal wide title="Задание на доработку" onClose={onClose} footer={<><Button icon={<Copy size={15} />} onClick={() => void copy()}>Скопировать</Button><Button kind="primary" icon={<Download size={15} />} onClick={save}>Сохранить в файл</Button></>}>
    <p className="hint">Текст можно поправить перед отправкой. Имена авторов и упомянутых сотрудников не включены.</p>
    <textarea ref={area} className="fb-text" rows={18} value={text} onChange={e => setText(e.target.value)} aria-label="Текст задания" />
  </Modal>
}

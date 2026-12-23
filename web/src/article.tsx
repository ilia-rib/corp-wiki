import { useEffect, useState } from 'react'
import { Check as CheckIcon, Download, Eye, FileDown, FolderInput, History, Lock, MessageSquare, MoreHorizontal, Pencil, Printer, RotateCcw, Send, Star, Trash2, Undo2, Upload, UserRoundPen, X } from 'lucide-react'
import { ago, api, date, dateTime, download, get, plural, post, size, type Access, type Article, type PersonRef, type Rule } from './api'
import { Avatar, Button, Empty, Field, Loading, Menu, MenuItem, Modal, StatusTag, useUi } from './ui'
import { go, Link, useApp, useData, type Org } from './state'
import { Content, scrollToId } from './content'
import { MoveDialog } from './dialogs'
import { Labels } from './tags'

export function describeRules(rules: Rule[], org: Org): string {
  if (rules.some(r => r.subject === 'all')) return 'все сотрудники'
  const out = rules.map(r => {
    switch (r.subject) {
      case 'own': return 'своё подразделение'
      case 'heads': return r.id ? `руководители: ${org.units.get(r.id)?.name ?? '—'}` : 'все руководители'
      case 'unit': return org.units.get(r.id)?.name ?? '—'
      default: return org.people.get(r.id)?.short ?? '—'
    }
  })
  return out.length ? out.join(', ') : 'автор и его руководство'
}

export function AccessSummary({ access }: { access: Access }) {
  const { org } = useApp()
  return <dl className="facts">
    <dt><Eye size={13} />Читают</dt><dd>{describeRules(access.read, org)}</dd>
    <dt><Download size={13} />Выгружают</dt><dd>{describeRules(access.export, org)}</dd>
  </dl>
}

export function Crumbs({ unit, person, parent }: { unit: number; person?: number; parent?: number }) {
  const { org } = useApp()
  const units = []
  for (let u = org.units.get(unit); u; u = org.units.get(u.parent_id)) units.unshift(u)
  const parents = []
  for (let a = org.articles.get(parent ?? 0); a; a = org.articles.get(a.parent_id)) parents.unshift(a)
  const p = org.people.get(person ?? 0)
  return <nav className="crumbs" aria-label="Путь">
    {units.map(u => <Link key={u.id} to={`/unit/${u.id}`}>{u.name}</Link>)}
    {p && <Link to={`/person/${p.id}`}>{p.short}</Link>}
    {parents.map(a => <Link key={a.id} to={`/a/${a.id}`}>{a.title}</Link>)}
  </nav>
}

export function Byline({ who, label }: { who: PersonRef; label?: string }) {
  return <span className="byline"><Avatar name={who.name} size={24} /><span>{label}<Link to={`/person/${who.id}`}>{who.name}</Link>{who.unit && <small>{who.unit}</small>}</span></span>
}

export function ArticlePage({ id, working }: { id: number; working: boolean }) {
  const { org, reload: reloadTree, me, refreshPulse } = useApp()
  const ui = useUi()
  const { data: a, error, reload } = useData<Article>(`/api/articles/${id}${working ? '?view=working' : ''}`)
  const [dialog, setDialog] = useState<'move' | 'history' | 'author' | null>(null)
  const node = org.articles.get(id)
  const fresh = node?.unread || node?.updated
  useEffect(() => { if (a && !a.working && fresh) void reloadTree() }, [a, fresh, reloadTree])
  // Кто-то изменил статью, пока она открыта: обновим вид вслед за деревом.
  useEffect(() => { if (a) document.title = `${a.title} · ${me.org_name}`; return () => { document.title = me.org_name } }, [a, me.org_name])

  if (error) return <div className="page"><Empty title={error.message}><Link to="/">На главную</Link></Empty></div>
  if (!a) return <Loading />
  const { can, open } = a
  const base = `/api/articles/${id}`
  const act = (fn: () => Promise<unknown>, done: string, to?: string) => void ui.run(async () => {
    await fn()
    await Promise.all([reloadTree(), refreshPulse()])
    if (to) await go(to); else await reload()
  }, done)
  const edit = () => void ui.run(async () => { await post(`${base}/edit`); await reloadTree(); await go(`/a/${id}/edit`) })
  const publish = () => act(() => post(`${base}/publish`, { lock: open!.lock }), 'Статья опубликована', `/a/${id}`)
  const reject = async () => {
    const comment = await ui.ask({ title: 'Отклонить статью', text: 'Автор увидит комментарий и сможет исправить текст.', ok: 'Отклонить', danger: true, input: { label: 'Что исправить', required: true, multiline: true } })
    if (comment !== null) act(() => post(`${base}/reject`, { comment }), 'Статья возвращена автору')
  }
  const unpublish = async () => {
    const own = a.author.id === me.id
    const comment = await ui.ask({ title: 'Снять с публикации', text: 'Читатели перестанут видеть статью. Она вернётся автору на доработку.', ok: 'Снять', danger: true, input: { label: 'Причина', required: !own, multiline: true } })
    if (comment !== null) act(() => post(`${base}/unpublish`, { comment }), 'Статья снята с публикации', `/a/${id}?view=working`)
  }
  const remove = async () => {
    const text = a.deleted ? 'Статья, её версии и файлы исчезнут безвозвратно.' : 'Статья попадёт в корзину. Вложенные статьи поднимутся на уровень выше.'
    if (await ui.ask({ title: a.deleted ? 'Удалить навсегда?' : 'Удалить статью?', text, ok: 'Удалить', danger: true }) !== null) act(() => api('DELETE', base), 'Статья удалена', '/')
  }

  return <article className={`page page-article ${can.export ? "" : "no-print"}`}>
    <Crumbs unit={a.unit_id} person={a.section_user_id} parent={a.parent_id} />
    <header className="art-head">
      <h1>{a.title}</h1>
      <div className="actions">
        <Button kind="ghost" aria-pressed={a.favorite} aria-label={a.favorite ? 'Убрать из избранного' : 'В избранное'} title={a.favorite ? 'Убрать из избранного' : 'В избранное'} className={a.favorite ? 'is-star' : ''} icon={<Star size={18} />}
          onClick={() => act(() => post(`${base}/favorite`, { on: !a.favorite }), a.favorite ? 'Убрано из избранного' : 'Добавлено в избранное')} />
        {can.export && <Button icon={<FileDown size={16} />} onClick={() => void ui.run(() => download(`${base}/pdf${a.working ? '?view=working' : ''}`))}>PDF</Button>}
        {can.edit && <Button icon={<Pencil size={16} />} onClick={edit}>{can.direct || a.status !== 'published' ? 'Править' : 'Предложить правку'}</Button>}
        <Menu label="Ещё" trigger={<MoreHorizontal size={18} />}>
          <MenuItem icon={<History size={15} />} onClick={() => setDialog('history')}>История</MenuItem>
          {can.export && <MenuItem icon={<Download size={15} />} onClick={() => void ui.run(() => download(`${base}/md${a.working ? '?view=working' : ''}`))}>Скачать Markdown</MenuItem>}
          {can.export && <MenuItem icon={<Printer size={15} />} onClick={() => setTimeout(print, 100)}>Печать</MenuItem>}
          {can.move && <MenuItem icon={<FolderInput size={15} />} onClick={() => setDialog('move')}>Переместить…</MenuItem>}
          {can.change_author && <MenuItem icon={<UserRoundPen size={15} />} onClick={() => setDialog('author')}>Сменить автора…</MenuItem>}
          {can.unpublish && <MenuItem icon={<Undo2 size={15} />} onClick={() => void unpublish()}>Снять с публикации…</MenuItem>}
          {can.restore && <MenuItem icon={<RotateCcw size={15} />} onClick={() => act(() => post(`${base}/restore`), 'Статья восстановлена')}>Восстановить</MenuItem>}
          {can.delete && <MenuItem danger icon={<Trash2 size={15} />} onClick={() => void remove()}>{a.deleted ? 'Удалить навсегда…' : 'Удалить…'}</MenuItem>}
        </Menu>
      </div>
    </header>
    <div className="meta">
      <Byline who={a.author} />
      {a.published_at > 0 && <span>Опубликована {date(a.published_at)}</span>}
      {a.number > 1 && !a.working && <span title={dateTime(a.approved_at ?? a.updated_at)}>Версия {a.number}, {ago(a.approved_at ?? a.updated_at)}</span>}
      {a.status === 'published' && <span>{plural(a.views, 'просмотр', 'просмотра', 'просмотров')}</span>}
      {a.status !== 'published' && <StatusTag status={a.status} />}
      {a.deleted && <span className="tag tag-rejected">В корзине</span>}
      <Labels ids={a.tags} />
    </div>

    {open && <div className={`banner banner-${open.state}`}>
      <div>
        {open.state === 'review' && <><strong>{a.status === 'published' ? 'Правка ждёт модерации' : 'Статья ждёт модерации'}</strong> с {dateTime(open.submitted_at)}. Решение принимает {a.moderators?.join(', ')}</>}
        {open.state === 'draft' && <><strong>{a.status === 'published' ? 'Есть неопубликованная правка' : 'Черновик'}</strong>, изменён {ago(open.updated_at)}. {a.status === 'published' ? 'Читатели видят прежнюю версию.' : 'Кроме автора и администратора его никто не видит.'}</>}
        {open.state === 'rejected' && <><strong>{open.decided_by?.name ?? 'Модератор'} просит доработать</strong> ({dateTime(open.decided_at)})<blockquote>{open.comment}</blockquote></>}
        {a.status === 'published' && <p>{a.working ? <Link to={`/a/${id}`}>Показать опубликованную версию</Link> : <Link to={`/a/${id}?view=working`}>Показать правку</Link>}</p>}
      </div>
      <div className="actions">
        {can.recall && <Button icon={<Undo2 size={16} />} onClick={() => act(() => post(`${base}/recall`), 'Статья отозвана с модерации')}>Отозвать</Button>}
        {can.submit && <Button kind="primary" icon={<Send size={16} />} onClick={() => act(() => post(`${base}/submit`), 'Отправлено на модерацию')}>На модерацию</Button>}
        {can.discard && <Button icon={<X size={16} />} onClick={() => void ui.ask({ title: 'Отменить правку?', text: 'Неопубликованные изменения и новые файлы пропадут. Опубликованная версия останется.', ok: 'Отменить правку', danger: true }).then(x => { if (x !== null) act(() => post(`${base}/discard`), 'Правка отменена', `/a/${id}`) })}>Отменить правку</Button>}
        {a.working && can.reject && <Button kind="danger" icon={<X size={16} />} onClick={() => void reject()}>Отклонить</Button>}
        {a.working && can.publish && <Button kind="primary" icon={<CheckIcon size={16} />} onClick={publish}>Опубликовать</Button>}
        {!a.working && can.publish && <Button kind="primary" onClick={() => void go(`/a/${id}?view=working`)}>Рассмотреть правку</Button>}
      </div>
    </div>}

    <div className="art-cols">
      <div className="art-main">
        {a.working && a.status === 'published' && <Diff id={id} />}
        {a.html.trim() ? <Content html={a.html} /> : <p className="hint">Текста пока нет.</p>}
        {!a.deleted && <Comments id={id} can={can.comment} count={a.comments} />}
      </div>
      <aside className="art-side">
        {a.toc.length > 1 && <section><h4>Содержание</h4><nav className="toc">{a.toc.map(h => <a key={h.id} href={`#${h.id}`} style={{ paddingLeft: (h.level - Math.min(...a.toc.map(x => x.level))) * 12 }} onClick={e => { e.preventDefault(); scrollToId(h.id) }}>{h.text}</a>)}</nav></section>}
        {a.attachments.length > 0 && <section><h4>Файлы</h4>{a.attachments.map(f => <div key={f.id} className="file"><span title={f.name}>{f.name}<small>{size(f.size)}{!f.published && ' · новый'}</small></span>
          {can.export ? <Button kind="ghost" aria-label={`Скачать ${f.name}`} title="Скачать" icon={<Download size={15} />} onClick={() => void ui.run(() => download(`${f.url}?download=1`))} /> : <Lock size={14} aria-label="Выгрузка закрыта автором" />}</div>)}</section>}
        <section><h4>Доступ</h4><AccessSummary access={a.access} />{!can.export && <p className="hint"><Lock size={12} /> Вам доступно чтение без выгрузки.</p>}</section>
      </aside>
    </div>
    {dialog === 'move' && <MoveDialog id={id} onClose={() => setDialog(null)} onDone={() => void reload()} />}
    {dialog === 'history' && <HistoryDialog a={a} onClose={() => setDialog(null)} />}
    {dialog === 'author' && <AuthorDialog a={a} onClose={() => setDialog(null)} onDone={() => void Promise.all([reload(), reloadTree()])} />}
  </article>
}

function AuthorDialog({ a, onClose, onDone }: { a: Article; onClose: () => void; onDone: () => void }) {
  const { org } = useApp()
  const ui = useUi()
  const [id, setId] = useState(a.author.id)
  return <Modal title="Сменить автора" onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button kind="primary" onClick={() => void ui.run(async () => { await post(`/api/articles/${a.id}/author`, { author_id: id }); onDone(); onClose() }, 'Автор изменён')}>Сохранить</Button></>}>
    <p className="hint">Автор указывается в статье, в PDF и в отчётах. Смена записывается в журнал.</p>
    <Field label="Автор"><select value={id} onChange={e => setId(+e.target.value)}>{[...org.people.values()].map(p => <option key={p.id} value={p.id}>{p.name}{p.unit_id ? ` — ${org.units.get(p.unit_id)?.name}` : ''}</option>)}</select></Field>
  </Modal>
}

const actionName: Record<string, string> = { submitted: 'отправил(а) на модерацию', recalled: 'отозвал(а) с модерации', published: 'опубликовал(а)', updated: 'опубликовал(а) правку', rejected: 'отклонил(а)', unpublished: 'снял(а) с публикации' }
interface Revision { number: number; title: string; content: string; html: string; tags: number[]; editor: string; at: number }

function HistoryDialog({ a, onClose }: { a: Article; onClose: () => void }) {
  const { data } = useData<{ action: string; number: number; actor: string; comment: string; at: number; viewable: boolean }[]>(`/api/articles/${a.id}/history`)
  const [v, setV] = useState<Revision | null>(null)
  const ui = useUi()
  const open = (n: number) => void ui.run(async () => setV(await get<Revision>(`/api/articles/${a.id}/revisions/${n}`)))
  return <Modal wide title={v ? `Версия ${v.number} от ${dateTime(v.at)}` : 'История статьи'} onClose={onClose} footer={v && <Button onClick={() => setV(null)}>К списку</Button>}>
    {v ? <><h2>{v.title}</h2><Labels ids={v.tags} /><Content html={v.html} /></> : !data ? <Loading /> : data.length === 0 ? <p className="hint">Статью ещё не отправляли на модерацию.</p> :
      <ol className="history">{data.map((h, i) => <li key={i} className={`h-${h.action}`}><div><strong>{h.actor}</strong> {actionName[h.action]} версию {h.number}{h.viewable && <> · <button type="button" className="link" onClick={() => open(h.number)}>показать</button></>}<time>{dateTime(h.at)}</time></div>{h.comment && <blockquote>{h.comment}</blockquote>}</li>)}</ol>}
  </Modal>
}

/** Построчное сравнение правки с опубликованной версией. */
export function lineDiff(a: string, b: string): { t: ' ' | '+' | '-'; s: string }[] {
  const x = a.split('\n'), y = b.split('\n')
  let from = 0, ex = x.length, ey = y.length
  while (from < ex && from < ey && x[from] === y[from]) from++
  while (ex > from && ey > from && x[ex - 1] === y[ey - 1]) { ex--; ey-- }
  const p = x.slice(from, ex), q = y.slice(from, ey)
  const mid: { t: ' ' | '+' | '-'; s: string }[] = []
  if (p.length * q.length > 4_000_000) mid.push(...p.map(s => ({ t: '-' as const, s })), ...q.map(s => ({ t: '+' as const, s })))
  else {
    const w = q.length + 1, m = new Uint32Array((p.length + 1) * w)
    for (let i = p.length - 1; i >= 0; i--) for (let j = q.length - 1; j >= 0; j--) m[i * w + j] = p[i] === q[j] ? m[(i + 1) * w + j + 1] + 1 : Math.max(m[(i + 1) * w + j], m[i * w + j + 1])
    let i = 0, j = 0
    while (i < p.length || j < q.length) {
      if (i < p.length && j < q.length && p[i] === q[j]) { mid.push({ t: ' ', s: p[i] }); i++; j++ }
      else if (i < p.length && (j >= q.length || m[(i + 1) * w + j] >= m[i * w + j + 1])) mid.push({ t: '-', s: p[i++] })
      else mid.push({ t: '+', s: q[j++] })
    }
  }
  return [...x.slice(0, from).map(s => ({ t: ' ' as const, s })), ...mid, ...x.slice(ex).map(s => ({ t: ' ' as const, s }))]
}

function Diff({ id }: { id: number }) {
  const { org } = useApp()
  const [d, setD] = useState<{ lines: ReturnType<typeof lineDiff>; notes: string[] } | null>(null)
  useEffect(() => {
    let on = true
    void Promise.all([get<Article>(`/api/articles/${id}`), get<Article>(`/api/articles/${id}?view=working`)]).then(([l, w]) => {
      if (!on) return
      const notes: string[] = []
      if (l.title !== w.title) notes.push(`Заголовок: «${l.title}» → «${w.title}»`)
      for (const [k, n] of [['read', 'Читают'], ['export', 'Выгружают']] as const) {
        const p = describeRules(l.access[k], org), q = describeRules(w.access[k], org)
        if (p !== q) notes.push(`${n}: ${p} → ${q}`)
      }
      const names = (ids: number[]) => ids.flatMap(t => org.tags.get(t)?.name ?? []).join(', ') || 'нет'
      if (names(l.tags) !== names(w.tags)) notes.push(`Теги: ${names(l.tags)} → ${names(w.tags)}`)
      const had = new Set(l.attachments.map(f => f.id)), has = new Set(w.attachments.map(f => f.id))
      w.attachments.forEach(f => { if (!had.has(f.id)) notes.push(`Новый файл: ${f.name}`) })
      l.attachments.forEach(f => { if (!has.has(f.id)) notes.push(`Удаляется файл: ${f.name}`) })
      setD({ lines: lineDiff(l.content ?? '', w.content ?? ''), notes })
    }).catch(() => { /* основную ошибку покажет страница */ })
    return () => { on = false }
  }, [id, org])
  if (!d) return null
  const near = new Set<number>()
  d.lines.forEach((l, i) => { if (l.t !== ' ') for (let k = i - 2; k <= i + 2; k++) near.add(k) })
  return <details className="diff" open><summary>Что изменилось</summary>
    {d.notes.map(n => <p key={n}>{n}</p>)}
    {near.size === 0 && d.notes.length === 0 && <p className="hint">Изменений пока нет.</p>}
    {near.size > 0 && <pre>{d.lines.map((l, i) => near.has(i) ? <div key={i} className={l.t === '+' ? 'add' : l.t === '-' ? 'del' : ''}>{l.t} {l.s}</div> : near.has(i - 1) ? <div key={i} className="skip">…</div> : null)}</pre>}
  </details>
}

interface Comment { id: number; user: PersonRef; text: string; at: number; updated_at: number; mine: boolean; can_delete: boolean }
function Comments({ id, can, count }: { id: number; can: boolean; count: number }) {
  const { data, reload } = useData<Comment[]>(`/api/articles/${id}/comments`)
  const [text, setText] = useState('')
  const ui = useUi()
  if (!can && count === 0) return null
  const send = () => void ui.run(async () => { await post(`/api/articles/${id}/comments`, { text }); setText(''); await reload() })
  return <section className="comments"><h3><MessageSquare size={17} />Комментарии{data && data.length > 0 ? ` (${data.length})` : ''}</h3>
    {data?.map(c => <div key={c.id} className="comment"><Avatar name={c.user.name} /><div>
      <header><strong>{c.user.name}</strong><time title={dateTime(c.at)}>{ago(c.at)}{c.updated_at > 0 && ', изменён'}</time>
        {(c.mine || c.can_delete) && <Menu label="Действия с комментарием" trigger={<MoreHorizontal size={15} />}>
          {c.mine && can && <MenuItem icon={<Pencil size={15} />} onClick={() => void ui.ask({ title: 'Изменить комментарий', ok: 'Сохранить', input: { label: 'Текст', multiline: true, required: true, value: c.text } }).then(t => { if (t !== null) void ui.run(async () => { await api('PATCH', `/api/comments/${c.id}`, { text: t }); await reload() }) })}>Изменить</MenuItem>}
          {c.can_delete && <MenuItem danger icon={<Trash2 size={15} />} onClick={() => void ui.ask({ title: 'Удалить комментарий?', ok: 'Удалить', danger: true }).then(x => { if (x !== null) void ui.run(async () => { await api('DELETE', `/api/comments/${c.id}`); await reload() }) })}>Удалить</MenuItem>}
        </Menu>}</header>
      <p>{c.text}</p></div></div>)}
    {can && <form onSubmit={e => { e.preventDefault(); if (text.trim()) send() }}><textarea rows={2} value={text} onChange={e => setText(e.target.value)} placeholder="Написать комментарий" aria-label="Комментарий" onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && text.trim()) send() }} />
      {text.trim() && <Button kind="primary" type="submit" icon={<Upload size={15} />}>Отправить</Button>}</form>}
  </section>
}

import { Fragment, useMemo } from 'react'
import { CheckCheck, FilePen, FileText, MessageSquareWarning, RotateCcw, Trash2, UserRound, UserRoundCog } from 'lucide-react'
import { ago, api, dateTime, plural, post, roleName, type ListItem } from './api'
import { Avatar, Button, Empty, Loading, StatusTag, useUi } from './ui'
import { Link, sectionKey, useApp, useData } from './state'
import { Crumbs } from './article'

function Snippet({ s }: { s: string }) {
  return <p className="snippet">{s.split(/(\x01[^\x02]*\x02)/).map((p, i) => <Fragment key={i}>{p[0] === '\x01' ? <mark>{p.slice(1, -1)}</mark> : p}</Fragment>)}</p>
}

export function Rows({ items, extra, link }: { items: ListItem[]; extra?: (x: ListItem) => React.ReactNode; link?: (x: ListItem) => string }) {
  return <ul className="rows">{items.map(x => <li key={x.id} className={x.unread ? 'is-unread' : ''}>
    {x.status === 'published' ? <FileText size={18} /> : <FilePen size={18} className={`st-${x.status}`} />}
    <div className="grow"><Link to={link?.(x) ?? `/a/${x.id}`} className="row-title">{x.title}</Link>
      <small>{x.author} · {x.unit}</small>
      {x.snippet && <Snippet s={x.snippet} />}
      {(x.status === 'rejected' || x.open_state === 'rejected') && x.comment && <p className="remark"><MessageSquareWarning size={14} />{x.comment}</p>}</div>
    <div className="row-end">{x.status !== 'published' ? <StatusTag status={x.status} /> : x.open_state ? <span className={`tag tag-${x.open_state}`}>{x.open_state === 'review' ? 'Правка на модерации' : x.open_state === 'rejected' ? 'Правка отклонена' : 'Есть правка'}</span> : null}
      <time title={dateTime(x.updated_at)}>{ago(x.updated_at)}</time>{extra?.(x)}</div>
  </li>)}</ul>
}

function ListPage({ title, url, empty, hint, link }: { title: string; url: string; empty: string; hint?: string; link?: (x: ListItem) => string }) {
  const { data } = useData<ListItem[]>(url)
  return <div className="page"><h1>{title}</h1>{!data ? <Loading /> : data.length ? <Rows items={data} link={link} /> : <Empty title={empty}>{hint}</Empty>}</div>
}

export const Favorites = () => <ListPage title="Избранное" url="/api/articles?filter=favorite" empty="В избранном пусто" hint="Отметьте статью звёздочкой, и она появится здесь." />

const draftLink = (x: ListItem) => x.open_state ? `/a/${x.id}?view=working` : `/a/${x.id}`

export function Mine() {
  const { data } = useData<ListItem[]>('/api/articles?filter=mine')
  if (!data) return <Loading />
  const groups: [string, ListItem[]][] = [
    ['Нужно доработать', data.filter(x => x.open_state === 'rejected')],
    ['На модерации', data.filter(x => x.open_state === 'review')],
    ['Черновики', data.filter(x => x.open_state === 'draft')],
    ['Опубликованы', data.filter(x => !x.open_state)],
  ]
  return <div className="page"><h1>Мои статьи</h1>
    {data.length === 0 && <Empty title="Вы ещё не написали ни одной статьи">Нажмите «Статья» над структурой слева.</Empty>}
    {groups.map(([t, l]) => l.length > 0 && <section key={t}><h2>{t} <span className="muted">{l.length}</span></h2><Rows items={l} link={draftLink} /></section>)}
  </div>
}

export function Unread() {
  const { data, reload } = useData<ListItem[]>('/api/articles?filter=unread')
  const { reload: tree } = useApp()
  const ui = useUi()
  return <div className="page"><header className="page-head"><h1>Непрочитанные</h1>{data && data.length > 0 && <Button icon={<CheckCheck size={16} />} onClick={() => void ui.run(async () => { await post('/api/read-all'); await Promise.all([reload(), tree()]) }, 'Отмечено прочитанным')}>Прочитать всё</Button>}</header>
    {!data ? <Loading /> : data.length ? <Rows items={data} /> : <Empty title="Всё прочитано">Новые статьи появятся здесь и на значках в структуре.</Empty>}</div>
}

export function SearchPage({ q }: { q: string }) {
  const { data } = useData<ListItem[]>(q ? `/api/search?q=${encodeURIComponent(q)}` : null)
  return <div className="page"><h1>Поиск: {q}</h1>{!data ? <Loading /> : <><p className="hint">{data.length ? `Найдено: ${plural(data.length, 'статья', 'статьи', 'статей')}` : ''}</p>
    {data.length ? <Rows items={data} /> : <Empty title="Ничего не нашлось">Попробуйте меньше слов. Формы слова учитываются сами: «регламент» найдёт и «регламенты».</Empty>}</>}</div>
}

export function Home() {
  const { me, org } = useApp()
  const { data } = useData<ListItem[]>('/api/articles')
  const { data: mine } = useData<ListItem[]>('/api/articles?filter=mine')
  const { data: unread } = useData<ListItem[]>('/api/articles?filter=unread')
  const rest = data?.filter(x => !x.unread).slice(0, 20) ?? []
  const fix = mine?.filter(x => x.open_state === 'rejected') ?? []
  if (org.units.size === 0 && me.role === 'admin') return <div className="page"><h1>Начните со структуры</h1>
    <ol className="steps"><li>Создайте направление кнопкой «Подразделение верхнего уровня» слева внизу.</li><li>Добавьте в него отделы через меню «⋯» рядом с направлением.</li><li>В разделе <Link to="/people">Люди</Link> заведите руководителей. Сотрудников своего отдела они добавят сами.</li></ol></div>
  return <div className="page"><h1>{me.org_name}</h1>
    {fix.length > 0 && <section><h2>Нужно доработать</h2><Rows items={fix} link={draftLink} /></section>}
    {unread && unread.length > 0 && <section><h2>Новое для вас <span className="muted">{unread.length}</span></h2><Rows items={unread.slice(0, 8)} />{unread.length > 8 && <Link to="/unread">Показать все</Link>}</section>}
    {!data ? <Loading /> : data.length === 0 ? <Empty title="Опубликованных статей пока нет" /> : rest.length > 0 && <section><h2>Недавно обновлены</h2><Rows items={rest} /></section>}
  </div>
}

export function UnitPage({ id }: { id: number }) {
  const { org } = useApp()
  const { data } = useData<ListItem[]>(`/api/articles?unit_id=${id}`)
  const u = org.units.get(id)
  if (!u) return <div className="page"><Empty title="Подразделение не найдено" /></div>
  const subs = org.childUnits.get(id) ?? [], staff = (org.staff.get(id) ?? []).filter(p => p.active)
  const own = org.childArticles.get(sectionKey(id, 0, 0)) ?? []
  return <div className="page"><Crumbs unit={u.parent_id} /><h1>{u.name}</h1><p className="muted">{u.kind}</p>{u.description && <p className="pre">{u.description}</p>}
    {subs.length > 0 && <section><h2>Подразделения</h2><div className="cards">{subs.map(s => <Link key={s.id} to={`/unit/${s.id}`} className="card"><strong>{s.name}</strong><small>{s.kind}</small></Link>)}</div></section>}
    {staff.length > 0 && <section><h2>Сотрудники</h2><div className="cards">{staff.sort((a, b) => (a.role === 'head' ? 0 : 1) - (b.role === 'head' ? 0 : 1)).map(p => <Link key={p.id} to={`/person/${p.id}`} className="card card-person"><Avatar name={p.name} size={34} /><span><strong>{p.name}</strong><small>{p.job_title || roleName[p.role]}</small></span></Link>)}</div></section>}
    {own.length > 0 && <section><h2>Общий раздел</h2><ul className="plain">{own.map(a => <li key={a.id}><Link to={`/a/${a.id}`}><FileText size={15} />{a.title}</Link></li>)}</ul></section>}
    <section><h2>Обновления</h2>{!data ? <Loading /> : data.length ? <Rows items={data} /> : <Empty title="Опубликованных статей пока нет" />}</section>
  </div>
}

export function PersonPage({ id }: { id: number }) {
  const { org } = useApp()
  const { data } = useData<ListItem[]>(`/api/articles?author_id=${id}`)
  const p = org.people.get(id)
  if (!p) return <div className="page"><Empty title="Сотрудник не найден" /></div>
  return <div className="page">{p.unit_id > 0 && <Crumbs unit={p.unit_id} />}
    <div className="person-head"><Avatar name={p.name} size={56} /><div><h1>{p.name}</h1><p className="muted">{p.role === 'head' ? <UserRoundCog size={14} /> : <UserRound size={14} />} {[p.job_title, roleName[p.role]].filter(Boolean).join(' · ')}{!p.active && ' · учётная запись заблокирована'}</p></div></div>
    <section><h2>Статьи</h2>{!data ? <Loading /> : data.length ? <Rows items={data} /> : <Empty title="Доступных вам статей нет" />}</section>
  </div>
}

interface QueueItem { id: number; title: string; author: string; unit: string; submitted_at: number; is_edit: boolean; direct: boolean; moderators: string }
export function Moderation() {
  const { data } = useData<QueueItem[]>('/api/moderation')
  const [mine, rest] = useMemo(() => [data?.filter(x => x.direct) ?? [], data?.filter(x => !x.direct) ?? []], [data])
  if (!data) return <Loading />
  const list = (l: QueueItem[]) => <ul className="rows">{l.map(x => <li key={x.id}><FilePen size={18} className="st-review" /><div className="grow"><Link className="row-title" to={`/a/${x.id}?view=working`}>{x.title}</Link><small>{x.author} · {x.unit}</small></div>
    <div className="row-end"><span className="tag tag-review">{x.is_edit ? 'Правка' : 'Новая статья'}</span><time title={dateTime(x.submitted_at)}>ждёт {ago(x.submitted_at).replace(' назад', '')}</time>{!x.direct && x.moderators && <small>решает {x.moderators}</small>}</div></li>)}</ul>
  return <div className="page"><h1>Модерация</h1>
    {mine.length ? <section><h2>Ждут вашего решения <span className="muted">{mine.length}</span></h2>{list(mine)}</section> : <Empty title="Вашего решения ничего не ждёт" />}
    {rest.length > 0 && <section><h2>У других руководителей <span className="muted">{rest.length}</span></h2><p className="hint">Вы можете вмешаться, если руководитель отсутствует.</p>{list(rest)}</section>}
  </div>
}

export function Trash() {
  const { data, reload } = useData<ListItem[]>('/api/articles?filter=trash')
  const { me, reload: tree } = useApp()
  const ui = useUi()
  return <div className="page"><h1>Корзина</h1><p className="hint">Удалённые статьи можно вернуть. Навсегда их удаляет только администратор.</p>
    {!data ? <Loading /> : data.length === 0 ? <Empty title="Корзина пуста" /> : <Rows items={data} extra={x => <>
      <Button icon={<RotateCcw size={15} />} onClick={() => void ui.run(async () => { await post(`/api/articles/${x.id}/restore`); await Promise.all([reload(), tree()]) }, 'Статья восстановлена')}>Вернуть</Button>
      {me.role === 'admin' && <Button kind="ghost" aria-label="Удалить навсегда" title="Удалить навсегда" icon={<Trash2 size={15} />} onClick={() => void ui.ask({ title: 'Удалить навсегда?', text: `«${x.title}», её версии и файлы исчезнут безвозвратно.`, ok: 'Удалить', danger: true }).then(a => { if (a !== null) void ui.run(async () => { await api('DELETE', `/api/articles/${x.id}`); await reload() }, 'Удалено') })} />}
    </>} />}</div>
}

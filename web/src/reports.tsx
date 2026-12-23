import { useState } from 'react'
import { FileDown, FileSpreadsheet, FileText } from 'lucide-react'
import { dateTime, download } from './api'
import { Button, Empty, Field, Loading, useUi } from './ui'
import { Link, useApp, useData } from './state'
import { useUnitOptions } from './dialogs'

interface Row { id: number; name: string; unit: string; published: number; updated: number; submitted: number; rejected: number; wait_hours: string; total: number; views: number }
interface Item { id: number; title: string; author: string; unit: string; at: number; action: string; comment: string; actor: string }
interface Report { period: string; scope: string; users: Row[]; units: Row[]; timeline: Row[]; articles: Item[]; rejections: Item[]; sum: Row }

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const ranges: [string, () => [Date, Date]][] = [
  ['Этот месяц', () => { const n = new Date(); return [new Date(n.getFullYear(), n.getMonth(), 1), n] }],
  ['Прошлый месяц', () => { const n = new Date(); return [new Date(n.getFullYear(), n.getMonth() - 1, 1), new Date(n.getFullYear(), n.getMonth(), 0)] }],
  ['Квартал', () => { const n = new Date(); return [new Date(n.getFullYear(), Math.floor(n.getMonth() / 3) * 3, 1), n] }],
  ['Год', () => { const n = new Date(); return [new Date(n.getFullYear(), 0, 1), n] }],
]

export function ReportsPage() {
  const { org, governs, me } = useApp()
  const ui = useUi()
  const [from, setFrom] = useState(iso(ranges[0][1]()[0]))
  const [to, setTo] = useState(iso(new Date()))
  const [unit, setUnit] = useState(0)
  const [author, setAuthor] = useState(0)
  const [tab, setTab] = useState<'users' | 'units' | 'articles' | 'rejections'>('users')
  const units = useUnitOptions(governs)
  const people = [...org.people.values()].filter(p => p.unit_id && governs(p.unit_id) && (!unit || org.within(p.unit_id, unit)))
  const q = `from=${from}&to=${to}&unit_id=${unit}&author_id=${author}`
  const { data, error } = useData<Report>(from && to ? `/api/reports?${q}` : null)
  const save = (f: string) => void ui.run(() => download(`/api/reports/export?${q}&format=${f}`))
  const num = (n: number) => n || <span className="muted">0</span>
  const table = (rows: Row[], people: boolean) => <div className="scroll"><table className="grid nums"><thead><tr><th>{people ? 'Сотрудник' : 'Подразделение'}</th><th>Новых статей</th><th>Правок</th><th>Отправлено</th><th>Отклонено</th><th title="Среднее время от отправки до решения">Ожидание, ч</th><th>Всего опубликовано</th><th>Просмотров</th></tr></thead>
    <tbody>{rows.map(r => <tr key={r.id}><td><Link to={people ? `/person/${r.id}` : `/unit/${r.id}`}>{r.name}</Link>{people && <small>{r.unit}</small>}</td><td>{num(r.published)}</td><td>{num(r.updated)}</td><td>{num(r.submitted)}</td><td>{num(r.rejected)}</td><td>{r.wait_hours}</td><td>{num(r.total)}</td><td>{num(r.views)}</td></tr>)}</tbody></table></div>
  return <div className="page page-wide">
    <header className="page-head"><h1>Отчёты</h1><div className="actions"><Button icon={<FileSpreadsheet size={16} />} onClick={() => save('xlsx')}>Excel</Button><Button icon={<FileText size={16} />} onClick={() => save('csv')}>CSV</Button><Button icon={<FileDown size={16} />} onClick={() => save('pdf')}>PDF</Button></div></header>
    <div className="filters">
      <div className="seg">{ranges.map(([n, f]) => { const [a, b] = f().map(iso); return <button key={n} type="button" aria-pressed={a === from && b === to} onClick={() => { setFrom(a); setTo(b) }}>{n}</button> })}</div>
      <Field label="С"><input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} /></Field><Field label="По"><input type="date" value={to} min={from} onChange={e => setTo(e.target.value)} /></Field>
      <Field label="Подразделение"><select value={unit} onChange={e => { setUnit(+e.target.value); setAuthor(0) }}><option value={0}>{me.role === 'admin' ? 'Все' : 'Всё моё подразделение'}</option>{units.map(u => <option key={u.id} value={u.id}>{u.label}</option>)}</select></Field>
      <Field label="Сотрудник"><select value={author} onChange={e => setAuthor(+e.target.value)}><option value={0}>Все</option>{people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
    </div>
    {error ? <Empty title={error.message} /> : !data ? <Loading /> : <>
      <div className="tiles">
        {([['Новых статей', data.sum.published], ['Правок', data.sum.updated], ['Отклонено', data.sum.rejected], ['Ожидание решения, ч', data.sum.wait_hours], ['Опубликовано всего', data.sum.total]] as const).map(([l, v]) => <div key={l} className="tile"><span>{l}</span><strong>{v}</strong></div>)}
      </div>
      <Timeline rows={data.timeline} />
      <div className="tabs" role="tablist">{([['users', 'По сотрудникам'], ['units', 'По подразделениям'], ['articles', `Публикации (${data.articles.length})`], ['rejections', `Отклонения и замечания (${data.rejections.length})`]] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'users' && table(data.users, true)}{tab === 'units' && table(data.units, false)}
      {tab === 'articles' && (data.articles.length ? <div className="scroll"><table className="grid"><thead><tr><th>Дата</th><th>Статья</th><th>Тип</th><th>Автор</th><th>Подразделение</th><th>Опубликовал</th></tr></thead><tbody>{data.articles.map((x, i) => <tr key={i}><td>{dateTime(x.at)}</td><td><Link to={`/a/${x.id}`}>{x.title}</Link></td><td>{x.action === 'published' ? 'Новая' : 'Правка'}</td><td>{x.author}</td><td>{x.unit}</td><td>{x.actor}</td></tr>)}</tbody></table></div> : <Empty title="За период публикаций не было" />)}
      {tab === 'rejections' && (data.rejections.length ? <div className="scroll"><table className="grid"><thead><tr><th>Дата</th><th>Статья</th><th>Автор</th><th>Кто решил</th><th>Комментарий</th></tr></thead><tbody>{data.rejections.map((x, i) => <tr key={i}><td>{dateTime(x.at)}</td><td>{x.title}{x.action === 'unpublished' && <small>снята с публикации</small>}</td><td>{x.author}</td><td>{x.actor}</td><td className="pre">{x.comment}</td></tr>)}</tbody></table></div> : <Empty title="Отклонений не было" />)}
    </>}
  </div>
}

/** Столбцы по дням или месяцам. Таблица ниже дублирует данные, поэтому график можно не читать. */
function Timeline({ rows }: { rows: Row[] }) {
  const [hover, setHover] = useState<number | null>(null)
  const top = Math.max(...rows.map(r => r.published + r.updated))
  if (!top || rows.length < 2) return null
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find(s => top / s <= 4) ?? 10000
  const max = Math.ceil(top / step) * step
  const W = 1000, H = 180, L = 34, B = 22, slot = (W - L) / rows.length, bar = Math.min(24, slot * 0.7), y = (n: number) => (H - B) * (1 - n / max) + 6
  const every = Math.ceil(rows.length / 12)
  const cap = (x: number, y0: number, h: number, w: number) => { const r = Math.min(4, w / 2, h); return `M${x},${y0 + h}V${y0 + r}Q${x},${y0} ${x + r},${y0}H${x + w - r}Q${x + w},${y0} ${x + w},${y0 + r}V${y0 + h}Z` }
  const h = hover === null ? null : rows[hover]
  return <figure className="chart"><figcaption><strong>Публикации по времени</strong><span className="legend"><i className="s1" />Новые статьи<i className="s2" />Правки</span></figcaption>
    <div className="plot"><svg viewBox={`0 0 ${W} ${H + 6}`} role="img" aria-label="Число новых статей и правок по времени" onPointerLeave={() => setHover(null)}>
      {Array.from({ length: max / step + 1 }, (_, i) => i * step).map(v => <g key={v}><line x1={L} x2={W} y1={y(v)} y2={y(v)} className="gridline" /><text x={L - 8} y={y(v) + 4} textAnchor="end">{v}</text></g>)}
      {rows.map((r, i) => {
        const x = L + slot * i + (slot - bar) / 2, base = y(0), a = base - y(r.published), b = base - y(r.updated), gap = a && b ? 2 : 0
        return <g key={i} onPointerEnter={() => setHover(i)}><rect x={L + slot * i} y={0} width={slot} height={H} className={hover === i ? 'hit is-on' : 'hit'} />
          {a > 0 && (b > 0 ? <rect x={x} y={base - a} width={bar} height={a} className="s1" /> : <path d={cap(x, base - a, a, bar)} className="s1" />)}
          {b > 0 && <path d={cap(x, base - a - b, Math.max(1, b - gap), bar)} className="s2" />}
          {i % every === 0 && <text x={L + slot * (i + 0.5)} y={H + 2} textAnchor="middle">{r.name}</text>}</g>
      })}
    </svg>
    {h && <div className="tip" style={{ left: `${((L + slot * (hover! + 0.5)) / W) * 100}%` }}><strong>{h.name}</strong><span>Новых статей: {h.published}</span><span>Правок: {h.updated}</span></div>}</div>
  </figure>
}

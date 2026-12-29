import { useState } from 'react'
import { Check as CheckIcon, Download, RotateCcw, ShieldCheck } from 'lucide-react'
import { api, dateTime, download, get, plural } from './api'
import { Button, Empty, Field, Loading, useUi } from './ui'
import { Link, useApp, useData } from './state'

const names: Record<string, string> = {
  login: 'Вход', login_failed: 'Неудачный вход', setup: 'Первый запуск', password_changed: 'Смена пароля', password_reset: 'Выдан новый пароль', totp_enabled: 'Включена 2FA', totp_disabled: 'Отключена 2FA', admin_reset: 'Сброс администратора с консоли',
  unit_created: 'Создано подразделение', unit_updated: 'Изменено подразделение', unit_moved: 'Перемещено подразделение', unit_deleted: 'Удалено подразделение',
  user_created: 'Создан пользователь', user_updated: 'Изменён пользователь', user_blocked: 'Заблокирован', user_unblocked: 'Разблокирован', user_deleted: 'Удалён пользователь',
  article_created: 'Создана статья', article_submitted: 'Отправлена на модерацию', article_recalled: 'Отозвана с модерации', article_published: 'Опубликована статья', article_updated: 'Опубликована правка', article_rejected: 'Отклонена', article_unpublished: 'Снята с публикации', article_edit_discarded: 'Правка отменена',
  article_deleted: 'Статья в корзине', article_restored: 'Статья восстановлена', article_purged: 'Статья удалена навсегда', article_moved: 'Статья перемещена', article_author_changed: 'Сменён автор', article_exported: 'Выгружена статья',
  tag_created: 'Создан тег', tag_renamed: 'Переименован тег', tag_promoted: 'Тег стал глобальным', tag_deleted: 'Удалён тег',
  file_uploaded: 'Загружен файл', file_removed: 'Удалён файл', file_downloaded: 'Скачан файл', comment_deleted: 'Удалён комментарий', report_exported: 'Выгружен отчёт', settings_changed: 'Изменены настройки', settings_port_changed: 'Изменён порт',
  feedback_created: 'Новое обращение', feedback_updated: 'Изменено обращение', feedback_done: 'Обращение выполнено', feedback_reopened: 'Обращение снова открыто', feedback_deleted: 'Удалено обращение', feedback_commented: 'Комментарий к обращению', feedback_comment_deleted: 'Удалён комментарий к обращению',
  backup_created: 'Создана копия', backup_downloaded: 'Скачана копия', ai_request: 'Запрос к ИИ',
}
const groups: [string, string][] = [['', 'Все события'], ['login', 'Входы'], ['login_failed', 'Неудачные входы'], ['user_', 'Пользователи'], ['password_', 'Пароли'], ['totp_', '2FA'], ['unit_', 'Структура'], ['article_', 'Статьи'], ['article_rejected', 'Отклонения'], ['article_exported', 'Выгрузки статей'], ['tag_', 'Теги'], ['file_', 'Файлы'], ['feedback_', 'Обратная связь'], ['settings_', 'Настройки'], ['backup_', 'Резервные копии']]

interface AuditRow { id: number; at: number; actor: string; ip: string; action: string; object: string; object_id: number; details: string }
interface ErrorRow { id: number; source: string; message: string; stack: string; place: string; user: string; request_id: string; count: number; first_at: number; last_at: number; resolved: boolean; note: string }

export function JournalPage() {
  const { pulse } = useApp()
  const [tab, setTab] = useState<'audit' | 'errors'>(pulse.errors ? 'errors' : 'audit')
  return <div className="page page-wide"><h1>Журнал</h1>
    <div className="tabs" role="tablist"><button type="button" role="tab" aria-selected={tab === 'audit'} onClick={() => setTab('audit')}>Действия</button><button type="button" role="tab" aria-selected={tab === 'errors'} onClick={() => setTab('errors')}>Ошибки системы{pulse.errors ? ` (${pulse.errors})` : ''}</button></div>
    {tab === 'audit' ? <Audit /> : <Errors />}</div>
}

function Audit() {
  const ui = useUi()
  const { org } = useApp()
  const [f, setF] = useState({ action: '', actor_id: '', from: '', to: '', q: '' })
  const query = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString()
  const { data } = useData<AuditRow[]>(`/api/audit?${query}`)
  const [more, setMore] = useState<{ key: string; rows: AuditRow[]; end: boolean }>({ key: '', rows: [], end: false })
  const tail = more.key === query ? more : { rows: [], end: false }
  const rows = [...(data ?? []), ...tail.rows]
  const verify = () => void ui.run(async () => {
    const r = await get<{ ok: boolean; checked: number; at?: number; broken_id?: number }>('/api/audit/verify')
    if (r.ok) ui.toast(`Журнал цел: проверено ${plural(r.checked, 'запись', 'записи', 'записей')}`)
    else ui.toast(`Журнал изменён в обход системы: запись №${r.broken_id} от ${dateTime(r.at!)}`, 'error')
  })
  return <>
    <div className="filters">
      <Field label="События"><select value={f.action} onChange={e => setF({ ...f, action: e.target.value })}>{groups.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
      <Field label="Кто"><select value={f.actor_id} onChange={e => setF({ ...f, actor_id: e.target.value })}><option value="">Все</option>{[...org.people.values()].map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      <Field label="С"><input type="date" value={f.from} onChange={e => setF({ ...f, from: e.target.value })} /></Field><Field label="По"><input type="date" value={f.to} onChange={e => setF({ ...f, to: e.target.value })} /></Field>
      <Field label="Текст или адрес"><input type="search" value={f.q} onChange={e => setF({ ...f, q: e.target.value })} /></Field>
      <span className="grow" /><Button icon={<ShieldCheck size={16} />} onClick={verify}>Проверить целостность</Button><Button icon={<Download size={16} />} onClick={() => void ui.run(() => download(`/api/audit/export?${query}`))}>CSV</Button>
    </div>
    {!data ? <Loading /> : rows.length === 0 ? <Empty title="Записей нет" /> : <div className="scroll"><table className="grid"><thead><tr><th>Время</th><th>Кто</th><th>Адрес</th><th>Действие</th><th>Подробности</th></tr></thead><tbody>{rows.map(r => <tr key={r.id} className={r.action === 'login_failed' ? 'is-warn' : ''}><td className="nowrap">{dateTime(r.at)}</td><td>{r.actor}</td><td>{r.ip}</td><td>{names[r.action] ?? r.action}</td><td>{r.object === 'article' ? <Link to={`/a/${r.object_id}`}>{r.details || `Статья ${r.object_id}`}</Link> : r.object === 'feedback' ? <Link to={`/feedback?id=${r.object_id}`}>{r.details || `Обращение ${r.object_id}`}</Link> : r.details}</td></tr>)}</tbody></table></div>}
    {rows.length >= 200 && !tail.end && <Button onClick={() => void ui.run(async () => { const l = await get<AuditRow[]>(`/api/audit?${query}&before=${rows.at(-1)!.id}`); setMore({ key: query, rows: [...tail.rows, ...l], end: l.length < 200 }) })}>Показать ещё</Button>}
  </>
}

function Errors() {
  const ui = useUi()
  const { refreshPulse } = useApp()
  const [done, setDone] = useState(false)
  const { data, reload } = useData<ErrorRow[]>(`/api/errors?resolved=${done ? 1 : 0}`)
  const set = (e: ErrorRow, resolved: boolean, note = e.note) => void ui.run(async () => { await api('PATCH', `/api/errors/${e.id}`, { resolved, note }); await Promise.all([reload(), refreshPulse()]) })
  return <>
    <div className="filters"><div className="seg"><button type="button" aria-pressed={!done} onClick={() => setDone(false)}>Не разобраны</button><button type="button" aria-pressed={done} onClick={() => setDone(true)}>Разобраны</button></div><span className="grow" /><Button icon={<Download size={16} />} onClick={() => void ui.run(() => download('/api/logs'))}>Скачать полный лог</Button></div>
    <p className="hint">Сюда попадают сбои сервера и браузеров пользователей. Одинаковые собраны в одну запись. Если разобранная ошибка повторится, она вернётся в список.</p>
    {!data ? <Loading /> : data.length === 0 ? <Empty title={done ? 'Разобранных ошибок нет' : 'Ошибок нет'} /> : data.map(e => <details key={e.id} className="err"><summary><span className="tag">{e.source === 'server' ? 'Сервер' : e.source === 'browser' ? 'Браузер' : 'ИИ'}</span><strong>{e.message}</strong><span className="muted">{plural(e.count, 'раз', 'раза', 'раз')}, последний {dateTime(e.last_at)}</span></summary>
      <dl className="facts"><dt>Где</dt><dd>{e.place}</dd><dt>У кого</dt><dd>{e.user || '—'}</dd><dt>Номер запроса</dt><dd>{e.request_id || '—'}</dd><dt>Впервые</dt><dd>{dateTime(e.first_at)}</dd></dl>
      {e.stack && <pre>{e.stack}</pre>}
      <Field label="Заметка: причина и что сделано"><textarea rows={2} defaultValue={e.note} onBlur={x => { if (x.target.value !== e.note) set(e, e.resolved, x.target.value) }} /></Field>
      {e.resolved ? <Button icon={<RotateCcw size={15} />} onClick={() => set(e, false)}>Вернуть в работу</Button> : <Button kind="primary" icon={<CheckIcon size={15} />} onClick={() => set(e, true)}>Разобрано</Button>}</details>)}
  </>
}

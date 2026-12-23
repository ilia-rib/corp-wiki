import { useMemo, useState } from 'react'
import { Ban, KeyRound, MoreHorizontal, Pencil, RotateCcw, ShieldOff, Trash2, UserPlus } from 'lucide-react'
import { api, ago, employeePerms, headPerms, permName, post, roleName, type Role, type UserRow } from './api'
import { Avatar, Button, Check, Empty, Field, Loading, Menu, MenuItem, Modal, useUi } from './ui'
import { Link, useApp, useData } from './state'
import { useUnitOptions } from './dialogs'

interface Creds { login: string; password: string; name: string }

export function PeoplePage({ unit, create }: { unit: number; create: boolean }) {
  const { me, org, governs, reload: tree } = useApp()
  const ui = useUi()
  const { data, reload } = useData<UserRow[]>('/api/users')
  const [q, setQ] = useState('')
  const [u, setU] = useState(unit)
  const [form, setForm] = useState<UserRow | 'new' | null>(create ? 'new' : null)
  const [creds, setCreds] = useState<Creds | null>(null)
  const units = useUnitOptions(governs)
  const list = useMemo(() => data?.filter(x => (me.role === 'admin' || governs(x.unit_id)) && (!u || org.within(x.unit_id, u)) && `${x.name} ${x.login ?? ''} ${x.job_title}`.toLowerCase().includes(q.trim().toLowerCase())) ?? [], [data, u, q, me, org, governs])
  const act = (fn: () => Promise<unknown>, done: string) => void ui.run(async () => { await fn(); await Promise.all([reload(), tree()]) }, done)
  const reset = async (x: UserRow) => {
    if (await ui.ask({ title: 'Выдать новый пароль?', text: `Прежний пароль перестанет действовать, все сеансы (${x.name}) завершатся.`, ok: 'Выдать' }) === null) return
    await ui.run(async () => { const r = await post<{ login: string; password: string }>(`/api/users/${x.id}/password`); setCreds({ ...r, name: x.name }) })
  }
  const canAdd = me.perms.includes('users') && (org.units.size > 0 || me.role === 'admin')
  return <div className="page page-wide">
    <header className="page-head"><h1>Люди</h1>{canAdd && <Button kind="primary" icon={<UserPlus size={16} />} onClick={() => setForm('new')}>Добавить</Button>}</header>
    <div className="filters"><input type="search" placeholder="ФИО, должность, логин" aria-label="Поиск людей" value={q} onChange={e => setQ(e.target.value)} />
      <select value={u} aria-label="Подразделение" onChange={e => setU(+e.target.value)}><option value={0}>Все подразделения</option>{units.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</select></div>
    {!data ? <Loading /> : list.length === 0 ? <Empty title="Никого не нашлось" /> : <div className="scroll"><table className="grid"><thead><tr><th>Сотрудник</th><th>Роль</th><th>Подразделение</th><th>Логин</th><th>Последний вход</th><th /></tr></thead>
      <tbody>{list.map(x => <tr key={x.id} className={x.active ? '' : 'is-inactive'}>
        <td><span className="who"><Avatar name={x.name} /><span><Link to={`/person/${x.id}`}>{x.name}</Link><small>{x.job_title}</small></span></span></td>
        <td>{roleName[x.role]}{!x.active && <span className="tag tag-rejected">Заблокирован</span>}{x.totp && <span className="tag" title="Двухфакторная защита включена">2FA</span>}</td>
        <td>{x.unit_id ? org.path(x.unit_id) : '—'}</td><td>{x.login ?? '—'}</td><td>{x.can_manage ? x.last_login_at ? ago(x.last_login_at) : 'не входил' : ''}</td>
        <td className="end">{(x.can_manage || x.id === me.id && me.role === 'admin') && <Menu label={`Действия: ${x.name}`} trigger={<MoreHorizontal size={16} />}>
          <MenuItem icon={<Pencil size={15} />} onClick={() => setForm(x)}>Изменить</MenuItem>
          {x.can_manage && <>
            <MenuItem icon={<KeyRound size={15} />} onClick={() => void reset(x)}>Новый пароль…</MenuItem>
            {x.totp && <MenuItem icon={<ShieldOff size={15} />} onClick={() => void ui.ask({ title: 'Сбросить 2FA?', text: 'Нужно, если человек потерял телефон и коды восстановления. Убедитесь лично, что просит именно он.', ok: 'Сбросить', danger: true }).then(v => { if (v !== null) act(() => post(`/api/users/${x.id}/reset-2fa`), '2FA сброшена') })}>Сбросить 2FA…</MenuItem>}
            {x.active ? <MenuItem danger icon={<Ban size={15} />} onClick={() => void ui.ask({ title: 'Заблокировать?', text: `${x.name} сразу потеряет доступ. Статьи и авторство сохранятся.`, ok: 'Заблокировать', danger: true }).then(v => { if (v !== null) act(() => post(`/api/users/${x.id}/active`, { active: false }), 'Учётная запись заблокирована') })}>Заблокировать…</MenuItem>
              : <MenuItem icon={<RotateCcw size={15} />} onClick={() => act(() => post(`/api/users/${x.id}/active`, { active: true }), 'Доступ возвращён')}>Разблокировать</MenuItem>}
            {me.role === 'admin' && <MenuItem danger icon={<Trash2 size={15} />} onClick={() => void ui.ask({ title: 'Удалить учётную запись?', text: 'Удалить можно только запись, за которой нет статей. В остальных случаях блокируйте.', ok: 'Удалить', danger: true }).then(v => { if (v !== null) act(() => api('DELETE', `/api/users/${x.id}`), 'Удалено') })}>Удалить…</MenuItem>}
          </>}
        </Menu>}</td></tr>)}</tbody></table></div>}
    {form && <UserDialog user={form === 'new' ? null : form} unit={u || (me.role === 'head' ? me.unit_id : 0)} onClose={() => setForm(null)} onSaved={c => { setForm(null); if (c) setCreds(c); void Promise.all([reload(), tree()]) }} />}
    {creds && <Modal title="Данные для входа" onClose={() => setCreds(null)} footer={<><Button onClick={() => void navigator.clipboard?.writeText(`Адрес: ${location.origin}\nЛогин: ${creds.login}\nПароль: ${creds.password}`).then(() => ui.toast('Скопировано'))}>Скопировать</Button><Button kind="primary" onClick={() => setCreds(null)}>Готово</Button></>}>
      <p>Передайте их лично: {creds.name}. Пароль показан один раз, при первом входе система попросит его сменить.</p>
      <dl className="creds"><dt>Логин</dt><dd>{creds.login}</dd><dt>Временный пароль</dt><dd>{creds.password}</dd></dl></Modal>}
  </div>
}

const translit: Record<string, string> = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' }
const latin = (s: string) => [...s.toLowerCase()].map(c => translit[c] ?? (/[a-z0-9-]/.test(c) ? c : '')).join('')

function UserDialog({ user, unit, onClose, onSaved }: { user: UserRow | null; unit: number; onClose: () => void; onSaved: (c?: Creds) => void }) {
  const { me, governs, org } = useApp()
  const ui = useUi()
  const self = user?.id === me.id
  const units = useUnitOptions(governs)
  const [f, setF] = useState({ last: user?.last ?? '', first: user?.first ?? '', middle: user?.middle ?? '', job_title: user?.job_title ?? '', email: user?.email ?? '', phone: user?.phone ?? '', login: user?.login ?? '', role: user?.role ?? 'employee' as Role, unit_id: user?.unit_id || unit, perms: user?.perms ?? employeePerms, move_articles: false })
  const [typed, setTyped] = useState(false)
  const set = (k: 'last' | 'first' | 'middle' | 'job_title' | 'email' | 'phone') => (e: { target: { value: string } }) => {
    const n = { ...f, [k]: e.target.value }
    if (!user && !typed) n.login = latin(n.last) + (n.first ? '.' + latin(n.first)[0] : '')
    setF(n)
  }
  // Руководителей назначает администратор или руководитель уровнем выше.
  const canHead = me.role === 'admin' || units.some(x => x.id !== me.unit_id)
  const targets = me.role === 'head' && f.role === 'head' ? units.filter(x => x.id !== me.unit_id) : units
  const available = (f.role === 'head' ? headPerms : employeePerms).filter(p => me.perms.includes(p))
  const role = (r: Role) => setF({ ...f, role: r, perms: r === 'head' ? headPerms.filter(p => me.perms.includes(p)) : employeePerms, unit_id: r === 'admin' ? 0 : r === 'head' && f.unit_id === me.unit_id && me.role === 'head' ? 0 : f.unit_id })
  const busyUnit = f.role !== 'admin' && !f.unit_id
  const save = () => void ui.run(async () => {
    const body = { ...f, perms: f.perms.filter(p => available.includes(p)) }
    if (user) { await api('PATCH', `/api/users/${user.id}`, body); onSaved() }
    else { const r = await post<{ login: string; password: string }>('/api/users', body); onSaved({ ...r, name: `${f.last} ${f.first}`.trim() }) }
  }, user ? 'Сохранено' : undefined)
  return <Modal title={user ? 'Учётная запись' : 'Новый пользователь'} onClose={onClose} footer={<><Button onClick={onClose}>Отмена</Button><Button kind="primary" disabled={!f.last.trim() || !user && f.login.length < 3 || !self && busyUnit} onClick={save}>{user ? 'Сохранить' : 'Создать'}</Button></>}>
    <div className="cols"><Field label="Фамилия"><input autoFocus value={f.last} onChange={set('last')} /></Field><Field label="Имя"><input value={f.first} onChange={set('first')} /></Field></div>
    <div className="cols"><Field label="Отчество"><input value={f.middle} onChange={set('middle')} /></Field><Field label="Должность"><input value={f.job_title} onChange={set('job_title')} /></Field></div>
    <div className="cols"><Field label="Почта"><input type="email" value={f.email} onChange={set('email')} /></Field><Field label="Телефон"><input value={f.phone} onChange={set('phone')} /></Field></div>
    {!self && <>
      <div className="cols"><Field label="Роль"><select value={f.role} onChange={e => role(e.target.value as Role)}><option value="employee">Сотрудник</option>{canHead && <option value="head">Руководитель</option>}{me.role === 'admin' && <option value="admin">Администратор</option>}</select></Field>
        {f.role !== 'admin' && <Field label="Подразделение"><select value={f.unit_id} onChange={e => setF({ ...f, unit_id: +e.target.value })}><option value={0} disabled>Выберите…</option>{targets.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</select></Field>}</div>
      {user && user.unit_id > 0 && f.unit_id !== user.unit_id && f.unit_id > 0 && <Check checked={f.move_articles} onChange={v => setF({ ...f, move_articles: v })}>Перенести его раздел со статьями в «{org.units.get(f.unit_id)?.name}». Иначе статьи останутся в общем разделе прежнего подразделения</Check>}
      {!user && <Field label="Логин" hint="Временный пароль система придумает сама"><input value={f.login} autoComplete="off" autoCapitalize="none" onChange={e => { setTyped(true); setF({ ...f, login: e.target.value }) }} /></Field>}
      {f.role === 'admin' ? <p className="hint">Администратор имеет все права. Двухфакторная защита для него обязательна.</p> :
        <fieldset><legend>Права доступа</legend>{available.map(p => <Check key={p} checked={f.perms.includes(p)} onChange={v => setF({ ...f, perms: v ? [...f.perms, p] : f.perms.filter(x => x !== p) })}>{permName[p]}</Check>)}</fieldset>}
    </>}
  </Modal>
}

import { useState } from 'react'
import { MonitorSmartphone, ShieldCheck } from 'lucide-react'
import { ago, api, permName, post, roleName } from './api'
import { Button, Field, Loading, Modal, useUi } from './ui'
import { Link, useApp, useData } from './state'
import { PasswordForm, TotpSetup } from './login'

interface Sess { id: number; created_at: number; last_seen: number; ip: string; user_agent: string; current: boolean }
const browser = (ua: string) => `${/YaBrowser/.test(ua) ? 'Яндекс Браузер' : /Edg\//.test(ua) ? 'Edge' : /Firefox/.test(ua) ? 'Firefox' : /Chrome/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'Браузер'}, ${/Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'неизвестная система'}`

export function ProfilePage() {
  const { me, reloadMe } = useApp()
  const ui = useUi()
  const { data, reload } = useData<Sess[]>('/api/me/sessions')
  const [f, setF] = useState({ email: me.email, phone: me.phone })
  const [totp, setTotp] = useState(false)
  const [off, setOff] = useState<{ password: string; code: string } | null>(null)
  return <div className="page"><h1>{me.name}</h1><p className="muted">{[me.job_title, roleName[me.role], me.unit_path].filter(Boolean).join(' · ')}</p>
    <section className="panel"><h2>Контакты</h2><div className="cols"><Field label="Почта"><input type="email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} /></Field><Field label="Телефон"><input value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} /></Field></div>
      <Button onClick={() => void ui.run(async () => { await api('PATCH', '/api/me', f); await reloadMe() }, 'Сохранено')}>Сохранить</Button>
      <p className="hint">ФИО, должность и подразделение меняет {me.role === 'admin' ? 'администратор в разделе «Люди»' : 'ваш руководитель или администратор'}.</p></section>
    <section className="panel"><h2>Права</h2><p>{me.role === 'admin' ? 'Полный доступ' : me.perms.map(p => permName[p]).join(', ') || 'Только чтение'}</p></section>
    <section className="panel"><h2>Двухфакторная защита</h2>
      <p>{me.totp ? <><ShieldCheck size={15} /> Включена: при входе нужен код из приложения.</> : 'Выключена. С ней украденного пароля недостаточно для входа.'}</p>
      {!me.totp && <Button kind="primary" onClick={() => setTotp(true)}>Включить</Button>}
      {me.totp && !me.totp_required && <Button onClick={() => setOff({ password: '', code: '' })}>Выключить</Button>}
      {me.totp && me.totp_required && <p className="hint">{me.role === 'admin' ? <>Обязательна для администраторов. Чтобы выключить, сначала снимите требование: <Link to="/settings">Настройки → Безопасность</Link>.</> : 'Обязательна для вашей роли.'}</p>}</section>
    <section className="panel"><h2>Пароль</h2><PasswordForm me={me} onDone={() => { ui.toast('Пароль изменён, другие сеансы завершены'); void reload() }} /></section>
    <section className="panel"><h2>Активные сеансы</h2>{!data ? <Loading /> : <ul className="plain">{data.map(s => <li key={s.id}><MonitorSmartphone size={16} /><span className="grow">{browser(s.user_agent)} <span className="muted">{s.ip}, {s.current ? 'этот сеанс' : ago(s.last_seen)}</span></span>{!s.current && <Button onClick={() => void ui.run(async () => { await api('DELETE', `/api/me/sessions/${s.id}`); await reload() }, 'Сеанс завершён')}>Завершить</Button>}</li>)}</ul>}</section>
    {totp && <Modal title="Двухфакторная защита" onClose={() => { setTotp(false); void reloadMe() }}><TotpSetup onDone={() => { setTotp(false); void reloadMe() }} /></Modal>}
    {off && <Modal title="Выключить 2FA" onClose={() => setOff(null)} footer={<><Button onClick={() => setOff(null)}>Отмена</Button><Button kind="danger" disabled={!off.password || !off.code} onClick={() => void ui.run(async () => { await post('/api/me/2fa/disable', off); setOff(null); await reloadMe() }, '2FA выключена')}>Выключить</Button></>}>
      <Field label="Пароль"><input type="password" autoComplete="current-password" value={off.password} onChange={e => setOff({ ...off, password: e.target.value })} /></Field><Field label="Код из приложения"><input className="code" value={off.code} onChange={e => setOff({ ...off, code: e.target.value })} /></Field></Modal>}
  </div>
}

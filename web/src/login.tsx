import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { KeyRound, ShieldCheck } from 'lucide-react'
import { ApiError, get, post, type Me } from './api'
import { Button, Check, errorText, Field, Loading } from './ui'

interface Boot { needs_setup: boolean; org_name: string; version: string }

function Shell({ title, sub, children }: { title: string; sub?: ReactNode; children: ReactNode }) {
  return <main className="gate"><div className="gate-card"><img src="/favicon.svg" width={40} height={40} alt="" /><h1>{title}</h1>{sub && <p className="hint">{sub}</p>}{children}</div></main>
}

function useSubmit(fn: () => Promise<void>) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setError('')
    try { await fn() } catch (x) { setError(errorText(x)); if (!(x instanceof ApiError)) throw x } finally { setBusy(false) }
  }
  return { error, busy, submit }
}

export function Login({ onDone }: { onDone: () => void }) {
  const [boot, setBoot] = useState<Boot | null>(null)
  const [fail, setFail] = useState('')
  const [f, setF] = useState({ login: '', password: '', code: '' })
  const [need, setNeed] = useState(false)
  useEffect(() => { get<Boot>('/api/bootstrap').then(b => { setBoot(b); document.title = b.org_name }).catch(e => setFail(errorText(e))) }, [])
  const s = useSubmit(async () => {
    const r = await post<{ need_code?: boolean }>('/api/login', f)
    if (r.need_code) setNeed(true)
    else onDone()
  })
  if (fail) return <Shell title="Сервер недоступен" sub={fail}><Button kind="primary" onClick={() => location.reload()}>Повторить</Button></Shell>
  if (!boot) return <Loading />
  if (boot.needs_setup) return <Setup onDone={() => { setBoot({ ...boot, needs_setup: false }) }} />
  return <Shell title={boot.org_name} sub={need ? 'Введите код из приложения или код восстановления' : 'Логин и пароль выдаёт руководитель или администратор'}>
    <form onSubmit={e => void s.submit(e)}>
      {!need ? <>
        <Field label="Логин"><input autoFocus autoComplete="username" autoCapitalize="none" value={f.login} onChange={e => setF({ ...f, login: e.target.value })} /></Field>
        <Field label="Пароль"><input type="password" autoComplete="current-password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} /></Field>
      </> : <Field label="Код"><input autoFocus className="code" autoComplete="one-time-code" value={f.code} onChange={e => setF({ ...f, code: e.target.value })} /></Field>}
      {s.error && <p className="error" role="alert">{s.error}</p>}
      <Button kind="primary" type="submit" disabled={s.busy || !f.login || !f.password || need && !f.code}>Войти</Button>
      {need && <Button kind="ghost" onClick={() => { setNeed(false); setF({ ...f, code: '', password: '' }) }}>Назад</Button>}
    </form>
  </Shell>
}

function Setup({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ code: '', org_name: '', last: '', first: '', middle: '', login: '', password: '', repeat: '' })
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const s = useSubmit(async () => { await post('/api/setup', f); onDone() })
  return <Shell title="Первый запуск" sub="Создайте учётную запись администратора. Код установки напечатан в консоли сервера и лежит в файле setup-code.txt в каталоге данных.">
    <form onSubmit={e => void s.submit(e)}>
      <Field label="Код установки"><input autoFocus className="code" value={f.code} onChange={set('code')} /></Field>
      <Field label="Название организации"><input value={f.org_name} onChange={set('org_name')} placeholder="Корпоративная вики" /></Field>
      <div className="cols"><Field label="Фамилия"><input value={f.last} onChange={set('last')} /></Field><Field label="Имя"><input value={f.first} onChange={set('first')} /></Field></div>
      <Field label="Отчество"><input value={f.middle} onChange={set('middle')} /></Field>
      <Field label="Логин" hint="Латинские буквы и цифры. Не используйте admin: его подбирают первым"><input autoComplete="username" autoCapitalize="none" value={f.login} onChange={set('login')} /></Field>
      <Field label="Пароль" hint="Не короче 14 символов, минимум три вида: строчные, заглавные, цифры, знаки"><input type="password" autoComplete="new-password" value={f.password} onChange={set('password')} /></Field>
      <Field label="Пароль ещё раз"><input type="password" autoComplete="new-password" value={f.repeat} onChange={set('repeat')} /></Field>
      {f.repeat && f.repeat !== f.password && <p className="error">Пароли не совпадают</p>}
      {s.error && <p className="error" role="alert">{s.error}</p>}
      <Button kind="primary" type="submit" disabled={s.busy || !f.code || !f.last || !f.login || !f.password || f.password !== f.repeat}>Создать администратора</Button>
    </form>
  </Shell>
}

export function PasswordForm({ me, onDone }: { me: Me; onDone: () => void }) {
  const [f, setF] = useState({ old: '', new: '', repeat: '' })
  const s = useSubmit(async () => { await post('/api/me/password', f); setF({ old: '', new: '', repeat: '' }); onDone() })
  return <form onSubmit={e => void s.submit(e)}>
    <input type="text" autoComplete="username" value={me.login} readOnly hidden />
    <Field label="Текущий пароль"><input type="password" autoComplete="current-password" value={f.old} onChange={e => setF({ ...f, old: e.target.value })} /></Field>
    <Field label="Новый пароль" hint={me.simple_password ? 'Подойдёт любой, даже короткий. Чем он проще, тем легче войти под вашим именем' : `Не короче ${me.min_password} символов, минимум ${me.role === 'employee' ? 'два вида' : 'три вида'}: строчные, заглавные, цифры, знаки`}><input type="password" autoComplete="new-password" value={f.new} onChange={e => setF({ ...f, new: e.target.value })} /></Field>
    <Field label="Новый пароль ещё раз"><input type="password" autoComplete="new-password" value={f.repeat} onChange={e => setF({ ...f, repeat: e.target.value })} /></Field>
    {f.repeat && f.repeat !== f.new && <p className="error">Пароли не совпадают</p>}
    {s.error && <p className="error" role="alert">{s.error}</p>}
    <Button kind="primary" type="submit" disabled={s.busy || !f.old || !f.new || f.new !== f.repeat}>Сменить пароль</Button>
  </form>
}

export function TotpSetup({ onDone }: { onDone: () => void }) {
  const [q, setQ] = useState<{ secret: string; qr: string } | null>(null)
  const [code, setCode] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const [saved, setSaved] = useState(false)
  const [fail, setFail] = useState('')
  useEffect(() => {
    let live = true
    post<{ secret: string; qr: string }>('/api/me/2fa/start').then(x => { if (live) setQ(x) }).catch(e => setFail(errorText(e)))
    return () => { live = false }
  }, [])
  const s = useSubmit(async () => setCodes((await post<{ recovery: string[] }>('/api/me/2fa/confirm', { code })).recovery))
  if (fail) return <p className="error">{fail}</p>
  if (codes) return <div>
    <p>Сохраните коды восстановления. Каждый сработает один раз, если телефона не будет под рукой. Больше они не покажутся.</p>
    <pre className="recovery">{codes.join('\n')}</pre>
    <p><Button onClick={() => void navigator.clipboard?.writeText(codes.join('\n'))}>Скопировать</Button></p>
    <Check checked={saved} onChange={setSaved}>Коды сохранены в надёжном месте</Check>
    <Button kind="primary" disabled={!saved} onClick={onDone}>Продолжить</Button>
  </div>
  if (!q) return <Loading />
  return <form onSubmit={e => void s.submit(e)}>
    <p>Отсканируйте код приложением для одноразовых паролей: Яндекс Ключ, Google Authenticator, Aegis или другим. Интернет для этого не нужен.</p>
    <img className="qr" src={q.qr} alt="QR-код для приложения" width={200} height={200} />
    <p className="hint">Или введите ключ вручную:<br /><code>{q.secret.match(/.{1,4}/g)!.join(' ')}</code></p>
    <Field label="Код из приложения"><input className="code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value)} /></Field>
    {s.error && <p className="error" role="alert">{s.error}</p>}
    <Button kind="primary" type="submit" disabled={s.busy || code.trim().length < 6}>Подтвердить</Button>
  </form>
}

export function Pending({ me, onDone, onLogout }: { me: Me; onDone: () => void; onLogout: () => void }) {
  const [step] = useState(me.pending)
  return <Shell title={step === 'password' ? 'Придумайте свой пароль' : 'Двухфакторная защита'}
    sub={step === 'password' ? <><KeyRound size={14} /> {me.must_change ? 'Временный пароль знает тот, кто его выдал. Замените его, чтобы войти.' : 'Ваш пароль слишком простой, для вашей роли такие больше не разрешены. Замените его, чтобы войти.'}</> : <><ShieldCheck size={14} /> Для роли «{me.role === 'admin' ? 'администратор' : me.role === 'head' ? 'руководитель' : 'сотрудник'}» она обязательна.</>}>
    {step === 'password' ? <PasswordForm me={me} onDone={onDone} /> : <TotpSetup onDone={onDone} />}
    <Button kind="ghost" onClick={onLogout}>Выйти</Button>
  </Shell>
}

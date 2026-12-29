import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { BarChart3, Bell, BookOpenText, ClipboardCheck, FilePen, LogOut, Menu as MenuIcon, MessageSquareText, Moon, ScrollText, Search, Settings, Star, Sun, Tags, Trash2, UserRound, Users } from 'lucide-react'
import '@fontsource-variable/inter/wght.css'
import '@fontsource-variable/inter/wght-italic.css'
import './styles.css'
import './chroma.css'
import { ago, ApiError, get, hooks, post, reportError, type Me } from './api'
import { AppProvider, go, Link, useApp, useData, useLocation, useStored } from './state'
import { Avatar, Badge, Button, errorText, Field, Loading, Menu, MenuItem, Modal, UiProvider, useUi } from './ui'
import { Login, Pending } from './login'
import { TreePanel } from './tree'
import { ArticlePage } from './article'
import { TagsPage, tagsUrl } from './tags'
import { Favorites, Home, Mine, Moderation, PersonPage, SearchPage, Trash, UnitPage, Unread } from './lists'

const EditorPage = lazy(() => import('./editor').then(m => ({ default: m.EditorPage })))
const PeoplePage = lazy(() => import('./people').then(m => ({ default: m.PeoplePage })))
const ReportsPage = lazy(() => import('./reports').then(m => ({ default: m.ReportsPage })))
const JournalPage = lazy(() => import('./journal').then(m => ({ default: m.JournalPage })))
const SettingsPage = lazy(() => import('./settings').then(m => ({ default: m.SettingsPage })))
const FeedbackPage = lazy(() => import('./feedback').then(m => ({ default: m.FeedbackPage })))
const ProfilePage = lazy(() => import('./profile').then(m => ({ default: m.ProfilePage })))

const tagsIn = (url: URL) => [...new Set((url.searchParams.get('tags') ?? '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0))]

function Routes() {
  const loc = useLocation()
  const { me } = useApp()
  const url = new URL(loc, location.origin)
  const [, page = '', id = '', sub = ''] = url.pathname.split('/')
  const n = Number(id)
  const boss = me.role !== 'employee', admin = me.role === 'admin'
  switch (page) {
    case '': return <Home />
    case 'a': if (n) return sub === 'edit' ? <EditorPage key={n} id={n} /> : <ArticlePage key={n + url.search} id={n} working={url.searchParams.get('view') === 'working'} />; break
    case 'unit': if (n) return <UnitPage key={n} id={n} />; break
    case 'person': if (n) return <PersonPage key={n} id={n} />; break
    case 'search': return <SearchPage q={url.searchParams.get('q') ?? ''} tags={tagsIn(url)} />
    case 'tags': return <TagsPage />
    case 'mine': return <Mine />
    case 'unread': return <Unread />
    case 'favorites': return <Favorites />
    case 'profile': return <ProfilePage />
    case 'feedback': return <FeedbackPage open={Number(url.searchParams.get('id') ?? 0)} />
    case 'moderation': if (boss) return <Moderation />; break
    case 'trash': if (boss) return <Trash />; break
    case 'people': if (boss) return <PeoplePage key={url.search} unit={Number(url.searchParams.get('unit') ?? 0)} create={url.searchParams.has('new')} />; break
    case 'reports': if (boss) return <ReportsPage />; break
    case 'journal': if (admin) return <JournalPage />; break
    case 'settings': if (admin) return <SettingsPage checkPort={url.searchParams.get('port') === 'check'} />; break
  }
  return <div className="page"><h1>Страница не найдена</h1><p><Link to="/">На главную</Link></p></div>
}

function Bell_() {
  const { pulse, refreshPulse } = useApp()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const { data, reload } = useData<{ id: number; kind: string; article_id: number; feedback_id: number; text: string; at: number; read: boolean }[]>(open ? '/api/notifications' : null)
  useEffect(() => {
    if (!open) return
    const off = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', off)
    return () => document.removeEventListener('pointerdown', off)
  }, [open])
  const read = async (id: number) => { await post('/api/notifications/read', { id }); await Promise.all([refreshPulse(), reload()]) }
  return <div className="bell" ref={box}>
    <Button kind="ghost" aria-label={`Уведомления, новых: ${pulse.notifications}`} title="Уведомления" icon={<><Bell size={18} /><Badge n={pulse.notifications} /></>} onClick={() => setOpen(!open)} />
    {open && <div className="popover">
      <header><strong>Уведомления</strong>{pulse.notifications > 0 && <button type="button" className="link" onClick={() => void read(0)}>Прочитать всё</button>}</header>
      {!data ? <Loading /> : data.length === 0 ? <p className="hint pad">Пока ничего нет</p> : data.map(x =>
        <button type="button" key={x.id} className={`notice ${x.read ? '' : 'is-new'} notice-${x.kind}`} onClick={() => { setOpen(false); if (!x.read) void read(x.id); if (x.feedback_id) void go(`/feedback?id=${x.feedback_id}`); else if (x.article_id) void go(x.kind === 'review' || x.kind === 'rejected' ? `/a/${x.article_id}?view=working` : `/a/${x.article_id}`) }}>
          <span>{x.text}</span><time>{ago(x.at)}</time></button>)}
    </div>}
  </div>
}

function Shell({ onLogout }: { onLogout: () => void }) {
  const { me, pulse } = useApp()
  const loc = useLocation()
  const [side, setSide] = useStored('side', true)
  const [narrow, setNarrow] = useState(false)
  const [width, setWidth] = useStored('tree-width', 320)
  const [theme, setTheme] = useState(document.documentElement.dataset.theme)
  const [q, setQ] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => setNarrow(false), [loc])
  useEffect(() => { setQ(new URL(loc, location.origin).pathname === '/search' ? new URL(loc, location.origin).searchParams.get('q') ?? '' : '') }, [loc])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (e.key === '/' && !e.ctrlKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !t.isContentEditable) { e.preventDefault(); input.current?.focus() }
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [])
  const flip = () => { const t = theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = t; setTheme(t); try { localStorage.setItem('theme', t) } catch { /* хранилище недоступно */ } }
  const item = (to: string, icon: ReactNode, label: string, n = 0) => {
    const active = to === '/' ? loc === '/' || /^\/(a|unit|person|unread)\b/.test(loc) : loc.startsWith(to)
    return <Link to={to} className={`nav-item ${active ? 'is-active' : ''}`} aria-current={active ? 'page' : undefined}><span className="nav-icon">{icon}<Badge n={n} /></span><span>{label}</span></Link>
  }
  const boss = me.role !== 'employee'
  const resize = (e: React.PointerEvent) => {
    e.preventDefault()
    const move = (m: PointerEvent) => setWidth(Math.min(560, Math.max(240, m.clientX - 76)))
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up) }
    addEventListener('pointermove', move); addEventListener('pointerup', up)
  }
  return <div className={`app ${side ? '' : 'no-tree'} ${narrow ? 'show-tree' : ''}`} style={{ '--tree': `${width}px` } as React.CSSProperties}>
    <nav className="nav" aria-label="Разделы">
      <Link to="/" className="logo" aria-label="На главную"><img src="/favicon.svg" alt="" width={30} height={30} /></Link>
      {item('/', <BookOpenText size={20} />, 'База')}
      {item('/mine', <FilePen size={20} />, 'Мои')}
      {item('/favorites', <Star size={20} />, 'Избранное')}
      {item('/tags', <Tags size={20} />, 'Теги')}
      {item('/feedback', <MessageSquareText size={20} />, 'Обратная связь')}
      {boss && me.perms.includes('moderate') && item('/moderation', <ClipboardCheck size={20} />, 'Модерация', pulse.moderation)}
      {boss && item('/people', <Users size={20} />, 'Люди')}
      {boss && me.perms.includes('reports') && item('/reports', <BarChart3 size={20} />, 'Отчёты')}
      {boss && item('/trash', <Trash2 size={20} />, 'Корзина')}
      {me.role === 'admin' && item('/journal', <ScrollText size={20} />, 'Журнал', pulse.errors)}
      {me.role === 'admin' && item('/settings', <Settings size={20} />, 'Настройки')}
    </nav>
    <TreePanel onClose={() => setNarrow(false)} />
    <div className="splitter" onPointerDown={resize} aria-hidden />
    <div className="body">
      <header className="top">
        <Button kind="ghost" aria-label="Показать или скрыть структуру" title="Структура" icon={<MenuIcon size={18} />} onClick={() => innerWidth <= 900 ? setNarrow(!narrow) : setSide(!side)} />
        <form className="search" role="search" onSubmit={e => { e.preventDefault(); const at = new URL(loc, location.origin), tags = at.pathname === '/search' ? tagsIn(at) : []; if (q.trim() || tags.length) void go(tagsUrl(tags, q.trim())) }}>
          <Search size={16} /><input ref={input} type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Поиск по статьям и тегам" aria-label="Поиск по статьям и тегам" /><kbd>/</kbd>
        </form>
        <Button kind="ghost" aria-label="Сменить тему" title="Сменить тему" icon={theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />} onClick={flip} />
        <Bell_ />
        <Menu label="Профиль" trigger={<Avatar name={me.name} size={30} />}>
          <div className="menu-head"><strong>{me.name}</strong><span>{me.unit_path || 'Администратор'}</span></div>
          <MenuItem icon={<UserRound size={15} />} onClick={() => void go('/profile')}>Профиль и безопасность</MenuItem>
          <MenuItem icon={<LogOut size={15} />} onClick={onLogout}>Выйти</MenuItem>
        </Menu>
      </header>
      <main className="main"><Suspense fallback={<Loading />}><Routes /></Suspense></main>
    </div>
    {narrow && <div className="scrim" onClick={() => setNarrow(false)} />}
  </div>
}

function Elevation({ me }: { me: Me }) {
  const [ask, setAsk] = useState<{ resolve: (ok: boolean) => void } | null>(null)
  const [f, setF] = useState({ password: '', code: '' })
  const [error, setError] = useState('')
  useEffect(() => {
    hooks.elevate = () => new Promise(resolve => { setF({ password: '', code: '' }); setError(''); setAsk({ resolve }) })
    return () => { hooks.elevate = async () => false }
  }, [])
  if (!ask) return null
  const close = (ok: boolean) => { ask.resolve(ok); setAsk(null) }
  const submit = async () => {
    try { await post('/api/elevate', f); close(true) } catch (e) { setError(errorText(e)); setF({ ...f, code: '' }); if (!(e instanceof ApiError)) throw e }
  }
  return <Modal title="Подтвердите действие" onClose={() => close(false)} footer={<><Button onClick={() => close(false)}>Отмена</Button><Button kind="primary" disabled={!f.password || me.totp && !f.code} onClick={() => void submit()}>Подтвердить</Button></>}>
    <p className="hint">Это важное действие. После подтверждения система не будет спрашивать пароль 10 минут.</p>
    <form onSubmit={e => { e.preventDefault(); void submit() }}>
      <input type="text" autoComplete="username" value={me.login} readOnly hidden />
      <Field label="Пароль"><input type="password" autoFocus autoComplete="current-password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} /></Field>
      {me.totp && <Field label="Код из приложения" hint="Если код уже использован для входа, дождитесь следующего"><input className="code" autoComplete="one-time-code" value={f.code} onChange={e => setF({ ...f, code: e.target.value })} /></Field>}
      <button type="submit" hidden />
    </form>
    {error && <p className="error" role="alert">{error}</p>}
  </Modal>
}

function Root() {
  const [me, setMe] = useState<Me | null | undefined>()
  const [fail, setFail] = useState('')
  const ui = useUi()
  const load = useCallback(async () => {
    try {
      const m = await get<Me>('/api/me')
      document.title = m.org_name
      setMe(m); setFail('')
    } catch (e) {
      if (!(e instanceof ApiError)) throw e
      if (e.code === 'unauthorized') setMe(null); else setFail(e.message)
    }
  }, [])
  useEffect(() => { hooks.loggedOut = () => setMe(null); void load() }, [load])
  const logout = () => void ui.run(async () => { await post('/api/logout'); history.replaceState(null, '', '/'); setMe(null) })
  if (fail && !me) return <main className="gate"><div className="gate-card"><h1>Сервер недоступен</h1><p>{fail}</p><Button kind="primary" onClick={() => void load()}>Повторить</Button></div></main>
  if (me === undefined) return <Loading />
  if (me === null) return <Login onDone={() => void load()} />
  if (me.pending) return <Pending key={me.pending} me={me} onDone={() => void load()} onLogout={logout} />
  return <AppProvider me={me} reloadMe={load} fallback={<Loading />}><Shell onLogout={logout} /><Elevation me={me} /></AppProvider>
}

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(e: Error) { reportError(e.message, e.stack) }
  render() {
    if (!this.state.failed) return this.props.children
    return <main className="gate"><div className="gate-card"><h1>Страница сломалась</h1><p>Ошибка записана в журнал администратора.</p><Button kind="primary" onClick={() => location.reload()}>Обновить</Button></div></main>
  }
}
addEventListener('error', e => reportError(e.message, e.error?.stack))
addEventListener('unhandledrejection', e => { if (!(e.reason instanceof ApiError)) reportError(String(e.reason?.message ?? e.reason), e.reason?.stack) })

createRoot(document.getElementById('root')!).render(<Boundary><UiProvider><Root /></UiProvider></Boundary>)

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type AnchorHTMLAttributes, type ReactNode } from 'react'
import { ApiError, get, type Me, type Person, type Pulse, type Tag, type Tree, type TreeArticle, type Unit } from './api'

// ---- адреса ----

const listeners = new Set<() => void>()
const notify = () => listeners.forEach(f => f())
addEventListener('popstate', notify)
/** Страница с несохранённым текстом ставит сюда функцию, которая дописывает его перед уходом. */
export const leave = { before: null as null | (() => Promise<boolean>) }

export async function go(to: string, replace = false) {
  if (leave.before && !(await leave.before())) return
  history[replace ? 'replaceState' : 'pushState'](null, '', to)
  notify()
  if (!to.includes('#')) document.querySelector('.main')?.scrollTo(0, 0)
}
export const useLocation = () => useSyncExternalStore(f => { listeners.add(f); return () => listeners.delete(f) }, () => location.pathname + location.search)

export function Link({ to, onClick, ...p }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  return <a href={to} {...p} onClick={e => {
    onClick?.(e)
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return
    e.preventDefault()
    void go(to)
  }} />
}

// ---- данные приложения ----

export interface Org {
  units: Map<number, Unit>; people: Map<number, Person>; articles: Map<number, TreeArticle>; tags: Map<number, Tag>
  childUnits: Map<number, Unit[]>; staff: Map<number, Person[]>; childArticles: Map<string, TreeArticle[]>
  path: (unit: number) => string
  within: (unit: number, root: number) => boolean
}
export const sectionKey = (unit: number, person: number, parent: number) => parent ? `p${parent}` : person ? `s${person}` : `u${unit}`

function index(t: Tree): Org {
  const units = new Map(t.units.map(u => [u.id, u])), people = new Map(t.people.map(p => [p.id, p])), articles = new Map(t.articles.map(a => [a.id, a]))
  const childUnits = new Map<number, Unit[]>(), staff = new Map<number, Person[]>(), childArticles = new Map<string, TreeArticle[]>()
  const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]) }
  t.units.forEach(u => push(childUnits, u.parent_id, u))
  t.people.forEach(p => { if (p.unit_id) push(staff, p.unit_id, p) })
  t.articles.forEach(a => push(childArticles, sectionKey(a.unit_id, a.section_user_id, a.parent_id), a))
  const chain = (id: number) => { const out: Unit[] = []; for (let u = units.get(id); u && out.length < 50; u = units.get(u.parent_id)) out.push(u); return out }
  return {
    units, people, articles, childUnits, staff, childArticles, tags: new Map(t.tags.map(x => [x.id, x])),
    path: id => chain(id).reverse().map(u => u.name).join(' / '),
    within: (id, root) => chain(id).some(u => u.id === root),
  }
}

interface AppState {
  me: Me; reloadMe: () => Promise<void>
  org: Org; reload: () => Promise<void>
  pulse: Pulse; refreshPulse: () => Promise<void>
  /** руковожу ли я этим подразделением */
  governs: (unit: number) => boolean
}
const Ctx = createContext<AppState>(null!)
export const useApp = () => useContext(Ctx)

export function AppProvider({ me, reloadMe, children, fallback }: { me: Me; reloadMe: () => Promise<void>; children: ReactNode; fallback: ReactNode }) {
  const [tree, setTree] = useState<Tree | null>(null)
  const [pulse, setPulse] = useState<Pulse>({ version: 0, notifications: 0, elevated: false })
  const seen = useRef(0)
  const reload = useCallback(async () => {
    const t = await get<Tree>('/api/tree')
    seen.current = t.version
    setTree(t)
  }, [])
  const refreshPulse = useCallback(async () => {
    const p = await get<Pulse>('/api/pulse')
    setPulse(p)
    if (p.moved_port) { // администратор сменил порт: дописываем черновик и переходим на новый адрес
      if (leave.before && !(await leave.before())) return
      const url = new URL(location.href)
      url.port = String(p.moved_port)
      location.replace(url)
      return
    }
    if (p.version !== seen.current) await reload()
  }, [reload])
  useEffect(() => {
    const tick = () => { if (!document.hidden) refreshPulse().catch(e => { if (!(e instanceof ApiError)) throw e }) }
    tick()
    const t = setInterval(tick, 15_000)
    document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', tick) }
  }, [refreshPulse])
  const org = useMemo(() => tree && index(tree), [tree])
  const value = useMemo(() => org && {
    me, reloadMe, org, reload, pulse, refreshPulse,
    governs: (unit: number) => me.role === 'admin' || me.role === 'head' && org.within(unit, me.unit_id),
  }, [me, reloadMe, org, reload, pulse, refreshPulse])
  if (!value) return fallback
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/** Загрузка данных страницы с перезапросом по reload(). */
export function useData<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [loaded, setLoaded] = useState<string | null>(null)
  const current = useRef(url)
  current.current = url
  const reload = useCallback(async () => {
    if (!url) return
    try {
      const d = await get<T>(url)
      if (current.current === url) { setData(d); setError(null); setLoaded(url) }
    } catch (e) {
      if (!(e instanceof ApiError)) throw e
      if (current.current === url) { setError(e); setData(null); setLoaded(url) }
    }
  }, [url])
  useEffect(() => { void reload() }, [reload])
  return { data: loaded === url ? data : null, error: loaded === url ? error : null, reload, setData }
}

export function useStored<T>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => { try { const s = localStorage.getItem(key); return s === null ? initial : JSON.parse(s) as T } catch { return initial } })
  return [v, useCallback((x: T) => { setV(x); try { localStorage.setItem(key, JSON.stringify(x)) } catch { /* хранилище недоступно */ } }, [key])]
}

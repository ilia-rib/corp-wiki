import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { ApiError, statusName, type Status } from './api'

export function Button({ kind = 'default', icon, children, className = '', ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'default' | 'primary' | 'danger' | 'ghost'; icon?: ReactNode }) {
  return <button type="button" {...p} className={`btn btn-${kind} ${children ? '' : 'btn-icon'} ${className}`}>{icon}{children}</button>
}

export function StatusTag({ status }: { status: Status }) {
  return <span className={`tag tag-${status}`}>{statusName[status]}</span>
}

export function Avatar({ name, size = 28 }: { name: string; size?: number }) {
  const parts = name.split(' ').filter(Boolean)
  let h = 0
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360
  return <span className="avatar" aria-hidden style={{ width: size, height: size, fontSize: size * 0.4, background: `hsl(${h} 42% 42%)` }}>
    {(parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')}
  </span>
}

export function Badge({ n, title }: { n: number; title?: string }) {
  return n > 0 ? <span className="badge" title={title}>{n > 99 ? '99+' : n}</span> : null
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <label className="field"><span className="field-label">{label}</span>{children}{hint && <span className="hint">{hint}</span>}</label>
}

export function Check({ checked, onChange, children, disabled }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; disabled?: boolean }) {
  return <label className={`check ${disabled ? 'is-disabled' : ''}`}><input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} /><span>{children}</span></label>
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><h3>{title}</h3>{children && <p>{children}</p>}</div>
}

export function Loading() { return <div className="loading" role="status" aria-label="Загрузка"><span /><span /><span /></div> }

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const d = ref.current!
    if (!d.open) d.showModal()
  }, [])
  return createPortal(
    <dialog ref={ref} className={`modal ${wide ? 'modal-wide' : ''}`} aria-labelledby={id} onCancel={e => { e.preventDefault(); onClose() }}>
      <header><h2 id={id}>{title}</h2><Button kind="ghost" aria-label="Закрыть" icon={<X size={18} />} onClick={onClose} /></header>
      <div className="modal-body">{children}</div>
      {footer && <footer>{footer}</footer>}
    </dialog>, document.body)
}

/** Меню по кнопке. Закрывается щелчком мимо, Escape и выбором пункта. */
export function Menu({ trigger, children, align = 'right', label }: { trigger: ReactNode; children: ReactNode; align?: 'left' | 'right'; label: string }) {
  const [pos, setPos] = useState<{ top: number; left?: number; right?: number } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!pos) return
    const off = (e: Event) => { if (!pop.current?.contains(e.target as Node)) setPos(null) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setPos(null); btn.current?.focus() } }
    const timer = setTimeout(() => document.addEventListener('pointerdown', off))
    document.addEventListener('keydown', key)
    window.addEventListener('scroll', off, true)
    const el = pop.current
    if (el) { // не выпускаем меню за нижний край
      const r = el.getBoundingClientRect()
      if (r.bottom > innerHeight - 8) el.style.top = `${Math.max(8, innerHeight - r.height - 8)}px`
    }
    return () => { clearTimeout(timer); document.removeEventListener('pointerdown', off); document.removeEventListener('keydown', key); window.removeEventListener('scroll', off, true) }
  }, [pos])
  return <>
    <button type="button" ref={btn} className="btn btn-ghost btn-icon menu-btn" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={!!pos}
      onClick={e => {
        e.stopPropagation(); e.preventDefault()
        const r = btn.current!.getBoundingClientRect()
        setPos(pos ? null : align === 'right' && r.right > 230 ? { top: r.bottom + 4, right: innerWidth - r.right } : { top: r.bottom + 4, left: r.left })
      }}>{trigger}</button>
    {pos && createPortal(<div ref={pop} className="menu" role="menu" style={pos} onClick={e => { e.stopPropagation(); setPos(null) }}>{children}</div>, document.body)}
  </>
}
export function MenuItem({ icon, children, onClick, danger }: { icon?: ReactNode; children: ReactNode; onClick: () => void; danger?: boolean }) {
  return <button type="button" role="menuitem" className={`menu-item ${danger ? 'danger' : ''}`} onClick={onClick}>{icon}<span>{children}</span></button>
}

// ---- сообщения и вопросы ----

interface AskOptions { title: string; text?: ReactNode; ok?: string; danger?: boolean; input?: { label: string; required?: boolean; multiline?: boolean; value?: string } }
interface UiApi {
  toast: (text: string, kind?: 'ok' | 'error') => void
  /** null — отказ, иначе введённый текст (пустая строка, если поля ввода нет) */
  ask: (o: AskOptions) => Promise<string | null>
  /** Выполняет действие, показывает ошибку, если она случилась. */
  run: (fn: () => Promise<unknown>, done?: string) => Promise<boolean>
}
const UiCtx = createContext<UiApi>(null!)
export const useUi = () => useContext(UiCtx)

export function errorText(e: unknown): string {
  return e instanceof ApiError ? e.message : 'Что-то пошло не так. Обновите страницу'
}

export function UiProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<{ id: number; text: string; kind: 'ok' | 'error' }[]>([])
  const [q, setQ] = useState<(AskOptions & { resolve: (v: string | null) => void }) | null>(null)
  const [text, setText] = useState('')
  const n = useRef(0)
  const toast = useCallback((t: string, kind: 'ok' | 'error' = 'ok') => {
    const id = ++n.current
    setToasts(l => [...l.slice(-3), { id, text: t, kind }])
    setTimeout(() => setToasts(l => l.filter(x => x.id !== id)), kind === 'error' ? 8000 : 3500)
  }, [])
  const ask = useCallback((o: AskOptions) => new Promise<string | null>(resolve => { setText(o.input?.value ?? ''); setQ({ ...o, resolve }) }), [])
  const run = useCallback(async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn()
      if (done) toast(done)
      return true
    } catch (e) {
      if (!(e instanceof ApiError)) throw e
      if (e.code !== 'unauthorized') toast(e.message, 'error')
      return false
    }
  }, [toast])
  const [value] = useState({ toast, ask, run })
  const close = (v: string | null) => { q?.resolve(v); setQ(null) }
  const blocked = !!q?.input?.required && !text.trim()
  return <UiCtx.Provider value={value}>
    {children}
    {q && <Modal title={q.title} onClose={() => close(null)} footer={<>
      <Button onClick={() => close(null)}>Отмена</Button>
      <Button kind={q.danger ? 'danger' : 'primary'} disabled={blocked} onClick={() => close(text)}>{q.ok ?? 'Да'}</Button></>}>
      {q.text && <p>{q.text}</p>}
      {q.input && <Field label={q.input.label}>{q.input.multiline
        ? <textarea autoFocus rows={5} value={text} onChange={e => setText(e.target.value)} />
        : <input autoFocus value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !blocked) close(text) }} />}</Field>}
    </Modal>}
    {createPortal(<div className="toasts" role="status" aria-live="polite">{toasts.map(t => <div key={t.id} className={`toast toast-${t.kind}`}>{t.text}</div>)}</div>, document.body)}
  </UiCtx.Provider>
}

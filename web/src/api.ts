export type Role = 'admin' | 'head' | 'employee'
export interface Me {
  id: number; login: string; name: string; short: string; role: Role; unit_id: number; unit_path: string; job_title: string
  email: string; phone: string; perms: string[]; totp: boolean; totp_required: boolean; pending: '' | 'password' | 'totp'
  min_password: number; simple_password: boolean; must_change: boolean; elevated: boolean; org_name: string; version: string; ai: boolean
}
export interface Unit { id: number; parent_id: number; kind: string; name: string; description: string; position: number }
export interface Person { id: number; name: string; short: string; role: Role; unit_id: number; job_title: string; active: boolean }
export type Status = 'draft' | 'review' | 'rejected' | 'published'
export interface TreeArticle {
  id: number; title: string; unit_id: number; section_user_id: number; parent_id: number; author_id: number
  status: Status; unread: boolean; updated: boolean; favorite: boolean; pos: number; tags: number[]
}
/** unit_id 0 — глобальный тег. count — сколько доступных мне статей с ним опубликовано. */
export interface Tag { id: number; name: string; unit_id: number; count: number; can_manage: boolean }
export interface Tree { version: number; units: Unit[]; people: Person[]; articles: TreeArticle[]; tags: Tag[] }
export interface Pulse { version: number; notifications: number; moderation?: number; errors?: number; elevated: boolean; moved_port?: number }
export interface Rule { subject: 'all' | 'own' | 'heads' | 'unit' | 'user'; id: number }
export interface Access { read: Rule[]; export: Rule[] }
export interface PersonRef { id: number; name: string; short: string; job_title: string; unit: string; active: boolean }
export interface Attachment { id: number; name: string; size: number; mime: string; is_image: boolean; published: boolean; remove_pending: boolean; url: string }
export interface Heading { level: number; id: string; text: string }
export type Rights = Record<'read' | 'working' | 'edit' | 'submit' | 'recall' | 'publish' | 'reject' | 'discard' | 'unpublish' | 'delete' | 'restore' | 'move' | 'comment' | 'export' | 'upload' | 'change_author' | 'direct', boolean>
export interface OpenRev { state: Status; number: number; editor: PersonRef; updated_at: number; submitted_at: number; decided_at: number; decided_by: PersonRef | null; comment: string; lock: number }
export interface Article {
  id: number; unit_id: number; unit_path: string; section_user_id: number; parent_id: number; author: PersonRef; status: Status
  created_at: number; published_at: number; updated_at: number; views: number; deleted: boolean; favorite: boolean; comments: number
  can: Rights; working: boolean; title: string; html: string; toc: Heading[]; number: number; editor: PersonRef; access: Access; tags: number[]
  attachments: Attachment[]; content?: string; lock?: number; open?: OpenRev; moderators?: string[]; approved_by?: PersonRef; approved_at?: number
}
export interface ListItem {
  id: number; title: string; status: Status; open_state: '' | Status; author_id: number; author: string; unit_id: number; unit: string
  updated_at: number; published_at: number; comment: string; unread: boolean; tags: number[]; snippet?: string
}
export interface UserRow {
  id: number; login?: string; name: string; short: string; last: string; first: string; middle: string; role: Role; unit_id: number
  job_title: string; email: string; phone: string; active: boolean; perms?: string[]; totp?: boolean; last_login_at?: number; can_manage: boolean
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public extra?: unknown) { super(message) }
}

// Окно подтверждения паролем и реакция на окончание сессии подключаются из App.
export const hooks = {
  elevate: async (): Promise<boolean> => false,
  loggedOut: () => {},
}

async function request(method: string, url: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method, credentials: 'same-origin' }
  if (body instanceof FormData) init.body = body
  else if (body !== undefined) {
    init.body = JSON.stringify(body)
    init.headers = { 'Content-Type': 'application/json' }
  }
  try {
    return await fetch(url, init)
  } catch {
    throw new ApiError(0, 'network', 'Нет связи с сервером. Проверьте сеть и повторите')
  }
}

export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
  let res = await request(method, url, body)
  for (let attempt = 0; ; attempt++) {
    const data = await res.json().catch(() => null)
    if (res.ok) return data as T
    const err = new ApiError(res.status, data?.code ?? 'http', data?.error ?? `Ошибка ${res.status}`, data?.extra)
    if (err.code === 'elevation_required' && attempt === 0 && await hooks.elevate()) {
      res = await request(method, url, body)
      continue
    }
    if (err.code === 'unauthorized') hooks.loggedOut()
    throw err
  }
}
export const get = <T,>(url: string) => api<T>('GET', url)
export const post = <T = unknown,>(url: string, body: unknown = {}) => api<T>('POST', url, body)

/** Скачивание файла. Ошибку сервера показываем сообщением, а не открываем страницей с JSON. */
export async function download(url: string): Promise<void> {
  let res = await request('GET', url)
  if (!res.ok) {
    let data = await res.json().catch(() => null)
    if (data?.code === 'elevation_required' && await hooks.elevate()) {
      res = await request('GET', url)
      if (!res.ok) data = await res.json().catch(() => null)
    }
    if (!res.ok) throw new ApiError(res.status, data?.code ?? 'http', data?.error ?? `Ошибка ${res.status}`)
  }
  const cd = res.headers.get('Content-Disposition') ?? ''
  const name = /filename\*=UTF-8''([^;]+)/i.exec(cd)?.[1]
  const href = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = href
  a.download = name ? decodeURIComponent(name) : 'файл'
  a.click()
  setTimeout(() => URL.revokeObjectURL(href), 60_000)
}

export function reportError(message: string, stack = '') {
  if (/ResizeObserver loop/.test(message)) return
  void request('POST', '/api/client-errors', { message, stack, place: location.pathname }).catch(() => {})
}

// ---- форматирование ----

const dt = new Intl.DateTimeFormat('ru', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const dd = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', year: 'numeric' })
export const dateTime = (ts: number) => ts ? dt.format(ts * 1000).replace(',', '') : '—'
export const date = (ts: number) => ts ? dd.format(ts * 1000) : '—'
export function ago(ts: number): string {
  const s = Date.now() / 1000 - ts
  if (s < 60) return 'только что'
  if (s < 3600) return `${Math.floor(s / 60)} мин назад`
  if (s < 86400) return `${Math.floor(s / 3600)} ч назад`
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} дн назад`
  return date(ts)
}
export function size(n: number): string {
  if (n < 1024) return `${n} Б`
  if (n < 1 << 20) return `${(n / 1024).toFixed(0)} КБ`
  if (n < 1 << 30) return `${(n / (1 << 20)).toFixed(1).replace('.', ',')} МБ`
  return `${(n / (1 << 30)).toFixed(1).replace('.', ',')} ГБ`
}
export function plural(n: number, one: string, few: string, many: string): string {
  const a = n % 10, b = n % 100
  return `${n} ${a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many}`
}

export const roleName: Record<Role, string> = { admin: 'Администратор', head: 'Руководитель', employee: 'Сотрудник' }
export const statusName: Record<Status, string> = { draft: 'Черновик', review: 'На модерации', rejected: 'Отклонена', published: 'Опубликована' }
export const permName: Record<string, string> = {
  write: 'Писать статьи', comment: 'Комментировать', upload: 'Прикладывать файлы', export: 'Выгружать PDF и файлы',
  moderate: 'Модерировать статьи', users: 'Управлять подчинёнными', reports: 'Смотреть отчёты',
}
export const employeePerms = ['write', 'comment', 'upload', 'export']
export const headPerms = [...employeePerms, 'moderate', 'users', 'reports']

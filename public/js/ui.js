import { escapeHtml } from './markdown.js';

const ICONS = {
  dashboard: '<rect x="3" y="3" width="7" height="7" rx="1.7"/><rect x="14" y="3" width="7" height="7" rx="1.7"/><rect x="3" y="14" width="7" height="7" rx="1.7"/><rect x="14" y="14" width="7" height="7" rx="1.7"/>',
  book: '<path d="M12 7c-2.4-1.7-4.8-2.5-7.5-2.5v12.7c2.7 0 5.1.8 7.5 2.5 2.4-1.7 4.8-2.5 7.5-2.5V4.5C16.8 4.5 14.4 5.3 12 7Z"/><path d="M12 7v12.7"/>',
  library: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h6"/>',
  'file-text': '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h6"/>',
  building: '<path d="M4 21V5l8-3v19"/><path d="M12 9h8v12"/><path d="M2 21h20"/><path d="M7.5 8h1M7.5 12h1M7.5 16h1M16 13h1M16 17h1"/>',
  compass: '<circle cx="12" cy="12" r="9.5"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>',
  'folder-open': '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v1H6l-3 9V7Z"/><path d="M3 19h17l2-9H8l-2 9Z"/>',
  layers: '<path d="m12 2 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 17l9 5 9-5"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',
  'shield-check': '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',
  chart: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-7"/>',
  activity: '<path d="M3 12h4l2.5-7 5 14 2.5-7H21"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 0 1-4 0v-.09A1.7 1.7 0 0 0 8.95 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 0 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.95a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.08A1.7 1.7 0 0 0 10 3.09V3a2 2 0 0 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.08a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 0 1 0 4h-.09a1.7 1.7 0 0 0-1.51.88Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.2 4.2"/>',
  bell: '<path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 8.5h18C21 16 18 16 18 9Z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
  check: '<path d="m5 12 4.5 4.5L19 6.5"/>',
  'check-circle': '<circle cx="12" cy="12" r="9.5"/><path d="m8 12 2.7 2.7L16.2 9"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  'x-circle': '<circle cx="12" cy="12" r="9.5"/><path d="m9 9 6 6M15 9l-6 6"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'chevron-right': '<path d="m9 6 6 6-6 6"/>',
  'chevron-left': '<path d="m15 6-6 6 6 6"/>',
  'arrow-left': '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  'arrow-right': '<path d="M5 12h14M13 6l6 6-6 6"/>',
  'arrow-up-right': '<path d="M7 17 17 7M8 7h9v9"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4L16.5 3.5Z"/>',
  download: '<path d="M12 3v12M7.5 10.5 12 15l4.5-4.5M4 20h16"/>',
  upload: '<path d="M12 16V4M7.5 8.5 12 4l4.5 4.5M4 20h16"/>',
  paperclip: '<path d="m21 11.5-8.7 8.7a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.1 9.1a2 2 0 1 1-2.8-2.8l8.4-8.4"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m21 15-4.5-4.5L6 20"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  unlock: '<rect x="4" y="10" width="16" height="11" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 7.5-2"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  'eye-off': '<path d="m3 3 18 18M10.6 5.1A10.8 10.8 0 0 1 12 5c6.5 0 10 7 10 7a16.7 16.7 0 0 1-3 4M6.3 6.3A16.4 16.4 0 0 0 2 12s3.5 7 10 7a9.6 9.6 0 0 0 5-1.4M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  clock: '<circle cx="12" cy="12" r="9.5"/><path d="M12 7v5l3.3 2"/>',
  trash: '<path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6"/>',
  more: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m11 12 9.5-9.5M16 7l3 3M13.5 9.5l2 2"/>',
  alert: '<path d="M10.3 3.7 1.9 18a2 2 0 0 0 1.7 3h16.8a2 2 0 0 0 1.7-3L13.7 3.7a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9.5"/><path d="M12 11v6M12 7.5h.01"/>',
  sparkles: '<path d="m12 3 1.7 4.6L18 9.3l-4.3 1.7L12 15.6l-1.7-4.6L6 9.3l4.3-1.7L12 3ZM19 14l.9 2.4 2.4.9-2.4.9L19 20.6l-.9-2.4-2.4-.9 2.4-.9L19 14ZM5 15l.7 1.8 1.8.7-1.8.7L5 20l-.7-1.8-1.8-.7 1.8-.7L5 15Z"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  external: '<path d="M14 3h7v7M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z"/><path d="M7 3v6h9V3M7 21v-7h10v7"/>',
  send: '<path d="m22 2-7 20-4-9-9-4 20-7Z"/><path d="M22 2 11 13"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4 2v-8L3 5Z"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M16 3v4M8 3v4M3 10h18"/>',
  mail: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="m3 7 9 6 9-6"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  quote: '<path d="M10 11H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v6c0 2.5-1.4 4.5-4 5M21 11h-4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v6c0 2.5-1.4 4.5-4 5"/>',
  code: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 4v16M15 4v16"/>',
  heading: '<path d="M6 4v16M18 4v16M6 12h12"/>',
  bot: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 8V4M8 4h8M8 13h.01M16 13h.01M9 17h6"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  clipboard: '<rect x="5" y="5" width="14" height="16" rx="2"/><path d="M9 5V3h6v2M9 11h6M9 15h4"/>',
  message: '<path d="M21 11.5a8.5 8.5 0 0 1-12.6 7.4L3 21l2-5.3A8.5 8.5 0 1 1 21 11.5Z"/>',
  move: '<path d="M5 9l-3 3 3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20"/>',
  'user-plus': '<path d="M15 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8" cy="7" r="4"/><path d="M19 8v6M16 11h6"/>',
  'folder-plus': '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/><path d="M12 11v6M9 14h6"/>',
  'trending-up': '<path d="m3 17 6-6 4 4 8-8M15 7h6v6"/>',
  'file-plus': '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M12 12v6M9 15h6"/>',
  'maximize': '<path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/>',
  'circle': '<circle cx="12" cy="12" r="9"/>',
  'ban': '<circle cx="12" cy="12" r="9.5"/><path d="m5.5 5.5 13 13"/>',
  'history': '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
  tag: '<path d="M20.6 13.4 12 22l-9-9V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
};

export function icon(name, cls = '') {
  const path = ICONS[name] || ICONS.info;
  return `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
}

export { escapeHtml };

export function esc(value) {
  return escapeHtml(value ?? '');
}

export function fmtDate(value, { withTime = false, short = false } = {}) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  const options = short
    ? { day: 'numeric', month: 'short' }
    : withTime
      ? { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }
      : { day: 'numeric', month: 'long', year: 'numeric' };
  return new Intl.DateTimeFormat('ru-RU', options).format(d).replace(/\s?г\.$/, '');
}

export function fmtDateShort(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
}

export function fmtDateTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
}

export function relativeTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  const diff = Date.now() - d.getTime();
  const abs = Math.abs(diff);
  const minute = 60000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (abs < minute) return 'только что';
  if (abs < hour) return `${Math.floor(abs / minute)} мин ${diff >= 0 ? 'назад' : 'спустя'}`;
  if (abs < day) return `${Math.floor(abs / hour)} ч ${diff >= 0 ? 'назад' : 'спустя'}`;
  if (abs < 7 * day) return `${Math.floor(abs / day)} дн ${diff >= 0 ? 'назад' : 'спустя'}`;
  return fmtDate(value);
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace('.', ',')} КБ`;
  return `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} МБ`;
}

export function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const first = parts[0][0] || '';
  const second = parts.length > 1 ? parts[1][0] : '';
  return (first + second).toLocaleUpperCase('ru-RU');
}

export function toneFor(value) {
  let sum = 0;
  for (const ch of String(value ?? '')) sum = (sum * 31 + ch.codePointAt(0)) % 9973;
  return sum % 8;
}

export function avatar(user, size = 'md') {
  const id = user?.id ?? user?.author_id ?? user?.full_name ?? '?';
  const name = user?.full_name ?? user?.author_name ?? user?.name ?? '?';
  return `<span class="avatar avatar-${size} avatar-tone-${toneFor(id)}" aria-hidden="true">${esc(initials(name))}</span>`;
}

export function roleLabel(role) {
  return { admin: 'Администратор', manager: 'Руководитель', employee: 'Сотрудник' }[role] || role || '—';
}

export function roleClass(role) {
  return { admin: 'role-admin', manager: 'role-manager', employee: 'role-employee' }[role] || '';
}

export const UNIT_TYPE_LABELS = {
  department: 'Департамент',
  direction: 'Направление',
  division: 'Отдел',
  sector: 'Сектор',
  team: 'Группа',
};

export function unitTypeLabel(type) {
  return UNIT_TYPE_LABELS[type] || type || 'Подразделение';
}

export function unitTypeIcon(type) {
  return { department: 'building', direction: 'compass', division: 'folder-open', sector: 'layers', team: 'users' }[type] || 'folder';
}

export const STATUS_LABELS = {
  draft: 'Черновик',
  pending: 'На модерации',
  published: 'Опубликовано',
  rejected: 'Отклонено',
};

export function statusBadge(status) {
  const map = { draft: 'status-draft', pending: 'status-pending', published: 'status-published', rejected: 'status-rejected' };
  return `<span class="status-pill ${map[status] || 'status-draft'}"><span class="status-dot"></span>${STATUS_LABELS[status] || status}</span>`;
}

export const POLICY_LABELS = {
  all: 'Все сотрудники',
  unit: 'Сотрудники моего подразделения (и руководство)',
  management: 'Только руководство и автор',
  author: 'Только я (и администратор)',
  custom: 'Выбранные подразделения и сотрудники',
};

export const POLICY_SHORT = {
  all: 'Все сотрудники',
  unit: 'Моё подразделение',
  management: 'Руководство',
  author: 'Только автор',
  custom: 'Выбранные',
};

export function truncate(text, max = 100) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

export function debounce(fn, wait = 250) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

export function toast(message, type = 'info', timeout = 4400) {
  const root = document.getElementById('toasts');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const iconName = type === 'success' ? 'check-circle' : type === 'error' ? 'x-circle' : 'info';
  el.innerHTML = `${icon(iconName)}<div></div>`;
  el.lastElementChild.textContent = message;
  root.appendChild(el);
  const remove = () => {
    if (!el.isConnected) return;
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 220);
  };
  el.addEventListener('click', remove);
  setTimeout(remove, timeout);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(String(text));
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = String(text);
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

let modalSeq = 0;

/**
 * Открывает <dialog> с заданной разметкой. Возвращает объект с dialog, body, footer, close.
 * Все обработчики навешиваются в onMount уже после вставки в DOM.
 */
export function openModal({ title, subtitle = '', body = '', footer = '', size = '', onMount, dismissible = true, className = '' }) {
  const root = document.getElementById('modal-root');
  const id = `modal-${++modalSeq}`;
  const dialog = document.createElement('dialog');
  dialog.className = `modal ${size === 'wide' ? 'modal-wide' : size === 'narrow' ? 'modal-narrow' : ''} ${className}`.trim();
  dialog.id = id;
  dialog.innerHTML = `
    <div class="modal-head">
      <div><h2>${title}</h2>${subtitle ? `<p>${subtitle}</p>` : ''}</div>
      ${dismissible ? `<button type="button" class="icon-btn sm modal-close" data-modal-close aria-label="Закрыть">${icon('x')}</button>` : ''}
    </div>
    <div class="modal-body">${body}</div>
    ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
  `;
  root.appendChild(dialog);
  let closed = false;
  const close = (returnValue = '') => {
    if (closed) return;
    closed = true;
    try { dialog.close(returnValue); } catch { /* ignore */ }
    dialog.remove();
  };
  dialog.addEventListener('cancel', (event) => {
    if (!dismissible) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    closed = true;
    dialog.remove();
  });
  dialog.addEventListener('click', (event) => {
    if (!dismissible) return;
    if (event.target === dialog) close();
    if (event.target.closest?.('[data-modal-close]')) close();
  });
  dialog.showModal();
  const api = {
    dialog,
    body: dialog.querySelector('.modal-body'),
    footer: dialog.querySelector('.modal-foot'),
    close,
  };
  if (onMount) onMount(api);
  return api;
}

export function confirmDialog({ title, message, confirmText = 'Подтвердить', cancelText = 'Отмена', danger = false }) {
  return new Promise((resolve) => {
    const modal = openModal({
      title: esc(title),
      body: `<div style="color:#526178;font-size:13px;line-height:1.6">${message}</div>`,
      footer: `<button type="button" class="btn btn-secondary" data-cancel>${esc(cancelText)}</button><button type="button" class="btn ${danger ? 'btn-danger-solid' : 'btn-primary'}" data-confirm>${esc(confirmText)}</button>`,
      size: 'narrow',
    });
    let answer = false;
    modal.footer.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
    modal.footer.querySelector('[data-confirm]').addEventListener('click', () => { answer = true; modal.close(); });
    modal.dialog.addEventListener('close', () => resolve(answer));
    queueMicrotask(() => modal.footer.querySelector('[data-confirm]').focus());
  });
}

export function credentialModal({ title = 'Учётная запись создана', login, password, name = '', note = '' }) {
  const modal = openModal({
    title: esc(title),
    size: 'narrow',
    body: `
      <div class="modal-success-icon">${icon('key')}</div>
      <p style="text-align:center;color:#64748b;font-size:12.8px;line-height:1.55;margin:0 0 8px">
        ${name ? `Передайте данные для входа пользователю <strong style="color:#26324a">${esc(name)}</strong>. ` : ''}Пароль показывается один раз и в журнал не записывается.
      </p>
      <div class="credential-label">Логин</div>
      <div class="credential-box"><code id="cred-login">${esc(login)}</code><button type="button" class="btn btn-secondary btn-sm" data-copy="cred-login">${icon('copy')} Копировать</button></div>
      <div class="credential-label">Временный пароль</div>
      <div class="credential-box"><code id="cred-password">${esc(password)}</code><button type="button" class="btn btn-secondary btn-sm" data-copy="cred-password">${icon('copy')} Копировать</button></div>
      <div class="notice warning" style="margin-top:14px">${icon('info')}<div>${note || 'При первом входе пользователь обязан сменить временный пароль. Передайте его по защищённому каналу.'}</div></div>
    `,
    footer: `<button type="button" class="btn btn-primary" data-modal-close>Готово</button>`,
    onMount(m) {
      m.body.querySelectorAll('[data-copy]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const text = document.getElementById(btn.dataset.copy)?.textContent ?? '';
          const ok = await copyText(text);
          toast(ok ? 'Скопировано в буфер обмена' : 'Не удалось скопировать. Выделите текст вручную', ok ? 'success' : 'error');
        });
      });
    },
  });
  modal.footer.querySelector('[data-modal-close]').addEventListener('click', () => modal.close());
  return modal;
}

export function highlight(text, query) {
  const escaped = esc(text);
  const q = String(query ?? '').trim();
  if (!q) return escaped;
  const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  return escaped.replace(re, (match) => `<mark>${match}</mark>`);
}

export function serializeForm(form) {
  return Object.fromEntries(new FormData(form).entries());
}

export function renderError(err) {
  const code = err?.code || err?.requestId || '';
  const requestId = err?.requestId || err?.details?.requestId || '';
  return `
    <div class="error-state">
      <div class="empty-state-icon" style="background:#fff0f0;color:#c83a42">${icon('alert')}</div>
      <h2>Не удалось загрузить раздел</h2>
      <p>${esc(err?.message || 'Произошла непредвиденная ошибка. Попробуйте повторить действие.')}</p>
      ${requestId ? `<span class="error-code">Код запроса: ${esc(requestId)}</span>` : ''}
      <div class="not-found-actions"><button class="btn btn-primary" type="button" data-retry>${icon('refresh')} Повторить</button><a class="btn btn-secondary" href="/" data-link>${icon('dashboard')} На главную</a></div>
    </div>`;
}

export function articleRowCard(article, { query = '' } = {}) {
  const refs = (article.tag_refs?.length ? article.tag_refs : (article.tags || []).map((name) => ({ name, scope: 'global' }))).slice(0, 6);
  const tags = refs.map((t) => tagChip(t)).join('');
  const title = query ? highlight(article.title, query) : esc(article.title);
  const summary = query ? highlight(article.summary || 'Материал без краткого описания', query) : esc(article.summary || 'Материал без краткого описания');
  return `<a class="article-row-card" href="/article/${article.id}" data-link>
    <div class="article-row-icon">${icon('file-text')}</div>
    <div class="article-row-body">
      <h3 class="article-row-title">${title}${article.status !== 'published' && article.status ? statusBadge(article.status) : ''}</h3>
      <p class="article-row-summary">${summary}</p>
      <div class="article-row-foot">
        <span>${icon('user')} ${esc(article.author_name || 'Автор')}</span>
        <span>${icon(unitTypeIcon(article.unit_type))} ${esc(article.unit_name || 'Без подразделения')}</span>
        <span>${icon('calendar')} ${article.first_published_at ? fmtDate(article.first_published_at) : fmtDate(article.created_at)}</span>
        ${tags ? `<span class="tag-list">${tags}</span>` : ''}
      </div>
    </div>
    <span class="article-row-chevron">${icon('chevron-right')}</span>
  </a>`;
}

export function tagScopeTitle(tag) {
  if (tag?.scope === 'local') return `Локальная метка${tag.unit_name ? ` · ${tag.unit_name}` : ''}`;
  return 'Глобальная метка';
}

/** Метка статьи. С link=true превращается в ссылку на отфильтрованный каталог. */
export function tagChip(tag, { link = false } = {}) {
  const scope = tag?.scope === 'local' ? 'local' : 'global';
  const title = `${tagScopeTitle(tag)}${tag?.description ? ` — ${tag.description}` : ''}`;
  const cls = `tag tag-${scope}${link ? ' tag-link' : ''}`;
  if (link && tag?.id) {
    return `<a class="${cls}" href="/articles?tag_ids=${encodeURIComponent(tag.id)}" data-link title="${esc(title)}">${esc(tag.name)}</a>`;
  }
  return `<span class="${cls}" title="${esc(title)}">${esc(tag.name)}</span>`;
}

export function activeTagChipsHtml(ids, tags) {
  return (ids || []).map((id) => {
    const tag = (tags || []).find((t) => t.id === Number(id));
    if (!tag) {
      return `<span class="active-tag-chip"><span class="tag">#${esc(id)}</span><button type="button" class="tag-remove" data-remove-tag="${esc(id)}" aria-label="Убрать метку ${esc(id)}">${icon('x')}</button></span>`;
    }
    return `<span class="active-tag-chip">${tagChip(tag)}<button type="button" class="tag-remove" data-remove-tag="${tag.id}" aria-label="Убрать метку ${esc(tag.name)}">${icon('x')}</button></span>`;
  }).join('');
}

/**
 * Модальное окно выбора нескольких меток с режимом «все выбранные / любая».
 * tags — полный или заранее ограниченный список меток; onApply получает {tag_ids, tag_mode}.
 */
export function openTagFilterModal({ tags = [], selected = [], mode = 'all', title = 'Фильтр по меткам', description = '', onApply }) {
  const selectedSet = new Set((selected || []).map(Number));
  const collator = new Intl.Collator('ru');
  const globals = tags.filter((t) => t.scope !== 'local').sort((a, b) => collator.compare(a.name, b.name));
  const locals = tags.filter((t) => t.scope === 'local');
  const localGroups = new Map();
  for (const tag of locals) {
    const key = `${tag.unit_id ?? 0}`;
    if (!localGroups.has(key)) localGroups.set(key, { unit_name: tag.unit_name || 'Локальные метки', items: [] });
    localGroups.get(key).items.push(tag);
  }
  const groups = [...localGroups.values()].sort((a, b) => collator.compare(a.unit_name, b.unit_name));
  for (const group of groups) group.items.sort((a, b) => collator.compare(a.name, b.name));
  const checkbox = (tag) => `<label class="tag-check" data-tag-search="${esc(tag.name.toLocaleLowerCase('ru-RU'))}">
    <input type="checkbox" value="${tag.id}" ${selectedSet.has(tag.id) ? 'checked' : ''}>
    ${tagChip(tag)}
    <span class="tag-scope-note">${tag.scope === 'local' ? esc(tag.unit_name || 'подразделение') : 'глобальная'}</span>
  </label>`;
  const groupsHtml = `${globals.length ? `<div class="tag-filter-group"><div class="tag-filter-group-title">${icon('layers')} Глобальные метки</div><div class="tag-check-grid">${globals.map(checkbox).join('')}</div></div>` : ''}
    ${groups.map((g) => `<div class="tag-filter-group"><div class="tag-filter-group-title">${icon('building')} ${esc(g.unit_name)}</div><div class="tag-check-grid">${g.items.map(checkbox).join('')}</div></div>`).join('')}`;
  openModal({
    title: esc(title),
    subtitle: esc(description || 'Отметьте одну или несколько меток. Глобальные и локальные метки можно сочетать.'),
    size: 'wide',
    body: `<form id="tag-filter-form" class="form-grid" novalidate>
      <div class="tag-filter-top">
        <div class="field" style="max-width:220px">
          <label class="field-label" for="tag-filter-mode">Совпадение меток</label>
          <select class="select" id="tag-filter-mode">
            <option value="all" ${mode !== 'any' ? 'selected' : ''}>Все выбранные</option>
            <option value="any" ${mode === 'any' ? 'selected' : ''}>Любая из выбранных</option>
          </select>
        </div>
        <div class="field grow">
          <label class="field-label" for="tag-filter-search">Найти метку</label>
          <div class="search-field">${icon('search')}<input class="input" id="tag-filter-search" type="search" placeholder="Название метки…" autocomplete="off"></div>
        </div>
      </div>
      <div class="tag-filter-groups" id="tag-filter-groups">${groupsHtml || '<div class="empty-state" style="padding:24px 10px"><p style="margin:0">Доступных меток пока нет.</p></div>'}</div>
      <div class="tag-filter-empty" id="tag-filter-empty" hidden>Метки по этому запросу не найдены.</div>
    </form>`,
    footer: `<button type="button" class="btn btn-ghost" id="tag-filter-clear">${icon('refresh')} Сбросить метки</button><button type="button" class="btn btn-secondary" data-modal-close>Отмена</button><button type="submit" form="tag-filter-form" class="btn btn-primary" id="tag-filter-apply">${icon('filter')} Применить</button>`,
    onMount(modal) {
      const form = modal.body.querySelector('#tag-filter-form');
      const searchEl = modal.body.querySelector('#tag-filter-search');
      const groupsEl = modal.body.querySelector('#tag-filter-groups');
      const emptyEl = modal.body.querySelector('#tag-filter-empty');
      const clearBtn = modal.footer.querySelector('#tag-filter-clear');
      const filterCheckboxes = () => {
        const q = searchEl.value.trim().toLocaleLowerCase('ru-RU');
        let visible = 0;
        modal.body.querySelectorAll('.tag-filter-group').forEach((group) => {
          let groupVisible = 0;
          group.querySelectorAll('.tag-check').forEach((label) => {
            const show = !q || String(label.dataset.tagSearch || '').includes(q);
            label.hidden = !show;
            if (show) { groupVisible += 1; visible += 1; }
          });
          group.hidden = groupVisible === 0;
        });
        emptyEl.hidden = visible > 0 || groupsEl.children.length === 0;
      };
      searchEl.addEventListener('input', filterCheckboxes);
      clearBtn.addEventListener('click', () => {
        modal.close();
        onApply({ tag_ids: [], tag_mode: 'all' });
      });
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const tag_ids = [...form.querySelectorAll('input[type="checkbox"]:checked')].map((el) => Number(el.value));
        const tag_mode = modal.body.querySelector('#tag-filter-mode').value === 'any' ? 'any' : 'all';
        modal.close();
        onApply({ tag_ids, tag_mode });
      });
      searchEl.focus();
    },
  });
}

export function downloadNameFromArticle(article) {
  const s = String(article?.title || `article-${article?.id || ''}`).toLowerCase().replace(/[^a-zа-яё0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${s || 'article'}.pdf`;
}

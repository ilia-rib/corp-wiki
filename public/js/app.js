import { api, setCsrf, getCsrf } from './api.js';
import { icon, esc, avatar, toast, relativeTime, unitTypeIcon, renderError, fmtDate } from './ui.js';
import * as authView from './views/auth.js';
import * as dashboardView from './views/dashboard.js';
import * as unitView from './views/unit.js';
import * as articleView from './views/article.js';
import * as editorView from './views/editor.js';
import * as moderationView from './views/moderation.js';
import * as usersView from './views/users.js';
import * as structureView from './views/structure.js';
import * as reportsView from './views/reports.js';
import * as auditView from './views/audit.js';
import * as settingsView from './views/settings.js';
import * as searchView from './views/search.js';
import * as tagsView from './views/tags.js';

const ROUTES = [
  { name: 'dashboard', re: /^\/$/, view: dashboardView },
  { name: 'articles', re: /^\/articles$/, view: unitView, params: () => ({ id: null }) },
  { name: 'unit', re: /^\/unit\/(\d+)$/, view: unitView, params: (m) => ({ id: Number(m[1]) }) },
  { name: 'article', re: /^\/article\/(\d+)$/, view: articleView, params: (m) => ({ id: Number(m[1]) }) },
  { name: 'editor', re: /^\/article\/(\d+)\/edit$/, view: editorView, params: (m) => ({ id: Number(m[1]), mode: 'edit' }) },
  { name: 'editor', re: /^\/article\/(\d+)\/suggest$/, view: editorView, params: (m) => ({ id: Number(m[1]), mode: 'suggest' }) },
  { name: 'editor', re: /^\/articles\/new$/, view: editorView, params: () => ({ id: null, mode: 'new' }) },
  { name: 'moderation', re: /^\/moderation$/, view: moderationView },
  { name: 'users', re: /^\/users$/, view: usersView },
  { name: 'structure', re: /^\/structure$/, view: structureView },
  { name: 'reports', re: /^\/reports$/, view: reportsView },
  { name: 'audit', re: /^\/audit$/, view: auditView },
  { name: 'settings', re: /^\/settings$/, view: settingsView },
  { name: 'search', re: /^\/search$/, view: searchView },
  { name: 'tags', re: /^\/tags$/, view: tagsView },
];

const state = {
  me: null,
  nav: null,
  currentPath: location.pathname,
  routeName: null,
  activeUnitId: null,
  expanded: loadExpanded(),
  returnTo: null,
  booted: false,
  bellOpen: false,
};

function loadExpanded() {
  try {
    const raw = localStorage.getItem('corpwiki.expandedUnits');
    if (raw) return new Set(JSON.parse(raw).filter((n) => Number.isInteger(n)));
  } catch { /* ignore */ }
  return null; // null = ещё не инициализировано; раскроем верхние уровни
}

function saveExpanded() {
  try { localStorage.setItem('corpwiki.expandedUnits', JSON.stringify([...state.expanded])); } catch { /* ignore */ }
}

const el = {
  authRoot: document.getElementById('auth-root'),
  shell: document.getElementById('app-shell'),
  main: document.getElementById('main'),
  sidebar: document.getElementById('sidebar'),
  overlay: document.getElementById('sidebar-overlay'),
  searchForm: document.getElementById('global-search'),
  searchInput: document.getElementById('global-search-input'),
  bellBtn: document.getElementById('bell-btn'),
  bellBadge: document.getElementById('bell-badge'),
  bellPanel: document.getElementById('bell-panel'),
  userBtn: document.getElementById('user-btn'),
  userMenu: document.getElementById('user-menu'),
  userAvatar: document.getElementById('user-chip-avatar'),
  userName: document.getElementById('user-chip-name'),
  createBtn: document.getElementById('top-create'),
  menuToggle: document.getElementById('menu-toggle'),
};

const routeContext = {
  get user() { return state.me?.user ?? null; },
  get me() { return state.me; },
  get nav() { return state.nav; },
  navigate,
  reloadNav,
  refreshMe,
  setAuth,
  onLoggedIn,
  logout,
  openLogin: (returnTo = null) => showAuth('login', returnTo),
  toast,
  markAllRead,
  handleRoute,
};

function setAuth(payload) {
  setCsrf(payload.csrfToken || '');
  state.me = {
    user: payload.user,
    csrfToken: payload.csrfToken || '',
    mustChangePassword: Boolean(payload.mustChangePassword ?? payload.must_change_password ?? payload.user?.must_change_password),
    security: payload.security || state.me?.security || null,
  };
}

function closePopovers(except = null) {
  if (except !== 'bell') {
    el.bellPanel.hidden = true;
    el.bellBtn.setAttribute('aria-expanded', 'false');
    state.bellOpen = false;
  }
  if (except !== 'user') {
    el.userMenu.hidden = true;
    el.userBtn.setAttribute('aria-expanded', 'false');
  }
}

function closeMobileSidebar() {
  el.sidebar.classList.remove('open');
  el.overlay.classList.remove('open');
  el.menuToggle.setAttribute('aria-expanded', 'false');
}

async function navigate(path, { replace = false } = {}) {
  if (!path || typeof path !== 'string') return;
  closePopovers();
  closeMobileSidebar();
  if (replace) history.replaceState({}, '', path);
  else if (location.pathname + location.search !== path) history.pushState({}, '', path);
  await handleRoute();
}

function updateUserChrome() {
  const user = state.me?.user;
  if (!user) return;
  el.userAvatar.className = `avatar avatar-sm avatar-tone-${(user.id ?? 0) % 8}`;
  el.userAvatar.textContent = initials(user.full_name);
  el.userName.textContent = user.full_name;
  el.userBtn.title = `${user.full_name} · ${roleTitle(user.role)}`;
  el.userAvatar.setAttribute('aria-hidden', 'true');
}

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || '?') + (parts[1]?.[0] || '')).toUpperCase();
}

function roleTitle(role) {
  return { admin: 'Администратор', manager: 'Руководитель', employee: 'Сотрудник' }[role] || '';
}

function updateTopbarCounters() {
  const unread = state.nav?.unread_total ?? 0;
  if (unread > 0) {
    el.bellBadge.hidden = false;
    el.bellBadge.textContent = unread > 99 ? '99+' : String(unread);
  } else {
    el.bellBadge.hidden = true;
    el.bellBadge.textContent = '';
  }
  el.bellBtn.setAttribute('aria-label', unread > 0 ? `Уведомления: ${unread} новых` : 'Уведомления');
}

function expandForActiveUnit() {
  if (state.expanded === null) {
    state.expanded = new Set((state.nav?.units || []).filter((u) => u.parent_id === null && u.children_count > 0).map((u) => u.id));
    saveExpanded();
    return;
  }
  if (!state.activeUnitId) return;
  let guard = 0;
  let current = (state.nav?.units || []).find((u) => u.id === state.activeUnitId);
  let changed = false;
  while (current && current.parent_id && guard < 100) {
    if (!state.expanded.has(current.parent_id)) {
      state.expanded.add(current.parent_id);
      changed = true;
    }
    current = (state.nav?.units || []).find((u) => u.id === current.parent_id);
    guard += 1;
  }
  if (changed) saveExpanded();
}

function renderTree(parentId, depth) {
  const units = state.nav?.units || [];
  const children = units.filter((u) => u.parent_id === parentId);
  return children.map((u) => {
    const hasChildren = u.children_count > 0;
    const expanded = state.expanded?.has(u.id);
    const active = state.activeUnitId === u.id;
    return `<div class="tree-node">
      <div class="tree-row ${active ? 'active' : ''}" style="--depth:${depth}">
        <button type="button" class="tree-toggle ${expanded ? 'expanded' : ''} ${hasChildren ? '' : 'placeholder'}" data-unit-toggle="${u.id}" aria-label="${expanded ? 'Свернуть' : 'Развернуть'} «${esc(u.name)}»" aria-expanded="${expanded ? 'true' : 'false'}">${icon('chevron-right')}</button>
        <a class="tree-link" href="/unit/${u.id}" data-link title="${esc(u.name)}">
          <span class="tree-type-icon">${icon(unitTypeIcon(u.type))}</span>
          <span class="tree-label">${esc(u.name)}</span>
          ${u.unread > 0 ? `<span class="unread-badge" title="Непрочитанных новых статей: ${u.unread}" aria-label="${u.unread} непрочитанных">${u.unread > 99 ? '99+' : u.unread}</span>` : ''}
        </a>
      </div>
      ${expanded && hasChildren ? renderTree(u.id, depth + 1) : ''}
    </div>`;
  }).join('');
}

function renderSidebar() {
  if (!state.nav || !state.me) return;
  const user = state.me.user;
  expandForActiveUnit();
  const units = state.nav.units || [];
  const unreadTotal = state.nav.unread_total || 0;
  const modCount = state.nav.moderation_count || 0;
  const path = state.currentPath;
  const activeLink = (name) => (state.routeName === name ? 'active' : '');
  const mgmt = ['admin', 'manager'].includes(user.role);
  const treeHtml = renderTree(null, 0);
  el.sidebar.innerHTML = `
    <div class="side-top">
      <div class="workspace-switch">
        <span class="ws-dot">К</span>
        <span><span class="ws-name">Общее пространство</span><small>Корпоративная вики</small></span>
      </div>
      <div class="sidebar-tools">
        <button class="icon-btn sm" type="button" data-tree-action="collapse" title="Свернуть все подразделения" aria-label="Свернуть все подразделения">${icon('minus')}</button>
        <button class="icon-btn sm" type="button" data-tree-action="expand" title="Развернуть все подразделения" aria-label="Развернуть все подразделения">${icon('plus')}</button>
      </div>
    </div>
    <nav class="side-nav" aria-label="Основная навигация">
      <a class="side-link ${activeLink('dashboard')}" href="/" data-link>${icon('dashboard')}<span>Обзор</span></a>
      <a class="side-link ${path === '/articles' ? 'active' : ''}" href="/articles" data-link>${icon('library')}<span>Все статьи</span>${unreadTotal > 0 ? `<span class="unread-badge" title="Непрочитанных: ${unreadTotal}">${unreadTotal > 99 ? '99+' : unreadTotal}</span>` : ''}</a>
    </nav>
    <div class="sidebar-sep"></div>
    <div class="sidebar-section-title">
      <span>Подразделения</span>
      <span class="title-actions">
        <button type="button" class="read-all-btn" data-read-all ${unreadTotal === 0 ? 'disabled' : ''} title="Отметить все новые статьи прочитанными">${icon('check')} Прочитать всё</button>
      </span>
    </div>
    <div class="side-tree" role="tree" aria-label="Иерархия подразделений">
      ${units.length ? treeHtml : `<div class="tree-empty">Подразделения ещё не созданы.${user.role === 'admin' ? ' <a href="/structure" data-link>Создать структуру</a>' : ' Обратитесь к администратору.'}</div>`}
    </div>
    ${mgmt ? `
      <div class="sidebar-sep"></div>
      <div class="sidebar-section-title"><span>Управление</span></div>
      <nav class="side-nav" aria-label="Управление">
        <a class="side-link ${activeLink('moderation')}" href="/moderation" data-link>${icon('shield')}<span>Модерация</span>${modCount > 0 ? `<span class="sidebar-badge" title="Ожидают решения">${modCount}</span>` : ''}</a>
        <a class="side-link ${activeLink('users')}" href="/users" data-link>${icon('users')}<span>Пользователи</span></a>
        <a class="side-link ${activeLink('tags')}" href="/tags" data-link>${icon('tag')}<span>Метки</span></a>
        <a class="side-link ${activeLink('structure')}" href="/structure" data-link>${icon('building')}<span>Структура</span></a>
        <a class="side-link ${activeLink('reports')}" href="/reports" data-link>${icon('chart')}<span>Отчёты</span></a>
        ${user.role === 'admin' ? `<a class="side-link ${activeLink('audit')}" href="/audit" data-link>${icon('activity')}<span>Журнал действий</span></a>` : ''}
      </nav>
    ` : ''}
    <div class="sidebar-sep"></div>
    <nav class="side-nav" aria-label="Профиль">
      <a class="side-link ${activeLink('settings')}" href="/settings" data-link>${icon('settings')}<span>Настройки и безопасность</span></a>
    </nav>
    <div class="sidebar-footer">
      <strong>КорпВики 1.0</strong><br>Защищённый корпоративный контур
    </div>
  `;
  expandForActiveUnit();
}

async function reloadNav() {
  const nav = await api('/api/nav');
  state.nav = nav;
  updateTopbarCounters();
  if (!el.shell.hidden) renderSidebar();
  if (state.bellOpen) await renderBell();
  return nav;
}

async function refreshMe() {
  const me = await api('/api/auth/me');
  setAuth(me);
  updateUserChrome();
  return state.me;
}

async function markAllRead(unitId = null) {
  try {
    const payload = unitId ? { unit_id: unitId } : {};
    const result = await api('/api/notifications/read-all', { method: 'POST', body: payload });
    await reloadNav();
    toast(result.marked > 0 ? `Отмечено прочитанными: ${result.marked}` : 'Непрочитанных новых статей нет', 'success');
    return result;
  } catch (err) {
    toast(err.message, 'error');
    return null;
  }
}

async function logout() {
  try { await api('/api/auth/logout', { method: 'POST', body: {} }); } catch { /* сессия уже закрыта */ }
  setCsrf('');
  state.me = null;
  state.nav = null;
  state.bellOpen = false;
  state.expanded = null;
  closePopovers();
  closeMobileSidebar();
  history.replaceState({}, '', '/login');
  showAuth('login');
}

function openUserMenu() {
  const user = state.me.user;
  const items = [
    `<a class="menu-item" href="/settings" data-link>${icon('user')} Мой профиль</a>`,
    `<a class="menu-item" href="/settings#security" data-link>${icon('shield')} Безопасность</a>`,
    ['admin', 'manager'].includes(user.role) ? `<a class="menu-item" href="/reports" data-link>${icon('chart')} Отчёты</a>` : '',
    user.role === 'admin' ? `<a class="menu-item" href="/audit" data-link>${icon('activity')} Журнал действий</a>` : '',
    '<div class="menu-sep"></div>',
    `<button class="menu-item danger" type="button" data-action="logout">${icon('logout')} Выйти из системы</button>`,
  ].join('');
  el.userMenu.innerHTML = `
    <div class="user-menu-head">
      <strong>${esc(user.full_name)}</strong>
      <span>${esc(roleTitle(user.role))}${user.title ? ` · ${esc(user.title)}` : ''}</span>
    </div>
    ${items}
  `;
  el.userMenu.hidden = false;
  el.userBtn.setAttribute('aria-expanded', 'true');
}

async function renderBell() {
  el.bellPanel.hidden = false;
  el.bellBtn.setAttribute('aria-expanded', 'true');
  state.bellOpen = true;
  el.bellPanel.innerHTML = '<div class="page-loading" style="min-height:140px"><span class="spinner sm"></span> Загрузка уведомлений…</div>';
  try {
    const data = await api('/api/notifications?limit=25');
    const items = data.items || [];
    el.bellPanel.innerHTML = `
      <div class="bell-head">
        <div><strong>Уведомления</strong>${data.unread > 0 ? `<small>${data.unread} новых</small>` : ''}</div>
        <button class="btn btn-ghost btn-sm" type="button" data-read-all ${data.unread === 0 ? 'disabled' : ''}>${icon('check')} Прочитать всё</button>
      </div>
      <div class="bell-list">
        ${items.length ? items.map((n) => `
          <a class="bell-item ${n.read_at ? '' : 'unread'}" href="/article/${n.article_id}" data-link>
            <span class="bell-dot ${n.read_at ? 'read' : ''}"></span>
            <div>
              <div class="bell-item-title">${esc(n.title)}</div>
              <div class="bell-meta">${esc(n.author_name)} · ${esc(n.unit_name)} · ${relativeTime(n.created_at)}</div>
            </div>
          </a>`).join('') : `<div class="empty-state" style="padding:30px 20px"><div class="empty-state-icon">${icon('bell')}</div><p style="margin:0">Новых статей пока нет.<br>Здесь появятся публикации, которые вы ещё не прочитали.</p></div>`}
      </div>
      ${data.unread > 0 ? '<div class="bell-foot"><span class="muted" style="font-size:11px">Новые статьи от коллег</span><button class="link-btn" type="button" data-read-all>Отметить все прочитанными</button></div>' : ''}
    `;
  } catch (err) {
    el.bellPanel.innerHTML = `<div class="empty-state" style="padding:28px 20px"><p>${esc(err.message)}</p><button class="btn btn-secondary btn-sm" type="button" data-bell-retry>Повторить</button></div>`;
  }
}

function showAuth(mode, returnTo = null) {
  if (returnTo) state.returnTo = returnTo;
  state.currentPath = location.pathname;
  state.routeName = null;
  state.activeUnitId = null;
  closePopovers();
  closeMobileSidebar();
  el.shell.hidden = true;
  el.authRoot.hidden = false;
  document.body.classList.remove('in-app');
  document.title = mode === 'login' ? 'Вход — КорпВики' : 'Смена пароля — КорпВики';
  window.scrollTo({ top: 0 });
  if (mode === 'welcome') authView.renderWelcome(el.authRoot, routeContext);
  else authView.renderLogin(el.authRoot, routeContext);
}

function hideAuth() {
  el.authRoot.hidden = true;
  el.authRoot.innerHTML = '';
  el.shell.hidden = false;
  document.body.classList.add('in-app');
}

async function enterApp() {
  hideAuth();
  updateUserChrome();
  if (!state.nav) await reloadNav();
  else renderSidebar();
  await handleRoute();
}

async function onLoggedIn(payload) {
  setAuth(payload);
  if (payload.mustChangePassword || payload.must_change_password) {
    history.replaceState({}, '', '/welcome');
    showAuth('welcome');
    return;
  }
  const destination = state.returnTo && state.returnTo !== '/login' && state.returnTo !== '/welcome' ? state.returnTo : '/';
  state.returnTo = null;
  state.nav = null;
  await enterApp();
  if (location.pathname !== destination) await navigate(destination, { replace: true });
}

function matchRoute(pathname) {
  for (const route of ROUTES) {
    const m = pathname.match(route.re);
    if (m) return { route, params: route.params ? route.params(m) : {} };
  }
  return null;
}

async function handleRoute() {
  if (!state.me) return;
  if (state.me.mustChangePassword) {
    if (location.pathname !== '/welcome') history.replaceState({}, '', '/welcome');
    showAuth('welcome');
    return;
  }
  if (location.pathname === '/login' || location.pathname === '/welcome') {
    history.replaceState({}, '', '/');
  }
  if (el.shell.hidden) hideAuth();
  if (!state.nav) await reloadNav();
  state.currentPath = location.pathname;
  const matched = matchRoute(location.pathname);
  state.routeName = matched?.route.name ?? 'notfound';
  state.activeUnitId = matched?.route.name === 'unit' ? matched.params.id : null;
  if (!state.expanded) state.expanded = new Set((state.nav?.units || []).filter((u) => u.parent_id === null && u.children_count > 0).map((u) => u.id));
  renderSidebar();
  updateUserChrome();
  closePopovers();
  closeMobileSidebar();
  window.scrollTo({ top: 0 });
  el.main.innerHTML = `<div class="page-loading"><span class="spinner"></span><span>Загрузка раздела…</span></div>`;
  let page;
  try {
    if (!matched) {
      page = notFoundPage();
    } else {
      const ctx = {
        ...routeContext,
        me: state.me,
        user: state.me.user,
        nav: state.nav,
        params: matched.params || {},
        query: new URLSearchParams(location.search),
        pathname: location.pathname,
        routeName: matched.route.name,
      };
      page = await matched.route.view.render(ctx);
    }
    if (!page) page = notFoundPage();
    el.main.innerHTML = page.html;
    document.title = page.title ? `${page.title} — КорпВики` : 'КорпВики';
    if (page.mount) await page.mount(el.main, state.me ? { ...routeContext, me: state.me, user: state.me.user, nav: state.nav, params: matched?.params || {}, query: new URLSearchParams(location.search), pathname: location.pathname, routeName: state.routeName } : routeContext);
    const retry = el.main.querySelector('[data-retry]');
    if (retry) retry.addEventListener('click', () => handleRoute());
    el.main.focus({ preventScroll: true });
  } catch (err) {
    if (err?.status === 401) {
      // Глобальный обработчик wiki:auth-expired уже переключит на вход.
      return;
    }
    if (err?.code === 'PASSWORD_CHANGE_REQUIRED') {
      state.me.mustChangePassword = true;
      history.replaceState({}, '', '/welcome');
      showAuth('welcome');
      return;
    }
    el.main.innerHTML = renderError(err);
    const retry = el.main.querySelector('[data-retry]');
    if (retry) retry.addEventListener('click', () => handleRoute());
    document.title = 'Ошибка — КорпВики';
  }
}

function notFoundPage() {
  return {
    title: 'Страница не найдена',
    html: `<div class="page"><div class="error-state">
      <div class="empty-state-icon">${icon('compass')}</div>
      <div class="error-code">404</div>
      <h2>Такой страницы нет</h2>
      <p>Возможно, ссылка устарела или статья была перемещена. Вернитесь в пространство знаний или попробуйте поиск.</p>
      <div class="not-found-actions"><a class="btn btn-primary" href="/" data-link>${icon('dashboard')} На главную</a><a class="btn btn-secondary" href="/articles" data-link>${icon('library')} Все статьи</a></div>
    </div></div>`,
  };
}

async function boot() {
  try {
    const me = await api('/api/auth/me', { authEvent: false });
    setAuth(me);
    state.booted = true;
    if (state.me.mustChangePassword) {
      if (location.pathname !== '/welcome') history.replaceState({}, '', '/welcome');
      showAuth('welcome');
      return;
    }
    await enterApp();
  } catch (err) {
    if (err?.status === 401) {
      const returnTo = location.pathname !== '/login' && location.pathname !== '/welcome' ? location.pathname + location.search : null;
      if (location.pathname !== '/login') history.replaceState({}, '', '/login');
      showAuth('login', returnTo);
    } else {
      el.shell.hidden = true;
      el.authRoot.hidden = false;
      el.authRoot.innerHTML = renderError(err);
      const retry = el.authRoot.querySelector('[data-retry]');
      if (retry) retry.addEventListener('click', () => boot());
    }
  }
}

// ------------------------- Глобальные обработчики -------------------------

document.addEventListener('click', (event) => {
  const link = event.target.closest?.('a[data-link]');
  if (link && el.shell && !el.shell.hidden) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const href = link.getAttribute('href');
    if (href && href.startsWith('/')) {
      event.preventDefault();
      if (href.includes('#')) {
        // Для внутренних ссылок с хэшем переходим без полной перезагрузки.
        const [path, hash] = href.split('#');
        if (path !== location.pathname) navigate(path).then(() => { const t = document.getElementById(hash); t?.scrollIntoView({ behavior: 'smooth' }); });
        else { const t = document.getElementById(hash); t?.scrollIntoView({ behavior: 'smooth' }); }
      } else navigate(href);
    }
    return;
  }
  if (!event.target.closest?.('.menu-wrap')) closePopovers();
});

let bellRequestSeq = 0;
el.bellBtn?.addEventListener('click', async (event) => {
  event.stopPropagation();
  if (state.bellOpen) {
    closePopovers();
    return;
  }
  closePopovers('bell');
  const seq = ++bellRequestSeq;
  await renderBell();
  if (seq !== bellRequestSeq) return;
});

el.bellPanel?.addEventListener('click', async (event) => {
  const readAll = event.target.closest('[data-read-all]');
  if (readAll) {
    event.preventDefault();
    await markAllRead();
    return;
  }
  if (event.target.closest('[data-bell-retry]')) renderBell();
});

el.userBtn?.addEventListener('click', (event) => {
  event.stopPropagation();
  if (!el.userMenu.hidden) {
    closePopovers();
    return;
  }
  closePopovers('user');
  openUserMenu();
});

el.userMenu?.addEventListener('click', async (event) => {
  const action = event.target.closest('[data-action="logout"]');
  if (action) {
    event.preventDefault();
    closePopovers();
    await logout();
  }
});

el.sidebar?.addEventListener('click', async (event) => {
  const toggle = event.target.closest('[data-unit-toggle]');
  if (toggle) {
    event.preventDefault();
    event.stopPropagation();
    const id = Number(toggle.dataset.unitToggle);
    const unit = state.nav?.units?.find((u) => u.id === id);
    if (!unit?.children_count) return;
    if (state.expanded.has(id)) state.expanded.delete(id);
    else state.expanded.add(id);
    saveExpanded();
    renderSidebar();
    return;
  }
  const treeAction = event.target.closest('[data-tree-action]');
  if (treeAction) {
    const units = state.nav?.units || [];
    if (treeAction.dataset.treeAction === 'expand') {
      state.expanded = new Set(units.filter((u) => u.children_count > 0).map((u) => u.id));
    } else {
      state.expanded = new Set();
    }
    saveExpanded();
    renderSidebar();
    return;
  }
  const readAll = event.target.closest('[data-read-all]');
  if (readAll) {
    if (readAll.disabled) return;
    event.preventDefault();
    await markAllRead();
  }
});

el.searchForm?.addEventListener('submit', (event) => {
  event.preventDefault();
  const rawQuery = el.searchInput.value.trim();
  const q = rawQuery.replace(/^#+/, '').trim();
  if (q.length < 2) {
    toast('Введите минимум два символа для поиска', 'info');
    el.searchInput.focus();
    return;
  }
  navigate(`/search?q=${encodeURIComponent(q)}`);
});

el.createBtn?.addEventListener('click', () => navigate('/articles/new'));
el.menuToggle?.addEventListener('click', () => {
  const open = !el.sidebar.classList.contains('open');
  el.sidebar.classList.toggle('open', open);
  el.overlay.classList.toggle('open', open);
  el.menuToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
});
el.overlay?.addEventListener('click', closeMobileSidebar);

document.addEventListener('keydown', (event) => {
  const target = event.target;
  const typing = target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
  if (event.key === 'Escape') {
    closePopovers();
    if (el.sidebar.classList.contains('open')) closeMobileSidebar();
  }
  if (event.key === '/' && !typing && !el.shell.hidden && !document.querySelector('dialog[open]')) {
    event.preventDefault();
    el.searchInput.focus();
    el.searchInput.select();
  }
});

window.addEventListener('popstate', () => { handleRoute(); });

window.addEventListener('wiki:auth-expired', () => {
  if (!state.me) return;
  const returnTo = location.pathname !== '/login' && location.pathname !== '/welcome' ? location.pathname + location.search : null;
  state.me = null;
  state.nav = null;
  setCsrf('');
  history.replaceState({}, '', '/login');
  showAuth('login', returnTo);
});

window.addEventListener('wiki:navigate', (event) => { if (event.detail?.path) navigate(event.detail.path); });

boot();

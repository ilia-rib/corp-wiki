import { api } from '../api.js';
import {
  icon, esc, unitTypeIcon, unitTypeLabel, articleRowCard, debounce, openTagFilterModal,
  activeTagChipsHtml,
} from '../ui.js';

function isInSubtree(unitId, rootId, units) {
  if (!rootId) return false;
  let current = units.find((u) => u.id === unitId);
  let guard = 0;
  while (current && guard < 100) {
    if (current.id === rootId) return true;
    current = current.parent_id ? units.find((u) => u.id === current.parent_id) : null;
    guard += 1;
  }
  return false;
}

function canCreateIn(unitId, ctx) {
  const { user, nav } = ctx;
  if (user.role === 'admin') return true;
  if (!unitId) return true;
  if (!user.unit_id) return false;
  if (user.role === 'manager') return isInSubtree(unitId, user.unit_id, nav.units || []);
  return unitId === user.unit_id;
}

function parseIds(raw) {
  return [...new Set(String(raw || '').split(',').map((v) => Number(v.trim())).filter((n) => Number.isInteger(n) && n > 0))];
}

function collectSubtreeIds(rootId, units) {
  const ids = new Set();
  if (!rootId) return ids;
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop();
    if (ids.has(id)) continue;
    ids.add(id);
    for (const u of units) if (u.parent_id === id) stack.push(u.id);
  }
  return ids;
}

export async function render(ctx) {
  const { params, user, nav } = ctx;
  const unitId = params.id || null;
  const queryTagIds = parseIds(ctx.query?.get('tag_ids'));
  const queryTagMode = ctx.query?.get('tag_mode') === 'any' ? 'any' : 'all';
  const articleParams = new URLSearchParams({ limit: '100', sort: 'recent' });
  if (unitId) articleParams.set('unit_id', String(unitId));
  if (queryTagIds.length) {
    articleParams.set('tag_ids', queryTagIds.join(','));
    articleParams.set('tag_mode', queryTagMode);
  }
  const unitPromise = unitId ? api(`/api/units/${unitId}`) : Promise.resolve(null);
  const articlesPromise = api(`/api/articles?${articleParams.toString()}`);
  const tagsPromise = api('/api/tags').catch(() => ({ items: [] }));
  const [unitData, articlesData, tagsData] = await Promise.all([unitPromise, articlesPromise, tagsPromise]);
  const unit = unitData?.item || null;
  const children = unitData?.children || [];
  const items = articlesData.items || [];
  const allTags = tagsData.items || [];
  const allUnits = nav?.units || [];
  const tagScopeIds = unitId ? collectSubtreeIds(unitId, allUnits) : null;
  const availableFilterTags = allTags.filter((tag) => tag.scope !== 'local' || !tagScopeIds || tagScopeIds.has(tag.unit_id));
  const childIds = new Set(children.map((c) => c.id));
  const mgmt = ['admin', 'manager'].includes(user.role);
  const canCreate = unitId ? canCreateIn(unitId, ctx) : true;
  const newHref = `/articles/new${unitId ? `?unit=${unitId}` : (user.unit_id ? `?unit=${user.unit_id}` : '')}`;
  const myNav = ctx.nav || nav || {};
  const moderationCount = myNav.moderation_count ?? 0;
  const unreadHere = unitId ? nav.units.find((u) => u.id === unitId)?.unread ?? 0 : 0;
  const iconName = unit ? unitTypeIcon(unit.type) : 'library';
  const title = unit ? unit.name : 'Все статьи';
  const subtitle = unit
    ? (unit.description || `${unitTypeLabel(unit.type)} · опубликованные материалы подразделения и вложенных отделов.`)
    : 'Опубликованные материалы, доступные вам в пространстве знаний. Используйте поиск и фильтры, чтобы быстро найти нужное.';
  const breadcrumbs = unit
    ? `<nav class="breadcrumbs" aria-label="Навигационная цепочка"><a href="/articles" data-link>Все статьи</a>${unit.breadcrumbs.map((b, idx) => `<span class="sep">${icon('chevron-right')}</span>${idx === unit.breadcrumbs.length - 1 ? `<span class="current">${esc(b.name)}</span>` : `<a href="/unit/${b.id}" data-link>${esc(b.name)}</a>`}`).join('')}</nav>`
    : `<nav class="breadcrumbs" aria-label="Навигационная цепочка"><a href="/" data-link>Обзор</a><span class="sep">${icon('chevron-right')}</span><span class="current">Все статьи</span></nav>`;

  const headMeta = unit ? `
    <div class="unit-headline-meta">
      <span>${icon(iconName)} ${esc(unit.type_label || unitTypeLabel(unit.type))}</span>
      <span>${icon('user')} ${unit.head ? `Руководитель: <a href="/users" data-link style="color:#365fb0;font-weight:600">${esc(unit.head.full_name)}</a>` : 'Руководитель не назначен'}</span>
      ${unit.user_count ? `<span>${icon('users')} ${unit.user_count} чел.</span>` : ''}
      <span>${icon('file-text')} ${items.length} материал${items.length % 10 === 1 && items.length % 100 !== 11 ? '' : items.length % 10 >= 2 && items.length % 10 <= 4 && (items.length % 100 < 12 || items.length % 100 > 14) ? 'а' : 'ов'}</span>
    </div>` : `
    <div class="unit-headline-meta">
      <span>${icon('library')} Общее пространство знаний</span>
      <span>${icon('eye')} Видны только доступные вам статьи</span>
    </div>`;

  const childrenHtml = children.length ? `<div class="unit-children" aria-label="Вложенные подразделения">${children.map((c) => `
    <a class="unit-child-chip" href="/unit/${c.id}" data-link>
      ${icon(unitTypeIcon(c.type))} ${esc(c.name)}
      ${c.unread > 0 ? `<span class="unread-badge" title="Непрочитанных: ${c.unread}">${c.unread > 99 ? '99+' : c.unread}</span>` : ''}
    </a>`).join('')}</div>` : '';

  const actions = `
    <div class="page-actions">
      ${unitId && unreadHere > 0 ? `<button class="btn btn-secondary" type="button" id="unit-read-all">${icon('check')} Прочитать всё</button>` : ''}
      ${unit && mgmt ? `<a class="btn btn-secondary" href="/structure${unitId ? `?edit=${unitId}` : ''}" data-link>${icon('edit')} Подразделение</a>` : ''}
      ${canCreate ? `<a class="btn btn-primary" href="${newHref}" data-link>${icon('plus')} Новая статья</a>` : ''}
    </div>`;

  const tabs = `<div class="tabs-row">
    <div class="tabs">
      <a class="tab active" href="${unitId ? `/unit/${unitId}` : '/articles'}" data-link>${icon('file-text')} Статьи <span class="tab-count" id="tab-count">${items.length}</span></a>
      ${mgmt ? `<a class="tab" href="/moderation" data-link>${icon('shield')} Модерация ${moderationCount > 0 ? `<span class="tab-count">${moderationCount}</span>` : ''}</a>` : ''}
      ${mgmt ? `<a class="tab" href="/reports" data-link>${icon('chart')} Отчёты</a>` : ''}
    </div>
    ${unitId ? `<div class="segmented" role="group" aria-label="Область списка">
      <button type="button" class="active" id="scope-subtree">${icon('layers')} С вложенными</button>
      <button type="button" id="scope-direct">${icon('folder')} Только этот раздел</button>
    </div>` : ''}
  </div>`;

  const authors = [...new Map(items.map((a) => [a.author_id, { id: a.author_id, name: a.author_name }])).values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  const filters = `<div class="filters-bar" id="unit-filters">
    <div class="search-field">
      ${icon('search')}<input class="input input-sm" id="unit-search" type="search" placeholder="Поиск по статьям этого раздела…" aria-label="Поиск по статьям раздела" autocomplete="off">
    </div>
    <select class="select select-inline input-sm" id="author-filter" aria-label="Фильтр по автору">
      <option value="">Все авторы</option>${authors.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}
    </select>
    <select class="select select-inline input-sm" id="sort-filter" aria-label="Сортировка">
      <option value="recent">Сначала новые</option>
      <option value="oldest">Сначала старые</option>
      <option value="title">По заголовку А–Я</option>
    </select>
    <button class="btn btn-secondary btn-sm" type="button" id="tag-filter-btn">${icon('tag')} Метки${queryTagIds.length ? ` <span class="badge badge-blue" style="padding:0 6px">${queryTagIds.length}</span>` : ''}</button>
    <button class="btn btn-ghost btn-sm" type="button" id="reset-filters" hidden>${icon('x')} Сбросить</button>
  </div>`;

  const html = `<div class="page">
    ${breadcrumbs}
    <div class="unit-hero">
      <div class="unit-hero-icon">${icon(iconName)}</div>
      <div class="unit-hero-body">
        <h1 class="page-title">${esc(title)}</h1>
        <p class="page-subtitle">${esc(subtitle)}</p>
        ${headMeta}
      </div>
      ${actions}
    </div>
    ${childrenHtml}
    ${tabs}
    ${filters}
    <div class="active-tag-chips" id="active-tag-chips" aria-label="Выбранные метки" ${queryTagIds.length ? '' : 'hidden'}>${activeTagChipsHtml(queryTagIds, allTags)}</div>
    <div class="articles-panel" id="unit-article-list"></div>
    <div class="pagination-note" id="unit-list-note" hidden></div>
  </div>`;

  return {
    title,
    html,
    mount(root) {
      const state = { q: '', author: '', sort: 'recent', includeChildren: true };
      const listEl = root.querySelector('#unit-article-list');
      const countEl = root.querySelector('#tab-count');
      const noteEl = root.querySelector('#unit-list-note');
      const resetBtn = root.querySelector('#reset-filters');
      const searchEl = root.querySelector('#unit-search');
      const authorEl = root.querySelector('#author-filter');
      const sortEl = root.querySelector('#sort-filter');
      const scopeSubtree = root.querySelector('#scope-subtree');
      const scopeDirect = root.querySelector('#scope-direct');
      const tagFilterBtn = root.querySelector('#tag-filter-btn');
      const activeTagsEl = root.querySelector('#active-tag-chips');
      const applyTagFilter = (tagIds, tagMode) => {
        const params = new URLSearchParams();
        if (tagIds.length) {
          params.set('tag_ids', tagIds.join(','));
          params.set('tag_mode', tagMode === 'any' ? 'any' : 'all');
        }
        const queryString = params.toString();
        ctx.navigate(`${location.pathname}${queryString ? `?${queryString}` : ''}`);
      };

      const paint = () => {
        const needle = state.q.trim().toLowerCase();
        let rows = items.filter((a) => {
          if (!state.includeChildren && unitId && a.unit_id !== unitId) return false;
          if (state.author && String(a.author_id) !== state.author) return false;
          if (needle) {
            const hay = `${a.title} ${a.summary} ${(a.tags || []).join(' ')} ${a.author_name} ${a.unit_name}`.toLowerCase();
            if (!hay.includes(needle)) return false;
          }
          return true;
        });
        if (state.sort === 'title') rows.sort((a, b) => a.title.localeCompare(b.title, 'ru'));
        else if (state.sort === 'oldest') rows.sort((a, b) => String(a.first_published_at || a.created_at).localeCompare(String(b.first_published_at || b.created_at)));
        else rows.sort((a, b) => String(b.first_published_at || b.created_at).localeCompare(String(a.first_published_at || a.created_at)));
        countEl.textContent = String(rows.length);
        if (!rows.length) {
          const filtered = needle || state.author || queryTagIds.length > 0 || (!state.includeChildren && unitId);
          listEl.innerHTML = `<div class="card empty-state">
            <div class="empty-state-icon">${icon(filtered ? 'search' : 'file-plus')}</div>
            <h3>${filtered ? 'Ничего не найдено' : 'Опубликованных статей пока нет'}</h3>
            <p>${filtered ? 'Попробуйте изменить запрос, автора, выбранные метки или область списка.' : 'Первая статья появится здесь после проверки руководителем. Вы можете создать её уже сейчас.'}</p>
            ${filtered ? `<button class="btn btn-secondary" type="button" id="empty-reset">${icon('refresh')} Сбросить фильтры</button>` : (canCreate ? `<a class="btn btn-primary" href="${newHref}" data-link>${icon('plus')} Создать статью</a>` : '')}
          </div>`;
          const emptyReset = listEl.querySelector('#empty-reset');
          if (emptyReset) emptyReset.addEventListener('click', reset);
        } else {
          listEl.innerHTML = `<div class="article-list">${rows.map((a) => articleRowCard(a)).join('')}</div>`;
        }
        noteEl.hidden = !(articlesData.total > items.length);
        if (!noteEl.hidden) noteEl.textContent = `Показаны первые ${items.length} из ${articlesData.total} доступных статей. Уточните запрос, чтобы увидеть остальные.`;
        resetBtn.hidden = !(needle || state.author || state.sort !== 'recent' || !state.includeChildren || queryTagIds.length > 0);
      };
      const reset = () => {
        if (queryTagIds.length > 0) {
          ctx.navigate(location.pathname);
          return;
        }
        state.q = ''; state.author = ''; state.sort = 'recent'; state.includeChildren = true;
        searchEl.value = ''; authorEl.value = ''; sortEl.value = 'recent';
        scopeSubtree?.classList.add('active'); scopeDirect?.classList.remove('active');
        paint();
      };
      const debouncedPaint = debounce(paint, 160);
      searchEl?.addEventListener('input', () => { state.q = searchEl.value; debouncedPaint(); });
      authorEl?.addEventListener('change', () => { state.author = authorEl.value; paint(); });
      sortEl?.addEventListener('change', () => { state.sort = sortEl.value; paint(); });
      tagFilterBtn?.addEventListener('click', () => {
        openTagFilterModal({
          tags: availableFilterTags,
          selected: queryTagIds,
          mode: queryTagMode,
          title: unit ? `Метки раздела «${unit.name}»` : 'Фильтр по меткам',
          description: unit
            ? 'Показаны глобальные метки и локальные метки этого подразделения и вложенных в него. Можно выбрать несколько и сочетать глобальные с локальными.'
            : 'Можно выбрать несколько глобальных и локальных меток. Режим «Все выбранные» требует наличия каждой отмеченной метки.',
          onApply: ({ tag_ids, tag_mode }) => applyTagFilter(tag_ids, tag_mode),
        });
      });
      activeTagsEl?.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-remove-tag]');
        if (!btn) return;
        const removeId = Number(btn.dataset.removeTag);
        applyTagFilter(queryTagIds.filter((id) => id !== removeId), queryTagMode);
      });
      resetBtn?.addEventListener('click', reset);
      scopeSubtree?.addEventListener('click', () => {
        state.includeChildren = true; scopeSubtree.classList.add('active'); scopeDirect.classList.remove('active'); paint();
      });
      scopeDirect?.addEventListener('click', () => {
        state.includeChildren = false; scopeDirect.classList.add('active'); scopeSubtree.classList.remove('active'); paint();
      });
      root.querySelector('#unit-read-all')?.addEventListener('click', async () => {
        const res = await ctx.markAllRead(unitId);
        if (res) await ctx.handleRoute();
      });
      paint();
    },
  };
}

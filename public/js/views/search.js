import { api } from '../api.js';
import {
  icon, esc, articleRowCard, openTagFilterModal, activeTagChipsHtml,
} from '../ui.js';

function parseIds(raw) {
  return [...new Set(String(raw || '').split(',').map((v) => Number(v.trim())).filter((n) => Number.isInteger(n) && n > 0))];
}

export async function render(ctx) {
  const rawQ = String(ctx.query?.get('q') || '').trim();
  const q = rawQ.replace(/^#+/, '').trim().slice(0, 120);
  const tagIds = parseIds(ctx.query?.get('tag_ids'));
  const tagMode = ctx.query?.get('tag_mode') === 'any' ? 'any' : 'all';
  const tagsRes = await api('/api/tags').catch(() => ({ items: [] }));
  const allTags = tagsRes.items || [];
  const hasQuery = q.length >= 2 || tagIds.length > 0;
  let data = { query: q, items: [], total: 0 };
  if (hasQuery) {
    const params = new URLSearchParams();
    if (q.length >= 2) params.set('q', q);
    if (tagIds.length) {
      params.set('tag_ids', tagIds.join(','));
      params.set('tag_mode', tagMode);
    }
    data = await api(`/api/search?${params.toString()}`);
  }
  const items = data.items || [];
  const tagFilterLabel = tagIds.length ? ` <span class="badge badge-blue" style="padding:0 6px">${tagIds.length}</span>` : '';
  let content;
  if (!hasQuery) {
    content = `<div class="card empty-state"><div class="empty-state-icon">${icon('search')}</div><h3>Введите запрос или выберите метки</h3><p>Ищите по заголовкам, тексту статей, авторам, названиям подразделений и меткам. Можно ввести название метки как хэштег — например, <strong>#поддержка</strong> — или отметить несколько меток кнопкой «Метки».</p></div>`;
  } else if (items.length) {
    content = `<div class="section-head"><h2>${icon('search')} Найдено материалов: ${data.total}</h2><span class="muted" style="font-size:12px">Учитываются только доступные вам опубликованные статьи</span></div>
      <div class="article-list">${items.map((a) => articleRowCard({ ...a, summary: a.snippet || a.summary }, { query: q.length >= 2 ? q : '' })).join('')}</div>
      ${data.total > items.length ? `<div class="pagination-note">Показаны первые ${items.length} результатов. Уточните запрос, если нужное не нашлось.</div>` : ''}`;
  } else {
    content = `<div class="card empty-state"><div class="empty-state-icon">${icon('file-text')}</div><h3>${tagIds.length && q.length < 2 ? 'По выбранным меткам ничего не найдено' : `По запросу «${esc(q)}» ничего не найдено`}</h3><p>Попробуйте изменить формулировку, выбрать другие метки или проверить раскладку клавиатуры. Возможно, статья ещё не опубликована или недоступна вам по правилам видимости.</p><a class="btn btn-secondary" href="/articles?${tagIds.length ? `tag_ids=${tagIds.join(',')}&tag_mode=${tagMode}` : ''}" data-link>${icon('library')} Перейти к каталогу статей</a></div>`;
  }

  const html = `<div class="page page-narrow">
    <nav class="breadcrumbs" aria-label="Навигационная цепочка"><a href="/" data-link>Обзор</a><span class="sep">${icon('chevron-right')}</span><span class="current">Поиск</span></nav>
    <div class="page-header">
      <div class="page-header-main">
        <div class="eyebrow">${icon('search')} Поиск по пространству</div>
        <h1 class="page-title">Поиск по базе знаний</h1>
        <p class="page-subtitle">Найдите инструкцию, регламент или полезный опыт. Можно искать по словам и по меткам — глобальным и локальным, выбирая несколько меток и режим совпадения.</p>
      </div>
    </div>
    <form class="card report-controls" id="search-page-form" style="padding:14px 16px;margin-bottom:10px">
      <div class="field grow-field" style="max-width:none;flex:1 1 360px"><label class="field-label" for="search-page-input">Поисковый запрос или #метка</label><input class="input" id="search-page-input" type="search" name="q" value="${esc(q)}" placeholder="Например, регламент, #поддержка, доступ к CRM…" autocomplete="off"></div>
      <div class="controls-actions" style="margin-left:0">
        <button class="btn btn-secondary" type="button" id="search-tag-btn">${icon('tag')} Метки${tagFilterLabel}</button>
        <button class="btn btn-primary" type="submit">${icon('search')} Найти</button>
      </div>
    </form>
    <div class="active-tag-chips" id="search-active-tags" aria-label="Выбранные метки" style="margin-bottom:13px" ${tagIds.length ? '' : 'hidden'}>${activeTagChipsHtml(tagIds, allTags)}</div>
    ${content}
  </div>`;

  return {
    title: q ? `Поиск: ${q}` : (tagIds.length ? 'Поиск по меткам' : 'Поиск'),
    html,
    mount(root) {
      const form = root.querySelector('#search-page-form');
      const input = root.querySelector('#search-page-input');
      const activeTagsEl = root.querySelector('#search-active-tags');
      const navigateWith = (nextQ, nextTagIds, nextTagMode) => {
        const params = new URLSearchParams();
        const normalizedQ = String(nextQ || '').trim().replace(/^#+/, '').trim();
        if (normalizedQ.length >= 2) params.set('q', normalizedQ);
        if (nextTagIds.length) {
          params.set('tag_ids', nextTagIds.join(','));
          params.set('tag_mode', nextTagMode === 'any' ? 'any' : 'all');
        }
        const qs = params.toString();
        ctx.navigate(`/search${qs ? `?${qs}` : ''}`);
      };
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const value = String(new FormData(form).get('q') || '').trim().replace(/^#+/, '').trim();
        if (value.length < 2 && tagIds.length === 0) {
          input.focus();
          return;
        }
        navigateWith(value, tagIds, tagMode);
      });
      root.querySelector('#search-tag-btn').addEventListener('click', () => {
        openTagFilterModal({
          tags: allTags,
          selected: tagIds,
          mode: tagMode,
          title: 'Поиск по меткам',
          description: 'Отметьте глобальные и/или локальные метки. Можно искать только по меткам, оставив текстовый запрос пустым.',
          onApply: ({ tag_ids, tag_mode }) => navigateWith(q.length >= 2 ? q : '', tag_ids, tag_mode),
        });
      });
      activeTagsEl.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-remove-tag]');
        if (!btn) return;
        const removeId = Number(btn.dataset.removeTag);
        navigateWith(q.length >= 2 ? q : '', tagIds.filter((id) => id !== removeId), tagMode);
      });
      if (!hasQuery) input.focus();
    },
  };
}

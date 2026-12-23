import { api } from '../api.js';
import { icon, esc, articleRowCard } from '../ui.js';

export async function render(ctx) {
  const q = String(ctx.query?.get('q') || '').trim().slice(0, 120);
  const data = q.length >= 2 ? await api(`/api/search?q=${encodeURIComponent(q)}`) : { query: q, items: [], total: 0 };
  const items = data.items || [];
  const content = q.length < 2
    ? `<div class="card empty-state"><div class="empty-state-icon">${icon('search')}</div><h3>Введите поисковый запрос</h3><p>Ищите по заголовкам, тексту статей, меткам, авторам и названиям подразделений. Минимум два символа.</p></div>`
    : items.length
      ? `<div class="section-head"><h2>${icon('search')} Найдено материалов: ${data.total}</h2><span class="muted" style="font-size:12px">Поиск учитывает только доступные вам опубликованные статьи</span></div>
        <div class="article-list">${items.map((a) => articleRowCard({ ...a, summary: a.snippet || a.summary }, { query: q })).join('')}</div>
        ${data.total > items.length ? `<div class="pagination-note">Показаны первые ${items.length} результатов. Уточните запрос, если нужное не нашлось.</div>` : ''}`
      : `<div class="card empty-state"><div class="empty-state-icon">${icon('file-text')}</div><h3>По запросу «${esc(q)}» ничего не найдено</h3><p>Попробуйте изменить формулировку, использовать синоним или проверить раскладку клавиатуры. Возможно, статья ещё не опубликована или недоступна вам по правилам видимости.</p><a class="btn btn-secondary" href="/articles" data-link>${icon('library')} Перейти ко всем статьям</a></div>`;

  const html = `<div class="page page-narrow">
    <nav class="breadcrumbs" aria-label="Навигационная цепочка"><a href="/" data-link>Обзор</a><span class="sep">${icon('chevron-right')}</span><span class="current">Поиск</span></nav>
    <div class="page-header">
      <div class="page-header-main">
        <div class="eyebrow">${icon('search')} Поиск по пространству</div>
        <h1 class="page-title">Поиск по базе знаний</h1>
        <p class="page-subtitle">Найдите инструкцию, регламент или полезный опыт. Результаты учитывают права доступа вашей учётной записи.</p>
      </div>
    </div>
    <form class="card report-controls" id="search-page-form" style="padding:14px 16px;margin-bottom:17px">
      <div class="field grow-field" style="max-width:none;flex:1 1 380px"><label class="field-label" for="search-page-input">Поисковый запрос</label><input class="input" id="search-page-input" type="search" name="q" value="${esc(q)}" placeholder="Например, регламент согласования, отпуск, доступ к CRM…" autocomplete="off" autofocus></div>
      <div class="controls-actions" style="margin-left:0"><button class="btn btn-primary" type="submit">${icon('search')} Найти</button></div>
    </form>
    ${content}
  </div>`;

  return {
    title: q ? `Поиск: ${q}` : 'Поиск',
    html,
    mount(root) {
      const form = root.querySelector('#search-page-form');
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const value = String(new FormData(form).get('q') || '').trim();
        if (value.length < 2) {
          root.querySelector('#search-page-input').focus();
          return;
        }
        ctx.navigate(`/search?q=${encodeURIComponent(value)}`);
      });
    },
  };
}

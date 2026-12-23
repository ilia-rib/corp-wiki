import { api } from '../api.js';
import { icon, esc, fmtDateTime, relativeTime, statusBadge, avatar, unitTypeIcon, toast } from '../ui.js';

export async function render(ctx) {
  const { user } = ctx;
  if (!['admin', 'manager'].includes(user.role)) {
    return {
      title: 'Модерация',
      html: `<div class="page"><div class="error-state"><div class="empty-state-icon" style="background:#fff4e3;color:#a85b0c">${icon('lock')}</div><h2>Раздел доступен руководителям</h2><p>Очередь модерации видят руководители подразделений и администратор. Ваши статьи проверяет руководитель.</p><div class="not-found-actions"><a class="btn btn-primary" href="/" data-link>На главную</a></div></div></div>`,
    };
  }
  const data = await api('/api/moderation');
  const articles = data.pending_articles || [];
  const proposals = data.pending_proposals || [];
  let filter = 'all';

  const articleCard = (a) => `<a class="moderation-card" href="/article/${a.id}" data-link>
    <span class="article-row-icon" style="background:#fff5e6;color:#a9661d">${icon('file-text')}</span>
    <div class="moderation-card-main">
      <div class="moderation-card-title">${esc(a.title)} <span class="badge badge-amber" style="vertical-align:2px">Новая статья</span></div>
      ${a.summary ? `<div class="muted" style="font-size:12.5px;line-height:1.5;margin-bottom:8px">${esc(a.summary)}</div>` : ''}
      <div class="moderation-card-meta">
        <span>${avatar({ id: a.author_id, full_name: a.author_name }, 'sm')} ${esc(a.author_name)}${a.author_title ? ` · ${esc(a.author_title)}` : ''}</span>
        <span>${icon(unitTypeIcon('division'))} ${esc(a.unit_name)}</span>
        <span>${icon('clock')} ${relativeTime(a.submitted_at || a.updated_at)}</span>
        <span>${icon('shield')} ${a.author_role === 'manager' ? 'Руководитель подчинённого подразделения' : 'Сотрудник'}</span>
      </div>
    </div>
    <span class="btn btn-secondary btn-sm" style="align-self:center;pointer-events:none">${icon('eye')} Проверить</span>
  </a>`;

  const proposalCard = (p) => `<a class="moderation-card" href="/article/${p.article_id}" data-link>
    <span class="article-row-icon" style="background:#f0edff;color:#5e49ce">${icon('edit')}</span>
    <div class="moderation-card-main">
      <div class="moderation-card-title">${esc(p.article_title)} <span class="badge badge-violet" style="vertical-align:2px">Предложена правка</span></div>
      <div class="moderation-card-meta">
        <span>${avatar({ id: p.proposer_id, full_name: p.proposer_name }, 'sm')} ${esc(p.proposer_name)}${p.proposer_title ? ` · ${esc(p.proposer_title)}` : ''}</span>
        <span>${icon(unitTypeIcon('division'))} ${esc(p.unit_name)}</span>
        <span>${icon('clock')} ${relativeTime(p.created_at)}</span>
      </div>
      ${p.comment ? `<div class="moderation-card-comment"><strong>Автор:</strong> ${esc(p.comment)}</div>` : ''}
      ${p.title !== p.article_title ? `<div class="moderation-card-comment"><strong>Новый заголовок:</strong> ${esc(p.title)}</div>` : ''}
    </div>
    <span class="btn btn-secondary btn-sm" style="align-self:center;pointer-events:none">${icon('eye')} Посмотреть</span>
  </a>`;

  const html = `<div class="page page-narrow">
    <nav class="breadcrumbs" aria-label="Навигационная цепочка"><a href="/" data-link>Обзор</a><span class="sep">${icon('chevron-right')}</span><span class="current">Модерация</span></nav>
    <div class="page-header">
      <div class="page-header-main">
        <div class="eyebrow">${icon('shield')} Контроль публикаций</div>
        <h1 class="page-title">Модерация</h1>
        <p class="page-subtitle">Проверяйте новые статьи и предложенные изменения до публикации. Одобренные материалы сразу становятся доступны читателям; отклонённые возвращаются автору с комментарием.</p>
      </div>
      <div class="page-actions"><a class="btn btn-secondary" href="/reports" data-link>${icon('chart')} Отчёты</a></div>
    </div>
    <div class="moderation-summary" role="tablist" aria-label="Фильтр очереди">
      <button type="button" class="moderation-pill" data-mod-filter="all">Все задачи <strong>${data.total || 0}</strong></button>
      <button type="button" class="moderation-pill" data-mod-filter="articles">${icon('file-text')} Новые статьи <strong>${articles.length}</strong></button>
      <button type="button" class="moderation-pill" data-mod-filter="proposals">${icon('edit')} Предложенные правки <strong>${proposals.length}</strong></button>
    </div>
    <div id="moderation-list"></div>
  </div>`;

  return {
    title: 'Модерация',
    html,
    mount(root) {
      const listEl = root.querySelector('#moderation-list');
      const pills = [...root.querySelectorAll('[data-mod-filter]')];
      const paint = () => {
        pills.forEach((p) => p.classList.toggle('active', p.dataset.modFilter === filter));
        const showArticles = filter === 'all' || filter === 'articles';
        const showProposals = filter === 'all' || filter === 'proposals';
        const blocks = [];
        if (showArticles && articles.length) {
          blocks.push(`<div class="section-head"><h2>${icon('file-text')} Новые статьи <span class="badge badge-amber">${articles.length}</span></h2></div><div class="moderation-list">${articles.map(articleCard).join('')}</div>`);
        }
        if (showProposals && proposals.length) {
          blocks.push(`<div class="section-head" style="margin-top:${blocks.length ? '22px' : '0'}"><h2>${icon('edit')} Предложенные правки <span class="badge badge-violet">${proposals.length}</span></h2></div><div class="moderation-list">${proposals.map(proposalCard).join('')}</div>`);
        }
        if (!blocks.length) {
          const emptyText = filter === 'all'
            ? 'Очередь модерации пуста. Новые статьи и предложенные правки появятся здесь, когда авторы отправят их на проверку.'
            : filter === 'articles' ? 'Новых статей на проверке нет.' : 'Предложенных правок нет.';
          blocks.push(`<div class="card empty-state"><div class="empty-state-icon" style="background:#e9f8f2;color:#0b8a63">${icon('check-circle')}</div><h3>Всё проверено</h3><p>${emptyText}</p><a class="btn btn-secondary" href="/" data-link>${icon('dashboard')} Вернуться на главную</a></div>`);
        }
        listEl.innerHTML = blocks.join('');
      };
      pills.forEach((pill) => pill.addEventListener('click', () => { filter = pill.dataset.modFilter; paint(); }));
      paint();
    },
  };
}

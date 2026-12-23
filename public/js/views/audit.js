import { api } from '../api.js';
import { icon, esc, fmtDateTime, toast, openModal } from '../ui.js';

const CATEGORY_LABELS = {
  auth: 'Аутентификация',
  articles: 'Статьи',
  moderation: 'Модерация',
  users: 'Пользователи',
  structure: 'Структура',
  access: 'Доступ и видимость',
  files: 'Файлы и экспорт',
  reports: 'Отчёты',
  ai: 'ИИ-помощник',
  notifications: 'Уведомления',
  system: 'Система',
};

const SEVERITY_LABELS = {
  info: 'Информация',
  warn: 'Предупреждение',
  security: 'Безопасность',
  error: 'Ошибка',
};

function itemDetailModal(item) {
  openModal({
    title: 'Детали записи журнала',
    subtitle: `#${item.id} · ${fmtDateTime(item.created_at)} · ${item.action}`,
    size: 'wide',
    body: `
      <div class="prop-list" style="margin-bottom:14px">
        <div class="prop-row"><div class="prop-label">Сообщение</div><div class="prop-value">${esc(item.message || '—')}</div></div>
        <div class="prop-row"><div class="prop-label">Пользователь</div><div class="prop-value">${esc(item.actor_name || 'Система')}${item.actor_login ? ` (@${esc(item.actor_login)})` : ''}</div></div>
        <div class="prop-row"><div class="prop-label">IP-адрес</div><div class="prop-value mono">${esc(item.ip || '—')}</div></div>
        <div class="prop-row"><div class="prop-label">Объект</div><div class="prop-value">${esc(item.entity_type || '—')}${item.entity_id ? ` #${esc(item.entity_id)}` : ''}</div></div>
        <div class="prop-row"><div class="prop-label">ID запроса</div><div class="prop-value mono" style="font-size:11.5px">${esc(item.request_id || '—')}</div></div>
      </div>
      <pre class="pre-json">${esc(JSON.stringify(item, null, 2))}</pre>
    `,
    footer: `<button type="button" class="btn btn-secondary" data-modal-close>Закрыть</button>`,
  });
}

function rowHtml(item) {
  const catLabel = CATEGORY_LABELS[item.category] || item.category;
  return `<tr>
    <td><div>${fmtDateTime(item.created_at)}</div><div class="cell-sub mono">${esc((item.request_id || '').slice(0, 8))}</div></td>
    <td><span class="severity ${esc(item.severity)}">${esc(SEVERITY_LABELS[item.severity] || item.severity)}</span></td>
    <td><span class="audit-action">${esc(item.action)}</span><div class="cell-sub">${esc(catLabel)}</div></td>
    <td><div class="cell-main" style="font-size:12px">${esc(item.actor_name || 'Система')}</div><div class="cell-sub">${esc(item.actor_login ? '@' + item.actor_login : '')}${item.ip ? ` · ${esc(item.ip)}` : ''}</div></td>
    <td>${item.entity_type ? `${esc(item.entity_type)}${item.entity_id ? ` #${esc(item.entity_id)}` : ''}` : '—'}</td>
    <td><div class="audit-message">${esc(item.message || '—')}</div><button type="button" class="audit-detail-btn" data-audit-id="${item.id}">Детали</button></td>
  </tr>`;
}

export async function render(ctx) {
  const { user } = ctx;
  if (user.role !== 'admin') {
    return {
      title: 'Журнал действий',
      html: `<div class="page"><div class="error-state"><div class="empty-state-icon" style="background:#fff4e3;color:#a85b0c">${icon('lock')}</div><h2>Журнал доступен администратору</h2><p>Аудит действий пользователей и безопасности доступен только администратору системы.</p><div class="not-found-actions"><a class="btn btn-primary" href="/" data-link>На главную</a></div></div></div>`,
    };
  }
  const params = new URLSearchParams();
  for (const key of ['q', 'category', 'severity', 'from', 'to']) {
    const value = ctx.query?.get(key);
    if (value) params.set(key, value);
  }
  params.set('limit', '60');
  const data = await api(`/api/audit?${params.toString()}`);
  let items = [...(data.items || [])];
  const byId = new Map(items.map((i) => [i.id, i]));
  const categories = data.facets?.categories || [];
  const severities = data.facets?.severities || ['info', 'warn', 'security', 'error'];
  const filterSnapshot = new URLSearchParams(params);
  filterSnapshot.delete('limit');

  const html = `<div class="page">
    <nav class="breadcrumbs" aria-label="Навигационная цепочка"><a href="/" data-link>Обзор</a><span class="sep">${icon('chevron-right')}</span><span class="current">Журнал действий</span></nav>
    <div class="page-header">
      <div class="page-header-main">
        <div class="eyebrow">${icon('activity')} Аудит и работа над ошибками</div>
        <h1 class="page-title">Журнал действий</h1>
        <p class="page-subtitle">Каждое значимое действие фиксируется: входы и ошибки аутентификации, публикации и модерация, изменения пользователей и структуры, доступ к файлам, экспорт PDF и CSV. Записи не редактируются; пароли и токены в журнал не попадают.</p>
      </div>
    </div>
    <form class="card audit-filters" id="audit-form">
      <div class="field"><label class="field-label" for="aud-search">Поиск по журналу</label><input class="input" id="aud-search" name="q" type="search" placeholder="действие, сообщение, логин…" value="${esc(ctx.query?.get('q') || '')}"></div>
      <div class="field"><label class="field-label" for="aud-category">Категория</label><select class="select" id="aud-category" name="category"><option value="">Все категории</option>${categories.map((c) => `<option value="${esc(c)}" ${ctx.query?.get('category') === c ? 'selected' : ''}>${esc(CATEGORY_LABELS[c] || c)}</option>`).join('')}</select></div>
      <div class="field"><label class="field-label" for="aud-severity">Уровень</label><select class="select" id="aud-severity" name="severity"><option value="">Все уровни</option>${severities.map((s) => `<option value="${esc(s)}" ${ctx.query?.get('severity') === s ? 'selected' : ''}>${esc(SEVERITY_LABELS[s] || s)}</option>`).join('')}</select></div>
      <div class="field"><label class="field-label" for="aud-from">С даты</label><input class="input" type="date" id="aud-from" name="from" value="${esc(ctx.query?.get('from') || '')}"></div>
      <div class="field"><label class="field-label" for="aud-to">По дату</label><input class="input" type="date" id="aud-to" name="to" value="${esc(ctx.query?.get('to') || '')}"></div>
    </form>
    <div class="toolbar-row" style="margin-top:-5px">
      <div class="muted" style="font-size:12px">Найдено записей: <strong style="color:#3e4d65">${data.total}</strong>${items.length < data.total ? ` · показано ${items.length}` : ''}</div>
      <div class="toolbar-group">
        <button class="btn btn-secondary btn-sm" type="submit" form="audit-form">${icon('filter')} Применить фильтры</button>
        <a class="btn btn-ghost btn-sm" href="/audit" data-link>${icon('x')} Сбросить</a>
      </div>
    </div>
    <div class="table-card">
      <div class="table-scroll">
        <table class="data-table" style="min-width:980px">
          <thead><tr><th>Время</th><th>Уровень</th><th>Событие</th><th>Пользователь</th><th>Объект</th><th>Сообщение</th></tr></thead>
          <tbody id="audit-tbody">${items.map(rowHtml).join('')}</tbody>
        </table>
      </div>
      ${items.length === 0 ? `<div class="empty-state" style="padding:35px 20px"><div class="empty-state-icon">${icon('activity')}</div><h3>Записей не найдено</h3><p>Попробуйте изменить период, категорию или поисковый запрос.</p></div>` : ''}
      <div class="load-more-row" id="audit-more-row" ${items.length >= data.total ? 'hidden' : ''}><button class="btn btn-secondary btn-sm" type="button" id="audit-more">${icon('chevron-down')} Показать ещё</button></div>
    </div>
  </div>`;

  return {
    title: 'Журнал действий',
    html,
    mount(root) {
      const form = root.querySelector('#audit-form');
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const fd = new FormData(form);
        const next = new URLSearchParams();
        for (const key of ['q', 'category', 'severity', 'from', 'to']) {
          const val = String(fd.get(key) ?? '').trim();
          if (val) next.set(key, val);
        }
        const qs = next.toString();
        ctx.navigate(`/audit${qs ? `?${qs}` : ''}`);
      });
      const tbody = root.querySelector('#audit-tbody');
      tbody.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-audit-id]');
        if (!btn) return;
        const item = byId.get(Number(btn.dataset.auditId));
        if (item) itemDetailModal(item);
      });
      const moreRow = root.querySelector('#audit-more-row');
      const moreBtn = root.querySelector('#audit-more');
      let loading = false;
      moreBtn?.addEventListener('click', async () => {
        if (loading) return;
        loading = true;
        const original = moreBtn.innerHTML;
        moreBtn.disabled = true; moreBtn.innerHTML = '<span class="spinner sm"></span>Загружаем…';
        try {
          const nextParams = new URLSearchParams(filterSnapshot);
          nextParams.set('limit', '60');
          nextParams.set('offset', String(items.length));
          const next = await api(`/api/audit?${nextParams.toString()}`);
          for (const item of next.items || []) {
            items.push(item);
            byId.set(item.id, item);
          }
          tbody.insertAdjacentHTML('beforeend', (next.items || []).map(rowHtml).join(''));
          if (items.length >= next.total) moreRow.hidden = true;
        } catch (err) {
          toast(err.message, 'error');
          moreBtn.disabled = false; moreBtn.innerHTML = original;
        } finally {
          loading = false;
        }
      });
    },
  };
}

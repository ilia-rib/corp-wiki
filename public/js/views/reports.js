import { api, downloadWithToast } from '../api.js';
import {
  icon, esc, avatar, fmtDate, unitTypeIcon, unitTypeLabel, toast,
} from '../ui.js';

function ruRangeDate(value) {
  const d = new Date(`${value}T12:00:00`);
  return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }).format(d);
}

function pct(value, max) {
  if (!max) return 0;
  return Math.max(2, Math.round((value / max) * 100));
}

export async function render(ctx) {
  const { user } = ctx;
  if (!['admin', 'manager'].includes(user.role)) {
    return {
      title: 'Отчёты',
      html: `<div class="page"><div class="error-state"><div class="empty-state-icon" style="background:#fff4e3;color:#a85b0c">${icon('lock')}</div><h2>Отчёты доступны руководителям</h2><p>Статистику публикаций по сотрудникам и подразделениям видят руководители и администратор. Руководитель видит только своё подразделение и вложенные в него.</p><div class="not-found-actions"><a class="btn btn-primary" href="/" data-link>На главную</a></div></div></div>`,
    };
  }
  const initialParams = new URLSearchParams();
  for (const key of ['from', 'to', 'group_by', 'unit_id']) {
    const value = ctx.query?.get(key);
    if (value) initialParams.set(key, value);
  }
  const data = await api(`/api/reports?${initialParams.toString()}`);
  const groupBy = data.group_by;
  const rows = data.rows || [];
  const maxBar = groupBy === 'users'
    ? Math.max(0, ...rows.map((r) => r.published))
    : Math.max(0, ...rows.map((r) => r.subtree_published));
  const topRows = [...rows].sort((a, b) => groupBy === 'users' ? b.published - a.published : b.subtree_published - a.subtree_published).slice(0, 8);
  const selectedUnit = data.filter_unit_id ?? '';
  const isAdmin = user.role === 'admin';
  const formQuery = new URLSearchParams();
  formQuery.set('from', data.range.from);
  formQuery.set('to', data.range.to);
  formQuery.set('group_by', groupBy);
  if (data.filter_unit_id) formQuery.set('unit_id', String(data.filter_unit_id));

  const unitOptions = `<option value="">Все доступные подразделения</option>${(data.scope_units || []).map((u) => `<option value="${u.id}" ${selectedUnit === u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}`;
  const barsHtml = topRows.length && maxBar > 0
    ? `<div class="bars">${topRows.map((r) => {
      const value = groupBy === 'users' ? r.published : r.subtree_published;
      return `<div class="bar-row"><span class="bar-name" title="${esc(r.name)}">${esc(r.name)}</span><span class="bar-track"><span class="bar-fill" style="width:${value ? pct(value, maxBar) : 0}%"></span></span><span class="bar-value">${value}</span></div>`;
    }).join('')}</div>`
    : `<div class="empty-state" style="padding:28px 10px"><div class="empty-state-icon">${icon('chart')}</div><p style="margin:0">За выбранный период опубликованных статей нет — график появится, когда появятся данные.</p></div>`;

  let tableHtml;
  if (groupBy === 'users') {
    tableHtml = rows.length ? `<div class="table-scroll"><table class="data-table">
      <thead><tr><th>Сотрудник</th><th class="num-cell">Опубликовано</th><th class="num-cell">На модерации</th><th class="num-cell">Отклонено</th></tr></thead>
      <tbody>${rows.map((r) => `<tr>
        <td><div class="user-cell">${avatar(r, 'sm')}<div><div class="cell-main">${esc(r.name)}</div><div class="cell-sub">${esc(r.unit_name)}</div></div></div></td>
        <td class="num-cell strong">${r.published}</td>
        <td class="num-cell">${r.pending ? `<span class="badge badge-amber">${r.pending}</span>` : '0'}</td>
        <td class="num-cell">${r.rejected ? `<span class="badge badge-red">${r.rejected}</span>` : '0'}</td>
      </tr>`).join('')}</tbody>
    </table></div>` : `<div class="empty-state" style="padding:32px 20px"><div class="empty-state-icon">${icon('users')}</div><h3>Нет сотрудников в выборке</h3><p>Измените период или выберите другое подразделение.</p></div>`;
  } else {
    tableHtml = rows.length ? `<div class="table-scroll"><table class="data-table">
      <thead><tr><th>Подразделение</th><th class="num-cell">Опубликовано<br><span style="font-weight:500;text-transform:none;letter-spacing:0">с вложенными</span></th><th class="num-cell">Напрямую</th><th class="num-cell">На модерации</th><th class="num-cell">Отклонено</th></tr></thead>
      <tbody>${rows.map((r) => `<tr>
        <td><div class="user-cell"><span class="org-type-icon" style="width:29px;height:29px;border-radius:8px">${icon(unitTypeIcon(r.type))}</span><div><div class="cell-main">${esc(r.name)}</div><div class="cell-sub">${esc(r.type_label || unitTypeLabel(r.type))}</div></div></div></td>
        <td class="num-cell strong">${r.subtree_published}</td>
        <td class="num-cell">${r.direct_published}</td>
        <td class="num-cell">${r.subtree_pending ? `<span class="badge badge-amber">${r.subtree_pending}</span>` : '0'}</td>
        <td class="num-cell">${r.subtree_rejected ? `<span class="badge badge-red">${r.subtree_rejected}</span>` : '0'}</td>
      </tr>`).join('')}</tbody>
    </table></div>` : `<div class="empty-state" style="padding:32px 20px"><div class="empty-state-icon">${icon('building')}</div><h3>Нет подразделений в выборке</h3><p>Измените параметры отчёта.</p></div>`;
  }

  const html = `<div class="page">
    <nav class="breadcrumbs" aria-label="Навигационная цепочка"><a href="/" data-link>Обзор</a><span class="sep">${icon('chevron-right')}</span><span class="current">Отчёты</span></nav>
    <div class="page-header">
      <div class="page-header-main">
        <div class="eyebrow">${icon('chart')} Аналитика публикаций</div>
        <h1 class="page-title">Отчёты и статистика</h1>
        <p class="page-subtitle">Сколько статей опубликовано сотрудниками и подразделениями за период, сколько материалов находится на модерации и сколько отклонено. ${isAdmin ? 'Администратор видит все подразделения.' : 'Вы видите только своё подразделение и все вложенные в него.'}</p>
      </div>
      <div class="page-actions">
        <button class="btn btn-secondary" type="button" id="report-export">${icon('download')} Выгрузить CSV</button>
      </div>
    </div>
    <form class="card report-controls" id="report-form">
      <div class="field"><label class="field-label" for="rep-from">С даты</label><input class="input" type="date" id="rep-from" name="from" value="${esc(data.range.from)}" required></div>
      <div class="field"><label class="field-label" for="rep-to">По дату</label><input class="input" type="date" id="rep-to" name="to" value="${esc(data.range.to)}" required></div>
      <div class="field"><label class="field-label" for="rep-group">Группировка</label><select class="select" id="rep-group" name="group_by"><option value="users" ${groupBy === 'users' ? 'selected' : ''}>По сотрудникам</option><option value="units" ${groupBy === 'units' ? 'selected' : ''}>По подразделениям</option></select></div>
      <div class="field grow-field"><label class="field-label" for="rep-unit">Подразделение</label><select class="select" id="rep-unit" name="unit_id">${unitOptions}</select></div>
      <div class="controls-actions">
        <button class="btn btn-primary" type="submit">${icon('refresh')} Сформировать</button>
        <a class="btn btn-ghost" href="/reports" data-link>Сбросить</a>
      </div>
    </form>
    <div class="report-range-hint">Период: <strong>${esc(ruRangeDate(data.range.from))} — ${esc(ruRangeDate(data.range.to))}</strong> · учитываются статьи, впервые опубликованные за период${data.filter_unit_id ? ` · подразделение: ${esc((data.scope_units || []).find((u) => u.id === data.filter_unit_id)?.name || '')}` : ''}.</div>
    <section class="report-kpis" aria-label="Итоги за период">
      <div class="report-kpi"><span class="stat-icon green">${icon('check-circle')}</span><div><div class="num">${data.totals.published}</div><div class="lbl">Опубликовано за период</div></div></div>
      <div class="report-kpi"><span class="stat-icon amber">${icon('clock')}</span><div><div class="num">${data.totals.pending}</div><div class="lbl">На модерации сейчас</div></div></div>
      <div class="report-kpi"><span class="stat-icon red">${icon('x-circle')}</span><div><div class="num">${data.totals.rejected}</div><div class="lbl">Отклонено за период</div></div></div>
    </section>
    <div class="report-grid">
      <section class="card">
        <div class="card-head"><h2>${groupBy === 'users' ? 'Публикации по сотрудникам' : 'Публикации по подразделениям'}</h2><span class="muted" style="font-size:11.5px">за выбранный период</span></div>
        ${tableHtml}
      </section>
      <section class="card">
        <div class="card-head"><h2>Лидеры по публикациям</h2></div>
        <div class="card-body">${barsHtml}</div>
      </section>
    </div>
  </div>`;

  return {
    title: 'Отчёты',
    html,
    mount(root) {
      const form = root.querySelector('#report-form');
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const fd = new FormData(form);
        const params = new URLSearchParams();
        for (const key of ['from', 'to', 'group_by', 'unit_id']) {
          const val = String(fd.get(key) ?? '').trim();
          if (val) params.set(key, val);
        }
        if (params.get('from') && params.get('to') && params.get('from') > params.get('to')) {
          toast('Дата начала не может быть позже даты окончания', 'error');
          return;
        }
        ctx.navigate(`/reports?${params.toString()}`);
      });
      root.querySelector('#report-export').addEventListener('click', async (event) => {
        const btn = event.currentTarget;
        const original = btn.innerHTML;
        btn.disabled = true; btn.innerHTML = '<span class="spinner sm"></span>Формируем CSV…';
        try {
          await downloadWithToast(`/api/reports/export.csv?${formQuery.toString()}`, 'corp-wiki-report.csv', null);
          toast('CSV-отчёт сохранён', 'success');
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          btn.disabled = false; btn.innerHTML = original;
        }
      });
    },
  };
}

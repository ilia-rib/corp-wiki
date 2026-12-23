import { audit } from '../audit.mjs';
import { getDb } from '../db.mjs';
import {
  buildUnitIndex,
  descendantIds,
  listUnits,
} from '../permissions.mjs';
import { UNIT_TYPES } from '../security.mjs';
import { register } from '../router.mjs';
import { sendJson } from '../api.mjs';
import { HttpError, csvEscape, nowIso, parseDateRange, toInt } from '../util.mjs';

function buildReport(user, params) {
  if (!['admin', 'manager'].includes(user.role)) {
    throw new HttpError(403, 'FORBIDDEN', 'Отчёты доступны администраторам и руководителям');
  }
  const groupBy = params.get('group_by') === 'units' ? 'units' : 'users';
  const range = parseDateRange(params.get('from'), params.get('to'), 30);
  const db = getDb();
  const units = listUnits();
  const index = buildUnitIndex(units);
  const allIds = new Set(units.map((u) => u.id));
  const scopeIds = user.role === 'admin' ? allIds : (user.unit_id ? descendantIds(user.unit_id, index) : new Set());
  if (user.role === 'manager' && scopeIds.size === 0) throw new HttpError(403, 'FORBIDDEN', 'Руководитель не привязан к подразделению');
  const unitFilter = toInt(params.get('unit_id'));
  let filterIds = new Set(scopeIds);
  let filterUnitId = null;
  if (unitFilter) {
    if (!index.byId.has(unitFilter)) throw new HttpError(400, 'VALIDATION_ERROR', 'Подразделение не найдено');
    if (!scopeIds.has(unitFilter)) throw new HttpError(403, 'FORBIDDEN', 'Это подразделение вне вашей области отчётности');
    filterUnitId = unitFilter;
    filterIds = new Set([...descendantIds(unitFilter, index)].filter((id) => scopeIds.has(id)));
  }
  const users = db.prepare('SELECT * FROM users').all();
  const userById = new Map(users.map((u) => [u.id, u]));
  const events = db
    .prepare("SELECT * FROM publication_events WHERE event_type = 'publish' AND published_at >= ? AND published_at <= ?")
    .all(range.fromIso, range.toIso)
    .filter((e) => filterIds.has(e.unit_id));
  const articles = db.prepare('SELECT * FROM articles').all().filter((a) => filterIds.has(a.unit_id));
  const pending = articles.filter((a) => a.status === 'pending');
  const rejected = articles.filter((a) => a.status === 'rejected' && a.reviewed_at && a.reviewed_at >= range.fromIso && a.reviewed_at <= range.toIso);
  const publishedIds = new Set(events.map((e) => e.article_id));
  const totals = {
    published: publishedIds.size,
    pending: pending.length,
    rejected: rejected.length,
  };
  const collator = new Intl.Collator('ru');
  let rows;
  if (groupBy === 'users') {
    const scopedUsers = users.filter((u) => {
      if (filterUnitId) return u.unit_id !== null && filterIds.has(u.unit_id);
      if (u.unit_id !== null && filterIds.has(u.unit_id)) return true;
      return user.role === 'admin' && u.role === 'admin' && !filterUnitId;
    });
    rows = scopedUsers.map((u) => {
      const userEvents = events.filter((e) => e.author_id === u.id);
      const unit = u.unit_id ? index.byId.get(u.unit_id) : null;
      return {
        id: u.id,
        name: u.full_name,
        login: u.login,
        role: u.role,
        unit_id: u.unit_id,
        unit_name: unit?.name ?? 'Без подразделения',
        published: new Set(userEvents.map((e) => e.article_id)).size,
        pending: pending.filter((a) => a.author_id === u.id).length,
        rejected: rejected.filter((a) => a.author_id === u.id).length,
        is_active: Boolean(u.is_active),
      };
    });
    rows.sort((a, b) => b.published - a.published || b.pending - a.pending || collator.compare(a.name, b.name));
  } else {
    rows = [...filterIds]
      .map((unitId) => index.byId.get(unitId))
      .filter(Boolean)
      .map((unit) => {
        const sub = new Set([...descendantIds(unit.id, index)].filter((id) => filterIds.has(id)));
        const subEvents = events.filter((e) => sub.has(e.unit_id));
        const subPending = pending.filter((a) => sub.has(a.unit_id));
        const subRejected = rejected.filter((a) => sub.has(a.unit_id));
        return {
          id: unit.id,
          name: unit.name,
          type: unit.type,
          type_label: UNIT_TYPES[unit.type] ?? unit.type,
          parent_id: unit.parent_id,
          direct_published: new Set(events.filter((e) => e.unit_id === unit.id).map((e) => e.article_id)).size,
          subtree_published: new Set(subEvents.map((e) => e.article_id)).size,
          direct_pending: pending.filter((a) => a.unit_id === unit.id).length,
          subtree_pending: subPending.length,
          direct_rejected: rejected.filter((a) => a.unit_id === unit.id).length,
          subtree_rejected: subRejected.length,
        };
      });
    rows.sort((a, b) => b.subtree_published - a.subtree_published || collator.compare(a.name, b.name));
  }
  return {
    group_by: groupBy,
    range: { from: range.from, to: range.to, from_iso: range.fromIso, to_iso: range.toIso },
    filter_unit_id: filterUnitId,
    totals,
    rows,
    scope_units: [...scopeIds]
      .map((id) => index.byId.get(id))
      .filter(Boolean)
      .map((u) => ({ id: u.id, name: u.name, type: u.type, parent_id: u.parent_id }))
      .sort((a, b) => collator.compare(a.name, b.name)),
    generated_at: nowIso(),
  };
}

register('GET', '/api/reports', async (ctx) => {
  const data = buildReport(ctx.user, ctx.url.searchParams);
  sendJson(ctx.res, 200, data);
});

function formatRuDate(value) {
  const d = new Date(`${value}T12:00:00`);
  return new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
}

register('GET', '/api/reports/export.csv', async (ctx) => {
  const data = buildReport(ctx.user, ctx.url.searchParams);
  const lines = [];
  if (data.group_by === 'users') {
    lines.push(['Сотрудник', 'Подразделение', 'Опубликовано за период', 'На модерации', 'Отклонено за период'].map(csvEscape).join(';'));
    for (const row of data.rows) {
      lines.push([row.name, row.unit_name, row.published, row.pending, row.rejected].map(csvEscape).join(';'));
    }
    lines.push('');
    lines.push(['Итого', '', data.totals.published, data.totals.pending, data.totals.rejected].map(csvEscape).join(';'));
  } else {
    lines.push([
      'Подразделение', 'Тип', 'Опубликовано (с вложенными)', 'Опубликовано напрямую', 'На модерации (с вложенными)',
      'На модерации напрямую', 'Отклонено (с вложенными)', 'Отклонено напрямую',
    ].map(csvEscape).join(';'));
    for (const row of data.rows) {
      lines.push([
        row.name, row.type_label, row.subtree_published, row.direct_published, row.subtree_pending,
        row.direct_pending, row.subtree_rejected, row.direct_rejected,
      ].map(csvEscape).join(';'));
    }
    lines.push('');
    lines.push(['Итого по выборке', '', data.totals.published, '', data.totals.pending, '', data.totals.rejected, ''].map(csvEscape).join(';'));
  }
  const intro = [
    `КорпВики — отчёт по публикационной активности`,
    `Период: ${formatRuDate(data.range.from)} — ${formatRuDate(data.range.to)}`,
    `Группировка: ${data.group_by === 'users' ? 'по сотрудникам' : 'по подразделениям'}`,
    '',
  ];
  const csv = `\uFEFF${intro.map(csvEscape).join(';')}\n${lines.join('\r\n')}\r\n`;
  const filename = `corp-wiki-report-${data.group_by}-${data.range.from}_${data.range.to}.csv`;
  audit({
    actor: ctx.user,
    action: 'report.exported_csv',
    category: 'reports',
    entityType: 'report',
    entityId: data.group_by,
    message: `Выгружен CSV-отчёт (${data.group_by === 'users' ? 'сотрудники' : 'подразделения'}) за ${data.range.from} — ${data.range.to}`,
    metadata: { groupBy: data.group_by, from: data.range.from, to: data.range.to, filterUnitId: data.filter_unit_id, rows: data.rows.length },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  ctx.res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Length': Buffer.byteLength(csv, 'utf8'),
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
    'X-Request-Id': ctx.requestId,
  });
  ctx.res.end(csv, 'utf8');
});

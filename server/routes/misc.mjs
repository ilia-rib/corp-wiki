import { audit } from '../audit.mjs';
import { getDb } from '../db.mjs';
import { getAiConfig, aiStatus, runAiAssist } from '../ai.mjs';
import { SlidingWindowLimiter } from '../security.mjs';
import { register } from '../router.mjs';
import { sendJson } from '../api.mjs';
import { HttpError, parseJson, toInt } from '../util.mjs';

const aiLimiter = new SlidingWindowLimiter(12, 10 * 60 * 1000);

register('GET', '/api/ai/status', async (ctx) => {
  sendJson(ctx.res, 200, aiStatus());
});

register('POST', '/api/ai/assist', async (ctx) => {
  const cfg = getAiConfig();
  if (!cfg.enabled) throw new HttpError(503, 'AI_DISABLED', 'ИИ-помощник не настроен администратором');
  const limit = aiLimiter.check(`user:${ctx.user.id}`);
  if (!limit.allowed) throw new HttpError(429, 'RATE_LIMITED', 'Слишком много запросов к ИИ-помощнику. Попробуйте позже');
  const action = String(ctx.body.action ?? '');
  if (!['check', 'structure', 'improve', 'visuals'].includes(action)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Неизвестное действие ИИ-помощника');
  }
  const started = Date.now();
  try {
    const result = await runAiAssist(action, {
      title: ctx.body.title ?? '',
      content: ctx.body.content ?? '',
    });
    audit({
      actor: ctx.user,
      action: 'ai.assist_used',
      category: 'ai',
      entityType: 'user',
      entityId: ctx.user.id,
      message: `ИИ-помощник: действие «${action}»`,
      metadata: { action, provider: result.provider, model: result.model, durationMs: Date.now() - started, chars: result.result.length },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    sendJson(ctx.res, 200, {
      result: result.result,
      provider: result.provider,
      model: result.model,
      notice: 'Ответ сгенерирован ИИ и может содержать ошибки. Проверьте его перед публикацией; изменения не применяются автоматически.',
    });
  } catch (err) {
    audit({
      actor: ctx.user,
      action: 'ai.assist_failed',
      category: 'ai',
      severity: 'warn',
      entityType: 'user',
      entityId: ctx.user.id,
      message: 'Ошибка ИИ-помощника',
      metadata: { action, error: String(err.message).slice(0, 200) },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    throw err;
  }
});

function optionalBound(raw, isEnd) {
  if (!raw) return null;
  const value = String(raw);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new HttpError(400, 'VALIDATION_ERROR', 'Дата должна быть в формате ГГГГ-ММ-ДД');
  const date = new Date(`${value}T${isEnd ? '23:59:59.999' : '00:00:00'}`);
  if (Number.isNaN(date.getTime())) throw new HttpError(400, 'VALIDATION_ERROR', 'Некорректная дата');
  return date.toISOString();
}

register('GET', '/api/audit', async (ctx) => {
  if (ctx.user.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'Журнал действий доступен только администратору');
  const sp = ctx.url.searchParams;
  const where = ['1 = 1'];
  const params = [];
  const severity = String(sp.get('severity') ?? '').trim();
  if (severity) {
    if (!['info', 'warn', 'security', 'error'].includes(severity)) throw new HttpError(400, 'VALIDATION_ERROR', 'Некорректный уровень важности');
    where.push('severity = ?');
    params.push(severity);
  }
  const category = String(sp.get('category') ?? '').trim().slice(0, 40);
  if (category) {
    where.push('category = ?');
    params.push(category);
  }
  const q = String(sp.get('q') ?? '').trim().slice(0, 120);
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    where.push("(action LIKE ? ESCAPE '\\' OR message LIKE ? ESCAPE '\\' OR actor_login LIKE ? ESCAPE '\\' OR actor_name LIKE ? ESCAPE '\\' OR entity_id LIKE ? ESCAPE '\\')");
    params.push(like, like, like, like, like);
  }
  const fromRaw = sp.get('from');
  const toRaw = sp.get('to');
  const fromIso = optionalBound(fromRaw, false);
  const toIso = optionalBound(toRaw, true);
  if (fromIso && toIso && fromIso > toIso) throw new HttpError(400, 'VALIDATION_ERROR', 'Дата начала больше даты окончания');
  if (fromIso) {
    where.push('created_at >= ?');
    params.push(fromIso);
  }
  if (toIso) {
    where.push('created_at <= ?');
    params.push(toIso);
  }
  const limit = Math.min(200, Math.max(1, toInt(sp.get('limit'), 50) ?? 50));
  const offset = Math.max(0, toInt(sp.get('offset'), 0) ?? 0);
  const db = getDb();
  const whereSql = where.join(' AND ');
  const total = Number(db.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE ${whereSql}`).get(...params).n);
  const rows = db
    .prepare(`SELECT * FROM audit_log WHERE ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset);
  const items = rows.map((row) => ({
    id: row.id,
    created_at: row.created_at,
    severity: row.severity,
    category: row.category,
    action: row.action,
    actor_id: row.actor_id,
    actor_login: row.actor_login,
    actor_name: row.actor_name,
    ip: row.ip,
    request_id: row.request_id,
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    message: row.message,
    metadata: parseJson(row.metadata, {}),
  }));
  const categories = db.prepare('SELECT DISTINCT category FROM audit_log ORDER BY category').all().map((r) => r.category);
  const actions = db.prepare('SELECT DISTINCT action FROM audit_log ORDER BY action').all().map((r) => r.action).slice(0, 300);
  sendJson(ctx.res, 200, {
    items,
    total,
    limit,
    offset,
    facets: { categories, actions, severities: ['info', 'warn', 'security', 'error'] },
  });
});

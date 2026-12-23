import { getDb } from './db.mjs';
import { logger } from './logger.mjs';
import { nowIso } from './util.mjs';

/**
 * Неизменяемая запись в журнал действий. Используется для разбора инцидентов
 * и работы над ошибками; пароли, токены и содержимое файлов сюда не попадают.
 */
export function audit({
  actor = null,
  action,
  category = 'system',
  severity = 'info',
  entityType = null,
  entityId = null,
  message = '',
  metadata = {},
  ip = null,
  requestId = null,
}) {
  const db = getDb();
  const createdAt = nowIso();
  const safeMeta = { ...metadata };
  for (const key of Object.keys(safeMeta)) {
    if (/password|token|secret|hash|cookie/i.test(key)) delete safeMeta[key];
  }
  try {
    db.prepare(
      `INSERT INTO audit_log
       (created_at, severity, category, action, actor_id, actor_login, actor_name, ip, request_id, entity_type, entity_id, message, metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      createdAt,
      severity,
      category,
      action,
      actor?.id ?? null,
      actor?.login ?? null,
      actor?.full_name ?? null,
      ip,
      requestId,
      entityType,
      entityId === null || entityId === undefined ? null : String(entityId),
      String(message ?? '').slice(0, 1000),
      JSON.stringify(safeMeta)
    );
  } catch (err) {
    logger.error('audit.write_failed', { action, error: err.message });
  }

  if (severity === 'security' || severity === 'warn' || severity === 'error') {
    logger.security('audit', {
      action,
      category,
      severity,
      actorId: actor?.id ?? null,
      entityType,
      entityId,
      requestId,
      message,
    });
  } else {
    logger.info('audit', {
      action,
      category,
      actorId: actor?.id ?? null,
      entityType,
      entityId,
      requestId,
      message,
    });
  }
}

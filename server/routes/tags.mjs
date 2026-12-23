import { audit } from '../audit.mjs';
import { register } from '../router.mjs';
import { sendJson } from '../api.mjs';
import { getUnit } from '../permissions.mjs';
import {
  canCreateLocalTag,
  canManageTag,
  createTagRow,
  deleteTagRow,
  getTagRow,
  listTagsForUser,
  tagScope,
  updateTagRow,
} from '../tags.mjs';
import { HttpError, stringField, toInt } from '../util.mjs';

function tagItemFor(actor, id) {
  return listTagsForUser(actor).find((tag) => tag.id === id) ?? null;
}

register('GET', '/api/tags', async (ctx) => {
  let items = listTagsForUser(ctx.user);
  const scope = String(ctx.url.searchParams.get('scope') ?? '').trim();
  const unitFilter = toInt(ctx.url.searchParams.get('unit_id'));
  const q = String(ctx.url.searchParams.get('q') ?? '').trim().toLocaleLowerCase('ru-RU');
  if (scope === 'global' || scope === 'local') items = items.filter((tag) => tag.scope === scope);
  if (unitFilter) items = items.filter((tag) => tag.scope === 'local' && tag.unit_id === unitFilter);
  if (q) items = items.filter((tag) => tag.name.toLocaleLowerCase('ru-RU').includes(q));
  sendJson(ctx.res, 200, {
    items,
    total: items.length,
    stats: {
      global: listTagsForUser(ctx.user).filter((tag) => tag.scope === 'global').length,
      local: listTagsForUser(ctx.user).filter((tag) => tag.scope === 'local').length,
    },
  });
});

register('POST', '/api/tags', async (ctx) => {
  const scope = ctx.body.scope === 'local' || (ctx.body.unit_id !== undefined && Number(ctx.body.unit_id) > 0 && ctx.body.scope !== 'global') ? 'local' : 'global';
  let unitId = 0;
  if (scope === 'global') {
    if (ctx.user.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'Глобальные метки создаёт только администратор');
  } else {
    unitId = toInt(ctx.body.unit_id);
    if (!unitId || !getUnit(unitId)) throw new HttpError(400, 'VALIDATION_ERROR', 'Выберите подразделение для локальной метки');
    if (!canCreateLocalTag(ctx.user, unitId)) {
      throw new HttpError(403, 'FORBIDDEN', 'Вы можете создавать локальные метки только в подразделениях, где вам разрешено писать статьи');
    }
  }
  const name = stringField(ctx.body.name, { field: 'Название метки', required: true, max: 40 });
  const description = stringField(ctx.body.description ?? '', { field: 'Описание метки', max: 300 });
  const tag = createTagRow({ actor: ctx.user, unitId, name, description });
  const unit = unitId ? getUnit(unitId) : null;
  audit({
    actor: ctx.user,
    action: 'tag.created',
    category: 'tags',
    entityType: 'tag',
    entityId: tag.id,
    message: unitId ? `Создана локальная метка «${tag.name}» для подразделения «${unit?.name ?? ''}»` : `Создана глобальная метка «${tag.name}»`,
    metadata: { name: tag.name, scope: tagScope(tag), unitId: tag.unit_id },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  sendJson(ctx.res, 201, { item: tagItemFor(ctx.user, tag.id) });
});

register('PATCH', '/api/tags/:id', async (ctx) => {
  const id = toInt(ctx.params.id);
  const tag = id ? getTagRow(id) : null;
  if (!tag) throw new HttpError(404, 'NOT_FOUND', 'Метка не найдена');
  if (!canManageTag(ctx.user, tag)) {
    throw new HttpError(403, 'FORBIDDEN', tag.unit_id === 0 ? 'Изменять глобальные метки может только администратор' : 'Вы можете изменять локальные метки только в подразделениях своей ветви');
  }
  const name = ctx.body.name !== undefined ? ctx.body.name : tag.name;
  const description = ctx.body.description !== undefined ? ctx.body.description : tag.description;
  const updated = updateTagRow({ actor: ctx.user, tag, name, description });
  audit({
    actor: ctx.user,
    action: 'tag.updated',
    category: 'tags',
    entityType: 'tag',
    entityId: tag.id,
    message: `Изменена ${tag.unit_id === 0 ? 'глобальная' : 'локальная'} метка «${updated.name}»`,
    metadata: { previousName: tag.name, name: updated.name, scope: tagScope(tag), unitId: tag.unit_id },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  sendJson(ctx.res, 200, { item: tagItemFor(ctx.user, tag.id) });
});

register('DELETE', '/api/tags/:id', async (ctx) => {
  const id = toInt(ctx.params.id);
  const tag = id ? getTagRow(id) : null;
  if (!tag) throw new HttpError(404, 'NOT_FOUND', 'Метка не найдена');
  if (!canManageTag(ctx.user, tag)) {
    throw new HttpError(403, 'FORBIDDEN', tag.unit_id === 0 ? 'Удалять глобальные метки может только администратор' : 'Вы можете удалять локальные метки только в подразделениях своей ветви');
  }
  const usage = deleteTagRow(tag);
  audit({
    actor: ctx.user,
    action: 'tag.deleted',
    category: 'tags',
    severity: 'warn',
    entityType: 'tag',
    entityId: tag.id,
    message: `Удалена ${tag.unit_id === 0 ? 'глобальная' : 'локальная'} метка «${tag.name}»`,
    metadata: { name: tag.name, scope: tagScope(tag), unitId: tag.unit_id, detachedArticles: usage },
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  sendJson(ctx.res, 200, { ok: true, detached: usage });
});

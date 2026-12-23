import { api } from '../api.js';
import {
  icon, esc, unitTypeIcon, unitTypeLabel, openModal, confirmDialog, toast,
} from '../ui.js';

function openUnitModal(ctx, { item = null, parentId = null, items, managers, unitTypes }) {
  const isAdmin = ctx.user.role === 'admin';
  const editing = Boolean(item);
  const set = new Set();
  if (editing) {
    // Исключаем само подразделение и всех его потомков из вариантов родителя.
    const stack = [item.id];
    while (stack.length) {
      const id = stack.pop();
      if (set.has(id)) continue;
      set.add(id);
      for (const u of items) if (u.parent_id === id) stack.push(u.id);
    }
  }
  const parentCandidates = items.filter((u) => !set.has(u.id));
  const currentParent = editing ? item.parent_id : parentId;
  const typeOptions = (unitTypes || []).map((t) => `<option value="${t.value}" ${editing ? (item.type === t.value ? 'selected' : '') : (t.value === 'division' ? 'selected' : '')}>${esc(t.label)}</option>`).join('');
  const parentOptions = `<option value="">— Верхний уровень —</option>${parentCandidates.map((u) => `<option value="${u.id}" ${currentParent === u.id ? 'selected' : ''}>${esc(u.breadcrumbs.map((b) => b.name).join(' / '))}</option>`).join('')}`;
  const headValue = editing ? item.head_user_id : null;
  const isManager = ctx.user.role === 'manager';
  const headOptions = isAdmin ? `<option value="">— Не назначен —</option>${managers.map((m) => `<option value="${m.id}" ${headValue === m.id ? 'selected' : ''}>${esc(m.full_name)}${m.headed_unit_name ? ` · руководит: ${esc(m.headed_unit_name)}` : ' · свободен'}</option>`).join('')}` : '';

  openModal({
    title: editing ? 'Изменить подразделение' : 'Новое подразделение',
    subtitle: editing ? esc(item.name) : (isAdmin ? 'Подразделение можно вложить в существующее или создать на верхнем уровне.' : ''),
    body: `<form id="unit-form" class="form-grid" novalidate>
      <div class="field-error" id="unit-form-error" hidden></div>
      <div class="field"><label class="field-label" for="unit-name">Название <span class="required">*</span></label><input class="input" id="unit-name" name="name" maxlength="120" required value="${editing ? esc(item.name) : ''}" placeholder="Например, Отдел корпоративной вики" autocomplete="off"></div>
      <div class="field-row">
        <div class="field"><label class="field-label" for="unit-type">Тип подразделения</label>${isAdmin ? `<select class="select" id="unit-type" name="type">${typeOptions}</select>` : `<input class="input" id="unit-type" value="${esc(unitTypeLabel(item?.type || 'division'))}" disabled>`}<span class="field-hint">Тип влияет только на отображение и значок.</span></div>
        ${isAdmin ? `<div class="field"><label class="field-label" for="unit-parent">Вышестоящее подразделение</label><select class="select" id="unit-parent" name="parent_id">${parentOptions}</select><span class="field-hint">Иерархию можно менять, если не возникает циклическая зависимость.</span></div>` : `<div class="field"><label class="field-label">Вышестоящее подразделение</label><input class="input" value="${esc(editing ? (item.parent_id ? 'Есть вышестоящее' : 'Верхний уровень') : '')}" disabled><span class="field-hint">Структуру и подчинённость меняет только администратор.</span></div>`}
      </div>
      ${isAdmin ? `<div class="field"><label class="field-label" for="unit-head">Руководитель подразделения</label><select class="select" id="unit-head" name="head_user_id">${headOptions}</select><span class="field-hint">Назначить можно только пользователя с ролью «Руководитель». Если он уже возглавляет другое подразделение, оно освободится. Прежний руководитель этого подразделения станет свободным руководителем.</span></div>` : ''}
      <div class="field"><label class="field-label" for="unit-desc">Описание</label><textarea class="textarea" id="unit-desc" name="description" maxlength="600" placeholder="Чем занимается подразделение, какие материалы здесь публикуются…">${editing ? esc(item.description || '') : ''}</textarea></div>
      ${editing && isAdmin && item.article_count > 0 ? `<div class="notice">${icon('info')}<div>В подразделении ${item.article_count} материал(ов). Они останутся привязанными к нему при переименовании или перемещении подразделения.</div></div>` : ''}
    </form>`,
    footer: `<button type="button" class="btn btn-secondary" data-modal-close>Отмена</button><button type="submit" form="unit-form" class="btn btn-primary" id="unit-submit">${icon('save')} ${editing ? 'Сохранить' : 'Создать подразделение'}</button>`,
    onMount(modal) {
      const form = modal.body.querySelector('#unit-form');
      const errEl = modal.body.querySelector('#unit-form-error');
      const submit = modal.footer.querySelector('#unit-submit');
      let busy = false;
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;
        errEl.hidden = true;
        const fd = Object.fromEntries(new FormData(form).entries());
        const name = String(fd.name || '').trim();
        if (name.length < 2) { errEl.hidden = false; errEl.textContent = 'Укажите название (минимум 2 символа)'; return; }
        const body = { name, description: String(fd.description || '').trim() };
        if (isAdmin) {
          body.type = fd.type;
          body.parent_id = fd.parent_id ? Number(fd.parent_id) : null;
          body.head_user_id = fd.head_user_id ? Number(fd.head_user_id) : null;
        }
        busy = true;
        const original = submit.innerHTML;
        submit.disabled = true; submit.innerHTML = '<span class="spinner sm light"></span>Сохранение…';
        try {
          if (editing) await api(`/api/units/${item.id}`, { method: 'PATCH', body });
          else await api('/api/units', { method: 'POST', body });
          modal.close();
          toast(editing ? 'Подразделение обновлено' : 'Подразделение создано', 'success');
          await ctx.reloadNav().catch(() => {});
          await ctx.handleRoute();
        } catch (err) {
          busy = false;
          submit.disabled = false; submit.innerHTML = original;
          errEl.hidden = false; errEl.textContent = err.message;
        }
      });
    },
  });
}

export async function render(ctx) {
  const { user } = ctx;
  const data = await api('/api/units');
  const items = data.items || [];
  const managers = data.managers || [];
  const unitTypes = data.unit_types || [];
  const isAdmin = user.role === 'admin';
  const isManager = user.role === 'manager';
  const canManage = isAdmin || isManager;
  const childrenMap = new Map();
  for (const u of items) {
    const key = u.parent_id ?? 0;
    if (!childrenMap.has(key)) childrenMap.set(key, []);
    childrenMap.get(key).push(u);
  }

  function renderNode(u) {
    const children = childrenMap.get(u.id) || [];
    const actions = [];
    if (isAdmin) {
      actions.push(`<button class="icon-btn sm" type="button" data-unit-action="add-child" data-id="${u.id}" title="Добавить подчинённое подразделение" aria-label="Добавить подразделение в ${esc(u.name)}">${icon('folder-plus')}</button>`);
    }
    if (u.can_edit) {
      actions.push(`<button class="icon-btn sm" type="button" data-unit-action="edit" data-id="${u.id}" title="Изменить подразделение" aria-label="Изменить ${esc(u.name)}">${icon('edit')}</button>`);
    }
    if (isAdmin) {
      actions.push(`<button class="icon-btn sm danger" type="button" data-unit-action="delete" data-id="${u.id}" title="${u.can_delete ? 'Удалить подразделение' : 'Удалить можно только пустое подразделение без вложений, сотрудников и статей'}" aria-label="Удалить ${esc(u.name)}" ${u.can_delete ? '' : 'disabled style="opacity:.35"'}>${icon('trash')}</button>`);
    }
    return `<div class="org-node">
      <div class="org-card">
        <span class="org-type-icon">${icon(unitTypeIcon(u.type))}</span>
        <div class="org-card-body">
          <div class="org-title-line"><strong>${esc(u.name)}</strong><span class="badge badge-gray">${esc(u.type_label || unitTypeLabel(u.type))}</span>${u.head ? `<span class="badge badge-blue">${icon('user')} ${esc(u.head.full_name)}</span>` : `<span class="badge badge-amber">Руководитель не назначен</span>`}</div>
          <div class="org-meta">
            <span>${icon('users')} ${u.user_count} чел.</span>
            <span>${icon('file-text')} ${u.article_count} ст.</span>
            <span>${icon('layers')} ${u.child_count} вложен.</span>
          </div>
          ${u.description ? `<p class="org-desc">${esc(u.description)}</p>` : ''}
        </div>
        ${actions.length ? `<div class="org-actions">${actions.join('')}</div>` : ''}
      </div>
      ${children.length ? `<div class="org-children">${children.map(renderNode).join('')}</div>` : ''}
    </div>`;
  }

  const roots = childrenMap.get(0) || [];
  const treeHtml = roots.length ? `<div class="org-tree">${roots.map(renderNode).join('')}</div>` : `
    <div class="card empty-state"><div class="empty-state-icon">${icon('building')}</div><h3>Структура пока не создана</h3><p>${isAdmin ? 'Начните с департамента или направления, затем добавьте в него отделы. Руководителей и сотрудников можно назначить после создания подразделений.' : 'Администратор ещё не настроил подразделения. Загляните позже.'}</p>${isAdmin ? `<button type="button" class="btn btn-primary" data-unit-action="add-root">${icon('plus')} Создать первое подразделение</button>` : ''}</div>`;

  const html = `<div class="page">
    <nav class="breadcrumbs" aria-label="Навигационная цепочка"><a href="/" data-link>Обзор</a><span class="sep">${icon('chevron-right')}</span><span class="current">Структура</span></nav>
    <div class="page-header">
      <div class="page-header-main">
        <div class="eyebrow">${icon('building')} Организационная иерархия</div>
        <h1 class="page-title">Структура пространства</h1>
        <p class="page-subtitle">${isAdmin
          ? 'Создавайте департаменты, направления, отделы и более мелкие подразделения любой вложенности. Назначайте руководителей и меняйте подчинённость. Права и модерация наследуются по иерархии.'
          : isManager ? 'Вы можете переименовывать и уточнять описание подразделений своего направления. Создание, перемещение и удаление подразделений, назначение руководителей — только через администратора.'
            : 'Структура компании доступна для просмотра. Изменениями занимается администратор, а руководители управляют своими подразделениями.'}</p>
      </div>
      <div class="page-actions">
        ${isAdmin ? `<button type="button" class="btn btn-primary" id="unit-add-root">${icon('plus')} Подразделение верхнего уровня</button>` : ''}
      </div>
    </div>
    <div class="structure-layout">
      <div>
        ${canManage ? `<div class="card structure-intro">${icon('info')}<p>${isAdmin ? 'Нажмите <strong>+</strong> на карточке, чтобы добавить дочернее подразделение. Значок карандаша открывает редактирование, корзина удаляет только пустые подразделения.' : 'Кнопка карандаша доступна для вашего подразделения и всех вложенных. Названия, описания и состав подчинённых отделов меняются здесь.'}</p></div>` : ''}
        ${treeHtml}
      </div>
      <aside class="structure-aside">
        <div class="info-card">
          <h3>${icon('layers')} Типы подразделений</h3>
          <div class="org-legend">
            <span>${icon('building')} Департамент — крупное подразделение</span>
            <span>${icon('compass')} Направление — часть департамента</span>
            <span>${icon('folder-open')} Отдел — рабочее подразделение</span>
            <span>${icon('layers')} Сектор и группа — ещё более детально</span>
          </div>
          <p style="margin-top:9px">Тип — это только подпись и значок. Вложенность может быть любой, а права определяются положением в дереве.</p>
        </div>
        <div class="info-card">
          <h3>${icon('shield-check')} Как работают права</h3>
          <ul>
            <li><strong>Администратор</strong> видит и меняет всё, создаёт подразделения и руководителей.</li>
            <li><strong>Руководитель</strong> действует в своём подразделении и всех вложенных: создаёт сотрудников, модерирует их статьи.</li>
            <li>Руководитель вышестоящего подразделения проверяет статьи руководителей подчинённых подразделений — как своих сотрудников.</li>
            <li>Сотрудник создаёт статьи только от своего имени и в своём подразделении.</li>
          </ul>
        </div>
        <div class="info-card">
          <h3>${icon('move')} Подчинённость статей</h3>
          <p>Статья принадлежит подразделению и отображается в его разделе. Администратор может переместить статью в любое подразделение, руководитель — только в пределах своего направления, изменив подразделение при редактировании статьи.</p>
        </div>
      </aside>
    </div>
  </div>`;

  return {
    title: 'Структура',
    html,
    mount(root) {
      const openAdd = (parentId) => openUnitModal(ctx, { item: null, parentId, items, managers, unitTypes });
      const openEdit = (item) => openUnitModal(ctx, { item, parentId: null, items, managers, unitTypes });
      const pageEl = root.querySelector('.page');
      pageEl?.addEventListener('click', async (event) => {
        const btn = event.target.closest('[data-unit-action]');
        if (!btn || btn.disabled) return;
        const action = btn.dataset.unitAction;
        if (action === 'add-root') { openAdd(null); return; }
        if (action === 'add-child') { openAdd(Number(btn.dataset.id)); return; }
        if (action === 'edit') {
          const item = items.find((u) => u.id === Number(btn.dataset.id));
          if (item) openEdit(item);
          return;
        }
        if (action === 'delete') {
          const item = items.find((u) => u.id === Number(btn.dataset.id));
          if (!item) return;
          const ok = await confirmDialog({
            title: 'Удалить подразделение?',
            message: `Подразделение <strong>${esc(item.name)}</strong> будет удалено. Это возможно только если в нём нет вложенных подразделений, сотрудников и статей.`,
            confirmText: 'Удалить', danger: true,
          });
          if (!ok) return;
          try {
            await api(`/api/units/${item.id}`, { method: 'DELETE', body: {} });
            toast('Подразделение удалено', 'success');
            await ctx.reloadNav().catch(() => {});
            await ctx.handleRoute();
          } catch (err) { toast(err.message, 'error'); }
        }
      });
      root.querySelector('#unit-add-root')?.addEventListener('click', () => openAdd(null));
      const editParam = ctx.query?.get('edit');
      if (editParam && canManage) {
        const item = items.find((u) => u.id === Number(editParam));
        if (item && item.can_edit) openEdit(item);
      }
    },
  };
}

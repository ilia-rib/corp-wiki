import { api } from '../api.js';
import {
  icon, esc, openModal, confirmDialog, toast, tagChip, tagScopeTitle, debounce,
} from '../ui.js';

function collectSubtree(rootId, units) {
  const ids = new Set();
  if (!rootId) return ids;
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop();
    if (ids.has(id)) continue;
    ids.add(id);
    for (const unit of units) if (unit.parent_id === id) stack.push(unit.id);
  }
  return ids;
}

function openCreateModal(ctx, units) {
  const isAdmin = ctx.user.role === 'admin';
  const allowed = isAdmin ? units : units.filter((u) => collectSubtree(ctx.user.unit_id, units).has(u.id));
  const unitOptions = allowed.map((u) => `<option value="${u.id}" ${u.id === ctx.user.unit_id ? 'selected' : ''}>${esc(u.name)}</option>`).join('');
  openModal({
    title: 'Новая метка',
    subtitle: isAdmin
      ? 'Глобальная метка доступна во всех подразделениях. Локальная действует только в выбранном подразделении.'
      : 'Локальная метка действует только в выбранном подразделении вашей ветви.',
    body: `<form id="tag-create-form" class="form-grid" novalidate>
      <div class="field-error" id="tag-form-error" hidden></div>
      <div class="field">
        <label class="field-label" for="tag-name">Название метки <span class="required">*</span></label>
        <input class="input" id="tag-name" maxlength="40" placeholder="Например, Регламент или Релиз" autocomplete="off" required>
        <span class="field-hint">От 2 до 40 символов. Название уникально: локальная метка не может повторять глобальную, а глобальная — существующую локальную.</span>
      </div>
      ${isAdmin ? `<div class="field"><label class="field-label" for="tag-scope">Область действия</label><select class="select" id="tag-scope"><option value="global">Глобальная — для всех статей и подразделений</option><option value="local">Локальная — только в одном подразделении</option></select></div>` : `<input type="hidden" id="tag-scope" value="local">`}
      <div class="field" id="tag-unit-field" ${isAdmin ? 'hidden' : ''}>
        <label class="field-label" for="tag-unit">Подразделение</label>
        <select class="select" id="tag-unit">${unitOptions}</select>
        ${allowed.length === 0 ? '<span class="field-hint">Нет доступных подразделений.</span>' : ''}
      </div>
      <div class="field">
        <label class="field-label" for="tag-description">Описание <span style="font-weight:400;color:#8a96a8">(необязательно)</span></label>
        <textarea class="textarea" id="tag-description" maxlength="300" placeholder="Когда и для каких материалов применять метку…" style="min-height:76px"></textarea>
      </div>
      <div class="notice">${icon('info')}<div>Метку можно применять к статьям в редакторе. Пользователи смогут искать и фильтровать статьи по этой метке.</div></div>
    </form>`,
    footer: `<button type="button" class="btn btn-secondary" data-modal-close>Отмена</button><button type="submit" form="tag-create-form" class="btn btn-primary" id="tag-create-submit">${icon('save')} Создать метку</button>`,
    onMount(modal) {
      const form = modal.body.querySelector('#tag-create-form');
      const scopeEl = modal.body.querySelector('#tag-scope');
      const unitField = modal.body.querySelector('#tag-unit-field');
      const nameEl = modal.body.querySelector('#tag-name');
      const errEl = modal.body.querySelector('#tag-form-error');
      const submitBtn = modal.footer.querySelector('#tag-create-submit');
      if (isAdmin) {
        scopeEl.addEventListener('change', () => { unitField.hidden = scopeEl.value !== 'local'; });
      }
      nameEl.focus();
      let busy = false;
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;
        errEl.hidden = true;
        const name = nameEl.value.trim();
        if (name.length < 2) { errEl.hidden = false; errEl.textContent = 'Укажите название метки (минимум 2 символа)'; nameEl.focus(); return; }
        const scope = scopeEl.value === 'local' ? 'local' : 'global';
        const payload = { name, description: modal.body.querySelector('#tag-description').value.trim(), scope };
        if (scope === 'local') {
          const unitId = Number(modal.body.querySelector('#tag-unit').value);
          if (!unitId) { errEl.hidden = false; errEl.textContent = 'Выберите подразделение'; return; }
          payload.unit_id = unitId;
        }
        busy = true;
        const original = submitBtn.innerHTML;
        submitBtn.disabled = true; submitBtn.innerHTML = '<span class="spinner sm light"></span>Создаём…';
        try {
          await api('/api/tags', { method: 'POST', body: payload });
          modal.close();
          toast(scope === 'global' ? 'Глобальная метка создана' : 'Локальная метка создана', 'success');
          await ctx.handleRoute();
        } catch (err) {
          busy = false;
          submitBtn.disabled = false; submitBtn.innerHTML = original;
          errEl.hidden = false; errEl.textContent = err.message;
        }
      });
    },
  });
}

function openEditModal(ctx, tag) {
  openModal({
    title: 'Изменить метку',
    subtitle: esc(`${tagScopeTitle(tag)} · используется в ${tag.usage_count} статьях`),
    body: `<form id="tag-edit-form" class="form-grid" novalidate>
      <div class="field-error" id="tag-edit-error" hidden></div>
      <div class="field"><label class="field-label" for="tag-edit-name">Название <span class="required">*</span></label><input class="input" id="tag-edit-name" maxlength="40" value="${esc(tag.name)}" required autocomplete="off"><span class="field-hint">Новое название сразу отобразится во всех статьях с этой меткой и в поиске.</span></div>
      <div class="field"><label class="field-label" for="tag-edit-description">Описание</label><textarea class="textarea" id="tag-edit-description" maxlength="300" style="min-height:76px">${esc(tag.description || '')}</textarea></div>
      <div class="notice">${icon(tag.scope === 'local' ? 'building' : 'layers')}<div>${tag.scope === 'local' ? `Локальная метка подразделения «${esc(tag.unit_name || '')}». Область действия изменить нельзя.` : 'Глобальная метка. Область действия изменить нельзя.'}</div></div>
    </form>`,
    footer: `<button type="button" class="btn btn-secondary" data-modal-close>Отмена</button><button type="submit" form="tag-edit-form" class="btn btn-primary" id="tag-edit-submit">${icon('save')} Сохранить</button>`,
    onMount(modal) {
      const form = modal.body.querySelector('#tag-edit-form');
      const nameEl = modal.body.querySelector('#tag-edit-name');
      const errEl = modal.body.querySelector('#tag-edit-error');
      const submitBtn = modal.footer.querySelector('#tag-edit-submit');
      nameEl.focus(); nameEl.select();
      let busy = false;
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;
        errEl.hidden = true;
        const name = nameEl.value.trim();
        if (name.length < 2) { errEl.hidden = false; errEl.textContent = 'Укажите название метки (минимум 2 символа)'; return; }
        busy = true;
        const original = submitBtn.innerHTML;
        submitBtn.disabled = true; submitBtn.innerHTML = '<span class="spinner sm light"></span>Сохраняем…';
        try {
          await api(`/api/tags/${tag.id}`, { method: 'PATCH', body: { name, description: modal.body.querySelector('#tag-edit-description').value.trim() } });
          modal.close();
          toast('Метка обновлена', 'success');
          await ctx.handleRoute();
        } catch (err) {
          busy = false;
          submitBtn.disabled = false; submitBtn.innerHTML = original;
          errEl.hidden = false; errEl.textContent = err.message;
        }
      });
    },
  });
}

export async function render(ctx) {
  const { user, nav } = ctx;
  if (!['admin', 'manager'].includes(user.role)) {
    return {
      title: 'Метки',
      html: `<div class="page"><div class="error-state"><div class="empty-state-icon" style="background:#fff4e3;color:#a85b0c">${icon('lock')}</div><h2>Управление метками доступно руководителям</h2><p>Глобальные метки создаёт администратор. Локальные метки отделов создают и редактируют руководители подразделений; авторы применяют метки в редакторе статьи.</p><div class="not-found-actions"><a class="btn btn-primary" href="/articles" data-link>${icon('library')} К статьям</a></div></div></div>`,
    };
  }
  const data = await api('/api/tags');
  const items = data.items || [];
  const units = nav?.units || [];
  const isAdmin = user.role === 'admin';
  const counts = { all: items.length, global: items.filter((t) => t.scope === 'global').length, local: items.filter((t) => t.scope === 'local').length };
  let filter = 'all';
  let query = '';
  const collator = new Intl.Collator('ru');
  const sorted = [...items].sort((a, b) => {
    if ((a.scope === 'global') !== (b.scope === 'global')) return a.scope === 'global' ? -1 : 1;
    return collator.compare(a.unit_name || '', b.unit_name || '') || collator.compare(a.name, b.name);
  });

  const html = `<div class="page">
    <nav class="breadcrumbs" aria-label="Навигационная цепочка"><a href="/" data-link>Обзор</a><span class="sep">${icon('chevron-right')}</span><span class="current">Метки</span></nav>
    <div class="page-header">
      <div class="page-header-main">
        <div class="eyebrow">${icon('tag')} Систематизация знаний</div>
        <h1 class="page-title">Метки статей</h1>
        <p class="page-subtitle">${isAdmin
          ? 'Глобальные метки создаёт администратор — они доступны во всей компании. Локальные метки относятся к одному подразделению, действуют только в нём и могут сочетаться с глобальными в одной статье.'
          : 'Вы управляете локальными метками своего подразделения и вложенных подразделений. Глобальные метки создаёт администратор; их можно только применять.'}</p>
      </div>
      <div class="page-actions"><button class="btn btn-primary" type="button" id="tag-create-btn">${icon('plus')} Создать метку</button></div>
    </div>
    <div class="card structure-intro">${icon('info')}<p><strong>Глобальные</strong> метки видны и доступны всем авторам. <strong>Локальные</strong> метки привязаны к подразделению: их можно выбрать только в статьях этого подразделения. В одной статье можно сочетать любое количество глобальных и локальных меток. Авторы создают локальные метки своего отдела прямо в редакторе.</p></div>
    <div class="tag-manage-toolbar">
      <div class="tag-tabs" role="tablist" aria-label="Фильтр меток">
        <button type="button" data-tag-filter="all">Все <span>${counts.all}</span></button>
        <button type="button" data-tag-filter="global">${icon('layers')} Глобальные <span>${counts.global}</span></button>
        <button type="button" data-tag-filter="local">${icon('building')} Локальные <span>${counts.local}</span></button>
      </div>
      <div class="search-field" style="flex:1 1 240px;max-width:340px">${icon('search')}<input class="input input-sm" id="tag-manage-search" type="search" placeholder="Найти метку по названию или описанию…" autocomplete="off"></div>
    </div>
    <div class="table-card">
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th>Метка</th><th>Область действия</th><th>Описание</th><th class="num-cell">Статей</th><th style="text-align:right">Действия</th></tr></thead>
          <tbody id="tags-tbody"></tbody>
        </table>
      </div>
      <div class="table-empty" id="tags-empty" hidden></div>
    </div>
  </div>`;

  return {
    title: 'Метки',
    html,
    mount(root) {
      const tbody = root.querySelector('#tags-tbody');
      const emptyEl = root.querySelector('#tags-empty');
      const searchEl = root.querySelector('#tag-manage-search');
      const tabs = [...root.querySelectorAll('[data-tag-filter]')];
      const paint = () => {
        tabs.forEach((tab) => tab.classList.toggle('active', tab.dataset.tagFilter === filter));
        const q = query.trim().toLocaleLowerCase('ru-RU');
        const visible = sorted.filter((tag) => {
          if (filter !== 'all' && tag.scope !== filter) return false;
          if (q && !`${tag.name} ${tag.description || ''} ${tag.unit_name || ''}`.toLocaleLowerCase('ru-RU').includes(q)) return false;
          return true;
        });
        tbody.innerHTML = visible.map((tag) => {
          const scopeBadge = tag.scope === 'local'
            ? `<span class="scope-badge local">${icon('building')}<span title="${esc(tag.unit_name || '')}">${esc(tag.unit_name || 'Подразделение')}</span></span>`
            : `<span class="scope-badge global">${icon('layers')}<span>Глобальная</span></span>`;
          const actions = tag.can_manage
            ? `<div class="row-actions"><button class="icon-btn sm" type="button" data-tag-action="edit" data-id="${tag.id}" title="Изменить метку" aria-label="Изменить ${esc(tag.name)}">${icon('edit')}</button><button class="icon-btn sm danger" type="button" data-tag-action="delete" data-id="${tag.id}" title="Удалить метку" aria-label="Удалить ${esc(tag.name)}">${icon('trash')}</button></div>`
            : `<span class="muted" style="font-size:11.5px">${tag.scope === 'global' ? 'Только администратор' : 'Только просмотр'}</span>`;
          return `<tr>
            <td class="tag-name-cell">${tagChip(tag)}</td>
            <td>${scopeBadge}</td>
            <td><div class="tag-desc-cell">${esc(tag.description || '—')}</div></td>
            <td class="num-cell tag-usage-cell">${tag.usage_count}</td>
            <td class="cell-actions">${actions}</td>
          </tr>`;
        }).join('');
        emptyEl.hidden = visible.length > 0;
        emptyEl.textContent = items.length === 0
          ? 'Меток пока нет. Создайте глобальную метку для всей компании или локальную для подразделения.'
          : 'По выбранному фильтру меток не найдено. Измените запрос или вкладку.';
      };
      const debounced = debounce(paint, 140);
      searchEl.addEventListener('input', () => { query = searchEl.value; debounced(); });
      tabs.forEach((tab) => tab.addEventListener('click', () => { filter = tab.dataset.tagFilter; paint(); }));
      root.querySelector('#tag-create-btn').addEventListener('click', () => openCreateModal(ctx, units));
      tbody.addEventListener('click', async (event) => {
        const btn = event.target.closest('[data-tag-action]');
        if (!btn) return;
        const tag = items.find((t) => t.id === Number(btn.dataset.id));
        if (!tag) return;
        if (btn.dataset.tagAction === 'edit') { openEditModal(ctx, tag); return; }
        if (btn.dataset.tagAction === 'delete') {
          const extra = tag.usage_count > 0 ? ` Метка используется в ${tag.usage_count} статьях — она будет снята с них, но сами статьи сохранятся.` : ' Метка пока не применяется к статьям.';
          const ok = await confirmDialog({
            title: 'Удалить метку?',
            message: `Метка ${tagChip(tag)} («${esc(tagScopeTitle(tag))}») будет удалена без возможности восстановления.${esc(extra)}`,
            confirmText: 'Удалить метку', danger: true,
          });
          if (!ok) return;
          try {
            const res = await api(`/api/tags/${tag.id}`, { method: 'DELETE', body: {} });
            toast(res.detached > 0 ? `Метка удалена и снята со статей: ${res.detached}` : 'Метка удалена', 'success');
            await ctx.handleRoute();
          } catch (err) { toast(err.message, 'error'); }
        }
      });
      paint();
    },
  };
}

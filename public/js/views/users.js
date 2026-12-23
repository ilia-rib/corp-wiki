import { api } from '../api.js';
import {
  icon, esc, avatar, roleLabel, roleClass, openModal, confirmDialog, credentialModal, toast,
  fmtDateTime, relativeTime, debounce,
} from '../ui.js';

function passwordHint(role) {
  if (role === 'admin') return 'Не менее 14 символов и 3 групп символов: строчные, заглавные, цифры, спецсимволы.';
  if (role === 'manager') return 'Не менее 10 символов и 3 групп символов: строчные, заглавные, цифры, спецсимволы.';
  return 'Не менее 8 символов и 2 групп символов: например, строчные и заглавные буквы, цифры или спецсимволы.';
}

function openCreateModal(ctx, options) {
  const optHtml = options.map((o) => `<option value="${o.role}:${o.unit_id}">${esc(o.label)}</option>`).join('');
  openModal({
    title: 'Новый пользователь',
    subtitle: 'Учётная запись будет создана с временным паролем. При первом входе пользователь обязан его сменить.',
    body: `<form id="user-create-form" class="form-grid" novalidate>
      <div class="field-error" id="user-form-error" hidden></div>
      <div class="field-row">
        <div class="field"><label class="field-label" for="uc-name">ФИО <span class="required">*</span></label><input class="input" id="uc-name" name="full_name" maxlength="120" placeholder="Например, Анна Петрова" required autocomplete="off"></div>
        <div class="field"><label class="field-label" for="uc-login">Логин <span class="required">*</span></label><input class="input" id="uc-login" name="login" maxlength="32" placeholder="anna.petrova" autocapitalize="none" spellcheck="false" required autocomplete="off"><span class="field-hint">Латинские буквы, цифры, точка, дефис, подчёркивание. От 3 до 32 символов.</span></div>
      </div>
      <div class="field-row">
        <div class="field"><label class="field-label" for="uc-title">Должность</label><input class="input" id="uc-title" name="title" maxlength="120" placeholder="Специалист по сопровождению" autocomplete="off"></div>
        <div class="field"><label class="field-label" for="uc-email">Email</label><input class="input" id="uc-email" name="email" type="email" maxlength="160" placeholder="name@company.ru" autocomplete="off"></div>
      </div>
      <div class="field">
        <label class="field-label" for="uc-option">Роль и подразделение <span class="required">*</span></label>
        <select class="select" id="uc-option" required>${optHtml}</select>
        <span class="field-hint">${ctx.user.role === 'manager' ? 'Вы можете создавать сотрудников в своём подразделении и руководителей для подчинённых подразделений без руководителя.' : 'Руководителя можно создать только для подразделения, где сейчас нет руководителя.'}</span>
      </div>
      <div class="field">
        <label class="field-label" for="uc-password">Начальный пароль <span style="font-weight:400;color:#8a96a8">(необязательно)</span></label>
        <input class="input" id="uc-password" name="password" type="text" maxlength="200" placeholder="Оставьте пустым — сгенерируем надёжный пароль" autocomplete="off" spellcheck="false">
        <span class="field-hint" id="uc-password-hint">${esc(passwordHint(options[0]?.role || 'employee'))}</span>
      </div>
      <div class="notice">${icon('key')}<div>Пароль будет показан один раз после создания. Передайте его пользователю по защищённому каналу.</div></div>
    </form>`,
    footer: `<button type="button" class="btn btn-secondary" data-modal-close>Отмена</button><button type="submit" form="user-create-form" class="btn btn-primary" id="uc-submit">${icon('user-plus')} Создать пользователя</button>`,
    onMount(modal) {
      const form = modal.body.querySelector('#user-create-form');
      const optionEl = modal.body.querySelector('#uc-option');
      const hintEl = modal.body.querySelector('#uc-password-hint');
      const errEl = modal.body.querySelector('#user-form-error');
      const submitBtn = modal.footer.querySelector('#uc-submit');
      optionEl.addEventListener('change', () => {
        const role = optionEl.value.split(':')[0];
        hintEl.textContent = passwordHint(role);
      });
      let busy = false;
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;
        errEl.hidden = true;
        const fd = Object.fromEntries(new FormData(form).entries());
        const [role, unitId] = optionEl.value.split(':');
        const fullName = String(fd.full_name || '').trim();
        const login = String(fd.login || '').trim();
        if (fullName.length < 2 || !login) {
          errEl.hidden = false; errEl.textContent = 'Заполните ФИО и логин'; return;
        }
        busy = true;
        const original = submitBtn.innerHTML;
        submitBtn.disabled = true; submitBtn.innerHTML = '<span class="spinner sm light"></span>Создаём…';
        try {
          const body = {
            full_name: fullName, login,
            title: String(fd.title || '').trim(), email: String(fd.email || '').trim(),
            role, unit_id: Number(unitId),
          };
          if (fd.password) body.password = fd.password;
          const res = await api('/api/users', { method: 'POST', body });
          modal.close();
          credentialModal({ name: fullName, login, password: res.temporaryPassword, title: 'Пользователь создан' });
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

function openEditModal(ctx, target, units, isAdmin) {
  const roleOptions = ['employee', 'manager', 'admin'].map((r) => `<option value="${r}" ${target.role === r ? 'selected' : ''}>${roleLabel(r)}</option>`).join('');
  const unitOptions = `<option value="">— Не выбрано —</option>${units.map((u) => `<option value="${u.id}" ${target.unit_id === u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}`;
  openModal({
    title: 'Изменить пользователя',
    subtitle: esc(`${target.full_name} · ${target.login}`),
    body: `<form id="user-edit-form" class="form-grid" novalidate>
      <div class="field-error" id="ue-error" hidden></div>
      <div class="field-row">
        <div class="field"><label class="field-label" for="ue-name">ФИО <span class="required">*</span></label><input class="input" id="ue-name" name="full_name" maxlength="120" value="${esc(target.full_name)}" required></div>
        <div class="field"><label class="field-label" for="ue-title">Должность</label><input class="input" id="ue-title" name="title" maxlength="120" value="${esc(target.title || '')}"></div>
      </div>
      <div class="field-row">
        <div class="field"><label class="field-label" for="ue-email">Email</label><input class="input" id="ue-email" name="email" type="email" maxlength="160" value="${esc(target.email || '')}"></div>
        <div class="field"><label class="field-label" for="ue-login">Логин</label><input class="input" id="ue-login" name="login" maxlength="32" value="${esc(target.login)}" ${isAdmin ? '' : 'disabled'} autocapitalize="none" spellcheck="false">${!isAdmin ? '<span class="field-hint">Логин может изменить только администратор.</span>' : ''}</div>
      </div>
      ${isAdmin ? `<div class="field-row">
        <div class="field"><label class="field-label" for="ue-role">Роль</label><select class="select" id="ue-role" name="role">${roleOptions}</select></div>
        <div class="field"><label class="field-label" for="ue-unit">Подразделение</label><select class="select" id="ue-unit" name="unit_id">${unitOptions}</select></div>
      </div>
      <div class="notice warning">${icon('alert')}<div>Смена роли или подразделения завершает все активные сессии пользователя. Назначение руководителем требует, чтобы у выбранного подразделения не было другого руководителя. Для роли «Администратор» подразделение не требуется.</div></div>` : `<div class="notice">${icon('info')}<div>Вы можете редактировать ФИО, должность, email и сбрасывать пароль в рамках своего подразделения. Роль и подразделение изменяет только администратор.</div></div>`}
    </form>`,
    footer: `<button type="button" class="btn btn-secondary" data-modal-close>Отмена</button><button type="submit" form="user-edit-form" class="btn btn-primary" id="ue-submit">${icon('save')} Сохранить</button>`,
    onMount(modal) {
      const form = modal.body.querySelector('#user-edit-form');
      const errEl = modal.body.querySelector('#ue-error');
      const submitBtn = modal.footer.querySelector('#ue-submit');
      const roleEl = modal.body.querySelector('#ue-role');
      const unitEl = modal.body.querySelector('#ue-unit');
      if (roleEl && unitEl) {
        const syncUnit = () => { unitEl.disabled = roleEl.value === 'admin'; };
        roleEl.addEventListener('change', syncUnit);
        syncUnit();
      }
      let busy = false;
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;
        errEl.hidden = true;
        const fd = Object.fromEntries(new FormData(form).entries());
        const fullName = String(fd.full_name || '').trim();
        if (fullName.length < 2) { errEl.hidden = false; errEl.textContent = 'Укажите ФИО'; return; }
        const body = { full_name: fullName, title: String(fd.title || '').trim(), email: String(fd.email || '').trim() };
        if (isAdmin) {
          body.login = String(fd.login || '').trim();
          body.role = fd.role;
          body.unit_id = fd.role === 'admin' ? null : (fd.unit_id ? Number(fd.unit_id) : null);
        }
        busy = true;
        const original = submitBtn.innerHTML;
        submitBtn.disabled = true; submitBtn.innerHTML = '<span class="spinner sm light"></span>Сохранение…';
        try {
          await api(`/api/users/${target.id}`, { method: 'PATCH', body });
          modal.close();
          toast('Данные пользователя сохранены', 'success');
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
  const { user } = ctx;
  if (!['admin', 'manager'].includes(user.role)) {
    return {
      title: 'Пользователи',
      html: `<div class="page"><div class="error-state"><div class="empty-state-icon" style="background:#fff4e3;color:#a85b0c">${icon('lock')}</div><h2>Раздел доступен руководителям</h2><p>Управление учётными записями доступно администратору и руководителям подразделений. Свой профиль можно изменить в настройках.</p><div class="not-found-actions"><a class="btn btn-primary" href="/settings" data-link>${icon('settings')} Мои настройки</a></div></div></div>`,
    };
  }
  const data = await api('/api/users');
  const items = data.items || [];
  const createOptions = data.capabilities?.create || [];
  const units = ctx.nav?.units || [];
  const isAdmin = user.role === 'admin';
  const activeCount = items.filter((u) => u.is_active).length;
  const managersCount = items.filter((u) => u.role === 'manager').length;
  let filtered = items;
  let query = '';
  let roleFilter = '';
  let statusFilter = '';
  const parentRoleOptions = [...new Set(items.map((u) => u.role))];

  const html = `<div class="page">
    <nav class="breadcrumbs" aria-label="Навигационная цепочка"><a href="/" data-link>Обзор</a><span class="sep">${icon('chevron-right')}</span><span class="current">Пользователи</span></nav>
    <div class="page-header">
      <div class="page-header-main">
        <div class="eyebrow">${icon('users')} Команда и доступы</div>
        <h1 class="page-title">Пользователи</h1>
        <p class="page-subtitle">${isAdmin
          ? 'Создавайте руководителей и сотрудников, выдавайте логины и временные пароли, управляйте ролями и подразделениями. Администратор может всё.'
          : 'Создавайте учётные записи сотрудников своего подразделения и руководителей подчинённых подразделений, сбрасывайте пароли и отключайте доступ.'}</p>
      </div>
      <div class="page-actions">
        <button class="btn btn-primary" type="button" id="user-create-btn" ${createOptions.length === 0 ? 'disabled title="Нет доступных подразделений для создания пользователя"' : ''}>${icon('user-plus')} Создать пользователя</button>
      </div>
    </div>
    <div class="moderation-summary">
      <span class="moderation-pill">${icon('users')} Всего <strong>${items.length}</strong></span>
      <span class="moderation-pill">${icon('check-circle')} Активных <strong>${activeCount}</strong></span>
      <span class="moderation-pill">${icon('shield')} Руководителей <strong>${managersCount}</strong></span>
    </div>
    <div class="toolbar-row">
      <div class="search-field">${icon('search')}<input class="input input-sm" id="users-search" type="search" placeholder="Найти по ФИО, логину, email или должности…" aria-label="Поиск пользователей" autocomplete="off"></div>
      <div class="toolbar-group">
        <select class="select input-sm" id="users-role-filter" aria-label="Фильтр по роли"><option value="">Все роли</option>${parentRoleOptions.map((r) => `<option value="${r}">${roleLabel(r)}</option>`).join('')}</select>
        <select class="select input-sm" id="users-status-filter" aria-label="Фильтр по статусу"><option value="">Любой статус</option><option value="active">Активные</option><option value="inactive">Отключённые</option><option value="locked">Заблокированные</option></select>
      </div>
    </div>
    <div class="table-card">
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th>Пользователь</th><th>Роль</th><th>Подразделение</th><th>Статус</th><th>Последний вход</th><th style="text-align:right">Действия</th></tr></thead>
          <tbody id="users-tbody"></tbody>
        </table>
      </div>
      <div class="table-empty" id="users-empty" hidden></div>
    </div>
  </div>`;

  return {
    title: 'Пользователи',
    html,
    mount(root) {
      const tbody = root.querySelector('#users-tbody');
      const emptyEl = root.querySelector('#users-empty');
      const searchEl = root.querySelector('#users-search');
      const roleEl = root.querySelector('#users-role-filter');
      const statusEl = root.querySelector('#users-status-filter');
      const createBtn = root.querySelector('#user-create-btn');
      const now = Date.now();

      const isLocked = (u) => u.locked_until && Date.parse(u.locked_until) > now;

      const paint = () => {
        const q = query.trim().toLowerCase();
        filtered = items.filter((u) => {
          if (roleFilter && u.role !== roleFilter) return false;
          if (statusFilter === 'active' && !u.is_active) return false;
          if (statusFilter === 'inactive' && u.is_active) return false;
          if (statusFilter === 'locked' && !isLocked(u)) return false;
          if (q) {
            const hay = `${u.full_name} ${u.login} ${u.email} ${u.title} ${u.unit_name || ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });
        tbody.innerHTML = filtered.map((u) => {
          const unitText = u.unit_name || (u.role === 'admin' ? 'Администратор системы' : 'Не назначено');
          const headed = u.headed_unit_name && u.headed_unit_name !== u.unit_name ? `<div class="cell-sub">Руководит: ${esc(u.headed_unit_name)}</div>` : '';
          const status = !u.is_active
            ? '<span class="user-state off">Отключён</span>'
            : isLocked(u)
              ? `<span class="badge badge-red">Заблокирован до ${fmtDateTime(u.locked_until)}</span>`
              : '<span class="user-state">Активен</span>';
          const contact = [u.email, u.title].filter(Boolean).map(esc).join(' · ');
          const actions = [];
          if (u.is_self) actions.push(`<a class="btn btn-ghost btn-sm" href="/settings" data-link>${icon('user')} Профиль</a>`);
          if (u.can_manage) {
            actions.push(`<button class="icon-btn sm" type="button" data-user-action="edit" data-id="${u.id}" title="Изменить пользователя" aria-label="Изменить ${esc(u.full_name)}">${icon('edit')}</button>`);
            actions.push(`<button class="icon-btn sm" type="button" data-user-action="reset-pass" data-id="${u.id}" title="Сбросить пароль" aria-label="Сбросить пароль ${esc(u.full_name)}">${icon('key')}</button>`);
            if (u.can_reset_2fa) actions.push(`<button class="icon-btn sm" type="button" data-user-action="reset-2fa" data-id="${u.id}" title="Сбросить двухфакторную аутентификацию" aria-label="Сбросить 2FA ${esc(u.full_name)}">${icon('shield')}</button>`);
            actions.push(`<button class="icon-btn sm ${u.is_active ? 'danger' : ''}" type="button" data-user-action="toggle-active" data-id="${u.id}" title="${u.is_active ? 'Отключить доступ' : 'Включить доступ'}" aria-label="${u.is_active ? 'Отключить' : 'Включить'} ${esc(u.full_name)}">${icon(u.is_active ? 'ban' : 'check-circle')}</button>`);
          }
          return `<tr>
            <td><div class="user-cell">${avatar(u, 'md')}<div><div class="cell-main">${esc(u.full_name)} ${u.is_self ? '<span class="badge badge-gray" style="font-weight:600;margin-left:3px">Это вы</span>' : ''}</div><div class="cell-sub">@${esc(u.login)}${contact ? ` · ${contact}` : ''}</div></div></div></td>
            <td><span class="role-label ${roleClass(u.role)}">${roleLabel(u.role)}</span>${u.totp_enabled ? `<div class="cell-sub">${icon('shield-check')} 2FA включена</div>` : ''}</td>
            <td><div>${esc(unitText)}</div>${headed}${u.must_change_password ? '<div class="cell-sub" style="color:#ad6b12">Ожидает смены временного пароля</div>' : ''}</td>
            <td>${status}</td>
            <td><div>${u.last_login_at ? fmtDateTime(u.last_login_at) : '—'}</div>${u.last_login_at ? `<div class="cell-sub">${relativeTime(u.last_login_at)}</div>` : ''}</td>
            <td class="cell-actions"><div class="row-actions">${actions.join('')}</div></td>
          </tr>`;
        }).join('');
        emptyEl.hidden = filtered.length > 0;
        emptyEl.textContent = items.length === 0
          ? (isAdmin ? 'Пользователей пока нет. Создайте первого руководителя или сотрудника.' : 'В вашем подразделении пока нет пользователей.')
          : 'По заданным условиям пользователи не найдены. Измените запрос или фильтры.';
      };

      const debounced = debounce(paint, 160);
      searchEl.addEventListener('input', () => { query = searchEl.value; debounced(); });
      roleEl.addEventListener('change', () => { roleFilter = roleEl.value; paint(); });
      statusEl.addEventListener('change', () => { statusFilter = statusEl.value; paint(); });
      createBtn.addEventListener('click', () => {
        if (createOptions.length === 0) {
          toast('Нет подразделений, где вы можете создать пользователя', 'info');
          return;
        }
        openCreateModal(ctx, createOptions);
      });

      tbody.addEventListener('click', async (event) => {
        const btn = event.target.closest('[data-user-action]');
        if (!btn) return;
        const target = items.find((u) => u.id === Number(btn.dataset.id));
        if (!target) return;
        const action = btn.dataset.userAction;
        if (action === 'edit') {
          openEditModal(ctx, target, units, isAdmin);
          return;
        }
        if (action === 'reset-pass') {
          const ok = await confirmDialog({
            title: 'Сбросить пароль пользователю?',
            message: `Пользователю <strong>${esc(target.full_name)}</strong> (<code>${esc(target.login)}</code>) будет выдан новый временный пароль. Все его активные сессии будут завершены, а при следующем входе потребуется сменить пароль.`,
            confirmText: 'Сбросить пароль', danger: true,
          });
          if (!ok) return;
          try {
            const res = await api(`/api/users/${target.id}/reset-password`, { method: 'POST', body: {} });
            credentialModal({ title: 'Пароль сброшен', name: target.full_name, login: target.login, password: res.temporaryPassword, note: 'Старый пароль больше не действует. Все сессии пользователя завершены. Передайте новый временный пароль по защищённому каналу.' });
            await ctx.handleRoute();
          } catch (err) { toast(err.message, 'error'); }
          return;
        }
        if (action === 'reset-2fa') {
          const ok = await confirmDialog({
            title: 'Сбросить двухфакторную аутентификацию?',
            message: `Для пользователя <strong>${esc(target.full_name)}</strong> будет отключена 2FA, а все его сессии завершены. Пользователь сможет снова войти только по логину и паролю и настроить 2FA заново.`,
            confirmText: 'Сбросить 2FA', danger: true,
          });
          if (!ok) return;
          try {
            await api(`/api/users/${target.id}/reset-2fa`, { method: 'POST', body: {} });
            toast('Двухфакторная аутентификация сброшена', 'success');
            await ctx.handleRoute();
          } catch (err) { toast(err.message, 'error'); }
          return;
        }
        if (action === 'toggle-active') {
          const activating = !target.is_active;
          const ok = await confirmDialog({
            title: activating ? 'Включить доступ пользователю?' : 'Отключить доступ пользователю?',
            message: activating
              ? `Пользователь <strong>${esc(target.full_name)}</strong> снова сможет входить в систему. ${target.role === 'manager' ? 'После включения ему потребуется заново назначить подразделение, если оно было освобождено.' : ''}`
              : `Пользователь <strong>${esc(target.full_name)}</strong> не сможет входить в систему, а все его активные сессии будут завершены.${target.headed_unit_name ? ` Он перестанет быть руководителем подразделения «${esc(target.headed_unit_name)}».` : ''}`,
            confirmText: activating ? 'Включить доступ' : 'Отключить доступ', danger: !activating,
          });
          if (!ok) return;
          try {
            await api(`/api/users/${target.id}`, { method: 'PATCH', body: { is_active: activating } });
            toast(activating ? 'Доступ включён' : 'Доступ отключён', 'success');
            await ctx.handleRoute();
          } catch (err) { toast(err.message, 'error'); }
        }
      });
      paint();
    },
  };
}

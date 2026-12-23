import { api } from '../api.js';
import {
  icon, esc, avatar, roleLabel, fmtDateTime, openModal, toast, copyText, roleClass,
} from '../ui.js';

const ROLE_SECURITY_ROWS = [
  ['Администратор', '14+ символов, 3 группы', '20 мин простоя', '8 часов', '2FA рекомендуется включить обязательно'],
  ['Руководитель', '10+ символов, 3 группы', '60 мин простоя', '16 часов', '2FA доступна'],
  ['Сотрудник', '8+ символов, 2 группы', '4 часа простоя', '24 часа', '2FA доступна'],
];

function openTwoFactorSetup(initial) {
  const modal = openModal({
    title: 'Настройка двухфакторной аутентификации',
    subtitle: 'Дополнительный код защитит аккаунт, даже если пароль станет известен посторонним.',
    body: `<div class="form-grid">
      <div class="notice">${icon('info')}<div>Откройте приложение-аутентификатор (Google Authenticator, Microsoft Authenticator, 1Password, Bitwarden и т. п.) и добавьте аккаунт вручную по секретному ключу ниже. Затем введите шестизначный код, который появится в приложении.</div></div>
      <div>
        <div class="credential-label">Секретный ключ (вводится в приложении)</div>
        <div class="totp-secret" id="totp-secret">${esc(initial.secret)}</div>
        <button type="button" class="btn btn-secondary btn-sm" id="totp-copy-secret">${icon('copy')} Копировать ключ</button>
        <button type="button" class="btn btn-ghost btn-sm" id="totp-copy-uri">${icon('link')} Копировать otpauth-ссылку</button>
        <div class="totp-uri" style="margin-top:8px">${esc(initial.otpauthUri)}</div>
      </div>
      <form id="totp-enable-form" class="form-grid" novalidate>
        <div class="field">
          <label class="field-label" for="totp-enable-code">Шестизначный код из приложения</label>
          <input class="input auth-code-field" id="totp-enable-code" inputmode="numeric" maxlength="7" autocomplete="one-time-code" placeholder="000000" required>
          <span class="field-hint">Не закрывайте это окно, пока не введёте код. Если закрыть, настройка не завершится, и ключ можно будет создать заново.</span>
          <div class="field-error" id="totp-enable-error" hidden></div>
        </div>
      </form>
    </div>`,
    footer: `<button type="button" class="btn btn-secondary" data-modal-close>Отмена</button><button type="submit" form="totp-enable-form" class="btn btn-primary" id="totp-enable-submit">${icon('shield-check')} Включить 2FA</button>`,
    onMount(m) {
      m.body.querySelector('#totp-copy-secret').addEventListener('click', async () => {
        const ok = await copyText(initial.secret);
        toast(ok ? 'Секретный ключ скопирован' : 'Не удалось скопировать ключ', ok ? 'success' : 'error');
      });
      m.body.querySelector('#totp-copy-uri').addEventListener('click', async () => {
        const ok = await copyText(initial.otpauthUri);
        toast(ok ? 'otpauth-ссылка скопирована' : 'Не удалось скопировать ссылку', ok ? 'success' : 'error');
      });
      const form = m.body.querySelector('#totp-enable-form');
      const input = m.body.querySelector('#totp-enable-code');
      const errorEl = m.body.querySelector('#totp-enable-error');
      const btn = m.footer.querySelector('#totp-enable-submit');
      let busy = false;
      input.focus();
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;
        errorEl.hidden = true;
        const code = input.value.replace(/\D/g, '');
        if (code.length !== 6) { errorEl.hidden = false; errorEl.textContent = 'Введите шестизначный код из приложения'; return; }
        busy = true;
        const original = btn.innerHTML;
        btn.disabled = true; btn.innerHTML = '<span class="spinner sm light"></span>Проверяем…';
        try {
          await api('/api/auth/2fa/enable', { method: 'POST', body: { code } });
          m.close();
          toast('Двухфакторная аутентификация включена', 'success');
          await initial.afterEnable();
        } catch (err) {
          busy = false;
          btn.disabled = false; btn.innerHTML = original;
          errorEl.hidden = false; errorEl.textContent = err.message;
          input.select();
        }
      });
    },
  });
  return modal;
}

function openTwoFactorDisable(afterDisable) {
  openModal({
    title: 'Отключить двухфакторную аутентификацию?',
    subtitle: 'Для подтверждения нужны текущий пароль и действующий код из приложения.',
    size: 'narrow',
    body: `<form id="totp-disable-form" class="form-grid" novalidate>
      <div class="notice warning">${icon('alert')}<div>После отключения для входа будет достаточно только логина и пароля. Для администратора это снижает уровень защиты аккаунта.</div></div>
      <div class="field"><label class="field-label" for="totp-disable-password">Текущий пароль</label><input class="input" id="totp-disable-password" type="password" autocomplete="current-password" required></div>
      <div class="field"><label class="field-label" for="totp-disable-code">Код из приложения</label><input class="input auth-code-field" id="totp-disable-code" inputmode="numeric" maxlength="7" autocomplete="one-time-code" placeholder="000000" required><div class="field-error" id="totp-disable-error" hidden></div></div>
    </form>`,
    footer: `<button type="button" class="btn btn-secondary" data-modal-close>Отмена</button><button type="submit" form="totp-disable-form" class="btn btn-danger-solid" id="totp-disable-submit">Отключить 2FA</button>`,
    onMount(m) {
      const form = m.body.querySelector('#totp-disable-form');
      const passwordEl = m.body.querySelector('#totp-disable-password');
      const codeEl = m.body.querySelector('#totp-disable-code');
      const errEl = m.body.querySelector('#totp-disable-error');
      const btn = m.footer.querySelector('#totp-disable-submit');
      let busy = false;
      passwordEl.focus();
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;
        errEl.hidden = true;
        if (!passwordEl.value || codeEl.value.replace(/\D/g, '').length !== 6) {
          errEl.hidden = false; errEl.textContent = 'Введите текущий пароль и шестизначный код'; return;
        }
        busy = true;
        const original = btn.innerHTML;
        btn.disabled = true; btn.innerHTML = '<span class="spinner sm light"></span>Отключаем…';
        try {
          await api('/api/auth/2fa/disable', { method: 'POST', body: { currentPassword: passwordEl.value, code: codeEl.value.replace(/\D/g, '') } });
          m.close();
          toast('Двухфакторная аутентификация отключена', 'success');
          await afterDisable();
        } catch (err) {
          busy = false;
          btn.disabled = false; btn.innerHTML = original;
          errEl.hidden = false; errEl.textContent = err.message;
        }
      });
    },
  });
}

export async function render(ctx) {
  const { user, me } = ctx;
  const ai = await api('/api/ai/status').catch(() => ({ enabled: false }));
  const myUnit = (ctx.nav?.units || []).find((u) => u.id === user.unit_id);
  const security = me.security || {};
  const isAdmin = user.role === 'admin';
  const session = security.session || {};
  const req = security.password_requirements || {};
  const aiExample = [
    '# Локальная модель (Ollama или совместимый сервер)',
    'AI_ENABLED=true',
    'AI_PROVIDER=ollama',
    'AI_BASE_URL=http://127.0.0.1:11434',
    'AI_MODEL=qwen2.5:7b',
    '',
    '# Облачная OpenAI-совместимая модель',
    '# AI_PROVIDER=openai',
    '# AI_BASE_URL=https://api.example.com/v1',
    '# AI_API_KEY=ваш-ключ',
    '# AI_MODEL=название-модели',
  ].join('\n');
  const aiCapabilities = (ai.capabilities || []).map((c) => `<li>${esc(c.label)}</li>`).join('');

  const html = `<div class="page">
    <nav class="breadcrumbs" aria-label="Навигационная цепочка"><a href="/" data-link>Обзор</a><span class="sep">${icon('chevron-right')}</span><span class="current">Настройки и безопасность</span></nav>
    <div class="page-header">
      <div class="page-header-main">
        <div class="eyebrow">${icon('settings')} Профиль и защита аккаунта</div>
        <h1 class="page-title">Настройки и безопасность</h1>
        <p class="page-subtitle">Управляйте личными данными, паролем и двухфакторной аутентификацией. Чем выше права аккаунта, тем строже требования к паролю и короче срок сессии.</p>
      </div>
    </div>
    <div class="settings-grid">
      <div class="settings-stack">
        <section class="card" id="profile">
          <div class="settings-card-head"><span class="settings-icon">${icon('user')}</span><div><h2>Личные данные</h2><p>ФИО и должность видны как авторские сведения в статьях и PDF.</p></div></div>
          <div class="settings-card-body">
            <form id="profile-form" class="form-grid" novalidate>
              <div class="field-row">
                <div class="field"><label class="field-label" for="set-name">ФИО</label><input class="input" id="set-name" name="full_name" maxlength="120" value="${esc(user.full_name)}" required></div>
                <div class="field"><label class="field-label" for="set-title">Должность</label><input class="input" id="set-title" name="title" maxlength="120" value="${esc(user.title || '')}" placeholder="Например, ведущий специалист"></div>
              </div>
              <div class="field-row">
                <div class="field"><label class="field-label" for="set-email">Email</label><input class="input" id="set-email" name="email" type="email" maxlength="160" value="${esc(user.email || '')}" placeholder="name@company.ru"></div>
                <div class="field"><label class="field-label" for="set-login">Логин</label><input class="input" id="set-login" value="${esc(user.login)}" disabled><span class="field-hint">Логин изменяет администратор.</span></div>
              </div>
              <div class="field-error" id="profile-error" hidden></div>
              <div class="flex items-center gap-12" style="flex-wrap:wrap"><button class="btn btn-primary" type="submit" id="profile-submit">${icon('save')} Сохранить изменения</button><span class="field-hint">Изменения сразу отразятся в ваших статьях и PDF.</span></div>
            </form>
          </div>
        </section>

        <div id="security"></div>
        <section class="card" id="password">
          <div class="settings-card-head"><span class="settings-icon green">${icon('key')}</span><div><h2>Смена пароля</h2><p>${esc(req.description || 'Используйте стойкий пароль, который нигде больше не применяется.')}</p></div></div>
          <div class="settings-card-body">
            <form id="password-form" class="form-grid" novalidate>
              <div class="field"><label class="field-label" for="pw-current">Текущий пароль</label><input class="input" id="pw-current" type="password" autocomplete="current-password" required></div>
              <div class="field-row">
                <div class="field"><label class="field-label" for="pw-new">Новый пароль</label><input class="input" id="pw-new" type="password" autocomplete="new-password" required><span class="field-hint">${esc(req.description || '')}</span></div>
                <div class="field"><label class="field-label" for="pw-repeat">Повторите новый пароль</label><input class="input" id="pw-repeat" type="password" autocomplete="new-password" required></div>
              </div>
              <div class="field-error" id="password-error" hidden></div>
              <div><button class="btn btn-primary" type="submit" id="password-submit">${icon('shield')} Сменить пароль</button><span class="field-hint" style="margin-left:10px">После смены остальные сессии аккаунта завершаются.</span></div>
            </form>
          </div>
        </section>

        <section class="card" id="two-factor">
          <div class="settings-card-head"><span class="settings-icon violet">${icon('shield-check')}</span><div><h2>Двухфакторная аутентификация</h2><p>Второй фактор — одноразовый код в приложении-аутентификаторе. ${isAdmin ? 'Для администратора настоятельно рекомендуется.' : 'Дополнительная защита аккаунта.'}</p></div></div>
          <div class="settings-card-body">
            <div class="settings-row">
              <div><strong>Статус 2FA</strong><span>${user.totp_enabled ? 'При входе потребуется код из приложения-аутентификатора.' : 'Сейчас вход выполняется только по паролю.'}</span></div>
              <span class="security-status ${user.totp_enabled ? 'on' : 'off'}">${user.totp_enabled ? 'Включена' : 'Не включена'}</span>
            </div>
            <div class="settings-row">
              <div><strong>${user.totp_enabled ? 'Отключить защиту' : 'Подключить приложение'}</strong><span>${user.totp_enabled ? 'Потребуется текущий пароль и действующий код.' : 'Вы получите секретный ключ для добавления в приложение.'}</span></div>
              <button class="btn ${user.totp_enabled ? 'btn-danger' : 'btn-primary'}" type="button" id="twofa-btn">${icon(user.totp_enabled ? 'ban' : 'shield-check')} ${user.totp_enabled ? 'Отключить 2FA' : 'Настроить 2FA'}</button>
            </div>
            ${isAdmin && !user.totp_enabled ? `<div class="notice warning" style="margin-top:10px">${icon('alert')}<div>Аккаунт администратора имеет максимальные права. Включите 2FA и храните резервный код восстановления в защищённом месте.</div></div>` : ''}
          </div>
        </section>

        ${isAdmin ? `<section class="card" id="ai">
          <div class="settings-card-head"><span class="settings-icon violet">${icon('sparkles')}</span><div><h2>ИИ-помощник <span class="badge ${ai.enabled ? 'badge-green' : 'badge-gray'}" style="vertical-align:2px">${ai.enabled ? 'подключён' : 'не настроен'}</span></h2><p>Необязательное расширение: проверка текста, структура, идеи визуализаций. По умолчанию отключено.</p></div></div>
          <div class="settings-card-body">
            ${ai.enabled ? `<div class="notice success" style="margin-bottom:12px">${icon('check-circle')}<div><strong>Подключено:</strong> ${esc(ai.mode || ai.provider)} · модель <code>${esc(ai.model)}</code>. Кнопка «AI-помощник» доступна авторам в редакторе статьи.</div></div>` : `<div class="notice" style="margin-bottom:12px">${icon('info')}<div>ИИ-функции не влияют на публикацию и не отправляют данные, пока администратор не включит их в переменных окружения сервера. Автор запускает проверку вручную из редактора.</div></div>`}
            <div class="settings-row"><div><strong>Возможности</strong><span>Подключаются одной моделью; результаты носят рекомендательный характер.</span></div></div>
            <ul style="margin:0 0 12px;padding-left:18px;color:#627188;font-size:12.5px;line-height:1.65">${aiCapabilities || '<li>Проверка текста, структура, редактура, идеи визуализаций</li>'}</ul>
            <div class="field-label" style="margin-bottom:5px">Пример настройки в <code>.env</code> или переменных окружения</div>
            <pre class="pre-json" style="font-size:11.3px">${esc(aiExample)}</pre>
            <p class="field-hint" style="margin-top:9px">После изменения переменных окружения перезапустите сервер. Ключ API хранится только в окружении, в браузер и журналы не передаётся. Для локальной модели укажите <code>AI_PROVIDER=ollama</code> и адрес Ollama; для облачной — OpenAI-совместимый endpoint.</p>
          </div>
        </section>` : ''}
      </div>

      <aside class="settings-stack">
        <div class="info-card">
          <div class="author-card" style="padding-bottom:12px">
            ${avatar(user, 'xl')}
            <div class="grow"><strong>${esc(user.full_name)}</strong><span>${esc(user.title || 'Должность не указана')}</span><span class="role-label ${roleClass(user.role)}" style="margin-top:5px">${roleLabel(user.role)}</span></div>
          </div>
          <div class="prop-list" style="border-top:1px solid #edf0f5;padding-top:11px">
            <div class="prop-row"><div class="prop-label">Логин</div><div class="prop-value mono" style="font-size:11.5px">${esc(user.login)}</div></div>
            <div class="prop-row"><div class="prop-label">Подразделение</div><div class="prop-value">${esc(myUnit?.name || (user.role === 'admin' ? 'Администратор системы' : 'Не назначено'))}</div></div>
            <div class="prop-row"><div class="prop-label">2FA</div><div class="prop-value">${user.totp_enabled ? 'Включена' : 'Не включена'}</div></div>
          </div>
        </div>
        <div class="info-card">
          <h3>${icon('clock')} Текущая сессия</h3>
          <div class="prop-list">
            <div class="prop-row"><div class="prop-label">Простой</div><div class="prop-value">до ${session.idle_minutes ?? '—'} мин</div></div>
            <div class="prop-row"><div class="prop-label">Максимум</div><div class="prop-value">${session.absolute_minutes ? Math.round(session.absolute_minutes / 60) + ' ч' : '—'}</div></div>
            <div class="prop-row"><div class="prop-label">Действует до</div><div class="prop-value">${session.expires_at ? fmtDateTime(session.expires_at) : '—'}</div></div>
          </div>
          <button class="btn btn-secondary btn-block btn-sm" type="button" id="settings-logout" style="margin-top:12px">${icon('logout')} Выйти из системы</button>
        </div>
        <div class="info-card">
          <h3>${icon('shield')} Политика безопасности</h3>
          <ul>
            ${isAdmin ? '<li><strong>Ваш аккаунт — максимальный уровень защиты:</strong> стойкий пароль, короткая сессия, 2FA, журнал действий.</li>' : user.role === 'manager' ? '<li>Пароль от 10 символов и 3 групп, сессия до 16 часов; 2FA доступна.</li>' : '<li>Пароль от 8 символов и 2 групп, сессия до 24 часов; 2FA доступна.</li>'}
            <li>После 5 неудачных попыток входа аккаунт временно блокируется.</li>
            <li>Смена и сброс пароля завершают остальные сессии.</li>
            <li>Cookie сессии — HttpOnly и SameSite=Strict, запросы защищены CSRF-токеном.</li>
          </ul>
        </div>
        ${isAdmin ? `<div class="info-card"><h3>${icon('users')} Требования по ролям</h3><div class="table-scroll"><table class="data-table" style="min-width:0;font-size:11.5px"><tbody>${ROLE_SECURITY_ROWS.map((r) => `<tr><td style="padding:7px 4px"><strong>${esc(r[0])}</strong></td><td style="padding:7px 4px">${esc(r[1])}<div class="cell-sub">${esc(r[2])} · ${esc(r[3])}</div></td></tr>`).join('')}</tbody></table></div></div>` : ''}
      </aside>
    </div>
  </div>`;

  return {
    title: 'Настройки и безопасность',
    html,
    mount(root) {
      // Профиль
      const profileForm = root.querySelector('#profile-form');
      profileForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const errEl = root.querySelector('#profile-error');
        const btn = root.querySelector('#profile-submit');
        errEl.hidden = true;
        const fd = new FormData(profileForm);
        const original = btn.innerHTML;
        btn.disabled = true; btn.innerHTML = '<span class="spinner sm light"></span>Сохраняем…';
        try {
          await api('/api/auth/profile', { method: 'PATCH', body: { full_name: String(fd.get('full_name') || '').trim(), title: String(fd.get('title') || '').trim(), email: String(fd.get('email') || '').trim() } });
          await ctx.refreshMe();
          toast('Личные данные сохранены', 'success');
          await ctx.handleRoute();
        } catch (err) {
          errEl.hidden = false; errEl.textContent = err.message;
          btn.disabled = false; btn.innerHTML = original;
        }
      });

      // Пароль
      const passwordForm = root.querySelector('#password-form');
      passwordForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const errEl = root.querySelector('#password-error');
        const btn = root.querySelector('#password-submit');
        const current = root.querySelector('#pw-current');
        const next = root.querySelector('#pw-new');
        const repeat = root.querySelector('#pw-repeat');
        errEl.hidden = true;
        if (!current.value || !next.value) { errEl.hidden = false; errEl.textContent = 'Заполните все поля пароля'; return; }
        if (next.value !== repeat.value) { errEl.hidden = false; errEl.textContent = 'Новый пароль и его повтор не совпадают'; repeat.focus(); return; }
        if (next.value === current.value) { errEl.hidden = false; errEl.textContent = 'Новый пароль должен отличаться от текущего'; next.focus(); return; }
        const original = btn.innerHTML;
        btn.disabled = true; btn.innerHTML = '<span class="spinner sm light"></span>Меняем пароль…';
        try {
          const res = await api('/api/auth/change-password', { method: 'POST', body: { currentPassword: current.value, newPassword: next.value } });
          ctx.setAuth(res);
          await ctx.refreshMe();
          toast('Пароль изменён. Остальные сессии завершены', 'success');
          await ctx.handleRoute();
        } catch (err) {
          errEl.hidden = false; errEl.textContent = err.message;
          btn.disabled = false; btn.innerHTML = original;
        }
      });

      // 2FA
      root.querySelector('#twofa-btn')?.addEventListener('click', async (event) => {
        const btn = event.currentTarget;
        if (user.totp_enabled) {
          openTwoFactorDisable(async () => { await ctx.refreshMe(); await ctx.handleRoute(); });
          return;
        }
        const original = btn.innerHTML;
        btn.disabled = true; btn.innerHTML = '<span class="spinner sm"></span>Готовим ключ…';
        try {
          const res = await api('/api/auth/2fa/setup', { method: 'POST', body: {} });
          openTwoFactorSetup({ ...res, afterEnable: async () => { await ctx.refreshMe(); await ctx.handleRoute(); } });
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          btn.disabled = false; btn.innerHTML = original;
        }
      });
      root.querySelector('#settings-logout')?.addEventListener('click', () => ctx.logout());
    },
  };
}

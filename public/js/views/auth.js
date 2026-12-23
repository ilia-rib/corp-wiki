import { api } from '../api.js';
import { icon, esc, toast } from '../ui.js';

function authBrand() {
  return `<div class="auth-brand">
    <span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 32 32"><path d="M7 6.5c3.2 0 6 1.1 9 3.2 3-2.1 5.8-3.2 9-3.2v15.2c-3.2 0-6 1.1-9 3.2-3-2.1-5.8-3.2-9-3.2V6.5Z" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linejoin="round"/><path d="M16 9.7v15.2M11 12.5h2.5M11 16h2.5M18.5 12.5H21M18.5 16H21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></span>
    <span>КорпВики</span>
  </div>`;
}

function authHero() {
  return `
    <section class="auth-hero">
      ${authBrand()}
      <div class="auth-hero-content">
        <div class="auth-kicker">Единое пространство знаний</div>
        <h2 class="auth-title">Знания вашей команды —<br><em>в одном месте.</em></h2>
        <p class="auth-text">Направления, департаменты и отделы, статьи с проверкой перед публикацией и понятные правила доступа — всё, чтобы опыт компании работал на результат.</p>
        <div class="auth-features">
          <div class="auth-feature"><span class="auth-feature-icon">${icon('building')}</span><div><strong>Структура, которая отражает компанию</strong><span>Иерархия подразделений любой глубины с руководителями и сотрудниками.</span></div></div>
          <div class="auth-feature"><span class="auth-feature-icon">${icon('shield-check')}</span><div><strong>Публикации под контролем</strong><span>Руководитель допускает статью к публикации или возвращает с комментариями.</span></div></div>
          <div class="auth-feature"><span class="auth-feature-icon">${icon('lock')}</span><div><strong>Доступ — по вашим правилам</strong><span>Автор сам определяет, кто читает текст, выгружает PDF и скачивает вложения.</span></div></div>
        </div>
      </div>
      <div class="auth-hero-foot">
        <span class="secure-note">${icon('shield')} Защищённый корпоративный контур</span>
        <span>КорпВики 1.0 · работает в локальной сети</span>
      </div>
    </section>`;
}

function errorBox(id) {
  return `<div class="auth-error" id="${id}" role="alert" hidden></div>`;
}

function showFormError(id, message) {
  const node = document.getElementById(id);
  if (!node) return;
  node.hidden = false;
  node.innerHTML = `${icon('alert')}<div>${esc(message)}</div>`;
}

function hideFormError(id) {
  const node = document.getElementById(id);
  if (node) { node.hidden = true; node.innerHTML = ''; }
}

function setButtonBusy(button, busy, busyText) {
  if (!button) return;
  if (busy) {
    button.dataset.label = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `<span class="spinner sm light"></span>${esc(busyText)}`;
  } else {
    button.disabled = false;
    if (button.dataset.label) button.innerHTML = button.dataset.label;
  }
}

export function renderLogin(root, ctx) {
  const local = { twoFactor: false, challengeToken: '', login: '', remember: false };

  const paint = () => {
    root.innerHTML = `<div class="auth-layout">${authHero()}
      <section class="auth-panel">
        ${local.twoFactor ? `
          <div class="auth-card">
            <h1>Подтвердите вход</h1>
            <p>Для аккаунта <strong style="color:#2c3b55">${esc(local.login)}</strong> включена двухфакторная аутентификация. Введите шестизначный код из приложения-аутентификатора.</p>
            <form class="auth-form" id="totp-form" novalidate>
              ${errorBox('auth-error')}
              <div class="field">
                <label class="field-label" for="totp-code">Код подтверждения</label>
                <input class="input auth-code-field" id="totp-code" name="code" inputmode="numeric" pattern="[0-9]*" maxlength="7" autocomplete="one-time-code" placeholder="000000" required autofocus>
                <span class="field-hint">Код действует 30 секунд. Если часы на устройстве сбиваются, проверьте автоматическую синхронизацию времени.</span>
              </div>
              <button class="btn btn-primary btn-block" type="submit" id="totp-submit">Подтвердить и войти ${icon('arrow-right')}</button>
            </form>
            <button class="auth-back-link" type="button" id="totp-back">${icon('arrow-left')} Вернуться к вводу пароля</button>
            <div class="auth-note">${icon('shield')}<div>Двухфакторная защита особенно важна для администраторов и руководителей: даже при утечке пароля без кода войти не получится.</div></div>
          </div>` : `
          <div class="auth-card">
            <h1>Вход в пространство</h1>
            <p>Введите рабочий логин и пароль, выданные руководителем или администратором.</p>
            <form class="auth-form" id="login-form" novalidate>
              ${errorBox('auth-error')}
              <div class="field">
                <label class="field-label" for="login">Логин</label>
                <input class="input" id="login" name="login" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="Например, anna.petrova" required autofocus value="${esc(local.login)}">
              </div>
              <div class="field">
                <label class="field-label" for="password">Пароль</label>
                <input class="input" id="password" name="password" type="password" autocomplete="current-password" placeholder="Введите пароль" required>
              </div>
              <div class="auth-check-row">
                <label><input type="checkbox" id="remember" ${local.remember ? 'checked' : ''}> Запомнить меня на этом устройстве</label>
              </div>
              <button class="btn btn-primary btn-block" type="submit" id="login-submit">Войти ${icon('arrow-right')}</button>
            </form>
            <div class="auth-note">${icon('lock')}<div>Доступ выдаёт руководитель подразделения или администратор. Временный пароль нужно сменить при первом входе. Не передавайте свои учётные данные коллегам.</div></div>
          </div>`}
      </section>
    </div>`;
    bind();
  };

  const bind = () => {
    if (local.twoFactor) {
      const form = document.getElementById('totp-form');
      const input = document.getElementById('totp-code');
      form?.addEventListener('submit', async (event) => {
        event.preventDefault();
        hideFormError('auth-error');
        const code = input.value.replace(/\D/g, '');
        if (code.length !== 6) {
          showFormError('auth-error', 'Введите шестизначный код из приложения-аутентификатора');
          input.focus();
          return;
        }
        const btn = document.getElementById('totp-submit');
        setButtonBusy(btn, true, 'Проверяем код…');
        try {
          const data = await api('/api/auth/login', { method: 'POST', authEvent: false, body: { challengeToken: local.challengeToken, totp: code } });
          if (data.requires2fa) { showFormError('auth-error', 'Не удалось завершить проверку. Попробуйте снова.'); setButtonBusy(btn, false); return; }
          await ctx.onLoggedIn(data);
        } catch (err) {
          showFormError('auth-error', err.message);
          setButtonBusy(btn, false);
          input.select();
        }
      });
      document.getElementById('totp-back')?.addEventListener('click', () => {
        local.twoFactor = false;
        local.challengeToken = '';
        paint();
      });
    } else {
      const form = document.getElementById('login-form');
      const loginInput = document.getElementById('login');
      const passwordInput = document.getElementById('password');
      form?.addEventListener('submit', async (event) => {
        event.preventDefault();
        hideFormError('auth-error');
        const login = loginInput.value.trim();
        const password = passwordInput.value;
        if (!login || !password) {
          showFormError('auth-error', 'Введите логин и пароль');
          (!login ? loginInput : passwordInput).focus();
          return;
        }
        const btn = document.getElementById('login-submit');
        setButtonBusy(btn, true, 'Проверяем…');
        try {
          const data = await api('/api/auth/login', {
            method: 'POST',
            authEvent: false,
            body: { login, password, remember: Boolean(document.getElementById('remember')?.checked) },
          });
          if (data.requires2fa) {
            local.twoFactor = true;
            local.challengeToken = data.challengeToken;
            local.login = login;
            local.remember = Boolean(document.getElementById('remember')?.checked);
            paint();
            return;
          }
          await ctx.onLoggedIn(data);
        } catch (err) {
          showFormError('auth-error', err.message);
          setButtonBusy(btn, false);
          passwordInput.value = '';
          passwordInput.focus();
        }
      });
    }
  };
  paint();
}

export function renderWelcome(root, ctx) {
  const req = ctx.me?.security?.password_requirements;
  const requirementText = req?.description || 'Пароль должен быть стойким и отличаться от временного.';
  root.innerHTML = `<div class="welcome-root" style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:radial-gradient(700px 400px at 50% 0%, #eaf1ff, transparent 65%), #f5f7fb">
    <div class="welcome-card auth-card">
      <div class="modal-success-icon" style="background:#eef4ff;color:#2563eb">${icon('key')}</div>
      <h1 style="text-align:center;font-size:25px">Смените временный пароль</h1>
      <p style="text-align:center;margin-bottom:20px">Вы вошли с временным паролем. Придумайте собственный — без него пространство знаний недоступно.</p>
      <form class="auth-form" id="welcome-form" novalidate>
        ${errorBox('welcome-error')}
        <div class="field">
          <label class="field-label" for="welcome-current">Текущий (временный) пароль</label>
          <input class="input" id="welcome-current" type="password" autocomplete="current-password" required>
        </div>
        <div class="field">
          <label class="field-label" for="welcome-new">Новый пароль</label>
          <input class="input" id="welcome-new" type="password" autocomplete="new-password" required>
          <span class="field-hint">${esc(requirementText)}</span>
        </div>
        <div class="field">
          <label class="field-label" for="welcome-repeat">Повторите новый пароль</label>
          <input class="input" id="welcome-repeat" type="password" autocomplete="new-password" required>
        </div>
        <button class="btn btn-primary btn-block btn-lg" type="submit" id="welcome-submit">Сохранить пароль и продолжить ${icon('arrow-right')}</button>
      </form>
      <div class="auth-note" style="margin-top:17px">${icon('shield')}<div>После смены пароля все остальные сессии этого аккаунта будут завершены. Администратору рекомендуется сразу включить двухфакторную аутентификацию в разделе «Настройки».</div></div>
      <div style="text-align:center;margin-top:16px"><button class="link-btn" type="button" id="welcome-logout">${icon('logout')} Выйти из аккаунта</button></div>
    </div>
  </div>`;
  const form = document.getElementById('welcome-form');
  const current = document.getElementById('welcome-current');
  const next = document.getElementById('welcome-new');
  const repeat = document.getElementById('welcome-repeat');
  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    hideFormError('welcome-error');
    if (!current.value || !next.value) {
      showFormError('welcome-error', 'Заполните все поля');
      return;
    }
    if (next.value !== repeat.value) {
      showFormError('welcome-error', 'Пароли не совпадают');
      repeat.focus();
      return;
    }
    if (next.value === current.value) {
      showFormError('welcome-error', 'Новый пароль должен отличаться от временного');
      next.focus();
      return;
    }
    const btn = document.getElementById('welcome-submit');
    setButtonBusy(btn, true, 'Сохраняем…');
    try {
      const data = await api('/api/auth/change-password', {
        method: 'POST',
        body: { currentPassword: current.value, newPassword: next.value },
      });
      await ctx.onLoggedIn(data);
    } catch (err) {
      showFormError('welcome-error', err.message);
      setButtonBusy(btn, false);
      current.select();
    }
  });
  document.getElementById('welcome-logout')?.addEventListener('click', () => ctx.logout());
}

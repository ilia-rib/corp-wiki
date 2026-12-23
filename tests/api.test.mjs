import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { totpCode } from '../server/security.mjs';
import { renderMarkdown } from '../public/js/markdown.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;
const PORT = 4390 + Math.floor(Math.random() * 180);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN_LOGIN = 'chief';
const ADMIN_PASS = 'TeSt!Wiki-2026#Pass';
const USER_PASS_ADMIN = 'Korv!Demo-2026#Use';
const MANAGER_PASS = 'Mgr!Safe-Pass-2026';
const EMP_PASS = 'Emp!Safe-Pass-2026';
const EMP2_PASS = 'Emp2!Safe-Pass-2026';

let child = null;
let tempDir = null;
const state = {};

function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function waitForServer() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`${BASE}/healthz`);
      if (res.ok) return;
    } catch { /* ещё запускается */ }
    await wait(150);
  }
  throw new Error('Сервер не запустился');
}

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'corpwiki-api-test-'));
  child = spawn(NODE, ['server/index.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR: path.join(tempDir, 'data'),
      LOG_DIR: path.join(tempDir, 'logs'),
      LOG_STDOUT: 'false',
      ADMIN_LOGIN,
      ADMIN_PASSWORD: ADMIN_PASS,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  child.on('exit', (code) => {
    if (code && !state.closing) console.error('Test server exited early:', code, stderr.slice(-1200));
  });
  await waitForServer();
});

after(async () => {
  state.closing = true;
  if (child) {
    try { child.kill(); } catch { /* ignore */ }
    await wait(500);
  }
  if (tempDir) {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

class Client {
  constructor(name) {
    this.name = name;
    this.cookie = '';
    this.csrf = '';
    this.user = null;
  }

  async request(method, pathname, { body, headers = {}, expected, rawBody } = {}) {
    const h = { ...headers };
    if (this.cookie) h.cookie = this.cookie;
    let payload;
    if (rawBody !== undefined) payload = rawBody;
    else if (body !== undefined) {
      h['content-type'] = h['content-type'] || 'application/json';
      payload = JSON.stringify(body);
    }
    if (this.csrf && !['GET', 'HEAD'].includes(method.toUpperCase()) && !('x-csrf-token' in h)) {
      h['x-csrf-token'] = this.csrf;
    }
    const res = await fetch(BASE + pathname, { method, headers: h, body: payload });
    const setCookies = res.headers.getSetCookie?.() ?? [];
    if (setCookies.length) this.cookie = setCookies[0].split(';')[0];
    const type = res.headers.get('content-type') || '';
    let data = null;
    let binary = null;
    if (type.includes('application/json')) data = await res.json();
    else {
      binary = Buffer.from(await res.arrayBuffer());
      if (type.startsWith('text/') || type.includes('xml')) data = binary.toString('utf8');
    }
    if (expected !== undefined) {
      assert.equal(res.status, expected, `${this.name} ${method} ${pathname}: ожидался ${expected}, получен ${res.status}; ${data ? JSON.stringify(data).slice(0, 500) : ''}`);
    }
    return { status: res.status, data, binary, headers: res.headers, res };
  }

  get(pathname, options = {}) { return this.request('GET', pathname, options); }
  post(pathname, body, options = {}) { return this.request('POST', pathname, { body, ...options }); }
  patch(pathname, body, options = {}) { return this.request('PATCH', pathname, { body, ...options }); }
  del(pathname, options = {}) { return this.request('DELETE', pathname, { body: {}, ...options }); }

  async login(login, password, expected = 200) {
    const r = await this.post('/api/auth/login', { login, password }, { expected });
    if (r.data?.csrfToken) {
      this.csrf = r.data.csrfToken;
      this.user = r.data.user;
    }
    return r;
  }

  async changePassword(currentPassword, newPassword, expected = 200) {
    const r = await this.post('/api/auth/change-password', { currentPassword, newPassword }, { expected });
    if (r.data?.csrfToken) {
      this.csrf = r.data.csrfToken;
      this.user = r.data.user;
    }
    return r;
  }

  async upload(pathname, filename, mime, buffer, expected = 201) {
    return this.request('POST', pathname, {
      rawBody: buffer,
      headers: { 'content-type': mime, 'x-file-name': encodeURIComponent(filename) },
      expected,
    });
  }
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makePng() {
  const width = 3;
  const height = 2;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.from([
    0, 37, 99, 235, 255, 255, 255, 37, 99, 235,
    0, 109, 93, 252, 16, 185, 129, 251, 191, 36,
  ]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function todayLocal() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function createUnit(actor, name, type, parentId = null) {
  const r = await actor.post('/api/units', { name, type, parent_id: parentId }, { expected: 201 });
  return r.data.item;
}

async function createAndLoginUser(admin, actor, def, { pass = EMP_PASS } = {}) {
  const r = await actor.post('/api/users', def, { expected: 201 });
  assert.ok(r.data.temporaryPassword, 'Должен быть выдан временный пароль');
  const client = new Client(def.login);
  const login = await client.login(def.login, r.data.temporaryPassword, 200);
  assert.equal(login.data.mustChangePassword, true, 'Новый пользователь обязан сменить временный пароль');
  // До смены пароля остальные API закрыты.
  await client.get('/api/nav', { expected: 403 });
  await client.changePassword(r.data.temporaryPassword, pass, 200);
  return { client, temp: r.data.temporaryPassword, user: login.data.user };
}

test('КорпВики: полный сценарий API, прав и безопасности', async (t) => {
  await t.test('health, статика и базовые заголовки безопасности', async () => {
    const health = await fetch(`${BASE}/healthz`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).status, 'ok');
    const index = await fetch(`${BASE}/`);
    assert.equal(index.status, 200);
    const html = await index.text();
    assert.match(html, /<div id="app-shell"/);
    assert.match(html, /\/js\/app\.js/);
    assert.match(index.headers.get('content-security-policy') || '', /default-src 'self'/);
    assert.match(index.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
    assert.equal(index.headers.get('x-frame-options'), 'DENY');
    assert.equal(index.headers.get('x-content-type-options'), 'nosniff');
    const js = await fetch(`${BASE}/js/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type') || '', /javascript/);
    const spa = await fetch(`${BASE}/some/spa/client/route`);
    assert.equal(spa.status, 200);
    assert.match(await spa.text(), /<div id="app-shell"/);
    const missingAsset = await fetch(`${BASE}/js/not-found.js`);
    assert.equal(missingAsset.status, 404);
    const nav = await fetch(`${BASE}/api/nav`);
    assert.equal(nav.status, 401);
    assert.equal((await nav.json()).error.code, 'AUTH_REQUIRED');
    const nope = await fetch(`${BASE}/api/does-not-exist`);
    assert.equal(nope.status, 404);
  });

  await t.test('аутентификация, CSRF, политика паролей администратора', async () => {
    const anon = new Client('anon');
    await anon.post('/api/auth/login', { login: 'nobody', password: 'wrong-password' }, { expected: 401 });
    const admin = new Client('admin');
    state.admin = admin;
    const login = await admin.login(ADMIN_LOGIN, ADMIN_PASS, 200);
    assert.equal(login.data.user.role, 'admin');
    assert.equal(login.data.mustChangePassword, false);
    state.adminUser = login.data.user;
    const me = await admin.get('/api/auth/me', { expected: 200 });
    assert.equal(me.data.user.login, ADMIN_LOGIN);
    assert.equal(me.data.security.role_label, 'Администратор');
    assert.ok(me.data.security.password_requirements.minLength >= 14);
    // CSRF без токена
    const noCsrf = await fetch(`${BASE}/api/units`, {
      method: 'POST',
      headers: { cookie: admin.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Без CSRF', type: 'division' }),
    });
    assert.equal(noCsrf.status, 403);
    assert.equal((await noCsrf.json()).error.code, 'CSRF_INVALID');
    // Слишком короткий пароль администратора отклоняется.
    await admin.post('/api/auth/change-password', { currentPassword: ADMIN_PASS, newPassword: 'short' }, { expected: 400 });
    // Слабый пароль нового пользователя отклоняется.
    const weakUser = await admin.post('/api/users', { full_name: 'Слабый Пароль', login: 'weak.user', role: 'employee', unit_id: null, password: 'password' }, { expected: 400 });
    assert.ok(weakUser.data.error);
    // ИИ-помощник по умолчанию отключён и не отправляет данные.
    const aiStatus = await admin.get('/api/ai/status', { expected: 200 });
    assert.equal(aiStatus.data.enabled, false);
    await admin.post('/api/ai/assist', { action: 'check', title: 'Тест', content: 'Достаточно длинный текст для проверки.' }, { expected: 503 });
  });

  await t.test('иерархия подразделений и пользователи: ADMIN, руководители, сотрудники', async () => {
    const admin = state.admin;
    state.u1 = await createUnit(admin, 'Департамент разработки', 'department');
    state.u2 = await createUnit(admin, 'Направление платформ', 'direction', state.u1.id);
    state.u3 = await createUnit(admin, 'Отдел разработки', 'division', state.u2.id);
    state.u4 = await createUnit(admin, 'Отдел аналитики', 'division', state.u2.id);
    state.u5 = await createUnit(admin, 'Отдел тестирования', 'division', state.u2.id);
    assert.deepEqual(state.u3.breadcrumbs.map((b) => b.name), ['Департамент разработки', 'Направление платформ', 'Отдел разработки']);

    const managerDefs = [
      ['head.dept', 'Пётр Верхний', 'Директор департамента', state.u1],
      ['head.dir', 'Мария Направленная', 'Руководитель направления', state.u2],
      ['head.dev', 'Олег Разработчиков', 'Руководитель отдела разработки', state.u3],
      ['head.other', 'Ирина Аналитикова', 'Руководитель отдела аналитики', state.u4],
    ];
    state.heads = {};
    for (const [login, name, title, unit] of managerDefs) {
      const r = await createAndLoginUser(admin, admin, { login, full_name: name, title, role: 'manager', unit_id: unit.id }, { pass: MANAGER_PASS });
      state.heads[login] = r.client;
      assert.equal(r.client.user.role, 'manager');
      assert.equal(r.client.user.unit_id, unit.id);
    }
    // В подразделении не может быть двух руководителей.
    const duplicateHead = await admin.post('/api/users', { login: 'head.dup', full_name: 'Второй Руководитель', role: 'manager', unit_id: state.u1.id }, { expected: 409 });
    assert.equal(duplicateHead.data.error.code, 'UNIT_HAS_HEAD');

    // Руководитель создаёт сотрудников только в своём подразделении.
    const devHead = state.heads['head.dev'];
    state.devOne = (await createAndLoginUser(admin, devHead, { login: 'dev.one', full_name: 'Анна Разработчица', title: 'Инженер-программист', role: 'employee', unit_id: state.u3.id }, { pass: EMP_PASS })).client;
    state.devTwo = (await createAndLoginUser(admin, devHead, { login: 'dev.two', full_name: 'Иван Разработчик', title: 'Инженер-программист', role: 'employee', unit_id: state.u3.id }, { pass: EMP_PASS })).client;
    const otherHead = state.heads['head.other'];
    state.ana = (await createAndLoginUser(admin, otherHead, { login: 'ana.emp', full_name: 'Алиса Аналитикова', title: 'Аналитик', role: 'employee', unit_id: state.u4.id }, { pass: EMP_PASS })).client;
    await devHead.post('/api/users', { login: 'outsider', full_name: 'Чужой Сотрудник', role: 'employee', unit_id: state.u4.id }, { expected: 403 });
    await devHead.post('/api/users', { login: 'evil.admin', full_name: 'Почти Админ', role: 'admin', unit_id: state.u3.id }, { expected: 400 });

    // Руководитель направления создаёт руководителя подчинённого подразделения без руководителя.
    const dirHead = state.heads['head.dir'];
    const qa = await createAndLoginUser(admin, dirHead, { login: 'qa.head', full_name: 'Кирилл Тестировщиков', title: 'Руководитель отдела тестирования', role: 'manager', unit_id: state.u5.id }, { pass: MANAGER_PASS });
    state.qaHead = qa.client;
    assert.equal(state.qaHead.user.role, 'manager');
    const units = await admin.get('/api/units', { expected: 200 });
    assert.equal(units.data.items.find((u) => u.id === state.u5.id).head_user_id, state.qaHead.user.id);
    assert.ok(units.data.items.find((u) => u.id === state.u5.id).head.full_name === 'Кирилл Тестировщиков');
    // Чужой руководитель не может создавать пользователей в другом направлении.
    await devHead.post('/api/users', { login: 'qa.evil', full_name: 'Чужой Руководитель', role: 'manager', unit_id: state.u5.id }, { expected: 403 });

    // Список пользователей ограничен зоной руководителя.
    const scoped = await devHead.get('/api/users', { expected: 200 });
    const logins = scoped.data.items.map((u) => u.login);
    assert.ok(logins.includes('dev.one') && logins.includes('dev.two'));
    assert.ok(!logins.includes('head.dept') && !logins.includes('ana.emp') && !logins.includes(ADMIN_LOGIN));
    assert.ok(scoped.data.items.every((u) => u.role !== 'admin'));
    const allUsers = await admin.get('/api/users', { expected: 200 });
    assert.equal(allUsers.data.items.length, 9); // admin + 5 руководителей + 3 сотрудника
    assert.ok(allUsers.data.items.some((u) => u.login === 'qa.head' && u.headed_unit_name === 'Отдел тестирования'));
  });

  await t.test('структура: переименование в рамках отдела, запрет чужих изменений и циклов', async () => {
    const admin = state.admin;
    const devHead = state.heads['head.dev'];
    const renamed = await devHead.patch(`/api/units/${state.u3.id}`, { name: 'Отдел разработки и платформ', description: 'Новое описание отдела.' }, { expected: 200 });
    assert.equal(renamed.data.item.name, 'Отдел разработки и платформ');
    state.u3Name = renamed.data.item.name;
    await devHead.patch(`/api/units/${state.u3.id}`, { parent_id: state.u1.id }, { expected: 403 });
    await devHead.patch(`/api/units/${state.u4.id}`, { name: 'Захват отдела' }, { expected: 403 });
    await devHead.post('/api/units', { name: 'Незаконный отдел', type: 'division', parent_id: state.u3.id }, { expected: 403 });
    const cycle = await admin.patch(`/api/units/${state.u2.id}`, { parent_id: state.u3.id }, { expected: 400 });
    assert.equal(cycle.data.error.code, 'CYCLE');
    // Руководитель вышестоящего подразделения может переименовать вложенное.
    const dirRename = await state.heads['head.dir'].patch(`/api/units/${state.u4.id}`, { description: 'Аналитика и отчётность.' }, { expected: 200 });
    assert.equal(dirRename.data.item.description, 'Аналитика и отчётность.');
    // Удаление непустого подразделения запрещено; пустое — удаляется.
    const temp = await createUnit(admin, 'Временный отдел', 'sector', state.u5.id);
    await admin.del(`/api/units/${temp.id}`, { expected: 200 });
    const notEmpty = await admin.del(`/api/units/${state.u4.id}`, { expected: 409 });
    assert.equal(notEmpty.data.error.code, 'UNIT_NOT_EMPTY');
    const nav = await admin.get('/api/nav', { expected: 200 });
    const u1 = nav.data.units.find((u) => u.id === state.u1.id);
    assert.equal(u1.children_count, 1);
    assert.ok(nav.data.units.some((u) => u.name === 'Отдел разработки и платформ'));
  });

  await t.test('статьи: черновик, вложения, модерация, публикация и уведомления', async () => {
    const devOne = state.devOne;
    const devTwo = state.devTwo;
    const devHead = state.heads['head.dev'];
    const dirHead = state.heads['head.dir'];
    const admin = state.admin;
    const articleBody = '## Введение\n\nЭто **подробная инструкция** по работе с внутренним сервисом.\n\n> [!NOTE]\n> Проверьте доступы перед началом.\n\n| Шаг | Действие |\n|---|---|\n| 1 | Открыть портал |\n| 2 | Заполнить заявку |\n\n- [x] Черновик готов\n- [ ] Согласовано руководителем';
    await devOne.post('/api/articles', { unit_id: state.u4.id, title: 'Чужая статья', summary: 'Нельзя', content: articleBody, tags: [] }, { expected: 403 });
    const created = await devOne.post('/api/articles', { unit_id: state.u3.id, title: 'Инструкция по работе с порталом', summary: 'Пошаговая инструкция для новых сотрудников', content: articleBody, tags: 'инструкция, портал, онбординг', read_policy: { level: 'all' }, export_policy: { level: 'unit' }, files_policy: { level: 'unit' } }, { expected: 201 });
    state.art1 = created.data.article.id;
    assert.equal(created.data.article.status, 'draft');
    assert.equal(created.data.article.author_id, devOne.user.id);
    assert.equal(created.data.permissions.can_edit, true);
    // Черновик не виден другим сотрудникам и вышестоящему руководителю, но виден непосредственному проверяющему.
    await state.ana.get(`/api/articles/${state.art1}`, { expected: 404 });
    await devTwo.get(`/api/articles/${state.art1}`, { expected: 404 });
    await dirHead.get(`/api/articles/${state.art1}`, { expected: 404 });
    await devHead.get(`/api/articles/${state.art1}`, { expected: 200 });
    // Загрузка вложений: опасный тип запрещён, PNG и текстовый файл принимаются.
    await devOne.upload(`/api/articles/${state.art1}/attachments`, 'virus.exe', 'application/octet-stream', Buffer.from('MZ fake'), 415);
    const png = await devOne.upload(`/api/articles/${state.art1}/attachments`, 'Схема процесса.png', 'image/png', makePng(), 201);
    state.attPng = png.data.attachment.id;
    const txt = await devOne.upload(`/api/articles/${state.art1}/attachments`, 'Памятка.txt', 'text/plain', Buffer.from('Памятка по работе с порталом.', 'utf8'), 201);
    state.attTxt = txt.data.attachment.id;
    const withImage = `${articleBody}\n\n![Схема процесса](/api/attachments/${state.attPng})\n\nДополнительно: [Памятка](/api/attachments/${state.attTxt}).\n\n<script>alert("xss")</script>\n\n[опасная ссылка](javascript:alert(1))`;
    const updated = await devOne.patch(`/api/articles/${state.art1}`, { content: withImage }, { expected: 200 });
    assert.equal(updated.data.article.attachments.length, 2);
    assert.equal(updated.data.permissions.can_manage_attachments, true);
    // Отправка на модерацию
    const submitted = await devOne.post(`/api/articles/${state.art1}/submit`, {}, { expected: 200 });
    assert.equal(submitted.data.status, 'pending');
    await devOne.patch(`/api/articles/${state.art1}`, { title: 'Нельзя менять на модерации' }, { expected: 409 });
    const modDevHead = await devHead.get('/api/moderation', { expected: 200 });
    assert.ok(modDevHead.data.pending_articles.some((a) => a.id === state.art1));
    const modDir = await dirHead.get('/api/moderation', { expected: 200 });
    assert.ok(!modDir.data.pending_articles.some((a) => a.id === state.art1));
    // Чужой руководитель не видит статью на модерации — сервер отвечает 404, не раскрывая её существование.
    await dirHead.post(`/api/articles/${state.art1}/approve`, { comment: 'Не мой сотрудник' }, { expected: 404 });
    const approved = await devHead.post(`/api/articles/${state.art1}/approve`, { comment: 'Отличная инструкция, публикуем.' }, { expected: 200 });
    assert.equal(approved.data.status, 'published');
    assert.ok(approved.data.notified >= 1);
    const publishedDetail = await devOne.get(`/api/articles/${state.art1}`, { expected: 200 });
    assert.equal(publishedDetail.data.article.status, 'published');
    assert.equal(publishedDetail.data.article.current_version, 1);
    assert.equal(publishedDetail.data.article.reviewer.full_name, 'Олег Разработчиков');
    // Уведомления и агрегированные значки по иерархии
    const navTwo = await devTwo.get('/api/nav', { expected: 200 });
    const findUnread = (nav, id) => nav.data.units.find((u) => u.id === id).unread;
    assert.ok(findUnread(navTwo, state.u3.id) >= 1, 'У коллеги должен быть значок непрочитанной статьи в отделе');
    assert.ok(findUnread(navTwo, state.u2.id) >= 1, 'Родительское направление агрегирует непрочитанные');
    assert.ok(findUnread(navTwo, state.u1.id) >= 1, 'Департамент агрегирует непрочитанные');
    const notes = await devTwo.get('/api/notifications', { expected: 200 });
    assert.ok(notes.data.items.some((n) => n.article_id === state.art1 && !n.read_at));
    const read = await devTwo.post(`/api/articles/${state.art1}/read`, {}, { expected: 200 });
    assert.equal(read.data.marked, true);
    const navTwoAfter = await devTwo.get('/api/nav', { expected: 200 });
    assert.equal(findUnread(navTwoAfter, state.u3.id), 0);
    // Автор не получает уведомление о собственной публикации.
    const notesAuthor = await devOne.get('/api/notifications', { expected: 200 });
    assert.ok(!notesAuthor.data.items.some((n) => n.article_id === state.art1));
    // Политики доступа: читать может чужой сотрудник, но PDF и вложения — нет.
    const foreignRead = await state.ana.get(`/api/articles/${state.art1}`, { expected: 200 });
    assert.equal(foreignRead.data.permissions.can_export, false);
    assert.equal(foreignRead.data.permissions.can_download_files, false);
    assert.ok(foreignRead.data.article.attachments.every((a) => a.can_download === false));
    await state.ana.get(`/api/articles/${state.art1}/export.pdf`, { expected: 403 });
    await state.ana.get(`/api/attachments/${state.attPng}?download=1`, { expected: 403 });
    // Свои сотрудники и руководство подразделения могут выгрузить PDF и скачать вложения.
    const pdf = await devTwo.get(`/api/articles/${state.art1}/export.pdf`, { expected: 200 });
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.ok(pdf.binary.length > 30000);
    assert.equal(pdf.binary.subarray(0, 5).toString(), '%PDF-');
    const inline = await devTwo.get(`/api/attachments/${state.attPng}`, { expected: 200 });
    assert.equal(inline.headers.get('content-type'), 'image/png');
    assert.match(inline.headers.get('content-disposition') || '', /^inline;/);
    const download = await devTwo.get(`/api/attachments/${state.attTxt}?download=1`, { expected: 200 });
    assert.match(download.headers.get('content-disposition') || '', /^attachment;/);
    assert.equal(download.binary.toString('utf8'), 'Памятка по работе с порталом.');
    // Автор меняет доступ опубликованной статьи напрямую, без новой версии.
    const changeAccess = await devOne.patch(`/api/articles/${state.art1}`, { files_policy: { level: 'author' } }, { expected: 200 });
    assert.equal(changeAccess.data.article.current_version, 1);
    assert.equal(changeAccess.data.permissions.can_download_files, true);
    assert.equal((await devTwo.get(`/api/articles/${state.art1}`, { expected: 200 })).data.permissions.can_download_files, false);
    await devTwo.get(`/api/attachments/${state.attPng}?download=1`, { expected: 403 });
    // Чужой сотрудник не может менять доступ.
    await devTwo.patch(`/api/articles/${state.art1}`, { files_policy: { level: 'all' } }, { expected: 403 });
    // Некорректная custom-политика отклоняется.
    await devOne.patch(`/api/articles/${state.art1}`, { files_policy: { level: 'custom', unit_ids: [], user_ids: [] } }, { expected: 400 });
    await devOne.patch(`/api/articles/${state.art1}`, { files_policy: { level: 'unit' } }, { expected: 200 });
    // Экспорт PDF из другой роли и руководителем подразделения.
    const pdfByHead = await devHead.get(`/api/articles/${state.art1}/export.pdf`, { expected: 200 });
    assert.equal(pdfByHead.binary.subarray(0, 5).toString(), '%PDF-');
    const pdfByAdmin = await admin.get(`/api/articles/${state.art1}/export.pdf`, { expected: 200 });
    assert.ok(pdfByAdmin.binary.length > 30000);
  });

  await t.test('предложения изменений опубликованной статьи и история версий', async () => {
    const devOne = state.devOne;
    const devHead = state.heads['head.dev'];
    await devOne.patch(`/api/articles/${state.art1}`, { title: 'Попытка прямой правки' }, { expected: 409 });
    const current = await devOne.get(`/api/articles/${state.art1}`, { expected: 200 });
    const oldContent = current.data.article.content;
    const proposedContent = `${oldContent}\n\n## Что делать после публикации\n\nЕсли появились уточнения, отправьте предложение изменения руководителю.`;
    const prop = await devOne.post(`/api/articles/${state.art1}/proposals`, { title: current.data.article.title, summary: current.data.article.summary, content: proposedContent, tags: current.data.article.tags, comment: 'Добавил раздел про изменения после публикации.' }, { expected: 201 });
    state.prop1 = prop.data.proposal.id;
    const afterProposal = await devOne.get(`/api/articles/${state.art1}`, { expected: 200 });
    assert.equal(afterProposal.data.article.content, oldContent, 'До одобрения опубликованный текст не меняется');
    assert.equal(afterProposal.data.article.current_version, 1);
    assert.equal(afterProposal.data.article.proposal.id, state.prop1);
    assert.equal(afterProposal.data.permissions.can_propose_edit, true);
    assert.equal(afterProposal.data.permissions.can_edit, false);
    const mod = await devHead.get('/api/moderation', { expected: 200 });
    assert.ok(mod.data.pending_proposals.some((p) => p.id === state.prop1 && p.article_id === state.art1));
    await state.ana.post(`/api/proposals/${state.prop1}/approve`, { comment: 'Чужой' }, { expected: 403 });
    const approvedProp = await devHead.post(`/api/proposals/${state.prop1}/approve`, { comment: 'Принято.' }, { expected: 200 });
    assert.equal(approvedProp.data.article.current_version, 2);
    assert.ok(approvedProp.data.article.content.includes('Что делать после публикации'));
    assert.equal(approvedProp.data.article.proposal, null);
    const revisions = await devOne.get(`/api/articles/${state.art1}/revisions`, { expected: 200 });
    assert.equal(revisions.data.items.length, 2);
    assert.equal(revisions.data.items[0].revision_number, 2);
    assert.equal(revisions.data.items[0].is_current, true);
    assert.ok(revisions.data.items[1].content.includes('## Введение'));
    // Второе предложение отклоняем: комментарий обязателен, версия не меняется.
    const prop2 = await devOne.post(`/api/articles/${state.art1}/proposals`, { content: `${approvedProp.data.article.content}\n\nНеудачная правка.`, comment: 'Ещё одна правка' }, { expected: 201 });
    await devHead.post(`/api/proposals/${prop2.data.proposal.id}/reject`, { comment: '' }, { expected: 400 });
    const rejectedProp = await devHead.post(`/api/proposals/${prop2.data.proposal.id}/reject`, { comment: 'Эта правка не нужна.' }, { expected: 200 });
    assert.equal(rejectedProp.data.article.current_version, 2);
    assert.ok(rejectedProp.data.article.content.includes('Что делать после публикации'));
    assert.equal(rejectedProp.data.article.proposal, null);
    const history = await devOne.get(`/api/articles/${state.art1}/proposals`, { expected: 200 });
    assert.ok(history.data.items.some((p) => p.status === 'approved'));
    assert.ok(history.data.items.some((p) => p.status === 'rejected' && p.review_comment === 'Эта правка не нужна.'));
  });

  await t.test('отклонение статьи с комментарием, повторная отправка и публикация', async () => {
    const devTwo = state.devTwo;
    const devHead = state.heads['head.dev'];
    const created = await devTwo.post('/api/articles', { unit_id: state.u3.id, title: 'Черновик для проверки', summary: 'Проверка отклонения', content: '## Раздел\n\nДостаточно длинный текст для публикации.', tags: ['проверка'] }, { expected: 201 });
    state.artReject = created.data.article.id;
    await devTwo.post(`/api/articles/${state.artReject}/submit`, {}, { expected: 200 });
    await devHead.post(`/api/articles/${state.artReject}/reject`, { comment: '' }, { expected: 400 });
    const rejected = await devHead.post(`/api/articles/${state.artReject}/reject`, { comment: 'Добавьте пример использования и уточните шаги.' }, { expected: 200 });
    assert.equal(rejected.data.article.status, 'rejected');
    assert.equal(rejected.data.article.review_comment, 'Добавьте пример использования и уточните шаги.');
    const authorView = await devTwo.get(`/api/articles/${state.artReject}`, { expected: 200 });
    assert.equal(authorView.data.permissions.can_edit, true);
    assert.equal(authorView.data.permissions.can_submit, true);
    await devTwo.patch(`/api/articles/${state.artReject}`, { content: '## Раздел\n\nДостаточно длинный текст для публикации.\n\n### Пример\n\nОткрыть портал и выбрать нужный сервис.' }, { expected: 200 });
    const resubmitted = await devTwo.post(`/api/articles/${state.artReject}/submit`, {}, { expected: 200 });
    assert.equal(resubmitted.data.status, 'pending');
    const approved = await devHead.post(`/api/articles/${state.artReject}/approve`, { comment: 'Теперь достаточно.' }, { expected: 200 });
    assert.equal(approved.data.status, 'published');
  });

  await t.test('иерархическая модерация: вышестоящий руководитель проверяет руководителей подчинённых подразделений', async () => {
    const dirHead = state.heads['head.dir'];
    const deptHead = state.heads['head.dept'];
    const qaHead = state.qaHead;
    // Руководитель верхнего уровня не имеет проверяющего: его статья публикуется сразу.
    const deptArticle = await deptHead.post('/api/articles', { unit_id: state.u1.id, title: 'Стратегия департамента разработки', summary: 'Ключевые направления развития департамента', content: '## Цели\n\nРазвивать внутренние платформы, повышать надёжность сервисов и делиться знаниями внутри команд. Материал руководителя верхнего уровня публикуется без предварительной проверки.', tags: ['стратегия'] }, { expected: 201 });
    state.artDept = deptArticle.data.article.id;
    const autoPublished = await deptHead.post(`/api/articles/${state.artDept}/submit`, {}, { expected: 200 });
    assert.equal(autoPublished.data.status, 'published');
    assert.equal(autoPublished.data.article.reviewer, null);
    // Статья руководителя направления: проверяет руководитель департамента.
    const dirArticle = await dirHead.post('/api/articles', { unit_id: state.u2.id, title: 'Регламент работы направления платформ', summary: 'Как устроено взаимодействие внутри направления', content: '## Порядок\n\nМатериалы руководителей отделов проверяет руководитель направления. Материалы руководителя направления проверяет руководитель департамента.', tags: ['регламент', 'направление'] }, { expected: 201 });
    state.artDir = dirArticle.data.article.id;
    await dirHead.post(`/api/articles/${state.artDir}/submit`, {}, { expected: 200 });
    await dirHead.post(`/api/articles/${state.artDir}/approve`, { comment: 'Самоодобрение невозможно' }, { expected: 403 });
    const deptMod = await deptHead.get('/api/moderation', { expected: 200 });
    assert.ok(deptMod.data.pending_articles.some((a) => a.id === state.artDir));
    const dirMod = await dirHead.get('/api/moderation', { expected: 200 });
    assert.ok(!dirMod.data.pending_articles.some((a) => a.id === state.artDir));
    const approvedDir = await deptHead.post(`/api/articles/${state.artDir}/approve`, { comment: 'Согласовано.' }, { expected: 200 });
    assert.equal(approvedDir.data.status, 'published');
    assert.equal(approvedDir.data.article.reviewer.id, deptHead.user.id);
    // Статья руководителя отдела тестирования: проверяет руководитель направления.
    const qaArticle = await qaHead.post('/api/articles', { unit_id: state.u5.id, title: 'Стандарт тестирования релизов', summary: 'Минимальные проверки перед релизом', content: '## Проверки\n\nПеред релизом команда проводит регрессионное тестирование и проверяет критические сценарии.', tags: ['тестирование', 'релиз'] }, { expected: 201 });
    state.artQa = qaArticle.data.article.id;
    await qaHead.post(`/api/articles/${state.artQa}/submit`, {}, { expected: 200 });
    const dirMod2 = await dirHead.get('/api/moderation', { expected: 200 });
    assert.ok(dirMod2.data.pending_articles.some((a) => a.id === state.artQa));
    const deptMod2 = await deptHead.get('/api/moderation', { expected: 200 });
    assert.ok(!deptMod2.data.pending_articles.some((a) => a.id === state.artQa), 'Департамент не должен подменять непосредственного проверяющего');
    const approvedQa = await dirHead.post(`/api/articles/${state.artQa}/approve`, { comment: 'Хороший стандарт.' }, { expected: 200 });
    assert.equal(approvedQa.data.status, 'published');
    assert.equal(approvedQa.data.article.reviewer.id, dirHead.user.id);
  });

  await t.test('чтение и «прочитать всё»: агрегированные счётчики и сброс по подразделению', async () => {
    const admin = state.admin;
    const devTwo = state.devTwo;
    const otherHead = state.heads['head.other'];
    const ana = state.ana;
    // Сбрасываем прежние уведомления, чтобы проверить агрегацию на чистом состоянии.
    await devTwo.post('/api/notifications/read-all', {}, { expected: 200 });
    const otherArticle = await ana.post('/api/articles', { unit_id: state.u4.id, title: 'Обзор инструментов аналитики', summary: 'Короткий обзор отчётных инструментов', content: '## Инструменты\n\nДля анализа используются корпоративное хранилище и дашборды. Перед построением отчёта проверьте методику расчёта показателей.', tags: ['аналитика', 'дашборд'] }, { expected: 201 });
    state.artOther = otherArticle.data.article.id;
    await ana.post(`/api/articles/${state.artOther}/submit`, {}, { expected: 200 });
    await otherHead.post(`/api/articles/${state.artOther}/approve`, { comment: 'Публикуем.' }, { expected: 200 });
    const nav = await devTwo.get('/api/nav', { expected: 200 });
    const unread = (id) => nav.data.units.find((u) => u.id === id).unread;
    assert.equal(unread(state.u4.id), 1);
    assert.equal(unread(state.u2.id), 1);
    assert.ok(unread(state.u1.id) >= 1);
    const allUnit = await devTwo.post('/api/notifications/read-all', { unit_id: state.u4.id }, { expected: 200 });
    assert.equal(allUnit.data.marked, 1);
    const navAfter = await devTwo.get('/api/nav', { expected: 200 });
    assert.equal(navAfter.data.units.find((u) => u.id === state.u4.id).unread, 0);
    assert.equal(navAfter.data.units.find((u) => u.id === state.u2.id).unread, 0);
    const adminNav = await admin.get('/api/nav', { expected: 200 });
    assert.ok(adminNav.data.unread_total > 0);
    const readAll = await admin.post('/api/notifications/read-all', {}, { expected: 200 });
    assert.ok(readAll.data.marked >= 1);
    const adminNav2 = await admin.get('/api/nav', { expected: 200 });
    assert.equal(adminNav2.data.unread_total, 0);
    const noUnread = await admin.get('/api/notifications', { expected: 200 });
    assert.equal(noUnread.data.unread, 0);
  });

  await t.test('настройки видимости: custom-политика, отказ в доступе и восстановление', async () => {
    const devOne = state.devOne;
    const created = await devOne.post('/api/articles', { unit_id: state.u3.id, title: 'Закрытая методика оценки', summary: 'Доступна только выбранному подразделению', content: '## Методика\n\nПодробное описание закрытой методики, доступной только выбранному подразделению. Здесь достаточно текста для проверки.', tags: ['методика'], read_policy: { level: 'custom', unit_ids: [state.u4.id], user_ids: [] }, export_policy: { level: 'author' }, files_policy: { level: 'author' } }, { expected: 201 });
    state.artScoped = created.data.article.id;
    await devOne.post(`/api/articles/${state.artScoped}/submit`, {}, { expected: 200 });
    await state.heads['head.dev'].post(`/api/articles/${state.artScoped}/approve`, { comment: 'Ок.' }, { expected: 200 });
    // Руководитель собственного отдела не входит в custom-список и не видит статью после публикации.
    await state.heads['head.dev'].get(`/api/articles/${state.artScoped}`, { expected: 404 });
    await state.devTwo.get(`/api/articles/${state.artScoped}`, { expected: 404 });
    const allowed = await state.ana.get(`/api/articles/${state.artScoped}`, { expected: 200 });
    assert.equal(allowed.data.permissions.can_export, false);
    assert.equal(allowed.data.permissions.can_download_files, false);
    await state.ana.get(`/api/articles/${state.artScoped}/export.pdf`, { expected: 403 });
    // Автор и администратор видят всегда.
    await devOne.get(`/api/articles/${state.artScoped}`, { expected: 200 });
    const admin = state.admin;
    await admin.get(`/api/articles/${state.artScoped}`, { expected: 200 });
    // Автор расширяет доступ для чтения на всё подразделение.
    const expanded = await devOne.patch(`/api/articles/${state.artScoped}`, { read_policy: { level: 'unit' } }, { expected: 200 });
    assert.equal(expanded.data.article.policies.read.level, 'unit');
    await state.devTwo.get(`/api/articles/${state.artScoped}`, { expected: 200 });
    await state.ana.get(`/api/articles/${state.artScoped}`, { expected: 404 });
  });

  await t.test('отчёты, CSV и ограничения области отчётности', async () => {
    const admin = state.admin;
    const dirHead = state.heads['head.dir'];
    const devHead = state.heads['head.dev'];
    const totalPublished = 7; // artDept, art1, artReject, artDir, artQa, artOther, artScoped
    const report = await admin.get('/api/reports?group_by=users', { expected: 200 });
    assert.ok(report.data.totals.published >= totalPublished, 'Должны учитываться все новые публикации');
    assert.equal(report.data.totals.pending, 0);
    assert.equal(report.data.totals.rejected, 0);
    const byName = new Map(report.data.rows.map((r) => [r.name, r]));
    assert.ok(byName.get('Анна Разработчица').published >= 2);
    const unitsReport = await admin.get('/api/reports?group_by=units', { expected: 200 });
    const u1row = unitsReport.data.rows.find((r) => r.id === state.u1.id);
    assert.ok(u1row.subtree_published >= totalPublished);
    assert.ok(u1row.direct_published >= 1);
    assert.ok(unitsReport.data.rows.find((r) => r.id === state.u3.id).subtree_published >= 3);
    // Отчёт руководителя ограничен его ветвью.
    const scoped = await dirHead.get('/api/reports?group_by=units', { expected: 200 });
    const scopeIds = new Set(scoped.data.scope_units.map((u) => u.id));
    assert.ok(scopeIds.has(state.u2.id) && scopeIds.has(state.u3.id) && scopeIds.has(state.u4.id) && scopeIds.has(state.u5.id));
    assert.ok(!scopeIds.has(state.u1.id));
    assert.ok(scoped.data.rows.every((r) => scopeIds.has(r.id)));
    assert.ok(scoped.data.totals.published < report.data.totals.published);
    await dirHead.get(`/api/reports?group_by=units&unit_id=${state.u1.id}`, { expected: 403 });
    const narrowed = await dirHead.get(`/api/reports?group_by=units&unit_id=${state.u3.id}`, { expected: 200 });
    assert.ok(narrowed.data.rows.every((r) => r.id === state.u3.id));
    await devHead.get(`/api/reports?group_by=users&unit_id=${state.u2.id}`, { expected: 403 });
    await state.ana.get('/api/reports', { expected: 403 });
    // Период и валидация дат.
    const today = todayLocal();
    const dated = await admin.get(`/api/reports?group_by=users&from=${today}&to=${today}`, { expected: 200 });
    assert.ok(dated.data.totals.published >= totalPublished);
    const empty = await admin.get('/api/reports?group_by=users&from=2030-01-01&to=2030-01-31', { expected: 200 });
    assert.equal(empty.data.totals.published, 0);
    await admin.get('/api/reports?group_by=users&from=2026-12-31&to=2026-12-01', { expected: 400 });
    await admin.get('/api/reports?group_by=users&from=not-a-date', { expected: 400 });
    // CSV
    const csv = await admin.get('/api/reports/export.csv?group_by=users', { expected: 200 });
    assert.match(csv.headers.get('content-type') || '', /text\/csv/);
    assert.match(csv.headers.get('content-disposition') || '', /attachment/);
    assert.deepEqual([...csv.binary.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.ok(csv.data.includes('Сотрудник;Подразделение;Опубликовано за период'));
    assert.ok(csv.data.includes('Анна Разработчица'));
    const csvUnits = await dirHead.get('/api/reports/export.csv?group_by=units', { expected: 200 });
    assert.ok(csvUnits.data.includes('Опубликовано (с вложенными)'));
    await state.devTwo.get('/api/reports/export.csv', { expected: 403 });
  });

  await t.test('журнал действий: фильтры, детали и запрет доступа руководителям', async () => {
    const admin = state.admin;
    const audit = await admin.get('/api/audit?limit=200', { expected: 200 });
    const actions = new Set(audit.data.items.map((i) => i.action));
    for (const action of ['auth.login', 'unit.created', 'user.created', 'article.approved', 'article.rejected', 'proposal.approved', 'article.access_changed', 'attachment.uploaded', 'pdf.exported', 'pdf.export_denied', 'attachment.denied']) {
      assert.ok(actions.has(action), `В журнале ожидается действие ${action}`);
    }
    assert.ok(audit.data.items.every((i) => !('password' in i.metadata) && !('token' in i.metadata)));
    const authOnly = await admin.get('/api/audit?category=auth&limit=100', { expected: 200 });
    assert.ok(authOnly.data.items.length > 0);
    assert.ok(authOnly.data.items.every((i) => i.category === 'auth'));
    const warnings = await admin.get('/api/audit?severity=warn&limit=100', { expected: 200 });
    assert.ok(warnings.data.items.every((i) => i.severity === 'warn'));
    const search = await admin.get('/api/audit?q=порталом&limit=100', { expected: 200 });
    assert.ok(search.data.items.some((i) => (i.message || '').includes('порталом')));
    await state.heads['head.dev'].get('/api/audit', { expected: 403 });
    await state.devOne.get('/api/audit', { expected: 403 });
    // опасные строки не ломают поиск
    const quote = await admin.get(`/api/audit?q=${encodeURIComponent("100%_';--")}&limit=10`, { expected: 200 });
    assert.equal(quote.data.items.length, 0);
  });

  await t.test('права руководителей и сотрудников: попытки эскалации отклоняются', async () => {
    const devHead = state.heads['head.dev'];
    const dirHead = state.heads['head.dir'];
    const ana = state.ana;
    const adminId = state.adminUser.id;
    await devHead.patch(`/api/users/${adminId}`, { full_name: 'Взломанный администратор' }, { expected: 403 });
    await devHead.patch(`/api/users/${devHead.user.id}`, { role: 'admin' }, { expected: 403 });
    await devHead.patch(`/api/users/${state.devOne.user.id}`, { role: 'manager' }, { expected: 403 });
    await devHead.patch(`/api/users/${state.ana.user.id}`, { title: 'Чужой профиль' }, { expected: 403 });
    await devHead.post(`/api/users/${adminId}/reset-password`, {}, { expected: 403 });
    await devHead.post(`/api/users/${adminId}/reset-2fa`, {}, { expected: 403 });
    await ana.get('/api/users', { expected: 403 });
    await ana.get('/api/moderation', { expected: 403 });
    await ana.post('/api/units', { name: 'Нельзя', type: 'division' }, { expected: 403 });
    await ana.get('/api/reports', { expected: 403 });
    await ana.patch(`/api/users/${state.devOne.user.id}`, { full_name: 'Нельзя' }, { expected: 403 });
    // Руководитель может менять только своё подразделение и подчинённых.
    const units = await devHead.get('/api/units', { expected: 200 });
    for (const u of units.data.items) {
      const inOwnBranch = u.id === state.u3.id;
      assert.equal(u.can_edit, inOwnBranch, `can_edit для ${u.name} должен быть ${inOwnBranch}`);
    }
    // Руководитель направления не может удалить/создать подразделение или переназначить руководителя.
    await dirHead.post('/api/units', { name: 'Нельзя', type: 'division', parent_id: state.u2.id }, { expected: 403 });
    await dirHead.patch(`/api/units/${state.u2.id}`, { head_user_id: state.devOne.user.id }, { expected: 403 });
    // Сброс пароля подчинённого завершает его старые сессии.
    const reset = await devHead.post(`/api/users/${state.devTwo.user.id}/reset-password`, {}, { expected: 200 });
    assert.ok(reset.data.temporaryPassword.length >= 16);
    await state.devTwo.get('/api/auth/me', { expected: 401 });
    const fresh = new Client('dev.two-new');
    await fresh.login('dev.two', reset.data.temporaryPassword, 200);
    assert.equal((await fresh.get('/api/auth/me', { expected: 200 })).data.mustChangePassword, true);
    await fresh.changePassword(reset.data.temporaryPassword, EMP2_PASS, 200);
    state.devTwo = fresh;
  });

  await t.test('двухфакторная аутентификация: настройка, вход по коду, неверный код, отключение', async () => {
    const deptHead = state.heads['head.dept'];
    const setup = await deptHead.post('/api/auth/2fa/setup', {}, { expected: 200 });
    assert.match(setup.data.secret, /^[A-Z2-7]{16,}$/);
    assert.match(setup.data.otpauthUri, /^otpauth:\/\/totp\//);
    const wrongEnable = await deptHead.post('/api/auth/2fa/enable', { code: '000000' }, { expected: 400 });
    assert.equal(wrongEnable.data.error.code, 'INVALID_2FA_CODE');
    const codeNow = totpCode(setup.data.secret);
    const enabled = await deptHead.post('/api/auth/2fa/enable', { code: codeNow }, { expected: 200 });
    assert.equal(enabled.data.totp_enabled, true);
    assert.equal((await deptHead.get('/api/auth/me', { expected: 200 })).data.user.totp_enabled, true);
    await deptHead.post('/api/auth/logout', {}, { expected: 200 });
    const second = new Client('dept-2fa');
    const step1 = await second.login('head.dept', MANAGER_PASS, 200);
    assert.equal(step1.data.requires2fa, true);
    assert.ok(step1.data.challengeToken);
    assert.equal(step1.data.csrfToken, undefined);
    const good = totpCode(setup.data.secret);
    const badCode = String((Number(good) + 1) % 1000000).padStart(6, '0');
    await second.post('/api/auth/login', { challengeToken: step1.data.challengeToken, totp: badCode }, { expected: 401 });
    const step2 = await second.post('/api/auth/login', { challengeToken: step1.data.challengeToken, totp: good }, { expected: 200 });
    assert.equal(step2.data.user.login, 'head.dept');
    second.csrf = step2.data.csrfToken;
    second.user = step2.data.user;
    await second.get('/api/auth/me', { expected: 200 });
    const disable = await second.post('/api/auth/2fa/disable', { currentPassword: MANAGER_PASS, code: totpCode(setup.data.secret) }, { expected: 200 });
    assert.equal(disable.data.totp_enabled, false);
    state.heads['head.dept'] = second;
  });

  await t.test('защита аккаунта: блокировка после неудачных попыток, слабые пароли и сессии', async () => {
    const admin = state.admin;
    const created = await admin.post('/api/users', { login: 'locked.user', full_name: 'Захар Блокировкин', title: 'Сотрудник', role: 'employee', unit_id: state.u3.id, password: 'Lock!Pass-2026' }, { expected: 201 });
    assert.equal(created.data.must_change_password, true);
    const attacker = new Client('locked-attacker');
    for (let i = 0; i < 5; i += 1) {
      await attacker.post('/api/auth/login', { login: 'locked.user', password: 'Wrong!Pass-2026' }, { expected: 401 });
    }
    const locked = await attacker.post('/api/auth/login', { login: 'locked.user', password: 'Lock!Pass-2026' }, { expected: 423 });
    assert.equal(locked.data.error.code, 'ACCOUNT_LOCKED');
    // Сессионная cookie — HttpOnly и SameSite=Strict.
    const cookieCheck = new Client('cookie-check');
    const loginRes = await cookieCheck.post('/api/auth/login', { login: ADMIN_LOGIN, password: ADMIN_PASS }, { expected: 200 });
    const setCookie = loginRes.headers.get('set-cookie') || '';
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    cookieCheck.cookie = loginRes.headers.get('set-cookie')?.split(';')[0] || '';
    // Выход завершает сессию.
    const temp = new Client('temp-admin');
    await temp.login(ADMIN_LOGIN, ADMIN_PASS, 200);
    await temp.post('/api/auth/logout', {}, { expected: 200 });
    await temp.get('/api/auth/me', { expected: 401 });
  });

  await t.test('статья сотрудника без руководителя не публикуется сама — её проверяет администратор', async () => {
    const admin = state.admin;
    const orphanUnit = await createUnit(admin, 'Изолированная группа', 'team');
    const created = await admin.post('/api/users', { login: 'orphan.emp', full_name: 'Ольга Безруководителева', title: 'Сотрудник', role: 'employee', unit_id: orphanUnit.id, password: EMP_PASS }, { expected: 201 });
    const orphan = new Client('orphan');
    const login = await orphan.login('orphan.emp', EMP_PASS, 200);
    assert.equal(login.data.mustChangePassword, true);
    await orphan.changePassword(EMP_PASS, 'Orphan!Safe-Pass-2026', 200);
    const article = await orphan.post('/api/articles', { unit_id: orphanUnit.id, title: 'Материал без руководителя', summary: 'Проверка очереди администратора', content: '## Текст\n\nДостаточно длинный материал сотрудника подразделения, в котором пока не назначен руководитель.' }, { expected: 201 });
    const submitted = await orphan.post(`/api/articles/${article.data.article.id}/submit`, {}, { expected: 200 });
    assert.equal(submitted.data.status, 'pending', 'Статья сотрудника без проверяющего не должна публиковаться автоматически');
    const queue = await admin.get('/api/moderation', { expected: 200 });
    assert.ok(queue.data.pending_articles.some((a) => a.id === article.data.article.id), 'Администратор должен видеть такую статью в очереди');
    const approved = await admin.post(`/api/articles/${article.data.article.id}/approve`, { comment: 'Проверено администратором.' }, { expected: 200 });
    assert.equal(approved.data.status, 'published');
  });

  await t.test('администратор может создать второго администратора и отключить его', async () => {
    const admin = state.admin;
    const created = await admin.post('/api/users', { login: 'admin.two', full_name: 'Второй Администратор', title: 'Администратор', role: 'admin', unit_id: null }, { expected: 201 });
    assert.equal(created.data.item.role, 'admin');
    assert.equal(created.data.item.unit_id, null);
    assert.ok(created.data.temporaryPassword.length >= 22);
    const updated = await admin.patch(`/api/users/${created.data.item.id}`, { is_active: false }, { expected: 200 });
    assert.equal(updated.data.user.is_active, false);
    const all = await admin.get('/api/users', { expected: 200 });
    assert.ok(all.data.capabilities.create.some((o) => o.role === 'admin' && o.unit_id === null));
  });

  await t.test('метки: глобальные и локальные, сочетание, фильтрация и поиск по меткам', async () => {
    const admin = state.admin;
    const devHead = state.heads['head.dev'];
    const devOne = state.devOne;
    const ana = state.ana;
    // Глобальную метку создаёт только администратор.
    const g1 = await admin.post('/api/tags', { name: 'Критично', description: 'Важные для всей компании материалы' }, { expected: 201 });
    assert.equal(g1.data.item.scope, 'global');
    assert.equal(g1.data.item.unit_id, 0);
    assert.equal(g1.data.item.can_manage, true);
    const g2 = await admin.post('/api/tags', { name: 'Продукт' }, { expected: 201 });
    await devHead.post('/api/tags', { scope: 'global', name: 'Нельзя глобально' }, { expected: 403 });
    await devOne.post('/api/tags', { name: 'Тоже нельзя', unit_id: 0 }, { expected: 403 });
    // Локальные метки: руководитель — для своего подразделения, сотрудник — для своего.
    const l3 = await devHead.post('/api/tags', { name: 'Релиз', unit_id: state.u3.id }, { expected: 201 });
    assert.equal(l3.data.item.scope, 'local');
    assert.equal(l3.data.item.unit_id, state.u3.id);
    assert.equal(l3.data.item.unit_name, state.u3Name);
    const l4 = await ana.post('/api/tags', { name: 'Аналитика отдела', unit_id: state.u4.id }, { expected: 201 });
    assert.equal(l4.data.item.scope, 'local');
    await devHead.post('/api/tags', { name: 'Чужой отдел', unit_id: state.u4.id }, { expected: 403 });
    await ana.post('/api/tags', { name: 'Чужой отдел', unit_id: state.u3.id }, { expected: 403 });
    // Конфликты имён: глобальная и локальная метка не могут дублировать имя.
    await admin.post('/api/tags', { name: 'критично' }, { expected: 409 });
    await admin.post('/api/tags', { name: 'Критично', unit_id: state.u4.id }, { expected: 409 });
    await devHead.post('/api/tags', { name: 'релиз', unit_id: state.u3.id }, { expected: 409 });
    // Сотрудник может создавать локальные метки своего отдела, но не управлять чужими.
    await ana.patch(`/api/tags/${l3.data.item.id}`, { name: 'Захват' }, { expected: 403 });
    await devHead.patch(`/api/tags/${g1.data.item.id}`, { name: 'Захват' }, { expected: 403 });
    await devOne.del(`/api/tags/${l4.data.item.id}`, { expected: 403 });
    // Локальную метку другого отдела нельзя применить к статье.
    const bad = await devOne.post('/api/articles', { unit_id: state.u3.id, title: 'Неверная область метки', summary: 'Проверка', content: '## Текст\n\nДостаточно длинный текст для проверки области действия меток.', tag_ids: [g1.data.item.id, l4.data.item.id] }, { expected: 400 });
    assert.equal(bad.data.error.code, 'TAG_SCOPE_INVALID');
    // Сочетание глобальной и локальной меток в статье отдела разработки.
    const created = await devOne.post('/api/articles', { unit_id: state.u3.id, title: 'Материал с глобальной и локальной метками', summary: 'Проверка сочетания меток', content: '## Раздел\n\nТекст статьи с глобальной меткой и локальной меткой отдела, достаточный для публикации.', tag_ids: [g1.data.item.id, l3.data.item.id] }, { expected: 201 });
    const artA = created.data.article.id;
    assert.deepEqual(created.data.article.tag_ids.sort((a, b) => a - b), [g1.data.item.id, l3.data.item.id].sort((a, b) => a - b));
    assert.ok(created.data.article.tags.includes('Критично') && created.data.article.tags.includes('Релиз'));
    assert.ok(created.data.article.tag_refs.some((t) => t.scope === 'global' && t.name === 'Критично'));
    assert.ok(created.data.article.tag_refs.some((t) => t.scope === 'local' && t.unit_id === state.u3.id && t.name === 'Релиз'));
    await devOne.post(`/api/articles/${artA}/submit`, {}, { expected: 200 });
    await devHead.post(`/api/articles/${artA}/approve`, { comment: 'Метки проставлены верно.' }, { expected: 200 });
    // Вторая статья — в другом отделе, с глобальной и своей локальной меткой.
    const createdB = await ana.post('/api/articles', { unit_id: state.u4.id, title: 'Материал аналитики с метками', summary: 'Вторая статья для фильтра', content: '## Раздел\n\nТекст статьи аналитики с глобальной меткой и локальной меткой отдела, достаточный для публикации.', tag_ids: [g1.data.item.id, l4.data.item.id] }, { expected: 201 });
    const artB = createdB.data.article.id;
    await ana.post(`/api/articles/${artB}/submit`, {}, { expected: 200 });
    await state.heads['head.other'].post(`/api/articles/${artB}/approve`, { comment: 'Опубликовано.' }, { expected: 200 });
    // Фильтрация по нескольким меткам: all требует обе, any — хотя бы одну.
    const allBoth = await admin.get(`/api/articles?tag_ids=${g1.data.item.id},${l3.data.item.id}&tag_mode=all`, { expected: 200 });
    const idsAll = allBoth.data.items.map((a) => a.id);
    assert.ok(idsAll.includes(artA));
    assert.ok(!idsAll.includes(artB));
    const anyBoth = await admin.get(`/api/articles?tag_ids=${g1.data.item.id},${l3.data.item.id}&tag_mode=any`, { expected: 200 });
    const idsAny = anyBoth.data.items.map((a) => a.id);
    assert.ok(idsAny.includes(artA) && idsAny.includes(artB));
    const onlyB = await admin.get(`/api/articles?tag_ids=${l4.data.item.id}&tag_mode=all`, { expected: 200 });
    assert.ok(onlyB.data.items.some((a) => a.id === artB));
    assert.ok(!onlyB.data.items.some((a) => a.id === artA));
    const impossible = await admin.get(`/api/articles?tag_ids=${l3.data.item.id},${l4.data.item.id}&tag_mode=all`, { expected: 200 });
    assert.ok(!impossible.data.items.some((a) => a.id === artA || a.id === artB));
    // Поиск по названию метки и по хэштегу, а также поиск только по меткам.
    const byTagName = await admin.get(`/api/search?q=${encodeURIComponent('Критично')}`, { expected: 200 });
    assert.ok(byTagName.data.items.some((a) => a.id === artA));
    assert.ok(byTagName.data.items.some((a) => a.id === artB));
    const byHash = await admin.get(`/api/search?q=${encodeURIComponent('#Критично')}`, { expected: 200 });
    assert.ok(byHash.data.items.some((a) => a.id === artA));
    const tagOnly = await admin.get(`/api/search?tag_ids=${l3.data.item.id}`, { expected: 200 });
    assert.ok(tagOnly.data.items.some((a) => a.id === artA));
    assert.ok(!tagOnly.data.items.some((a) => a.id === artB));
    const combinedSearch = await admin.get(`/api/search?q=${encodeURIComponent('метками')}&tag_ids=${g1.data.item.id}&tag_mode=all`, { expected: 200 });
    assert.ok(combinedSearch.data.items.some((a) => a.id === artA));
    // Список меток содержит область действия, использование и право управления.
    const tags = await devOne.get('/api/tags', { expected: 200 });
    const rowL3 = tags.data.items.find((t) => t.id === l3.data.item.id);
    const rowL4 = tags.data.items.find((t) => t.id === l4.data.item.id);
    assert.ok(rowL3 && rowL4);
    assert.equal(rowL3.scope, 'local');
    assert.ok(rowL3.usage_count >= 1);
    assert.equal(rowL4.can_manage, false);
    const headTags = await devHead.get('/api/tags', { expected: 200 });
    assert.equal(headTags.data.items.find((t) => t.id === l3.data.item.id).can_manage, true);
    assert.equal(headTags.data.items.find((t) => t.id === g1.data.item.id).can_manage, false);
    // Переименование локальной метки руководителем отражается в статье и поиске.
    const renamed = await devHead.patch(`/api/tags/${l3.data.item.id}`, { name: 'Релизный цикл', description: 'Метки релизного процесса' }, { expected: 200 });
    assert.equal(renamed.data.item.name, 'Релизный цикл');
    const afterRename = await admin.get(`/api/articles/${artA}`, { expected: 200 });
    assert.ok(afterRename.data.article.tags.includes('Релизный цикл'));
    assert.ok(!afterRename.data.article.tags.includes('Релиз'));
    // Предложение изменения может менять набор меток; после одобрения он применяется.
    const g3 = await admin.post('/api/tags', { name: 'Документация' }, { expected: 201 });
    const prop = await devOne.post(`/api/articles/${artA}/proposals`, { content: `${afterRename.data.article.content}\n\n## Дополнение\n\nТекст дополнен вместе с обновлением меток.`, tag_ids: [g1.data.item.id, g3.data.item.id, l3.data.item.id], comment: 'Уточнил метки и дополнил текст.' }, { expected: 201 });
    assert.deepEqual(prop.data.article.proposal.tag_ids.sort((a, b) => a - b), [g1.data.item.id, g3.data.item.id, l3.data.item.id].sort((a, b) => a - b));
    const propApproved = await devHead.post(`/api/proposals/${prop.data.proposal.id}/approve`, { comment: 'Принято.' }, { expected: 200 });
    assert.ok(propApproved.data.article.tags.includes('Документация'));
    assert.equal(propApproved.data.article.tags.length, 3);
    // Удаление глобальной метки администратором снимает её со всех статей.
    const deleted = await admin.del(`/api/tags/${g1.data.item.id}`, { expected: 200 });
    assert.ok(deleted.data.detached >= 2);
    const afterDelete = await admin.get(`/api/articles/${artA}`, { expected: 200 });
    assert.ok(!afterDelete.data.article.tag_ids.includes(g1.data.item.id));
    assert.ok(!afterDelete.data.article.tags.includes('Критично'));
    const noResults = await admin.get(`/api/articles?tag_ids=${g1.data.item.id}`, { expected: 200 });
    assert.equal(noResults.data.total, 0);
    // Локальную метку чужого отдела руководитель удалить не может.
    await devHead.del(`/api/tags/${l4.data.item.id}`, { expected: 403 });
    // Чистим за собой createdB, чтобы не влиять на последующие проверки.
    await admin.del(`/api/articles/${artB}`, { expected: 200 });
    void g2;
  });

  await t.test('санитайзер Markdown: XSS и опасные ссылки не проходят', async () => {
    const html = renderMarkdown('<script>alert(1)</script>\n\n[x](javascript:alert(1))\n\n![a](javascript:alert(1))\n\n**жирный** и `код`\n\n| A | B |\n|---|---|\n| 1 | 2 |');
    assert.ok(!html.includes('<script>'), 'Сырой script не должен попадать в HTML');
    assert.ok(html.includes('&lt;script&gt;'), 'Опасный текст должен быть экранирован');
    assert.ok(!html.includes('href="javascript:'), 'javascript-ссылки запрещены');
    assert.ok(!html.includes('src="javascript:'), 'javascript-изображения запрещены');
    assert.ok(html.includes('<strong>жирный</strong>'));
    assert.ok(html.includes('<code>код</code>'));
    assert.ok(html.includes('<table>'));
    const xss = renderMarkdown('![x](https://example.test/a.png "a\\" onerror=\\"alert(1)")');
    assert.ok(!/<[^>]+onerror\s*=/i.test(xss), 'Атрибуты не должны инъецироваться через alt/title');
    assert.ok(!/<[^>]+javascript:/i.test(html), 'В тегах не должно быть javascript-URL');
  });
});

// Сквозная проверка в браузере: первый запуск, структура, люди, статья, модерация, права, отчёты.
// Запуск: make e2e (или node e2e/scenario.mjs <путь к программе> [каталог для снимков])
import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const { chromium } = createRequire(import.meta.url)('playwright')

const bin = process.argv[2], shots = process.argv[3]
if (shots) mkdirSync(shots, { recursive: true })
const data = mkdtempSync(join(tmpdir(), 'wiki-e2e-'))
const port = 18443, origin = `https://localhost:${port}`
const server = spawn(bin, ['run'], { env: { ...process.env, WIKI_DATA: data, WIKI_HTTP: ':18080', WIKI_HTTPS: `:${port}` }, stdio: ['ignore', 'pipe', 'pipe'] })
let log = ''
server.stdout.on('data', d => { log += d }); server.stderr.on('data', d => { log += d })

const problems = []
let passed = 0
const ok = (cond, name) => { if (cond) { passed++; console.log('  ✓', name) } else { problems.push(name); console.log('  ✗', name) } }
const totp = (secret, shift = 0) => {
  const bits = [...secret.replace(/\s|=/g, '')].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('')
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)))
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + shift))
  const h = createHmac('sha1', key).update(msg).digest(), o = h[19] & 15
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0')
}
const browser = await chromium.launch()
const open = async (name, opts = {}) => {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 }, deviceScaleFactor: shots ? 2 : 1, locale: 'ru-RU', acceptDownloads: true, ...opts })
  const page = await ctx.newPage()
  page.on('pageerror', e => problems.push(`${name}: ${e.message}`))
  // Отказы 4xx, которые сценарий вызывает намеренно, браузер тоже пишет в консоль.
  page.on('console', m => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) problems.push(`${name}: консоль: ${m.text()} ${m.location().url}`) })
  page.setDefaultTimeout(6000)
  return page
}
const call = (page, method, url, body) => page.evaluate(async ([method, url, body]) => {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) })
  const t = await r.text()
  return { status: r.status, body: t && t[0] === '{' || t[0] === '[' ? JSON.parse(t) : t }
}, [method, url, body])
const must = async (page, method, url, body) => { const r = await call(page, method, url, body); if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`); return r.body }
const shot = async (page, name, o = {}) => { if (shots) { await page.waitForTimeout(350); await page.screenshot({ path: join(shots, `${name}.png`), ...o }) } }
const login = async (page, l, p, next) => {
  await page.goto(origin)
  await page.getByLabel('Логин').fill(l); await page.getByLabel('Пароль').fill(p); await page.getByRole('button', { name: 'Войти' }).click()
  if (next) {
    await page.getByLabel('Текущий пароль').fill(p); await page.getByLabel('Новый пароль', { exact: false }).first().fill(next); await page.getByLabel('Новый пароль ещё раз').fill(next)
    await page.getByRole('button', { name: 'Сменить пароль' }).click()
  }
  await page.locator('.app').waitFor()
}

try {
  for (let i = 0; !existsSync(join(data, 'setup-code.txt')) && i < 100; i++) await new Promise(r => setTimeout(r, 100))
  const blank = await browser.newPage({ viewport: { width: 420, height: 160 } })
  await blank.setContent('<body style="margin:0;background:linear-gradient(90deg,#2a78d6,#7cc4a0);font:30px sans-serif;color:#fff;padding:55px">Схема стенда')
  const picture = await blank.screenshot(); await blank.close()
  const adminPass = 'Проверка-Входа-2026', secrets = {}

  console.log('Первый запуск')
  const admin = await open('админ')
  await admin.goto('http://localhost:18080/')
  ok(admin.url().startsWith(origin), 'HTTP переводит на HTTPS')
  await admin.getByLabel('Код установки').fill(readFileSync(join(data, 'setup-code.txt'), 'utf8').trim())
  await admin.getByLabel('Название организации').fill('Завод «Прибор»')
  await admin.getByLabel('Фамилия').fill('Орлов'); await admin.getByLabel('Имя').fill('Сергей'); await admin.getByLabel('Логин').fill('s.orlov')
  await admin.getByLabel('Пароль', { exact: false }).first().fill(adminPass); await admin.getByLabel('Пароль ещё раз').fill(adminPass)
  await shot(admin, '01-setup')
  await admin.getByRole('button', { name: 'Создать администратора' }).click()
  await admin.getByLabel('Логин').and(admin.locator('[autocomplete=username]')).waitFor()
  await admin.getByText('Логин и пароль выдаёт').waitFor()
  await admin.getByLabel('Логин').fill('s.orlov'); await admin.getByLabel('Пароль').fill(adminPass); await admin.getByRole('button', { name: 'Войти' }).click()
  await admin.locator('.qr').waitFor()
  await shot(admin, '02-2fa')
  secrets.admin = (await admin.locator('.hint code').innerText()).replace(/\s/g, '')
  await admin.getByLabel('Код из приложения').fill(totp(secrets.admin, -1)); await admin.getByRole('button', { name: 'Подтвердить' }).click()
  await admin.getByText('Коды сохранены').click(); await admin.getByRole('button', { name: 'Продолжить' }).click()
  await admin.getByText('Начните со структуры').waitFor()
  ok(true, 'администратор создан, 2FA обязательна')

  console.log('Структура и люди')
  await admin.getByRole('button', { name: 'Подразделение верхнего уровня' }).click()
  await admin.getByLabel('Название').fill('Производство')
  await shot(admin, '03-unit')
  await admin.locator('dialog').getByRole('button', { name: /Создать/ }).click()
  await admin.locator('.row-unit', { hasText: 'Производство' }).waitFor()
  ok(true, 'направление создано через интерфейс')
  let tree = await must(admin, 'GET', '/api/tree')
  const top = tree.units[0].id
  const u = async (parent_id, name, kind = 'Отдел') => (await must(admin, 'POST', '/api/units', { parent_id, name, kind, description: '' })).id
  const kip = await u(top, 'Отдел КИПиА'), energo = await u(top, 'Энергетический отдел'), it = await u(0, 'Информационные технологии', 'Направление'), net = await u(it, 'Отдел сетей и связи')
  await u(it, 'Отдел разработки')
  await admin.goto(origin + '/people?new=1')
  // Опасное действие: система просит пароль и новый одноразовый код.
  await admin.getByLabel('Фамилия').fill('Волкова'); await admin.getByLabel('Имя').fill('Анна'); await admin.getByLabel('Отчество').fill('Игоревна'); await admin.getByLabel('Должность').fill('Начальник отдела')
  await admin.locator('dialog select').first().selectOption('head'); await admin.locator('dialog select').nth(1).selectOption(String(kip))
  ok(await admin.locator('dialog').getByLabel('Логин').inputValue() === 'volkova.a', 'логин предложен по фамилии')
  await shot(admin, '04-user')
  await admin.locator('dialog').getByRole('button', { name: 'Создать' }).click()
  const elev = admin.locator('dialog', { hasText: 'Подтвердите действие' })
  await Promise.race([elev.waitFor(), admin.getByText('Данные для входа').waitFor()])
  if (await elev.count()) {
    await elev.getByLabel('Пароль').fill(adminPass); await elev.getByLabel('Код из приложения').fill(totp(secrets.admin)); await elev.getByRole('button', { name: 'Подтвердить' }).click()
  }
  await admin.getByText('Данные для входа').waitFor()
  const headTemp = await admin.locator('.creds dd').nth(1).innerText()
  ok(headTemp.length >= 12, 'руководитель создан, пароль выдан один раз')
  await admin.getByRole('button', { name: 'Готово' }).click()
  const person = (page, last, first, role, unit_id, job_title, perms) => must(page, 'POST', '/api/users', { last, first, middle: '', role, unit_id, job_title, email: '', phone: '', login: '', perms, ...{ login: { Петров: 'petrov.i', Смирнова: 'smirnova.o', Кузнецов: 'kuznetsov.d', Соколов: 'sokolov.p' }[last] } })
  const all = ['write', 'comment', 'upload', 'export', 'moderate', 'users', 'reports']
  const boss = await person(admin, 'Соколов', 'Павел', 'head', top, 'Директор по производству', all)
  await person(admin, 'Кузнецов', 'Дмитрий', 'employee', net, 'Сетевой инженер', ['write', 'comment', 'upload', 'export'])

  const head = await open('руководитель')
  await login(head, 'volkova.a', headTemp, 'Кедровый-Мост-77')
  ok(true, 'руководитель вошёл и сменил временный пароль')
  const emp1 = await person(head, 'Петров', 'Иван', 'employee', kip, 'Инженер КИПиА', ['write', 'comment', 'upload', 'export'])
  const emp2 = await person(head, 'Смирнова', 'Ольга', 'employee', kip, 'Техник', ['write', 'comment', 'upload', 'export'])
  ok((await call(head, 'POST', '/api/users', { last: 'Чужой', first: 'Пётр', role: 'employee', unit_id: energo, login: 'chuzhoy.p', perms: [] })).status === 403, 'в чужом отделе руководитель пользователей не создаёт')

  console.log('Статья и модерация')
  const emp = await open('сотрудник')
  await login(emp, 'petrov.i', emp1.password, 'Синий-Трактор-81')
  await emp.getByRole('button', { name: 'Статья', exact: true }).click()
  await emp.getByLabel('Заголовок').fill('Поверка датчиков давления')
  await emp.getByRole('button', { name: 'Создать' }).click()
  const cm = emp.locator('.cm-content'); await cm.waitFor()
  await cm.click()
  await emp.evaluate(async text => { const d = new DataTransfer(); d.setData('text/plain', text); document.querySelector('.cm-content').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })) },
    '## Подготовка\n\nПроверьте **сертификат** эталона и [регламент](https://example.org).\n\n| Датчик | Диапазон, МПа | Класс |\n|---|---:|---|\n| ДД-1 | 0–1,6 | 0,5 |\n| ДД-2 | 0–10 | 0,25 |\n\n## Порядок работ\n\n- [x] Снять давление\n- [ ] Подключить калибратор\n- [ ] Записать показания\n\n```mermaid\ngraph LR\n  A[Заявка] --> B{Датчик исправен?}\n  B -->|да| C[Поверка]\n  B -->|нет| D[Ремонт]\n```\n\n```python\ndef error(p, etalon):\n    return (p - etalon) / etalon * 100  # проценты\n```\n\n> Без допуска к работам под давлением не приступать.\n\n')
  await emp.locator('input[type=file]').setInputFiles([{ name: 'схема стенда.png', mimeType: 'image/png', buffer: picture }, { name: 'протокол.txt', mimeType: 'text/plain', buffer: Buffer.from('Протокол поверки') }])
  await emp.locator('.chip', { hasText: 'протокол.txt' }).waitFor()
  await emp.locator('.ed-view .diagram svg').waitFor()
  ok(await emp.locator('.ed-view img').evaluate(i => i.decode().then(() => i.naturalWidth > 0)), 'картинка загружена и видна в предпросмотре')
  ok(true, 'схема Mermaid нарисована в предпросмотре')
  await emp.locator('.ed-state.s-saved').waitFor()
  await shot(emp, '05-editor')
  await emp.locator('.ed-access').click(); await shot(emp, '06-access'); await emp.getByRole('button', { name: 'Применить' }).click()
  await emp.getByRole('button', { name: 'На модерацию' }).click()
  await emp.locator('.banner-review').waitFor()
  const url = emp.url(), id = Number(/\/a\/(\d+)/.exec(url)[1])
  ok(true, 'сотрудник отправил статью на модерацию')
  ok((await call(emp, 'POST', `/api/articles/${id}/publish`, { lock: 1 })).status === 403, 'сам сотрудник опубликовать не может')
  await head.reload()
  ok(await head.locator('.nav-item', { hasText: 'Модерация' }).locator('.badge').innerText() === '1', 'у руководителя счётчик модерации')
  await head.locator('.nav-item', { hasText: 'Модерация' }).click()
  await head.getByRole('link', { name: 'Поверка датчиков давления' }).last().click()
  await head.getByRole('button', { name: 'Отклонить' }).click()
  await head.locator('dialog textarea').fill('Добавьте номер методики поверки')
  await shot(head, '07-reject')
  await head.locator('dialog').getByRole('button', { name: 'Отклонить' }).click()
  await head.locator('.banner-rejected').waitFor()
  await emp.goto(url)
  ok((await emp.locator('.banner-rejected').innerText()).includes('номер методики'), 'автор видит причину отклонения')
  await emp.getByRole('button', { name: 'Править' }).click()
  await cm.waitFor(); await cm.click(); await emp.keyboard.press('Control+End'); await emp.keyboard.type('Методика МИ 1997-89.')
  await emp.getByRole('button', { name: 'На модерацию' }).click(); await emp.locator('.banner-review').waitFor()
  await head.goto(url); await head.getByRole('button', { name: 'Опубликовать' }).click()
  await head.locator('.meta', { hasText: 'Опубликована' }).waitFor()
  ok(true, 'руководитель опубликовал исправленную статью')
  await emp.goto(`${origin}/a/${id}`); await emp.locator('.diagram svg').waitFor()
  ok(await emp.getByRole('button', { name: 'Править' }).count() === 0, 'после публикации сотрудник правит только через руководителя')
  await emp.getByLabel('Комментарий').fill('Спасибо, методика добавлена.'); await emp.getByRole('button', { name: 'Отправить' }).click(); await emp.locator('.comment').waitFor()
  await emp.locator('.main').evaluate(e => e.scrollTo(0, 0)); await shot(emp, '08-article')

  console.log('Доступ и выгрузка')
  await must(admin, 'POST', `/api/users/${boss.id}/active`, { active: true })
  const kuz = await must(admin, 'POST', `/api/users/${(await must(admin, 'GET', '/api/users')).find(x => x.login === 'kuznetsov.d').id}/password`)
  const other = await open('чужой отдел')
  await login(other, 'kuznetsov.d', kuz.password, 'Медный-Чайник-55')
  ok(await other.locator('.unread-bar').count() === 1, 'в структуре есть счётчик непрочитанного')
  await shot(other, '09-home')
  await other.goto(`${origin}/a/${id}`); await other.locator('.md').waitFor()
  ok(await other.getByRole('button', { name: 'PDF' }).count() === 0, 'чужой отдел читает, но не выгружает')
  ok((await call(other, 'GET', `/api/articles/${id}/pdf`)).status === 403, 'сервер тоже не отдаёт PDF чужому отделу')
  await other.waitForTimeout(400); await other.goto(origin + '/unread')
  await other.locator('.empty, .rows').first().waitFor(); ok(await other.getByText('Всё прочитано').count() === 1, 'открытая статья отмечена прочитанной')
  const [pdf] = await Promise.all([emp.waitForEvent('download'), emp.getByRole('button', { name: 'PDF' }).click()])
  const bytes = readFileSync(await pdf.path())
  ok(bytes.subarray(0, 5).toString() === '%PDF-' && bytes.includes('/Subtype /Image'), `автор выгрузил PDF: ${pdf.suggestedFilename()}`)
  if (shots) await pdf.saveAs(join(shots, 'article.pdf'))
  await other.goto(`${origin}/search?q=${encodeURIComponent('поверку датчика')}`)
  await other.locator('.main .empty, .main .rows').first().waitFor(); ok(await other.locator('.main').getByRole('link', { name: 'Поверка датчиков давления' }).count() === 1, 'поиск находит статью по другой форме слова')

  console.log('Правка опубликованного, история, перенос')
  await emp.goto(`${origin}/a/${id}`); await emp.getByRole('button', { name: 'Предложить правку' }).click()
  await cm.waitFor(); await cm.click(); await emp.keyboard.press('Control+End'); await emp.keyboard.type(' Срок поверки 12 месяцев.')
  await emp.locator('.ed-state.s-saved').waitFor()
  const [draft] = [await emp.evaluate(async u => { const r = await fetch(u); return [r.status, [...new Uint8Array(await r.arrayBuffer())]] }, `/api/articles/${id}/pdf?view=working`)]
  ok(draft[0] === 200, 'автор выгружает черновик правки'); if (shots) writeFileSync(join(shots, 'draft.pdf'), Buffer.from(draft[1]))
  await emp.getByRole('button', { name: 'На модерацию' }).click(); await emp.locator('.banner-review').waitFor()
  await other.goto(`${origin}/a/${id}`); await other.locator('.md').waitFor()
  ok(!(await other.locator('.md').innerText()).includes('12 месяцев'), 'читатели видят прежнюю версию, пока правка не одобрена')
  await head.goto(`${origin}/a/${id}?view=working`); await head.locator('.diff .add').first().waitFor()
  ok((await head.locator('.diff .add').first().innerText()).includes('12 месяцев'), 'руководитель видит, что изменилось'); await shot(head, '20-diff')
  await head.getByRole('button', { name: 'Опубликовать' }).click(); await head.getByText('Версия 2').waitFor()
  await head.getByRole('button', { name: 'Ещё' }).click(); await head.getByRole('menuitem', { name: 'История' }).click(); await head.locator('.history li').first().waitFor()
  ok(await head.locator('.history li').count() === 6, 'история хранит отправки, отклонение и обе публикации'); await shot(head, '21-history')
  await head.keyboard.press('Escape')
  const row = t => head.locator('.row', { hasText: t }).first()
  await row('Поверка датчиков').dragTo(row('Смирнова')); await head.waitForTimeout(500)
  tree = await must(head, 'GET', '/api/tree')
  ok(tree.articles.find(a => a.id === id).section_user_id === emp2.id, 'руководитель перенёс статью мышью в другой раздел')
  await emp.getByRole('button', { name: /^Уведомления/ }).click(); await emp.locator('.notice').first().waitFor(); await shot(emp, '22-notices')

  console.log('Помощник ИИ на подставном сервере')
  const model = createServer((q, r) => { let b = ''; q.on('data', d => { b += d }).on('end', () => { asked = b; r.setHeader('Content-Type', 'application/json'); r.end(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Ошибок не найдено.' } }] })) }) }).listen(18099)
  let asked = ''
  ok((await call(admin, 'PUT', '/api/settings', { ai_enabled: '1' })).status === 403, 'настройки без повторного подтверждения не меняются')
  await must(admin, 'POST', '/api/elevate', { password: adminPass, code: totp(secrets.admin, 1) })
  const set = await must(admin, 'GET', '/api/settings'); delete set.your_ip; delete set.ai_key_set
  await must(admin, 'PUT', '/api/settings', { ...set, ai_enabled: '1', ai_kind: 'openai', ai_url: 'http://127.0.0.1:18099/v1', ai_model: 'test' })
  await emp.goto(`${origin}/a/${id}/edit`); await cm.waitFor()
  await emp.getByRole('button', { name: 'Помощник ИИ' }).click(); await emp.getByRole('menuitem', { name: 'Проверить грамотность' }).click()
  await emp.getByText('Ошибок не найдено.').waitFor(); ok(asked.includes('12 месяцев'), 'помощник получил текст статьи и показал ответ'); await shot(emp, '23-ai')
  await emp.locator('dialog').getByRole('button', { name: 'Закрыть' }).click()
  await emp.getByRole('button', { name: 'Отменить правку' }).click(); await emp.locator('dialog').getByRole('button', { name: 'Отменить правку' }).click(); await emp.locator('.meta').waitFor()
  model.close()

  console.log('Теги')
  const addTag = async (page, name) => { await page.goto(origin + '/tags'); await page.getByRole('button', { name: 'Добавить' }).click(); await page.getByLabel('Название').fill(name); await page.locator('dialog').getByRole('button', { name: 'Добавить' }).click(); await page.locator('.tag-rows').getByRole('link', { name }).waitFor() }
  await addTag(admin, 'Охрана труда'); await addTag(admin, 'Инструкция'); await addTag(head, 'Метрология')
  ok(true, 'администратор завёл глобальные теги, руководитель тег отдела')
  await emp.goto(origin + '/tags'); await emp.locator('.tag-rows').first().waitFor()
  ok(await emp.locator('.tag-rows .label').count() === 3 && await emp.getByRole('button', { name: 'Добавить' }).count() === 0, 'сотрудник видит теги, но не управляет ими')
  await emp.goto(`${origin}/a/${id}/edit`); await cm.waitFor()
  await emp.locator('.ed-tags .label-add').click()
  await emp.getByRole('button', { name: 'Охрана труда' }).click(); await emp.getByLabel('Найти тег').fill('метр'); await emp.keyboard.press('Enter'); await shot(emp, '24-tag-picker')
  await emp.keyboard.press('Escape'); await emp.locator('.ed-state.s-saved').waitFor()
  await emp.getByRole('button', { name: 'На модерацию' }).click(); await emp.locator('.banner-review').waitFor()
  await head.goto(`${origin}/a/${id}?view=working`); await head.getByText('Теги: нет → Охрана труда, Метрология').waitFor()
  ok(true, 'руководитель видит смену тегов в правке')
  await head.getByRole('button', { name: 'Опубликовать' }).click(); await head.locator('.meta .label').nth(1).waitFor(); await shot(head, '25-article-tags')
  await other.goto(`${origin}/a/${id}`); await other.locator('.meta .label').first().waitFor()
  ok((await other.locator('.meta .label').allInnerTexts()).join() === 'Охрана труда', 'чужой отдел видит только глобальный тег')
  await other.locator('.meta .label').click(); await other.locator('.main .rows').waitFor()
  ok(await other.locator('.main').getByRole('link', { name: 'Поверка датчиков давления' }).count() === 1, 'щелчок по тегу находит статьи с ним')
  await emp.goto(origin); await emp.getByLabel('Поиск по статьям и тегам').fill('метрология'); await emp.keyboard.press('Enter'); await emp.locator('.main .rows').waitFor()
  ok(await emp.locator('.rows > li').count() === 1, 'поиск по названию тега находит статью')
  await other.goto(`${origin}/search?q=${encodeURIComponent('метрология')}`); await other.getByText('Ничего не нашлось').waitFor()
  ok(true, 'по тегу чужого отдела поиск ничего не выдаёт')
  await emp.goto(origin + '/search'); await emp.getByText('Что найти?').waitFor()
  for (const name of ['Охрана труда', 'Метрология']) { await emp.locator('.tag-bar .label-add').click(); await emp.getByRole('button', { name }).first().click(); await emp.keyboard.press('Escape') }
  await emp.locator('.rows > li').first().waitFor()
  ok(/tags=\d+(%2C|,)\d+$/.test(emp.url()) && await emp.locator('.rows > li').count() === 1, 'отбор по двум тегам сразу, условие в адресе'); await shot(emp, '26-tag-search')
  await emp.locator('.tag-bar .label-add').click(); await emp.getByRole('button', { name: 'Инструкция' }).click(); await emp.getByText('Ничего не нашлось').waitFor()
  ok(true, 'лишний тег сужает отбор до пустого')
  await admin.goto(origin + '/tags'); await admin.locator('.tag-rows').first().waitFor(); await shot(admin, '27-tags')
  await head.goto(`${origin}/a/${id}/edit`); await head.locator('.ed-tags .label-add').click()
  await head.getByLabel('Найти тег').fill('Стенд'); await head.getByRole('button', { name: /Создать «Стенд»/ }).click(); await head.locator('.ed-tags .label', { hasText: 'Стенд' }).waitFor()
  await head.keyboard.press('Escape'); await head.locator('.ed-state.s-saved').waitFor()
  await head.getByRole('button', { name: 'Опубликовать' }).click(); await head.locator('.meta .label').nth(2).waitFor()
  ok(true, 'руководитель завёл тег отдела прямо в редакторе')
  await admin.reload(); await admin.getByRole('button', { name: 'Действия с тегом Стенд' }).click(); await admin.getByRole('menuitem', { name: 'Сделать глобальным' }).click(); await admin.locator('dialog').getByRole('button', { name: 'Сделать глобальным' }).click()
  await admin.locator('.tag-rows').first().getByRole('link', { name: 'Стенд' }).waitFor(); ok(true, 'администратор сделал тег отдела глобальным')
  await admin.goto(`${origin}/a/${id}`); await admin.getByRole('button', { name: 'Ещё' }).click(); await admin.getByRole('menuitem', { name: 'Переместить' }).click()
  await admin.locator('dialog select').first().selectOption(String(net)); await shot(admin, '28-move-tags')
  ok((await admin.locator('dialog .warn-text').innerText()).includes('«Метрология»'), 'перед переносом видно, какие теги перестанут действовать'); await admin.keyboard.press('Escape')

  console.log('Обратная связь')
  const report = async (page, kind, prio, title, body) => {
    await page.getByRole('button', { name: 'Новое обращение' }).click()
    await page.getByLabel(kind, { exact: true }).check(); await page.getByLabel(prio).check(); await page.getByLabel('Коротко, в чём суть').fill(title); await page.getByLabel('Подробности').fill(body)
    if (title.startsWith('PDF')) await shot(page, '30-feedback-new')
    await page.getByRole('button', { name: 'Отправить' }).click(); await page.locator('.fb-title', { hasText: title }).waitFor()
  }
  await emp.goto(origin); await emp.getByRole('link', { name: 'Обратная связь' }).click()
  await report(emp, 'Ошибка', 'Обязательно к исправлению', 'PDF не открывается', 'Нажал PDF в статье.\nОжидал файл, получил ошибку.')
  await report(emp, 'Доработка', 'Необязательно', 'Крупный шрифт в статьях', 'Для чтения у станка.')
  await head.goto(origin + '/feedback'); await report(head, 'Доработка', 'Желательно исправить', 'Сортировка в отчётах', '')
  ok((await head.locator('.fb-title').allInnerTexts()).join() === 'PDF не открывается,Сортировка в отчётах,Крупный шрифт в статьях', 'обращения идут по важности')
  ok(await head.locator('.fb-rows input').count() === 0 && await head.getByRole('button', { name: 'Выгрузить в шаблон' }).count() === 0, 'разбирает список только администратор')
  await head.locator('.fb-main').first().click()
  ok(await head.locator('dialog').getByRole('button', { name: 'Изменить' }).count() === 0, 'чужое обращение сотрудник не правит')
  await head.evaluate(() => { const raf = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = f => setTimeout(() => raf(f), 60) }) // медленный компьютер, человек печатает быстро
  await head.getByLabel('Комментарий').pressSequentially('Повторилось и у меня, @пет'); await head.locator('.mention-list').waitFor(); await shot(head, '31-feedback-mention')
  await head.keyboard.press('Enter'); await head.getByLabel('Комментарий').pressSequentially('посмотрите', { delay: 20 }); await head.keyboard.press('Control+Enter'); await head.locator('.comment .mention').waitFor()
  ok((await head.locator('.comment p').innerText()) === 'Повторилось и у меня, @Петров Иван посмотрите', 'текст после упоминания печатается по порядку')
  await emp.reload(); await emp.locator('.bell .btn').click(); await emp.locator('.notice-mention').click(); await emp.locator('dialog .comment .mention').waitFor()
  ok(true, 'упомянутый получил уведомление и открыл обращение из него')
  await admin.goto(origin + '/feedback'); await admin.locator('.fb-rows').waitFor(); await admin.getByLabel('Выбрать «PDF не открывается»').check(); await admin.getByLabel('Выбрать «Сортировка в отчётах»').check(); await shot(admin, '32-feedback-admin')
  await admin.getByRole('button', { name: 'Выгрузить в шаблон' }).click(); await shot(admin, '33-feedback-export')
  const [task] = await Promise.all([admin.waitForEvent('download'), admin.getByRole('button', { name: 'Сохранить в файл' }).click()])
  const plan = readFileSync(await task.path(), 'utf8')
  ok(/^\ufeffЗАДАНИЕ НА ДОРАБОТКУ/.test(plan) && plan.includes('Пунктов: 2') && plan.includes('1. [Ошибка] PDF не открывается') && plan.includes('@сотрудник посмотрите') && !plan.includes('Крупный шрифт'), 'в шаблон попали выбранные обращения с комментариями')
  ok(!/Петров|Волкова/.test(plan), 'имён сотрудников в шаблоне нет')
  await admin.keyboard.press('Escape'); await admin.getByRole('button', { name: 'Отметить выполненными' }).click(); await admin.getByRole('button', { name: 'Архив · 2' }).click(); await admin.locator('.fb-rows .is-done').first().waitFor(); await shot(admin, '34-feedback-archive')
  ok(await admin.locator('.is-done .fb-title').first().evaluate(e => getComputedStyle(e).textDecorationLine) === 'line-through' && /предложено .+ · реализовано /.test(await admin.locator('.is-done').first().innerText()), 'в архиве зачёркнутые записи с двумя датами')
  await admin.getByRole('button', { name: 'Открытые · 1' }).click(); await admin.getByLabel('Выбрать все').check(); await admin.locator('.fb-bar').getByRole('button', { name: 'Удалить' }).click(); await admin.locator('dialog').getByRole('button', { name: 'Удалить' }).click(); await admin.getByText('Обращений нет').waitFor()
  ok(true, 'администратор удалил обращение')

  console.log('Отчёты, журнал, настройки')
  const art = async (page, title, content, unit_id, section_user_id) => {
    const a = await must(page, 'POST', '/api/articles', { title, unit_id, section_user_id, parent_id: 0 })
    const w = await must(page, 'GET', `/api/articles/${a.id}?view=working`)
    const s = await must(page, 'PUT', `/api/articles/${a.id}/draft`, { title, content, access: w.access, lock: w.open.lock })
    if (page === admin) await must(page, 'POST', `/api/articles/${a.id}/publish`, { lock: s.lock })
    else {
      // Статью руководителя проверяет вышестоящий: сам он её опубликовать не может.
      ok((await call(page, 'POST', `/api/articles/${a.id}/publish`, { lock: s.lock })).status === 403, 'статью руководителя решает вышестоящий')
      await must(page, 'POST', `/api/articles/${a.id}/submit`)
      await must(admin, 'POST', `/api/articles/${a.id}/publish`, { lock: (await must(admin, 'GET', `/api/articles/${a.id}?view=working`)).open.lock })
    }
    return a.id
  }
  await art(head, 'Порядок допуска к приборам', '## Общие положения\n\nТекст.', kip, 0)
  await art(head, 'График обходов', 'Обход дважды в смену.', kip, 0)
  await art(admin, 'Адресный план сети', '`10.0.0.0/8`', net, 0)
  await head.goto(origin + '/reports'); await head.locator('.tile').first().waitFor()
  await shot(head, '10-reports')
  const [xlsx] = await Promise.all([head.waitForEvent('download'), head.getByRole('button', { name: 'Excel' }).click()])
  ok(readFileSync(await xlsx.path()).subarray(0, 2).toString() === 'PK', 'отчёт выгружен в Excel')
  ok(await head.locator('.grid tbody tr').count() >= 2, 'отчёт показывает сотрудников')
  await admin.goto(origin + '/journal'); await admin.locator('.grid tbody tr').first().waitFor()
  await admin.getByRole('button', { name: 'Проверить целостность' }).click(); await admin.getByText('Журнал цел').waitFor()
  ok(true, 'журнал действий цел')
  await shot(admin, '11-journal')
  await admin.goto(origin + '/settings'); await admin.getByText('Резервные копии').waitFor(); await shot(admin, '12-settings', { fullPage: true })
  await admin.goto(origin + '/people'); await admin.locator('.grid tbody tr').first().waitFor(); await shot(admin, '13-people')
  ok((await call(head, 'GET', '/api/audit')).status === 403, 'журнал закрыт для руководителя')
  for (const p of ['mine', 'favorites', 'trash', 'moderation', 'profile', `unit/${kip}`, `person/${emp2.id}`]) { await head.goto(`${origin}/${p}`); await head.locator('.page h1').first().waitFor() }
  await shot(head, '14-person')
  await admin.goto(origin); await admin.getByRole('button', { name: 'Развернуть всё' }).click()
  await admin.locator('.row', { hasText: 'Отдел КИПиА' }).first().hover()
  await shot(admin, '15-tree')
  // Перенос отдела мышью внутри дерева проверяется через API: правила те же.
  await must(admin, 'POST', `/api/units/${energo}/move`, { parent_id: it, before_id: 0 })
  await admin.reload(); ok(true, 'администратор перенёс отдел в другое направление')

  console.log('Тёмная тема и телефон')
  const phone = await open('телефон', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: 'dark' })
  await phone.context().addCookies(await emp.context().cookies())
  await phone.goto(`${origin}/a/${id}`); await phone.locator('.diagram svg').waitFor()
  ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'на телефоне нет горизонтальной прокрутки')
  await shot(phone, '16-phone'); await phone.getByRole('button', { name: 'Показать или скрыть структуру' }).click(); await shot(phone, '17-phone-tree')
  await phone.goto(origin + '/search?q=' + encodeURIComponent('датчик')); await phone.locator('.main .rows').waitFor(); await phone.locator('.tag-bar .label-add').click(); await shot(phone, '29-phone-tags')
  ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('.tag-menu').getBoundingClientRect().right <= innerWidth), 'выбор тегов помещается на экране телефона')
  await phone.goto(origin + '/feedback'); await phone.getByRole('button', { name: 'Архив · 2' }).click(); await phone.locator('.fb-main').last().click(); await phone.locator('dialog .comments').waitFor(); await shot(phone, '35-phone-feedback')
  ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'обратная связь помещается на телефоне')
  const dark = await open('тёмная тема', { colorScheme: 'dark' })
  await dark.context().addCookies(await head.context().cookies())
  await dark.goto(`${origin}/a/${id}`); await dark.locator('.diagram svg').waitFor(); await shot(dark, '18-dark'); await dark.goto(origin + '/reports'); await dark.locator('.tile').first().waitFor(); await shot(dark, '19-dark-reports')
  const errs = await must(admin, 'GET', '/api/errors')
  ok(errs.length === 0, `в журнале ошибок пусто${errs.length ? ': ' + errs.map(e => e.message).join('; ') : ''}`)

  console.log('Простые пароли и вход администратора без кода')
  await emp.goto(origin + '/profile'); await emp.getByText('Не короче 10 символов').waitFor()
  await admin.goto(origin + '/settings'); await admin.getByLabel('Разрешить сотрудникам простые пароли').check(); await admin.getByLabel('Требовать 2FA от администраторов').uncheck()
  await admin.getByRole('button', { name: 'Сохранить', exact: true }).click(); await admin.getByText('У вас она пока включена').waitFor(); await shot(admin, '38-security')
  const setPass = async (page, old, next) => { await page.getByLabel('Текущий пароль').fill(old); await page.getByLabel('Новый пароль', { exact: false }).first().fill(next); await page.getByLabel('Новый пароль ещё раз').fill(next); await page.getByRole('button', { name: 'Сменить пароль' }).click() }
  await emp.reload(); await emp.getByText('Подойдёт любой, даже короткий').waitFor(); await setPass(emp, 'Синий-Трактор-81', '1'); await emp.getByText('Пароль изменён').waitFor()
  const easy = await open('простой пароль'); await login(easy, 'petrov.i', '1')
  ok(true, 'сотрудник сменил пароль на «1» и вошёл с ним')
  await admin.getByRole('link', { name: 'в профиле' }).click(); await admin.getByRole('button', { name: 'Выключить', exact: true }).click()
  await admin.locator('dialog').getByLabel('Пароль').fill(adminPass); await admin.locator('dialog').getByLabel('Код из приложения').fill(totp(secrets.admin, 1)); await admin.locator('dialog').getByRole('button', { name: 'Выключить' }).click(); await admin.getByText('Выключена. С ней').waitFor()
  const free = await open('админ без кода'); await login(free, 's.orlov', adminPass)
  ok(true, 'администратор отключил 2FA и вошёл по одному паролю')
  await admin.goto(origin + '/settings'); await admin.getByLabel('Разрешить сотрудникам простые пароли').uncheck(); await admin.getByRole('button', { name: 'Сохранить', exact: true }).click(); await admin.getByText('Настройки сохранены').waitFor()
  await easy.goto(origin); await easy.getByText('Ваш пароль слишком простой').waitFor(); await shot(easy, '39-simple-off'); await setPass(easy, '1', 'Синий-Трактор-82'); await easy.locator('.app').waitFor()
  ok(true, 'разрешение снято: простой пароль потребовали заменить')

  console.log('Ссылки из «Орбиты»')
  // Так открывает статьи «Орбита» 1.8.0: по имени окна, с другого адреса.
  const orbita = createServer((q, r) => { r.setHeader('content-type', 'text/html; charset=utf-8'); r.end(`<a class="wiki-link" target="corp-wiki" referrerpolicy="no-referrer" href="${origin}/a/${id}">первая</a> <a class="wiki-link" target="corp-wiki" referrerpolicy="no-referrer" href="${origin}/a/${second}">вторая</a>
    <script>document.addEventListener('click', e => { const a = e.target.closest('a.wiki-link'); if (!a) return; const w = window.open(a.href, 'corp-wiki'); if (!w) return; e.preventDefault(); try { w.focus() } catch {} })</script>`) }).listen(18091, '127.0.0.1')
  const second = (await must(easy, 'GET', '/api/tree')).articles.find(a => a.id !== id).id
  try {
    const orb = await easy.context().newPage(); await orb.goto('http://127.0.0.1:18091')
    const [wiki] = await Promise.all([easy.context().waitForEvent('page'), orb.getByText('первая').click()])
    await wiki.waitForURL(`${origin}/a/${id}`); await wiki.locator('.md').waitFor(); const count = easy.context().pages().length
    await orb.getByText('вторая').click(); await wiki.waitForURL(`${origin}/a/${second}`); await wiki.locator('.md').waitFor()
    // Человек походил по вики и обновил страницу: окно остаётся тем же.
    await wiki.getByRole('link', { name: 'Мои' }).click(); await wiki.waitForURL(origin + '/mine'); await wiki.reload(); await wiki.locator('.page h1').waitFor()
    await orb.getByText('первая').click(); await wiki.waitForURL(`${origin}/a/${id}`); await wiki.locator('.md').waitFor()
    ok(easy.context().pages().length === count, 'статьи по ссылкам открываются в одном окне вики')
  } finally { orbita.close(); orbita.closeAllConnections() }

  console.log('Смена порта')
  const moved = 'https://localhost:18444'
  const change = async port => { await admin.goto((await admin.evaluate(() => location.origin)) + '/settings'); await admin.getByLabel('Порт', { exact: false }).first().fill(String(port)); await admin.getByRole('button', { name: 'Сменить порт' }).click() }
  await change(18080); await admin.getByRole('button', { name: 'Проверить новый адрес' }).click(); await admin.getByText('Порт 18080 вики уже использует').waitFor()
  ok(true, 'занятый порт не принимается')
  await easy.goto(origin + '/mine')
  await change(18444); await shot(admin, '36-port'); await admin.getByRole('button', { name: 'Проверить новый адрес' }).click()
  await admin.waitForURL(moved + '/settings'); await admin.getByText('Прежний адрес с портом 18443').waitFor(); await shot(admin, '37-port-done')
  ok(true, 'вики переехала на новый порт, вход сохранился')
  await easy.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await easy.waitForURL(moved + '/mine'); await easy.locator('.page h1').waitFor()
  ok(true, 'открытая вкладка сотрудника сама перешла на новый адрес')
  await head.goto('http://localhost:18080/tags'); ok(head.url() === moved + '/tags', 'адрес без https ведёт на новый порт')
  await head.goto(origin + '/tags'); ok(head.url() === moved + '/tags', 'прежний адрес переводит на новый')
} catch (e) {
  problems.push(e.stack)
  if (shots) for (const [i, c] of browser.contexts().entries()) for (const p of c.pages()) await p.screenshot({ path: join(shots, `fail-${i}.png`) }).catch(() => {})
} finally {
  await browser.close(); server.kill()
  rmSync(data, { recursive: true, force: true })
}
if (problems.length) { console.log(`\nНе прошло: ${problems.length}\n` + problems.join('\n')); if (/panic/i.test(log)) console.log(log.slice(-3000)); process.exit(1) }
console.log(`\nВсе проверки прошли: ${passed}`)

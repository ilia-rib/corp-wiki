// Наполняет базу демонстрационными данными: структура компании, 26 пользователей,
// 18 статей в разных статусах, вложения, предложение правки и уведомления.
// Запуск: node scripts/seed-demo.mjs [--reset]   (или DATA_DIR=... node scripts/seed-demo.mjs)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getConfig } from '../server/config.mjs';
import { initDb, getDb, closeDb } from '../server/db.mjs';
import { initLogger } from '../server/logger.mjs';
import { ensureInitialAdmin } from '../server/auth.mjs';
import { audit } from '../server/audit.mjs';
import { hashPassword } from '../server/security.mjs';
import {
  createArticle,
  updateArticleDraft,
  submitArticle,
  approvePendingArticle,
  rejectPendingArticle,
  createOrUpdateProposal,
  getArticle,
  getUser,
  getProposal,
} from '../server/articles.mjs';
import { getDb as db } from '../server/db.mjs';
import { normalizeTagName } from '../server/tags.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const cfg = getConfig();
const RESET = process.argv.includes('--reset');
const DEMO_USER_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Korv!Demo-2026#Use';
const DEMO_ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Korv!Wiki-2026#Root';

if (RESET) {
  for (const file of [cfg.dbPath, `${cfg.dbPath}-wal`, `${cfg.dbPath}-shm`]) {
    try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
  }
  try { fs.rmSync(cfg.uploadsDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
if (fs.existsSync(cfg.dbPath) && fs.statSync(cfg.dbPath).size > 0) {
  // Если база уже инициализирована и содержит пользователей — не смешиваем демо с рабочими данными.
  try {
    const probe = new (await import('node:sqlite')).DatabaseSync(cfg.dbPath, { readOnly: true });
    const tables = probe.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").all();
    let count = 0;
    if (tables.length) count = Number(probe.prepare('SELECT COUNT(*) AS n FROM users').get().n);
    probe.close();
    if (count > 0 && !RESET) {
      console.error('База уже содержит пользователей. Для пересоздания демо-данных запустите: node scripts/seed-demo.mjs --reset');
      console.error('Внимание: --reset удалит текущую базу и загруженные файлы в каталоге данных:', cfg.dataDir);
      process.exit(1);
    }
  } catch (err) {
    console.error('Не удалось проверить существующую базу:', err.message);
    process.exit(1);
  }
}

process.env.ADMIN_LOGIN = process.env.ADMIN_LOGIN || 'admin';
process.env.ADMIN_PASSWORD = DEMO_ADMIN_PASSWORD;
fs.mkdirSync(cfg.dataDir, { recursive: true });
fs.mkdirSync(cfg.uploadsDir, { recursive: true });
initLogger(cfg.logsDir);
process.env.LOG_STDOUT = process.env.LOG_STDOUT || 'false';
initDb(cfg.dbPath);
await ensureInitialAdmin({ dataDir: cfg.dataDir });
const dbc = getDb();
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const hours = (n) => n * 3600 * 1000;
const days = (n) => n * 24 * 3600 * 1000;

// ---------------------------------------------------------------------------
// Структура
// ---------------------------------------------------------------------------
const unitDefs = [
  { key: 'digital', name: 'Департамент цифрового развития', type: 'department', parent: null, head: 'd.orlov', sort: 1, description: 'Цифровые продукты, данные и внутренние сервисы компании.' },
  { key: 'product', name: 'Направление внутренних продуктов', type: 'direction', parent: 'digital', head: 'm.volkova', sort: 1, description: 'Развиваем корпоративные инструменты, с которыми сотрудники работают каждый день.' },
  { key: 'wiki', name: 'Отдел корпоративной вики', type: 'division', parent: 'product', head: 'a.smirnov', sort: 1, description: 'Единая база знаний, стандарты оформления и обучение авторов.' },
  { key: 'support', name: 'Отдел внутренней поддержки', type: 'division', parent: 'product', head: 'e.morozova', sort: 2, description: 'Первая линия поддержки внутренних сервисов и база типовых решений.' },
  { key: 'data', name: 'Направление данных и аналитики', type: 'direction', parent: 'digital', head: 's.volkov', sort: 2, description: 'Сбор, качество и визуализация данных для управленческих решений.' },
  { key: 'analytics', name: 'Отдел аналитики', type: 'division', parent: 'data', head: 'm.zaytseva', sort: 1, description: 'Бизнес-аналитика, дашборды и методики расчёта показателей.' },
  { key: 'dataeng', name: 'Отдел инженерии данных', type: 'division', parent: 'data', head: 'n.frolov', sort: 2, description: 'Хранилище, потоки данных и мониторинг качества.' },
  { key: 'operations', name: 'Департамент операционной деятельности', type: 'department', parent: null, head: 'o.vinogradova', sort: 2, description: 'Клиентский сервис, качество и развитие людей.' },
  { key: 'client', name: 'Направление клиентского сервиса', type: 'direction', parent: 'operations', head: 'v.lebedev', sort: 1, description: 'Поддержка клиентов, стандарты обслуживания и улучшение клиентского пути.' },
  { key: 'quality', name: 'Отдел качества', type: 'division', parent: 'client', head: 't.romanova', sort: 1, description: 'Контроль качества обращений, аудит и работа с обратной связью.' },
  { key: 'learning', name: 'Отдел обучения', type: 'division', parent: 'client', head: 'n.krylova', sort: 2, description: 'Адаптация, корпоративные программы и развитие компетенций.' },
];

const userDefs = [
  { login: 'd.orlov', name: 'Дмитрий Орлов', title: 'Директор по цифровому развитию', role: 'manager', unit: 'digital' },
  { login: 'm.volkova', name: 'Марина Волкова', title: 'Руководитель направления внутренних продуктов', role: 'manager', unit: 'product' },
  { login: 'a.smirnov', name: 'Алексей Смирнов', title: 'Руководитель отдела корпоративной вики', role: 'manager', unit: 'wiki' },
  { login: 'e.morozova', name: 'Елена Морозова', title: 'Руководитель отдела внутренней поддержки', role: 'manager', unit: 'support' },
  { login: 's.volkov', name: 'Сергей Волков', title: 'Руководитель направления данных и аналитики', role: 'manager', unit: 'data' },
  { login: 'm.zaytseva', name: 'Мария Зайцева', title: 'Руководитель отдела аналитики', role: 'manager', unit: 'analytics' },
  { login: 'n.frolov', name: 'Никита Фролов', title: 'Руководитель отдела инженерии данных', role: 'manager', unit: 'dataeng' },
  { login: 'o.vinogradova', name: 'Ольга Виноградова', title: 'Директор по операционной деятельности', role: 'manager', unit: 'operations' },
  { login: 'v.lebedev', name: 'Виктор Лебедев', title: 'Руководитель направления клиентского сервиса', role: 'manager', unit: 'client' },
  { login: 't.romanova', name: 'Татьяна Романова', title: 'Руководитель отдела качества', role: 'manager', unit: 'quality' },
  { login: 'n.krylova', name: 'Наталья Крылова', title: 'Руководитель отдела обучения', role: 'manager', unit: 'learning' },
  { login: 'a.petrova', name: 'Анна Петрова', title: 'Ведущий технический писатель', role: 'employee', unit: 'wiki' },
  { login: 'i.sokolov', name: 'Иван Соколов', title: 'Специалист по внутренним коммуникациям', role: 'employee', unit: 'wiki' },
  { login: 'o.kuznetsova', name: 'Ольга Кузнецова', title: 'Системный аналитик', role: 'employee', unit: 'wiki' },
  { login: 'p.nikitin', name: 'Павел Никитин', title: 'Специалист первой линии поддержки', role: 'employee', unit: 'support' },
  { login: 'd.lebedeva', name: 'Дарья Лебедева', title: 'Старший специалист поддержки', role: 'employee', unit: 'support' },
  { login: 'a.belov', name: 'Артём Белов', title: 'Аналитик данных', role: 'employee', unit: 'analytics' },
  { login: 's.grigorieva', name: 'София Григорьева', title: 'BI-разработчик', role: 'employee', unit: 'analytics' },
  { login: 'r.kozlov', name: 'Роман Козлов', title: 'Инженер данных', role: 'employee', unit: 'dataeng' },
  { login: 'e.soloveva', name: 'Екатерина Соловьёва', title: 'QA-инженер данных', role: 'employee', unit: 'dataeng' },
  { login: 'm.orlov', name: 'Максим Орлов', title: 'Специалист контроля качества', role: 'employee', unit: 'quality' },
  { login: 'y.sergeeva', name: 'Юлия Сергеева', title: 'Аналитик качества', role: 'employee', unit: 'quality' },
  { login: 'k.makarov', name: 'Кирилл Макаров', title: 'Методист отдела обучения', role: 'employee', unit: 'learning' },
  { login: 'a.fedorova', name: 'Алина Фёдорова', title: 'Специалист по адаптации', role: 'employee', unit: 'learning' },
];

const unitIds = {};
const adminRow = dbc.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get();
dbc.prepare("UPDATE users SET full_name = ?, title = ?, email = ?, must_change_password = 0 WHERE id = ?").run('Администратор КорпВики', 'Администратор системы', 'admin@corp.local', adminRow.id);
for (const u of unitDefs) {
  const res = dbc
    .prepare('INSERT INTO units (name, type, description, parent_id, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(u.name, u.type, u.description, u.parent ? unitIds[u.parent] : null, u.sort, iso(now - days(60)), iso(now - days(30)));
  unitIds[u.key] = Number(res.lastInsertRowid);
  audit({ actor: adminRow, action: 'unit.created', category: 'structure', entityType: 'unit', entityId: unitIds[u.key], message: `Создано подразделение «${u.name}»`, metadata: { seed: true } });
}

const userHash = await hashPassword(DEMO_USER_PASSWORD);
const userIds = {};
for (const u of userDefs) {
  const emailLocal = u.login;
  const email = `${emailLocal}@corp.local`;
  const unitId = unitIds[u.unit];
  const res = dbc
    .prepare(
      `INSERT INTO users (login, full_name, title, email, role, unit_id, password_hash, must_change_password, is_active, password_changed_at, created_at, updated_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?, ?)`
    )
    .run(u.login, u.name, u.title, email, u.role, unitId, userHash, iso(now - days(45)), iso(now - days(45)), iso(now - days(45)), adminRow.id);
  userIds[u.login] = Number(res.lastInsertRowid);
  audit({ actor: adminRow, action: 'user.created', category: 'users', entityType: 'user', entityId: userIds[u.login], message: `Создан пользователь «${u.name}» (${u.role === 'manager' ? 'Руководитель' : 'Сотрудник'})`, metadata: { seed: true } });
}
for (const u of unitDefs) {
  const headId = userIds[u.head];
  dbc.prepare('UPDATE units SET head_user_id = ? WHERE id = ?').run(headId, unitIds[u.key]);
}

const actor = (login) => getUser(userIds[login]);

// ---------------------------------------------------------------------------
// Метки: часть — глобальные (их создаёт администратор), остальные — локальные
// для подразделения статьи. Так демо показывает оба уровня и их сочетание.
// ---------------------------------------------------------------------------
const GLOBAL_TAG_NAMES = new Set([
  'инструкция', 'регламент', 'аналитика', 'поддержка', 'обучение', 'безопасность',
  'онбординг', 'отчётность', 'практика', 'шаблон', 'данные', 'процесс',
]);
const seedTagCache = new Map();

function seedTagIds(tags, unitKey) {
  const unitId = unitIds[unitKey];
  const result = [];
  for (const raw of tags || []) {
    let parsed;
    try { parsed = normalizeTagName(raw); } catch { continue; }
    const targetUnit = GLOBAL_TAG_NAMES.has(parsed.nameKey) ? 0 : unitId;
    const cacheKey = `${targetUnit}:${parsed.nameKey}`;
    let id = seedTagCache.get(cacheKey);
    if (!id) {
      let row = dbc.prepare('SELECT id FROM tags WHERE unit_id = ? AND name_key = ?').get(targetUnit, parsed.nameKey);
      if (!row) {
        const res = dbc
          .prepare('INSERT INTO tags (name, name_key, unit_id, description, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(parsed.name, parsed.nameKey, targetUnit, targetUnit === 0 ? 'Общая метка для статей всех подразделений' : '', adminRow.id, iso(now - days(50)), iso(now - days(30)));
        row = { id: Number(res.lastInsertRowid) };
        audit({
          actor: adminRow,
          action: 'tag.created',
          category: 'tags',
          entityType: 'tag',
          entityId: row.id,
          message: targetUnit === 0 ? `Создана глобальная метка «${parsed.name}»` : `Создана локальная метка «${parsed.name}»`,
          metadata: { seed: true, unitId: targetUnit },
        });
      }
      id = row.id;
      seedTagCache.set(cacheKey, id);
    }
    if (!result.includes(id)) result.push(id);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Вспомогательные функции для статей и вложений
// ---------------------------------------------------------------------------
function addAttachmentDirect(articleId, fileName, mime, buffer, uploadedBy) {
  const storedName = `${crypto.randomUUID()}.bin`;
  fs.writeFileSync(path.join(cfg.uploadsDir, storedName), buffer);
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');
  const res = dbc
    .prepare('INSERT INTO attachments (article_id, original_name, stored_name, mime, size, sha256, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(articleId, fileName, storedName, mime, buffer.length, hash, uploadedBy, iso(now));
  audit({ actor: getUser(uploadedBy), action: 'attachment.uploaded', category: 'files', entityType: 'attachment', entityId: Number(res.lastInsertRowid), message: `Загружено вложение «${fileName}» к статье #${articleId} (демо-данные)`, metadata: { articleId, fileName, seed: true } });
  return Number(res.lastInsertRowid);
}

function replaceImagePlaceholders(articleId, replacements) {
  let article = getArticle(articleId);
  let newContent = article.content;
  for (const { token, markdown } of replacements) {
    newContent = newContent.split(token).join(markdown);
  }
  if (newContent !== article.content) {
    dbc.prepare('UPDATE articles SET content = ? WHERE id = ?').run(newContent, articleId);
    dbc.prepare('UPDATE article_revisions SET content = ? WHERE article_id = ?').run(newContent, articleId);
  }
}

function setDates(articleId, { createdAt, submittedAt = null, reviewedAt = null, publishedAt = null, updatedAt = null }) {
  dbc.prepare('UPDATE articles SET created_at = ?, submitted_at = ?, reviewed_at = ?, published_at = ?, first_published_at = ?, updated_at = ? WHERE id = ?')
    .run(iso(createdAt), submittedAt ? iso(submittedAt) : null, reviewedAt ? iso(reviewedAt) : null, publishedAt ? iso(publishedAt) : null, publishedAt ? iso(publishedAt) : null, iso(updatedAt ?? publishedAt ?? submittedAt ?? createdAt), articleId);
  if (publishedAt) {
    dbc.prepare('UPDATE article_revisions SET created_at = ?, published_at = ? WHERE article_id = ?').run(iso(publishedAt - hours(2)), iso(publishedAt), articleId);
    dbc.prepare('UPDATE publication_events SET published_at = ? WHERE article_id = ?').run(iso(publishedAt), articleId);
    dbc.prepare('UPDATE notifications SET created_at = ? WHERE article_id = ?').run(iso(publishedAt), articleId);
  }
}

function savePublished(def) {
  const author = actor(def.author);
  const publishedAt = now - days(def.daysAgo) - hours(3);
  const createdAt = publishedAt - days(2);
  let article = createArticle(author, {
    unit_id: unitIds[def.unit],
    title: def.title,
    summary: def.summary,
    content: def.content,
    tag_ids: seedTagIds(def.tags, def.unit),
    tags: def.tags,
    read_policy: def.read_policy || { level: 'all' },
    export_policy: def.export_policy || { level: 'unit' },
    files_policy: def.files_policy || { level: 'unit' },
  }, {});
  article = updateArticleDraft(author, article, {}, {});
  const result = submitArticle(author, article, {});
  let finalArticle = getArticle(article.id);
  if (result.status === 'pending') {
    const reviewer = actor(def.reviewer);
    approvePendingArticle(reviewer, finalArticle, def.reviewComment || 'Проверено, публикуем.', {});
    finalArticle = getArticle(article.id);
  }
  // Вложения и замена токенов в тексте.
  if (def.images?.length) {
    const replacements = [];
    for (const img of def.images) {
      const buffer = fs.readFileSync(path.join(__dirname, 'demo-assets', img.file));
      const attId = addAttachmentDirect(article.id, img.file, 'image/png', buffer, author.id);
      replacements.push({ token: img.token, markdown: `![${img.alt}](/api/attachments/${attId})` });
    }
    replaceImagePlaceholders(article.id, replacements);
  }
  if (def.textAttachment) {
    const buffer = Buffer.from(def.textAttachment.content, 'utf8');
    addAttachmentDirect(article.id, def.textAttachment.name, 'text/plain; charset=utf-8', buffer, author.id);
  }
  setDates(article.id, { createdAt, submittedAt: publishedAt - hours(4), reviewedAt: publishedAt, publishedAt, updatedAt: publishedAt });
  return getArticle(article.id);
}

function savePending(def) {
  const author = actor(def.author);
  const submittedAt = now - (def.hoursAgo ? hours(def.hoursAgo) : days(def.daysAgo || 1));
  let article = createArticle(author, {
    unit_id: unitIds[def.unit],
    title: def.title,
    summary: def.summary,
    content: def.content,
    tag_ids: seedTagIds(def.tags, def.unit),
    tags: def.tags,
    read_policy: def.read_policy || { level: 'all' },
    export_policy: def.export_policy || { level: 'unit' },
    files_policy: def.files_policy || { level: 'unit' },
  }, {});
  submitArticle(author, article, {});
  setDates(article.id, { createdAt: submittedAt - days(1), submittedAt, updatedAt: submittedAt });
  return getArticle(article.id);
}

function saveRejected(def) {
  const author = actor(def.author);
  const reviewedAt = now - days(def.daysAgo) - hours(2);
  const submittedAt = reviewedAt - hours(6);
  const article = createArticle(author, {
    unit_id: unitIds[def.unit], title: def.title, summary: def.summary, content: def.content, tag_ids: seedTagIds(def.tags, def.unit), tags: def.tags,
  }, {});
  submitArticle(author, article, {});
  rejectPendingArticle(actor(def.reviewer), getArticle(article.id), def.reviewComment, {});
  setDates(article.id, { createdAt: reviewedAt - days(2), submittedAt, reviewedAt, updatedAt: reviewedAt });
  return getArticle(article.id);
}

function saveDraft(def) {
  const author = actor(def.author);
  const createdAt = now - days(def.daysAgo) - hours(1);
  const article = createArticle(author, {
    unit_id: unitIds[def.unit], title: def.title, summary: def.summary, content: def.content, tag_ids: seedTagIds(def.tags, def.unit), tags: def.tags,
  }, {});
  setDates(article.id, { createdAt, updatedAt: createdAt + hours(1) });
  return getArticle(article.id);
}

// ---------------------------------------------------------------------------
// Статьи
// ---------------------------------------------------------------------------
const A = {};

A.wikiGuide = savePublished({
  author: 'a.petrova', unit: 'wiki', daysAgo: 1.2, reviewer: 'a.smirnov',
  title: 'Как оформить статью в КорпВики: чек-лист автора',
  summary: 'Практическое руководство: структура материала, оформление, вложения и путь от черновика до публикации.',
  tags: ['инструкция', 'оформление', 'гайд', 'для авторов'],
  read_policy: { level: 'all' }, export_policy: { level: 'unit' }, files_policy: { level: 'unit' },
  images: [{ token: '{{IMG_WIKI_FLOW}}', file: 'wiki-flow.png', alt: 'Путь статьи: черновик, проверка руководителем, публикация и уведомление читателей' }],
  content: `КорпВики — общее пространство знаний компании. Здесь каждый сотрудник может описать процесс, поделиться инструкцией или сохранить опыт команды. Чтобы материал было легко читать и находить, придерживайтесь нескольких правил.

## Путь статьи

Статья проходит четыре шага: **черновик → проверка руководителем → публикация → уведомление читателей**. Сотрудник создаёт материал только от своего имени и в своём подразделении. Руководитель допускает статью к публикации или возвращает её с комментариями.

{{IMG_WIKI_FLOW}}

> [!NOTE]
> Пока статья находится на модерации, её видят только автор и проверяющий. После публикации она появляется в разделе подразделения, а коллегам, у которых есть доступ, приходит значок непрочитанной статьи.

## Структура хорошего материала

| Раздел | Что раскрыть | Пример |
|---|---|---|
| Заголовок | Суть и пользу статьи | «Как оформить статью: чек-лист автора» |
| Введение | Контекст и кому адресован материал | «Для сотрудников, которые впервые пишут в базу знаний» |
| Основная часть | Шаги, правила, примеры | Нумерованные инструкции и таблицы |
| Завершение | Что сделать дальше, к кому обратиться | Ссылки на регламент и ответственного |

## Чек-лист перед отправкой

- [x] Заголовок конкретный и понятный без контекста
- [x] Первый абзац объясняет, зачем читать статью
- [x] Шаги пронумерованы, у каждого есть ожидаемый результат
- [x] Термины расшифрованы при первом упоминании
- [x] Таблицы и списки используются там, где они уместнее сплошного текста
- [ ] Вложения подписаны, а изображения сопровождаются альтернативным текстом
- [ ] Проверены опечатки и единообразие названий

## Как использовать разметку

В редакторе доступна панель форматирования: заголовки, полужирный текст, списки, цитаты, таблицы, код и ссылки. Для важных предупреждений используйте блоки-подсказки:

> [!WARNING]
> Не публикуйте в статьях пароли, персональные данные клиентов и сведения, составляющие коммерческую тайну. Для конфиденциальных материалов настройте видимость статьи и вложений.

## Что дальше

Если после публикации понадобилось уточнить текст, сотрудник отправляет предложение изменения руководителю. Опубликованная версия при этом остаётся доступной читателям. Администратор и руководитель могут внести правку напрямую — все версии сохраняются в истории.`,
});

A.publishingRules = savePublished({
  author: 'i.sokolov', unit: 'wiki', daysAgo: 3.4, reviewer: 'a.smirnov',
  title: 'Регламент согласования публикаций',
  summary: 'Кто проверяет статьи, в какие сроки и что делать, если материал отклонён.',
  tags: ['регламент', 'модерация', 'публикации'],
  reviewComment: 'Согласовано. Добавил сроки проверки — это важно для авторов.',
  content: `Регламент определяет единый порядок проверки материалов перед публикацией в корпоративной вики.

## Роли в процессе

- **Сотрудник** создаёт черновик, готовит текст и вложения, отправляет статью на проверку руководителю своего отдела.
- **Руководитель отдела** проверяет материалы сотрудников, одобряет их или отклоняет с комментариями.
- **Руководитель вышестоящего подразделения** проверяет статьи руководителей подчинённых подразделений — по той же модели «руководитель — сотрудник».
- **Администратор** публикует свои материалы без проверки и может модерировать любую статью.

## Сроки проверки

| Тип материала | Рекомендуемый срок | Кто проверяет |
|---|---|---|
| Новая статья сотрудника | до 2 рабочих дней | руководитель отдела |
| Статья руководителя отдела | до 3 рабочих дней | руководитель направления |
| Срочная новость или регламент | в день обращения | руководитель отдела |

## Если статья отклонена

Руководитель обязан указать, что именно нужно исправить: структуру, факты, оформление или настройки доступа. Автор вносит правки и отправляет материал повторно. История решений и комментариев сохраняется в журнале действий.

> [!TIP]
> Перед отправкой проверьте чек-лист из статьи «Как оформить статью в КорпВики». Это заметно сокращает число возвратов на доработку.`,
});

A.productMap = savePublished({
  author: 'm.volkova', unit: 'product', daysAgo: 6.2, reviewer: 'd.orlov',
  title: 'Карта внутренних продуктов: как устроено направление',
  summary: 'Обзор четырёх внутренних продуктов, их владельцев и точек интеграции.',
  tags: ['продукты', 'направление', 'карта'],
  reviewComment: 'Хорошая обзорная статья для онбординга.',
  images: [{ token: '{{IMG_PRODUCT_MAP}}', file: 'product-map.png', alt: 'Карта внутренних продуктов: КорпВики, портал заявок, база знаний поддержки, панель руководителя и обучение' }],
  content: `Направление внутренних продуктов развивает инструменты, которые помогают сотрудникам быстрее выполнять повседневные задачи. В 2026 году в контуре направления четыре продукта.

{{IMG_PRODUCT_MAP}}

## Продукты и владельцы

| Продукт | Для кого | Владелец | Ключевая метрика |
|---|---|---|---|
| КорпВики | все сотрудники | Алексей Смирнов | доля материалов, прошедших проверку с первого раза |
| Портал заявок | административные подразделения | Ирина Громова | среднее время согласования заявки |
| База знаний поддержки | первая линия | Елена Морозова | доля обращений, решённых без эскалации |
| Панель руководителя | руководители направлений | Марина Волкова | недельная активная аудитория |

## Точки интеграции

Все продукты используют единый вход и общий справочник подразделений. КорпВики является источником знаний для портала заявок и базы поддержки: сотрудники ссылаются на инструкции вместо дублирования текста.

> [!IMPORTANT]
> При изменении названия подразделения или руководителя обновите карту продуктов и сообщите владельцу затронутого продукта.`,
});

A.strategy = savePublished({
  author: 'd.orlov', unit: 'digital', daysAgo: 9.3, reviewer: null,
  title: 'Стратегия развития базы знаний на 2027 год',
  summary: 'Цели, показатели и ключевые инициативы: от роста числа авторов до повторного использования знаний.',
  tags: ['стратегия', '2027', 'планы', 'знания'],
  content: `Стратегия задаёт направление развития корпоративной базы знаний на следующий год. Она опирается на обратную связь авторов и читателей, результаты аудита контента и лучшие практики внутренних продуктов.

## Цели

1. **Знания под рукой.** Нужный ответ находится в КорпВики не дольше чем за две минуты.
2. **Больше авторов.** Каждое подразделение имеет не менее двух сотрудников, регулярно публикующих материалы.
3. **Актуальность.** Критичные регламенты пересматриваются не реже одного раза в год.
4. **Повторное использование.** Команды ссылаются на общие статьи вместо создания дублей.

## Показатели

| Показатель | Базовое значение | Цель 2027 |
|---|---|---|
| Опубликовано статей за квартал | 42 | 90 |
| Доля статей, одобренных с первого раза | 61% | 80% |
| Доля прочитанных уведомлений за 7 дней | 48% | 75% |
| Удовлетворённость поиском | 3,7 из 5 | 4,3 из 5 |

## Ключевые инициативы

- Обучение авторов и короткие видеоинструкции по оформлению.
- Шаблоны для регламентов, инструкций и разборов инцидентов.
- Расширение прав руководителей подразделений и прозрачные очереди модерации.
- Пилот ИИ-помощника для проверки структуры и стиля текста.

> [!NOTE]
> Стратегия обсуждалась с руководителями направлений. Предложения можно направить через предложение изменения статьи или руководителю направления.`,
});

A.supportFaq = savePublished({
  author: 'd.lebedeva', unit: 'support', daysAgo: 2.3, reviewer: 'e.morozova',
  title: 'Типовые обращения и быстрые ответы',
  summary: 'Подборка частых вопросов первой линии: доступы, заявки, оборудование и сроки.',
  tags: ['поддержка', 'FAQ', 'скрипты'],
  content: `Эта памятка помогает первой линии отвечать на типовые вопросы без эскалации. Перед ответом проверьте актуальность заявки в портале.

## Частые вопросы

| Вопрос | Что ответить | Куда направить |
|---|---|---|
| Не приходит письмо с кодом входа | Проверить папку «Спам» и корпоративный адрес; повторить отправку через 60 секунд | Если не помогло — заявка в портал |
| Нет доступа к разделу КорпВики | Уточнить подразделение и роль; статья может быть ограничена автором | Руководитель подразделения |
| Заявка висит «В работе» больше двух дней | Проверить исполнителя и последний комментарий | Ответственный за процесс |
| Забыт пароль от внутреннего сервиса | Направить на самостоятельное восстановление | Администратор сервиса |

## Принципы ответа

- Сначала поблагодарите за обращение и повторите вопрос своими словами.
- Дайте одно конкретное следующее действие, а не общую инструкцию.
- Если вопрос требует данных другого сотрудника, не пересылайте обращение без необходимости.

> [!WARNING]
> Не сообщайте в переписке пароли, коды подтверждения и полные номера документов. Для проверки личности используйте штатные вопросы.`,
});

A.sla = savePublished({
  author: 'a.belov', unit: 'analytics', daysAgo: 12.1, reviewer: 'm.zaytseva',
  title: 'Дашборд SLA: методика расчёта',
  summary: 'Как считается соблюдение SLA по обращениям и какие ограничения важно учитывать при чтении дашборда.',
  tags: ['SLA', 'дашборд', 'аналитика', 'метрики'],
  reviewComment: 'Методика согласована с владельцем процесса.',
  content: `Дашборд SLA показывает долю обращений, решённых в согласованный срок. Чтобы показатели разных месяцев были сопоставимы, используйте единую методику.

## Формула

~~~text
SLA, % = обращения, решённые в срок / все закрытые обращения × 100
~~~

В расчёт включаются обращения, закрытые за период. Обращения в статусе «Ожидает клиента» исключаются из знаменателя, но отражаются отдельной строкой.

## Правила отнесения к периоду

- Дата закрытия — дата перехода в финальный статус.
- Часовой пояс — локальное время подразделения.
- Дубликаты объединяются по родительскому обращению.
- Отменённые клиентом обращения не учитываются.

## Пример

| Показатель | Январь | Февраль | Комментарий |
|---|---|---|---|
| Закрыто обращений | 1 240 | 1 318 | рост на 6% |
| Решено в срок | 1 116 | 1 198 | 90,0% и 90,9% |
| Ожидает клиента | 84 | 96 | исключено из знаменателя |

> [!TIP]
> Если значение отличается от прошлой версии отчёта, проверьте фильтр по дате закрытия и список исключённых статусов.`,
});

A.supportScripts = savePublished({
  author: 'p.nikitin', unit: 'support', daysAgo: 5.1, reviewer: 'e.morozova',
  title: 'Работа с обращениями: скрипты и шаблоны',
  summary: 'Готовые формулировки для первой линии поддержки и шаблон ответа, который можно сохранить себе.',
  tags: ['поддержка', 'шаблоны', 'скрипты', 'вложения'],
  read_policy: { level: 'all' }, export_policy: { level: 'management' }, files_policy: { level: 'author' },
  textAttachment: {
    name: 'Шаблон ответа клиенту.txt',
    content: 'Здравствуйте, {имя}!\n\nСпасибо за обращение. Мы проверили информацию: {краткий итог проверки}.\n\nЧто нужно сделать дальше: {одно конкретное действие}.\nЕсли вопрос останется открытым, ответьте на это письмо — мы продолжим разбираться.\n\nС уважением,\n{имя специалиста}\nСлужба внутренней поддержки\n',
  },
  content: `Скрипты помогают выдержать единый тон и не упустить важные детали в разговоре. Адаптируйте формулировки под ситуацию, сохраняя структуру.

## Приветствие и уточнение

> Здравствуйте! Меня зовут {имя}, я из службы внутренней поддержки. Подскажите, пожалуйста, в каком сервисе возникла сложность и что вы уже пробовали сделать?

## Если информации недостаточно

> Чтобы мы могли помочь быстрее, пришлите, пожалуйста, {скриншот ошибки / номер заявки / время возникновения}. Это позволит нам проверить журнал событий и не возвращаться к вопросу повторно.

## Если вопрос вне зоны поддержки

> Этот вопрос находится в зоне ответственности {подразделение}. Я зафиксировал обращение и передал его коллегам; ответ придёт в этой же заявке. Если ситуация срочная, напишите нам, и мы ускорим передачу.

## Шаблон ответа

Во вложении — готовый шаблон письма. Он доступен для скачивания только автору статьи и администратору: так мы защищаем внутренние формулировки от бесконтрольного распространения. Если шаблон нужен вашей команде, попросите автора открыть к нему доступ или создайте собственную версию.

> [!IMPORTANT]
> Не обещайте сроки, которые не зафиксированы в SLA. Если решение зависит от другого подразделения, укажите ответственного и способ связаться с ним.`,
});

A.onboarding = savePublished({
  author: 'k.makarov', unit: 'learning', daysAgo: 16.2, reviewer: 'n.krylova',
  title: 'Программа адаптации нового сотрудника',
  summary: 'План первых 30 дней: знакомство с компанией, инструментами и командой.',
  tags: ['адаптация', 'онбординг', 'обучение'],
  content: `Программа помогает новому сотруднику последовательно погрузиться в работу и не потеряться в первые недели. Ответственными остаются руководитель и наставник.

## Первые три дня

- Оформление доступов и знакомство с рабочим местом.
- Встреча с руководителем: цели на испытательный срок и ожидания.
- Прохождение обязательных инструкций по охране труда и информационной безопасности.
- Экскурсия по подразделению и знакомство с командой.

## Первая неделя

| День | Тема | Формат | Ответственный |
|---|---|---|---|
| 4 | Продукты и клиенты компании | встреча | руководитель |
| 5 | Инструменты и регламенты | самостоятельное изучение | наставник |
| 6 | Первая рабочая задача | практика | наставник |
| 7 | Обратная связь по итогам недели | встреча 1:1 | руководитель |

## Первый месяц

К концу 30-го дня сотрудник должен понимать зону ответственности, знать ключевые регламенты и иметь опыт выполнения типовых задач. Наставник фиксирует прогресс в чек-листе адаптации.

> [!TIP]
> Новому сотруднику полезно завести личную заметку в КорпВики: что уже понятно, какие вопросы остались и к кому обращаться. Через месяц эта заметка поможет дополнить программу адаптации.`,
});

A.qualityChecklist = savePublished({
  author: 'm.orlov', unit: 'quality', daysAgo: 20.4, reviewer: 't.romanova',
  title: 'Чек-лист приёмки обращений',
  summary: 'Единый список проверок для оценки качества обработки обращений первой линией.',
  tags: ['качество', 'чек-лист', 'обращения'],
  content: `Чек-лист применяется при выборочной проверке обращений. Оценка выставляется по каждому пункту, итоговый балл обсуждается с руководителем группы.

## Обязательные проверки

- [x] Приветствие содержит имя специалиста и название поддержки
- [x] Вопрос клиента переформулирован и подтверждён
- [x] Указано конкретное следующее действие и срок
- [x] Проверена корректность персональных данных в ответе
- [x] Заявка переведена в корректный статус
- [ ] Если вопрос вне компетенции — оформлена передача ответственному
- [ ] Комментарий специалиста понятен без дополнительного контекста

## Шкала оценки

| Баллы | Оценка | Действие |
|---|---|---|
| 7 из 7 | Отлично | можно использовать как образец |
| 5–6 | Хорошо | разобрать одну зону роста на встрече |
| 3–4 | Требует внимания | повторное обучение и контрольная проверка |
| 0–2 | Критично | разбор с руководителем в течение 2 дней |

> [!NOTE]
> Цель проверки — помочь специалисту вырасти, а не найти виноватого. Формулируйте замечания через конкретное действие и ожидаемый результат.`,
});

A.monitoring = savePublished({
  author: 'r.kozlov', unit: 'dataeng', daysAgo: 24.1, reviewer: 'n.frolov',
  title: 'Мониторинг качества данных: основные метрики',
  summary: 'Внутренняя методика инженерии данных: полнота, свежесть, уникальность и валидность.',
  tags: ['данные', 'мониторинг', 'качество', 'метрики'],
  reviewComment: 'Проверено. Доступ ограничен командами данных — так и задумано.',
  read_policy: { level: 'custom', unit_ids: ['analytics', 'dataeng'].map((k) => unitIds[k]), user_ids: [] },
  export_policy: { level: 'custom', unit_ids: ['analytics', 'dataeng'].map((k) => unitIds[k]), user_ids: [] },
  files_policy: { level: 'custom', unit_ids: ['analytics', 'dataeng'].map((k) => unitIds[k]), user_ids: [] },
  content: `Мониторинг качества данных помогает заметить проблему до того, как она повлияет на отчётность. Для каждого набора данных определены владелец, порог и действие при срабатывании алерта.

## Основные метрики

| Метрика | Определение | Пример порога |
|---|---|---|
| Полнота | доля непустых обязательных полей | не ниже 99,5% |
| Свежесть | задержка загрузки последней партии | не более 60 минут |
| Уникальность | доля дубликатов по бизнес-ключу | не более 0,1% |
| Валидность | доля значений, прошедших справочник | не ниже 99,9% |

## Как реагировать на алерт

1. Проверить журнал загрузки и последние изменения схемы.
2. Оценить влияние на дашборды и отчётность.
3. Уведомить владельца данных, если отклонение сохраняется более часа.
4. Зафиксировать инцидент и причину в еженедельном обзоре.

> [!CAUTION]
> Эта статья видна только сотрудникам направлений данных и аналитики, а также администратору. Не пересылайте дашборды с детальными порогами за пределы команд без согласования с владельцем данных.`,
});

A.diag = savePublished({
  author: 'e.soloveva', unit: 'dataeng', daysAgo: 10.4, reviewer: 'n.frolov',
  title: 'Скрипт первичной диагностики инцидента',
  summary: 'Минимальный набор SQL-проверок, чтобы понять масштаб и вероятную причину сбоя загрузки.',
  tags: ['инциденты', 'SQL', 'диагностика', 'данные'],
  content: `При инциденте загрузки важно быстро понять, затронута ли одна партия или весь поток. Начните с трёх проверок.

## Проверка последней успешной загрузки

~~~sql
SELECT dataset, MAX(loaded_at) AS last_success
FROM load_history
WHERE status = 'success'
GROUP BY dataset
ORDER BY last_success;
~~~

## Проверка объёма и дублей

~~~sql
SELECT COUNT(*) AS rows_total,
       COUNT(DISTINCT business_key) AS rows_unique
FROM raw_orders
WHERE load_date = CURRENT_DATE;
~~~

## Что делать дальше

- Если последняя успешная загрузка старше SLA — откройте инцидент и уведомите владельца данных.
- Если объём отличается от обычного более чем на 20% — проверьте источник и окно загрузки.
- Если причина не очевидна, приложите результат запросов к обращению.

> [!WARNING]
> Запускайте диагностические запросы только в режиме чтения. Не изменяйте данные в промышленных таблицах во время разбора инцидента.`,
});

// Pending articles: разные проверяющие, включая руководителей подчинённых подразделений.
A.pendingAuthors = savePending({
  author: 'o.kuznetsova', unit: 'wiki', daysAgo: 1.3,
  title: 'Регламент онбординга новых авторов',
  summary: 'Черновик регламента: как новый автор проходит обучение и публикует первую статью.',
  tags: ['онбординг', 'авторы', 'регламент'],
  content: `Предлагаю закрепить единый порядок ввода новых авторов в КорпВики. Документ описывает роли, сроки и минимальные требования к первой публикации.

## Этапы

1. Знакомство с чек-листом автора и правилами видимости.
2. Черновик первой статьи под руководством наставника.
3. Проверка руководителем и публикация.

## Требования к первой статье

- Материал относится к задачам подразделения.
- Есть пример или практическая инструкция.
- Указаны ответственные и актуальные ссылки.

> [!NOTE]
> Черновик находится на согласовании у руководителя отдела. После получения замечаний автор доработает текст и отправит повторно.`,
});

A.pendingDataQuality = savePending({
  author: 'm.zaytseva', unit: 'analytics', daysAgo: 1.1,
  title: 'Методика оценки качества данных',
  summary: 'Как отдел аналитики предлагает измерять качество данных в продуктовых отчётах.',
  tags: ['данные', 'качество', 'методика'],
  content: `Методика описывает единый способ оценки качества данных для отчётов направления. Она дополняет технический мониторинг и связывает его с потребностями бизнеса.

## Уровни оценки

| Уровень | Что оцениваем | Ответственный |
|---|---|---|
| Технический | полнота, свежесть, дубли | инженерия данных |
| Бизнесовый | соответствие правилам и справочникам | аналитика |
| Потребительский | понятность и полнота дашборда | владелец продукта |

## Периодичность

Оценка проводится ежемесячно по критичным наборам данных. Результаты обсуждаются на общем обзоре направлений.

> [!IMPORTANT]
> Статья отправлена на проверку руководителю направления данных и аналитики.`,
});

A.pendingNaming = savePending({
  author: 'a.smirnov', unit: 'wiki', daysAgo: 0.25,
  title: 'Правила именования статей',
  summary: 'Короткие рекомендации для авторов: как назвать статью, чтобы её легко было найти.',
  tags: ['оформление', 'заголовки', 'правила'],
  content: `Заголовок — главный ориентир в поиске и списках статей. Предлагаю закрепить несколько простых правил.

- Начинайте с сути: «Как оформить статью», а не «Статья про оформление».
- Избегайте общих слов «информация», «материал», «всё о…».
- Используйте привычные читателю термины и не сокращайте их без необходимости.
- Не включайте дату в заголовок, если статья не приурочена к событию.

## Примеры

| Было | Стало |
|---|---|
| Инструкция по работе с вики | Как оформить статью в КорпВики: чек-лист автора |
| Про отпуск | Как оформить отпуск: шаги в портале заявок |
| Важное по поддержке | Типовые обращения и быстрые ответы |

> [!NOTE]
> Это предложение руководителя отдела корпоративной вики. Материал ожидает решения руководителя направления внутренних продуктов.`,
});

A.rejectedDraft = saveRejected({
  author: 'i.sokolov', unit: 'wiki', daysAgo: 5.2, reviewer: 'a.smirnov',
  title: 'Гайд по переговоркам: чего не хватает',
  summary: 'Заметка о свободных переговорных, которую пока рано публиковать.',
  tags: ['офис', 'переговорки'],
  reviewComment: 'Не хватает конкретики и проверенных данных: в заметке указаны номера переговорных, которые уже переименованы. Добавьте актуальный список, правила бронирования и ссылку на портал. После этого статью можно отправить повторно.',
  content: `Короткая заметка о том, как искать свободные переговорные. Пока содержит только общие наблюдения и требует проверки актуальных номеров и правил бронирования.

## Что планировалось раскрыть

- Список переговорных по этажам.
- Как продлить встречу.
- Что делать, если оборудование не работает.

> [!NOTE]
> Статья возвращена автору с комментариями. После исправлений её можно отправить повторно.`,
});

A.draftRetro = saveDraft({
  author: 'a.petrova', unit: 'wiki', daysAgo: 1.3,
  title: 'Шаблон ретроспективы команды',
  summary: 'Заготовка шаблона для ежемесячной ретроспективы: что получилось, что мешало, что меняем.',
  tags: ['шаблон', 'ретроспектива', 'команда'],
  content: `Черновик шаблона для ретроспективы команды.

## Что получилось

Опишите результаты и то, что помогло их достичь.

## Что мешало

Перечислите препятствия без поиска виноватых.

## Договорённости

Зафиксируйте не более трёх действий с ответственными и сроком.`,
});

A.processTemplate = savePublished({
  author: 'a.petrova', unit: 'wiki', daysAgo: 14.2, reviewer: 'a.smirnov',
  title: 'Шаблон описания процесса',
  summary: 'Готовая структура статьи о процессе: границы, шаги, роли, риски и точки контроля.',
  tags: ['шаблон', 'процесс', 'оформление'],
  reviewComment: 'Удобный шаблон, рекомендую использовать авторам.',
  content: `Шаблон помогает описать процесс так, чтобы новый сотрудник мог выполнить его без дополнительных вопросов. Скопируйте структуру в черновик и заполните разделы.

## 1. Назначение и границы

Опишите, зачем нужен процесс, с какого события он начинается и чем заканчивается. Укажите, что в процесс не входит.

## 2. Роли и ответственность

| Роль | Ответственность | Кто исполняет |
|---|---|---|
| Инициатор | создаёт запрос | любой сотрудник |
| Исполнитель | выполняет шаги | профильное подразделение |
| Контролёр | проверяет результат | руководитель |

## 3. Шаги процесса

1. Инициатор заполняет заявку и прикладывает подтверждающие документы.
2. Исполнитель проверяет полноту данных и берёт задачу в работу.
3. Контролёр принимает результат или возвращает на доработку.
4. Итог фиксируется в заявке, инициатор получает уведомление.

## 4. Риски и точки контроля

> [!WARNING]
> Если срок согласования превышен на два рабочих дня, эскалируйте вопрос руководителю подразделения. Не пересылайте документы с персональными данными по личным каналам связи.

## 5. Частые вопросы

Добавьте вопросы, которые чаще всего задают участники процесса, и короткие ответы со ссылками на регламенты.`,
});

A.supportDuty = savePublished({
  author: 'd.lebedeva', unit: 'support', daysAgo: 7.2, reviewer: 'e.morozova',
  title: 'Памятка дежурного поддержки',
  summary: 'Что проверить в начале смены, как передавать обращения и когда эскалировать инцидент.',
  tags: ['поддержка', 'дежурство', 'инциденты'],
  content: `Памятка помогает дежурному специалисту уверенно начать смену и не потерять срочные обращения.

## Начало смены

- Проверьте очередь новых обращений и обращения с истекающим SLA.
- Просмотрите ленту инцидентов и статусы работ.
- Убедитесь, что доступны нужные инструкции в КорпВики.

## Во время смены

| Ситуация | Действие |
|---|---|
| Обращение подходит к сроку SLA | обновите статус и сообщите клиенту план |
| Проблема затрагивает нескольких пользователей | зафиксируйте инцидент и уведомите руководителя |
| Нужны данные другого подразделения | создайте связанную задачу и укажите срок |
| Вопрос вне вашей компетенции | передайте ответственному с кратким описанием |

## Передача смены

В конце смены перечислите незакрытые обращения, их статус и следующий шаг. Если обращение критичное, передайте его лично, а не только записью в системе.

> [!TIP]
> Если типовой вопрос повторяется, предложите дополнить статью «Типовые обращения и быстрые ответы» через предложение изменения.`,
});

// Предложение изменения опубликованной статьи (Анна → Алексей Смирнов).
{
  const author = actor('a.petrova');
  const proposalBase = getArticle(A.wikiGuide.id);
  const added = `${proposalBase.content}\n\n## Что делать после публикации\n\nЕсли нужно уточнить формулировки или добавить пример, отправьте предложение изменения через кнопку «Предложить изменение». Опубликованная версия останется доступной читателям до решения руководителя. Все версии сохраняются в истории статьи.`;
  const proposal = createOrUpdateProposal(author, proposalBase, {
    title: proposalBase.title,
    summary: proposalBase.summary,
    content: added,
    tags: JSON.parse(proposalBase.tags),
    comment: 'Добавила раздел про изменения после публикации — по вопросам коллег на обучении. Прошу проверить формулировки.',
  }, {});
  dbc.prepare('UPDATE edit_proposals SET created_at = ? WHERE id = ?').run(iso(now - hours(7)), proposal.id);
}

// Некоторые уведомления оставляем непрочитанными, чтобы в интерфейсе были живые значки.
const keepUnread = { admin: 3, 'a.smirnov': 4, 'a.petrova': 5, 'm.volkova': 2, 's.volkov': 2, 'd.orlov': 1 };
const allUsers = dbc.prepare('SELECT id, login FROM users').all();
const readAt = iso(now - hours(12));
for (const u of allUsers) {
  const notes = dbc.prepare('SELECT id FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC').all(u.id);
  const keep = keepUnread[u.login] ?? 0;
  for (let i = keep; i < notes.length; i += 1) {
    dbc.prepare('UPDATE notifications SET read_at = ? WHERE id = ?').run(readAt, notes[i].id);
  }
}

// Небольшая синхронизация WAL перед закрытием.
try { dbc.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* ignore */ }
closeDb();

console.log('');
console.log('Демо-данные КорпВики созданы.');
console.log('  Администратор: admin / ' + DEMO_ADMIN_PASSWORD);
console.log('  Пользователи:  *@corp.local (логины ниже), общий пароль: ' + DEMO_USER_PASSWORD);
console.log('  Руководители:  d.orlov, m.volkova, a.smirnov, e.morozova, s.volkov, m.zaytseva, n.frolov, o.vinogradova, v.lebedev, t.romanova, n.krylova');
console.log('  Сотрудники:    a.petrova, i.sokolov, o.kuznetsova, p.nikitin, d.lebedeva, a.belov, s.grigorieva, r.kozlov, e.soloveva, m.orlov, y.sergeeva, k.makarov, a.fedorova');
console.log('  Данные:        ' + cfg.dataDir);
console.log('  Для входа откройте интерфейс под логином администратора и не забудьте сменить демо-пароли перед реальным использованием.');
console.log('');

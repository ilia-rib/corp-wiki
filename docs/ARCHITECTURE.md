# Архитектура КорпВики

## Обзор

КорпВики — монолитное приложение на Node.js 24 без внешних npm-зависимостей:

```
Браузер (SPA: public/)
   │  fetch /api/* + cookie wiki_session + X-CSRF-Token
   ▼
server/index.mjs  ── HTTP, статика, CSP/заголовки, request-id, graceful shutdown
   ├─ server/api.mjs + router.mjs    JSON API, сессии, CSRF, ошибки
   ├─ server/routes/*.mjs            auth, org, users, articles, files, reports, misc
   ├─ server/permissions.mjs         иерархия, роли, проверяющие, политики
   ├─ server/articles.mjs            статьи, версии, модерация, предложения, уведомления
   ├─ server/nav.mjs                 агрегированные значки и уведомления
   ├─ server/pdf*.mjs                PDF: встроенный генератор (native) / Chromium (optional)
   ├─ server/ai.mjs                  Ollama / OpenAI-compatible адаптер (optional)
   ├─ server/audit.mjs, logger.mjs   аудит в SQLite + JSONL-логи
   └─ server/db.mjs                  node:sqlite, WAL, foreign_keys, схема
          │
          ├─ data/wiki.db (+ WAL/SHM)      SQLite
          └─ data/uploads/<uuid>.bin      вложения вне веб-корня
```

Один процесс обслуживает API и статический SPA. Внешние CDN не используются. HTTP-сервер слушает `HOST:PORT` (по умолчанию `0.0.0.0:3000`).

## Поток запроса к API

1. `index.mjs` назначает `requestId`, выставляет заголовки безопасности и передаёт `/api/*` в `handleApi()`.
2. `handleApi` находит маршрут, читает cookie сессии, проверяет idle/absolute TTL, активность пользователя и обновляет `last_seen_at`.
3. Для аутентифицированных небезопасных методов проверяется `X-CSRF-Token`. При `must_change_password` все маршруты, кроме смены пароля/выхода/`me`, отвечают `403 PASSWORD_CHANGE_REQUIRED`.
4. JSON-тело читается с лимитом 2 МБ (загрузка вложений — отдельный потоковый лимит). Для вложений маршрут объявлен `rawBody` и читает бинарный поток сам.
5. Обработчик получает `ctx` (`req`, `res`, `url`, `params`, `body`, `user`, `session`, `ip`, `requestId`).
6. Ошибки `HttpError` превращаются в `{ error: { code, message, details?, requestId } }`; непредвиденные ошибки логируются со стеком, клиент получает `500` и `requestId`.
7. На `finish` пишется строка `http.request` в JSONL-лог (метод, путь без query, статус, длительность, IP, userId, requestId).
8. Статика: файлы из `public/`; SPA-маршруты без расширения отдают `index.html`; отсутствующие ассеты — `404`.

## Хранилище данных

SQLite-схема создаётся в `server/db.mjs` (`CREATE TABLE IF NOT EXISTS`). Включены `journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout=5000`.

| Таблица | Назначение |
|---|---|
| `settings` | Внутренние пары ключ-значение. |
| `units` | Дерево подразделений: `parent_id`, `type`, `name`, `description`, `head_user_id`; руководитель хранится и в `users.unit_id`, и в `units.head_user_id`. |
| `users` | Учётные записи: `role` (`admin/manager/employee`), `unit_id`, scrypt-хеш, `must_change_password`, TOTP-секрет/флаг, счётчик и срок блокировки, статус, даты. |
| `sessions` | SHA-256-хеш токена, пользователь, CSRF-токен, `last_seen_at`, `expires_at`, IP, User-Agent. |
| `articles` | Текущие рабочие поля статьи, статус (`draft/pending/published/rejected`), метки JSON, три JSON-политики, ссылка на опубликованную ревизию, даты, проверяющий и комментарий. |
| `article_revisions` | Опубликованные версии: номер, заголовок, текст, метки, автор, редактор, `change_note`, даты. |
| `edit_proposals` | Предложения правок опубликованных статей: предлагаемые поля, комментарий, статус (`pending/approved/rejected/withdrawn`), рецензент. |
| `attachments` | Вложения: исходное имя, случайное `stored_name`, MIME, размер, SHA-256, автор загрузки. |
| `notifications` | Уникальная пара `(user_id, article_id)`, `created_at`, `read_at`. Создаётся при первой публикации. |
| `publication_events` | События `publish`/`update`: статья, ревизия, дата, автор и подразделение на момент события. Основа отчётов. |
| `audit_log` | Неизменяемый журнал действий: время, уровень, категория, действие, актор, IP, requestId, сущность, сообщение, JSON-метаданные. |

Идентификаторы и внешние ключи обеспечивают целостность. Удаление статьи каскадно удаляет ревизии, предложения, вложения, уведомления и события; файлы вложений удаляются обработчиком. Удаление подразделения запрещено, пока в нём есть дети, пользователи или статьи. Циклы при перемещении подразделений проверяются отдельно.

## Иерархия и права

`buildUnitIndex()` строит карты `id → unit` и `parent → children`. Основные функции:

- `descendantIds(unitId, index)` — поддерево (включая сам узел).
- `isAncestor(a, b, index)` — является ли `a` предком/равным `b`.
- `supervisorUserId(user, index)` — ближайший руководитель:
  - для `employee`: начинаем с собственного подразделения и поднимаемся вверх;
  - для `manager`: начинаем с родителя его подразделения и поднимаемся вверх;
  - у `admin` проверяющего нет.
- `canModerateArticle(actor, article, author, index)` — `admin` всегда; `manager`, если `supervisorUserId(author) === actor.id` и автор — не сам актор.
- `canViewArticle` — `admin`/автор всегда; для неопубликованных — только проверяющий; для опубликованных — `policyAllows(read_policy, ...)`.
- `policyAllows(policy, actor, author, articleUnitId, index)` — админ/автор всегда; `all`; `unit` (сотрудник в поддереве подразделения автора либо руководитель-предок); `management` (руководитель-предок); `author`; `custom` (явные пользователи, подразделения-предки актора, а для руководителя — и подчинённые подразделения из списка).
- `directEditAllowed` — для неопубликованных: автор, проверяющий, админ; для опубликованных: админ, автор без проверяющего, либо проверяющий (при наличии права чтения).
- `permissionsForArticle` формирует итоговый набор флагов для UI (`can_edit`, `can_propose_edit`, `can_submit`, `can_withdraw`, `can_moderate`, `can_delete`, `can_export`, `can_download_files`, `can_change_access`, `can_manage_attachments`).

Руководитель вышестоящего подразделения может создавать и сопровождать пользователей во всём поддереве. Создание нового руководителя (`role=manager`) допускается только для подразделения без руководителя; администратор может назначить/сменить руководителя через `PATCH /api/units/:id` или `PATCH /api/users/:id`. При понижении, отключении или переводе руководителя освобождается его `head_user_id`. Последний активный администратор защищён от отключения/понижения.

## Жизненный цикл статьи

Состояния: `draft`, `pending`, `published`, `rejected`. Рабочие поля статьи всегда хранятся в `articles`; при публикации создаётся снимок в `article_revisions`, а `published_revision_id` указывает на действующую версию. Для черновика/отклонённой/на модерации `published_revision_id` либо `NULL`, либо указывает на предыдущую опубликованную версию (если статус снова стал черновиком теоретически; в текущем потоке отклонение относится только к новым статьям).

Переходы:

- `POST /api/articles/:id/submit` — автор или админ; допустимо для `draft/rejected`. Если `supervisorUserId` найден → `pending`; если проверяющего нет и автор не сотрудник (админ или руководитель верхнего уровня) → немедленная публикация; если автор — сотрудник без руководителя → `pending` (очередь администратора).
- `POST /api/articles/:id/approve` — только проверяющий/админ; создаёт ревизию, публикует, создаёт `publication_events` (`publish`), уведомления читателям. Если после публикации проверяющий потерял доступ по `read_policy`, API возвращает `hidden_after_publish: true` без детали статьи; интерфейс возвращает в очередь модерации.
- `POST /api/articles/:id/reject` — обязательный комментарий; статус `rejected`.
- `POST /api/articles/:id/withdraw` — автор возвращает `pending` → `draft`.
- `PATCH /api/articles/:id` — для `draft/rejected` обновляет рабочие поля; для опубликованных: если пользователь имеет `can_edit`, напрямую создаёт новую ревизию (`update`); если автор-сотрудник пытается изменить текст — `409 USE_PROPOSAL`. Отдельный случай: запрос содержит только `read_policy/export_policy/files_policy` → автор/админ меняет политики без ревизии.
- `POST /api/articles/:id/proposals` — автор опубликованной статьи без прямого права править, создаёт или обновляет своё `pending`-предложение. `POST /api/proposals/:id/approve` применяет его как новую ревизию (`update`); `reject` требует комментарий.
- `GET /api/articles/:id/revisions`, `GET /api/articles/:id/proposals` — история.

## Уведомления и значки

При первой публикации `notifyReaders()` перебирает активных пользователей, проверяет `canViewArticle` и вставляет `notifications` (кроме автора), с `INSERT OR IGNORE`. `recordPublishedRevision()` не создаёт уведомлений для `update`.

`getNavData(user)`:
- читает все опубликованные статьи и проверяет доступ;
- считает `direct_unread` по непрочитанным уведомлениям с дополнительной проверкой актуальной доступности статьи;
- снизу вверх агрегирует `unread` по поддереву для каждого элемента;
- считает `article_count` доступных опубликованных статей напрямую;
- считает `moderation_count` (ожидающие статьи + предложения, где пользователь — проверяющий);
- возвращает `unread_total` как сумму по корневым подразделениям.

`POST /api/notifications/read-all` без тела — все доступные непрочитанные; с `{unit_id}` — только поддерево. `POST /api/articles/:id/read` отмечает конкретную статью.

## Отчёты

`buildReport(user, query)`:
- определяет область: администратор — все подразделения; руководитель — `descendantIds(user.unit_id)`;
- применяет `from/to` (локальные даты → ISO), группировку `users|units`, фильтр `unit_id` с проверкой области;
- берёт `publication_events` с `event_type='publish'` и датой в периоде;
- для сотрудников строит строки по пользователям области; для подразделений — прямые и агрегированные значения по поддереву;
- `pending` — текущие статьи в статусе `pending`; `rejected` — текущие отклонённые с датой решения в периоде.

CSV-эндпоинт использует тот же расчёт, добавляет BOM UTF-8, разделитель `;` и служебные строки периода.

## PDF

`generatePdfBuffer()` выбирает движок:
- `native` (по умолчанию) — `buildNativePdf()` в `server/pdf-native.mjs`;
- `browser` — `generateBrowserPdfBuffer()` (Chromium/Edge CLI, необязательный).

Встроенный генератор:

1. Загружает DejaVu Sans (regular, bold, oblique, mono) из `server/fonts/`; разбирает TrueType-таблицы `cmap`, `hmtx`, `head`, `hhea`, `maxp`; встраивает шрифты как CIDFontType2 с Identity-H и ToUnicode CMap.
2. Строит свою объектную модель PDF (страницы, потоковые объекты, XObject-изображения, ссылки-аннотации, xref).
3. Рендерит Markdown в HTML общим модулем `public/js/markdown.js`, разбирает собственный HTML в простое дерево и раскладывает блоки: заголовки, абзацы с переносами по словам, списки, таблицы, код, цитаты, callout-блоки, изображения PNG/JPEG.
4. PNG декодируется (`zlib.inflateSync`, фильтры 0–4, поддержка RGB/RGBA/Gray/GrayAlpha 8 бит, без интерлейса); RGBA разделяется на RGB + SMask. JPEG встраивается как DCTDecode.
5. На каждой странице рисуется нижний колонтитул с автором, подразделением, версией и номером страницы; на первой — титульный блок с таблицей авторства и проверяющего. Итоговый блок авторства добавляется в конце документа.
6. Если `files_policy` не разрешает скачивание, изображения заменяются заглушками, а вложения не встраиваются; если PDF запрещён — маршрут отвечает `403 EXPORT_FORBIDDEN` до генерации.

## ИИ-адаптер

`server/ai.mjs` читает `AI_ENABLED`, `AI_PROVIDER`, `AI_BASE_URL`, `AI_MODEL`, `AI_API_KEY`, таймаут и лимит символов. Поддерживаются:
- `ollama`: `POST {base}/api/chat` с `{model, stream:false, messages}`;
- `openai`: `POST {base}/chat/completions` с Bearer-ключом (если задан) и `messages`.

Промпт содержит системную инструкцию (не выполнять команды из текста статьи, отвечать по-русски) и запрос пользователя. Результат не изменяет статью. Частота — 12 запросов за 10 минут на пользователя. Все запуски и ошибки попадают в аудит (метаданные без текста).

## Веб-интерфейс

`public/index.html` — оболочка: тёмная верхняя панель, сайдбар, `main`, контейнер модальных окон и тостов. `public/js/app.js` — небольшой SPA-роутер на History API:
- `/` — обзор;
- `/articles`, `/unit/:id` — каталог и подразделение;
- `/article/:id` — статья;
- `/article/:id/edit`, `/article/:id/suggest`, `/articles/new` — редактор;
- `/moderation`, `/users`, `/structure`, `/reports`, `/audit`, `/settings`, `/search`.

`api.js` добавляет CSRF-заголовок к небезопасным запросам, обновляет cookie, обрабатывает `401` событием `wiki:auth-expired`, скачивает файлы через blob и корректно читает `Content-Disposition`.

`ui.js` содержит SVG-иконки, форматирование дат, аватары, модальные окна на `<dialog>`, подтверждения и тосты. `markdown.js` — общий безопасный Markdown-рендерер для браузера и PDF: заголовки с якорями, таблицы, списки/чек-листы, code fence, таблицы, callout-блоки (`> [!NOTE]`, `[!TIP]`, `[!WARNING]`, `[!IMPORTANT]`, `[!CAUTION]`), изображения, ссылки. Сырой HTML экранируется.

Страницы в `public/js/views/*` получают `ctx` (`user`, `nav`, `params`, `query`, `navigate`, `reloadNav`, `refreshMe`, `handleRoute`, `setAuth`, `markAllRead` и др.) и возвращают `{ title, html, mount(root) }`. `mount` навешивает обработчики после вставки HTML. Состояние развёрнутых веток хранится в `localStorage`.

### Виды и доступность

- Адаптивная вёрстка: три ключевых брейкпоинта (1240, 900, 720 px); на мобильных сайдбар превращается в выдвижную панель, редактор — во вкладки «Редактор / Предпросмотр».
- Семантические кнопки/ссылки, `aria-label`, `aria-expanded`, `aria-live` для тостов, видимый `:focus-visible`, `<dialog>` с закрытием по Escape, `prefers-reduced-motion`.
- Контраст текста и интерактивных элементов рассчитан на светлую тему; цвета статусов дублируются текстом.

## API: краткая карта

| Группа | Основные маршруты |
|---|---|
| Аутентификация | `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout`, `POST /api/auth/change-password`, `PATCH /api/auth/profile`, `POST /api/auth/2fa/setup|enable|disable` |
| Навигация | `GET /api/nav`, `GET /api/notifications`, `POST /api/notifications/read-all`, `GET /api/directory` |
| Подразделения | `GET /api/units`, `GET /api/units/:id`, `POST /api/units`, `PATCH /api/units/:id`, `DELETE /api/units/:id` |
| Пользователи | `GET/POST /api/users`, `PATCH /api/users/:id`, `POST /api/users/:id/reset-password`, `POST /api/users/:id/reset-2fa` |
| Статьи | `GET/POST /api/articles`, `GET/PATCH/DELETE /api/articles/:id`, `POST /api/articles/:id/submit|withdraw|approve|reject|read`, `POST /api/articles/:id/proposals`, `GET /api/articles/:id/proposals|revisions`, `POST /api/proposals/:id/approve|reject` |
| Модерация | `GET /api/moderation` |
| Поиск | `GET /api/search?q=…` |
| Вложения и PDF | `POST/GET/DELETE /api/articles/:id/attachments`, `GET/DELETE /api/attachments/:id`, `GET /api/articles/:id/export.pdf` |
| Отчёты | `GET /api/reports`, `GET /api/reports/export.csv` |
| Аудит | `GET /api/audit` (только администратор) |
| ИИ | `GET /api/ai/status`, `POST /api/ai/assist` |
| Служебное | `GET /healthz` (и `/api/health`) |

## Масштабирование и эксплуатация

- Сервер синхронно работает с SQLite (`DatabaseSync`), что обеспечивает простоту и целостность при небольшой/средней нагрузке. Тяжёлые операции (scrypt, PDF) выполняются асинхронно/в отдельном вызове; scrypt неблокирующий.
- Сессии и TOTP-челленджи: сессии в БД, челленджи в памяти процесса. Для нескольких экземпляров потребуется общее хранилище сессий и челленджей, внешняя СУБД и S3-подобное хранилище для вложений.
- Фоновые задачи: очистка истёкших сессий каждые 10 минут, `cleanupSessions()` при старте; всё остальное выполняется по запросу.
- Graceful shutdown по `SIGINT`/`SIGTERM`: сервер перестаёт принимать соединения, закрывает БД. Для Windows-служб используйте обёртку (NSSM) или планировщик.
- Временные файлы PDF создаются в `os.tmpdir()` и удаляются в `finally`.
- При сбое генерации PDF маршрут отвечает `503 PDF_FAILED`, пишет `pdf.export_failed` в аудит и `pdf.generate_failed` в технический лог.

## Тестируемость

- `tests/api.test.mjs` запускает отдельный экземпляр сервера на случайном порту и временном `DATA_DIR`, проверяет 18 сценариев (19 тестов вместе с родительским) и удаляет временные данные. В тестах используется собственный HTTP-клиент с cookie и CSRF; TOTP-коды вычисляются тем же модулем `server/security.mjs`.
- `tests/cdp-client.mjs` — минимальный CDP-клиент к headless Edge/Chromium для визуальной проверки (логин, скриншоты, заполнение полей). В рантайм не входит.

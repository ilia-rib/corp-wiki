import { api, apiUpload, downloadWithToast } from '../api.js';
import {
  icon, esc, fmtDate, formatBytes, openModal, confirmDialog, toast, copyText, debounce,
  POLICY_LABELS, UNIT_TYPE_LABELS, unitTypeLabel, tagChip,
} from '../ui.js';
import { renderMarkdown } from '../markdown.js';

const POLICY_DEFS = [
  { key: 'read', label: 'Кто может читать статью', icon: 'eye' },
  { key: 'export', label: 'Кто может выгружать PDF', icon: 'download' },
  { key: 'files', label: 'Кто может скачивать вложения', icon: 'paperclip' },
];

function collectDescendants(rootId, units) {
  const ids = new Set();
  if (!rootId) return ids;
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop();
    if (ids.has(id)) continue;
    ids.add(id);
    for (const u of units) if (u.parent_id === id) stack.push(u.id);
  }
  return ids;
}

function allowedUnitsFor(user, units) {
  if (user.role === 'admin') return new Set(units.map((u) => u.id));
  if (user.role === 'manager') return collectDescendants(user.unit_id, units);
  return new Set(user.unit_id ? [user.unit_id] : []);
}

function depthOf(unit, units) {
  let d = 0;
  let current = unit;
  while (current?.parent_id && d < 50) {
    current = units.find((u) => u.id === current.parent_id);
    d += 1;
  }
  return d;
}

function deniedPage(message, linkHref, linkText) {
  return {
    title: 'Редактирование недоступно',
    html: `<div class="page"><div class="error-state">
      <div class="empty-state-icon" style="background:#fff4e3;color:#a85b0c">${icon('lock')}</div>
      <h2>Редактирование недоступно</h2>
      <p>${esc(message)}</p>
      <div class="not-found-actions"><a class="btn btn-primary" href="${esc(linkHref)}" data-link>${icon('arrow-left')} ${esc(linkText)}</a></div>
    </div></div>`,
  };
}

function policyHtml(key, def, policy, { disabled, units, directory }) {
  const selectedUnits = new Set((policy.unit_ids || []).map(Number));
  const selectedUsers = new Set((policy.user_ids || []).map(Number));
  const options = ['all', 'unit', 'management', 'author', 'custom'].map((level) => `<option value="${level}" ${policy.level === level ? 'selected' : ''}>${esc(POLICY_LABELS[level])}</option>`).join('');
  const unitOptions = units.map((u) => `<option value="${u.id}" ${selectedUnits.has(u.id) ? 'selected' : ''}>${esc('— '.repeat(depthOf(u, units)) + u.name)}</option>`).join('');
  const userOptions = directory.map((u) => `<option value="${u.id}" ${selectedUsers.has(u.id) ? 'selected' : ''}>${esc(u.full_name)}${u.unit_name ? ` · ${u.unit_name}` : ''}</option>`).join('');
  return `<div class="policy-field" data-policy-field="${key}">
    <div class="policy-field-head">${icon(def.icon)}<label for="policy-${key}">${esc(def.label)}</label></div>
    <select class="select" id="policy-${key}" data-policy-select="${key}" ${disabled ? 'disabled' : ''}>${options}</select>
    <div class="policy-custom" data-policy-custom="${key}" ${policy.level === 'custom' ? '' : 'hidden'}>
      <label>Подразделения (сотрудники выбранных и вложенных)</label>
      <select class="select-multiple" multiple data-policy-units="${key}" ${disabled ? 'disabled' : ''} aria-label="Выбрать подразделения">${unitOptions}</select>
      <label>Отдельные сотрудники</label>
      <select class="select-multiple" multiple data-policy-users="${key}" ${disabled ? 'disabled' : ''} aria-label="Выбрать сотрудников">${userOptions}</select>
    </div>
  </div>`;
}

function attachmentRow(att, { allowManage, allowInsert }) {
  return `<div class="upload-row" data-attachment-row="${att.id}">
    <span class="attachment-icon ${att.is_image ? 'image' : ''}" style="width:26px;height:26px">${icon(att.is_image ? 'image' : 'file')}</span>
    <span class="file-name" title="${esc(att.original_name)}">${esc(att.original_name)}</span>
    <span class="file-size">${formatBytes(att.size)}</span>
    ${allowInsert && att.is_image ? `<button type="button" class="btn btn-ghost btn-sm" data-att-insert="${att.id}" title="Вставить изображение в текст">${icon('image')} Вставить</button>` : ''}
    ${allowInsert && !att.is_image ? `<button type="button" class="btn btn-ghost btn-sm" data-att-insert="${att.id}" title="Вставить ссылку на файл">${icon('link')} Ссылка</button>` : ''}
    ${allowManage ? `<button type="button" class="icon-btn sm danger" data-att-delete="${att.id}" title="Удалить вложение" aria-label="Удалить вложение">${icon('trash')}</button>` : ''}
  </div>`;
}

function aiModal(defaults) {
  return openModal({
    title: 'AI-помощник по статье',
    subtitle: 'Необязательная функция. Результат носит рекомендательный характер и не публикуется автоматически.',
    size: 'wide',
    body: `<form id="ai-form" class="form-grid">
      <div class="field">
        <label class="field-label" for="ai-action">Что сделать с текстом?</label>
        <select class="select" id="ai-action">
          <option value="check">Проверить орфографию, грамматику и стиль</option>
          <option value="structure">Оценить структуру и полноту</option>
          <option value="improve">Предложить редакторскую правку</option>
          <option value="visuals">Предложить схемы, графики и иллюстрации</option>
        </select>
      </div>
      <div class="notice warning">${icon('shield')}<div>При запуске название и текущий текст статьи (без вложений) будут отправлены в настроенный администратором ИИ-сервис: локальную или облачную модель. Не запускайте проверку, если в тексте есть сведения, которые нельзя передавать такому сервису.</div></div>
      <div id="ai-result-wrap" hidden>
        <div class="editor-label-row"><label>Ответ помощника</label><button type="button" class="btn btn-secondary btn-sm" id="ai-copy">${icon('copy')} Копировать</button></div>
        <div class="diff-preview" id="ai-result" style="white-space:pre-wrap;max-height:380px;font-size:12.5px;line-height:1.6"></div>
        <div class="field-hint" id="ai-notice"></div>
      </div>
      <div class="field-error" id="ai-error" hidden></div>
    </form>`,
    footer: `<button type="button" class="btn btn-secondary" data-modal-close>Закрыть</button><button type="submit" form="ai-form" class="btn btn-primary" id="ai-run">${icon('sparkles')} Запустить проверку</button>`,
    onMount(modal) {
      const form = modal.body.querySelector('#ai-form');
      const actionEl = modal.body.querySelector('#ai-action');
      const runBtn = modal.footer.querySelector('#ai-run');
      const resultWrap = modal.body.querySelector('#ai-result-wrap');
      const resultEl = modal.body.querySelector('#ai-result');
      const noticeEl = modal.body.querySelector('#ai-notice');
      const errorEl = modal.body.querySelector('#ai-error');
      const copyBtn = modal.body.querySelector('#ai-copy');
      let lastText = '';
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        errorEl.hidden = true;
        if (defaults.getContent().trim().length < 10) {
          errorEl.hidden = false;
          errorEl.textContent = 'Текст статьи слишком короткий для анализа (минимум 10 символов)';
          return;
        }
        const original = runBtn.innerHTML;
        runBtn.disabled = true;
        runBtn.innerHTML = '<span class="spinner sm light"></span>Модель думает…';
        try {
          const res = await api('/api/ai/assist', { method: 'POST', body: { action: actionEl.value, title: defaults.getTitle(), content: defaults.getContent() } });
          lastText = res.result || '';
          resultEl.textContent = lastText;
          noticeEl.textContent = res.notice || '';
          resultWrap.hidden = false;
          resultWrap.scrollIntoView({ block: 'nearest' });
        } catch (err) {
          errorEl.hidden = false;
          errorEl.textContent = err.message;
        } finally {
          runBtn.disabled = false;
          runBtn.innerHTML = original;
        }
      });
      copyBtn.addEventListener('click', async () => {
        const ok = await copyText(lastText);
        toast(ok ? 'Ответ скопирован' : 'Не удалось скопировать', ok ? 'success' : 'error');
      });
    },
  });
}

function openLocalTagModal({ unitId, unitName, onCreated }) {
  openModal({
    title: 'Новая локальная метка',
    subtitle: `Метка будет действовать только в подразделении «${unitName}» и сможет сочетаться с глобальными.`,
    size: 'narrow',
    body: `<form id="local-tag-form" class="form-grid" novalidate>
      <div class="field-error" id="local-tag-error" hidden></div>
      <div class="field"><label class="field-label" for="local-tag-name">Название метки <span class="required">*</span></label><input class="input" id="local-tag-name" maxlength="40" placeholder="Например, Регламент отдела" autocomplete="off" required><span class="field-hint">От 2 до 40 символов. Название не должно совпадать с глобальной меткой или другой локальной меткой этого подразделения.</span></div>
      <div class="field"><label class="field-label" for="local-tag-desc">Описание <span style="font-weight:400;color:#8a96a8">(необязательно)</span></label><textarea class="textarea" id="local-tag-desc" maxlength="300" style="min-height:68px" placeholder="Для каких материалов использовать метку…"></textarea></div>
    </form>`,
    footer: `<button type="button" class="btn btn-secondary" data-modal-close>Отмена</button><button type="submit" form="local-tag-form" class="btn btn-primary" id="local-tag-submit">${icon('plus')} Создать и выбрать</button>`,
    onMount(modal) {
      const form = modal.body.querySelector('#local-tag-form');
      const nameEl = modal.body.querySelector('#local-tag-name');
      const descEl = modal.body.querySelector('#local-tag-desc');
      const errEl = modal.body.querySelector('#local-tag-error');
      const submitBtn = modal.footer.querySelector('#local-tag-submit');
      nameEl.focus();
      let busy = false;
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;
        errEl.hidden = true;
        const name = nameEl.value.trim();
        if (name.length < 2) { errEl.hidden = false; errEl.textContent = 'Укажите название метки (минимум 2 символа)'; nameEl.focus(); return; }
        busy = true;
        const original = submitBtn.innerHTML;
        submitBtn.disabled = true; submitBtn.innerHTML = '<span class="spinner sm light"></span>Создаём…';
        try {
          const res = await api('/api/tags', { method: 'POST', body: { name, description: descEl.value.trim(), scope: 'local', unit_id: unitId } });
          modal.close();
          toast(`Локальная метка «${res.item.name}» создана и выбрана`, 'success');
          onCreated(res.item);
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
  const { user, nav: ctxNav } = ctx;
  const units = ctxNav?.units || [];
  const modeParam = ctx.params.mode || 'new';
  const id = ctx.params.id || null;

  let detail = null;
  if (id) {
    detail = await api(`/api/articles/${id}`);
  }
  let effectiveMode;
  if (modeParam === 'new' || !id) {
    effectiveMode = 'new';
  } else if (modeParam === 'suggest') {
    if (!detail.permissions.can_propose_edit) {
      return deniedPage(detail.permissions.can_edit
        ? 'Вы можете отредактировать эту статью напрямую — предложение изменения не требуется.'
        : 'Предложить изменение может только автор опубликованной статьи, если она уже прошла модерацию.', `/article/${id}`, 'К статье');
    }
    effectiveMode = 'proposal';
  } else if (!detail.permissions.can_edit) {
    if (detail.permissions.can_propose_edit) effectiveMode = 'proposal';
    else return deniedPage('Редактировать статью может автор до публикации, её проверяющий или администратор. Опубликованные статьи сотрудники меняют через предложение изменения руководителю.', `/article/${id}`, 'К статье');
  } else {
    effectiveMode = detail.article.status === 'published' ? 'direct_published' : 'working';
  }

  const [directoryRes, aiStatus, tagsRes] = await Promise.all([
    api('/api/directory').catch(() => ({ items: [] })),
    api('/api/ai/status').catch(() => ({ enabled: false })),
    api('/api/tags').catch(() => ({ items: [] })),
  ]);
  const directory = directoryRes.items || [];
  const allTags = tagsRes.items || [];
  const allowedUnits = allowedUnitsFor(user, units);
  if (!units.length) {
    return {
      title: 'Новая статья',
      html: `<div class="page"><div class="error-state">
        <div class="empty-state-icon">${icon('building')}</div>
        <h2>Сначала создайте подразделение</h2>
        <p>Статья должна принадлежать подразделению. ${user.role === 'admin' ? 'Создайте структуру в разделе «Структура».' : 'Обратитесь к администратору, чтобы он настроил структуру.'}</p>
        <div class="not-found-actions">${user.role === 'admin' ? `<a class="btn btn-primary" href="/structure" data-link>${icon('plus')} Создать структуру</a>` : `<a class="btn btn-secondary" href="/" data-link>На главную</a>`}</div>
      </div></div>`,
    };
  }
  if (allowedUnits.size === 0) {
    return {
      title: 'Новая статья',
      html: `<div class="page"><div class="error-state">
        <div class="empty-state-icon" style="background:#fff4e3;color:#a85b0c">${icon('lock')}</div>
        <h2>Нет доступного подразделения</h2>
        <p>Ваша учётная запись пока не привязана к подразделению, поэтому создавать статьи нельзя. Обратитесь к администратору.</p>
        <div class="not-found-actions"><a class="btn btn-secondary" href="/" data-link>На главную</a></div>
      </div></div>`,
    };
  }

  const sourceArticle = detail?.article || null;
  const proposal = effectiveMode === 'proposal' && sourceArticle?.proposal ? sourceArticle.proposal : null;
  const base = proposal
    ? { title: proposal.title, summary: proposal.summary, content: proposal.content, tag_ids: proposal.tag_ids || [], unit_id: sourceArticle.unit_id }
    : sourceArticle
      ? { title: sourceArticle.title, summary: sourceArticle.summary, content: sourceArticle.content, tag_ids: sourceArticle.tag_ids || [], unit_id: sourceArticle.unit_id }
      : { title: '', summary: '', content: '', tag_ids: [], unit_id: null };
  const defaultUnits = [...allowedUnits];
  let initialUnitId = base.unit_id;
  if (effectiveMode === 'new') {
    const qUnit = Number(ctx.query?.get('unit'));
    initialUnitId = qUnit && allowedUnits.has(qUnit) ? qUnit : (user.unit_id && allowedUnits.has(user.unit_id) ? user.unit_id : defaultUnits[0] ?? null);
  }
  if (!initialUnitId) initialUnitId = defaultUnits[0];
  const defaultPolicies = sourceArticle?.policies || {
    read: { level: 'all' },
    export: { level: 'unit' },
    files: { level: 'unit' },
  };
  const canChangeAccess = effectiveMode === 'new' || (detail?.permissions?.can_change_access && effectiveMode !== 'proposal');
  const allowUpload = effectiveMode === 'new' || effectiveMode === 'working' || effectiveMode === 'direct_published';
  const published = effectiveMode === 'direct_published';
  const titleText = effectiveMode === 'new' ? 'Новая статья' : effectiveMode === 'proposal' ? 'Предложение изменения' : published ? 'Редактирование статьи' : 'Редактирование статьи';
  const pageTitle = effectiveMode === 'new' ? 'Новая статья' : effectiveMode === 'proposal' ? 'Предложение изменения' : 'Редактирование';
  const backHref = id ? `/article/${id}` : '/articles';
  const backLabel = id ? 'К статье' : 'К статьям';
  const saveNote = effectiveMode === 'proposal'
    ? 'Изменения увидит руководитель. До одобрения опубликованная версия останется прежней и будет доступна читателям.'
    : effectiveMode === 'direct_published'
      ? 'Изменения будут опубликованы сразу как новая версия. История предыдущих версий сохранится, читатели не получат повторное уведомление.'
      : user.role === 'admin'
        ? 'Вы администратор: после отправки статья публикуется сразу, если у автора нет проверяющего. Черновик можно сохранить без публикации.'
        : 'Черновик виден только вам и проверяющим. После отправки статью проверит руководитель, и только он сможет её опубликовать.';
  const primaryLabel = effectiveMode === 'proposal'
    ? 'Отправить руководителю'
    : effectiveMode === 'direct_published'
      ? 'Сохранить и опубликовать'
      : user.role === 'admin' ? 'Опубликовать' : 'Отправить на публикацию';

  const unitOptions = units
    .filter((u) => allowedUnits.has(u.id) || u.id === initialUnitId)
    .map((u) => `<option value="${u.id}" ${u.id === initialUnitId ? 'selected' : ''}>${esc(u.name)} · ${esc(unitTypeLabel(u.type))}</option>`).join('');
  const policiesHtml = POLICY_DEFS.map((def) => policyHtml(def.key, def, defaultPolicies[def.key] || { level: 'author' }, {
    disabled: !canChangeAccess || effectiveMode === 'proposal',
    units,
    directory,
  })).join('');
  const attachments = sourceArticle?.attachments || [];
  const attachmentsAllowed = !effectiveMode || effectiveMode !== 'proposal';

  const toolbar = `<div class="md-toolbar" role="toolbar" aria-label="Форматирование текста">
    <button type="button" class="tool-btn" data-md="heading" title="Заголовок раздела (##)"><b>H</b></button>
    <button type="button" class="tool-btn" data-md="bold" title="Полужирный (Ctrl+B)"><b>B</b></button>
    <button type="button" class="tool-btn" data-md="italic" title="Курсив"><i>I</i></button>
    <button type="button" class="tool-btn mono-text" data-md="code" title="Код">&lt;/&gt;</button>
    <span class="toolbar-sep"></span>
    <button type="button" class="tool-btn" data-md="link" title="Ссылка">${icon('link')}</button>
    <button type="button" class="tool-btn" data-md="quote" title="Цитата">${icon('quote')}</button>
    <button type="button" class="tool-btn" data-md="ul" title="Маркированный список">${icon('list')}</button>
    <button type="button" class="tool-btn" data-md="ol" title="Нумерованный список"><span style="font-size:10px;font-weight:700">1.</span></button>
    <button type="button" class="tool-btn" data-md="table" title="Таблица">${icon('table')}</button>
    <span class="toolbar-sep"></span>
    ${allowUpload ? `<button type="button" class="tool-btn" data-md="image" title="Загрузить изображение">${icon('image')}</button>
    <button type="button" class="tool-btn" data-md="file" title="Прикрепить файл">${icon('paperclip')}</button>` : ''}
    <span class="toolbar-spacer"></span>
    ${aiStatus?.enabled ? `<button type="button" class="toolbar-button ai" id="ai-open" title="Открыть AI-помощника">${icon('sparkles')} AI-помощник</button>` : ''}
  </div>`;

  const uploadsHtml = allowUpload ? `
    <div class="editor-dropzone" id="editor-dropzone">
      ${icon('upload')}
      <div><strong>Перетащите файлы сюда</strong> или нажмите «Прикрепить». Изображения PNG, JPEG, GIF, WebP, BMP или AVIF можно вставить прямо в текст.</div>
      <button class="btn btn-secondary btn-sm dropzone-btn" type="button" id="editor-pick-files">${icon('paperclip')} Прикрепить</button>
    </div>
    <input type="file" id="editor-file-input" hidden multiple>
    <input type="file" id="editor-image-input" accept="image/png,image/jpeg,image/gif,image/webp,image/bmp,image/avif" hidden multiple>
    <div class="editor-upload-list" id="editor-upload-list"></div>
  ` : `<div class="notice" style="margin:12px 17px 16px">${icon('paperclip')}<div>Предложение изменения не может менять вложения. После одобрения руководителем автор сможет прикрепить файлы при следующем редактировании.</div></div>`;

  const saveButtons = effectiveMode === 'proposal' || effectiveMode === 'direct_published'
    ? `<button type="button" class="btn btn-primary" id="editor-primary">${icon(effectiveMode === 'proposal' ? 'send' : 'save')} ${primaryLabel}</button>`
    : `<button type="button" class="btn btn-secondary" id="editor-save-draft">${icon('save')} Сохранить черновик</button>
       <button type="button" class="btn btn-primary" id="editor-primary">${icon('send')} ${primaryLabel}</button>`;

  const html = `<div class="editor-page">
    <div class="editor-header">
      <div class="editor-header-left">
        <a class="editor-back" id="editor-back" href="${backHref}" data-link>${icon('arrow-left')} ${backLabel}</a>
        <span class="editor-mode-label">${effectiveMode === 'new' ? 'Черновик · новый материал' : effectiveMode === 'proposal' ? 'Правка опубликованной статьи · на согласование' : effectiveMode === 'direct_published' ? 'Опубликованная статья · новая версия' : 'Черновик · редактирование'}</span>
      </div>
      <div class="flex items-center gap-8" style="flex-wrap:wrap">
        ${id ? `<a class="btn btn-ghost btn-sm" href="/article/${id}" data-link>${icon('eye')} К статье</a>` : ''}
      </div>
    </div>
    <div class="editor-grid">
      <div class="editor-main">
        <div class="editor-card">
          <div class="editor-card-pad">
            <input class="editor-title-input" id="editor-title" type="text" maxlength="160" placeholder="Заголовок статьи" aria-label="Заголовок статьи" value="${esc(base.title)}" autocomplete="off">
            <textarea class="editor-summary-input" id="editor-summary" maxlength="400" placeholder="Краткое описание: о чём статья и кому она будет полезна (необязательно)" aria-label="Краткое описание">${esc(base.summary)}</textarea>
          </div>
        </div>
        <div class="editor-card">
          <div class="editor-card-head" style="padding-bottom:9px">
            <h3>${icon('edit')} Текст статьи <span style="color:#9aa5b6;font-weight:500;margin-left:4px">Markdown</span></h3>
            <span class="muted" style="font-size:11.5px" id="editor-save-state"></span>
          </div>
          <div style="padding:0 17px 15px">
            ${toolbar}
            <div class="editor-pane-tabs" role="tablist" aria-label="Режим просмотра">
              <button type="button" class="editor-pane-tab active" data-pane-tab="edit">Редактор</button>
              <button type="button" class="editor-pane-tab" data-pane-tab="preview">Предпросмотр</button>
            </div>
            <div class="editor-panes" id="editor-panes">
              <div class="editor-text-pane"><textarea class="editor-textarea" id="editor-content" spellcheck="true" placeholder="Начните писать здесь…&#10;&#10;## Раздел&#10;Опишите процесс, инструкцию или выводы. Используйте панель инструментов для форматирования и добавления изображений." aria-label="Текст статьи в Markdown">${esc(base.content)}</textarea></div>
              <div class="editor-preview-pane"><div class="editor-preview-label">Предпросмотр</div><div class="editor-preview" id="editor-preview"></div></div>
            </div>
            ${uploadsHtml}
          </div>
        </div>
        ${effectiveMode === 'proposal' ? `<div class="editor-card"><div class="editor-card-pad"><div class="field"><label class="field-label" for="editor-comment">Комментарий руководителю <span style="font-weight:400;color:#8a96a8">(необязательно)</span></label><textarea class="textarea" id="editor-comment" maxlength="1000" placeholder="Что изменилось и почему? Например: уточнил регламент после обновления процесса…">${esc(proposal?.comment || '')}</textarea><span class="field-hint">Комментарий увидит только проверяющий.</span></div></div></div>` : ''}
        <div class="editor-savebar">
          <div class="editor-savebar-note">${icon('info')}<span>${esc(saveNote)}</span></div>
          <div class="editor-savebar-actions">${saveButtons}</div>
        </div>
      </div>
      <aside class="editor-side" aria-label="Настройки статьи">
        <div class="editor-card">
          <div class="editor-card-head"><h3>${icon('folder')} Расположение и метки</h3></div>
          <div class="editor-card-pad" style="padding-top:2px">
            <div class="form-grid">
              <div class="field">
                <label class="field-label" for="editor-unit">Подразделение <span class="required">*</span></label>
                <select class="select" id="editor-unit" ${effectiveMode === 'proposal' ? 'disabled' : ''}>${unitOptions}</select>
                ${effectiveMode === 'proposal' ? '<span class="field-hint">Подразделение опубликованной статьи не меняется в предложении.</span>' : '<span class="field-hint">Статья появится в разделе выбранного подразделения.</span>'}
              </div>
              <div class="field">
                <div class="editor-label-row">
                  <label class="field-label">Метки</label>
                  <span class="muted" style="font-size:10.5px">до 20, глобальные + локальные</span>
                </div>
                <div class="editor-selected-tags" id="editor-selected-tags"></div>
                <div class="tag-picker">
                  <div class="search-field tag-picker-search">${icon('search')}<input class="input" id="editor-tag-search" type="search" placeholder="Найти метку…" autocomplete="off" aria-label="Поиск метки"></div>
                  <div id="editor-tag-options" class="tag-picker-options"></div>
                </div>
                <div class="editor-label-row" style="margin:7px 0 0">
                  <button type="button" class="link-btn" id="editor-add-local-tag" style="font-size:11.5px;display:inline-flex;align-items:center;gap:4px">${icon('plus')} Создать локальную метку отдела</button>
                </div>
                <span class="field-hint">Глобальные метки доступны везде; локальные — только в выбранном подразделении. Метки можно сочетать.</span>
              </div>
            </div>
          </div>
        </div>
        <div class="editor-card">
          <div class="editor-card-head"><h3>${icon('shield')} Видимость и доступ</h3></div>
          <div class="editor-card-pad" style="padding-top:2px">
            <p class="policy-note">Вы определяете, кто читает статью, кто может выгрузить PDF и кто может скачать вложения. Эти правила независимы.</p>
            ${!canChangeAccess || effectiveMode === 'proposal' ? `<div class="notice" style="margin-bottom:11px">${icon('lock')}<div>Настройки видимости может изменять только автор или администратор.${effectiveMode === 'proposal' ? ' В предложении изменения правила недоступны.' : ''}</div></div>` : ''}
            <div class="policy-fields">${policiesHtml}</div>
            <div class="side-help" style="margin:14px -18px -18px">${icon('info')} <strong>«Моё подразделение»</strong> — подразделение автора и все вложенные в него. Руководители вышестоящих подразделений входят в этот доступ. Администратор видит все статьи.</div>
          </div>
        </div>
        ${effectiveMode === 'direct_published' ? `<div class="info-card"><h3>${icon('history')} История сохранится</h3><p>После сохранения предыдущая версия останется в истории, а к статье добавится новая версия. Авторство и проверяющий не изменятся.</p></div>` : ''}
        ${effectiveMode === 'working' || effectiveMode === 'new' ? `<div class="info-card"><h3>${icon('shield-check')} Как проходит публикация</h3><p>${user.role === 'employee' ? 'Сотрудник пишет статью от своего имени. Руководитель отдела проверяет её, может одобрить или отклонить с комментариями. После публикации изменения — через предложение руководителю.' : user.role === 'manager' ? 'Руководитель проверяет статьи сотрудников своего подразделения. Руководителя подчиняющегося подразделения проверяет руководитель вышестоящего.' : 'Администратор публикует статьи без предварительной проверки. Статьи руководителей верхнего уровня также публикуются без проверяющего.'}</p></div>` : ''}
      </aside>
    </div>
  </div>`;

  return {
    title: pageTitle,
    html,
    mount(root) {
      const titleEl = root.querySelector('#editor-title');
      const summaryEl = root.querySelector('#editor-summary');
      const contentEl = root.querySelector('#editor-content');
      const unitEl = root.querySelector('#editor-unit');
      const commentEl = root.querySelector('#editor-comment');
      const selectedTagsEl = root.querySelector('#editor-selected-tags');
      const tagSearchEl = root.querySelector('#editor-tag-search');
      const tagOptionsEl = root.querySelector('#editor-tag-options');
      const addLocalTagBtn = root.querySelector('#editor-add-local-tag');
      const previewEl = root.querySelector('#editor-preview');
      const panesEl = root.querySelector('#editor-panes');
      const saveStateEl = root.querySelector('#editor-save-state');
      const uploadListEl = root.querySelector('#editor-upload-list');
      const primaryBtn = root.querySelector('#editor-primary');
      const draftBtn = root.querySelector('#editor-save-draft');
      const fileInput = root.querySelector('#editor-file-input');
      const imageInput = root.querySelector('#editor-image-input');
      const dropzone = root.querySelector('#editor-dropzone');
      const paneTabEls = root.querySelectorAll('[data-pane-tab]');

      let currentId = id;
      let currentAttachments = attachments.map((a) => ({ ...a }));
      let selectedTagIds = new Set((base.tag_ids || []).map(Number));
      let tagSearchQuery = '';
      let dirty = false;
      let busy = false;

      const getState = () => ({
        title: titleEl.value.trim(),
        summary: summaryEl.value.trim(),
        content: contentEl.value,
        tag_ids: [...selectedTagIds],
        unit_id: unitEl?.value ? Number(unitEl.value) : initialUnitId,
        comment: commentEl?.value.trim() || '',
      });

      function parsePolicy(key) {
        const select = root.querySelector(`[data-policy-select="${key}"]`);
        const level = select?.value || 'author';
        if (level !== 'custom') return { level };
        const unitIds = [...(root.querySelector(`[data-policy-units="${key}"]`)?.selectedOptions || [])].map((o) => Number(o.value)).filter(Boolean);
        const userIds = [...(root.querySelector(`[data-policy-users="${key}"]`)?.selectedOptions || [])].map((o) => Number(o.value)).filter(Boolean);
        return { level, unit_ids: unitIds, user_ids: userIds };
      }

      function updatePreview() {
        const text = contentEl.value;
        if (!text.trim()) {
          previewEl.innerHTML = '<div class="editor-preview-empty">Здесь появится предпросмотр статьи. Начните вводить текст в редакторе слева.</div>';
          return;
        }
        previewEl.innerHTML = renderMarkdown(text, { blockImages: false }) || '<div class="editor-preview-empty">Нет содержимого для отображения.</div>';
      }
      const updatePreviewDebounced = debounce(updatePreview, 130);
      const markDirty = () => { dirty = true; saveStateEl.textContent = 'Есть несохранённые изменения'; };
      titleEl.addEventListener('input', markDirty);
      summaryEl.addEventListener('input', markDirty);
      unitEl?.addEventListener('change', () => { markDirty(); renderTagPicker(); });
      commentEl?.addEventListener('input', markDirty);
      contentEl.addEventListener('input', () => { markDirty(); updatePreviewDebounced(); });
      titleEl.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); contentEl.focus(); } });

      // Метки: глобальные + локальные метки выбранного подразделения.
      const currentUnitId = () => (unitEl?.value ? Number(unitEl.value) : initialUnitId);
      const currentUnit = () => units.find((u) => u.id === currentUnitId()) || null;
      const tagById = (tagId) => allTags.find((tag) => tag.id === Number(tagId)) || null;
      const collator = new Intl.Collator('ru');
      function ensureSelectedTagsValid() {
        for (const tagId of [...selectedTagIds]) {
          const tag = tagById(tagId);
          if (!tag || (tag.scope === 'local' && tag.unit_id !== currentUnitId())) selectedTagIds.delete(tagId);
        }
      }
      function tagOptionHtml(tag) {
        return `<label class="tag-option"><input type="checkbox" value="${tag.id}" data-tag-check ${selectedTagIds.has(tag.id) ? 'checked' : ''}><span class="tag tag-${tag.scope === 'local' ? 'local' : 'global'}">${esc(tag.name)}</span><span class="tag-option-scope">${tag.scope === 'local' ? 'локальная' : 'глобальная'}</span></label>`;
      }
      function renderTagPicker() {
        if (!selectedTagsEl || !tagOptionsEl) return;
        ensureSelectedTagsValid();
        const available = allTags.filter((tag) => tag.scope !== 'local' || tag.unit_id === currentUnitId());
        const selectedRefs = [...selectedTagIds].map(tagById).filter(Boolean).sort((a, b) => {
          if ((a.scope === 'local') !== (b.scope === 'local')) return a.scope === 'local' ? 1 : -1;
          return collator.compare(a.name, b.name);
        });
        selectedTagsEl.innerHTML = selectedRefs.length
          ? selectedRefs.map((tag) => `<span class="editor-selected-tag">${tagChip(tag)}<button type="button" class="tag-remove" data-unselect-tag="${tag.id}" aria-label="Убрать метку ${esc(tag.name)}" title="Убрать метку">${icon('x')}</button></span>`).join('')
          : '<span class="editor-selected-tags-empty">Метки не выбраны</span>';
        const seq = tagSearchQuery.trim().toLocaleLowerCase('ru-RU');
        const matches = available.filter((tag) => !seq || tag.name.toLocaleLowerCase('ru-RU').includes(seq));
        const globals = matches.filter((tag) => tag.scope !== 'local').sort((a, b) => collator.compare(a.name, b.name));
        const locals = matches.filter((tag) => tag.scope === 'local').sort((a, b) => collator.compare(a.name, b.name));
        let optionsHtml = '';
        if (globals.length) optionsHtml += '<div class="tag-option-group">Глобальные метки</div>' + globals.map(tagOptionHtml).join('');
        if (locals.length) optionsHtml += `<div class="tag-option-group">Локальные · ${esc(currentUnit()?.name || 'подразделение')}</div>` + locals.map(tagOptionHtml).join('');
        if (!optionsHtml) {
          optionsHtml = `<div class="tag-options-empty">${available.length ? 'Метки по запросу не найдены. Измените запрос.' : 'Меток пока нет. Создайте локальную метку отдела или попросите администратора добавить глобальные.'}</div>`;
        }
        tagOptionsEl.innerHTML = optionsHtml;
      }
      const renderTagPickerDebounced = debounce(renderTagPicker, 90);
      tagSearchEl?.addEventListener('input', () => { tagSearchQuery = tagSearchEl.value; renderTagPickerDebounced(); });
      tagOptionsEl?.addEventListener('change', (event) => {
        const checkbox = event.target.closest('[data-tag-check]');
        if (!checkbox) return;
        const tagId = Number(checkbox.value);
        if (checkbox.checked) {
          if (selectedTagIds.size >= 20) {
            checkbox.checked = false;
            toast('К статье можно применить не более 20 меток', 'error');
            return;
          }
          selectedTagIds.add(tagId);
        } else selectedTagIds.delete(tagId);
        markDirty();
        renderTagPicker();
      });
      selectedTagsEl?.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-unselect-tag]');
        if (!btn) return;
        selectedTagIds.delete(Number(btn.dataset.unselectTag));
        markDirty();
        renderTagPicker();
      });
      addLocalTagBtn?.addEventListener('click', () => {
        const unit = currentUnit();
        if (!unit) { toast('Сначала выберите подразделение для статьи', 'error'); return; }
        openLocalTagModal({
          unitId: unit.id,
          unitName: unit.name,
          onCreated(tag) {
            allTags.push(tag);
            selectedTagIds.add(tag.id);
            tagSearchQuery = '';
            if (tagSearchEl) tagSearchEl.value = '';
            markDirty();
            renderTagPicker();
          },
        });
      });

      // Политики: показ/скрытие кастомных полей.
      root.querySelectorAll('[data-policy-select]').forEach((select) => {
        select.addEventListener('change', () => {
          const key = select.dataset.policySelect;
          const custom = root.querySelector(`[data-policy-custom="${key}"]`);
          if (custom) custom.hidden = select.value !== 'custom';
          markDirty();
        });
      });
      root.querySelectorAll('[data-policy-units], [data-policy-users]').forEach((sel) => sel.addEventListener('change', markDirty));

      // Вкладки предпросмотра для узких экранов.
      paneTabEls.forEach((tab) => {
        tab.addEventListener('click', () => {
          paneTabEls.forEach((t) => t.classList.toggle('active', t === tab));
          panesEl.classList.toggle('show-preview', tab.dataset.paneTab === 'preview');
        });
      });

      // Вставка Markdown в позицию курсора.
      function setSelection(start, end = start) {
        contentEl.focus();
        contentEl.setSelectionRange(start, end);
      }
      function replaceRange(start, end, text, selectStart, selectEnd) {
        const value = contentEl.value;
        contentEl.value = value.slice(0, start) + text + value.slice(end);
        contentEl.dispatchEvent(new Event('input', { bubbles: true }));
        setSelection(selectStart ?? start + text.length, selectEnd ?? selectStart ?? start + text.length);
      }
      function wrap(before, after, placeholder) {
        const start = contentEl.selectionStart;
        const end = contentEl.selectionEnd;
        const selected = contentEl.value.slice(start, end) || placeholder;
        const text = before + selected + after;
        contentEl.focus();
        contentEl.value = contentEl.value.slice(0, start) + text + contentEl.value.slice(end);
        contentEl.dispatchEvent(new Event('input', { bubbles: true }));
        setSelection(start + before.length, start + before.length + selected.length);
      }
      function prefixSelectedLines(prefix) {
        const start = contentEl.selectionStart;
        const end = contentEl.selectionEnd;
        const value = contentEl.value;
        const lineStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
        const selected = value.slice(start, end);
        const base = selected || 'Текст';
        const lines = base.split('\n').map((line) => prefix + line);
        const text = `${lineStart === 0 || value[lineStart - 1] !== '\n' ? '' : ''}${lines.join('\n')}`;
        const insert = (lineStart === 0 || value.slice(0, lineStart).endsWith('\n')) ? text : `\n${text}`;
        const pos = start + (insert.startsWith('\n') ? 1 : 0);
        contentEl.focus();
        contentEl.value = value.slice(0, lineStart) + insert + value.slice(end);
        contentEl.dispatchEvent(new Event('input', { bubbles: true }));
        setSelection(pos, pos + text.length);
      }
      function insertBlock(text) {
        const start = contentEl.selectionStart;
        const end = contentEl.selectionEnd;
        const value = contentEl.value;
        const before = value.slice(0, start);
        const after = value.slice(end);
        const leading = before && !before.endsWith('\n') ? '\n\n' : '';
        const trailing = after && !after.startsWith('\n') ? '\n\n' : (after ? '' : '\n');
        const insert = leading + text + trailing;
        contentEl.focus();
        contentEl.value = before + insert + after;
        contentEl.dispatchEvent(new Event('input', { bubbles: true }));
        setSelection(start + leading.length, start + leading.length + text.length);
      }
      function insertImageMarkdown(attachment, filename) {
        const alt = String(filename || attachment.original_name || 'изображение').replace(/[\[\]\n\r]/g, ' ').replace(/\.(png|jpe?g|gif|webp|bmp|avif)$/i, '');
        insertBlock(`![${alt}](/api/attachments/${attachment.id})`);
      }
      const mdActions = {
        heading: () => prefixSelectedLines('## '),
        bold: () => wrap('**', '**', 'полужирный текст'),
        italic: () => wrap('*', '*', 'курсив'),
        code: () => {
          const sel = contentEl.value.slice(contentEl.selectionStart, contentEl.selectionEnd);
          if (sel.includes('\n')) wrap('```\n', '\n```', 'код');
          else wrap('`', '`', 'код');
        },
        link: () => {
          const start = contentEl.selectionStart;
          const end = contentEl.selectionEnd;
          const label = contentEl.value.slice(start, end) || 'Текст ссылки';
          replaceRange(start, end, `[${label}](https://)`, start + label.length + 3, start + label.length + 11);
        },
        quote: () => prefixSelectedLines('> '),
        ul: () => prefixSelectedLines('- '),
        ol: () => prefixSelectedLines('1. '),
        table: () => insertBlock('| Колонка 1 | Колонка 2 |\n|---|---|\n| Значение | Значение |'),
        image: () => imageInput?.click(),
        file: () => fileInput?.click(),
      };
      root.querySelectorAll('[data-md]').forEach((btn) => {
        btn.addEventListener('click', () => { mdActions[btn.dataset.md]?.(); });
      });
      root.querySelector('#ai-open')?.addEventListener('click', () => aiModal({
        getTitle: () => titleEl.value.trim(),
        getContent: () => contentEl.value,
      }));

      // Вложения.
      function paintAttachments() {
        if (!uploadListEl) return;
        uploadListEl.innerHTML = currentAttachments.length
          ? currentAttachments.map((att) => attachmentRow(att, { allowManage: allowUpload, allowInsert: allowUpload })).join('')
          : '';
        uploadListEl.querySelectorAll('[data-att-insert]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const att = currentAttachments.find((x) => x.id === Number(btn.dataset.attInsert));
            if (!att) return;
            if (att.is_image) insertImageMarkdown(att, att.original_name);
            else {
              const name = att.original_name.replace(/[\[\]]/g, ' ');
              insertBlock(`[${name}](/api/attachments/${att.id})`);
            }
          });
        });
        uploadListEl.querySelectorAll('[data-att-delete]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const att = currentAttachments.find((x) => x.id === Number(btn.dataset.attDelete));
            if (!att) return;
            const ok = await confirmDialog({ title: 'Удалить вложение?', message: `Файл «${esc(att.original_name)}» будет удалён из статьи и из хранилища.${contentEl.value.includes(`/api/attachments/${att.id}`) ? ' Ссылка на него в тексте перестанет работать.' : ''}`, confirmText: 'Удалить', danger: true });
            if (!ok) return;
            try {
              await api(`/api/attachments/${att.id}`, { method: 'DELETE', body: {} });
              currentAttachments = currentAttachments.filter((x) => x.id !== att.id);
              paintAttachments();
              toast('Вложение удалено', 'success');
            } catch (err) { toast(err.message, 'error'); }
          });
        });
      }

      async function uploadFiles(files, insertImage = false) {
        const list = [...files];
        if (!list.length) return;
        if (!currentId) {
          const saved = await saveDraft({ silent: true });
          if (!saved) {
            if (getState().title.length < 3) {
              toast('Сначала укажите заголовок статьи (минимум 3 символа) — без него черновик не сохранится', 'error');
              titleEl.focus();
            }
            return;
          }
          currentId = saved.article.id;
        }
        for (const file of list) {
          if (file.size > 25 * 1024 * 1024) {
            toast(`Файл «${file.name}» больше 25 МБ и не может быть загружен`, 'error');
            continue;
          }
          try {
            saveStateEl.textContent = `Загрузка «${file.name}»…`;
            const res = await apiUpload(`/api/articles/${currentId}/attachments`, file);
            const att = { ...res.attachment, can_download: true };
            currentAttachments.push(att);
            paintAttachments();
            if (insertImage && att.is_image) insertImageMarkdown(att, file.name);
            toast(`Файл «${file.name}» прикреплён`, 'success');
          } catch (err) {
            toast(err.message, 'error');
          }
        }
        saveStateEl.textContent = 'Есть несохранённые изменения';
      }
      root.querySelector('#editor-pick-files')?.addEventListener('click', () => fileInput?.click());
      fileInput?.addEventListener('change', async () => { await uploadFiles(fileInput.files, false); fileInput.value = ''; });
      imageInput?.addEventListener('change', async () => { await uploadFiles(imageInput.files, true); imageInput.value = ''; });
      if (dropzone) {
        ['dragenter', 'dragover'].forEach((ev) => dropzone.addEventListener(ev, (event) => { event.preventDefault(); event.stopPropagation(); dropzone.classList.add('dragover'); }));
        ['dragleave', 'drop'].forEach((ev) => dropzone.addEventListener(ev, (event) => { event.preventDefault(); event.stopPropagation(); dropzone.classList.remove('dragover'); }));
        dropzone.addEventListener('drop', async (event) => {
          if (!event.dataTransfer?.files?.length) return;
          const files = [...event.dataTransfer.files];
          const imagesOnly = files.every((f) => /^image\/(png|jpeg|gif|webp|bmp|avif)$/i.test(f.type));
          await uploadFiles(files, imagesOnly);
        });
      }

      function updateAfterSave(detailResp, navigateUrl = null) {
        if (detailResp?.article) {
          // Сохраняем идентификатор и обновляем URL, чтобы загрузка вложений работала без перезагрузки.
          if (!currentId) {
            currentId = detailResp.article.id;
            history.replaceState({}, '', `/article/${currentId}/edit`);
            const back = root.querySelector('#editor-back');
            if (back) { back.href = `/article/${currentId}`; back.innerHTML = `${icon('arrow-left')} К статье`; }
          }
          if (detailResp.article.attachments && (!allowUpload || currentAttachments.length === 0) && effectiveMode === 'proposal') {
            currentAttachments = detailResp.article.attachments.map((a) => ({ ...a }));
          }
        }
        dirty = false;
        saveStateEl.textContent = 'Сохранено';
        void navigateUrl;
      }

      async function saveDraft({ silent = false } = {}) {
        if (busy) return null;
        const state = getState();
        if (state.title.length < 3) {
          if (!silent) {
            toast('Добавьте заголовок статьи (минимум 3 символа)', 'error');
            titleEl.focus();
          }
          return null;
        }
        const payload = { title: state.title, summary: state.summary, content: state.content, tag_ids: state.tag_ids };
        if (effectiveMode === 'proposal') {
          payload.comment = state.comment;
        } else {
          payload.unit_id = state.unit_id;
          if (canChangeAccess) {
            payload.read_policy = parsePolicy('read');
            payload.export_policy = parsePolicy('export');
            payload.files_policy = parsePolicy('files');
          }
        }
        busy = true;
        if (!silent) saveStateEl.textContent = 'Сохранение…';
        try {
          let res;
          if (!currentId) {
            res = await api('/api/articles', { method: 'POST', body: payload });
          } else if (effectiveMode === 'proposal') {
            res = await api(`/api/articles/${currentId}/proposals`, { method: 'POST', body: payload });
          } else {
            res = await api(`/api/articles/${currentId}`, { method: 'PATCH', body: payload });
          }
          updateAfterSave(res);
          if (!silent) toast('Черновик сохранён', 'success');
          return res;
        } catch (err) {
          if (!silent) toast(err.message, 'error');
          else toast(err.message, 'error');
          saveStateEl.textContent = 'Ошибка сохранения';
          return null;
        } finally {
          busy = false;
        }
      }

      async function saveAndFinish() {
        if (busy) return;
        if (getState().title.length < 3) {
          toast('Добавьте заголовок статьи (минимум 3 символа)', 'error');
          titleEl.focus();
          return;
        }
        if (effectiveMode === 'proposal' || effectiveMode === 'direct_published') {
          const original = primaryBtn.innerHTML;
          primaryBtn.disabled = true;
          primaryBtn.innerHTML = `<span class="spinner sm light"></span>Сохранение…`;
          const res = await saveDraft({ silent: true });
          if (!res) {
            primaryBtn.disabled = false;
            primaryBtn.innerHTML = original;
            if (getState().title.length < 3) titleEl.focus();
            return;
          }
          toast(effectiveMode === 'proposal' ? 'Предложение изменения отправлено руководителю' : 'Изменения опубликованы', 'success');
          await ctx.reloadNav().catch(() => {});
          await ctx.navigate(`/article/${currentId}`);
          return;
        }
        const original = primaryBtn.innerHTML;
        primaryBtn.disabled = true;
        primaryBtn.innerHTML = `<span class="spinner sm light"></span>${user.role === 'admin' ? 'Публикация…' : 'Отправка…'}`;
        const res = await saveDraft({ silent: true });
        if (!res) {
          primaryBtn.disabled = false;
          primaryBtn.innerHTML = original;
          if (getState().title.length < 3) titleEl.focus();
          return;
        }
        const articleId = currentId || res.article.id;
        try {
          if (getState().content.trim().length < 10) {
            toast('Текст статьи слишком короткий для публикации (минимум 10 символов). Черновик сохранён', 'error');
            primaryBtn.disabled = false;
            primaryBtn.innerHTML = original;
            contentEl.focus();
            return;
          }
          const sub = await api(`/api/articles/${articleId}/submit`, { method: 'POST', body: {} });
          toast(sub.status === 'published' ? 'Статья опубликована' : 'Статья отправлена на модерацию руководителю', 'success');
          await ctx.reloadNav().catch(() => {});
          await ctx.navigate(`/article/${articleId}`);
        } catch (err) {
          toast(err.message, 'error');
          primaryBtn.disabled = false;
          primaryBtn.innerHTML = original;
        }
      }

      primaryBtn?.addEventListener('click', saveAndFinish);
      draftBtn?.addEventListener('click', async () => {
        if (draftBtn.disabled) return;
        const original = draftBtn.innerHTML;
        draftBtn.disabled = true;
        draftBtn.innerHTML = '<span class="spinner sm"></span>Сохранение…';
        await saveDraft({ silent: false });
        draftBtn.disabled = false;
        draftBtn.innerHTML = original;
      });
      root.querySelector('.editor-page')?.addEventListener('keydown', function onEditorKey(event) {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          event.preventDefault();
          if (root.querySelector('#editor-content')) saveDraft({ silent: false });
        }
      });

      paintAttachments();
      renderTagPicker();
      updatePreview();
      if (effectiveMode === 'proposal' && proposal) saveStateEl.textContent = 'Загружено предложение';
    },
  };
}

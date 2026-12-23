import { api, downloadWithToast } from '../api.js';
import {
  icon, esc, avatar, fmtDate, fmtDateTime, unitTypeIcon, statusBadge,
  openModal, confirmDialog, toast, formatBytes, STATUS_LABELS, POLICY_LABELS, tagChip,
} from '../ui.js';
import { renderMarkdownDetailed, readingMinutes } from '../markdown.js';

function actionButton(action, label, iconName, cls = 'btn-secondary', extra = '') {
  return `<button class="btn ${cls}" type="button" data-action="${action}" ${extra}>${icon(iconName)} ${label}</button>`;
}

function openCommentModal({ title, subtitle, confirmText, danger = false, required = false, placeholder = 'Комментарий…', submit }) {
  return openModal({
    title: esc(title),
    subtitle: esc(subtitle || ''),
    size: 'narrow',
    body: `<form id="comment-modal-form" class="form-grid" novalidate>
      <div class="field">
        <label class="field-label" for="review-comment">Комментарий ${required ? '<span class="required">*</span>' : '<span style="font-weight:400;color:#8a96a8">(необязательно)</span>'}</label>
        <textarea class="textarea review-comment" id="review-comment" placeholder="${esc(placeholder)}" ${required ? 'required' : ''}></textarea>
        ${required ? '<span class="field-hint">Комментарий увидит автор статьи. Опишите, что нужно исправить.</span>' : '<span class="field-hint">Комментарий увидит автор статьи.</span>'}
        <div class="field-error" id="review-error" hidden></div>
      </div>
    </form>`,
    footer: `<button type="button" class="btn btn-secondary" data-modal-cancel>Отмена</button><button type="submit" form="comment-modal-form" class="btn ${danger ? 'btn-danger-solid' : 'btn-primary'}" id="review-submit">${esc(confirmText)}</button>`,
    onMount(modal) {
      const form = modal.body.querySelector('#comment-modal-form');
      const textarea = modal.body.querySelector('#review-comment');
      const errorEl = modal.body.querySelector('#review-error');
      const submitBtn = modal.footer.querySelector('#review-submit');
      const cancelBtn = modal.footer.querySelector('[data-modal-cancel]');
      cancelBtn.addEventListener('click', () => modal.close());
      textarea.focus();
      let busy = false;
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;
        const value = textarea.value.trim();
        errorEl.hidden = true;
        if (required && value.length < 3) {
          errorEl.hidden = false;
          errorEl.textContent = 'Введите комментарий (минимум 3 символа)';
          textarea.focus();
          return;
        }
        busy = true;
        const original = submitBtn.innerHTML;
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span class="spinner sm light"></span>Сохранение…';
        try {
          await submit(value);
          modal.close();
        } catch (err) {
          busy = false;
          submitBtn.disabled = false;
          submitBtn.innerHTML = original;
          errorEl.hidden = false;
          errorEl.textContent = err.message || 'Не удалось выполнить действие';
        }
      });
    },
  });
}

function proposalPreviewModal(a) {
  const p = a.proposal;
  const rendered = renderMarkdownDetailed(p.content || '', { blockImages: true }).html;
  openModal({
    title: 'Предлагаемые изменения',
    subtitle: `${esc(p.proposer_name)} · ${fmtDateTime(p.created_at)}`,
    size: 'wide',
    body: `
      <div class="notice" style="margin-bottom:14px">${icon('info')}<div>Предложенная версия ещё не опубликована. Действующая статья остаётся доступной читателям.</div></div>
      <h2 style="font-size:20px;letter-spacing:-.025em;color:#161c2d;margin-bottom:7px">${esc(p.title)}</h2>
      ${p.summary ? `<p style="color:#607087;font-size:13px;margin-bottom:13px">${esc(p.summary)}</p>` : ''}
      ${p.comment ? `<div class="notice" style="margin-bottom:15px">${icon('message')}<div><strong>Комментарий автора:</strong> ${esc(p.comment)}</div></div>` : ''}
      <div class="diff-preview" style="max-height:55vh"><div class="md">${rendered || '<p>Текст не указан.</p>'}</div></div>
    `,
    footer: `<button type="button" class="btn btn-secondary" data-modal-close>Закрыть</button>`,
  });
}

async function openAccessModal(a, ctx, refresh) {
  let directory = [];
  try {
    const res = await api('/api/directory');
    directory = res.items || [];
  } catch { /* если справочник недоступен, кастомный выбор пользователей будет пуст — сервер проверит */ }
  const units = ctx.nav?.units || [];
  const defs = [
    { key: 'read', label: 'Кто может читать статью', icon: 'eye' },
    { key: 'export', label: 'Кто может выгружать PDF', icon: 'download' },
    { key: 'files', label: 'Кто может скачивать вложения', icon: 'paperclip' },
  ];
  const fields = defs.map((def) => {
    const policy = a.policies?.[def.key] || { level: 'author' };
    const selectedUnits = new Set((policy.unit_ids || []).map(Number));
    const selectedUsers = new Set((policy.user_ids || []).map(Number));
    return `<div class="policy-field" data-access-field="${def.key}">
      <div class="policy-field-head">${icon(def.icon)}<label for="access-${def.key}">${esc(def.label)}</label></div>
      <select class="select" id="access-${def.key}" data-access-select="${def.key}">
        ${['all', 'unit', 'management', 'author', 'custom'].map((level) => `<option value="${level}" ${policy.level === level ? 'selected' : ''}>${esc(POLICY_LABELS[level])}</option>`).join('')}
      </select>
      <div class="policy-custom" data-access-custom="${def.key}" ${policy.level === 'custom' ? '' : 'hidden'}>
        <label>Подразделения (сотрудники выбранных и вложенных)</label>
        <select class="select-multiple" multiple data-access-units="${def.key}" aria-label="Выбрать подразделения">${units.map((u) => `<option value="${u.id}" ${selectedUnits.has(u.id) ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select>
        <label>Отдельные сотрудники</label>
        <select class="select-multiple" multiple data-access-users="${def.key}" aria-label="Выбрать сотрудников">${directory.map((u) => `<option value="${u.id}" ${selectedUsers.has(u.id) ? 'selected' : ''}>${esc(u.full_name)}${u.unit_name ? ` · ${esc(u.unit_name)}` : ''}</option>`).join('')}</select>
      </div>
    </div>`;
  }).join('');

  openModal({
    title: 'Видимость и доступ',
    subtitle: 'Правила применяются сразу после сохранения. Текст и версия статьи не изменятся; история и аудит сохранятся.',
    body: `<form id="access-form" class="form-grid" novalidate>
      <div class="field-error" id="access-error" hidden></div>
      <div class="policy-fields">${fields}</div>
      <div class="notice">${icon('info')}<div><strong>«Моё подразделение»</strong> — подразделение автора и все вложенные в него. Руководители вышестоящих подразделений входят в этот доступ. Автор и администратор всегда имеют доступ; для остальных правила независимы.</div></div>
    </form>`,
    footer: `<button type="button" class="btn btn-secondary" data-modal-close>Отмена</button><button type="submit" form="access-form" class="btn btn-primary" id="access-submit">${icon('save')} Сохранить доступ</button>`,
    onMount(modal) {
      const form = modal.body.querySelector('#access-form');
      const errEl = modal.body.querySelector('#access-error');
      const submitBtn = modal.footer.querySelector('#access-submit');
      modal.body.querySelectorAll('[data-access-select]').forEach((select) => {
        select.addEventListener('change', () => {
          modal.body.querySelector(`[data-access-custom="${select.dataset.accessSelect}"]`).hidden = select.value !== 'custom';
        });
      });
      let busy = false;
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;
        errEl.hidden = true;
        const payload = {};
        for (const def of defs) {
          const level = modal.body.querySelector(`[data-access-select="${def.key}"]`).value;
          const policy = { level };
          if (level === 'custom') {
            policy.unit_ids = [...modal.body.querySelector(`[data-access-units="${def.key}"]`).selectedOptions].map((o) => Number(o.value));
            policy.user_ids = [...modal.body.querySelector(`[data-access-users="${def.key}"]`).selectedOptions].map((o) => Number(o.value));
            if (!policy.unit_ids.length && !policy.user_ids.length) {
              errEl.hidden = false;
              errEl.textContent = 'Для выбранного уровня доступа укажите хотя бы одно подразделение или сотрудника';
              return;
            }
          }
          payload[`${def.key}_policy`] = policy;
        }
        busy = true;
        const original = submitBtn.innerHTML;
        submitBtn.disabled = true; submitBtn.innerHTML = '<span class="spinner sm light"></span>Сохранение…';
        try {
          await api(`/api/articles/${a.id}`, { method: 'PATCH', body: payload });
          modal.close();
          toast('Настройки видимости обновлены', 'success');
          await refresh();
        } catch (err) {
          busy = false;
          submitBtn.disabled = false; submitBtn.innerHTML = original;
          errEl.hidden = false; errEl.textContent = err.message;
        }
      });
    },
  });
}

async function openHistoryModal(articleId) {
  try {
    const data = await api(`/api/articles/${articleId}/revisions`);
    const items = data.items || [];
    openModal({
      title: 'История версий',
      subtitle: 'Каждая опубликованная версия сохраняется. Автор и проверяющий фиксируются в журнале.',
      size: 'wide',
      body: items.length ? items.map((r) => {
        const rendered = renderMarkdownDetailed(r.content || '', { blockImages: true }).html;
        return `<details class="history-entry">
          <summary style="cursor:pointer;list-style:none">
            <div class="history-head">
              <strong>Версия ${r.revision_number}${r.is_current ? ' · текущая' : ''}${r.change_note ? ` — ${esc(r.change_note)}` : ''}</strong>
              <span>${fmtDateTime(r.published_at || r.created_at)}</span>
            </div>
            <div class="history-body">${esc(r.title)} · редакция: ${esc(r.created_by_name || '—')}${r.is_current ? ' · опубликована' : ''}</div>
          </summary>
          <div class="diff-preview" style="margin-top:10px"><div class="md">${rendered || '<p>Пустая версия</p>'}</div></div>
        </details>`;
      }).join('') : `<div class="empty-state"><div class="empty-state-icon">${icon('history')}</div><h3>Версий пока нет</h3><p>История появится после первой публикации статьи.</p></div>`,
      footer: `<button type="button" class="btn btn-secondary" data-modal-close>Закрыть</button>`,
      onMount() {
        // Закрываем по клику на кнопку в футере (openModal делает это через делегирование).
      },
    });
  } catch (err) {
    toast(err.message, 'error');
  }
}

export async function render(ctx) {
  const { user } = ctx;
  const data = await api(`/api/articles/${ctx.params.id}`);
  const a = data.article;
  const p = data.permissions;
  const rendered = renderMarkdownDetailed(a.content || '', { blockImages: !p.can_download_files });
  const headings = rendered.headings || [];
  const tocHeadings = headings.filter((h) => h.level >= 2 && h.level <= 3);
  const readMins = readingMinutes(a.content || '');
  const published = a.status === 'published';
  const canPublishDirect = user.role === 'admin';
  const submitLabel = canPublishDirect ? 'Опубликовать' : 'Отправить на публикацию';
  const docCode = `WIKI-${String(a.id).padStart(3, '0')}`;
  const updatedAt = a.updated_at || a.created_at;
  const displayDate = published ? (a.published_at || a.first_published_at) : a.created_at;
  const unit = a.unit;

  const tocHtml = tocHeadings.length >= 2 ? `<nav class="article-toc" aria-label="Содержание статьи">
    <div class="article-toc-title">${icon('list')} Содержание</div>
    <ol>${tocHeadings.map((h) => `<li class="${h.level === 3 ? 'toc-l3' : 'toc-l2'}"><a href="#${esc(h.id)}">${esc(h.text)}</a></li>`).join('')}</ol>
  </nav>` : '';

  // ---------- баннеры состояния / модерации / предложений ----------
  const banners = [];
  if (a.status === 'pending') {
    const modName = a.moderator?.full_name || 'проверяющий не назначен';
    banners.push(`<div class="article-banner pending">
      <div class="article-banner-icon">${icon('clock')}</div>
      <div class="article-banner-body">
        <strong>Статья на модерации</strong>
        <p>Проверяющий: ${esc(modName)} · отправлена ${fmtDateTime(a.submitted_at || a.updated_at)}. До решения статья видна только автору и проверяющим.</p>
        ${p.can_moderate ? `<div class="article-banner-actions">
          <button class="btn btn-primary btn-sm" type="button" data-action="approve">${icon('check')} Одобрить и опубликовать</button>
          <button class="btn btn-danger btn-sm" type="button" data-action="reject">${icon('x')} Отклонить</button>
        </div>` : `<div class="article-banner-actions"><span class="muted" style="font-size:11.5px">${p.can_withdraw ? 'Вы можете отозвать статью, чтобы внести правки.' : 'Ожидайте решения проверяющего.'}</span></div>`}
      </div>
    </div>`);
  } else if (a.status === 'rejected') {
    banners.push(`<div class="article-banner rejected">
      <div class="article-banner-icon">${icon('x-circle')}</div>
      <div class="article-banner-body">
        <strong>Статья отклонена${a.reviewer ? ` · ${esc(a.reviewer.full_name)}` : ''}</strong>
        <p>${esc(a.review_comment || 'Проверяющий не оставил комментарий.')} <span class="muted">${a.reviewed_at ? `· ${fmtDateTime(a.reviewed_at)}` : ''}</span></p>
        ${p.can_edit ? `<div class="article-banner-actions"><a class="btn btn-secondary btn-sm" href="/article/${a.id}/edit" data-link>${icon('edit')} Исправить статью</a><span class="muted" style="font-size:11.5px">После исправлений отправьте статью повторно.</span></div>` : ''}
      </div>
    </div>`);
  } else if (a.status === 'draft') {
    banners.push(`<div class="article-banner">
      <div class="article-banner-icon">${icon('edit')}</div>
      <div class="article-banner-body">
        <strong>Черновик</strong>
        <p>Статья ещё не опубликована и не видна читателям. Проверьте текст и отправьте её на публикацию.</p>
        ${p.can_edit ? `<div class="article-banner-actions"><a class="btn btn-secondary btn-sm" href="/article/${a.id}/edit" data-link>${icon('edit')} Редактировать</a></div>` : ''}
      </div>
    </div>`);
  }
  if (published && a.proposal) {
    const pr = a.proposal;
    if (p.can_moderate) {
      banners.push(`<div class="article-banner proposal">
        <div class="article-banner-icon">${icon('edit')}</div>
        <div class="article-banner-body">
          <strong>Предложено изменение опубликованной статьи</strong>
          <p>${esc(pr.proposer_name)} · ${fmtDateTime(pr.created_at)}${pr.comment ? ` · «${esc(pr.comment)}»` : ''}</p>
          <div class="article-banner-actions">
            <button class="btn btn-secondary btn-sm" type="button" data-action="proposal-preview">${icon('eye')} Посмотреть предлагаемый текст</button>
            <button class="btn btn-primary btn-sm" type="button" data-action="approve-proposal">${icon('check')} Одобрить правку</button>
            <button class="btn btn-danger btn-sm" type="button" data-action="reject-proposal">${icon('x')} Отклонить</button>
          </div>
        </div>
      </div>`);
    } else if (a.is_author) {
      banners.push(`<div class="article-banner proposal">
        <div class="article-banner-icon">${icon('history')}</div>
        <div class="article-banner-body">
          <strong>Изменение на согласовании</strong>
          <p>Руководитель проверит предложенную правку${pr.comment ? ` · «${esc(pr.comment)}»` : ''}. Опубликованная версия остаётся доступной читателям.</p>
          <div class="article-banner-actions"><a class="btn btn-secondary btn-sm" href="/article/${a.id}/suggest" data-link>${icon('edit')} Изменить предложение</a></div>
        </div>
      </div>`);
    }
  }
  const bannersHtml = banners.join('');

  // ---------- действия ----------
  const actions = [];
  if (p.can_submit) actions.push(actionButton('submit', submitLabel, 'send', 'btn-primary'));
  if (p.can_withdraw) actions.push(actionButton('withdraw', 'Отозвать с модерации', 'refresh'));
  if (p.can_edit && a.status !== 'pending') {
    const editLabel = a.status === 'published' ? 'Редактировать' : 'Редактировать';
    actions.push(`<a class="btn ${p.can_submit ? 'btn-secondary' : 'btn-primary'}" href="/article/${a.id}/edit" data-link>${icon('edit')} ${editLabel}</a>`);
  }
  if (p.can_propose_edit) actions.push(`<a class="btn btn-secondary" href="/article/${a.id}/suggest" data-link>${icon('edit')} ${a.proposal ? 'Изменить предложение' : 'Предложить изменение'}</a>`);
  if (p.can_export) actions.push(actionButton('pdf', 'Скачать PDF', 'download'));
  if (p.can_delete) actions.push(`<button class="btn btn-ghost" type="button" data-action="delete" title="Удалить статью" aria-label="Удалить статью">${icon('trash')}</button>`);

  const statusSide = `<span class="status-pill status-${a.status}"><span class="status-dot"></span>${STATUS_LABELS[a.status] || a.status}</span>`;
  const tagRefs = a.tag_refs?.length ? a.tag_refs : (a.tags || []).map((name) => ({ name, scope: 'global' }));
  const tagsHtml = tagRefs.length ? `<div class="tag-list" style="margin-top:11px">${tagRefs.map((t) => tagChip(t, { link: true })).join('')}</div>` : '';

  const attachmentsHtml = a.attachments.length ? `
    <section class="aside-block" aria-label="Вложения">
      <div class="aside-block-head"><h3>Вложения · ${a.attachments.length}</h3>${!p.can_download_files ? `<span title="Скачивание ограничено автором">${icon('lock')}</span>` : ''}</div>
      <div class="aside-block-body">
        <div class="attachment-list">
          ${a.attachments.map((att) => `<button type="button" class="attachment-item ${att.can_download ? '' : 'locked'}" data-attachment-id="${att.id}" data-attachment-name="${esc(att.original_name)}" data-can-download="${att.can_download ? '1' : '0'}" title="${att.can_download ? 'Скачать вложение' : 'Скачивание недоступно по политике автора'}">
            <span class="attachment-icon ${att.is_image ? 'image' : ''}">${icon(att.is_image ? 'image' : 'file')}</span>
            <span class="attachment-info"><span class="attachment-name">${esc(att.original_name)}</span><span class="attachment-size">${formatBytes(att.size)}${att.is_image ? ' · изображение' : ''}</span></span>
            <span class="attachment-action">${icon(att.can_download ? 'download' : 'lock')}</span>
          </button>`).join('')}
        </div>
      </div>
    </section>` : '';

  const noExportNote = !p.can_export && published
    ? `<span class="lock-note restricted" title="${esc('Выгрузка PDF ограничена настройками видимости')}">${icon('lock')} PDF: недоступен</span>`
    : `<span class="lock-note">${icon('download')} PDF: доступен</span>`;
  const noFilesNote = a.attachments.length
    ? (!p.can_download_files
      ? `<span class="lock-note restricted" title="${esc('Скачивание вложений ограничено настройками видимости')}">${icon('lock')} Вложения: скачивание ограничено</span>`
      : `<span class="lock-note">${icon('paperclip')} Вложения: доступны</span>`)
    : '';

  const footerNote = `<div class="article-footer-note">
    <div class="flex items-center gap-12" style="flex-wrap:wrap">${noExportNote}${noFilesNote}</div>
    <span>Обновлено ${fmtDateTime(updatedAt)}</span>
  </div>`;

  const authorBlock = `<div class="author-card">
      ${avatar(a.author, 'lg')}
      <div class="grow"><strong>${esc(a.author.full_name)}</strong><span>${esc(a.author.title || 'Автор материала')}</span>${a.author.email ? `<span style="font-size:11px">${esc(a.author.email)}</span>` : ''}</div>
    </div>
    <div class="prop-list" style="padding-top:2px">
      <div class="prop-row"><div class="prop-label">Подразделение</div><div class="prop-value">${unit ? `<a href="/unit/${unit.id}" data-link>${esc(unit.name)}</a>` : '—'}</div></div>
      <div class="prop-row"><div class="prop-label">Роль автора</div><div class="prop-value">${{ admin: 'Администратор', manager: 'Руководитель', employee: 'Сотрудник' }[a.author.role] || ''}</div></div>
    </div>`;

  const propsBlock = `<div class="prop-list">
      <div class="prop-row"><div class="prop-label">Статус</div><div class="prop-value">${statusSide}</div></div>
      <div class="prop-row"><div class="prop-label">Код</div><div class="prop-value mono" style="font-size:11.5px">${docCode}</div></div>
      <div class="prop-row"><div class="prop-label">Версия</div><div class="prop-value">${a.current_version ? `Версия ${a.current_version}` : 'Черновик'}</div></div>
      <div class="prop-row"><div class="prop-label">${published ? 'Опубликовано' : 'Создано'}</div><div class="prop-value">${fmtDate(displayDate)}</div></div>
      ${a.reviewer ? `<div class="prop-row"><div class="prop-label">Проверил</div><div class="prop-value">${esc(a.reviewer.full_name)}</div></div>` : ''}
      <div class="prop-row"><div class="prop-label">Обновлено</div><div class="prop-value">${fmtDate(updatedAt, { withTime: true })}</div></div>
    </div>
    ${tagsHtml}`;

  const accessBlock = `
    <div class="access-list">
      <div class="access-item"><span class="access-icon">${icon('eye')}</span><div class="access-text"><strong>Чтение статьи</strong><span>${esc(a.access_labels.read)}</span></div></div>
      <div class="access-item"><span class="access-icon">${icon('download')}</span><div class="access-text"><strong>Выгрузка PDF</strong><span>${esc(a.access_labels.export)}</span></div></div>
      <div class="access-item"><span class="access-icon">${icon('paperclip')}</span><div class="access-text"><strong>Скачивание файлов</strong><span>${esc(a.access_labels.files)}</span></div></div>
    </div>
    <div class="field-hint" style="margin-top:11px">Правила задаёт автор статьи. Администратор имеет полный доступ.</div>`;
  const accessEditButton = p.can_change_access
    ? `<button type="button" class="btn btn-ghost btn-sm" id="access-edit-btn" style="margin-top:8px;margin-left:-7px">${icon('edit')} Настроить доступ</button>`
    : '';

  const historyBlock = a.version > 0
    ? `<button type="button" class="btn btn-ghost btn-sm btn-block" id="article-history-btn" style="justify-content:flex-start">${icon('history')} История версий <span class="muted" style="margin-left:auto;font-weight:500">${a.version}</span></button>`
    : '';

  const html = `<div class="article-page">
    <nav class="breadcrumbs" aria-label="Навигационная цепочка">
      <a href="/articles" data-link>Все статьи</a>
      ${a.breadcrumbs.map((b) => `<span class="sep">${icon('chevron-right')}</span><a href="/unit/${b.id}" data-link>${esc(b.name)}</a>`).join('')}
      <span class="sep">${icon('chevron-right')}</span><span class="current">${esc(a.title)}</span>
    </nav>
    <div class="article-layout">
      <div class="article-main">
        <article class="article-paper">
          <header class="article-head">
            <div class="article-head-top">
              <div class="article-kicker"><span class="doc-symbol">${docCode}</span> Материал базы знаний</div>
              ${published ? '' : statusBadge(a.status)}
            </div>
            <h1 class="article-title">${esc(a.title)}</h1>
            ${a.summary ? `<p class="article-summary">${esc(a.summary)}</p>` : ''}
            <div class="article-meta-row">
              <span class="author-meta">${avatar(a.author, 'sm')} ${esc(a.author.full_name)}${a.author.title ? ` <span style="font-weight:400;color:#7e8ca1">· ${esc(a.author.title)}</span>` : ''}</span>
              <span class="dot"></span>
              <span class="meta-info">${icon(unitTypeIcon(unit?.type || 'division'))} ${unit ? `<a href="/unit/${unit.id}" data-link style="color:inherit;text-decoration:none">${esc(unit.name)}</a>` : 'Без подразделения'}</span>
              <span class="dot"></span>
              <span class="meta-info">${icon('calendar')} ${published ? `Опубликовано ${fmtDate(displayDate)}` : `Создано ${fmtDate(displayDate)}`}</span>
              <span class="dot"></span>
              <span class="meta-info">${icon('clock')} ${readMins} мин чтения</span>
            </div>
            ${actions.length ? `<div class="article-actions">${actions.join('')}</div>` : ''}
          </header>
          ${bannersHtml}
          <div class="article-body">
            ${tocHtml}
            <div class="md article-content" id="article-content">${rendered.html || '<p class="muted">Текст статьи пуст.</p>'}</div>
          </div>
          ${footerNote}
        </article>
      </div>
      <aside class="article-aside" aria-label="Свойства и материалы статьи">
        <section class="aside-block"><div class="aside-block-head"><h3>Автор</h3></div><div class="aside-block-body">${authorBlock}</div></section>
        <section class="aside-block"><div class="aside-block-head"><h3>Свойства</h3></div><div class="aside-block-body">${propsBlock}${historyBlock}</div></section>
        <section class="aside-block"><div class="aside-block-head"><h3>Доступ</h3><span title="Правила видимости">${icon('shield')}</span></div><div class="aside-block-body">${accessBlock}${accessEditButton}</div></section>
        ${attachmentsHtml}
      </aside>
    </div>
  </div>`;

  return {
    title: a.title,
    html,
    async mount(root) {
      // Отмечаем прочитанной; счётчики в сайдбаре обновляются без перерисовки страницы.
      if (a.status === 'published') {
        api(`/api/articles/${a.id}/read`, { method: 'POST', body: {} })
          .then((res) => { if (res?.marked) ctx.reloadNav(); })
          .catch(() => {});
      }
      const refresh = async () => {
        await ctx.reloadNav().catch(() => {});
        await ctx.handleRoute();
      };
      const run = async (button, fn) => {
        if (button.disabled) return;
        const original = button.innerHTML;
        button.disabled = true;
        button.innerHTML = `<span class="spinner sm ${button.classList.contains('btn-primary') || button.classList.contains('btn-danger-solid') ? 'light' : ''}"></span>Выполняется…`;
        try {
          await fn();
        } catch (err) {
          button.disabled = false;
          button.innerHTML = original;
          toast(err.message || 'Не удалось выполнить действие', 'error');
        }
      };

      root.querySelector('#article-history-btn')?.addEventListener('click', () => openHistoryModal(a.id));
      root.querySelector('#access-edit-btn')?.addEventListener('click', () => openAccessModal(a, ctx, refresh));

      root.querySelectorAll('.article-toc a').forEach((link) => {
        link.addEventListener('click', (event) => {
          event.preventDefault();
          const target = document.getElementById(link.getAttribute('href').slice(1));
          target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          history.replaceState({}, '', `#${link.getAttribute('href').slice(1)}`);
        });
      });

      root.querySelectorAll('[data-action]').forEach((button) => {
        button.addEventListener('click', async () => {
          const action = button.dataset.action;
          if (action === 'pdf') {
            await run(button, async () => {
              await downloadWithToast(`/api/articles/${a.id}/export.pdf`, `article-${a.id}.pdf`, null);
              toast('PDF сформирован и сохранён', 'success');
            });
            return;
          }
          if (action === 'submit') {
            const answer = await confirmDialog({
              title: 'Отправить статью на публикацию?',
              message: canPublishDirect
                ? 'Статья будет опубликована сразу и станет доступна читателям согласно настройкам видимости.'
                : 'Руководитель проверит статью и примет решение. До публикации она не будет видна читателям.',
              confirmText: submitLabel,
            });
            if (!answer) return;
            await run(button, async () => {
              const res = await api(`/api/articles/${a.id}/submit`, { method: 'POST', body: {} });
              toast(res.status === 'published' ? 'Статья опубликована' : 'Статья отправлена на модерацию руководителю', 'success');
              await refresh();
            });
            return;
          }
          if (action === 'withdraw') {
            const answer = await confirmDialog({ title: 'Отозвать статью с модерации?', message: 'Статья вернётся в черновик, и вы сможете отредактировать её перед повторной отправкой.', confirmText: 'Отозвать' });
            if (!answer) return;
            await run(button, async () => {
              await api(`/api/articles/${a.id}/withdraw`, { method: 'POST', body: {} });
              toast('Статья возвращена в черновики', 'success');
              await refresh();
            });
            return;
          }
          if (action === 'delete') {
            const answer = await confirmDialog({ title: 'Удалить статью?', message: `Статья «${esc(a.title)}»${a.status === 'published' ? ' будет удалена вместе со всеми версиями, уведомлениями и вложениями' : ' и её вложения будут удалены без возможности восстановления'}. Продолжить?`, confirmText: 'Удалить навсегда', danger: true });
            if (!answer) return;
            await run(button, async () => {
              await api(`/api/articles/${a.id}`, { method: 'DELETE', body: {} });
              toast('Статья удалена', 'success');
              await ctx.reloadNav().catch(() => {});
              await ctx.navigate(`/unit/${a.unit_id}`);
            });
            return;
          }
          if (action === 'approve') {
            openCommentModal({
              title: 'Одобрить и опубликовать?',
              subtitle: 'Статья станет доступна читателям. Автору и читателям будут созданы уведомления о новой статье.',
              confirmText: 'Опубликовать',
              placeholder: 'Например: отличная инструкция, публикуем…',
              submit: async (comment) => {
                const res = await api(`/api/articles/${a.id}/approve`, { method: 'POST', body: { comment } });
                if (res.hidden_after_publish) {
                  toast('Статья опубликована. После публикации она стала недоступна вам по правилам видимости автора', 'success', 6500);
                  await ctx.reloadNav().catch(() => {});
                  await ctx.navigate('/moderation');
                  return;
                }
                toast('Статья опубликована. Читатели получат уведомления', 'success');
                await refresh();
              },
            });
            return;
          }
          if (action === 'reject') {
            openCommentModal({
              title: 'Отклонить статью?',
              subtitle: 'Статья вернётся автору. Обязательно укажите, что нужно исправить.',
              confirmText: 'Отклонить',
              danger: true,
              required: true,
              placeholder: 'Опишите замечания и что нужно доработать…',
              submit: async (comment) => {
                await api(`/api/articles/${a.id}/reject`, { method: 'POST', body: { comment } });
                toast('Статья отклонена, комментарий отправлен автору', 'success');
                await refresh();
              },
            });
            return;
          }
          if (action === 'proposal-preview') {
            proposalPreviewModal(a);
            return;
          }
          if (action === 'approve-proposal') {
            openCommentModal({
              title: 'Одобрить предложенную правку?',
              subtitle: 'Изменения будут опубликованы как новая версия. История версий сохранится.',
              confirmText: 'Одобрить и опубликовать',
              placeholder: 'Комментарий автору (необязательно)…',
              submit: async (comment) => {
                await api(`/api/proposals/${a.proposal.id}/approve`, { method: 'POST', body: { comment } });
                toast('Правка одобрена и опубликована', 'success');
                await refresh();
              },
            });
            return;
          }
          if (action === 'reject-proposal') {
            openCommentModal({
              title: 'Отклонить предложенную правку?',
              subtitle: 'Опубликованная версия статьи останется без изменений.',
              confirmText: 'Отклонить правку',
              danger: true,
              required: true,
              placeholder: 'Почему правка не может быть принята в таком виде?',
              submit: async (comment) => {
                await api(`/api/proposals/${a.proposal.id}/reject`, { method: 'POST', body: { comment } });
                toast('Предложенная правка отклонена', 'success');
                await refresh();
              },
            });
          }
        });
      });

      root.querySelectorAll('[data-attachment-id]').forEach((button) => {
        button.addEventListener('click', async () => {
          const canDownload = button.dataset.canDownload === '1';
          const attachmentId = button.dataset.attachmentId;
          const name = button.dataset.attachmentName || `attachment-${attachmentId}`;
          if (!canDownload) {
            toast('У вас есть доступ к тексту статьи, но скачивание вложений ограничено автором', 'info');
            return;
          }
          button.disabled = true;
          try {
            await downloadWithToast(`/api/attachments/${attachmentId}?download=1`, name, null);
            toast(`Файл «${name}» сохранён`, 'success');
          } catch (err) {
            toast(err.message, 'error');
          } finally {
            button.disabled = false;
          }
        });
      });
    },
  };
}

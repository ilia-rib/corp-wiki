import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { getDb } from './db.mjs';
import { getConfig } from './config.mjs';
import { escapeHtml, formatBytes, nowIso } from './util.mjs';
import { renderMarkdown } from '../public/js/markdown.js';
import { UNIT_TYPES } from './security.mjs';
import { buildNativePdf } from './pdf-native.mjs';

function ruDateTime(value) {
  const d = value ? new Date(value) : new Date();
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

function ruDate(value) {
  const d = value ? new Date(value) : new Date();
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: 'long', year: 'numeric' }).format(d);
}

function browserCandidates() {
  const cfg = getConfig();
  const candidates = [];
  if (cfg.chromePath) candidates.push(cfg.chromePath);
  if (process.env.CHROME_PATH && process.env.CHROME_PATH !== cfg.chromePath) candidates.push(process.env.CHROME_PATH);
  if (process.platform === 'win32') {
    const p = process.env;
    candidates.push(
      path.join(p['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(p.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(p.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(p.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(p['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe')
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    );
  } else {
    candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable');
  }
  return [...new Set(candidates.filter(Boolean))];
}

function runBrowser(exe, args, timeoutMs = 50000) {
  return new Promise((resolve, reject) => {
    let stderr = '';
    let stdout = '';
    let settled = false;
    const child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error(`Браузер не завершил печать за ${Math.round(timeoutMs / 1000)} с`));
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout = (stdout + d.toString()).slice(-2000); });
    child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-4000); });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`Браузер завершился с кодом ${code}: ${stderr.slice(-600)}`));
    });
  });
}

function inlineImages(html, detail) {
  const attachments = detail.article.attachments;
  const byId = new Map(attachments.map((a) => [a.id, a]));
  const uploadsDir = getConfig().uploadsDir;
  return html.replace(/<img\s+[^>]*src="\/api\/attachments\/(\d+)"[^>]*>/g, (match, id) => {
    const att = byId.get(Number(id));
    if (!att) return '<span class="img-missing">[Изображение недоступно]</span>';
    if (!att.can_download) return `<span class="img-missing">[Изображение «${escapeHtml(att.original_name)}» недоступно: скачивание файлов ограничено]</span>`;
    if (!att.is_image) return match;
    const row = getDb().prepare('SELECT stored_name FROM attachments WHERE id = ?').get(att.id);
    if (!row) return '<span class="img-missing">[Изображение недоступно]</span>';
    try {
      const buf = fs.readFileSync(path.join(uploadsDir, path.basename(row.stored_name)));
      return match.replace(/src="[^"]*"/, `src="data:${att.mime};base64,${buf.toString('base64')}"`);
    } catch {
      return '<span class="img-missing">[Изображение недоступно]</span>';
    }
  });
}

export function buildPdfHtml(detail, exportInfo = {}) {
  const { article, permissions } = detail;
  const unitPath = article.breadcrumbs.map((b) => b.name).join(' → ') || article.unit?.name || 'Без подразделения';
  const authorLine = `${article.author.full_name}${article.author.title ? ` — ${article.author.title}` : ''}`;
  const render = renderMarkdown(article.content, { blockImages: !permissions.can_download_files });
  const contentHtml = permissions.can_download_files ? inlineImages(render, detail) : render;
  const versionLabel = article.current_version ? `Версия ${article.current_version}` : 'Черновик';
  const published = article.status === 'published';
  const generatedAt = ruDateTime(exportInfo.exportedAt ?? nowIso());
  const footer = `Автор: ${article.author.full_name} · Подразделение: ${unitPath} · ${versionLabel} · ${published ? 'Опубликовано ' + ruDate(article.published_at) : 'Черновик'} · Выгружено ${generatedAt}`;
  const tagsHtml = article.tags.length ? `<div class="tags">${article.tags.map((t) => `<span class="tag">#${escapeHtml(t)}</span>`).join('')}</div>` : '';
  const attachments = article.attachments?.length
    ? `<section class="attachments">
        <h2>Вложения</h2>
        <ul>${article.attachments.map((a) => `<li><strong>${escapeHtml(a.original_name)}</strong> <span>${formatBytes(a.size)}</span></li>`).join('')}</ul>
        ${!permissions.can_download_files ? '<p class="note">Содержимое вложений не включено в PDF: политика доступа к файлам ограничивает их скачивание.</p>' : ''}
      </section>`
    : '';
  const proposalNote = article.proposal
    ? `<div class="notice">Внимание: существует предложение об изменении статьи от ${escapeHtml(article.proposal.proposer_name)}. В PDF включена действующая опубликованная версия.</div>`
    : '';
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>${escapeHtml(article.title)}</title>
<style>
  @page { size: A4; margin: 20mm 15mm 27mm 15mm; }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: "Segoe UI", Arial, sans-serif; color: #1c2433; font-size: 10.5pt; line-height: 1.58; margin: 0; }
  .doc-head { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #2563eb; padding-bottom: 9pt; margin-bottom: 18pt; }
  .brand { display: flex; gap: 8pt; align-items: center; font-weight: 700; font-size: 13pt; color: #111827; }
  .brand-mark { width: 24pt; height: 24pt; border-radius: 7pt; background: #2563eb; color: #fff; text-align: center; line-height: 24pt; font-size: 13pt; }
  .doc-kind { color: #64748b; font-size: 8.5pt; text-transform: uppercase; letter-spacing: .08em; }
  .cover { margin-bottom: 18pt; }
  .status { display: inline-block; font-size: 8pt; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: #1d4ed8; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 20pt; padding: 3pt 9pt; margin-bottom: 8pt; }
  h1 { font-size: 25pt; line-height: 1.2; letter-spacing: -0.025em; margin: 0 0 8pt; color: #0f172a; }
  .summary { font-size: 12pt; color: #475569; line-height: 1.5; margin: 0 0 13pt; }
  .authorship { width: 100%; border-collapse: collapse; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8pt; margin-bottom: 12pt; page-break-inside: avoid; }
  .authorship td { padding: 6pt 9pt; border-bottom: 1px solid #e8edf4; vertical-align: top; }
  .authorship tr:last-child td { border-bottom: 0; }
  .authorship td.k { width: 33%; color: #64748b; font-size: 8.5pt; }
  .authorship td.v { font-weight: 600; color: #162033; font-size: 9.5pt; }
  .tags { margin: 6pt 0 0; }
  .tag { display: inline-block; font-size: 8pt; padding: 2pt 7pt; border-radius: 10pt; background: #f1f5f9; color: #475569; margin: 0 4pt 4pt 0; }
  .notice { background: #fffbeb; border: 1px solid #fde68a; padding: 8pt 10pt; border-radius: 6pt; font-size: 9pt; margin: 10pt 0; }
  .content { border-top: 1px solid #e2e8f0; padding-top: 15pt; }
  .content h1, .content h2, .content h3, .content h4 { color: #0f172a; line-height: 1.28; page-break-after: avoid; }
  .content h1 { font-size: 19pt; margin: 20pt 0 8pt; }
  .content h2 { font-size: 15.5pt; margin: 18pt 0 7pt; padding-bottom: 4pt; border-bottom: 1px solid #edf1f6; }
  .content h3 { font-size: 12.5pt; margin: 14pt 0 5pt; }
  .content h4 { font-size: 11pt; margin: 12pt 0 4pt; }
  .content p { margin: 0 0 8pt; orphans: 3; widows: 3; }
  .heading-anchor { display: none; }
  .content a { color: #1d4ed8; text-decoration: none; }
  .content ul, .content ol { padding-left: 20pt; margin: 5pt 0 9pt; }
  .content li { margin-bottom: 3pt; }
  .content li > ul, .content li > ol { margin-top: 3pt; }
  .content blockquote { margin: 10pt 0; padding: 6pt 12pt; border-left: 3pt solid #94a3b8; color: #475569; background: #f8fafc; }
  .content code { font-family: Consolas, "Courier New", monospace; font-size: 9pt; background: #eef2f7; padding: 1pt 4pt; border-radius: 3pt; }
  .md-code-block { margin: 10pt 0; border: 1px solid #1e293b; border-radius: 6pt; overflow: hidden; page-break-inside: avoid; }
  .md-code-lang { font-size: 7.5pt; text-transform: uppercase; color: #94a3b8; padding: 4pt 9pt; background: #0f172a; }
  pre { margin: 0; background: #111827; color: #e2e8f0; padding: 10pt 11pt; font-size: 8.5pt; line-height: 1.45; white-space: pre-wrap; word-break: break-word; }
  pre code { background: transparent; padding: 0; color: inherit; }
  .md-table-wrap { margin: 10pt 0; }
  table { width: 100%; border-collapse: collapse; font-size: 9pt; }
  th, td { border: 1px solid #dbe3ee; padding: 5pt 7pt; text-align: left; vertical-align: top; }
  th { background: #f1f5f9; font-weight: 600; }
  tr:nth-child(even) td { background: #fafbfd; }
  .md-callout { margin: 10pt 0; padding: 8pt 11pt; border-left: 3pt solid #3b82f6; background: #eff6ff; border-radius: 0 5pt 5pt 0; page-break-inside: avoid; }
  .md-callout-title { font-weight: 700; font-size: 9pt; margin-bottom: 3pt; color: #1e40af; }
  .md-callout-tip { border-color: #10b981; background: #ecfdf5; } .md-callout-tip .md-callout-title { color: #047857; }
  .md-callout-warning { border-color: #f59e0b; background: #fffbeb; } .md-callout-warning .md-callout-title { color: #b45309; }
  .md-callout-danger { border-color: #ef4444; background: #fef2f2; } .md-callout-danger .md-callout-title { color: #b91c1c; }
  .md-callout-body p:last-child { margin-bottom: 0; }
  img { max-width: 100%; max-height: 150mm; object-fit: contain; border: 1px solid #e2e8f0; border-radius: 5pt; margin: 6pt 0; }
  .md-image-blocked, .img-missing { display: block; padding: 8pt; border: 1px dashed #cbd5e1; border-radius: 5pt; color: #64748b; font-size: 9pt; background: #f8fafc; }
  .attachments { margin-top: 20pt; padding-top: 10pt; border-top: 1px solid #e2e8f0; page-break-inside: avoid; }
  .attachments h2 { font-size: 13pt; margin: 0 0 6pt; }
  .attachments ul { margin: 0; padding-left: 16pt; font-size: 9.5pt; }
  .attachments li { margin-bottom: 2pt; }
  .attachments .note { font-size: 8.5pt; color: #64748b; margin: 5pt 0 0; }
  .attribution-end { margin-top: 20pt; padding: 9pt 11pt; border: 1px solid #e2e8f0; border-radius: 6pt; font-size: 8.5pt; color: #475569; page-break-inside: avoid; }
  .attribution-end strong { color: #1e293b; }
  .pdf-footer { position: fixed; left: 0; right: 0; bottom: -19mm; padding-top: 5pt; border-top: 1px solid #cbd5e1; font-size: 7.3pt; line-height: 1.35; color: #64748b; }
</style>
</head>
<body>
  <header class="doc-head">
    <div class="brand"><span class="brand-mark">К</span> КорпВики</div>
    <div class="doc-kind">${published ? 'База знаний · внутренний документ' : 'Черновик · не для распространения'}</div>
  </header>
  <section class="cover">
    <div class="status">${published ? 'Опубликовано' : article.status === 'pending' ? 'На модерации' : article.status === 'rejected' ? 'Отклонено' : 'Черновик'} · ${escapeHtml(versionLabel)}</div>
    <h1>${escapeHtml(article.title)}</h1>
    ${article.summary ? `<p class="summary">${escapeHtml(article.summary)}</p>` : ''}
    <table class="authorship">
      <tr><td class="k">Автор</td><td class="v">${escapeHtml(authorLine)}</td></tr>
      <tr><td class="k">Подразделение</td><td class="v">${escapeHtml(unitPath)}</td></tr>
      <tr><td class="k">Дата публикации</td><td class="v">${published ? escapeHtml(ruDate(article.published_at)) : 'не опубликовано'}</td></tr>
      <tr><td class="k">Проверил</td><td class="v">${article.reviewer ? escapeHtml(article.reviewer.full_name) : (published ? 'Без предварительной модерации' : '—')}</td></tr>
      <tr><td class="k">Выгрузка</td><td class="v">${escapeHtml(generatedAt)} · инициатор: ${escapeHtml(exportInfo.actorName ?? '—')}</td></tr>
    </table>
    ${tagsHtml}
  </section>
  ${proposalNote}
  <article class="content">${contentHtml}</article>
  ${attachments}
  <div class="attribution-end">
    <strong>Сведения об авторстве обязательны при использовании материалов.</strong><br>
    Автор: ${escapeHtml(authorLine)}. Подразделение: ${escapeHtml(unitPath)}. ${escapeHtml(versionLabel)}. ${published ? 'Опубликовано ' + escapeHtml(ruDate(article.published_at)) : 'Черновик'}.
  </div>
  <footer class="pdf-footer">${escapeHtml(footer)}</footer>
</body>
</html>`;
}

export async function generateBrowserPdfBuffer(detail, exportInfo = {}) {
  const html = buildPdfHtml(detail, exportInfo);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'corpwiki-pdf-'));
  const htmlPath = path.join(tempDir, 'article.html');
  const pdfPath = path.join(tempDir, 'article.pdf');
  const profileDir = path.join(tempDir, 'profile');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(htmlPath, html, 'utf8');
  const candidates = browserCandidates();
  let lastError = null;
  try {
    for (const exe of candidates) {
      if (exe.includes(path.sep) && !fs.existsSync(exe)) continue;
      try {
        const args = [
          '--headless=new',
          '--disable-gpu',
          '--disable-extensions',
          '--disable-dev-shm-usage',
          '--no-first-run',
          '--no-default-browser-check',
          '--no-pdf-header-footer',
          '--print-to-pdf-no-header',
          '--run-all-compositor-stages-before-draw',
          '--virtual-time-budget=1500',
          `--user-data-dir=${profileDir}`,
          `--print-to-pdf=${pdfPath}`,
          pathToFileURL(htmlPath).href,
        ];
        if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() === 0) args.push('--no-sandbox');
        // --no-sandbox не нужен на Windows; на Linux в контейнере без него Chromium часто не стартует.
        if (process.platform !== 'win32' && !args.includes('--no-sandbox')) args.push('--no-sandbox');
        await runBrowser(exe, args);
        if (fs.existsSync(pdfPath)) {
          const buf = fs.readFileSync(pdfPath);
          if (buf.subarray(0, 5).toString() === '%PDF-') return buf;
        }
        lastError = new Error(`Не удалось получить PDF от ${exe}`);
      } catch (err) {
        lastError = err;
      }
      try { fs.rmSync(pdfPath, { force: true }); } catch { /* ignore */ }
    }
    throw lastError ?? new Error('Не найден браузер Chromium/Edge для генерации PDF. Установите CHROME_PATH в переменных окружения.');
  } finally {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/**
 * Основной способ — встроенный генератор (не требует браузера и работает
 * автономно в локальной сети). Chromium/Edge можно включить явно:
 * PDF_ENGINE=browser (понадобится установленный браузер).
 */
export async function generatePdfBuffer(detail, exportInfo = {}) {
  const engine = String(process.env.PDF_ENGINE || 'native').toLowerCase();
  if (engine === 'browser' || engine === 'edge' || engine === 'chromium') {
    return generateBrowserPdfBuffer(detail, exportInfo);
  }
  return buildNativePdf(detail, exportInfo);
}

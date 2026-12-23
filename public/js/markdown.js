// Безопасный Markdown-рендерер без внешних зависимостей.
// Используется и в браузере, и на сервере при генерации PDF.

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function safeUrl(url, { image = false } = {}) {
  const value = String(url ?? '').trim();
  if (!value) return null;
  if (image) {
    if (/^https?:\/\//i.test(value)) return value;
    if (/^\/api\/attachments\/\d+$/.test(value)) return value;
    return null;
  }
  if (/^(https?:\/\/|mailto:)/i.test(value)) return value;
  if (/^\/(?!\/)/.test(value)) return value;
  if (/^#[\w\-.]*$/.test(value)) return value;
  return null;
}

function emphasis(escaped) {
  return escaped
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    .replace(/(^|[\s(«"'])\*([^*\n]+)\*(?=[\s.,;:!?)»"']|$)/g, '$1<em>$2</em>')
    .replace(/(^|[\s(«"'])_([^_\n]+)_(?=[\s.,;:!?)»"']|$)/g, '$1<em>$2</em>');
}

function cleanTextForId(text) {
  return String(text)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .trim();
}

function headingSlug(text) {
  const base = cleanTextForId(text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return base || 'section';
}

function makeHeadingId(text, used) {
  const base = headingSlug(text);
  const count = used.get(base) ?? 0;
  used.set(base, count + 1);
  return count === 0 ? base : `${base}-${count + 1}`;
}

export function extractHeadings(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  const used = new Map();
  const headings = [];
  let inFence = false;
  let fenceChar = '';
  for (const line of lines) {
    const fence = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceChar = fence[1][0];
      } else if (fence[1][0] === fenceChar) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (m) {
      const text = cleanTextForId(m[2]);
      headings.push({ level: m[1].length, text, id: makeHeadingId(text, used) });
    }
  }
  return headings;
}

function inline(raw, opts = {}) {
  if (!raw) return '';
  let text = String(raw).replace(/[\u0000\u0001\u0002]/g, '');
  const tokens = [];
  const addToken = (html) => {
    const key = `\u0001${tokens.length}\u0002`;
    tokens.push(html);
    return key;
  };

  // Код в первую очередь: его содержимое не должно интерпретироваться.
  text = text.replace(/`([^`\n]+)`/g, (_, code) => addToken(`<code>${escapeHtml(code)}</code>`));

  // Изображения
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (match, alt, url, title) => {
    const clean = safeUrl(url, { image: true });
    if (!clean) return match;
    if (opts.blockImages) {
      if (opts.blockedImageHtml) return addToken(opts.blockedImageHtml(alt, clean));
      return addToken(`<span class="md-image-blocked">Изображение «${escapeHtml(alt || 'без названия')}» недоступно для скачивания</span>`);
    }
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    return addToken(`<img src="${escapeHtml(clean)}" alt="${escapeHtml(alt || '')}" loading="lazy"${titleAttr}>`);
  });

  // Ссылки
  text = text.replace(/\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (match, label, url, title) => {
    const clean = safeUrl(url);
    if (!clean) return match;
    const external = /^https?:\/\//i.test(clean);
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    const target = external ? ' target="_blank" rel="noopener noreferrer"' : '';
    return addToken(`<a href="${escapeHtml(clean)}"${titleAttr}${target}>${emphasis(escapeHtml(label))}</a>`);
  });

  // Автоссылки в угловых скобках
  text = text.replace(/&lt;(https?:\/\/[^\s&]+)&gt;/g, (_, url) => addToken(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`));
  text = text.replace(/<(https?:\/\/[^\s>]+)>/g, (_, url) => addToken(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`));

  text = escapeHtml(text);
  text = emphasis(text);

  // Восстановление токенов (может быть несколько проходов из-за вложенности).
  for (let pass = 0; pass < 3 && text.includes('\u0001'); pass += 1) {
    text = text.replace(/\u0001(\d+)\u0002/g, (_, idx) => tokens[Number(idx)] ?? '');
  }
  return text;
}

function isSpecialStart(line) {
  return (
    /^\s*(`{3,}|~{3,})/.test(line) ||
    /^#{1,6}\s+/.test(line) ||
    /^\s*>/.test(line) ||
    /^\s*([-*+]|\d+[.)])\s+/.test(line) ||
    /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line) ||
    /^\s*\|.*\|\s*$/.test(line)
  );
}

function splitTableRow(line) {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|')) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, '|').trim());
}

function renderList(lines, start) {
  const first = lines[start].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
  if (!first) return null;
  const baseIndent = first[1].replace(/\t/g, '  ').length;
  const ordered = /\d/.test(first[2]);
  const items = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    const m = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (!m) break;
    const indent = m[1].replace(/\t/g, '  ').length;
    if (indent < baseIndent) break;
    if (indent > baseIndent) break;
    if (/\d/.test(m[2]) !== ordered) break;
    let text = m[3];
    let children = [];
    i += 1;
    let pendingBlank = false;
    while (i < lines.length) {
      const next = lines[i];
      if (next.trim() === '') {
        pendingBlank = true;
        i += 1;
        continue;
      }
      const nextIndent = (next.match(/^\s*/)?.[0] ?? '').replace(/\t/g, '  ').length;
      if (nextIndent > baseIndent) {
        if (pendingBlank) {
          children.push('');
          pendingBlank = false;
        }
        const strip = Math.min(nextIndent, baseIndent + 2);
        children.push(next.slice(strip));
        i += 1;
        continue;
      }
      if (pendingBlank) break;
      if (/^(\s*)([-*+]|\d+[.)])\s+/.test(next)) break;
      if (/^\s*(`{3,}|~{3,}|#{1,6}\s|>|\|)/.test(next)) break;
      // Ленивое продолжение абзаца внутри пункта списка.
      text += `\n${next.trim()}`;
      i += 1;
    }
    items.push({ text, children });
  }
  const tag = ordered ? 'ol' : 'ul';
  let html = `<${tag}>`;
  for (const item of items) {
    const task = item.text.match(/^\[([ xX])\]\s+([\s\S]*)$/);
    const content = task
      ? `<input type="checkbox" disabled${task[1].toLowerCase() === 'x' ? ' checked' : ''}> ${inline(task[2]).replace(/\n/g, '<br>')}`
      : inline(item.text).replace(/\n/g, '<br>');
    const nested = item.children.length ? renderBlocks(item.children) : '';
    html += `<li${task ? ' class="task-item"' : ''}>${content}${nested}</li>`;
  }
  html += `</${tag}>`;
  return { html, next: i };
}

const CALLOUTS = {
  NOTE: { cls: 'note', label: 'Примечание' },
  IMPORTANT: { cls: 'important', label: 'Важно' },
  TIP: { cls: 'tip', label: 'Совет' },
  WARNING: { cls: 'warning', label: 'Внимание' },
  CAUTION: { cls: 'danger', label: 'Осторожно' },
};

function renderBlocks(lines, opts = {}, state = null) {
  const st = state ?? { used: new Map(), headings: [] };
  let html = '';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    const fence = line.match(/^\s*(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/);
    if (fence) {
      const marker = fence[1][0];
      const lang = fence[2];
      const buf = [];
      i += 1;
      while (i < lines.length && !new RegExp(`^\\s*${marker === '`' ? '`' : '~'}{3,}\\s*$`).test(lines[i])) {
        buf.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      html += `<div class="md-code-block">${lang ? `<div class="md-code-lang">${escapeHtml(lang)}</div>` : ''}<pre><code>${escapeHtml(buf.join('\n'))}</code></pre></div>`;
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      const text = heading[2];
      const id = makeHeadingId(cleanTextForId(text), st.used);
      st.headings.push({ level, text: cleanTextForId(text), id });
      html += `<h${level} id="${escapeHtml(id)}" class="md-heading">${inline(text, opts)}<a class="heading-anchor" href="#${escapeHtml(id)}" aria-hidden="true" tabindex="-1">#</a></h${level}>`;
      i += 1;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      html += '<hr>';
      i += 1;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const buf = [];
      let quoteIndent = (line.match(/^\s*/)?.[0] ?? '').length;
      while (i < lines.length) {
        const m = lines[i].match(/^\s{0,3}>\s?(.*)$/);
        if (!m) break;
        buf.push(m[1]);
        i += 1;
      }
      const callout = buf[0]?.match(/^\[!(NOTE|IMPORTANT|TIP|WARNING|CAUTION)\]\s*$/i);
      if (callout) {
        const def = CALLOUTS[callout[1].toUpperCase()];
        const inner = buf.slice(1).join('\n').trim();
        html += `<div class="md-callout md-callout-${def.cls}"><div class="md-callout-title">${def.label}</div><div class="md-callout-body">${renderBlocks(inner ? inner.split('\n') : [], opts, st)}</div></div>`;
      } else {
        html += `<blockquote>${renderBlocks(buf, opts, st)}</blockquote>`;
      }
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const list = renderList(lines, i);
      if (list) {
        html += list.html;
        i = list.next;
        continue;
      }
    }
    // Таблица
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1])) {
      const head = splitTableRow(line);
      const sep = splitTableRow(lines[i + 1]);
      const aligns = sep.map((cell) => {
        const left = cell.startsWith(':');
        const right = cell.endsWith(':');
        return left && right ? 'center' : right ? 'right' : left ? 'left' : '';
      });
      i += 2;
      let body = '';
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        const cells = splitTableRow(lines[i]);
        body += `<tr>${head
          .map((_, idx) => `<td${aligns[idx] ? ` style="text-align:${aligns[idx]}"` : ''}>${inline(cells[idx] ?? '', opts)}</td>`)
          .join('')}</tr>`;
        i += 1;
      }
      html += `<div class="md-table-wrap"><table><thead><tr>${head
        .map((cell, idx) => `<th${aligns[idx] ? ` style="text-align:${aligns[idx]}"` : ''}>${inline(cell, opts)}</th>`)
        .join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
      continue;
    }
    // Параграф
    const para = [];
    while (i < lines.length && lines[i].trim() !== '' && !isSpecialStart(lines[i])) {
      para.push(lines[i].trim());
      i += 1;
    }
    if (para.length === 0) {
      // Строка выглядит специальной, но не разобралась — выводим как текст.
      para.push(lines[i].trim());
      i += 1;
    }
    const paraHtml = inline(para.join(' '), opts);
    if (para.length === 1 && /^\s*<!--[\s\S]*-->\s*$/.test(para[0])) continue;
    html += `<p>${paraHtml}</p>`;
  }
  return html;
}

export function renderMarkdownDetailed(markdown, opts = {}) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  const st = { used: new Map(), headings: [] };
  const html = renderBlocks(lines, opts, st);
  return { html, headings: st.headings };
}

export function renderMarkdown(markdown, opts = {}) {
  return renderMarkdownDetailed(markdown, opts).html;
}

export function stripMarkdown(markdown) {
  return String(markdown ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*([-*+]|\d+[.)])\s+/gm, '')
    .replace(/[*_~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function readingMinutes(markdown) {
  const words = stripMarkdown(markdown).split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(words / 180));
}

// Встроенный генератор PDF без браузера и внешних зависимостей.
// Поддерживает кириллицу (шрифты DejaVu Embedded TrueType), Markdown-блоки,
// таблицы, списки, цитаты, код и изображения PNG/JPEG. На каждой странице
// повторяются обязательные сведения об авторе и подразделении.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { getDb } from './db.mjs';
import { getConfig } from './config.mjs';
import { escapeHtml, formatBytes, nowIso } from './util.mjs';
import { renderMarkdown } from '../public/js/markdown.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FONT_DIR = path.join(__dirname, 'fonts');
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN_L = 54;
const MARGIN_R = 54;
const CONTENT_W = PAGE_W - MARGIN_L - MARGIN_R;
const CONTENT_BOTTOM = 84;

const COLORS = {
  ink: '#182033',
  text: '#1f2937',
  muted: '#64748b',
  lightMuted: '#94a3b8',
  border: '#dbe3ee',
  soft: '#f8fafc',
  blue: '#2563eb',
  blueDark: '#1e40af',
  blueSoft: '#eff6ff',
  green: '#059669',
  greenSoft: '#ecfdf5',
  amber: '#b45309',
  amberSoft: '#fffbeb',
  red: '#b91c1c',
  redSoft: '#fef2f2',
  purple: '#6d28d9',
  codeBg: '#111827',
  codeText: '#e2e8f0',
  white: '#ffffff',
};

function rgb(hex) {
  const h = String(hex).replace('#', '');
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}

function num(n) {
  return (Math.round(n * 100) / 100).toString();
}

function escPdfString(s) {
  return String(s).replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
}

// ============================================================================
// Минимальный разбор TrueType: cmap, hmtx, head, hhea. Полный шрифт встраивается
// как CIDFontType2 (Identity-H), что даёт корректный поиск/копирование текста.
// ============================================================================
class TrueTypeFont {
  constructor(buffer, fontName, displayName, psName) {
    this.buffer = buffer;
    this.fontName = fontName; // имя ресурса, например /DejaVuSans
    this.displayName = displayName;
    this.psName = psName;
    this.tables = this.readTables(buffer);
    const head = this.table('head');
    const hhea = this.table('hhea');
    const maxp = this.table('maxp');
    this.unitsPerEm = head.readUInt16BE(18);
    this.xMin = head.readInt16BE(36);
    this.yMin = head.readInt16BE(38);
    this.xMax = head.readInt16BE(40);
    this.yMax = head.readInt16BE(42);
    this.ascent = hhea.readInt16BE(4);
    this.descent = hhea.readInt16BE(6);
    this.numHMetrics = hhea.readUInt16BE(34);
    this.numGlyphs = maxp.readUInt16BE(4);
    this.hmtx = this.table('hmtx');
    this.cmap = this.buildUnicodeMap();
    this.reverse = new Map();
    for (const [cp, gid] of [...this.cmap.entries()].sort((a, b) => a[0] - b[0])) {
      if (gid > 0 && !this.reverse.has(gid) && cp >= 32 && cp !== 0x7f && !(cp >= 0xd800 && cp <= 0xdfff)) {
        this.reverse.set(gid, cp);
      }
    }
  }

  readTables(buf) {
    if (buf.length < 12) throw new Error('Повреждённый файл шрифта');
    const numTables = buf.readUInt16BE(4);
    const tables = new Map();
    for (let i = 0; i < numTables; i += 1) {
      const p = 12 + i * 16;
      if (p + 16 > buf.length) throw new Error('Повреждённая таблица шрифта');
      const tag = buf.toString('ascii', p, p + 4);
      tables.set(tag, { offset: buf.readUInt32BE(p + 8), length: buf.readUInt32BE(p + 12) });
    }
    if (!tables.has('cmap') || !tables.has('hmtx') || !tables.has('head') || !tables.has('hhea') || !tables.has('maxp')) {
      throw new Error('В шрифте отсутствуют обязательные таблицы');
    }
    return tables;
  }

  table(tag) {
    const t = this.tables.get(tag);
    if (!t) throw new Error(`В шрифте нет таблицы ${tag}`);
    return this.buffer.subarray(t.offset, t.offset + t.length);
  }

  getGid(codePoint) {
    const direct = this.cmap.get(codePoint);
    if (direct !== undefined && direct > 0) return direct;
    if (this.cmap.get(0xfffd)) return this.cmap.get(0xfffd);
    if (this.cmap.get(63)) return this.cmap.get(63);
    return 0;
  }

  advance(gid) {
    const idx = Math.min(gid, this.numGlyphs - 1);
    const h = idx < this.numHMetrics ? this.hmtx.readUInt16BE(idx * 4) : this.hmtx.readUInt16BE((this.numHMetrics - 1) * 4);
    return h / this.unitsPerEm;
  }

  buildUnicodeMap() {
    const cmapTable = this.table('cmap');
    const numTables = cmapTable.readUInt16BE(2);
    const records = [];
    for (let i = 0; i < numTables; i += 1) {
      const p = 4 + i * 8;
      records.push({ platform: cmapTable.readUInt16BE(p), encoding: cmapTable.readUInt16BE(p + 2), offset: cmapTable.readUInt32BE(p + 4) });
    }
    const score = (r) => {
      if (r.platform === 3 && r.encoding === 10) return 100;
      if (r.platform === 0 && (r.encoding === 4 || r.encoding === 6)) return 90;
      if (r.platform === 3 && r.encoding === 1) return 80;
      if (r.platform === 0) return 70;
      return 0;
    };
    records.sort((a, b) => score(b) - score(a));
    for (const rec of records) {
      const off = rec.offset;
      if (off + 2 > cmapTable.length) continue;
      const format = cmapTable.readUInt16BE(off);
      let map = null;
      if (format === 12) map = this.parseCmap12(cmapTable, off);
      else if (format === 4) map = this.parseCmap4(cmapTable, off);
      if (map && map.size) return map;
    }
    throw new Error('Не удалось разобрать таблицу cmap шрифта');
  }

  parseCmap4(buf, off) {
    const map = new Map();
    const segCount = buf.readUInt16BE(off + 6) / 2;
    if (segCount > 20000) return map;
    const endOff = off + 14;
    const startOff = endOff + segCount * 2 + 2;
    const deltaOff = startOff + segCount * 2;
    const rangeOff = deltaOff + segCount * 2;
    for (let i = 0; i < segCount; i += 1) {
      const end = buf.readUInt16BE(endOff + i * 2);
      const start = buf.readUInt16BE(startOff + i * 2);
      const delta = buf.readInt16BE(deltaOff + i * 2);
      const ro = buf.readUInt16BE(rangeOff + i * 2);
      if (end < start || end === 0xffff && start === 0xffff) continue;
      for (let cp = start; cp <= end && cp <= 0xffff; cp += 1) {
        let gid;
        if (ro === 0) gid = (cp + delta) & 0xffff;
        else {
          const pos = rangeOff + i * 2 + ro + (cp - start) * 2;
          if (pos + 2 > buf.length) continue;
          gid = buf.readUInt16BE(pos);
          if (gid !== 0) gid = (gid + delta) & 0xffff;
        }
        if (gid !== 0) map.set(cp, gid);
      }
    }
    return map;
  }

  parseCmap12(buf, off) {
    const map = new Map();
    const numGroups = buf.readUInt32BE(off + 12);
    if (numGroups > 200000) return map;
    for (let i = 0; i < numGroups; i += 1) {
      const p = off + 16 + i * 12;
      const start = buf.readUInt32BE(p);
      const end = buf.readUInt32BE(p + 4);
      const startGid = buf.readUInt32BE(p + 8);
      if (end < start || end > 0x10ffff) continue;
      for (let cp = start; cp <= end; cp += 1) map.set(cp, startGid + (cp - start));
    }
    return map;
  }

  toUnicodeCMap() {
    const lines = [
      '/CIDInit /ProcSet findresource begin',
      '12 dict begin',
      'begincmap',
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
      '/CMapName /Adobe-Identity-UCS def',
      '/CMapType 2 def',
      '1 begincodespacerange',
      '<0000> <FFFF>',
      'endcodespacerange',
    ];
    const entries = [...this.reverse.entries()].map(([gid, cp]) => {
      const gidHex = gid.toString(16).toUpperCase().padStart(4, '0');
      let target;
      if (cp <= 0xffff) target = cp.toString(16).toUpperCase().padStart(4, '0');
      else {
        const v = cp - 0x10000;
        const hi = 0xd800 + (v >> 10);
        const lo = 0xdc00 + (v & 0x3ff);
        target = hi.toString(16).toUpperCase().padStart(4, '0') + lo.toString(16).toUpperCase().padStart(4, '0');
      }
      return `<${gidHex}> <${target}>`;
    });
    for (let i = 0; i < entries.length; i += 100) {
      const chunk = entries.slice(i, i + 100);
      lines.push(`${chunk.length} beginbfchar`);
      lines.push(...chunk);
      lines.push('endbfchar');
    }
    lines.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end', '');
    return lines.join('\n');
  }

  widthsW() {
    const arr = [];
    for (let gid = 0; gid < this.numGlyphs; gid += 1) arr.push(Math.round(this.advance(gid) * 1000));
    return `[0 [${arr.join(' ')}]]`;
  }
}

let fontCache = null;
function loadFonts() {
  if (fontCache) return fontCache;
  const load = (file, fontName, displayName, psName) => new TrueTypeFont(fs.readFileSync(path.join(FONT_DIR, file)), fontName, displayName, psName);
  fontCache = {
    regular: load('DejaVuSans.ttf', '/DejaVuSans', 'DejaVu Sans', 'DejaVuSans'),
    bold: load('DejaVuSans-Bold.ttf', '/DejaVuSans-Bold', 'DejaVu Sans Bold', 'DejaVuSans-Bold'),
    italic: load('DejaVuSans-Oblique.ttf', '/DejaVuSans-Oblique', 'DejaVu Sans Oblique', 'DejaVuSans-Oblique'),
    mono: load('DejaVuSansMono.ttf', '/DejaVuSansMono', 'DejaVu Sans Mono', 'DejaVuSansMono'),
  };
  return fontCache;
}

// ============================================================================
// PDF writer
// ============================================================================
class PdfWriter {
  constructor() {
    this.nextId = 1;
    this.objects = new Map();
  }

  reserve() {
    const id = this.nextId++;
    this.objects.set(id, null);
    return id;
  }

  set(id, value) {
    this.objects.set(id, value);
  }

  add(value) {
    const id = this.reserve();
    this.set(id, Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8'));
    return id;
  }

  addStream(dictEntries, data, { compress = false } = {}) {
    let buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    const dict = [...dictEntries];
    if (compress) {
      buf = zlib.deflateSync(buf);
      dict.push('/Filter /FlateDecode');
    }
    dict.push(`/Length ${buf.length}`);
    const body = Buffer.concat([
      Buffer.from(`<< ${dict.join(' ')} >>\nstream\n`, 'utf8'),
      buf,
      Buffer.from('\nendstream', 'utf8'),
    ]);
    return this.add(body);
  }

  build(catalogId, pagesId, infoId) {
    const chunks = [Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'binary')];
    const offsets = new Array(this.nextId).fill(0);
    let position = chunks[0].length;
    for (let id = 1; id < this.nextId; id += 1) {
      offsets[id] = position;
      const obj = this.objects.get(id);
      if (obj === null || obj === undefined) throw new Error(`Не заполнен PDF-объект ${id}`);
      const head = Buffer.from(`${id} 0 obj\n`, 'utf8');
      const tail = Buffer.from('\nendobj\n', 'utf8');
      chunks.push(head, obj, tail);
      position += head.length + obj.length + tail.length;
    }
    const xrefPos = position;
    let xref = `xref\n0 ${this.nextId}\n0000000000 65535 f \n`;
    for (let id = 1; id < this.nextId; id += 1) {
      xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
    }
    const trailer = `trailer\n<< /Size ${this.nextId} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
    chunks.push(Buffer.from(xref + trailer, 'utf8'));
    return Buffer.concat(chunks);
  }
}

// ============================================================================
// Разбор сгенерированного Markdown-HTML в простое дерево.
// ============================================================================
function decodeEntities(text) {
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replaceAll('&nbsp;', '\u00a0')
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');
}

function parseHtml(html) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const voidTags = new Set(['img', 'br', 'hr', 'input', 'meta', 'link']);
  const re = /<!--[\s\S]*?-->|<\/?([a-zA-Z][\w-]*)([^<>]*?)\/?>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[0].startsWith('<!--')) continue;
    if (m[3] !== undefined) {
      stack[stack.length - 1].children.push({ text: decodeEntities(m[3]) });
      continue;
    }
    const tag = m[1].toLowerCase();
    const isClose = m[0].startsWith('</');
    if (isClose) {
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const attrs = {};
    const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*"([^"]*)")?/g;
    let am;
    while ((am = attrRe.exec(m[2] ?? ''))) attrs[am[1].toLowerCase()] = decodeEntities(am[2] ?? '');
    const node = { tag, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!voidTags.has(tag) && !m[0].endsWith('/>')) stack.push(node);
  }
  return root;
}

function textContent(node) {
  if (node.text !== undefined) return node.text;
  return (node.children ?? []).map(textContent).join('');
}

function isWhitespaceNode(node) {
  return node.text !== undefined && node.text.trim() === '';
}

function hasClass(node, cls) {
  return String(node.attrs?.class ?? '').split(/\s+/).includes(cls);
}

// ============================================================================
// Изображения PNG/JPEG для PDF.
// ============================================================================
function parseJpeg(buf) {
  let i = 2;
  let width = 0;
  let height = 0;
  let components = 3;
  while (i < buf.length) {
    if (buf[i] !== 0xff) { i += 1; continue; }
    while (buf[i] === 0xff) i += 1;
    const marker = buf[i];
    i += 1;
    if (marker === 0xd8 || marker === 0xd9) continue;
    if (i + 2 > buf.length) break;
    const len = buf.readUInt16BE(i);
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      if (i + 8 > buf.length) break;
      height = buf.readUInt16BE(i + 3);
      width = buf.readUInt16BE(i + 5);
      components = buf[i + 7];
      break;
    }
    i += len;
  }
  if (!width || !height) throw new Error('Не удалось определить размер JPEG');
  if (components === 1) return { width, height, colorSpace: 'DeviceGray', filter: 'DCTDecode', data: buf, compress: false };
  if (components === 3) return { width, height, colorSpace: 'DeviceRGB', filter: 'DCTDecode', data: buf, compress: false };
  throw new Error('JPEG CMYK не поддерживается встроенным генератором');
}

function unfilterPng(data, width, height, bpp, bytesPerPixel) {
  const stride = width * bytesPerPixel;
  const out = Buffer.alloc(stride * height);
  let pos = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = data[pos];
    pos += 1;
    const row = out.subarray(y * stride, (y + 1) * stride);
    const src = data.subarray(pos, pos + stride);
    pos += stride;
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x += 1) {
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= bpp ? prev[x - bpp] : 0;
      let value = src[x];
      if (filter === 1) value = (value + a) & 0xff;
      else if (filter === 2) value = (value + b) & 0xff;
      else if (filter === 3) value = (value + Math.floor((a + b) / 2)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        value = (value + pred) & 0xff;
      } else if (filter !== 0) throw new Error('Неподдерживаемый PNG-фильтр');
      row[x] = value;
    }
  }
  if (pos > data.length + 1) throw new Error('Повреждённые данные PNG');
  return out;
}

function parsePng(buf) {
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('Повреждён PNG');
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!width || !height || bitDepth !== 8 || interlace !== 0) {
    throw new Error('Поддерживаются только неинтерлейсные PNG 8 бит/канал');
  }
  const channels = colorType === 2 ? 3 : colorType === 6 ? 4 : colorType === 0 ? 1 : colorType === 4 ? 2 : 0;
  if (!channels) throw new Error('Неподдерживаемый тип цвета PNG');
  const raw = unfilterPng(zlib.inflateSync(Buffer.concat(idat)), width, height, channels, channels);
  const pixels = width * height;
  let color;
  let smask = null;
  if (colorType === 2) color = raw;
  else if (colorType === 0) color = raw;
  else if (colorType === 6) {
    color = Buffer.alloc(pixels * 3);
    smask = Buffer.alloc(pixels);
    for (let i = 0; i < pixels; i += 1) {
      color[i * 3] = raw[i * 4];
      color[i * 3 + 1] = raw[i * 4 + 1];
      color[i * 3 + 2] = raw[i * 4 + 2];
      smask[i] = raw[i * 4 + 3];
    }
  } else {
    color = Buffer.alloc(pixels);
    smask = Buffer.alloc(pixels);
    for (let i = 0; i < pixels; i += 1) {
      color[i] = raw[i * 2];
      smask[i] = raw[i * 2 + 1];
    }
  }
  return { width, height, colorSpace: colorType === 2 || colorType === 6 ? 'DeviceRGB' : 'DeviceGray', filter: 'FlateDecode', data: color, smask, compress: true };
}

function parseImageBuffer(buf, mime) {
  if (/jpe?g/i.test(mime) || (buf[0] === 0xff && buf[1] === 0xd8)) return parseJpeg(buf);
  if (/png/i.test(mime) || (buf[0] === 0x89 && buf[1] === 0x50)) return parsePng(buf);
  throw new Error('Встроенный PDF-генератор поддерживает изображения PNG и JPEG');
}

// ============================================================================
// Документ
// ============================================================================
class NativePdfDocument {
  constructor(meta, fonts) {
    this.meta = meta;
    this.fonts = fonts;
    this.writer = new PdfWriter();
    this.catalogId = this.writer.reserve();
    this.pagesId = this.writer.reserve();
    this.fontRes = {};
    this.images = new Map(); // attachmentId / key -> { name, id, width, height }
    this.imageXObjects = new Map();
    this.pages = [];
    this.pageAnnots = [];
    this.current = [];
    this.y = PAGE_H - 100;
    this.linkCounter = 0;
    this.setupFonts();
    this.addPage(false);
  }

  setupFonts() {
    let idx = 1;
    for (const key of ['regular', 'bold', 'italic', 'mono']) {
      const font = this.fonts[key];
      const type0Id = this.writer.reserve();
      const cidId = this.writer.reserve();
      const descId = this.writer.reserve();
      const fileId = this.writer.addStream(
        ['/Length1 ' + font.buffer.length],
        font.buffer,
        { compress: true }
      );
      const toUniId = this.writer.addStream([], Buffer.from(font.toUnicodeCMap(), 'utf8'), { compress: true });
      const k = 1000 / font.unitsPerEm;
      this.writer.set(descId, Buffer.from(
        `<< /Type /FontDescriptor /FontName ${font.fontName} /Flags 32 /FontBBox [${num(font.xMin * k)} ${num(font.yMin * k)} ${num(font.xMax * k)} ${num(font.yMax * k)}] /ItalicAngle ${key === 'italic' ? -11 : 0} /Ascent ${Math.round(font.ascent * k)} /Descent ${Math.round(font.descent * k)} /CapHeight 729 /StemV ${key === 'bold' ? 120 : 80} /FontFile2 ${fileId} 0 R >>`,
        'utf8'
      ));
      this.writer.set(cidId, Buffer.from(
        `<< /Type /Font /Subtype /CIDFontType2 /BaseFont ${font.fontName} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descId} 0 R /DW 1000 /W ${font.widthsW()} /CIDToGIDMap /Identity >>`,
        'utf8'
      ));
      this.writer.set(type0Id, Buffer.from(
        `<< /Type /Font /Subtype /Type0 /BaseFont ${font.fontName} /Encoding /Identity-H /DescendantFonts [${cidId} 0 R] /ToUnicode ${toUniId} 0 R >>`,
        'utf8'
      ));
      this.fontRes[key] = { name: `F${idx}`, id: type0Id };
      idx += 1;
    }
  }

  cmd(s) {
    this.current.push(s);
  }

  measure(text, fontKey, size) {
    const font = this.fonts[fontKey];
    let total = 0;
    for (const ch of String(text)) {
      const cp = ch.codePointAt(0);
      total += font.advance(font.getGid(cp));
    }
    return total * size;
  }

  hexText(text, fontKey) {
    const font = this.fonts[fontKey];
    let hex = '';
    for (const ch of String(text)) {
      let cp = ch.codePointAt(0);
      if (cp === 9) cp = 32;
      if (cp === 10 || cp === 13) cp = 32;
      hex += font.getGid(cp).toString(16).padStart(4, '0');
    }
    return hex;
  }

  setFill(hex) {
    this.cmd(`${rgb(hex).map(num).join(' ')} rg`);
  }

  setStroke(hex) {
    this.cmd(`${rgb(hex).map(num).join(' ')} RG`);
  }

  drawSingleLine(text, x, baseline, fontKey, size, color) {
    if (!text) return;
    const col = rgb(color).map(num).join(' ');
    this.cmd(`BT ${col} rg /${this.fontRes[fontKey].name} ${num(size)} Tf 1 0 0 1 ${num(x)} ${num(baseline)} Tm <${this.hexText(text, fontKey)}> Tj ET`);
  }

  drawRightLine(text, right, baseline, fontKey, size, color) {
    this.drawSingleLine(text, right - this.measure(text, fontKey, size), baseline, fontKey, size, color);
  }

  addLink(x, baseline, width, size, url) {
    if (!url || !/^(https?:\/\/|mailto:)/i.test(url)) return;
    this.pageAnnots[this.pages.length - 1].push({
      rect: [x, baseline - size * 0.28, x + width, baseline + size * 0.95],
      url,
      id: ++this.linkCounter,
    });
  }

  rect(x, y, w, h, { fill = null, stroke = null, radius = 0, lineWidth = 0.7 } = {}) {
    if (w <= 0 || h <= 0) return;
    const r = Math.max(0, Math.min(radius, w / 2, h / 2));
    if (fill) this.setFill(fill);
    if (stroke) {
      this.setStroke(stroke);
      this.cmd(`${num(lineWidth)} w`);
    }
    if (r > 0) {
      const k = r * 0.5522847498;
      this.cmd(`${num(x + r)} ${num(y)} m`);
      this.cmd(`${num(x + w - r)} ${num(y)} l`);
      this.cmd(`${num(x + w - r + k)} ${num(y)} ${num(x + w)} ${num(y + r - k)} ${num(x + w)} ${num(y + r)} c`);
      this.cmd(`${num(x + w)} ${num(y + h - r)} l`);
      this.cmd(`${num(x + w)} ${num(y + h - r + k)} ${num(x + w - r + k)} ${num(y + h)} ${num(x + w - r)} ${num(y + h)} c`);
      this.cmd(`${num(x + r)} ${num(y + h)} l`);
      this.cmd(`${num(x + r - k)} ${num(y + h)} ${num(x)} ${num(y + h - r + k)} ${num(x)} ${num(y + h - r)} c`);
      this.cmd(`${num(x)} ${num(y + r)} l`);
      this.cmd(`${num(x)} ${num(y + r - k)} ${num(x + r - k)} ${num(y)} ${num(x + r)} ${num(y)} c`);
      this.cmd('h');
      this.cmd(fill && stroke ? 'B' : fill ? 'f' : 'S');
    } else {
      this.cmd(`${num(x)} ${num(y)} ${num(w)} ${num(h)} re`);
      this.cmd(fill && stroke ? 'B' : fill ? 'f' : 'S');
    }
  }

  line(x1, y1, x2, y2, color = COLORS.border, width = 0.7) {
    this.setStroke(color);
    this.cmd(`${num(width)} w ${num(x1)} ${num(y1)} m ${num(x2)} ${num(y2)} l S`);
  }

  addPage(runningHeader = true) {
    this.pages.push([]);
    this.pageAnnots.push([]);
    this.current = this.pages[this.pages.length - 1];
    this.y = PAGE_H - 62;
    if (runningHeader) {
      this.drawSingleLine('КорпВики', MARGIN_L, PAGE_H - 34, 'bold', 9, COLORS.blue);
      this.drawRightLine('База знаний · внутренний документ', PAGE_W - MARGIN_R, PAGE_H - 34, 'regular', 7.4, COLORS.muted);
      this.line(MARGIN_L, PAGE_H - 43, PAGE_W - MARGIN_R, PAGE_H - 43, COLORS.border, 0.7);
    }
  }

  newPage(first) {
    this.addPage(!first);
  }

  ensureSpace(height) {
    if (this.y - height < CONTENT_BOTTOM) {
      this.addPage(true);
      return true;
    }
    return false;
  }

  // ----- inline runs и перенос строк -----
  mergeRuns(runs) {
    const out = [];
    for (const run of runs) {
      if (run.br) {
        out.push(run);
        continue;
      }
      if (!run.text) continue;
      const last = out[out.length - 1];
      if (last && !last.br && last.fontKey === run.fontKey && last.size === run.size && last.color === run.color && last.link === run.link) {
        last.text += run.text;
      } else out.push({ ...run });
    }
    return out;
  }

  layoutRuns(rawRuns, maxWidth) {
    const runs = this.mergeRuns(rawRuns);
    const lines = [];
    let line = [];
    let lineWidth = 0;
    const flush = () => {
      // удаляем пробелы в конце строки
      while (line.length && line[line.length - 1].text.trim() === '') {
        lineWidth -= line.pop().width;
      }
      if (line.length) {
        const last = line[line.length - 1];
        const trimmed = last.text.replace(/\s+$/, '');
        if (trimmed !== last.text) {
          lineWidth -= this.measure(last.text, last.fontKey, last.size) - this.measure(trimmed, last.fontKey, last.size);
          if (trimmed) line[line.length - 1] = { ...last, text: trimmed, width: this.measure(trimmed, last.fontKey, last.size) };
          else line.pop();
        }
      }
      lines.push({ runs: line, width: lineWidth });
      line = [];
      lineWidth = 0;
    };
    const add = (text, st) => {
      if (!text) return;
      const width = this.measure(text, st.fontKey, st.size);
      line.push({ ...st, text, width });
      lineWidth += width;
    };
    for (let r = 0; r < runs.length; r += 1) {
      const run = runs[r];
      if (run.br) {
        flush();
        continue;
      }
      const tokens = run.text.match(/\s+|[^\s]+/g) ?? [];
      for (const token of tokens) {
        if (/^\s+$/.test(token)) {
          if (line.length) add(' ', run);
          continue;
        }
        const tokenWidth = this.measure(token, run.fontKey, run.size);
        if (line.length && lineWidth + tokenWidth > maxWidth) flush();
        if (tokenWidth > maxWidth && line.length === 0) {
          // Очень длинное слово — режем по символам.
          let chunk = '';
          for (const ch of token) {
            if (this.measure(chunk + ch, run.fontKey, run.size) > maxWidth && chunk) {
              add(chunk, run);
              flush();
              chunk = '';
            }
            chunk += ch;
          }
          if (chunk) add(chunk, run);
        } else {
          add(token, run);
        }
      }
    }
    if (line.length || lines.length === 0) flush();
    return lines;
  }

  drawRunsLine(lineRuns, x, baseline) {
    let cursor = x;
    for (const frag of lineRuns) {
      this.drawSingleLine(frag.text, cursor, baseline, frag.fontKey, frag.size, frag.color);
      if (frag.link) this.addLink(cursor, baseline, frag.width, frag.size, frag.link);
      cursor += frag.width;
    }
  }

  drawRuns(runs, { x = MARGIN_L, width = CONTENT_W, lineHeight = 15.5, spaceAfter = 7, bullet = null, bulletFont = 'regular', startBaselineShift = 0 } = {}) {
    const lines = this.layoutRuns(runs, width);
    const firstSize = runs.find((r) => !r.br)?.size ?? 10.5;
    for (let i = 0; i < lines.length; i += 1) {
      this.ensureSpace(lineHeight);
      const baseline = this.y - lineHeight + (lineHeight - firstSize) / 2 + firstSize * 0.8;
      if (i === 0 && bullet) {
        this.drawSingleLine(bullet.text, x, baseline, bulletFont, bullet.size ?? firstSize, bullet.color ?? firstSize);
      }
      this.drawRunsLine(lines[i].runs, x + (bullet ? 16 : 0), baseline);
      this.y -= lineHeight;
    }
    this.y -= spaceAfter;
    return lines.length;
  }

  // ----- inline AST -> runs -----
  collectInline(nodes, base, out = []) {
    for (const node of nodes) {
      if (node.text !== undefined) {
        out.push({ text: node.text, ...base });
        continue;
      }
      const tag = node.tag;
      if (hasClass(node, 'heading-anchor')) continue;
      if (tag === 'br') {
        out.push({ br: true });
        continue;
      }
      if (tag === 'img') {
        const alt = node.attrs.alt || node.attrs.src || 'изображение';
        out.push({ text: `[Изображение: ${alt}]`, ...base, fontKey: 'italic', color: COLORS.muted });
        continue;
      }
      if (tag === 'input') {
        out.push({ text: node.attrs.checked !== undefined ? '☑ ' : '☐ ', ...base });
        continue;
      }
      const next = { ...base };
      if (tag === 'strong' || tag === 'b') next.fontKey = 'bold';
      else if (tag === 'em' || tag === 'i') next.fontKey = 'italic';
      else if (tag === 'del') next.color = COLORS.muted;
      else if (tag === 'code') { next.fontKey = 'mono'; next.color = COLORS.blueDark; }
      else if (tag === 'a') {
        next.color = COLORS.blue;
        if (node.attrs.href && /^(https?:\/\/|mailto:)/i.test(node.attrs.href)) next.link = node.attrs.href;
      } else if (tag === 'span' && hasClass(node, 'md-image-blocked')) {
        out.push({ text: textContent(node) || '[изображение недоступно]', ...base, fontKey: 'italic', color: COLORS.muted });
        continue;
      }
      this.collectInline(node.children ?? [], next, out);
    }
    return out;
  }

  runsForText(nodes, size, base = {}) {
    return this.collectInline(nodes, { fontKey: 'regular', size, color: COLORS.text, ...base });
  }

  // ----- блоки -----
  renderBlocks(nodes, ctx = {}) {
    const indent = ctx.indent ?? 0;
    for (const node of nodes) {
      if (node.text !== undefined) {
        if (node.text.trim()) {
          this.renderParagraph([node], { ...ctx, indent });
        }
        continue;
      }
      this.renderBlock(node, { ...ctx, indent });
    }
  }

  renderBlock(node, ctx) {
    const indent = ctx.indent ?? 0;
    const tag = node.tag;
    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6') {
      this.renderHeading(node, Number(tag[1]), indent);
      return;
    }
    if (tag === 'p') {
      this.renderParagraph(node.children ?? [], { ...ctx, indent });
      return;
    }
    if (tag === 'ul' || tag === 'ol') {
      this.renderList(node, indent);
      return;
    }
    if (tag === 'table') {
      this.renderTable(node, indent);
      return;
    }
    if (tag === 'blockquote') {
      this.renderBlockquote(node, indent);
      return;
    }
    if (tag === 'hr') {
      this.ensureSpace(14);
      this.line(MARGIN_L + indent, this.y - 5, PAGE_W - MARGIN_R, this.y - 5, COLORS.border, 0.8);
      this.y -= 15;
      return;
    }
    if (tag === 'pre') {
      this.renderCodeBlock(node.children ?? [], indent, '');
      return;
    }
    if (tag === 'div') {
      if (hasClass(node, 'md-code-block')) {
        const langNode = (node.children ?? []).find((c) => c.tag === 'div' && hasClass(c, 'md-code-lang'));
        const preNode = (node.children ?? []).find((c) => c.tag === 'pre');
        this.renderCodeBlock(preNode?.children ?? [], indent, langNode ? textContent(langNode).trim() : '');
        return;
      }
      if (hasClass(node, 'md-table-wrap')) {
        const table = (node.children ?? []).find((c) => c.tag === 'table');
        if (table) this.renderTable(table, indent);
        else this.renderBlocks(node.children ?? [], { ...ctx, indent });
        return;
      }
      if (hasClass(node, 'md-callout')) {
        this.renderCallout(node, indent);
        return;
      }
      this.renderBlocks(node.children ?? [], { ...ctx, indent });
      return;
    }
    if (tag === 'img') {
      this.renderImage(node, indent);
      return;
    }
    if (tag === 'span' && hasClass(node, 'md-image-blocked')) {
      this.renderBlockedImage(textContent(node), indent);
      return;
    }
    if (['strong', 'b', 'em', 'i', 'code', 'a', 'del', 'br', 'span'].includes(tag)) {
      this.renderParagraph([node], { ...ctx, indent });
      return;
    }
    this.renderBlocks(node.children ?? [], { ...ctx, indent });
  }

  renderHeading(node, level, indent) {
    const sizes = { 1: 19, 2: 15.5, 3: 12.8, 4: 11.2, 5: 10.5, 6: 10.2 };
    const before = level <= 2 ? 13 : level === 3 ? 10 : 8;
    const after = level <= 2 ? 6 : 4;
    const size = sizes[level] ?? 11;
    const lineHeight = size * 1.32;
    const runs = this.collectInline(node.children ?? [], { fontKey: 'bold', size, color: COLORS.ink });
    const lines = this.layoutRuns(runs, CONTENT_W - indent);
    this.ensureSpace(before + lines.length * lineHeight + after + 16);
    this.y -= before;
    for (let i = 0; i < lines.length; i += 1) {
      const baseline = this.y - lineHeight + (lineHeight - size) / 2 + size * 0.8;
      this.drawRunsLine(lines[i].runs, MARGIN_L + indent, baseline);
      this.y -= lineHeight;
    }
    if (level === 2) {
      this.y -= 2;
      this.line(MARGIN_L + indent, this.y, PAGE_W - MARGIN_R, this.y, COLORS.border, 0.7);
      this.y -= 6;
    } else this.y -= after;
  }

  paragraphOnlyImage(children) {
    const meaningful = (children ?? []).filter((n) => !isWhitespaceNode(n));
    return meaningful.length === 1 && meaningful[0].tag === 'img' ? meaningful[0] : null;
  }

  renderParagraph(children, ctx) {
    const indent = ctx.indent ?? 0;
    const onlyImage = this.paragraphOnlyImage(children);
    if (onlyImage) {
      this.renderImage(onlyImage, indent);
      return;
    }
    const blockedOnly = (children ?? []).filter((n) => !isWhitespaceNode(n));
    if (blockedOnly.length === 1 && blockedOnly[0].tag === 'span' && hasClass(blockedOnly[0], 'md-image-blocked')) {
      this.renderBlockedImage(textContent(blockedOnly[0]), indent);
      return;
    }
    const size = ctx.size ?? 10.5;
    const lineHeight = ctx.lineHeight ?? size * 1.5;
    const runs = this.runsForText(children, size);
    if (!runs.length || runs.every((r) => !r.br && !r.text.trim())) return;
    const spaceAfter = ctx.spaceAfter ?? 7;
    this.drawRuns(runs, { x: MARGIN_L + indent, width: CONTENT_W - indent, lineHeight, spaceAfter });
  }

  renderBlockedImage(text, indent) {
    const size = 8.8;
    const runs = [{ text: text || 'Изображение недоступно', fontKey: 'italic', size, color: COLORS.muted }];
    const lines = this.layoutRuns(runs, CONTENT_W - indent - 24);
    const h = lines.length * 12.5 + 16;
    this.ensureSpace(h + 8);
    this.rect(MARGIN_L + indent, this.y - h, CONTENT_W - indent, h, { fill: COLORS.soft, stroke: COLORS.border, radius: 4 });
    let yy = this.y - 8;
    for (const line of lines) {
      const baseline = yy - 12.5 + 8.8 * 0.8 + 0.8;
      this.drawRunsLine(line.runs, MARGIN_L + indent + 12, baseline);
      yy -= 12.5;
    }
    this.y -= h + 8;
  }

  renderList(node, indent, depth = 0) {
    const ordered = node.tag === 'ol';
    let number = 1;
    for (const li of node.children ?? []) {
      if (li.tag !== 'li') continue;
      const inlineNodes = [];
      const blockNodes = [];
      for (const child of li.children ?? []) {
        if (child.tag && ['ul', 'ol', 'p', 'div', 'pre', 'table', 'blockquote'].includes(child.tag)) blockNodes.push(child);
        else inlineNodes.push(child);
      }
      // Если <p> — единственный блок, считаем его частью текста пункта.
      if (blockNodes.length === 1 && blockNodes[0].tag === 'p') {
        inlineNodes.push(...(blockNodes.shift().children ?? []));
      }
      const runs = this.runsForText(inlineNodes, 10.5);
      const isTask = hasClass(li, 'task-item');
      const bullet = isTask ? null : { text: ordered ? `${number}.` : '•', size: 10.5, color: COLORS.muted };
      this.drawRuns(runs, {
        x: MARGIN_L + indent,
        width: CONTENT_W - indent,
        lineHeight: 15.5,
        spaceAfter: 2,
        bullet,
        bulletFont: ordered ? 'regular' : 'bold',
      });
      number += 1;
      if (blockNodes.length) this.renderBlocks(blockNodes, { indent: indent + 16 });
    }
    this.y -= 5;
  }

  renderCodeBlock(children, indent, lang) {
    const codeText = (children ?? []).map(textContent).join('').replace(/\n$/, '');
    const rawLines = codeText.split('\n');
    const fontKey = 'mono';
    const size = 8.2;
    const lineHeight = 11.4;
    const maxW = CONTENT_W - indent - 20;
    const wrapped = [];
    for (const raw of rawLines) {
      if (!raw) {
        wrapped.push('');
        continue;
      }
      const line = raw.replace(/\t/g, '  ');
      let chunk = '';
      for (const ch of line) {
        if (this.measure(chunk + ch, fontKey, size) > maxW && chunk) {
          wrapped.push(chunk);
          chunk = '';
        }
        chunk += ch;
      }
      wrapped.push(chunk);
    }
    if (!wrapped.length) wrapped.push('');
    let i = 0;
    if (lang) {
      this.ensureSpace(26);
      this.drawSingleLine(lang.toUpperCase(), MARGIN_L + indent, this.y - 8, 'bold', 7.2, COLORS.muted);
      this.y -= 14;
    }
    let firstSegment = true;
    while (i < wrapped.length) {
      const padding = 8;
      const available = this.y - CONTENT_BOTTOM - padding * 2;
      let take = Math.min(wrapped.length - i, Math.floor(available / lineHeight));
      if (take < 1) {
        this.addPage(true);
        continue;
      }
      const h = padding * 2 + take * lineHeight;
      this.rect(MARGIN_L + indent, this.y - h, CONTENT_W - indent, h, { fill: COLORS.codeBg, radius: 5 });
      let yy = this.y - padding;
      for (let j = 0; j < take; j += 1) {
        const baseline = yy - lineHeight + lineHeight * 0.78;
        this.drawSingleLine(wrapped[i + j], MARGIN_L + indent + 10, baseline, fontKey, size, COLORS.codeText);
        yy -= lineHeight;
      }
      this.y -= h;
      i += take;
      if (i < wrapped.length) this.addPage(true);
      firstSegment = false;
    }
    void firstSegment;
    this.y -= 8;
  }

  renderBlockquote(node, indent) {
    const callout = (node.children ?? []).find((c) => c.tag === 'div' && hasClass(c, 'md-callout'));
    if (callout) {
      this.renderCallout(callout, indent);
      return;
    }
    const startY = this.y;
    const barX = MARGIN_L + indent;
    this.y -= 2;
    this.renderBlocks(node.children ?? [], { indent: indent + 13 });
    this.rect(barX, this.y + 2, 2.6, Math.max(2, startY - this.y - 4), { fill: COLORS.lightMuted });
    this.y -= 4;
  }

  renderCallout(node, indent) {
    const cls = String(node.attrs.class ?? '');
    const theme = cls.includes('tip') ? [COLORS.green, COLORS.greenSoft, 'Совет']
      : cls.includes('warning') ? [COLORS.amber, COLORS.amberSoft, 'Внимание']
        : cls.includes('danger') ? [COLORS.red, COLORS.redSoft, 'Осторожно']
          : cls.includes('important') ? [COLORS.purple, '#f5f3ff', 'Важно']
            : [COLORS.blue, COLORS.blueSoft, 'Примечание'];
    const titleNode = (node.children ?? []).find((c) => c.tag === 'div' && hasClass(c, 'md-callout-title'));
    const bodyNode = (node.children ?? []).find((c) => c.tag === 'div' && hasClass(c, 'md-callout-body'));
    const startY = this.y;
    const barX = MARGIN_L + indent;
    this.y -= 1;
    const title = titleNode ? textContent(titleNode).toUpperCase() : theme[2];
    this.ensureSpace(22);
    this.drawSingleLine(title, barX + 12, this.y - 12, 'bold', 8, theme[0]);
    this.y -= 18;
    this.renderBlocks(bodyNode?.children ?? [], { indent: indent + 12 });
    this.rect(barX, this.y + 1, 3, Math.max(2, startY - this.y - 3), { fill: theme[0] });
    this.y -= 5;
  }

  renderTable(tableNode, indent) {
    const rows = [];
    let headerCount = 0;
    const visit = (node, inHead) => {
      for (const child of node.children ?? []) {
        if (child.tag === 'thead') visit(child, true);
        else if (child.tag === 'tbody') visit(child, false);
        else if (child.tag === 'tr') {
          const cells = (child.children ?? []).filter((c) => c.tag === 'th' || c.tag === 'td');
          if (cells.length) {
            rows.push({ cells, header: inHead || cells.every((c) => c.tag === 'th') });
            if (inHead) headerCount += 1;
          }
        }
      }
    };
    visit(tableNode, false);
    if (!rows.length) return;
    const columns = Math.max(...rows.map((r) => r.cells.length));
    const size = columns > 5 ? 8 : columns > 3 ? 8.4 : 8.9;
    const lh = size * 1.33;
    const weights = new Array(columns).fill(8);
    for (const row of rows) {
      for (let c = 0; c < columns; c += 1) {
        const len = textContent(row.cells[c] ?? { children: [] }).trim().length;
        weights[c] = Math.max(weights[c], Math.min(34, len));
      }
    }
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    let widths = weights.map((w) => ((CONTENT_W - indent) * w) / totalWeight);
    // Минимальная ширина колонки — 38pt.
    for (let pass = 0; pass < 3; pass += 1) {
      let deficit = 0;
      widths = widths.map((w) => {
        if (w < 38) { deficit += 38 - w; return 38; }
        return w;
      });
      const flexible = widths.map((w) => w > 38);
      const flexSum = widths.reduce((sum, w, idx) => sum + (flexible[idx] ? w : 0), 0);
      if (deficit > 0 && flexSum > 0) {
        widths = widths.map((w, idx) => (flexible[idx] ? Math.max(38, w - (deficit * w) / flexSum) : w));
      }
    }
    const buildRow = (row) => {
      const cellLines = [];
      let maxLines = 1;
      for (let c = 0; c < columns; c += 1) {
        const cell = row.cells[c];
        const runs = cell ? this.runsForText(cell.children ?? [], size, { color: row.header ? COLORS.ink : COLORS.text, fontKey: row.header ? 'bold' : 'regular' }) : [];
        const lines = runs.length ? this.layoutRuns(runs, widths[c] - 9).map((l) => l.runs) : [[]];
        cellLines.push(lines);
        maxLines = Math.max(maxLines, lines.length);
      }
      return { ...row, cellLines, height: maxLines * lh + 8 };
    };
    const built = rows.map(buildRow);
    const drawRow = (row, bg) => {
      const yTop = this.y;
      this.rect(MARGIN_L + indent, yTop - row.height, CONTENT_W - indent, row.height, { fill: bg, stroke: COLORS.border, lineWidth: 0.45 });
      let x = MARGIN_L + indent;
      for (let c = 0; c < columns; c += 1) {
        if (c > 0) this.line(x, yTop, x, yTop - row.height, COLORS.border, 0.45);
        let yy = yTop - 4;
        for (const line of row.cellLines[c] ?? []) {
          if (line.length) {
            const baseline = yy - lh + (lh - size) / 2 + size * 0.8;
            this.drawRunsLine(line, x + 4.5, baseline);
          }
          yy -= lh;
        }
        x += widths[c];
      }
      this.y -= row.height;
    };
    const headerRows = built.filter((r) => r.header);
    const bodyRows = built.filter((r) => !r.header);
    // Если таблица начинается в самом низу страницы — переносим её.
    const firstBlockHeight = (headerRows[0]?.height ?? 0) + (bodyRows[0]?.height ?? 0);
    this.ensureSpace(Math.min(firstBlockHeight, 140));
    for (const row of headerRows) {
      this.ensureSpace(row.height);
      drawRow(row, '#eef2f8');
    }
    for (const row of bodyRows) {
      if (this.y - row.height < CONTENT_BOTTOM) {
        this.addPage(true);
        for (const headerRow of headerRows) {
          this.ensureSpace(headerRow.height);
          drawRow(headerRow, '#eef2f8');
        }
      }
      drawRow(row, COLORS.white);
    }
    void headerCount;
    this.y -= 8;
  }

  registerImage(key, parsed) {
    if (this.images.has(key)) return this.images.get(key);
    const name = `Im${this.images.size + 1}`;
    let smaskId = null;
    if (parsed.smask) {
      smaskId = this.writer.addStream(
        ['/Type /XObject', '/Subtype /Image', `/Width ${parsed.width}`, `/Height ${parsed.height}`, `/ColorSpace /DeviceGray`, '/BitsPerComponent 8'],
        parsed.smask,
        { compress: true }
      );
    }
    const dict = [
      '/Type /XObject', '/Subtype /Image', `/Width ${parsed.width}`, `/Height ${parsed.height}`,
      `/ColorSpace /${parsed.colorSpace}`, '/BitsPerComponent 8',
    ];
    if (parsed.filter === 'DCTDecode') dict.push('/Filter /DCTDecode');
    if (smaskId) dict.push(`/SMask ${smaskId} 0 R`);
    const id = this.writer.addStream(dict, parsed.data, { compress: parsed.filter !== 'DCTDecode' });
    this.images.set(key, { name, id, width: parsed.width, height: parsed.height });
    return this.images.get(key);
  }

  renderImage(node, indent) {
    const src = String(node.attrs.src ?? '');
    const alt = String(node.attrs.alt ?? '');
    const m = src.match(/\/api\/attachments\/(\d+)/);
    if (!m) {
      this.renderBlockedImage(alt ? `[Изображение: ${alt}]` : 'Изображение недоступно', indent);
      return;
    }
    const info = this.meta.imageFiles?.get(Number(m[1]));
    if (!info) {
      this.renderBlockedImage(alt ? `[Изображение: ${alt}]` : 'Изображение недоступно', indent);
      return;
    }
    let registered;
    try {
      const key = `att-${m[1]}`;
      registered = this.images.get(key) ?? this.registerImage(key, parseImageBuffer(info.buffer, info.mime));
    } catch (err) {
      this.renderBlockedImage(`[Изображение: ${alt || info.name}] — формат не поддерживается встроенным PDF-генератором`, indent);
      return;
    }
    const maxW = CONTENT_W - indent;
    const maxH = 280;
    const scale = Math.min(1, maxW / registered.width, maxH / registered.height);
    let w = registered.width * scale;
    let h = registered.height * scale;
    const available = this.y - CONTENT_BOTTOM - 8;
    if (h > available) {
      const k = available / h;
      w *= k;
      h *= k;
      this.addPage(true);
    }
    this.ensureSpace(h + 10);
    const x = MARGIN_L + indent;
    const yImg = this.y - h;
    this.rect(x - 1, yImg - 1, w + 2, h + 2, { fill: COLORS.white, stroke: COLORS.border, radius: 3, lineWidth: 0.5 });
    this.cmd(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(yImg)} cm /${registered.name} Do Q`);
    this.y = yImg - 10;
  }
}

// ============================================================================
// Сборка документа статьи
// ============================================================================
function ruDateTime(value) {
  const d = value ? new Date(value) : new Date();
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
}

function ruDate(value) {
  const d = value ? new Date(value) : new Date();
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: 'long', year: 'numeric' }).format(d);
}

function collectImageFiles(detail) {
  const map = new Map();
  if (!detail.permissions.can_download_files) return map;
  const db = getDb();
  const uploadsDir = getConfig().uploadsDir;
  for (const att of detail.article.attachments) {
    if (!att.is_image || !att.can_download) continue;
    const row = db.prepare('SELECT stored_name FROM attachments WHERE id = ?').get(att.id);
    if (!row) continue;
    try {
      map.set(att.id, { name: att.original_name, mime: att.mime, buffer: fs.readFileSync(path.join(uploadsDir, path.basename(row.stored_name))) });
    } catch {
      /* файл отсутствует — будет показана заглушка */
    }
  }
  return map;
}

function drawCover(doc, detail, exportInfo, html) {
  const a = detail.article;
  const published = a.status === 'published';
  const unitPath = a.breadcrumbs.map((b) => b.name).join(' → ') || a.unit?.name || 'Без подразделения';
  const authorLine = `${a.author.full_name}${a.author.title ? ` — ${a.author.title}` : ''}`;
  const versionLabel = a.current_version ? `Версия ${a.current_version}` : 'Черновик';
  // Шапка титульной страницы
  doc.rect(MARGIN_L, PAGE_H - 60, 27, 27, { fill: COLORS.blue, radius: 6 });
  doc.drawSingleLine('К', MARGIN_L + 8.2, PAGE_H - 40.7, 'bold', 14, COLORS.white);
  doc.drawSingleLine('КорпВики', MARGIN_L + 36, PAGE_H - 42, 'bold', 13.5, COLORS.ink);
  doc.drawRightLine(published ? 'БАЗА ЗНАНИЙ · ВНУТРЕННИЙ ДОКУМЕНТ' : 'ЧЕРНОВИК · НЕ ДЛЯ РАСПРОСТРАНЕНИЯ', PAGE_W - MARGIN_R, PAGE_H - 42, 'regular', 7.2, COLORS.muted);
  doc.line(MARGIN_L, PAGE_H - 69, PAGE_W - MARGIN_R, PAGE_H - 69, COLORS.blue, 1.8);
  doc.y = PAGE_H - 96;

  // Статус-пилюля
  const statusText = `${published ? 'Опубликовано' : a.status === 'pending' ? 'На модерации' : a.status === 'rejected' ? 'Отклонено' : 'Черновик'} · ${versionLabel}`;
  const pillW = doc.measure(statusText, 'bold', 8.3) + 18;
  doc.rect(MARGIN_L, doc.y - 19, pillW, 19, { fill: COLORS.blueSoft, stroke: '#bfdbfe', radius: 9.5, lineWidth: 0.6 });
  doc.drawSingleLine(statusText, MARGIN_L + 9, doc.y - 12.8, 'bold', 8.3, COLORS.blueDark);
  doc.y -= 30;

  // Заголовок
  const titleRuns = [{ text: a.title, fontKey: 'bold', size: 24, color: COLORS.ink }];
  const titleLines = doc.layoutRuns(titleRuns, CONTENT_W);
  for (const line of titleLines) {
    const baseline = doc.y - 31 + (31 - 24) / 2 + 24 * 0.8;
    doc.drawRunsLine(line.runs, MARGIN_L, baseline);
    doc.y -= 31;
  }
  doc.y -= 6;
  if (a.summary) {
    const summaryRuns = [{ text: a.summary, fontKey: 'regular', size: 11.4, color: '#475569' }];
    const lines = doc.layoutRuns(summaryRuns, CONTENT_W);
    for (const line of lines) {
      const baseline = doc.y - 17.2 + 11.4 * 0.8 + 2.2;
      doc.drawRunsLine(line.runs, MARGIN_L, baseline);
      doc.y -= 17.2;
    }
    doc.y -= 2;
  }
  doc.y -= 8;

  // Блок авторства
  const rows = [
    ['Автор', authorLine],
    ['Подразделение', unitPath],
    ['Дата публикации', published ? ruDate(a.published_at) : 'не опубликовано'],
    ['Проверил', a.reviewer ? a.reviewer.full_name : (published ? 'Без предварительной модерации' : '—')],
    ['Выгрузка', `${ruDateTime(exportInfo.exportedAt)} · инициатор: ${exportInfo.actorName ?? '—'}`],
  ];
  const labelW = 104;
  const valueW = CONTENT_W - labelW - 28;
  const valueSize = 9.3;
  const linesPerRow = rows.map(([, value]) => {
    const lines = doc.layoutRuns([{ text: value, fontKey: 'bold', size: valueSize, color: '#162033' }], valueW);
    return lines;
  });
  const rowHeights = linesPerRow.map((lines) => Math.max(18, lines.length * 12.6 + 5));
  const boxH = rowHeights.reduce((sum, h) => sum + h, 0) + 16;
  const boxTop = doc.y;
  doc.rect(MARGIN_L, boxTop - boxH, CONTENT_W, boxH, { fill: COLORS.soft, stroke: '#e2e8f0', radius: 5 });
  let yy = boxTop - 8;
  for (let r = 0; r < rows.length; r += 1) {
    doc.drawSingleLine(rows[r][0], MARGIN_L + 11, yy - 10, 'regular', 8.1, COLORS.muted);
    let ly = yy;
    for (const line of linesPerRow[r]) {
      const baseline = ly - 12.6 + (12.6 - valueSize) / 2 + valueSize * 0.8;
      doc.drawRunsLine(line.runs, MARGIN_L + 11 + labelW, baseline);
      ly -= 12.6;
    }
    yy -= rowHeights[r];
    if (r < rows.length - 1) doc.line(MARGIN_L + 11, yy, MARGIN_L + CONTENT_W - 11, yy, '#e8edf4', 0.5);
  }
  doc.y = boxTop - boxH - 11;

  // Теги
  if (a.tags?.length) {
    let x = MARGIN_L;
    const tagH = 16;
    let rowY = doc.y;
    for (const tag of a.tags) {
      const label = `#${tag}`;
      const w = doc.measure(label, 'regular', 7.8) + 14;
      if (x + w > PAGE_W - MARGIN_R) {
        x = MARGIN_L;
        rowY -= tagH + 4;
      }
      doc.rect(x, rowY - tagH, w, tagH, { fill: '#f1f5f9', radius: 8 });
      doc.drawSingleLine(label, x + 7, rowY - 11, 'regular', 7.8, '#475569');
      x += w + 4;
    }
    doc.y = rowY - tagH - 8;
  }
  doc.line(MARGIN_L, doc.y, PAGE_W - MARGIN_R, doc.y, COLORS.border, 0.8);
  doc.y -= 14;
}

function drawAttachmentList(doc, detail) {
  const a = detail.article;
  if (!a.attachments?.length) return;
  doc.ensureSpace(40);
  doc.renderHeading({ tag: 'h2', children: [{ text: 'Вложения' }] }, 2, 0);
  for (const att of a.attachments) {
    doc.drawRuns([
      { text: '• ', fontKey: 'regular', size: 9.4, color: COLORS.muted },
      { text: att.original_name, fontKey: 'bold', size: 9.4, color: COLORS.text },
      { text: `  ${formatBytes(att.size)}`, fontKey: 'regular', size: 8.6, color: COLORS.muted },
    ], { lineHeight: 14, spaceAfter: 2, width: CONTENT_W });
  }
  if (!detail.permissions.can_download_files) {
    doc.y -= 2;
    doc.renderBlockedImage('Содержимое вложений не включено в PDF: политика доступа к файлам ограничивает их скачивание.', 0);
  }
  doc.y -= 3;
}

function addAttributionBlock(doc, detail) {
  const a = detail.article;
  const unitPath = a.breadcrumbs.map((b) => b.name).join(' → ') || a.unit?.name || 'Без подразделения';
  const authorLine = `${a.author.full_name}${a.author.title ? ` — ${a.author.title}` : ''}`;
  const versionLabel = a.current_version ? `Версия ${a.current_version}` : 'Черновик';
  const published = a.status === 'published';
  const text = `Автор: ${authorLine}. Подразделение: ${unitPath}. ${versionLabel}. ${published ? `Опубликовано ${ruDate(a.published_at)}` : 'Черновик.'}`;
  const titleRuns = [{ text: 'Сведения об авторстве обязательны при использовании материалов.', fontKey: 'bold', size: 8.7, color: '#334155' }];
  const bodyRuns = [{ text, fontKey: 'regular', size: 8.4, color: '#475569' }];
  const titleLines = doc.layoutRuns(titleRuns, CONTENT_W - 24);
  const bodyLines = doc.layoutRuns(bodyRuns, CONTENT_W - 24);
  const h = 14 + titleLines.length * 11.8 + 3 + bodyLines.length * 11.8 + 8;
  doc.ensureSpace(h + 6);
  const top = doc.y;
  doc.rect(MARGIN_L, top - h, CONTENT_W, h, { fill: COLORS.soft, stroke: COLORS.border, radius: 5 });
  let y = top - 7;
  for (const line of titleLines) {
    doc.drawRunsLine(line.runs, MARGIN_L + 12, y - 11.8 + 8.7 * 0.8 + 1.2);
    y -= 11.8;
  }
  y -= 3;
  for (const line of bodyLines) {
    doc.drawRunsLine(line.runs, MARGIN_L + 12, y - 11.8 + 8.4 * 0.8 + 1.2);
    y -= 11.8;
  }
  doc.y = top - h;
}

function addFooters(doc, detail) {
  const a = detail.article;
  const unitPath = a.breadcrumbs.map((b) => b.name).join(' → ') || a.unit?.name || 'Без подразделения';
  const versionLabel = a.current_version ? `Версия ${a.current_version}` : 'Черновик';
  const total = doc.pages.length;
  const footerRuns = (page) => [
    { text: `Автор: ${a.author.full_name}${a.author.title ? ` (${a.author.title})` : ''} · Подразделение: ${unitPath} · ${versionLabel} · `, fontKey: 'regular', size: 7.0, color: '#64748b' },
    { text: `стр. ${page} из ${total}`, fontKey: 'bold', size: 7.0, color: '#475569' },
  ];
  for (let p = 0; p < total; p += 1) {
    const savedCurrent = doc.current;
    doc.current = doc.pages[p];
    doc.line(MARGIN_L, 65, PAGE_W - MARGIN_R, 65, '#cbd5e1', 0.6);
    const lines = doc.layoutRuns(footerRuns(p + 1), CONTENT_W);
    let top = 59;
    for (const line of lines.slice(0, 3)) {
      doc.drawRunsLine(line.runs, MARGIN_L, top - 9.3 + 7 * 0.8 + 0.9);
      top -= 9.3;
    }
    doc.current = savedCurrent;
  }
}

function finalizeDocument(doc) {
  // Аннотации-ссылки
  const annotIdsByPage = [];
  for (let p = 0; p < doc.pages.length; p += 1) {
    const ids = [];
    for (const annot of doc.pageAnnots[p] ?? []) {
      const [x1, y1, x2, y2] = annot.rect;
      ids.push(doc.writer.add(
        `<< /Type /Annot /Subtype /Link /Rect [${[x1, y1, x2, y2].map(num).join(' ')}] /Border [0 0 0] /A << /S /URI /URI (${escPdfString(annot.url)}) >> >>`
      ));
    }
    annotIdsByPage.push(ids);
  }
  const xobjParts = [];
  for (const img of doc.images.values()) xobjParts.push(`/${img.name} ${img.id} 0 R`);
  const resources = `<< /Font << ${Object.values(doc.fontRes).map((f) => `/${f.name} ${f.id} 0 R`).join(' ')} >>${xobjParts.length ? ` /XObject << ${xobjParts.join(' ')} >>` : ''} >>`;
  const pageIds = [];
  for (let p = 0; p < doc.pages.length; p += 1) {
    const content = doc.pages[p].join('\n');
    const contentId = doc.writer.addStream([], Buffer.from(content, 'utf8'), { compress: true });
    const annots = annotIdsByPage[p]?.length ? ` /Annots [${annotIdsByPage[p].map((id) => `${id} 0 R`).join(' ')}]` : '';
    const pageId = doc.writer.add(
      `<< /Type /Page /Parent ${doc.pagesId} 0 R /MediaBox [0 0 ${num(PAGE_W)} ${num(PAGE_H)}] /Resources ${resources} /Contents ${contentId} 0 R${annots} >>`
    );
    pageIds.push(pageId);
  }
  doc.writer.set(doc.pagesId, Buffer.from(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`, 'utf8'));
  doc.writer.set(doc.catalogId, Buffer.from(`<< /Type /Catalog /Pages ${doc.pagesId} 0 R /Lang (ru-RU) /ViewerPreferences << /DisplayDocTitle true >> >>`, 'utf8'));
  const info = doc.meta;
  const utf16Hex = (s) => `<FEFF${Buffer.from(String(s), 'utf16le').swap16().toString('hex').toUpperCase()}>`;
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const date = `D:${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
  const infoId = doc.writer.add(`<< /Title ${utf16Hex(info.title)} /Author ${utf16Hex(info.author)} /Subject ${utf16Hex('Корпоративная база знаний')} /Creator ${utf16Hex('КорпВики 1.0')} /Producer ${utf16Hex('КорпВики Native PDF')} /CreationDate (${date}) >>`);
  return doc.writer.build(doc.catalogId, doc.pagesId, infoId);
}

export function buildNativePdf(detail, exportInfo = {}) {
  const { article, permissions } = detail;
  if (!article) throw new Error('Нет данных статьи для PDF');
  const fonts = loadFonts();
  const rendered = renderMarkdown(article.content, { blockImages: !permissions.can_download_files });
  const ast = parseHtml(rendered);
  const exportedAt = exportInfo.exportedAt ?? nowIso();
  const meta = {
    title: article.title,
    author: article.author.full_name,
    exportedAt,
    actorName: exportInfo.actorName ?? '',
    imageFiles: collectImageFiles(detail),
  };
  const doc = new NativePdfDocument(meta, fonts);
  drawCover(doc, detail, exportInfo, rendered);
  // Содержимое
  doc.renderBlocks(ast.children, {});
  // Предупреждение о предложенной правке
  if (article.proposal) {
    doc.y -= 6;
    doc.renderBlockedImage(`Внимание: существует предложение об изменении статьи от ${article.proposal.proposer_name}. В PDF включена действующая опубликованная версия.`, 0);
  }
  drawAttachmentList(doc, detail);
  doc.y -= 8;
  addAttributionBlock(doc, detail);
  addFooters(doc, detail);
  return finalizeDocument(doc);
}

// Экспорт для автотестов/диагностики.
export const _internal = { TrueTypeFont, parseHtml, parsePng, parseJpeg };

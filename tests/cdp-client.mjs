// Небольшой CDP-клиент для визуальной проверки интерфейса в headless Edge/Chromium.
// Не является частью рантайма приложения и не требует npm-зависимостей.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function browserCandidates() {
  const candidates = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    candidates.push(
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe')
    );
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium');
  } else {
    candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/microsoft-edge');
  }
  return candidates;
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', (event) => reject(new Error(`CDP WebSocket error: ${event.message || 'unknown'}`)));
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id) {
        const pending = this.pending.get(msg.id);
        if (!pending) return;
        this.pending.delete(msg.id);
        if (msg.error) pending.reject(new Error(`${pending.method}: ${msg.error.message}`));
        else pending.resolve(msg.result);
      } else if (msg.method) {
        for (const handler of this.handlers.get(msg.method) ?? []) {
          try { handler(msg.params); } catch { /* ignore */ }
        }
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, handler) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(handler);
  }

  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

export class BrowserPage {
  constructor(cdp, profileDir, proc) {
    this.cdp = cdp;
    this.profileDir = profileDir;
    this.proc = proc;
    this.exceptions = [];
    this.consoleErrors = [];
    cdp.on('Runtime.exceptionThrown', (p) => {
      const d = p.exceptionDetails;
      this.exceptions.push(d.exception?.description || d.text || 'Unknown exception');
    });
    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') this.consoleErrors.push(p.args.map((a) => a.value ?? a.description ?? '').join(' '));
    });
    cdp.on('Log.entryAdded', (p) => {
      if (p.entry?.level === 'error') this.consoleErrors.push(p.entry.text || 'log error');
    });
  }

  async init({ width = 1440, height = 1000 } = {}) {
    await this.cdp.send('Page.enable');
    await this.cdp.send('Runtime.enable');
    await this.cdp.send('Log.enable');
    await this.cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  }

  async goto(url, waitFor = '#auth-root:not([hidden]), #app-shell:not([hidden])') {
    const loaded = new Promise((resolve) => {
      const handler = () => resolve();
      this.cdp.on('Page.loadEventFired', handler);
      setTimeout(resolve, 6000);
    });
    await this.cdp.send('Page.navigate', { url });
    await loaded;
    await this.waitFor(waitFor, 15000);
    await this.sleep(250);
  }

  async waitFor(selector, timeout = 10000) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const found = await this.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
      if (found) return true;
      await this.sleep(120);
    }
    throw new Error(`Selector not found within ${timeout}ms: ${selector}`);
  }

  async evaluate(expression, awaitPromise = true) {
    const res = await this.cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    if (res.exceptionDetails) {
      throw new Error(`Evaluate error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
    }
    return res.result?.value;
  }

  async click(selector) {
    return this.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('Not found: ${selector.replaceAll("'", "\\'")}'); el.scrollIntoView({block:'center'}); el.click(); return true; })()`);
  }

  async clickText(selector, text) {
    return this.evaluate(`(() => { const els=[...document.querySelectorAll(${JSON.stringify(selector)})]; const el=els.find(e => (e.textContent||'').includes(${JSON.stringify(text)})); if(!el) throw new Error('Text not found: '+${JSON.stringify(text)}); el.scrollIntoView({block:'center'}); el.click(); return true; })()`);
  }

  async fill(selector, value) {
    return this.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('Not found: ${selector.replaceAll("'", "\\'")}'); const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; const desc = Object.getOwnPropertyDescriptor(proto, 'value'); desc.set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  }

  async pressEnter() {
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  }

  async sleep(ms) {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  async waitForNavigation(pathname, timeout = 10000) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const loc = await this.evaluate('location.pathname + location.search');
      if (loc === pathname || (typeof pathname === 'string' && loc.startsWith(pathname))) return loc;
      await this.sleep(130);
    }
    const current = await this.evaluate('location.pathname + location.search');
    throw new Error(`Navigation timeout: expected ${pathname}, got ${current}`);
  }

  async text(selector = 'body') {
    return this.evaluate(`(document.querySelector(${JSON.stringify(selector)})?.innerText || '')`);
  }

  async screenshot(file, fullPage = false) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const res = await this.cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: fullPage, fromSurface: true });
    fs.writeFileSync(file, Buffer.from(res.data, 'base64'));
    return file;
  }

  errors() {
    return [...this.exceptions, ...this.consoleErrors];
  }
}

export async function launchBrowser({ headless = true, width = 1440, height = 1000, port = 9333 + Math.floor(Math.random() * 400) } = {}) {
  const exe = browserCandidates().find((p) => fs.existsSync(p));
  if (!exe) throw new Error('Не найден Edge/Chromium. Укажите CHROME_PATH.');
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'corpwiki-cdp-'));
  const args = [
    headless ? '--headless=new' : '--new-window',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-extensions',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-dev-shm-usage',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    `--window-size=${width},${height}`,
    'about:blank',
  ];
  const proc = spawn(exe, args, { stdio: 'ignore', windowsHide: true });
  let targets = null;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        targets = await res.json();
        if (targets.some((t) => t.type === 'page')) break;
      }
    } catch { /* ещё запускается */ }
  }
  const target = targets?.find((t) => t.type === 'page');
  if (!target) {
    try { proc.kill(); } catch { /* ignore */ }
    throw new Error('Не удалось подключиться к headless-браузеру по CDP');
  }
  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.ready;
  const page = new BrowserPage(cdp, profileDir, proc);
  await page.init({ width, height });
  page.cleanup = async () => {
    cdp.close();
    try { proc.kill(); } catch { /* ignore */ }
    await new Promise((resolve) => setTimeout(resolve, 350));
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  return page;
}

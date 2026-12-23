import fs from 'node:fs';
import path from 'node:path';

let logDir = null;

export function initLogger(dir) {
  logDir = dir;
  fs.mkdirSync(logDir, { recursive: true });
}

function dayStamp() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function write(level, event, data = {}) {
  const record = {
    ts: new Date().toISOString(),
    level,
    event,
    ...data,
  };
  const line = JSON.stringify(record);
  if (level === 'error' || level === 'security') {
    console.error(line);
  } else if (process.env.LOG_STDOUT !== 'false') {
    console.log(line);
  }
  if (!logDir) return;
  try {
    fs.appendFileSync(path.join(logDir, `app-${dayStamp()}.jsonl`), `${line}\n`, 'utf8');
    if (level === 'error') {
      fs.appendFileSync(path.join(logDir, `errors-${dayStamp()}.jsonl`), `${line}\n`, 'utf8');
    }
  } catch (err) {
    console.error('Log write failed:', err.message);
  }
}

export const logger = {
  info: (event, data) => write('info', event, data),
  warn: (event, data) => write('warn', event, data),
  error: (event, data) => write('error', event, data),
  security: (event, data) => write('security', event, data),
};

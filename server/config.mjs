import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

/**
 * Простой загрузчик .env без внешних зависимостей. Уже заданные переменные
 * окружения имеют приоритет (удобно для Docker, CI и временных запусков).
 */
function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (Object.hasOwn(process.env, key)) continue;
    let value = rawValue.trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      const hash = value.indexOf(' #');
      if (hash >= 0) value = value.slice(0, hash).trim();
    }
    process.env[key] = value.replace(/\\n/g, '\n');
  }
}

loadDotEnv(path.join(PROJECT_ROOT, '.env'));

export function getConfig() {
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(PROJECT_ROOT, 'data'));
  return {
    projectRoot: PROJECT_ROOT,
    publicDir: path.join(PROJECT_ROOT, 'public'),
    dataDir,
    uploadsDir: path.join(dataDir, 'uploads'),
    logsDir: path.resolve(process.env.LOG_DIR || path.join(PROJECT_ROOT, 'logs')),
    dbPath: path.join(dataDir, 'wiki.db'),
    host: process.env.HOST || '0.0.0.0',
    port: Number(process.env.PORT || 3000),
    maxUploadBytes: Math.max(1, Number(process.env.MAX_UPLOAD_MB || 25)) * 1024 * 1024,
    trustProxy: process.env.TRUST_PROXY === '1',
    cookieSecure: process.env.COOKIE_SECURE === 'true',
    chromePath: process.env.CHROME_PATH || '',
  };
}

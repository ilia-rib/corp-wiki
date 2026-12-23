let csrfToken = '';

export class ApiError extends Error {
  constructor(status, code, message, details = null, requestId = null) {
    super(message || 'Ошибка запроса');
    this.name = 'ApiError';
    this.status = status;
    this.code = code || 'REQUEST_FAILED';
    this.details = details;
    this.requestId = requestId;
  }
}

export function setCsrf(value) {
  csrfToken = value || '';
}

export function getCsrf() {
  return csrfToken;
}

function notifyExpired() {
  window.dispatchEvent(new CustomEvent('wiki:auth-expired'));
}

async function parseError(response) {
  let payload = null;
  const type = response.headers.get('content-type') || '';
  if (type.includes('application/json')) {
    try { payload = await response.json(); } catch { /* ignore */ }
  }
  const e = payload?.error;
  return new ApiError(
    response.status,
    e?.code || `HTTP_${response.status}`,
    e?.message || `Ошибка запроса (HTTP ${response.status})`,
    e?.details || null,
    e?.requestId || response.headers.get('x-request-id') || null
  );
}

export async function api(path, { method = 'GET', body, headers = {}, authEvent = true, signal } = {}) {
  const upper = method.toUpperCase();
  const requestHeaders = { Accept: 'application/json', ...headers };
  if (upper !== 'GET' && upper !== 'HEAD') requestHeaders['X-CSRF-Token'] = csrfToken;
  let payload;
  if (body !== undefined) {
    requestHeaders['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, { method: upper, headers: requestHeaders, body: payload, credentials: 'same-origin', signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK_ERROR', 'Сервер недоступен. Проверьте подключение к локальной сети');
  }
  if (!response.ok) {
    const error = await parseError(response);
    if (response.status === 401 && authEvent) notifyExpired();
    throw error;
  }
  if (response.status === 204) return null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) return response.json();
  return response.text();
}

export async function apiUpload(path, file) {
  let response;
  try {
    response = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'X-CSRF-Token': csrfToken,
        'X-File-Name': encodeURIComponent(file.name),
        'Content-Type': file.type || 'application/octet-stream',
        'Accept': 'application/json',
      },
      body: file,
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Не удалось загрузить файл: сервер недоступен');
  }
  if (!response.ok) {
    const error = await parseError(response);
    if (response.status === 401) notifyExpired();
    throw error;
  }
  return response.json();
}

function filenameFromDisposition(header, fallback) {
  if (!header) return fallback;
  const star = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (star) {
    try { return decodeURIComponent(star[1].replace(/["']/g, '')); } catch { /* ignore */ }
  }
  const plain = header.match(/filename="([^"]+)"/i);
  return plain ? plain[1] : fallback;
}

export async function apiDownload(path, fallbackName = 'file') {
  let response;
  try {
    response = await fetch(path, { credentials: 'same-origin', headers: { Accept: '*/*' } });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Сервер недоступен');
  }
  if (!response.ok) {
    const error = await parseError(response);
    if (response.status === 401) notifyExpired();
    throw error;
  }
  const blob = await response.blob();
  const filename = filenameFromDisposition(response.headers.get('content-disposition'), fallbackName);
  return { blob, filename };
}

export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'file';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export async function downloadWithToast(path, fallbackName, toast) {
  try {
    const { blob, filename } = await apiDownload(path, fallbackName);
    saveBlob(blob, filename);
    if (toast) toast('Файл сохранён', 'success');
  } catch (err) {
    if (toast) toast(err.message, 'error');
    else throw err;
  }
}

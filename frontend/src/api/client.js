// Centralized API client with HttpOnly cookie auth + in-memory CSRF token
let csrfToken = '';
let onUnauthorizedHandler = null;

export function setCsrfToken(token) {
  csrfToken = token || '';
}

export function getCsrfToken() {
  return csrfToken;
}

export function setUnauthorizedHandler(fn) {
  onUnauthorizedHandler = fn;
}

export class ApiError extends Error {
  constructor(message, status, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export async function apiRequest(path, options = {}) {
  const { method = 'GET', body, isFormData = false, skipUnauthorizedCallback = false } = options;
  const upperMethod = method.toUpperCase();

  const headers = {};
  if (!isFormData && body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(upperMethod) && csrfToken) {
    headers['X-CSRF-Token'] = csrfToken;
  }

  const res = await fetch(path, {
    method: upperMethod,
    credentials: 'include',
    headers,
    body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
  });

  if (res.status === 401 && !skipUnauthorizedCallback && onUnauthorizedHandler) {
    onUnauthorizedHandler();
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : null;

  if (!res.ok) {
    const msg = (data && data.error) || `Request failed (HTTP ${res.status})`;
    throw new ApiError(msg, res.status, data && data.details ? data.details : null);
  }

  return data;
}

export async function apiDownload(path, fallbackFilename = 'document') {
  const res = await fetch(path, {
    method: 'GET',
    credentials: 'include',
  });

  if (res.status === 401 && onUnauthorizedHandler) {
    onUnauthorizedHandler();
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error || `Download failed (HTTP ${res.status})`, res.status);
  }

  const blob = await res.blob();
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fallbackFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.URL.revokeObjectURL(url);
}

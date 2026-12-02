// Small fetch wrapper: JSON in/out, errors thrown with the server's message.
//
// The API may live on another origin (front end on GitHub Pages, API on Render). In that case
// VITE_API_BASE is set at build time and we authenticate with a Bearer token kept in
// localStorage, because browsers block cross-site cookies. Same-origin dev uses the cookie too.
export const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/$/, '');
const TOKEN_KEY = 'blockshare.token';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function getToken() {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* storage unavailable: cookie auth still works same-origin */ }
}

/** Absolute URL for a server path like /uploads/abc.jpg. */
export const assetUrl = (p) => (p && p.startsWith('/') ? `${API_BASE}${p}` : p);

async function request(method, url, body) {
  const opts = { method, credentials: API_BASE ? 'omit' : 'same-origin', headers: {} };
  const token = getToken();
  if (token) opts.headers.authorization = `Bearer ${token}`;
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(`${API_BASE}${url}`, opts);
  } catch {
    throw new ApiError(0, "Can't reach the BlockShare server. If it was asleep, wait a few seconds and try again.");
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error || `Request failed (${res.status})`);
  if (data && typeof data === 'object' && 'token' in data) {
    setToken(data.token);
    delete data.token;
  }
  return data;
}

export const api = {
  get: (url) => request('GET', url),
  post: (url, body) => request('POST', url, body ?? {}),
  patch: (url, body) => request('PATCH', url, body),
  del: (url) => request('DELETE', url),
};

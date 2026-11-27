// The only module that talks to the network. Everything else calls api.get / api.post / ...
//
//  * ApiError      — the server answered with an error: { status, code, message, details }. Branch on `code`.
//  * NetworkError  — the server could not be reached (offline, nginx 502/503/504, timeout). The app then
//                    switches to "Local Fallback Mode" instead of showing a blank screen.

export class ApiError extends Error {
  constructor(status, code, message, details) { super(message); this.name = 'ApiError'; this.status = status; this.code = code; this.details = details; }
}
export class NetworkError extends Error {
  constructor(message = 'Serveur injoignable') { super(message); this.name = 'NetworkError'; }
}

export function createApi({ baseUrl = '/api', timeoutMs = 15000, fetchImpl = (...a) => fetch(...a) } = {}) {
  const hooks = { onReachable: () => {}, onUnreachable: () => {}, onUnauthenticated: () => {}, onPasswordChangeRequired: () => {} };

  async function request(method, path, body, { quiet = false } = {}) {
    const headers = { Accept: 'application/json' };
    const init = { method, headers, credentials: 'same-origin', cache: 'no-store' };
    if (method !== 'GET' && method !== 'HEAD') {
      headers['X-TimeGrid'] = '1';                       // CSRF guard expected by the server
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body ?? {});
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    init.signal = ctl.signal;

    let res, text;
    try {
      res = await fetchImpl(baseUrl + path, init);
      text = await res.text();
    } catch (e) {
      if (!quiet) hooks.onUnreachable(e);
      throw new NetworkError(e?.name === 'AbortError' ? 'Le serveur ne répond pas (délai dépassé)' : 'Serveur injoignable');
    } finally { clearTimeout(timer); }

    // A reverse proxy answering for a dead backend: HTML / empty body with 502-504 is "unreachable", not an app error.
    let json;
    try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
    if ([502, 503, 504].includes(res.status) && !(json && json.error)) {
      if (!quiet) hooks.onUnreachable();
      throw new NetworkError('Le serveur est momentanément indisponible');
    }
    hooks.onReachable();

    if (!res.ok) {
      const err = json?.error || {};
      const e = new ApiError(res.status, err.code || 'HTTP_' + res.status, err.message || `Erreur ${res.status}`, err.details);
      if (e.code === 'UNAUTHENTICATED') hooks.onUnauthenticated(e);
      if (e.code === 'PASSWORD_CHANGE_REQUIRED') hooks.onPasswordChangeRequired(e);
      throw e;
    }
    return json;
  }

  const qs = (params) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== '') p.set(k, v);
    const s = p.toString();
    return s ? '?' + s : '';
  };

  return {
    hooks, qs,
    get: (path, params, opts) => request('GET', path + qs(params), undefined, opts),
    post: (path, body, opts) => request('POST', path, body, opts),
    put: (path, body, opts) => request('PUT', path, body, opts),
    patch: (path, body, opts) => request('PATCH', path, body, opts),
    del: (path, params, opts) => request('DELETE', path + qs(params), undefined, opts),
    health: () => request('GET', '/health', undefined, { quiet: true }),
  };
}

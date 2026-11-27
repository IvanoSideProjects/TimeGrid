// Assembles the HTTP application: parse -> authenticate -> route -> guards -> handler -> JSON.
import { Router, readJsonBody, sendJson, parseCookies } from './router.js';
import { COOKIE_NAME, lookupSession } from '../auth/sessions.js';
import { LoginLimiter } from '../auth/ratelimit.js';
import { requireSameOriginIntent } from '../auth/middleware.js';
import { HttpError } from '../lib/errors.js';
import { todayIn } from '../lib/dates.js';
import { registerAuthRoutes } from '../routes/auth.js';
import { registerMetaRoutes } from '../routes/meta.js';
import { registerScheduleRoutes } from '../routes/schedule.js';
import { registerEventRoutes } from '../routes/events.js';
import { registerHistoryRoutes } from '../routes/history.js';
import { registerAdminRoutes } from '../routes/admin.js';
import { registerIcalRoutes } from '../routes/ical.js';

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
/** A calendar link holds its owner's private token: never write it to a log. */
const loggable = (url) => String(url || '').split('?')[0].replace(new RegExp('^/api/ical/.*'), '/api/ical/…');

/**
 * @param clock  { now(): epoch ms }  injectable so tests can travel in time
 */
export function createApp({ db, cfg, clock = { now: () => Date.now() }, log = () => {} }) {
  const router = new Router();
  const limiter = new LoginLimiter({
    perLogin: cfg.loginMaxFailuresPerLogin, perIp: cfg.loginMaxFailuresPerIp, windowSeconds: cfg.loginWindowSeconds, now: () => clock.now(),
  });
  const deps = { db, cfg, limiter };
  registerAuthRoutes(router, deps);
  registerMetaRoutes(router, deps);
  registerScheduleRoutes(router, deps);
  registerEventRoutes(router, deps);
  registerHistoryRoutes(router, deps);
  registerAdminRoutes(router, deps);
  registerIcalRoutes(router, deps);

  const ctx = {
    nowMs: () => clock.now(),
    nowIso: () => iso(clock.now()),
    today: () => todayIn(cfg.timeZone, new Date(clock.now())),
  };

  async function handle(req, res) {
    const started = Date.now();
    let status = 500;
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      req.query = Object.fromEntries(url.searchParams);
      req.ctx = ctx;
      req.ip = (cfg.trustProxy && req.headers['x-real-ip']) || req.socket.remoteAddress || 'unknown';
      req.secure = cfg.cookieSecure === true || (cfg.cookieSecure === 'auto' && (req.socket.encrypted || (cfg.trustProxy && req.headers['x-forwarded-proto'] === 'https')));

      if (!path.startsWith('/api/')) throw new HttpError(404, 'NOT_FOUND', 'Route inconnue.');
      const { route, params, pathMatched } = router.match(req.method, path);
      if (!route) {
        if (pathMatched) throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Méthode non autorisée.');
        throw new HttpError(404, 'NOT_FOUND', 'Route inconnue.');
      }
      req.params = params;

      req.token = parseCookies(req.headers.cookie)[COOKIE_NAME];
      req.user = req.token ? lookupSession(db, req.token, cfg, clock.now()) : null;

      requireSameOriginIntent(req);
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) req.body = await readJsonBody(req);

      let result;
      for (const h of route.handlers) {
        result = await h(req, res);
        if (res.writableEnded) break;
      }
      if (!res.writableEnded) {
        status = result === undefined ? 204 : (res.statusCode && res.statusCode !== 200 ? res.statusCode : 200);
        sendJson(res, status, result);
      }
    } catch (e) {
      if (e instanceof HttpError) {
        status = e.status;
        const headers = e.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {};
        if (e.status === 413) headers.Connection = 'close';        // the unread body is still on the wire: do not reuse this connection
        sendJson(res, e.status, { error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } }, headers);
      } else {
        status = 500;
        log(`ERREUR ${req.method} ${loggable(req.url)} :${e?.stack ?? e}`);
        sendJson(res, 500, { error: { code: 'INTERNAL', message: 'Erreur interne du serveur.' } });
      }
    } finally {
      if (cfg.logRequests) {
        log(JSON.stringify({ t: iso(Date.now()), m: req.method, p: loggable(req.url), s: status, ms: Date.now() - started, u: req.user?.id ?? null }));
      }
    }
  }

  return { handle, limiter };
}

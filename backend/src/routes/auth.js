import { COOKIE_NAME, createSession, destroySession, destroyUserSessions } from '../auth/sessions.js';
import { verifyPassword, verifyAgainstDummy, hashPassword, checkNewPassword } from '../auth/password.js';
import { requireAuth } from '../auth/middleware.js';
import { serializeCookie } from '../http/router.js';
import { asObject, str } from '../lib/validate.js';
import { HttpError, unauthorized, unprocessable } from '../lib/errors.js';
import { logInfo } from '../db/changeset.js';

export const publicUser = (u) => ({
  id: u.id, login: u.login, name: u.name, role: u.role, activityId: u.activityId ?? null,
  color: u.color, mustChangePassword: !!u.mustChangePassword,
});

const BAD_CREDENTIALS = 'Identifiant ou mot de passe incorrect.';

export function registerAuthRoutes(router, { db, cfg, limiter }) {
  const cookieFor = (req, token, maxAge) => serializeCookie(COOKIE_NAME, token, { maxAge, secure: req.secure });

  router.post('/api/auth/login', async (req, res) => {
    const body = asObject(req.body);
    const login = str(body.login, 'login', { min: 1, max: 80 }).toLowerCase();
    const password = str(body.password, 'password', { min: 1, max: 300, trim: false });
    limiter.check(req.ip, login);

    const u = db.get('SELECT id, password_hash, is_active FROM users WHERE login = ?', login);
    if (!u || !u.is_active) {
      await verifyAgainstDummy(password);                           // same duration as a real check
      limiter.failure(req.ip, login);
      throw new HttpError(401, 'INVALID_CREDENTIALS', BAD_CREDENTIALS);
    }
    const v = await verifyPassword(password, u.password_hash);
    if (!v.ok) {
      limiter.failure(req.ip, login);
      throw new HttpError(401, 'INVALID_CREDENTIALS', BAD_CREDENTIALS);
    }
    limiter.success(req.ip, login);
    if (v.needsRehash) db.run('UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(password), u.id);
    db.run('UPDATE users SET last_login_at = ? WHERE id = ?', req.ctx.nowIso(), u.id);

    const session = createSession(db, u.id, cfg, req.ctx.nowMs());
    res.setHeader('Set-Cookie', cookieFor(req, session.token, session.maxAgeSeconds));
    const user = db.get(
      `SELECT id, login, name, role, coemployeur_activity_id AS activityId, color, must_change_password AS mustChangePassword FROM v_users WHERE id = ?`, u.id);
    return { user: publicUser(user) };
  });

  router.post('/api/auth/logout', (req, res) => {
    destroySession(db, req.token);
    res.setHeader('Set-Cookie', cookieFor(req, '', 0));
    return { ok: true };
  });

  router.get('/api/auth/me', requireAuth, (req) => ({ user: publicUser(req.user) }));

  // Allowed even when the account must change its password (that is the whole point of the flag).
  router.post('/api/auth/password', requireAuth, async (req) => {
    const body = asObject(req.body);
    const current = str(body.current, 'current', { min: 1, max: 300, trim: false });
    const next = str(body.next, 'next', { min: 1, max: 300, trim: false });
    limiter.check(req.ip, `pw:${req.user.id}`);
    const row = db.get('SELECT password_hash FROM users WHERE id = ?', req.user.id);
    const v = await verifyPassword(current, row.password_hash);
    if (!v.ok) { limiter.failure(req.ip, `pw:${req.user.id}`); throw unprocessable('WRONG_CURRENT_PASSWORD', 'Le mot de passe actuel est incorrect.'); }
    checkNewPassword(next, req.user.login);
    if (next === current) throw unprocessable('WEAK_PASSWORD', 'Le nouveau mot de passe doit être différent de l\'ancien.');
    const hash = await hashPassword(next);
    db.tx(() => {
      db.run('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?', hash, req.ctx.nowIso(), req.user.id);
      destroyUserSessions(db, req.user.id, req.user.tokenHash);       // other devices are signed out
      logInfo(db, { actor: req.user, action: 'user.password', targetUserId: req.user.id, nowIso: req.ctx.nowIso(), summary: `Mot de passe changé : ${req.user.name}` });
    });
    return { ok: true };
  });
}

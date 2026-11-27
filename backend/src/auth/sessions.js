// Server-side sessions. The browser holds an opaque random token in an HttpOnly cookie; the database holds
// only its SHA-256, so a stolen database file (or backup) contains no usable session.
// Unlike a signed JWT a session can really be ended (logout, deactivated account, password change) and there
// is no signing secret to rotate or lose.
import crypto from 'node:crypto';

export const COOKIE_NAME = 'tg_session';
const SLIDE_AFTER_SECONDS = 10 * 60;           // refresh expiry at most every 10 minutes (avoids a write per request)

const sha = (token) => crypto.createHash('sha256').update(token).digest('hex');
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

export function createSession(db, userId, cfg, nowMs) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = nowMs + cfg.sessionIdleDays * 86_400_000;
  db.run('INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    sha(token), userId, iso(nowMs), iso(nowMs), iso(expires));
  return { token, expiresAt: iso(expires), maxAgeSeconds: cfg.sessionIdleDays * 86_400 };
}

/** @returns the signed-in user (from v_users) or null. Slides the idle expiry forward. */
export function lookupSession(db, token, cfg, nowMs) {
  if (!token || token.length < 20 || token.length > 100) return null;
  const hash = sha(token);
  const s = db.get('SELECT * FROM sessions WHERE token_hash = ?', hash);
  if (!s) return null;
  const hardLimit = Date.parse(s.created_at) + cfg.sessionMaxDays * 86_400_000;
  if (Date.parse(s.expires_at) <= nowMs || hardLimit <= nowMs) {
    db.run('DELETE FROM sessions WHERE token_hash = ?', hash);
    return null;
  }
  const u = db.get(
    `SELECT id, login, name, role, coemployeur_activity_id AS activityId, color, is_active AS isActive, must_change_password AS mustChangePassword
       FROM v_users WHERE id = ?`, s.user_id);
  if (!u || !u.isActive) { db.run('DELETE FROM sessions WHERE token_hash = ?', hash); return null; }
  if (nowMs - Date.parse(s.last_seen_at) > SLIDE_AFTER_SECONDS * 1000) {
    const expires = Math.min(nowMs + cfg.sessionIdleDays * 86_400_000, hardLimit);
    db.run('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?', iso(nowMs), iso(expires), hash);
  }
  return { ...u, isActive: !!u.isActive, mustChangePassword: !!u.mustChangePassword, tokenHash: hash };
}

export function destroySession(db, token) {
  if (token) db.run('DELETE FROM sessions WHERE token_hash = ?', sha(token));
}

/** All sessions of a user (deactivation, password reset), optionally keeping the current one. */
export function destroyUserSessions(db, userId, exceptTokenHash = null) {
  db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', userId, exceptTokenHash ?? '');
}

export function purgeExpiredSessions(db, nowMs) {
  return db.run('DELETE FROM sessions WHERE expires_at <= ?', iso(nowMs)).changes;
}

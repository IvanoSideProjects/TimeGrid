// D1 — « lien d'agenda »: a private, read-only iCalendar feed of one person's timetable.
//
// Outlook, Google Agenda, Apple Calendar… subscribe to  /api/ical/<token>.ics  and re-read it by themselves (every few
// hours: that delay is theirs, nothing here can shorten it). One way only: nothing done in those applications comes back.
//
// Why every occurrence is written out instead of a repeat rule (RRULE): the strict two-week alternation with its swap
// at ISO week 53, the "future only" template edits, periods, congés, absences and public holidays cannot be expressed
// as a standard rule without errors. The feed covers 31 days back and 366 days ahead; each event has a stable UID, so
// a change updates the event and a cancellation removes it at the next refresh.
//
// Written by hand (RFC 5545 is a text format): no library, nothing to age.
import crypto from 'node:crypto';
import { logInfo } from '../db/changeset.js';
import { asObject, bool, oneOf } from '../lib/validate.js';
import { forbidden, notFound } from '../lib/errors.js';
import { addDays, zonedToEpoch } from '../lib/dates.js';
import { expandDays } from './occurrences.js';
import { loadFull } from './schedule.js';
import { privateActivityId } from './visibility.js';

export const FEED_DAYS_BACK = 31;
export const FEED_DAYS_AHEAD = 366;
const TOKEN_RE = /^[A-Za-z0-9_-]{40,64}$/;

const newToken = () => crypto.randomBytes(32).toString('base64url');            // 43 characters, 256 bits
const feedDto = (row) => (row ? { path: `/api/ical/${row.token}.ics`, detail: row.detail, createdAt: row.created_at, lastReadAt: row.last_read_at } : null);

function requireOwner(user) {
  if (user.role === 'coemployeur') throw forbidden('Un compte co-employeur n\'a pas de planning à publier.');
}

export function getFeed(db, user) {
  requireOwner(user);
  return { feed: feedDto(db.get('SELECT * FROM calendar_feeds WHERE user_id = ?', user.id)) };
}

/** Creates the link, changes its level of detail, or (regenerate) replaces it: the old link stops working at once. */
export function saveFeed(db, ctx, user, rawBody) {
  requireOwner(user);
  const body = asObject(rawBody ?? {});
  const existing = db.get('SELECT * FROM calendar_feeds WHERE user_id = ?', user.id);
  const detail = body.detail !== undefined ? oneOf(body.detail, 'detail', ['full', 'busy']) : (existing?.detail ?? 'full');
  const regenerate = body.regenerate !== undefined ? bool(body.regenerate, 'regenerate') : false;
  return db.tx(() => {
    if (!existing) {
      db.run('INSERT INTO calendar_feeds (user_id, token, detail, created_at) VALUES (?, ?, ?, ?)', user.id, newToken(), detail, ctx.nowIso());
      logInfo(db, { actor: user, action: 'feed.create', targetUserId: user.id, nowIso: ctx.nowIso(), summary: `Lien d'agenda créé : ${user.name}` });
    } else if (regenerate) {
      db.run('UPDATE calendar_feeds SET token = ?, detail = ?, created_at = ?, last_read_at = NULL WHERE user_id = ?', newToken(), detail, ctx.nowIso(), user.id);
      logInfo(db, { actor: user, action: 'feed.regenerate', targetUserId: user.id, nowIso: ctx.nowIso(), summary: `Lien d'agenda régénéré (l'ancien ne fonctionne plus) : ${user.name}` });
    } else if (detail !== existing.detail) {
      db.run('UPDATE calendar_feeds SET detail = ? WHERE user_id = ?', detail, user.id);
    }
    return { feed: feedDto(db.get('SELECT * FROM calendar_feeds WHERE user_id = ?', user.id)) };
  });
}

export function deleteFeed(db, ctx, user) {
  requireOwner(user);
  db.tx(() => {
    if (db.run('DELETE FROM calendar_feeds WHERE user_id = ?', user.id).changes) {
      logInfo(db, { actor: user, action: 'feed.delete', targetUserId: user.id, nowIso: ctx.nowIso(), summary: `Lien d'agenda supprimé : ${user.name}` });
    }
  });
  return { feed: null };
}

// ---- iCalendar text ---------------------------------------------------------------------------

const escText = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const stampUtc = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

/** RFC 5545 §3.1: lines of at most 75 octets, continued with CRLF + one space (never inside a UTF-8 character). */
export function foldLine(line) {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts = [];
  let start = 0, limit = 75;
  while (start < bytes.length) {
    let end = Math.min(start + limit, bytes.length);
    while (end < bytes.length && (bytes[end] & 0xC0) === 0x80) end--;        // do not cut a multi-byte character
    parts.push(bytes.subarray(start, end).toString('utf8'));
    start = end; limit = 74;                                                  // continuation lines start with a space
  }
  return parts.join('\r\n ');
}

const STATUS_WORD = { recup: 'Récup', conge: 'Congé', ferie: 'Férié' };

/**
 * The calendar text for a token, or throws 404 (unknown token, deactivated account: no hint about which).
 * @returns {{ text: string, userId: number }}
 */
export function renderFeed(db, cfg, ctx, token) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw notFound('Lien d\'agenda inconnu.');
  const feed = db.get('SELECT * FROM calendar_feeds WHERE token = ?', token);
  const user = feed && db.get('SELECT id, name, role, is_active FROM v_users WHERE id = ?', feed.user_id);
  if (!user || !user.is_active || user.role === 'coemployeur') throw notFound('Lien d\'agenda inconnu.');

  const today = ctx.today(), from = addDays(today, -FEED_DAYS_BACK), to = addDays(today, FEED_DAYS_AHEAD);
  const days = expandDays(loadFull(db, [user.id], from, to).get(user.id), from, to);
  const names = new Map(db.all('SELECT id, name FROM activities').map((a) => [a.id, a.name]));
  const places = new Map(db.all('SELECT id, name FROM locations').map((l) => [l.id, l.name]));
  const absences = new Map(db.all('SELECT id, name FROM absence_types').map((t) => [t.id, t.name]));
  const privateId = privateActivityId(db);
  const full = feed.detail === 'full';
  const now = stampUtc(ctx.nowMs());

  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//TimeGrid//Planning//FR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${escText(`TimeGrid — ${user.name}`)}`, `X-WR-TIMEZONE:${cfg.timeZone}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  for (const d of days) {
    for (const it of d.items) {
      if (it.status === 'cancelled') continue;
      const isPrivate = it.activityId === privateId;
      const away = ['conge', 'ferie', 'absence'].includes(it.status);
      const word = it.status === 'absence' ? (absences.get(it.absenceTypeId) ?? 'Absence') : STATUS_WORD[it.status];
      let summary;
      if (!full) summary = away ? (it.status === 'absence' ? 'Absent' : word) : 'Occupé';
      else if (isPrivate) summary = 'Privé';
      else summary = word ? `${word} · ${names.get(it.activityId) ?? ''}` : (names.get(it.activityId) ?? 'Créneau');
      out.push('BEGIN:VEVENT',
        `UID:tg-${user.id}-${it.kind === 'recurring' ? 'r' : 'p'}${it.eventId}-${d.date.replace(/-/g, '')}@timegrid`,
        `DTSTAMP:${now}`,
        `DTSTART:${stampUtc(zonedToEpoch(d.date, it.start, cfg.timeZone))}`,
        `DTEND:${stampUtc(zonedToEpoch(d.date, it.end, cfg.timeZone))}`,
        `SUMMARY:${escText(summary)}`,
        `TRANSP:${away || it.status === 'recup' ? 'TRANSPARENT' : 'OPAQUE'}`);
      if (full && !isPrivate && places.get(it.locationId)) out.push(`LOCATION:${escText(places.get(it.locationId))}`);
      if (full && it.comment) out.push(`DESCRIPTION:${escText(it.comment)}`);
      out.push('END:VEVENT');
    }
  }
  out.push('END:VCALENDAR');
  db.run('UPDATE calendar_feeds SET last_read_at = ? WHERE user_id = ?', ctx.nowIso(), user.id);
  return { text: out.map(foldLine).join('\r\n') + '\r\n', userId: user.id };
}

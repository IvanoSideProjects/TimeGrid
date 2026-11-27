// Administrator settings (table `settings`, one JSON value per key). The defaults live HERE, so a database
// that never saved a setting behaves exactly as documented, and a new setting needs no migration.
//
// Everything below can be changed from Administration → Règles, by a person following the admin manual:
// nothing here requires a developer (see docs/ROADMAP.md, "longévité").
import { logInfo } from '../db/changeset.js';
import { asObject, bool, oneOf } from '../lib/validate.js';
import { unprocessable } from '../lib/errors.js';
import { isTime } from '../lib/dates.js';

export const DEFAULTS = {
  // A7: a note is required on one-off changes (not on cancellations, congés / absences or « Privé » slots)
  noteRequired: false,
  // A8: planning alerts (warnings only, never a refusal). null = alert off.
  alerts: { overlap: true, restHours: 11, maxDayHours: 10, maxWeekHours: 48, lateAfter: '21:00' },
  // what people see of OTHER people's timetables when no group of theirs sets a level ('full' | 'busy' | 'none')
  visibilityDefault: 'full',
};

const KEYS = { noteRequired: 'note_required', alerts: 'alerts', visibilityDefault: 'visibility_default' };

export function getSettings(db) {
  const out = structuredClone(DEFAULTS);
  for (const row of db.all('SELECT key, value FROM settings')) {
    const name = Object.keys(KEYS).find((k) => KEYS[k] === row.key);
    if (!name) continue;
    try {
      const v = JSON.parse(row.value);
      out[name] = name === 'alerts' ? { ...DEFAULTS.alerts, ...v } : v;
    } catch { /* a damaged value falls back to the default */ }
  }
  return out;
}

const numOrNull = (v, field, min, max) => {
  if (v === null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
    throw unprocessable('INVALID_FIELD', `« ${field} » doit être un nombre entre ${min} et ${max}, ou vide pour désactiver l'alerte.`, { field });
  }
  return Math.round(v * 2) / 2;                                   // half hours are enough
};

export function updateSettings(db, ctx, actor, rawBody) {
  const body = asObject(rawBody);
  const cur = getSettings(db);
  const next = structuredClone(cur);
  const notes = [];
  if (body.noteRequired !== undefined) { next.noteRequired = bool(body.noteRequired, 'noteRequired'); notes.push(`note obligatoire : ${next.noteRequired ? 'oui' : 'non'}`); }
  if (body.visibilityDefault !== undefined) { next.visibilityDefault = oneOf(body.visibilityDefault, 'visibilityDefault', ['full', 'busy', 'none']); notes.push('visibilité par défaut'); }
  if (body.alerts !== undefined) {
    const a = asObject(body.alerts, 'champ alerts');
    if (a.overlap !== undefined) next.alerts.overlap = bool(a.overlap, 'alerts.overlap');
    if (a.restHours !== undefined) next.alerts.restHours = numOrNull(a.restHours, 'alerts.restHours', 1, 24);
    if (a.maxDayHours !== undefined) next.alerts.maxDayHours = numOrNull(a.maxDayHours, 'alerts.maxDayHours', 1, 24);
    if (a.maxWeekHours !== undefined) next.alerts.maxWeekHours = numOrNull(a.maxWeekHours, 'alerts.maxWeekHours', 1, 168);
    if (a.lateAfter !== undefined) {
      if (a.lateAfter !== null && !isTime(a.lateAfter)) throw unprocessable('INVALID_FIELD', '« alerts.lateAfter » doit être une heure HH:MM, ou vide.', { field: 'alerts.lateAfter' });
      next.alerts.lateAfter = a.lateAfter;
    }
    notes.push('alertes de planning');
  }
  if (!notes.length) return next;
  db.tx(() => {
    for (const [name, key] of Object.entries(KEYS)) {
      if (JSON.stringify(next[name]) === JSON.stringify(cur[name])) continue;
      db.run('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
        key, JSON.stringify(next[name]), ctx.nowIso());
    }
    logInfo(db, { actor, action: 'settings.update', nowIso: ctx.nowIso(), summary: `Règles modifiées : ${notes.join(', ')}` });
  });
  return getSettings(db);
}

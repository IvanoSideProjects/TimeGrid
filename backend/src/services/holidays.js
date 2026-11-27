// Administration of the jours fériés: the national calendar is computed (lib/holidays.js); an administrator
// only records the association's adjustments (extra days off, national holidays worked here).
// Logged for information in the journal (not undoable: simply change it back).
import { logInfo } from '../db/changeset.js';
import { frenchHolidays, holidaysBetween } from '../lib/holidays.js';
import { asObject, str, oneOf, date as vDate } from '../lib/validate.js';
import { notFound, unprocessable } from '../lib/errors.js';
import { formatFr } from '../lib/dates.js';

export function holidaysForYear(db, year) {
  if (!Number.isInteger(year) || year < 2000 || year > 2200) throw unprocessable('INVALID_FIELD', 'Année invalide.', { field: 'year' });
  const y = String(year);
  const adjust = new Map(db.all('SELECT date, name, kind FROM holidays WHERE date BETWEEN ? AND ?', `${y}-01-01`, `${y}-12-31`).map((r) => [r.date, r]));
  const national = frenchHolidays(year).map((h) => ({ date: h.date, name: h.name, worked: adjust.get(h.date)?.kind === 'removed' }));
  const extras = [...adjust.values()].filter((r) => r.kind === 'extra').map((r) => ({ date: r.date, name: r.name })).sort((a, b) => (a.date < b.date ? -1 : 1));
  return { year, national, extras };
}

/** Effective holidays in a range, for display (every role). */
export function holidaysInRange(db, from, to) {
  return [...holidaysBetween(db, from, to)].map(([date, h]) => ({ date, name: h.name, source: h.source }));
}

/**
 * PUT /api/admin/holidays/:date  { kind: 'extra', name }  -> an extra day off
 *                                { kind: 'removed' }      -> this national holiday is worked here
 */
export function setHoliday(db, ctx, actor, date, rawBody) {
  vDate(date, 'date');
  const body = asObject(rawBody);
  const kind = oneOf(body.kind, 'kind', ['extra', 'removed']);
  const national = frenchHolidays(Number(date.slice(0, 4))).find((h) => h.date === date);
  if (kind === 'removed' && !national) throw unprocessable('NOT_A_NATIONAL_HOLIDAY', 'Cette date n\'est pas un jour férié national.');
  if (kind === 'extra' && national) throw unprocessable('ALREADY_A_HOLIDAY', 'Cette date est déjà un jour férié national.');
  const name = kind === 'extra' ? str(body.name ?? '', 'name', { max: 80 }).trim() || 'Jour non travaillé' : '';
  return db.tx(() => {
    db.run(`INSERT INTO holidays (date, name, kind, created_at) VALUES (?, ?, ?, ?)
            ON CONFLICT (date) DO UPDATE SET name = excluded.name, kind = excluded.kind`, date, name, kind, ctx.nowIso());
    logInfo(db, { actor, action: 'holiday.set', nowIso: ctx.nowIso(),
      summary: kind === 'extra' ? `Jour non travaillé ajouté : ${formatFr(date)} (${name})` : `Jour férié travaillé : ${formatFr(date)} (${national.name})` });
    return holidaysForYear(db, Number(date.slice(0, 4)));
  });
}

export function deleteHoliday(db, ctx, actor, date) {
  vDate(date, 'date');
  const row = db.get('SELECT * FROM holidays WHERE date = ?', date);
  if (!row) throw notFound('Aucun réglage pour cette date.');
  return db.tx(() => {
    db.run('DELETE FROM holidays WHERE date = ?', date);
    logInfo(db, { actor, action: 'holiday.unset', nowIso: ctx.nowIso(),
      summary: row.kind === 'extra' ? `Jour non travaillé retiré : ${formatFr(date)} (${row.name})` : `Jour férié rétabli : ${formatFr(date)}` });
    return holidaysForYear(db, Number(date.slice(0, 4)));
  });
}

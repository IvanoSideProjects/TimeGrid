// Changing the past (decision 0003). A recurring slot or a period may reach days before today, but only after an
// explicit confirmation: the first call is answered 409 PAST_CONFIRM with what would change, the client shows it and
// sends the same request again with `confirmPast: true`. One-off entries were always editable in the past and are
// not concerned. Undo follows the same rule (history.js).
import { conflict } from '../lib/errors.js';
import { addDays, formatFr, weekday } from '../lib/dates.js';
import { rowToSlot, slotOccursOn, periodOn } from './occurrences.js';

/** Stands for "since always" (a slot with no start date): earlier than any real date. */
export const OPEN_START = '0001-01-01';

/** The earlier of two dates, ignoring nulls (null = nothing changed on that side). */
export const minDate = (...ds) => ds.filter(Boolean).sort()[0] ?? null;

/** First day whose coverage changes when an end date moves from `oldTo` to `newTo` (null = no end). */
export function endChangeStart(oldTo, newTo) {
  if ((oldTo ?? null) === (newTo ?? null)) return null;
  if (oldTo == null) return addDays(newTo, 1);
  if (newTo == null) return addDays(oldTo, 1);
  return addDays(oldTo < newTo ? oldTo : newTo, 1);
}

/** Truthy flag from a JSON body (true) or a query string ('1' / 'true'). */
export const confirmed = (v) => v === true || v === '1' || v === 'true';

/**
 * Refuses (409 PAST_CONFIRM) a change whose first affected day `earliest` is before today, unless confirmed.
 * details: { from, to, oneOffs } — the past days touched and how many stand-alone one-off entries already sit on them
 * (on the slot's weekday when `dayOfWeek` is given): they may now double the recurring hours, the person checks them.
 * One-offs that replace a slot follow it (followOverrides / repointOverrides) and are not counted.
 */
export function requirePastConfirm(db, { confirm, userId, earliest, today, dayOfWeek = null, what = 'Cette modification' }) {
  if (!earliest || earliest >= today || confirmed(confirm)) return;
  const to = addDays(today, -1);
  const oneOffs = db.all(
    `SELECT specific_date AS d FROM events WHERE user_id = ? AND mode = 'ponctual' AND status <> 'cancelled'
        AND replaces_event_id IS NULL AND specific_date BETWEEN ? AND ?`,
    userId, earliest, to).filter((r) => dayOfWeek == null || weekday(r.d) === dayOfWeek).length;
  const when = earliest === OPEN_START ? `jusqu'au ${formatFr(to)}`
    : earliest === to ? `le ${formatFr(to)}` : `du ${formatFr(earliest)} au ${formatFr(to)}`;
  throw conflict('PAST_CONFIRM',
    `${what} change des jours passés (${when}) : leurs heures et récapitulatifs seront recalculés.`
    + (oneOffs ? ` ${oneOffs} saisie${oneOffs > 1 ? 's' : ''} ponctuelle${oneOffs > 1 ? 's' : ''} existe${oneOffs > 1 ? 'nt' : ''} sur ces jours : vérifiez qu'elle${oneOffs > 1 ? 's' : ''} ne fasse${oneOffs > 1 ? 'nt' : ''} pas doublon.` : '')
    + ' Confirmer ?',
    { from: earliest === OPEN_START ? null : earliest, to, oneOffs });
}

/**
 * After the model of [from, to] changed (a period was created or its dates moved): each one-off entry of that range
 * that replaced a slot which is no longer the model that day follows the equivalent slot of the new model (same
 * co-employeur and times), or is detached and stays as a stand-alone entry. So a cancellation or a change made on the
 * usual timetable is not lost when a period takes over that day, and the other way round.
 */
export function repointOverrides(db, cs, userId, from, to) {
  const periods = db.all('SELECT id, date_from, date_to FROM periods WHERE user_id = ?', userId)
    .map((p) => ({ id: p.id, from: p.date_from, to: p.date_to }));
  const slots = db.all("SELECT * FROM events WHERE user_id = ? AND mode <> 'ponctual'", userId).map(rowToSlot);
  const byId = new Map(slots.map((s) => [s.id, s]));
  const overrides = db.all(
    "SELECT id, replaces_event_id, replaces_date FROM events WHERE user_id = ? AND mode = 'ponctual' AND replaces_event_id IS NOT NULL", userId);
  const taken = new Set(overrides.map((o) => `${o.replaces_event_id}|${o.replaces_date}`));
  for (const o of overrides) {
    if (o.replaces_date < from || o.replaces_date > to) continue;
    const pid = periodOn(periods, o.replaces_date)?.id ?? null;
    const base = byId.get(o.replaces_event_id);
    if (!base || ((base.periodId ?? null) === pid && slotOccursOn(base, o.replaces_date))) continue;
    const twin = slots.find((s) => (s.periodId ?? null) === pid && s.activityId === base.activityId && s.start === base.start
      && s.end === base.end && slotOccursOn(s, o.replaces_date) && !taken.has(`${s.id}|${o.replaces_date}`));
    taken.delete(`${o.replaces_event_id}|${o.replaces_date}`);
    if (twin) {
      taken.add(`${twin.id}|${o.replaces_date}`);
      cs.update('events', { id: o.id }, { replaces_event_id: twin.id });
    } else {
      cs.update('events', { id: o.id }, { replaces_event_id: null, replaces_date: null });
    }
  }
}

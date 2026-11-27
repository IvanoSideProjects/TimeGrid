// What a user's edit MEANS for the API, in one place — used by the modal and by drag & resize alike.
//
//   Mode Ponctuel   create                → POST ponctual
//                   edit a ponctual       → PUT in place
//                   edit a recurring slot → POST ponctual that `replaces` the slot for that date only
//   Hebdo / Bi-hebdo (template view)
//                   create / edit / delete → recurring slot from the effective date, `referenceDate` = day on screen
//   Anything that reaches a day before today is answered 409 PAST_CONFIRM once: withPastConfirm asks the person
//   and sends it again with confirmPast (decision 0003).

import { isoWeekOf, weekdayOf, mondayOf, addDays } from './util.js';
import { ApiError } from './ApiClient.js';
import { confirmDialog } from './Ui.js';

export const parityOf = (date) => (isoWeekOf(date).isoWeek % 2 === 1 ? 'odd' : 'even');

/** When would a recurring change made on the week showing `date` start? A past week: its Monday (with confirmation). */
export function effectiveFromFor(date, today) {
  const monday = mondayOf(date);
  if (addDays(monday, 6) < today) return monday;
  return monday <= today ? today : monday;
}

/**
 * Runs `call(extra)`; on 409 PAST_CONFIRM shows the server's message and, if the person confirms, runs
 * `call({ confirmPast: true })`. Resolves to null when the person declines (nothing was changed).
 */
export async function withPastConfirm(call, ask = confirmDialog) {
  try { return await call({}); } catch (e) {
    if (!(e instanceof ApiError && e.code === 'PAST_CONFIRM')) throw e;
    const ok = await ask({ title: 'Modifier des jours passés ?', message: e.message, confirmLabel: 'Modifier le passé', danger: true });
    return ok ? call({ confirmPast: true }) : null;
  }
}

/**
 * @param {object} c  { api, userId, selfId, appMode:'ponctual'|'weekly'|'biweekly', item?, date, parity, fields }
 * fields: { date?, start, end, activityId, locationId, comment, commentVisibility?, status?:'active'|'recup'|'conge'|'absence',
 *          absenceTypeId?, recurrence?:'weekly'|'biweekly', validFrom?, validTo? (recurring: sent only when given) }
 * c.periodId: the period whose timetable is being edited (template mode, week inside a period), else null
 * Recurring changes go through withPastConfirm: null = the person declined to change past days.
 */
export async function saveEvent(c) {
  const { api, item, appMode, date, fields: f } = c;
  const base = { activityId: f.activityId, locationId: f.locationId, start: f.start, end: f.end, comment: f.comment ?? '' };
  if (f.commentVisibility) base.commentVisibility = f.commentVisibility;
  const who = c.userId !== c.selfId ? { userId: c.userId } : {};

  if (appMode === 'ponctual') {
    const status = ['recup', 'conge', 'absence'].includes(f.status) ? f.status : 'active';
    const abs = status === 'absence' ? { absenceTypeId: f.absenceTypeId } : {};
    const day = f.date || date;
    if (!item) return api.post('/events', { ...who, ...base, mode: 'ponctual', date: day, status, ...abs });
    if (item.kind === 'ponctual') return api.put(`/events/${item.eventId}`, { ...base, date: day, status, ...abs });
    return api.post('/events', { ...who, ...base, mode: 'ponctual', date: day, status, ...abs, replaces: { eventId: item.eventId, date } });
  }

  // Template editing: the day clicked decides the weekday and the reference week.
  const dayOfWeek = f.dayOfWeek ?? weekdayOf(date);
  const recurrence = f.recurrence || (appMode === 'weekly' ? 'weekly' : 'biweekly');
  const dates = { ...(f.validFrom !== undefined ? { validFrom: f.validFrom } : {}), ...(f.validTo !== undefined ? { validTo: f.validTo } : {}) };
  if (!item) {
    const mode = recurrence === 'weekly' ? 'weekly' : `biweekly_${c.parity}`;
    const body = { ...who, ...base, mode, dayOfWeek, referenceDate: date, ...dates, ...(c.periodId ? { periodId: c.periodId } : {}) };
    return withPastConfirm((x) => api.post('/events', { ...body, ...x }), c.askPast);
  }
  let mode;
  if (recurrence === 'weekly') mode = 'weekly';
  else mode = item.mode === 'weekly' ? `biweekly_${c.parity}` : item.editMode;
  return withPastConfirm((x) => api.put(`/events/${item.eventId}`, { ...base, mode, dayOfWeek, referenceDate: date, ...dates, ...x }), c.askPast);
}

export async function deleteEvent(c) {
  const { api, item, appMode, date } = c;
  if (appMode === 'ponctual' && item.kind === 'recurring') {
    // "Supprimer ce jour-là" = a cancelled ponctual that replaces the slot (the model hours are kept, the worked ones drop)
    const who = c.userId !== c.selfId ? { userId: c.userId } : {};
    return api.post('/events', { ...who, mode: 'ponctual', date, status: 'cancelled', activityId: item.activityId, locationId: item.locationId, start: item.start, end: item.end, comment: '', replaces: { eventId: item.eventId, date } });
  }
  if (item.kind === 'ponctual') return api.del(`/events/${item.eventId}`);
  return withPastConfirm((x) => api.del(`/events/${item.eventId}`, { referenceDate: date, ...(x.confirmPast ? { confirmPast: '1' } : {}) }), c.askPast);
}

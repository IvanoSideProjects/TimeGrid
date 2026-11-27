// THE one place that decides what happens on which day. Pure functions: rows in, days out, no database,
// no HTTP. The timetable, the month view, the global view, the recap and the co-employeur ledger all call
// this, so they cannot disagree with each other.
//
// Vocabulary
//   slot       a recurring template row   (mode weekly | biweekly_odd | biweekly_even)
//   ponctual   a one-date row             (a change, an extra shift, a cancellation, a "récup")
//   baseline   what the templates say should happen that day
//   worked     what counts as time actually worked that day
//
// Rules (identical to the prototype, now strict):
//   * a slot happens on a date if the weekday matches, the date is inside [valid_from, valid_to], and, for a
//     bi-weekly slot, the date's week is an even number of weeks away from the slot's anchor week;
//   * a ponctual that "replaces" a slot on a date makes the slot disappear that day;
//   * counted = unreplaced slots + ponctuals with status 'active' or 'conge', + 'absence' when its type is counted.
//     'cancelled' (nobody is working) and 'recup' (compensated time off) are NOT counted; a 'recup' is still
//     displayed, a 'cancelled' one is not. 'conge' (paid leave) is displayed AND counted.
//   * « Privé » slots (input.privateId) are never counted and are not part of the model (baseline) either.
//   * on a holiday (lib/holidays.js) every unreplaced slot gets status 'ferie': displayed, counted, not worked.
//     One-off entries keep their own status (an extra shift on a holiday is real work).
//   * periods (input.periods): on a date inside one of the person's periods, the slots of THAT period are the
//     model; outside every period, the usual slots (periodId null) are.
import { dateRange, weekday, cycleOccurs, isoWeek, isoParity, mondayOf, addDays, isCycleBreak, durationMinutes } from '../lib/dates.js';

/** Statuses whose hours count in the recap ('ferie' only exists on computed items, never in the database). */
export const COUNTED_STATUSES = new Set(['active', 'conge', 'ferie']);

/** Does an item with this status count? 'absence' depends on its type (counted unless the type says otherwise). */
export function isCounted(status, absenceTypeId, absenceTypes) {
  if (status === 'absence') return absenceTypes?.get(absenceTypeId)?.counted ?? true;
  return COUNTED_STATUSES.has(status);
}

/** The period in force on a date, or null (periods of one person never overlap: the database refuses it). */
export const periodOn = (periods, date) => (periods ?? []).find((p) => p.from <= date && date <= p.to) ?? null;

export const rowToSlot = (r) => ({
  id: r.id, userId: r.user_id, activityId: r.activity_id, locationId: r.location_id,
  mode: r.mode, dayOfWeek: r.day_of_week, start: r.start_time, end: r.end_time,
  anchor: r.cycle_anchor ?? null, validFrom: r.valid_from ?? null, validTo: r.valid_to ?? null,
  comment: r.comment ?? '', commentVisibility: r.comment_visibility ?? 'private', periodId: r.period_id ?? null,
});

export const rowToPonctual = (r) => ({
  id: r.id, userId: r.user_id, activityId: r.activity_id, locationId: r.location_id,
  date: r.specific_date, start: r.start_time, end: r.end_time, status: r.status ?? 'active', comment: r.comment ?? '',
  replacesId: r.replaces_event_id ?? null, replacesDate: r.replaces_date ?? null,
  absenceTypeId: r.absence_type_id ?? null, commentVisibility: r.comment_visibility ?? 'private', swapDate: r.swap_date ?? null,
});

/** Does this recurring slot happen on this date? */
export function slotOccursOn(slot, date) {
  if (weekday(date) !== slot.dayOfWeek) return false;
  if (slot.validFrom && date < slot.validFrom) return false;
  if (slot.validTo && date > slot.validTo) return false;
  if (slot.mode === 'weekly') return true;
  return slot.anchor ? cycleOccurs(slot.anchor, date) : false;
}

export const replacedKey = (slotId, date) => `${slotId}|${date}`;

/**
 * @param input   { slots: Slot[], ponctuals: Ponctual[], holidays?: Map<date, {name, source}> }
 * @param opts    { view: 'actual' | 'template' }  'template' = only the recurring slots, as if nothing had been changed
 * @returns       Day[]  { date, weekday, isoYear, isoWeek, parity, holiday, baseline: Slot[], items: Item[], baselineMinutes, workedMinutes }
 *                workedMinutes = counted minutes (worked + congé + férié), the figure the recap compares to the model.
 */
export function expandDays(input, from, to, { view = 'actual' } = {}) {
  const { slots, ponctuals } = input;
  const holidays = input.holidays ?? new Map();
  const { periods = [], absenceTypes = new Map(), privateId = null } = input;
  const replaced = new Set(
    ponctuals.filter((p) => p.replacesId != null).map((p) => replacedKey(p.replacesId, p.replacesDate)));

  const slotsByDow = new Map();
  for (const s of slots) {
    if (!slotsByDow.has(s.dayOfWeek)) slotsByDow.set(s.dayOfWeek, []);
    slotsByDow.get(s.dayOfWeek).push(s);
  }
  const slotsById = new Map(slots.map((s) => [s.id, s]));
  const ponctualsByDate = new Map();
  for (const p of ponctuals) {
    if (!ponctualsByDate.has(p.date)) ponctualsByDate.set(p.date, []);
    ponctualsByDate.get(p.date).push(p);
  }

  return dateRange(from, to).map((date) => {
    const iso = isoWeek(date);
    const parity = isoParity(date);
    const period = periodOn(periods, date);
    const baseline = (slotsByDow.get(weekday(date)) ?? [])
      .filter((s) => (s.periodId ?? null) === (period?.id ?? null) && slotOccursOn(s, date));
    const holiday = holidays.get(date) ?? null;
    const items = [];

    for (const s of baseline) {
      const isReplaced = view === 'actual' && replaced.has(replacedKey(s.id, date));
      if (isReplaced) continue;
      const isPrivate = s.activityId === privateId;
      const status = holiday && view === 'actual' && !isPrivate ? 'ferie' : 'active';
      items.push({
        kind: 'recurring', eventId: s.id, mode: s.mode,
        editMode: s.mode === 'weekly' ? 'weekly' : `biweekly_${parity}`,   // the label as the calendar shows it on THIS week
        activityId: s.activityId, locationId: s.locationId, start: s.start, end: s.end,
        status, counted: !isPrivate, comment: s.comment, commentVisibility: s.commentVisibility, validFrom: s.validFrom, validTo: s.validTo,
        periodId: s.periodId ?? null, absenceTypeId: null, swapDate: null,
        replaces: null, replacedSlot: null,
      });
    }

    if (view === 'actual') {
      for (const p of ponctualsByDate.get(date) ?? []) {
        const base = p.replacesId != null ? slotsById.get(p.replacesId) : null;
        items.push({
          kind: 'ponctual', eventId: p.id, mode: 'ponctual', editMode: 'ponctual',
          activityId: p.activityId, locationId: p.locationId, start: p.start, end: p.end,
          status: p.status, counted: p.activityId !== privateId && isCounted(p.status, p.absenceTypeId, absenceTypes),
          comment: p.comment, commentVisibility: p.commentVisibility, validFrom: null, validTo: null,
          periodId: null, absenceTypeId: p.absenceTypeId, swapDate: p.swapDate,
          replaces: p.replacesId != null ? { eventId: p.replacesId, date: p.replacesDate } : null,
          replacedSlot: base && slotOccursOn(base, p.replacesDate)
            ? { eventId: base.id, start: base.start, end: base.end, activityId: base.activityId, locationId: base.locationId }
            : null,
        });
      }
    }

    items.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.end < b.end ? -1 : a.end > b.end ? 1 : a.eventId - b.eventId));
    for (const it of items) it.minutes = durationMinutes(it.start, it.end);

    const baselineMinutes = baseline.reduce((t, s) => t + (s.activityId === privateId ? 0 : durationMinutes(s.start, s.end)), 0);
    const workedMinutes = items.reduce((t, it) => t + (it.counted ? it.minutes : 0), 0);
    return { date, weekday: weekday(date), isoYear: iso.year, isoWeek: iso.week, parity, holiday: holiday ? { name: holiday.name, source: holiday.source } : null,
             periodId: period?.id ?? null, baseline, items, baselineMinutes, workedMinutes, privateId };
  });
}

/** One entry per week touched by the range, so the UI can label columns and flag the 53 -> 1 swap. */
export function describeWeeks(from, to) {
  const out = [];
  for (let monday = mondayOf(from); monday <= to; monday = addDays(monday, 7)) {
    const iso = isoWeek(monday);
    out.push({
      start: monday, end: addDays(monday, 6), isoYear: iso.year, isoWeek: iso.week, parity: isoParity(monday),
      // true when this week has the same ISO parity as the previous one: the two kinds of weeks swap names here
      cycleSwap: isCycleBreak(monday),
    });
  }
  return out;
}

/** Per-activity baseline / counted minutes over a set of days (the recap's arithmetic).
 *  congeMinutes / ferieMinutes / absenceMinutes are the parts of workedMinutes that were leave / public holiday /
 *  counted absence. recupMinutes is shown but NOT part of workedMinutes (récup hours are not counted).
 *  « Privé » never appears (not part of the model, never counted). */
export function sumByActivity(days) {
  const acc = new Map();
  const bucket = (id) => { let b = acc.get(id); if (!b) { b = { activityId: id, baselineMinutes: 0, workedMinutes: 0, congeMinutes: 0, ferieMinutes: 0, absenceMinutes: 0, recupMinutes: 0 }; acc.set(id, b); } return b; };
  for (const d of days) {
    for (const s of d.baseline) if (s.activityId !== d.privateId) bucket(s.activityId).baselineMinutes += durationMinutes(s.start, s.end);
    for (const it of d.items) {
      if (it.status === 'recup' && it.activityId !== d.privateId) bucket(it.activityId).recupMinutes += it.minutes;
      if (!it.counted) continue;
      const b = bucket(it.activityId);
      b.workedMinutes += it.minutes;
      if (it.status === 'conge') b.congeMinutes += it.minutes;
      if (it.status === 'ferie') b.ferieMinutes += it.minutes;
      if (it.status === 'absence') b.absenceMinutes += it.minutes;
    }
  }
  return acc;
}

/** Same totals for a whole set of days, all employers together. */
export function sumDays(days) {
  const t = { baselineMinutes: 0, workedMinutes: 0, congeMinutes: 0, ferieMinutes: 0, absenceMinutes: 0, recupMinutes: 0 };
  for (const b of sumByActivity(days).values()) for (const k of Object.keys(t)) t[k] += b[k];
  return t;
}

/** Minutes really WORKED per place (status 'active' only: no congé, férié, absence, récup, nor « Privé »). */
export function sumByLocation(days, activityId = null) {
  const acc = new Map();
  for (const d of days) {
    for (const it of d.items) {
      if (it.status !== 'active' || !it.counted) continue;
      if (activityId != null && it.activityId !== activityId) continue;
      acc.set(it.locationId, (acc.get(it.locationId) ?? 0) + it.minutes);
    }
  }
  return acc;
}

// Reading timetables: load rows, run them through the occurrence engine, shape the response.
//
// What each viewer receives is decided item by item by visibility.js (shapeItem): full detail, « Privé »,
// « Indisponible » or nothing, notes included only for those they are opened to. Masking happens HERE, on the
// server: hidden details never reach the browser.
import { addDays, mondayOf, dayNumber } from '../lib/dates.js';
import { unprocessable } from '../lib/errors.js';
import { holidaysBetween } from '../lib/holidays.js';
import { expandDays, describeWeeks, rowToSlot, rowToPonctual } from './occurrences.js';
import { listEmployeesFor, requireVisibleEmployee, viewerContext, shapeItem, privateActivityId } from './visibility.js';

export const MAX_SCHEDULE_DAYS = 70;      // two months of a month grid, with margin

export function checkRange(from, to, maxDays = MAX_SCHEDULE_DAYS) {
  if (to < from) throw unprocessable('INVALID_RANGE', 'La date de fin précède la date de début.');
  if (dayNumber(to) - dayNumber(from) + 1 > maxDays) throw unprocessable('RANGE_TOO_LARGE', `La période demandée dépasse ${maxDays} jours.`);
}

const marks = (n) => Array.from({ length: n }, () => '?').join(', ');

/** The absence types as the occurrence engine needs them: id -> { counted }. */
export function absenceTypesMap(db) {
  return new Map(db.all('SELECT id, counted FROM absence_types').map((t) => [t.id, { counted: !!t.counted }]));
}

/** Rows of these employees over the range, ready for expandDays (holidays, periods, absence types, « Privé » included). */
export function loadFull(db, userIds, from, to) {
  const holidays = holidaysBetween(db, from, to);
  const absenceTypes = absenceTypesMap(db);
  const privateId = privateActivityId(db);
  const out = new Map(userIds.map((id) => [id, { slots: [], ponctuals: [], periods: [], holidays, absenceTypes, privateId }]));
  if (userIds.length === 0) return out;
  const slotRows = db.all(
    `SELECT * FROM events
      WHERE user_id IN (${marks(userIds.length)}) AND mode <> 'ponctual'
        AND (valid_to IS NULL OR valid_to >= ?) AND (valid_from IS NULL OR valid_from <= ?)`, ...userIds, from, to);
  const ponctualRows = db.all(
    `SELECT * FROM events
      WHERE user_id IN (${marks(userIds.length)}) AND mode = 'ponctual'
        AND (specific_date BETWEEN ? AND ? OR replaces_date BETWEEN ? AND ?)`, ...userIds, from, to, from, to);
  const periodRows = db.all(
    `SELECT id, user_id, name, date_from, date_to FROM periods
      WHERE user_id IN (${marks(userIds.length)}) AND date_to >= ? AND date_from <= ? ORDER BY date_from`, ...userIds, from, to);
  for (const r of slotRows) out.get(r.user_id).slots.push(rowToSlot(r));
  for (const r of ponctualRows) out.get(r.user_id).ponctuals.push(rowToPonctual(r));
  for (const r of periodRows) out.get(r.user_id).periods.push({ id: r.id, name: r.name, from: r.date_from, to: r.date_to });
  return out;
}

// ---- DTOs -------------------------------------------------------------------------------------

const itemDto = (it) => ({
  eventId: it.eventId, kind: it.kind, mode: it.mode, editMode: it.editMode,
  activityId: it.activityId, locationId: it.locationId, start: it.start, end: it.end, minutes: it.minutes,
  status: it.status, counted: it.counted, comment: it.comment, commentVisibility: it.commentVisibility,
  absenceTypeId: it.absenceTypeId ?? null, absenceHidden: it.absenceHidden ?? false, swapDate: it.swapDate ?? null,
  periodId: it.periodId ?? null, masked: it.masked ?? null,
  validFrom: it.validFrom, validTo: it.validTo, replaces: it.replaces, replacedSlot: it.masked ? null : it.replacedSlot,
});

const dayDto = (vctx, ownerId) => (d) => {
  const items = [];
  for (const it of d.items) { const shaped = shapeItem(it, vctx, ownerId); if (shaped) items.push(itemDto(shaped)); }
  const detail = vctx.viewer.role === 'admin' || vctx.viewer.id === ownerId || vctx.level === 'full';
  return {
    date: d.date, weekday: d.weekday, isoYear: d.isoYear, isoWeek: d.isoWeek, parity: d.parity, holiday: d.holiday,
    periodId: detail ? d.periodId : null, baselineMinutes: detail ? d.baselineMinutes : null, workedMinutes: detail ? d.workedMinutes : null, items,
  };
};

/** One employee, one date range. `view` = 'actual' (default) or 'template' (recurring slots only). */
export function scheduleFor(db, viewer, targetId, from, to, view = 'actual') {
  checkRange(from, to);
  const vctx = viewerContext(db, viewer);
  const target = requireVisibleEmployee(db, viewer, targetId, vctx);
  const data = loadFull(db, [target.id], from, to).get(target.id);
  const days = expandDays(data, from, to, { view });
  return {
    user: { id: target.id, name: target.name, color: target.color },
    range: { from, to },
    weeks: describeWeeks(from, to),
    // period names are timetable detail: only for those who see it in full
    periods: viewer.role === 'admin' || viewer.id === target.id || vctx.level === 'full' ? data.periods : [],
    days: days.map(dayDto(vctx, target.id)),
  };
}

/** Everybody this viewer may see, one week ("Vue Globale"). */
export function globalFor(db, viewer, date) {
  const from = mondayOf(date), to = addDays(from, 6);
  const vctx = viewerContext(db, viewer);
  const employees = listEmployeesFor(db, vctx);
  const data = loadFull(db, employees.map((e) => e.id), from, to);
  return {
    week: describeWeeks(from, to)[0],
    employees: employees.map((e) => ({
      id: e.id, name: e.name, color: e.color,
      days: expandDays(data.get(e.id), from, to).map(dayDto(vctx, e.id)),
    })),
  };
}

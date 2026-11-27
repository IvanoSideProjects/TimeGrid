// "Rapport récapitulatif": hours expected (baseline) vs hours counted, per co-employeur, over a period.
// delta = counted - baseline: positive = excédent, negative = déficit. Counted = worked + congés + fériés + counted
// absences (see occurrences.js); congeMinutes / ferieMinutes / absenceMinutes say how much of it was not worked.
// recupMinutes (récupération) is displayed next to them but is NOT counted.
// `locations` = the hours really worked per place (« Télétravail : 6 h »).
// All values are integer minutes, so no floating-point drift; the UI formats them.
import { expandDays, sumByActivity, sumDays, sumByLocation } from './occurrences.js';
import { loadFull, checkRange } from './schedule.js';
import { listVisibleEmployees, listEmployeesOfActivity, requireRecapOf } from './visibility.js';

export const MAX_RECAP_DAYS = 800;

const balanceOf = (delta) => (delta > 0 ? 'excedent' : delta < 0 ? 'deficit' : 'equilibre');
const KEYS = ['baselineMinutes', 'workedMinutes', 'congeMinutes', 'ferieMinutes', 'absenceMinutes', 'recupMinutes'];
const zero = Object.fromEntries(KEYS.map((k) => [k, 0]));
const pick = (s) => Object.fromEntries(KEYS.map((k) => [k, s[k] ?? 0]));

function totalsOf(rows) {
  const t = Object.fromEntries(KEYS.map((k) => [k, rows.reduce((sum, r) => sum + (r[k] ?? 0), 0)]));
  const deltaMinutes = t.workedMinutes - t.baselineMinutes;
  return { ...t, deltaMinutes, balance: balanceOf(deltaMinutes) };
}

function locationRows(db, sums) {
  return db.all('SELECT id, name, color FROM locations ORDER BY id')
    .filter((l) => sums.get(l.id))
    .map((l) => ({ locationId: l.id, name: l.name, color: l.color, minutes: sums.get(l.id) }));
}

/** One employee: a row per co-employeur of his list (+ archived ones that still have hours in the period). */
export function recapForEmployee(db, viewer, targetId, from, to) {
  checkRange(from, to, MAX_RECAP_DAYS);
  const target = requireRecapOf(db, viewer, targetId);
  const data = loadFull(db, [target.id], from, to).get(target.id);
  const days = expandDays(data, from, to);
  const sums = sumByActivity(days);

  const list = db.all(
    `SELECT ua.activity_id AS activityId, a.name, a.color, ua.is_active AS isActive
       FROM user_activities ua JOIN activities a ON a.id = ua.activity_id
      WHERE ua.user_id = ? AND a.is_private = 0 ORDER BY ua.sort_order, a.name COLLATE NOCASE`, target.id);
  const rows = [];
  for (const l of list) {
    const s = sums.get(l.activityId) ?? zero;
    if (!l.isActive && KEYS.every((k) => !s[k])) continue;
    rows.push({ activityId: l.activityId, name: l.name, color: l.color, isActive: !!l.isActive, ...pick(s), deltaMinutes: s.workedMinutes - s.baselineMinutes });
  }
  return { user: { id: target.id, name: target.name }, period: { from, to }, rows, totals: totalsOf(rows), locations: locationRows(db, sumByLocation(days)) };
}

/** Admin: every employee's totals. User: himself. */
export function recapOverview(db, viewer, from, to) {
  checkRange(from, to, MAX_RECAP_DAYS);
  const all = listVisibleEmployees(db);
  const employees = viewer.role === 'admin' ? all : all.filter((e) => e.id === viewer.id);
  const data = loadFull(db, employees.map((e) => e.id), from, to);
  const rows = employees.map((e) => {
    const t = sumDays(expandDays(data.get(e.id), from, to));
    return { userId: e.id, name: e.name, color: e.color, ...t, deltaMinutes: t.workedMinutes - t.baselineMinutes };
  });
  return { period: { from, to }, rows, totals: totalsOf(rows) };
}

/** Co-employeur: for each employee of its structure, the hours planned vs counted FOR ITS OWN ACTIVITY. */
export function recapForCoemployeur(db, viewer, from, to) {
  checkRange(from, to, MAX_RECAP_DAYS);
  const employees = listEmployeesOfActivity(db, viewer.activityId);
  const data = loadFull(db, employees.map((e) => e.id), from, to);
  const places = new Map();
  const rows = employees.map((e) => {
    const days = expandDays(data.get(e.id), from, to);
    const s = sumByActivity(days).get(viewer.activityId) ?? zero;
    for (const [id, m] of sumByLocation(days, viewer.activityId)) places.set(id, (places.get(id) ?? 0) + m);
    return { userId: e.id, name: e.name, color: e.color, ...pick(s), deltaMinutes: s.workedMinutes - s.baselineMinutes };
  });
  return { activity: { id: viewer.activityId, name: viewer.name }, period: { from, to }, rows, totals: totalsOf(rows), locations: locationRows(db, places) };
}

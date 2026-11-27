// Who may see whom, and who may change what. The ONLY place these rules live.
//
// Reading (v1.3, set by groups — Administration → Groupes / Règles):
//   * Each account gets a LEVEL for other people's timetables: the most open level among the groups it belongs to
//     that set one, else the default (settings.visibilityDefault, 'full' out of the box):
//        'full'  employer, place, times, status      'busy'  times only (« Indisponible »)      'none'  nothing
//   * Always full detail: administrators, the person himself, and a co-employeur for ITS OWN employer's slots.
//   * « Privé » slots: everybody but the person (administrators included) sees « Privé » and the times only.
//   * An absence whose type hides its detail (Maladie…) shows as « Absent » to everybody but the person and admins.
//   * Notes (comments): the person and administrators, plus whoever the note was opened to: 'team' (everybody who
//     sees the slot in detail) or 'group:<id>' (members of that group).
//   * Recaps of OTHER employees remain for admins (all) and co-employeurs (their own employer's hours).
// Writing:
//   user         his own timetable              admin   everybody's, except other people's « Privé » slots
//   coemployeur  nothing (read-only account)
import { forbidden, notFound } from '../lib/errors.js';
import { getSettings } from './settings.js';

const OPENNESS = { none: 0, busy: 1, full: 2 };

export const privateActivityId = (db) => db.get('SELECT id FROM activities WHERE is_private = 1')?.id ?? null;

/** Detail fields hidden on another person's private slot (including for administrators). */
export const privateSlotDetails = () => ({ locationId: null, status: 'active', absenceTypeId: null, comment: '', commentVisibility: 'private' });

/** Everything needed to shape data for one viewer, computed once per request. */
export function viewerContext(db, viewer) {
  const groupRows = viewer.id != null
    ? db.all('SELECT g.id, g.schedule_level AS level FROM group_members m JOIN groups g ON g.id = m.group_id WHERE m.user_id = ?', viewer.id)
    : [];
  let level;
  if (viewer.role === 'admin') level = 'full';
  else {
    const levels = groupRows.map((g) => g.level).filter(Boolean);
    level = levels.length ? levels.reduce((a, b) => (OPENNESS[b] > OPENNESS[a] ? b : a)) : getSettings(db).visibilityDefault;
  }
  const absenceTypes = new Map(db.all('SELECT id, show_detail FROM absence_types').map((t) => [t.id, { showDetail: !!t.show_detail }]));
  return { viewer, level, groupIds: new Set(groupRows.map((g) => g.id)), privateId: privateActivityId(db), absenceTypes };
}

/** Every active employee with a timetable (same list for every role). Internal use: admin views, exports. */
export function listVisibleEmployees(db) {
  return db.all(
    `SELECT id, name, color, role FROM v_users
      WHERE is_active = 1 AND role <> 'coemployeur' ORDER BY name COLLATE NOCASE, id`);
}

/** Employees whose list holds an employer (a co-employeur's recap). */
export function listEmployeesOfActivity(db, activityId) {
  return db.all(
    `SELECT v.id, v.name, v.color, v.role
       FROM v_users v
       JOIN user_activities ua ON ua.user_id = v.id AND ua.activity_id = ? AND ua.is_active = 1
      WHERE v.is_active = 1 AND v.role <> 'coemployeur'
      ORDER BY v.name COLLATE NOCASE, v.id`, activityId);
}

/** The employees this viewer may look at (the whole team, unless his level is 'none'). */
export function listEmployeesFor(db, vctx) {
  const all = listVisibleEmployees(db);
  if (vctx.level !== 'none') return all;
  const { viewer } = vctx;
  if (viewer.role === 'coemployeur') {
    const mine = new Set(listEmployeesOfActivity(db, viewer.activityId).map((e) => e.id));
    return all.filter((e) => mine.has(e.id));
  }
  return all.filter((e) => e.id === viewer.id);
}

/** Returns the target's row, or throws 404. A deactivated employee is visible to admins (and himself) only. */
export function requireVisibleEmployee(db, viewer, targetId, vctx = null) {
  const target = db.get('SELECT id, name, color, role, is_active FROM v_users WHERE id = ?', targetId);
  if (!target || target.role === 'coemployeur') throw notFound('Employé introuvable.');
  if (!target.is_active && viewer.role !== 'admin' && target.id !== viewer.id) throw notFound('Employé introuvable.');
  if (vctx && vctx.level === 'none' && viewer.role !== 'admin' && target.id !== viewer.id
      && !listEmployeesFor(db, vctx).some((e) => e.id === target.id)) {
    throw notFound('Employé introuvable.');
  }
  return target;
}

/** Recap of one employee: himself, or anybody for an admin. Co-employeurs use their own ledger. */
export function requireRecapOf(db, viewer, targetId) {
  const target = requireVisibleEmployee(db, viewer, targetId);
  if (viewer.role === 'admin' || target.id === viewer.id) return target;
  throw forbidden('Vous ne pouvez consulter que votre propre récapitulatif.');
}

/** May this viewer read a note with this visibility, on this person's timetable? */
export function canReadNote(vctx, ownerId, visibility) {
  const { viewer } = vctx;
  if (viewer.role === 'admin' || viewer.id === ownerId) return true;
  if (visibility === 'team') return true;
  if (typeof visibility === 'string' && visibility.startsWith('group:')) return vctx.groupIds.has(Number(visibility.slice(6)));
  return false;
}

/**
 * One timetable item as THIS viewer may see it, or null when it must not be sent at all.
 * Masked items keep their times (and minutes) and carry `masked`: 'private' | 'busy'; everything else is removed
 * here, on the server, so it never reaches the browser.
 */
export function shapeItem(it, vctx, ownerId) {
  const { viewer } = vctx;
  const own = viewer.id === ownerId;
  const isPrivate = it.activityId === vctx.privateId;
  const base = { ...it };

  if (isPrivate && !own) {
    if (it.status === 'cancelled') return null;
    return { ...base, activityId: vctx.privateId, ...privateSlotDetails(), masked: 'private' };
  }
  const fullDetail = own || viewer.role === 'admin'
    || (viewer.role === 'coemployeur' && it.activityId === viewer.activityId)
    || vctx.level === 'full';
  if (!fullDetail) {
    if (vctx.level === 'none' || it.status === 'cancelled') return null;
    return { ...base, activityId: null, locationId: null, status: 'active', absenceTypeId: null, comment: '', commentVisibility: 'private', masked: 'busy', swapDate: null };
  }
  if (!canReadNote(vctx, ownerId, it.commentVisibility)) base.comment = '';
  if (it.status === 'absence' && !own && viewer.role !== 'admin' && vctx.absenceTypes.get(it.absenceTypeId)?.showDetail === false) {
    base.absenceTypeId = null;
    base.absenceHidden = true;
  }
  return base;
}

/** Employees a viewer may MODIFY: himself, or anybody for an admin. Co-employeurs modify nothing. */
export function requireEditableEmployee(db, viewer, targetId) {
  if (viewer.role === 'coemployeur') throw forbidden('Un compte co-employeur est en lecture seule.');
  const target = db.get('SELECT id, name, color, role, is_active FROM v_users WHERE id = ?', targetId);
  if (!target || target.role === 'coemployeur') throw notFound('Employé introuvable.');
  if (viewer.role !== 'admin' && target.id !== viewer.id) throw forbidden('Vous ne pouvez modifier que votre propre planning.');
  if (!target.is_active) throw forbidden('Ce compte est désactivé.');
  return target;
}

/** « Privé » slots are changed by the person concerned only (administrators included in the refusal). */
export function assertMayTouchPrivate(db, actor, ownerId, ...activityIds) {
  if (actor.id === ownerId) return;
  const pid = privateActivityId(db);
  if (pid != null && activityIds.some((a) => a === pid)) {
    throw forbidden('Un créneau « Privé » ne peut être créé ou modifié que par la personne concernée.', 'PRIVATE_SLOT');
  }
}

// The history ("journal") and the undo.
//
// Reading the journal: an employee sees what touched his own timetable / list, an administrator sees everything.
// Undoing an action = replaying, newest first, the inverse of each row change it made, inside one transaction:
//   insert -> delete    update -> restore the previous values    delete -> insert the row back (same id)
// Safety rule: an action can only be undone while every row it touched is STILL exactly as the action left it.
// If something newer changed one of those rows, the undo is refused and the response names the newer actions,
// which have to be undone first (like peeling layers). So an undo can never silently destroy later work.
// The undo is journalled too (action 'revert'), is itself not undoable, and an action can be undone once.
import { ChangeSet, JOURNALLED_TABLES } from '../db/changeset.js';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.js';
import { privateActivityId, privateSlotDetails } from './visibility.js';
import { requirePastConfirm, endChangeStart, minDate, OPEN_START } from './past.js';

// Inspect journal snapshots, not current events: deleted slots and undo entries need the same protection.
function hasHiddenPrivate(db, viewer, row, privateId) {
  if (privateId == null) return false;
  return db.all("SELECT before_json, after_json FROM audit_changes WHERE audit_id = ? AND table_name = 'events'", row.id)
    .some((c) => [c.before_json, c.after_json].some((json) => {
      const snapshot = json && JSON.parse(json);
      return snapshot && snapshot.activity_id === privateId && snapshot.user_id !== viewer.id;
    }));
}

function shapeSnapshot(snapshot, table, viewer, privateId) {
  if (!snapshot || table !== 'events' || privateId == null
      || snapshot.activity_id !== privateId || snapshot.user_id === viewer.id) return snapshot;
  if (snapshot.status === 'cancelled') return null;
  const hidden = privateSlotDetails();
  return { ...snapshot, location_id: hidden.locationId, status: hidden.status,
    absence_type_id: hidden.absenceTypeId, comment: hidden.comment, comment_visibility: hidden.commentVisibility };
}

export function describeEntry(row, viewer, extra = {}) {
  const canAct = row.revertible && !extra.revertedBy && (viewer.role === 'admin' || (viewer.role === 'user' && row.actor_user_id === viewer.id));
  return {
    id: row.id, at: row.at,
    actor: { id: row.actor_user_id, name: row.actor_name },
    action: row.action, targetUserId: row.target_user_id, summary: extra.hiddenPrivate ? 'Modification de créneaux « Privé ».' : row.summary,
    revertible: !!row.revertible, revertedBy: extra.revertedBy ?? null, reverts: row.reverts_id ?? null,
    canRevert: !!canAct,
  };
}

export function listHistory(db, viewer, { userId, before, limit = 50 } = {}) {
  if (viewer.role === 'coemployeur') throw forbidden('Le journal n\'est pas accessible à ce type de compte.');
  const where = [], params = [];
  if (viewer.role === 'user') { where.push('target_user_id = ?'); params.push(viewer.id); }
  else if (userId != null) { where.push('target_user_id = ?'); params.push(userId); }
  if (before != null) { where.push('id < ?'); params.push(before); }
  const rows = db.all(
    `SELECT l.*, (SELECT r.id FROM audit_log r WHERE r.reverts_id = l.id) AS reverted_by
       FROM audit_log l ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY l.id DESC LIMIT ?`, ...params, Math.min(Math.max(limit, 1), 200));
  const privateId = privateActivityId(db);
  return rows.map((r) => describeEntry(r, viewer, { revertedBy: r.reverted_by, hiddenPrivate: hasHiddenPrivate(db, viewer, r, privateId) }));
}

function loadVisibleEntry(db, viewer, id) {
  if (viewer.role === 'coemployeur') throw forbidden('Le journal n\'est pas accessible à ce type de compte.');
  const row = db.get('SELECT * FROM audit_log WHERE id = ?', id);
  if (!row || (viewer.role === 'user' && row.target_user_id !== viewer.id)) throw notFound('Entrée du journal introuvable.');
  return row;
}

export function getHistoryEntry(db, viewer, id) {
  const row = loadVisibleEntry(db, viewer, id);
  const privateId = privateActivityId(db);
  const revertedBy = db.get('SELECT id FROM audit_log WHERE reverts_id = ?', id)?.id ?? null;
  const changes = db.all('SELECT seq, table_name, pk, op, before_json, after_json FROM audit_changes WHERE audit_id = ? ORDER BY seq', id)
    .map((c) => ({ seq: c.seq, table: c.table_name, pk: JSON.parse(c.pk), op: c.op,
                   before: shapeSnapshot(c.before_json ? JSON.parse(c.before_json) : null, c.table_name, viewer, privateId),
                   after: shapeSnapshot(c.after_json ? JSON.parse(c.after_json) : null, c.table_name, viewer, privateId) }));
  return { ...describeEntry(row, viewer, { revertedBy, hiddenPrivate: hasHiddenPrivate(db, viewer, row, privateId) }), changes };
}

// A snapshot taken at journal time may lack columns added by later migrations, or hold columns a later migration
// removed (user_activities.color, migration 003): compare / restore only the keys that exist on both sides.
const sameAs = (current, snapshot) => !!current && Object.keys(snapshot).every((k) => !(k in current) || current[k] === snapshot[k]);
const onlyColumns = (snapshot, cols) => snapshot && Object.fromEntries(Object.entries(snapshot).filter(([k]) => cols.includes(k)));

/** body: { confirmPast? } — an undo that changes past recurring hours needs it (409 PAST_CONFIRM, decision 0003). */
export function revertEntry(db, ctx, actor, id, body = {}) {
  const entry = loadVisibleEntry(db, actor, id);
  if (!entry.revertible) throw unprocessable('NOT_REVERTIBLE', 'Cette entrée du journal ne peut pas être annulée.');
  if (actor.role !== 'admin' && entry.actor_user_id !== actor.id) {
    throw forbidden('Vous ne pouvez annuler que vos propres modifications.');
  }
  if (db.get('SELECT 1 AS x FROM audit_log WHERE reverts_id = ?', id)) {
    throw conflict('ALREADY_REVERTED', 'Cette modification a déjà été annulée.');
  }
  const changes = db.all('SELECT * FROM audit_changes WHERE audit_id = ? ORDER BY seq DESC', id);
  if (actor.id !== entry.target_user_id) {
    const pid = privateActivityId(db);
    const touchesPrivate = changes.some((c) => c.table_name === 'events'
      && [c.before_json, c.after_json].some((j) => j && JSON.parse(j).activity_id === pid));
    if (touchesPrivate) throw forbidden('Cette modification concerne des créneaux « Privé » : seule la personne concernée peut l\'annuler.', 'PRIVATE_SLOT');
  }

  const today = ctx.today();
  const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
  // Compare only the coverage strictly before today. Null bounds are open;
  // empty ranges (including ponctual rows) have no past coverage.
  // Recurring slots (events) and périodes (which decide the model of their days) have a date range; anything else
  // in a change (a name, updated_at) does not move hours.
  const RANGES = {
    events: { from: 'valid_from', to: 'valid_to', ignore: ['valid_from', 'valid_to', 'updated_at'] },
    periods: { from: 'date_from', to: 'date_to', ignore: ['date_from', 'date_to', 'updated_at', 'name'] },
  };
  const pastRange = (row, r) => {
    if (!row || row.mode === 'ponctual') return null;
    const from = row[r.from] ?? null;
    const to = row[r.to] == null || row[r.to] >= today ? yesterday : row[r.to];
    return from != null && from > to ? null : [from, to];
  };
  // First past day whose recurring hours the undo would change (null = none), and the weekdays concerned.
  const startOf = (range) => range[0] ?? OPEN_START;
  const pastDays = [];
  for (const c of changes) {
    const r = RANGES[c.table_name];
    if (!r) continue;
    const before = c.before_json && JSON.parse(c.before_json);
    const after = c.after_json && JSON.parse(c.after_json);
    const pastBefore = pastRange(before, r), pastAfter = pastRange(after, r);
    const rangeOnly = before && after && [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .every((key) => r.ignore.includes(key) || before[key] === after[key]);
    let earliest = null;
    if (!rangeOnly) {
      earliest = minDate(...[pastBefore, pastAfter].filter(Boolean).map(startOf));
    } else if (JSON.stringify(pastBefore) !== JSON.stringify(pastAfter)) {
      if (!pastBefore || !pastAfter) earliest = startOf(pastBefore || pastAfter);
      else earliest = minDate(pastBefore[0] !== pastAfter[0] ? minDate(startOf(pastBefore), startOf(pastAfter)) : null,
        pastBefore[1] !== pastAfter[1] ? endChangeStart(pastBefore[1], pastAfter[1]) : null);
    }
    if (earliest) pastDays.push({ earliest, dayOfWeek: (before || after).day_of_week ?? null });
  }
  if (pastDays.length) {
    const days = new Set(pastDays.map((p) => p.dayOfWeek));
    requirePastConfirm(db, {
      confirm: body?.confirmPast, userId: entry.target_user_id, today,
      earliest: minDate(...pastDays.map((p) => p.earliest)), dayOfWeek: days.size === 1 ? [...days][0] : null,
      what: 'Cette annulation',
    });
  }

  return db.tx(() => {
    const cs = new ChangeSet(db, {
      actor, action: 'revert', targetUserId: entry.target_user_id, nowIso: ctx.nowIso(), revertsId: id, revertible: false,
    });
    const newerActions = (table, pk) => db.all(
      'SELECT DISTINCT audit_id AS id FROM audit_changes WHERE table_name = ? AND pk = ? AND audit_id > ? ORDER BY audit_id',
      table, JSON.stringify(pk), id).map((r) => r.id);
    const refuse = (c, pk) => conflict('REVERT_CONFLICT',
      'Cette modification ne peut plus être annulée telle quelle : des changements plus récents concernent les mêmes éléments. Annulez-les d\'abord.',
      { newerEntries: newerActions(c.table_name, pk), table: c.table_name, pk });

    for (const c of changes) {
      if (!JOURNALLED_TABLES[c.table_name]) throw new Error(`table non annulable : ${c.table_name}`);
      const pk = JSON.parse(c.pk);
      const pkObj = Object.fromEntries(JOURNALLED_TABLES[c.table_name].pk.map((k, i) => [k, pk[i]]));
      const current = cs.row(c.table_name, pkObj);
      const cols = cs.cols(c.table_name);
      const before = onlyColumns(c.before_json ? JSON.parse(c.before_json) : null, cols);
      const after = onlyColumns(c.after_json ? JSON.parse(c.after_json) : null, cols);

      if (c.op === 'insert') {
        if (!sameAs(current, after)) throw refuse(c, pk);
        try { cs.delete(c.table_name, pkObj); }
        catch (e) { throw blocked(e); }
      } else if (c.op === 'update') {
        if (!sameAs(current, after)) throw refuse(c, pk);
        const patch = { ...before };
        for (const k of JOURNALLED_TABLES[c.table_name].pk) delete patch[k];
        try { cs.update(c.table_name, pkObj, patch); }
        catch (e) { throw blocked(e); }
      } else {                                                    // delete
        if (current) throw refuse(c, pk);
        try { cs.insert(c.table_name, before); }
        catch (e) { throw blocked(e); }
      }
    }
    const auditId = cs.commit(`Annulation : ${entry.summary}`);
    return { auditId, reverted: id };
  });
}

function blocked(e) {
  if (e && /constraint|FOREIGN KEY/i.test(String(e.message))) {
    return conflict('REVERT_BLOCKED', 'Cette modification ne peut pas être annulée : d\'autres éléments en dépendent encore.');
  }
  return e;
}

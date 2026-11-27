// A2 — periods: a person's timetable for part of the year (« Saison 2027 », 1 May – 31 Oct). Inside a period the
// recurring slots that belong to it (events.period_id) replace the usual ones; outside, nothing changes.
//
// A period may start, or have its dates moved, in the past, but only after an explicit confirmation (confirmPast,
// 409 PAST_CONFIRM otherwise, decision 0003): the hours of those past days are recalculated. One-off changes made on
// those days follow the timetable that now applies (repointOverrides). Deleting a period that has not started
// removes it (and its slots); "deleting" one that has started ends it yesterday. All journalled, undoable.
import { ChangeSet } from '../db/changeset.js';
import { asObject, str, int, bool, date as vDate } from '../lib/validate.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { addDays, formatFr } from '../lib/dates.js';
import { requireEditableEmployee, requireVisibleEmployee, viewerContext, privateActivityId } from './visibility.js';
import { followOverrides } from './events.js';
import { requirePastConfirm, repointOverrides, endChangeStart, minDate } from './past.js';

const dto = (p, today) => ({
  id: p.id, userId: p.user_id, name: p.name, from: p.date_from, to: p.date_to,
  state: p.date_to < today ? 'ended' : p.date_from > today ? 'upcoming' : 'current',
});

export function listPeriods(db, ctx, viewer, userId) {
  const vctx = viewerContext(db, viewer);
  const target = requireVisibleEmployee(db, viewer, userId, vctx);
  if (viewer.role !== 'admin' && viewer.id !== target.id && vctx.level !== 'full') return [];
  return db.all('SELECT * FROM periods WHERE user_id = ? ORDER BY date_from', target.id).map((p) => dto(p, ctx.today()));
}

function loadPeriod(db, id) {
  const p = db.get('SELECT * FROM periods WHERE id = ?', id);
  if (!p) throw notFound('Période introuvable.');
  return p;
}

function checkOverlap(db, userId, from, to, exceptId = -1) {
  const other = db.get('SELECT name, date_from, date_to FROM periods WHERE user_id = ? AND id <> ? AND date_from <= ? AND date_to >= ?', userId, exceptId, to, from);
  if (other) throw conflict('PERIOD_OVERLAP', `Ces dates chevauchent la période « ${other.name} » (${formatFr(other.date_from)} – ${formatFr(other.date_to)}).`);
}

/** body: { userId?, name, from, to, copyUsual? (default true: start from a copy of the usual timetable) } */
export function createPeriod(db, ctx, actor, rawBody) {
  const body = asObject(rawBody);
  const target = requireEditableEmployee(db, actor, int(body.userId ?? actor.id, 'userId'));
  const name = str(body.name, 'name', { min: 1, max: 60 });
  const from = vDate(body.from, 'from'), to = vDate(body.to, 'to');
  const today = ctx.today();
  if (to < from) throw unprocessable('INVALID_RANGE', 'La date de fin précède la date de début.');
  const copyUsual = body.copyUsual !== undefined ? bool(body.copyUsual, 'copyUsual') : true;
  checkOverlap(db, target.id, from, to);
  requirePastConfirm(db, { confirm: body.confirmPast, userId: target.id, earliest: from, today, what: 'Cette période' });
  const privateId = privateActivityId(db);

  return db.tx(() => {
    const cs = new ChangeSet(db, { actor, action: 'period.create', targetUserId: target.id, nowIso: ctx.nowIso() });
    const p = cs.insert('periods', { user_id: target.id, name, date_from: from, date_to: to });
    let copied = 0;
    if (copyUsual) {
      const usual = db.all(
        `SELECT * FROM events WHERE user_id = ? AND mode <> 'ponctual' AND period_id IS NULL
            AND (valid_from IS NULL OR valid_from <= ?) AND (valid_to IS NULL OR valid_to >= ?)`, target.id, from, from);
      for (const s of usual) {
        if (s.activity_id === privateId && actor.id !== target.id) continue;      // other people's « Privé » is theirs
        cs.insert('events', {
          user_id: target.id, activity_id: s.activity_id, location_id: s.location_id, mode: s.mode, day_of_week: s.day_of_week,
          start_time: s.start_time, end_time: s.end_time, status: 'active', comment: s.comment, comment_visibility: s.comment_visibility,
          cycle_anchor: s.cycle_anchor, period_id: p.id, valid_from: from,
        });
        copied++;
      }
    }
    repointOverrides(db, cs, target.id, from, to);
    const who = db.get('SELECT name FROM v_users WHERE id = ?', target.id).name;
    const auditId = cs.commit(`Période « ${name} » créée pour ${who} du ${formatFr(from)} au ${formatFr(to)}${copied ? ` (${copied} créneau${copied > 1 ? 'x' : ''} copié${copied > 1 ? 's' : ''} du planning habituel)` : ''}`);
    return { period: dto(p, today), auditId, copied };
  });
}

/** body: { name?, from?, to?, confirmPast? } */
export function updatePeriod(db, ctx, actor, id, rawBody) {
  const body = asObject(rawBody);
  const p = loadPeriod(db, id);
  const target = requireEditableEmployee(db, actor, p.user_id);
  const today = ctx.today();
  const name = body.name !== undefined ? str(body.name, 'name', { min: 1, max: 60 }) : p.name;
  const from = body.from !== undefined ? vDate(body.from, 'from') : p.date_from;
  const to = body.to !== undefined ? vDate(body.to, 'to') : p.date_to;
  if (to < from) throw unprocessable('INVALID_RANGE', 'La date de fin précède la date de début.');
  checkOverlap(db, p.user_id, from, to, p.id);
  // first day whose timetable changes: the earlier start when the start moves, the day after the earlier end
  const earliest = minDate(from !== p.date_from ? minDate(from, p.date_from) : null, endChangeStart(p.date_to, to));
  requirePastConfirm(db, { confirm: body.confirmPast, userId: p.user_id, earliest, today, what: 'Ce changement de dates de la période' });

  return db.tx(() => {
    const cs = new ChangeSet(db, { actor, action: 'period.update', targetUserId: target.id, nowIso: ctx.nowIso() });
    const row = cs.update('periods', { id: p.id }, { name, date_from: from, date_to: to });
    if (from !== p.date_from) {
      // the period's own slots start with it (those that started later inside the period keep their date)
      for (const ev of db.all('SELECT id, valid_from FROM events WHERE period_id = ?', p.id)) {
        if (ev.valid_from === p.date_from || (ev.valid_from && ev.valid_from < from)) cs.update('events', { id: ev.id }, { valid_from: from });
      }
    }
    if (earliest) repointOverrides(db, cs, p.user_id, earliest, to > p.date_to ? to : p.date_to);
    const auditId = cs.commit(`Période « ${p.name} » modifiée : ${name}, du ${formatFr(from)} au ${formatFr(to)}`);
    return { period: dto(row, today), auditId };
  });
}

export function deletePeriod(db, ctx, actor, id) {
  const p = loadPeriod(db, id);
  const target = requireEditableEmployee(db, actor, p.user_id);
  const today = ctx.today();
  if (p.date_to < today) throw unprocessable('PERIOD_ENDED', 'Cette période est déjà terminée : elle reste dans l\'historique des récapitulatifs.');
  const privateId = privateActivityId(db);

  return db.tx(() => {
    const cs = new ChangeSet(db, { actor, action: 'period.delete', targetUserId: target.id, nowIso: ctx.nowIso() });
    let summary;
    if (p.date_from >= today) {
      for (const ev of db.all('SELECT * FROM events WHERE period_id = ?', p.id)) {
        if (ev.activity_id === privateId && actor.id !== p.user_id) {
          throw unprocessable('PRIVATE_SLOT', 'Cette période contient des créneaux « Privé » : seule la personne concernée peut la supprimer.');
        }
        followOverrides(db, cs, ev.id, null, '0000-01-01');
        cs.delete('events', { id: ev.id });
      }
      cs.delete('periods', { id: p.id });
      summary = `Période « ${p.name} » supprimée (elle n'avait pas commencé)`;
    } else {
      cs.update('periods', { id: p.id }, { date_to: addDays(today, -1) });
      summary = `Période « ${p.name} » terminée le ${formatFr(addDays(today, -1))}`;
    }
    const auditId = cs.commit(summary);
    return { auditId, deleted: p.date_from >= today };
  });
}

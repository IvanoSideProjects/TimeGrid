// Creating, changing and deleting timetable entries. Every function here is ONE atomic, journalled action.
//
// The rules that make this file longer than a plain CRUD:
//
//  1. TEMPLATE EDITS APPLY FROM AN EFFECTIVE DATE.  Editing / deleting a weekly or bi-weekly slot never rewrites
//     the days before that date. The old slot is closed with valid_to = (effective date - 1) and, if it changes,
//     a new slot opens with valid_from = effective date. The effective date is derived from the week the user is
//     looking at (`referenceDate`):
//        reference week in the past      -> from that week's Monday
//        reference week = current week   -> from today
//        reference week in the future    -> from that week's Monday
//     A slot also has a start and an end date (`validFrom`, `validTo`, null = open). Sending a new `validFrom`, or
//     only a new `validTo`, changes the slot IN PLACE (no split). Any change that reaches a day before today needs
//     `confirmPast: true` (409 PAST_CONFIRM otherwise, see past.js and decision 0003).
//
//  2. THE TWO-WEEK CYCLE IS ANCHORED ON THE WEEK ON SCREEN.  "Semaine paire" typed while looking at week W
//     means: the first week from W on whose ISO number is even. That week becomes the slot's cycle_anchor and
//     the rhythm then alternates strictly forever (see lib/dates.js).
//
//  3. A PONCTUAL CHANGE POINTS AT THE SLOT IT REPLACES.  When a slot is split or closed, ponctuals that
//     replace it on or after the effective date follow the new slot, or are detached (kept as stand-alone
//     entries) if the new slot no longer happens that day. Nothing the user entered is ever lost silently.
//
//  4. (v1.3) « Privé » slots are changed by the person only; a note may be required on one-off changes
//     (Administration → Règles); a slot created in a week covered by one of the person's periods belongs to that
//     period's timetable (periodId).
import { ChangeSet } from '../db/changeset.js';
import { asObject, str, int, bool, oneOf, date as vDate, time as vTime } from '../lib/validate.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { addDays, mondayOf, anchorFor, cycleOccurs, isoParity, isDate, weeksBetween, daysBetween, WEEKDAY_FR, formatFr } from '../lib/dates.js';
import { rowToSlot, slotOccursOn, expandDays } from './occurrences.js';
import { loadFull } from './schedule.js';
import { requireEditableEmployee, assertMayTouchPrivate, privateActivityId } from './visibility.js';
import { getSettings } from './settings.js';
import { requirePastConfirm, endChangeStart, minDate, OPEN_START } from './past.js';

const MODES = ['weekly', 'biweekly_odd', 'biweekly_even', 'ponctual'];
const STATUSES = ['active', 'cancelled', 'recup', 'conge', 'absence'];
const STATUS_TAG = { cancelled: ' (annulé)', recup: ' (récupération)', conge: ' (congé)', absence: ' (absence)' };
export const MAX_LEAVE_DAYS = 92;
export const MAX_SWAP_DISTANCE_DAYS = 366;
export const HALF_DAY_CUT = '13:00';            // « matin » = before 13:00, « après-midi » = from 13:00
const isBiweekly = (m) => m === 'biweekly_odd' || m === 'biweekly_even';

// ---- helpers --------------------------------------------------------------------------------

/** First date a template change can take effect, given the week the user is looking at. */
export function effectiveFrom(referenceDate, today) {
  const refMonday = mondayOf(referenceDate);
  if (addDays(refMonday, 6) < today) return refMonday;           // a past week: from its Monday (needs confirmPast)
  return refMonday > today ? refMonday : today;
}

/** A slot's optional date field: undefined = keep `current`, null = open (no start / no end). */
function readSlotDate(body, field, current) {
  if (body[field] === undefined) return current ?? null;
  return body[field] === null ? null : vDate(body[field], field);
}

function checkSlotRange(from, to) {
  if (from && to && to < from) throw unprocessable('INVALID_RANGE', 'La date de fin précède la date de début.', { field: 'validTo' });
}

/** The label ("biweekly_odd"/"biweekly_even") under which this slot shows up in the week of `referenceDate`. */
function labelAt(slot, referenceDate) {
  if (slot.mode === 'weekly') return 'weekly';
  const monday = mondayOf(referenceDate);
  const week = cycleOccurs(slot.anchor, monday) ? monday : addDays(monday, 7);
  return `biweekly_${isoParity(week)}`;
}

const modeWords = (mode) => (mode === 'weekly' ? 'chaque semaine'
  : mode === 'biweekly_odd' ? 'une semaine sur deux (semaines impaires)'
  : mode === 'biweekly_even' ? 'une semaine sur deux (semaines paires)' : 'ponctuel');

export function describeRow(db, r) {
  const act = db.get('SELECT name FROM activities WHERE id = ?', r.activity_id)?.name ?? `#${r.activity_id}`;
  const when = r.mode === 'ponctual' ? formatFr(r.specific_date) : WEEKDAY_FR[r.day_of_week];
  return `${when} ${r.start_time}–${r.end_time} · ${act}`;
}

function checkTimes(start, end) {
  vTime(start, 'start'); vTime(end, 'end');
  if (!(start < end)) throw unprocessable('INVALID_TIMES', 'L\'heure de fin doit être postérieure à l\'heure de début.');
}

function checkActivityAllowed(db, userId, activityId, currentActivityId) {
  if (activityId === currentActivityId) return;                 // unchanged: an archived link may keep its old slots
  const link = db.get('SELECT is_active FROM user_activities WHERE user_id = ? AND activity_id = ?', userId, activityId);
  if (!link || !link.is_active) {
    throw unprocessable('ACTIVITY_NOT_IN_LIST', 'Cette activité ne fait pas partie de la liste de co-employeurs de cet employé.');
  }
}

function checkLocation(db, locationId, currentLocationId) {
  if (locationId === currentLocationId) return;
  const loc = db.get('SELECT is_active FROM locations WHERE id = ?', locationId);
  if (!loc || !loc.is_active) throw unprocessable('UNKNOWN_LOCATION', 'Lieu inconnu ou désactivé.');
}

function loadEvent(db, id) {
  const ev = db.get('SELECT * FROM events WHERE id = ?', id);
  if (!ev) throw notFound('Créneau introuvable.');
  return ev;
}

/** 'private' | 'team' | 'group:<id>' (the group must exist). */
export function readVisibility(db, v, field = 'commentVisibility') {
  if (v === 'private' || v === 'team') return v;
  if (typeof v === 'string' && /^group:\d+$/.test(v) && db.get('SELECT 1 AS x FROM groups WHERE id = ?', Number(v.slice(6)))) return v;
  throw unprocessable('INVALID_FIELD', 'Visibilité de la note invalide : « privée », « toute l\'équipe » ou un groupe existant.', { field });
}

/** A7: a note is required on one-off changes when the association asks for it (worked / récup entries only). */
function requireNote(db, { status, activityId, comment }) {
  if (!getSettings(db).noteRequired) return;
  if (!['active', 'recup'].includes(status) || activityId === privateActivityId(db)) return;
  if (!comment) throw unprocessable('NOTE_REQUIRED', 'Un commentaire est obligatoire pour une modification ponctuelle (règle de l\'association).', { field: 'comment' });
}

function readAbsenceType(db, raw) {
  const id = int(raw, 'absenceTypeId');
  const t = db.get('SELECT id, name, is_active FROM absence_types WHERE id = ?', id);
  if (!t || !t.is_active) throw unprocessable('UNKNOWN_ABSENCE_TYPE', 'Type d\'absence inconnu ou désactivé.', { field: 'absenceTypeId' });
  return t;
}

/** Common fields, merged over the existing row for partial updates. */
function readCommon(db, body, existing) {
  const activityId = int(body.activityId ?? existing?.activity_id, 'activityId');
  const locationId = int(body.locationId ?? existing?.location_id, 'locationId');
  const start = body.start ?? existing?.start_time;
  const end = body.end ?? existing?.end_time;
  checkTimes(start, end);
  const comment = body.comment !== undefined ? str(body.comment, 'comment', { max: 500 }) : (existing?.comment ?? '');
  let commentVisibility = body.commentVisibility !== undefined ? readVisibility(db, body.commentVisibility) : (existing?.comment_visibility ?? 'private');
  if (activityId === privateActivityId(db)) commentVisibility = 'private';           // a « Privé » slot never shows its note
  return { activityId, locationId, start, end, comment, commentVisibility };
}

/** status + absence type of a ponctual, merged over the existing row. */
function readStatus(db, body, existing) {
  const status = body.status !== undefined ? oneOf(body.status, 'status', STATUSES) : (existing?.status ?? 'active');
  let absenceTypeId = null;
  if (status === 'absence') absenceTypeId = readAbsenceType(db, body.absenceTypeId ?? existing?.absence_type_id).id;
  return { status, absenceTypeId };
}

function readPeriod(db, userId, raw) {
  if (raw === undefined || raw === null) return null;
  const p = db.get('SELECT * FROM periods WHERE id = ? AND user_id = ?', int(raw, 'periodId'), userId);
  if (!p) throw unprocessable('UNKNOWN_PERIOD', 'Période inconnue pour cet employé.', { field: 'periodId' });
  return p;
}

// ---- create -----------------------------------------------------------------------------------

export function createEvent(db, ctx, actor, rawBody) {
  const body = asObject(rawBody);
  const target = requireEditableEmployee(db, actor, int(body.userId ?? actor.id, 'userId'));
  const mode = oneOf(body.mode, 'mode', MODES);
  const common = readCommon(db, body, null);
  assertMayTouchPrivate(db, actor, target.id, common.activityId);
  checkActivityAllowed(db, target.id, common.activityId, null);
  checkLocation(db, common.locationId, null);

  return db.tx(() => {
    const cs = new ChangeSet(db, { actor, action: mode === 'ponctual' ? 'ponctual.create' : 'template.create', targetUserId: target.id, nowIso: ctx.nowIso() });
    let row, summary;

    if (mode === 'ponctual') {
      const date = vDate(body.date, 'date');
      const { status, absenceTypeId } = readStatus(db, body, null);
      const rep = parseReplaces(db, target.id, body.replaces, null);
      if (rep) assertMayTouchPrivate(db, actor, target.id, rep.activityId);
      requireNote(db, { status, activityId: common.activityId, comment: common.comment });
      row = cs.insert('events', {
        user_id: target.id, activity_id: common.activityId, location_id: common.locationId, mode: 'ponctual',
        specific_date: date, start_time: common.start, end_time: common.end, status, absence_type_id: absenceTypeId,
        comment: common.comment, comment_visibility: common.commentVisibility,
        replaces_event_id: rep?.eventId ?? null, replaces_date: rep?.date ?? null,
      });
      const tag = STATUS_TAG[status] ?? '';
      summary = `Changement ponctuel${tag} : ${describeRow(db, row)}` + (rep ? ` (remplace le créneau de ${rep.baselineStart}–${rep.baselineEnd})` : '');
    } else {
      const dayOfWeek = int(body.dayOfWeek, 'dayOfWeek', { min: 0, max: 6 });
      const reference = vDate(body.referenceDate ?? ctx.today(), 'referenceDate');
      let from = body.validFrom != null ? vDate(body.validFrom, 'validFrom') : effectiveFrom(reference, ctx.today());
      const to = readSlotDate(body, 'validTo', null);
      const period = readPeriod(db, target.id, body.periodId);
      if (period) {
        if (period.date_to < from) throw unprocessable('PERIOD_ENDED', `La période « ${period.name} » est terminée : son modèle ne se modifie plus.`);
        if (period.date_from > from) from = period.date_from;
      }
      checkSlotRange(from, to);
      requirePastConfirm(db, { confirm: body.confirmPast, userId: target.id, earliest: from, today: ctx.today(), dayOfWeek, what: 'Ce créneau' });
      row = cs.insert('events', {
        user_id: target.id, activity_id: common.activityId, location_id: common.locationId, mode,
        day_of_week: dayOfWeek, start_time: common.start, end_time: common.end, status: 'active',
        comment: common.comment, comment_visibility: common.commentVisibility, period_id: period?.id ?? null,
        valid_from: from, valid_to: to, cycle_anchor: isBiweekly(mode) ? anchorFor(reference, mode === 'biweekly_odd' ? 'odd' : 'even') : null,
      });
      summary = `Créneau créé (${modeWords(mode)}${period ? `, période « ${period.name} »` : ''}) : ${describeRow(db, row)}, à partir du ${formatFr(from)}${to ? ` jusqu'au ${formatFr(to)}` : ''}`;
    }
    const auditId = cs.commit(summary);
    return { event: row, auditId, effectiveFrom: row.valid_from ?? null };
  });
}

/** Validates the "replaces" pointer of a ponctual and returns it with the replaced slot's times. */
function parseReplaces(db, userId, replaces, current) {
  if (replaces === undefined) {
    if (!current || current.replaces_event_id == null) return null;
    return { eventId: current.replaces_event_id, date: current.replaces_date, ...baselineOf(db, current.replaces_event_id) };
  }
  if (replaces === null) return null;
  asObject(replaces, 'champ replaces');
  const eventId = int(replaces.eventId, 'replaces.eventId');
  const date = vDate(replaces.date, 'replaces.date');
  const base = db.get('SELECT * FROM events WHERE id = ?', eventId);
  if (!base || base.user_id !== userId || base.mode === 'ponctual') {
    throw unprocessable('INVALID_REPLACES', 'Le créneau remplacé doit être un créneau récurrent du même employé.');
  }
  if (!slotOccursOn(rowToSlot(base), date)) {
    throw unprocessable('NOT_A_SLOT_OCCURRENCE', 'Ce créneau récurrent n\'a pas lieu à cette date.');
  }
  const taken = db.get('SELECT id FROM events WHERE replaces_event_id = ? AND replaces_date = ?', eventId, date);
  if (taken && taken.id !== (current?.id ?? -1)) {
    throw conflict('ALREADY_REPLACED', 'Ce créneau est déjà remplacé à cette date : modifiez le changement existant.');
  }
  return { eventId, date, baselineStart: base.start_time, baselineEnd: base.end_time, activityId: base.activity_id };
}

function baselineOf(db, id) {
  const b = db.get('SELECT start_time, end_time, activity_id FROM events WHERE id = ?', id);
  return { baselineStart: b?.start_time, baselineEnd: b?.end_time, activityId: b?.activity_id };
}

// ---- update -----------------------------------------------------------------------------------

export function updateEvent(db, ctx, actor, id, rawBody) {
  const body = asObject(rawBody);
  const existing = loadEvent(db, id);
  const target = requireEditableEmployee(db, actor, existing.user_id);
  assertMayTouchPrivate(db, actor, existing.user_id, existing.activity_id, body.activityId ?? existing.activity_id);
  if (body.mode !== undefined) oneOf(body.mode, 'mode', MODES);
  if (existing.mode === 'ponctual') {
    if (body.mode !== undefined && body.mode !== 'ponctual') {
      throw unprocessable('MODE_CHANGE_UNSUPPORTED', 'Un changement ponctuel ne peut pas devenir récurrent : créez un nouveau créneau.');
    }
    return updatePonctual(db, ctx, actor, target, existing, body);
  }
  if (body.mode === 'ponctual') {
    throw unprocessable('MODE_CHANGE_UNSUPPORTED', 'Pour modifier une seule date, créez un changement ponctuel qui remplace ce créneau.');
  }
  return updateTemplate(db, ctx, actor, target, existing, body);
}

function updatePonctual(db, ctx, actor, target, existing, body) {
  const common = readCommon(db, body, existing);
  checkActivityAllowed(db, target.id, common.activityId, existing.activity_id);
  checkLocation(db, common.locationId, existing.location_id);
  const date = body.date !== undefined ? vDate(body.date, 'date') : existing.specific_date;
  const { status, absenceTypeId } = readStatus(db, body, existing);
  const rep = parseReplaces(db, target.id, body.replaces, existing);
  requireNote(db, { status, activityId: common.activityId, comment: common.comment });

  return db.tx(() => {
    const cs = new ChangeSet(db, { actor, action: 'ponctual.update', targetUserId: target.id, nowIso: ctx.nowIso() });
    const before = describeRow(db, existing);
    const row = cs.update('events', { id: existing.id }, {
      activity_id: common.activityId, location_id: common.locationId, specific_date: date,
      start_time: common.start, end_time: common.end, status, absence_type_id: absenceTypeId,
      comment: common.comment, comment_visibility: common.commentVisibility,
      replaces_event_id: rep?.eventId ?? null, replaces_date: rep?.date ?? null,
      // moved to another day by hand: it is no longer « échangé »
      swap_date: date !== existing.specific_date ? null : existing.swap_date,
    });
    const tag = STATUS_TAG[status] ?? '';
    const auditId = cs.commit(`Changement ponctuel modifié${tag} : ${before} → ${describeRow(db, row)}`);
    return { event: row, auditId, effectiveFrom: null };
  });
}

function updateTemplate(db, ctx, actor, target, old, body) {
  const today = ctx.today();
  const reference = vDate(body.referenceDate ?? today, 'referenceDate');
  let from = effectiveFrom(reference, today);
  if (old.period_id != null) {
    const p = db.get('SELECT * FROM periods WHERE id = ?', old.period_id);
    if (p.date_to < from) throw unprocessable('PERIOD_ENDED', `La période « ${p.name} » est terminée : son modèle ne se modifie plus.`);
    if (p.date_from > from) from = p.date_from;
  }
  const newFrom = readSlotDate(body, 'validFrom', old.valid_from);
  const newTo = readSlotDate(body, 'validTo', old.valid_to);
  const startMoves = newFrom !== (old.valid_from ?? null);
  const endMoves = newTo !== (old.valid_to ?? null);

  const oldSlot = rowToSlot(old);
  const common = readCommon(db, body, old);
  checkActivityAllowed(db, target.id, common.activityId, old.activity_id);
  checkLocation(db, common.locationId, old.location_id);
  const dayOfWeek = body.dayOfWeek !== undefined ? int(body.dayOfWeek, 'dayOfWeek', { min: 0, max: 6 }) : old.day_of_week;
  // If the client does not say, keep the slot's rhythm exactly as it appears on the week on screen.
  const mode = body.mode !== undefined ? body.mode : labelAt(oldSlot, reference);
  const anchor = isBiweekly(mode) ? anchorFor(reference, mode === 'biweekly_odd' ? 'odd' : 'even') : null;

  const samePhase = (mode === 'weekly' && old.mode === 'weekly')
    || (isBiweekly(mode) && isBiweekly(old.mode) && weeksBetween(old.cycle_anchor, anchor) % 2 === 0);
  const sameFields = samePhase && dayOfWeek === old.day_of_week && common.activityId === old.activity_id
    && common.locationId === old.location_id && common.start === old.start_time && common.end === old.end_time
    && common.comment === old.comment && common.commentVisibility === old.comment_visibility;
  if (sameFields && !startMoves && !endMoves) return { event: old, auditId: null, effectiveFrom: from };
  const fields = {
    activity_id: common.activityId, location_id: common.locationId, mode, day_of_week: dayOfWeek,
    start_time: common.start, end_time: common.end, comment: common.comment, comment_visibility: common.commentVisibility, cycle_anchor: anchor,
  };
  const confirmDay = dayOfWeek === old.day_of_week ? dayOfWeek : null;

  if (startMoves || sameFields) {
    // The slot's own dates move (with or without other changes): changed in place, over its whole life.
    checkSlotRange(newFrom, newTo);
    const startOf = (d) => d ?? OPEN_START;
    const earliest = !sameFields ? minDate(startOf(old.valid_from), startOf(newFrom))
      : minDate(startMoves ? minDate(startOf(old.valid_from), startOf(newFrom)) : null, endChangeStart(old.valid_to, newTo));
    requirePastConfirm(db, { confirm: body.confirmPast, userId: target.id, earliest, today, dayOfWeek: confirmDay, what: 'Ce changement de dates' });
    return db.tx(() => {
      const cs = new ChangeSet(db, { actor, action: 'template.update', targetUserId: target.id, nowIso: ctx.nowIso() });
      const result = cs.update('events', { id: old.id }, { ...(sameFields ? {} : fields), valid_from: newFrom, valid_to: newTo });
      followOverrides(db, cs, old.id, result, '0000-01-01');
      const span = `${newFrom ? `du ${formatFr(newFrom)}` : 'depuis toujours'}${newTo ? ` au ${formatFr(newTo)}` : ', sans fin'}`;
      const auditId = cs.commit(sameFields
        ? `Dates du créneau modifiées : ${describeRow(db, old)}, ${span}`
        : `Créneau modifié : ${describeRow(db, old)} → ${describeRow(db, result)} (${modeWords(mode)}), ${span}`);
      return { event: result, auditId, effectiveFrom: earliest === OPEN_START ? null : earliest };
    });
  }

  if (old.valid_to && old.valid_to < from) {
    throw conflict('SLOT_ENDED', 'Ce créneau est déjà terminé à partir de cette date.');
  }
  checkSlotRange(from, newTo);
  const notStarted = old.valid_from && old.valid_from >= from;
  requirePastConfirm(db, { confirm: body.confirmPast, userId: target.id, earliest: notStarted ? old.valid_from : from, today, dayOfWeek: confirmDay, what: 'Cette modification du créneau' });

  return db.tx(() => {
    const cs = new ChangeSet(db, { actor, action: 'template.update', targetUserId: target.id, nowIso: ctx.nowIso() });
    let result;
    if (notStarted) {
      // not started yet at the effective date: nothing in the past to protect, change it in place
      result = cs.update('events', { id: old.id }, { ...fields, valid_to: newTo });
    } else {
      cs.update('events', { id: old.id }, { valid_to: addDays(from, -1) });
      result = cs.insert('events', {
        user_id: old.user_id, status: 'active', ...fields, period_id: old.period_id, valid_from: from, valid_to: newTo,
      });
    }
    followOverrides(db, cs, old.id, result, from);
    const auditId = cs.commit(
      `Créneau modifié à partir du ${formatFr(from)} : ${describeRow(db, old)} → ${describeRow(db, result)} (${modeWords(mode)})`);
    return { event: result, auditId, effectiveFrom: from };
  });
}

/**
 * Ponctuals that replace `oldId` on/after `from`: follow the new slot if it still happens that day,
 * otherwise detach (they stay as stand-alone entries).
 */
export function followOverrides(db, cs, oldId, newRow, from) {
  const overrides = db.all('SELECT id, replaces_date FROM events WHERE replaces_event_id = ? AND replaces_date >= ?', oldId, from);
  const newSlot = newRow ? rowToSlot(newRow) : null;
  for (const o of overrides) {
    if (newSlot && slotOccursOn(newSlot, o.replaces_date)) {
      if (newRow.id !== oldId) cs.update('events', { id: o.id }, { replaces_event_id: newRow.id });
    } else {
      cs.update('events', { id: o.id }, { replaces_event_id: null, replaces_date: null });
    }
  }
}

// ---- delete -----------------------------------------------------------------------------------

export function deleteEvent(db, ctx, actor, id, query = {}) {
  const existing = loadEvent(db, id);
  const target = requireEditableEmployee(db, actor, existing.user_id);
  assertMayTouchPrivate(db, actor, existing.user_id, existing.activity_id);

  if (existing.mode === 'ponctual') {
    return db.tx(() => {
      const cs = new ChangeSet(db, { actor, action: 'ponctual.delete', targetUserId: target.id, nowIso: ctx.nowIso() });
      cs.delete('events', { id: existing.id });
      const auditId = cs.commit(`Changement ponctuel supprimé : ${describeRow(db, existing)}`);
      return { auditId, effectiveFrom: null };
    });
  }

  const today = ctx.today();
  const reference = query.referenceDate ?? today;
  if (!isDate(reference)) throw unprocessable('INVALID_FIELD', '« referenceDate » doit être une date AAAA-MM-JJ valide.', { field: 'referenceDate' });
  const from = effectiveFrom(reference, today);
  if (existing.valid_to && existing.valid_to < from) throw conflict('SLOT_ENDED', 'Ce créneau est déjà terminé à partir de cette date.');
  const earliest = existing.valid_from && existing.valid_from >= from ? existing.valid_from : from;
  requirePastConfirm(db, { confirm: query.confirmPast, userId: existing.user_id, earliest, today, dayOfWeek: existing.day_of_week, what: 'Cette suppression' });

  return db.tx(() => {
    const cs = new ChangeSet(db, { actor, action: 'template.delete', targetUserId: target.id, nowIso: ctx.nowIso() });
    if (existing.valid_from && existing.valid_from >= from) {
      followOverrides(db, cs, existing.id, null, '0000-01-01');
      cs.delete('events', { id: existing.id });                 // never took effect: really remove it
    } else {
      followOverrides(db, cs, existing.id, null, from);
      cs.update('events', { id: existing.id }, { valid_to: addDays(from, -1) });
    }
    const auditId = cs.commit(`Créneau supprimé à partir du ${formatFr(from)} : ${describeRow(db, existing)}`);
    return { auditId, effectiveFrom: from };
  });
}

// ---- congés and absences over a date range ------------------------------------------------------

/**
 * "Poser des congés / une absence du … au …": every WORKED slot planned in the range becomes a congé or an
 * absence of the chosen type, for the whole day or only the morning / afternoon (cut at 13:00):
 *   recurring slot that day   -> a ponctual that replaces it for that date
 *   one-off entry ('active')  -> its status changes
 *   a slot across 13:00 on a half day -> split: the leave part, and the worked part kept as a one-off entry
 * Public holidays are skipped (already counted), récup / cancelled / « Privé » entries are left alone.
 * One journal entry: the whole period can be undone from the history in one click.
 */
export function createLeave(db, ctx, actor, rawBody) {
  const body = asObject(rawBody);
  const target = requireEditableEmployee(db, actor, int(body.userId ?? actor.id, 'userId'));
  const from = vDate(body.from, 'from');
  const to = vDate(body.to, 'to');
  if (to < from) throw unprocessable('INVALID_RANGE', 'La date de fin précède la date de début.');
  if (daysBetween(from, to) + 1 > MAX_LEAVE_DAYS) throw unprocessable('RANGE_TOO_LARGE', `Une période d'absence dépasse ${MAX_LEAVE_DAYS} jours : découpez-la.`);
  const comment = body.comment !== undefined ? str(body.comment, 'comment', { max: 500 }) : '';
  const kind = oneOf(body.kind ?? 'conge', 'kind', ['conge', 'absence']);
  const part = oneOf(body.part ?? 'day', 'part', ['day', 'am', 'pm']);
  const type = kind === 'absence' ? readAbsenceType(db, body.absenceTypeId) : null;
  const status = kind;
  const privateId = privateActivityId(db);

  /** [leavePart, workedRemainder] of a slot for the chosen part of the day; null leavePart = untouched. */
  const cut = (start, end) => {
    if (part === 'day') return [[start, end], null];
    if (part === 'am') {
      if (end <= HALF_DAY_CUT) return [[start, end], null];
      if (start >= HALF_DAY_CUT) return [null, null];
      return [[start, HALF_DAY_CUT], [HALF_DAY_CUT, end]];
    }
    if (start >= HALF_DAY_CUT) return [[start, end], null];
    if (end <= HALF_DAY_CUT) return [null, null];
    return [[HALF_DAY_CUT, end], [start, HALF_DAY_CUT]];
  };

  return db.tx(() => {
    const days = expandDays(loadFull(db, [target.id], from, to).get(target.id), from, to);
    const cs = new ChangeSet(db, { actor, action: kind === 'conge' ? 'leave.create' : 'absence.create', targetUserId: target.id, nowIso: ctx.nowIso() });
    let count = 0;
    for (const d of days) {
      if (d.holiday) continue;
      for (const it of d.items) {
        if (it.status !== 'active' || it.activityId === privateId) continue;
        const [leave, rest] = cut(it.start, it.end);
        if (!leave) continue;
        const leaveFields = { status, absence_type_id: type?.id ?? null, start_time: leave[0], end_time: leave[1] };
        if (it.kind === 'recurring') {
          cs.insert('events', {
            user_id: target.id, activity_id: it.activityId, location_id: it.locationId, mode: 'ponctual',
            specific_date: d.date, ...leaveFields, comment, replaces_event_id: it.eventId, replaces_date: d.date,
          });
        } else {
          cs.update('events', { id: it.eventId }, { ...leaveFields, ...(comment ? { comment } : {}) });
        }
        if (rest) {
          cs.insert('events', {
            user_id: target.id, activity_id: it.activityId, location_id: it.locationId, mode: 'ponctual',
            specific_date: d.date, start_time: rest[0], end_time: rest[1], status: 'active',
            comment: it.comment ?? '', comment_visibility: it.commentVisibility ?? 'private',
          });
        }
        count++;
      }
    }
    if (count === 0) throw unprocessable('NOTHING_PLANNED', 'Aucun créneau travaillé prévu sur cette période : rien à changer.');
    const who = db.get('SELECT name FROM v_users WHERE id = ?', target.id).name;
    const what = kind === 'conge' ? 'Congés' : `Absence (${type.name})`;
    const when = from === to ? `le ${formatFr(from)}` : `du ${formatFr(from)} au ${formatFr(to)}`;
    const half = part === 'am' ? ', matin' : part === 'pm' ? ', après-midi' : '';
    const auditId = cs.commit(`${what} de ${who} ${when}${half} (${count} créneau${count > 1 ? 'x' : ''})`);
    return { auditId, count, from, to };
  });
}

// ---- A1: exchange two days ------------------------------------------------------------------------

/**
 * "Échanger 2 créneaux": the chosen worked slots of day A move to day B and those of day B to day A, with
 * times the person may adjust. A and B may be the SAME day: the chosen slots then stay on that day and only their
 * times change (typically two slots exchanging their times). One journal entry, undone in one click. On the timetable:
 *   a recurring slot that leaves  -> a cancellation that replaces it that day (swap_date = where it went)
 *   a one-off that replaced a slot -> becomes that cancellation
 *   a stand-alone one-off         -> simply moves (swap_date = where it came from)
 *   what arrives                  -> a new one-off entry (swap_date = where it came from), marked « échangé »
 *
 * body: { userId?, dateA, dateB, moves: [{ eventId, from: dateA|dateB, start, end }], comment?, commentVisibility? }
 */
export function createSwap(db, ctx, actor, rawBody) {
  const body = asObject(rawBody);
  const target = requireEditableEmployee(db, actor, int(body.userId ?? actor.id, 'userId'));
  const a = vDate(body.dateA, 'dateA'), b = vDate(body.dateB, 'dateB');
  if (Math.abs(daysBetween(a, b)) > MAX_SWAP_DISTANCE_DAYS) throw unprocessable('RANGE_TOO_LARGE', 'Les deux jours sont à plus d\'un an d\'écart.');
  if (!Array.isArray(body.moves) || body.moves.length === 0) throw unprocessable('NOTHING_TO_SWAP', 'Choisissez au moins un créneau à échanger.');
  if (body.moves.length > 40) throw unprocessable('INVALID_FIELD', 'Trop de créneaux.', { field: 'moves' });
  const comment = body.comment !== undefined ? str(body.comment, 'comment', { max: 500 }) : '';
  const commentVisibility = body.commentVisibility !== undefined ? readVisibility(db, body.commentVisibility) : 'private';
  if (getSettings(db).noteRequired && !comment) {
    throw unprocessable('NOTE_REQUIRED', 'Un commentaire est obligatoire pour un échange de créneaux (règle de l\'association).', { field: 'comment' });
  }
  const moves = body.moves.map((raw) => {
    const m = asObject(raw, 'élément de moves');
    const from = vDate(m.from, 'moves.from');
    if (from !== a && from !== b) throw unprocessable('INVALID_FIELD', 'Chaque créneau doit venir de l\'un des deux jours.', { field: 'moves.from' });
    checkTimes(m.start, m.end);
    return { eventId: int(m.eventId, 'moves.eventId'), from, to: from === a ? b : a, start: m.start, end: m.end };
  });
  const seen = new Set();
  for (const m of moves) { const k = `${m.eventId}|${m.from}`; if (seen.has(k)) throw unprocessable('INVALID_FIELD', 'Un créneau apparaît deux fois.'); seen.add(k); }

  return db.tx(() => {
    const lo = a < b ? a : b, hi = a < b ? b : a;
    const data = loadFull(db, [target.id], lo, hi).get(target.id);
    const items = new Map([a, b].map((d) => [d, expandDays(data, d, d)[0].items]));
    const cs = new ChangeSet(db, { actor, action: 'swap.create', targetUserId: target.id, nowIso: ctx.nowIso() });
    const count = { [a]: 0, [b]: 0 };
    for (const m of moves) {
      const it = items.get(m.from).find((x) => x.eventId === m.eventId && x.status === 'active');
      if (!it) throw unprocessable('NOT_SWAPPABLE', 'Un des créneaux à échanger n\'existe plus ou n\'est pas un créneau travaillé : rechargez la page.');
      assertMayTouchPrivate(db, actor, target.id, it.activityId);
      const arriving = {
        user_id: target.id, activity_id: it.activityId, location_id: it.locationId, mode: 'ponctual', specific_date: m.to,
        start_time: m.start, end_time: m.end, status: 'active', swap_date: m.from,
        comment: comment || it.comment || '', comment_visibility: comment ? commentVisibility : (it.commentVisibility ?? 'private'),
      };
      if (it.kind === 'recurring') {
        cs.insert('events', {
          user_id: target.id, activity_id: it.activityId, location_id: it.locationId, mode: 'ponctual', specific_date: m.from,
          start_time: it.start, end_time: it.end, status: 'cancelled', swap_date: m.to, comment, comment_visibility: commentVisibility,
          replaces_event_id: it.eventId, replaces_date: m.from,
        });
        cs.insert('events', arriving);
      } else if (it.replaces) {
        cs.update('events', { id: it.eventId }, { status: 'cancelled', swap_date: m.to });
        cs.insert('events', arriving);
      } else {
        cs.update('events', { id: it.eventId }, { specific_date: m.to, start_time: m.start, end_time: m.end, swap_date: m.from,
          ...(comment ? { comment, comment_visibility: commentVisibility } : {}) });
      }
      count[m.from]++;
    }
    const n = (k) => `${count[k]} créneau${count[k] > 1 ? 'x' : ''}`;
    const auditId = cs.commit(a === b
      ? `Échange de créneaux le ${formatFr(a)} (${n(a)}, horaires échangés)`
      : `Échange de créneaux : ${formatFr(a)} ⇄ ${formatFr(b)} (${n(a)} vers le ${formatFr(b)}, ${n(b)} vers le ${formatFr(a)})`);
    return { auditId, moved: moves.length };
  });
}

// ---- A4: copy a week ----------------------------------------------------------------------------

/**
 * "Copier la semaine": the worked slots of one week (one person) become one-off entries of another week, for the
 * same person or another one (admin). With `replace`, what was planned in the target week is cancelled first
 * (« Privé » slots and public holidays are never touched). Slots whose employer is not in the target person's list
 * are skipped and reported. One journal entry.
 *
 * body: { fromUserId?, fromDate, toUserId?, toDate, replace?, comment? }
 */
export function copyWeek(db, ctx, actor, rawBody) {
  const body = asObject(rawBody);
  const source = requireEditableEmployee(db, actor, int(body.fromUserId ?? actor.id, 'fromUserId'));
  const target = requireEditableEmployee(db, actor, int(body.toUserId ?? source.id, 'toUserId'));
  const fromMon = mondayOf(vDate(body.fromDate, 'fromDate')), toMon = mondayOf(vDate(body.toDate, 'toDate'));
  if (source.id === target.id && fromMon === toMon) throw unprocessable('SAME_WEEK', 'Choisissez une autre semaine (ou une autre personne).');
  const replace = body.replace !== undefined ? bool(body.replace, 'replace') : false;
  const comment = body.comment !== undefined ? str(body.comment, 'comment', { max: 500 }) : '';
  if (getSettings(db).noteRequired && !comment) {
    throw unprocessable('NOTE_REQUIRED', 'Un commentaire est obligatoire pour une copie de semaine (règle de l\'association).', { field: 'comment' });
  }
  const privateId = privateActivityId(db);
  const samePerson = source.id === target.id;

  return db.tx(() => {
    const srcDays = expandDays(loadFull(db, [source.id], fromMon, addDays(fromMon, 6)).get(source.id), fromMon, addDays(fromMon, 6));
    const tgtDays = expandDays(loadFull(db, [target.id], toMon, addDays(toMon, 6)).get(target.id), toMon, addDays(toMon, 6));
    const cs = new ChangeSet(db, { actor, action: 'week.copy', targetUserId: target.id, nowIso: ctx.nowIso() });
    const allowed = new Set(db.all('SELECT activity_id FROM user_activities WHERE user_id = ? AND is_active = 1', target.id).map((r) => r.activity_id));
    const skipped = new Set();

    if (replace) {
      for (const d of tgtDays) {
        for (const it of d.items) {
          if (it.activityId === privateId || it.status === 'cancelled' || it.status === 'ferie') continue;
          if (it.kind === 'recurring') {
            cs.insert('events', {
              user_id: target.id, activity_id: it.activityId, location_id: it.locationId, mode: 'ponctual', specific_date: d.date,
              start_time: it.start, end_time: it.end, status: 'cancelled', comment, replaces_event_id: it.eventId, replaces_date: d.date,
            });
          } else if (it.replaces) {
            cs.update('events', { id: it.eventId }, { status: 'cancelled' });
          } else {
            cs.delete('events', { id: it.eventId });
          }
        }
      }
    }
    let count = 0;
    srcDays.forEach((d, i) => {
      for (const it of d.items) {
        if (it.status !== 'active') continue;
        if (it.activityId === privateId && !(samePerson && actor.id === source.id)) continue;
        if (!allowed.has(it.activityId)) { skipped.add(db.get('SELECT name FROM activities WHERE id = ?', it.activityId).name); continue; }
        cs.insert('events', {
          user_id: target.id, activity_id: it.activityId, location_id: it.locationId, mode: 'ponctual', specific_date: addDays(toMon, i),
          start_time: it.start, end_time: it.end, status: 'active',
          comment: comment || (samePerson ? it.comment || '' : ''), comment_visibility: samePerson ? (it.commentVisibility ?? 'private') : 'private',
        });
        count++;
      }
    });
    if (count === 0) throw unprocessable('NOTHING_TO_COPY', 'Aucun créneau travaillé à copier depuis cette semaine' + (skipped.size ? ` (co-employeurs absents de la liste : ${[...skipped].join(', ')})` : '') + '.');
    const who = samePerson ? source.name : `${source.name} → ${target.name}`;
    const auditId = cs.commit(`Semaine du ${formatFr(fromMon)} copiée vers la semaine du ${formatFr(toMon)} (${who}, ${count} créneau${count > 1 ? 'x' : ''}${replace ? ', en remplacement' : ''})`);
    return { auditId, count, skipped: [...skipped] };
  });
}

// ---- D3: import from another calendar --------------------------------------------------------------

export const MAX_IMPORT_ITEMS = 500;

/**
 * "Importer un agenda": the entries the person kept on the review screen become one-off WORKED entries.
 * Always one-off entries (never recurring slots): they can sit on any date, past included, without touching the
 * "future only" rule of the model. An entry identical to an existing one (same day, times and activity) is skipped,
 * so importing the same file twice changes nothing. One journal entry: the whole import is undone in one click.
 *
 * body: { userId?, items: [{ date, start, end, activityId, locationId, comment?, commentVisibility? }] }
 */
export function importEvents(db, ctx, actor, rawBody) {
  const body = asObject(rawBody);
  const target = requireEditableEmployee(db, actor, int(body.userId ?? actor.id, 'userId'));
  if (!Array.isArray(body.items) || body.items.length === 0) throw unprocessable('NOTHING_TO_IMPORT', 'Aucun créneau à importer.');
  if (body.items.length > MAX_IMPORT_ITEMS) throw unprocessable('TOO_MANY_ITEMS', `Un import est limité à ${MAX_IMPORT_ITEMS} créneaux : importez en plusieurs fois.`);
  const noteRequired = getSettings(db).noteRequired;
  const privateId = privateActivityId(db);

  const items = body.items.map((raw, i) => {
    const it = asObject(raw, 'élément de items');
    const where = { field: `items[${i}]` };
    const date = vDate(it.date, 'date');
    const activityId = int(it.activityId, 'activityId'), locationId = int(it.locationId, 'locationId');
    try { checkTimes(it.start, it.end); } catch (e) { e.details = where; throw e; }
    let comment = it.comment !== undefined ? str(it.comment, 'comment', { max: 500 }) : '';
    if (noteRequired && !comment && activityId !== privateId) comment = 'Importé d\'un agenda';
    const commentVisibility = activityId === privateId ? 'private' : (it.commentVisibility !== undefined ? readVisibility(db, it.commentVisibility) : 'private');
    return { date, start: it.start, end: it.end, activityId, locationId, comment, commentVisibility };
  });
  for (const a of new Set(items.map((x) => x.activityId))) { assertMayTouchPrivate(db, actor, target.id, a); checkActivityAllowed(db, target.id, a, null); }
  for (const l of new Set(items.map((x) => x.locationId))) checkLocation(db, l, null);

  return db.tx(() => {
    const cs = new ChangeSet(db, { actor, action: 'import.create', targetUserId: target.id, nowIso: ctx.nowIso() });
    const seen = new Set();
    let created = 0, skipped = 0;
    for (const it of items) {
      const key = `${it.date}|${it.start}|${it.end}|${it.activityId}`;
      const exists = seen.has(key) || db.get(
        `SELECT 1 AS x FROM events WHERE user_id = ? AND mode = 'ponctual' AND specific_date = ? AND start_time = ? AND end_time = ? AND activity_id = ? AND status <> 'cancelled'`,
        target.id, it.date, it.start, it.end, it.activityId);
      seen.add(key);
      if (exists) { skipped++; continue; }
      cs.insert('events', {
        user_id: target.id, activity_id: it.activityId, location_id: it.locationId, mode: 'ponctual', specific_date: it.date,
        start_time: it.start, end_time: it.end, status: 'active', comment: it.comment, comment_visibility: it.commentVisibility,
      });
      created++;
    }
    if (created === 0) return { auditId: null, created, skipped };
    const dates = items.map((x) => x.date).sort();
    const who = db.get('SELECT name FROM v_users WHERE id = ?', target.id).name;
    const auditId = cs.commit(`Import d'agenda pour ${who} : ${created} créneau${created > 1 ? 'x' : ''} du ${formatFr(dates[0])} au ${formatFr(dates[dates.length - 1])}`);
    return { auditId, created, skipped };
  });
}

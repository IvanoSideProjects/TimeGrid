import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ID, ACT } from './helpers.js';

// v1.3 — « Privé », absences (A3), échange de jours (A1), périodes (A2), copie de semaine (A4), notes & visibilité
// par groupes (A6), note obligatoire (A7), règles d'alerte (A8, réglages). Server "today" = Monday 26 Oct 2026.
// Alice (4): Mon 08:30–12:30 Structure Nord (#23) · Tue 13:00–17:00 Usine Sud (#24) · Thu 09–13 Forge Delta odd weeks (#25) · Fri 14–18 Forge Delta even weeks (#26)

const PRIV = 13;
const day = async (client, user, date) => (await client.get(`/api/schedule?user=${user}&from=${date}&to=${date}`)).json.days[0];
const week = async (client, user, monday) => {
  const to = new Date(Date.parse(monday) + 6 * 864e5).toISOString().slice(0, 10);
  return (await client.get(`/api/schedule?user=${user}&from=${monday}&to=${to}`)).json;
};
const recapTotal = async (client, user, from, to) => (await client.get(`/api/recap?user=${user}&from=${from}&to=${to}`)).json.totals;

test('« Privé »: in one\'s own list, never counted, masked for everybody else, changed by the person only', async () => {
  const s = await startServer({ logins: ['alice', 'bob', 'admin'] });
  try {
    const alice = s.as('alice'), bob = s.as('bob'), admin = s.as('admin');
    const meta = (await alice.get('/api/meta')).json;
    assert.equal(meta.privateActivityId, PRIV);
    const mine = (await alice.get('/api/employees')).json.employees;
    assert.ok(mine.find((e) => e.id === ID.alice).activities.some((a) => a.activityId === PRIV && a.isPrivate), 'Privé in my own list');
    assert.ok(!mine.find((e) => e.id === ID.bob).activities.some((a) => a.activityId === PRIV), 'not in other people\'s lists');

    const before = await recapTotal(alice, ID.alice, '2026-10-28', '2026-10-28');
    const r = await alice.post('/api/events', { mode: 'ponctual', date: '2026-10-28', start: '10:00', end: '11:30', activityId: PRIV, locationId: 1, comment: 'médecin', commentVisibility: 'team' });
    assert.equal(r.status, 201, r.text);
    const own = (await day(alice, ID.alice, '2026-10-28')).items.find((i) => i.activityId === PRIV);
    assert.equal(own.counted, false);
    assert.equal(own.comment, 'médecin');
    assert.equal(own.commentVisibility, 'private', 'a Privé note is never opened to others');
    assert.deepEqual(await recapTotal(alice, ID.alice, '2026-10-28', '2026-10-28'), before, 'recap unchanged');
    assert.ok(!(await alice.get('/api/recap?from=2026-10-26&to=2026-11-01')).json.rows.some((row) => row.activityId === PRIV), 'no Privé line in the recap');

    for (const viewer of [bob, admin]) {
      const seen = (await day(viewer, ID.alice, '2026-10-28')).items.find((i) => i.start === '10:00');
      assert.equal(seen.masked, 'private');
      assert.equal(seen.activityId, PRIV);
      assert.equal(seen.locationId, null);
      assert.equal(seen.comment, '');
    }
    const ev = r.json.event.id;
    assert.equal((await admin.put(`/api/events/${ev}`, { start: '09:00' })).json.error?.code, 'PRIVATE_SLOT');
    assert.equal((await admin.del(`/api/events/${ev}`)).status, 403);
    assert.equal((await admin.post('/api/events', { userId: ID.alice, mode: 'ponctual', date: '2026-10-29', start: '10:00', end: '11:00', activityId: PRIV, locationId: 1 })).status, 403);
    assert.equal((await admin.post(`/api/history/${r.json.auditId}/revert`)).json.error?.code, 'PRIVATE_SLOT', 'an admin cannot undo it either');

    // an admin editing the list can neither see nor remove Privé
    const list = (await admin.get(`/api/admin/users/${ID.alice}/activities`)).json.items;
    assert.ok(!list.some((i) => i.activityId === PRIV));
    assert.equal((await admin.put(`/api/admin/users/${ID.alice}/activities`, { items: list.map((i) => ({ activityId: i.activityId })) })).status, 200);
    assert.ok(s.db.get('SELECT is_active FROM user_activities WHERE user_id = ? AND activity_id = ?', ID.alice, PRIV).is_active === 1);
    assert.equal((await admin.patch(`/api/admin/activities/${PRIV}`, { name: 'Perso' })).json.error?.code, 'PRIVATE_ACTIVITY');
    assert.equal((await admin.post('/api/admin/users', { login: 'perso', role: 'coemployeur', activityId: PRIV })).json.error?.code, 'PRIVATE_ACTIVITY');
    assert.equal((await alice.del(`/api/events/${ev}`)).status, 200, 'the person deletes it');
  } finally { await s.close(); }
});

test('absences: types set by an admin, half days split at 13:00, counted or not, « Absent » when the type is hidden', async () => {
  const s = await startServer({ logins: ['alice', 'bob', 'admin'] });
  try {
    const alice = s.as('alice'), bob = s.as('bob'), admin = s.as('admin');
    const types = (await admin.get('/api/admin/absence-types')).json.absenceTypes;
    const T = Object.fromEntries(types.map((t) => [t.name, t]));
    assert.equal(T.Maladie.showDetail, false);
    assert.equal(T['Absence non rémunérée'].counted, false);

    // Monday 2 Nov morning: the 08:30–12:30 slot becomes « Maladie »; Tuesday's afternoon slot is not touched
    const r = await alice.post('/api/leave', { kind: 'absence', absenceTypeId: T.Maladie.id, part: 'am', from: '2026-11-02', to: '2026-11-03' });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.count, 1);
    const mon = (await day(alice, ID.alice, '2026-11-02')).items;
    assert.deepEqual(mon.map((i) => [i.status, i.absenceTypeId, i.counted]), [['absence', T.Maladie.id, true]]);
    assert.equal((await day(alice, ID.alice, '2026-11-03')).items[0].status, 'active');
    const seenByBob = (await day(bob, ID.alice, '2026-11-02')).items[0];
    assert.deepEqual([seenByBob.status, seenByBob.absenceTypeId, seenByBob.absenceHidden], ['absence', null, true]);
    assert.equal((await day(admin, ID.alice, '2026-11-02')).items[0].absenceTypeId, T.Maladie.id, 'admins see the type');
    assert.deepEqual((await recapTotal(alice, ID.alice, '2026-11-02', '2026-11-02')), { baselineMinutes: 240, workedMinutes: 240, congeMinutes: 0, ferieMinutes: 0, absenceMinutes: 240, recupMinutes: 0, deltaMinutes: 0, balance: 'equilibre' });

    // a slot across 13:00 on a half day is split: the absence part and the worked part
    await alice.post('/api/events', { mode: 'ponctual', date: '2026-11-04', start: '10:00', end: '16:00', activityId: ACT.Nord, locationId: 1 });
    assert.equal((await alice.post('/api/leave', { kind: 'absence', absenceTypeId: T['Absence non rémunérée'].id, part: 'am', from: '2026-11-04', to: '2026-11-04' })).status, 201);
    const wed = (await day(alice, ID.alice, '2026-11-04')).items;
    assert.deepEqual(wed.map((i) => [i.start, i.end, i.status, i.counted]), [['10:00', '13:00', 'absence', false], ['13:00', '16:00', 'active', true]]);
    assert.equal((await day(alice, ID.alice, '2026-11-04')).workedMinutes, 180, 'non-counted absence');

    // the single-day dialog can set an absence too
    const tue = (await day(alice, ID.alice, '2026-11-10')).items[0];
    const one = await alice.post('/api/events', { mode: 'ponctual', date: '2026-11-10', start: tue.start, end: tue.end, activityId: tue.activityId, locationId: tue.locationId, status: 'absence', absenceTypeId: T.Formation.id, replaces: { eventId: tue.eventId, date: '2026-11-10' } });
    assert.equal(one.status, 201, one.text);
    assert.equal((await alice.post('/api/events', { mode: 'ponctual', date: '2026-11-12', start: '09:00', end: '10:00', activityId: 1, locationId: 1, status: 'absence' })).status, 422, 'an absence needs its type');

    // archived types are refused; admin changes are logged
    await admin.patch(`/api/admin/absence-types/${T.Formation.id}`, { isActive: false });
    assert.equal((await alice.post('/api/leave', { kind: 'absence', absenceTypeId: T.Formation.id, from: '2026-11-16', to: '2026-11-16' })).json.error?.code, 'UNKNOWN_ABSENCE_TYPE');
    assert.equal((await bob.get('/api/admin/absence-types')).status, 403);
    const created = await admin.post('/api/admin/absence-types', { name: 'Enfant malade', color: '#f97316', counted: true, showDetail: false });
    assert.equal(created.status, 201);
    assert.ok((await alice.get('/api/meta')).json.absenceTypes.some((t) => t.name === 'Enfant malade'));
  } finally { await s.close(); }
});

test('échange de jours: moves and adjusted times in one action, marked on both days, undone in one click', async () => {
  const s = await startServer({ logins: ['alice', 'admin'] });
  try {
    const alice = s.as('alice');
    const before = await recapTotal(alice, ID.alice, '2026-11-09', '2026-11-15');
    const r = await alice.post('/api/swap', {
      dateA: '2026-11-09', dateB: '2026-11-10', comment: 'réunion Usine Sud le lundi',
      moves: [{ eventId: 23, from: '2026-11-09', start: '13:30', end: '17:30' }, { eventId: 24, from: '2026-11-10', start: '08:00', end: '12:00' }],
    });
    assert.equal(r.status, 201, r.text);
    const mon = (await day(alice, ID.alice, '2026-11-09')).items, tue = (await day(alice, ID.alice, '2026-11-10')).items;
    const live = (items) => items.filter((i) => i.status !== 'cancelled').map((i) => [i.activityId, i.start, i.end, i.swapDate]);
    assert.deepEqual(live(mon), [[ACT.Sud, '08:00', '12:00', '2026-11-10']]);
    assert.deepEqual(live(tue), [[ACT.Nord, '13:30', '17:30', '2026-11-09']]);
    assert.deepEqual(mon.filter((i) => i.status === 'cancelled').map((i) => [i.eventId === undefined, i.swapDate]), [[false, '2026-11-10']]);
    assert.deepEqual(await recapTotal(alice, ID.alice, '2026-11-09', '2026-11-15'), before, 'same hours per employer over the week');
    assert.equal(s.db.get('SELECT count(*) AS n FROM audit_log WHERE action = ?', 'swap.create').n, 1);

    // swapping something that is not worked any more is refused, and the whole action rolls back
    assert.equal((await alice.post('/api/swap', { dateA: '2026-11-09', dateB: '2026-11-11', moves: [{ eventId: 23, from: '2026-11-09', start: '08:30', end: '12:30' }] })).json.error?.code, 'NOT_SWAPPABLE');
    assert.equal((await alice.post('/api/swap', { dateA: '2026-11-09', dateB: '2026-11-09', moves: [] })).json.error?.code, 'NOTHING_TO_SWAP', 'the same day is allowed, but something must be chosen');

    assert.equal((await alice.post(`/api/history/${r.json.auditId}/revert`)).status, 200);
    assert.deepEqual(live((await day(alice, ID.alice, '2026-11-09')).items), [[ACT.Nord, '08:30', '12:30', null]]);
    assert.deepEqual(live((await day(alice, ID.alice, '2026-11-10')).items), [[ACT.Sud, '13:00', '17:00', null]]);
  } finally { await s.close(); }
});

test('échange de créneaux le même jour: two slots exchange their times, hours per co-employeur kept, undone in one click', async () => {
  const s = await startServer({ logins: ['alice'] });
  try {
    const alice = s.as('alice');
    const mon = '2026-11-09';
    const loc = (await day(alice, ID.alice, mon)).items[0].locationId;
    const extra = await alice.post('/api/events', { mode: 'ponctual', date: mon, activityId: ACT.Sud, locationId: loc, start: '13:00', end: '17:00' });
    assert.equal(extra.status, 201, extra.text);
    const before = await recapTotal(alice, ID.alice, mon, mon);
    const live = (items) => items.filter((i) => i.status !== 'cancelled').map((i) => [i.activityId, i.start, i.end, i.swapDate]);

    const r = await alice.post('/api/swap', {
      dateA: mon, dateB: mon,
      moves: [{ eventId: 23, from: mon, start: '13:00', end: '17:00' }, { eventId: extra.json.event.id, from: mon, start: '08:30', end: '12:30' }],
    });
    assert.equal(r.status, 201, r.text);
    assert.deepEqual(live((await day(alice, ID.alice, mon)).items), [[ACT.Sud, '08:30', '12:30', mon], [ACT.Nord, '13:00', '17:00', mon]]);
    assert.deepEqual(await recapTotal(alice, ID.alice, mon, mon), before, 'same model and counted hours');
    assert.match(s.db.get('SELECT summary FROM audit_log WHERE id = ?', r.json.auditId).summary, /^Échange de créneaux le /);

    assert.equal((await alice.post(`/api/history/${r.json.auditId}/revert`)).status, 200);
    assert.deepEqual(live((await day(alice, ID.alice, mon)).items), [[ACT.Nord, '08:30', '12:30', null], [ACT.Sud, '13:00', '17:00', null]]);
  } finally { await s.close(); }
});

test('note obligatoire (A7) and the planning rules are administrator settings', async () => {
  const s = await startServer({ logins: ['alice', 'admin'] });
  try {
    const alice = s.as('alice'), admin = s.as('admin');
    assert.equal((await alice.put('/api/admin/settings', { noteRequired: true })).status, 403);
    const set = await admin.put('/api/admin/settings', { noteRequired: true, alerts: { restHours: 12, lateAfter: null } });
    assert.equal(set.status, 200, set.text);
    assert.deepEqual(set.json.alerts, { overlap: true, restHours: 12, maxDayHours: 10, maxWeekHours: 48, lateAfter: null });
    assert.deepEqual((await alice.get('/api/meta')).json.rules.noteRequired, true);

    const base = { mode: 'ponctual', date: '2026-10-28', start: '09:00', end: '10:00', activityId: ACT.Nord, locationId: 1 };
    assert.equal((await alice.post('/api/events', base)).json.error?.code, 'NOTE_REQUIRED');
    assert.equal((await alice.post('/api/events', { ...base, comment: 'renfort' })).status, 201);
    assert.equal((await alice.post('/api/events', { ...base, date: '2026-10-29', activityId: PRIV })).status, 201, 'not for Privé');
    assert.equal((await alice.post('/api/events', { mode: 'ponctual', date: '2026-10-26', status: 'cancelled', start: '08:30', end: '12:30', activityId: 1, locationId: 1, replaces: { eventId: 23, date: '2026-10-26' } })).status, 201, 'not for a cancellation');
    assert.equal((await alice.post('/api/swap', { dateA: '2026-11-09', dateB: '2026-11-10', moves: [{ eventId: 23, from: '2026-11-09', start: '08:30', end: '12:30' }] })).json.error?.code, 'NOTE_REQUIRED');
    assert.equal((await admin.put('/api/admin/settings', { alerts: { restHours: 99 } })).status, 422);
    assert.ok(s.db.get("SELECT 1 AS x FROM audit_log WHERE action = 'settings.update'"));
  } finally { await s.close(); }
});

test('périodes (A2): a seasonal timetable replaces the usual one between two dates, the past only after confirmation', async () => {
  const s = await startServer({ logins: ['alice', 'admin'] });
  try {
    const alice = s.as('alice');
    const early = await alice.post('/api/periods', { name: 'Trop tôt', from: '2026-10-01', to: '2026-12-31' });
    assert.equal(early.status, 409);
    assert.equal(early.json.error?.code, 'PAST_CONFIRM', 'a period starting in the past needs a confirmation');
    assert.equal(early.json.error.details.from, '2026-10-01');
    assert.equal(s.db.get('SELECT count(*) AS n FROM periods').n, 0, 'nothing written before the confirmation');
    const r = await alice.post('/api/periods', { name: 'Saison', from: '2026-11-16', to: '2026-11-29' });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.copied, 4, 'starts from a copy of the usual timetable');
    const pid = r.json.period.id;
    assert.equal((await alice.post('/api/periods', { name: 'Chevauche', from: '2026-11-25', to: '2026-12-05' })).json.error?.code, 'PERIOD_OVERLAP');

    // a slot added to the period's timetable exists only inside the period
    const add = await alice.post('/api/events', { mode: 'weekly', dayOfWeek: 2, referenceDate: '2026-11-18', periodId: pid, start: '09:00', end: '12:00', activityId: ACT.Nord, locationId: 1 });
    assert.equal(add.status, 201, add.text);
    const w47 = await week(alice, ID.alice, '2026-11-16');
    assert.ok(w47.days[2].items.some((i) => i.start === '09:00' && i.periodId === pid));
    assert.ok(w47.days.every((d) => d.periodId === pid));
    assert.deepEqual(w47.periods.map((p) => p.name), ['Saison']);
    const w49 = await week(alice, ID.alice, '2026-11-30');
    assert.ok(!w49.days[2].items.length && w49.days.every((d) => d.periodId === null), 'after the period: the usual timetable');
    // removing a usual slot during the period changes nothing inside it (the period has its own copy)
    await alice.del(`/api/events/23?referenceDate=2026-11-16`);
    assert.ok((await day(alice, ID.alice, '2026-11-23')).items.some((i) => i.activityId === ACT.Nord), 'period copy still there');
    assert.ok(!(await day(alice, ID.alice, '2026-11-30')).items.length, 'usual Monday slot ended');

    // the period has started: moving its start needs a confirmation; deleting it ends it yesterday
    s.clock.set('2026-11-20T10:00:00Z');
    await s.login('alice');                                       // 25 days later: the old session has expired
    const move = await alice.patch(`/api/periods/${pid}`, { from: '2026-11-18' });
    assert.equal(move.json.error?.code, 'PAST_CONFIRM');
    assert.deepEqual(move.json.error.details, { from: '2026-11-16', to: '2026-11-19', oneOffs: 0 });
    assert.equal(s.db.get('SELECT date_from FROM periods WHERE id = ?', pid).date_from, '2026-11-16', 'unchanged until confirmed');
    const del = await alice.del(`/api/periods/${pid}`);
    assert.equal(del.status, 200, del.text);
    assert.equal(del.json.deleted, false);
    assert.equal(s.db.get('SELECT date_to FROM periods WHERE id = ?', pid).date_to, '2026-11-19');
    assert.ok((await day(alice, ID.alice, '2026-11-18')).items.some((i) => i.start === '09:00'), 'the past keeps the period');
    assert.ok(!(await day(alice, ID.alice, '2026-11-25')).items.some((i) => i.start === '09:00'), 'the future goes back to the usual timetable');

    // a period that has not started is deleted for good, and its creation can be undone
    const p2 = await alice.post('/api/periods', { name: 'Hiver', from: '2026-12-07', to: '2026-12-20', copyUsual: true });
    assert.equal((await alice.post(`/api/history/${p2.json.auditId}/revert`)).status, 200);
    assert.equal(s.db.get('SELECT count(*) AS n FROM periods WHERE name = ?', 'Hiver').n, 0);
    assert.equal(s.db.get('SELECT count(*) AS n FROM events WHERE period_id IS NOT NULL AND period_id <> ?', pid).n, 0);
  } finally { await s.close(); }
});

test('copier une semaine (A4): to another week or another person, employers outside the list skipped', async () => {
  const s = await startServer({ logins: ['alice', 'admin', 'bob'] });
  try {
    const alice = s.as('alice'), admin = s.as('admin');
    const r = await alice.post('/api/copy-week', { fromDate: '2026-10-26', toDate: '2026-12-07', replace: true });
    assert.equal(r.status, 201, r.text);
    const w = await week(alice, ID.alice, '2026-12-07');
    const live = w.days.flatMap((d) => d.items.filter((i) => i.status !== 'cancelled').map((i) => [d.weekday, i.kind, i.start]));
    assert.deepEqual(live, [[0, 'ponctual', '08:30'], [1, 'ponctual', '13:00'], [4, 'ponctual', '14:00']], 'the week of 26 Oct, as one-off entries');
    assert.equal(w.days.reduce((t, d) => t + d.workedMinutes, 0), 12 * 60);
    assert.equal((await alice.post('/api/copy-week', { fromDate: '2026-10-26', toDate: '2026-10-28' })).json.error?.code, 'SAME_WEEK');
    assert.equal((await alice.post('/api/copy-week', { fromDate: '2026-10-26', toUserId: ID.bob, toDate: '2026-12-07' })).status, 403, 'only an admin copies to someone else');

    const toBob = await admin.post('/api/copy-week', { fromUserId: ID.alice, fromDate: '2026-10-26', toUserId: ID.bob, toDate: '2026-12-14' });
    assert.equal(toBob.status, 201, toBob.text);
    assert.deepEqual(toBob.json.skipped, ['Usine Sud'], 'Bob does not work for Usine Sud');
    assert.equal(toBob.json.count, 2);
  } finally { await s.close(); }
});

test('visibility by groups (A6): notes opened to a group, timetable level per group, default level', async () => {
  const s = await startServer({ logins: ['alice', 'bob', 'charlie', 'admin', 'nord'] });
  try {
    const alice = s.as('alice'), bob = s.as('bob'), charlie = s.as('charlie'), admin = s.as('admin'), nord = s.as('nord');
    const g = await admin.post('/api/admin/groups', { name: 'Bureau', color: '#0ea5e9', memberIds: [ID.bob] });
    assert.equal(g.status, 201, g.text);
    const gid = g.json.id;
    assert.deepEqual((await bob.get('/api/meta')).json.myGroupIds, [gid]);

    await alice.post('/api/events', { mode: 'ponctual', date: '2026-10-28', start: '09:00', end: '10:00', activityId: 1, locationId: 1, comment: 'pour le bureau', commentVisibility: `group:${gid}` });
    await alice.post('/api/events', { mode: 'ponctual', date: '2026-10-28', start: '15:00', end: '16:00', activityId: 1, locationId: 1, comment: 'pour tous', commentVisibility: 'team' });
    const notes = async (c) => (await day(c, ID.alice, '2026-10-28')).items.map((i) => i.comment);
    assert.deepEqual(await notes(bob), ['pour le bureau', 'pour tous']);
    assert.deepEqual(await notes(charlie), ['', 'pour tous']);
    assert.equal((await alice.post('/api/events', { mode: 'ponctual', date: '2026-10-29', start: '09:00', end: '10:00', activityId: 1, locationId: 1, commentVisibility: 'group:999' })).status, 422);

    // timetable level: the default for everybody, then a group rule
    assert.equal((await admin.put('/api/admin/settings', { visibilityDefault: 'busy' })).status, 200);
    const busy = (await day(charlie, ID.alice, '2026-10-26')).items[0];
    assert.deepEqual([busy.masked, busy.activityId, busy.locationId], ['busy', null, null]);
    assert.equal((await day(charlie, ID.alice, '2026-10-26')).workedMinutes, null, 'no hours either');
    assert.equal((await day(alice, ID.alice, '2026-10-26')).items[0].masked, null, 'oneself: full detail');
    await alice.post('/api/periods', { name: 'Saison', from: '2026-11-16', to: '2026-11-29', copyUsual: false });
    const sched = async (c) => (await c.get(`/api/schedule?user=${ID.alice}&from=2026-11-16&to=2026-11-16`)).json;
    assert.equal((await sched(alice)).periods.length, 1);
    assert.deepEqual([(await sched(charlie)).periods, (await sched(charlie)).days[0].periodId], [[], null], 'period names are detail too');
    assert.deepEqual((await charlie.get(`/api/periods?user=${ID.alice}`)).json.periods, []);
    await admin.patch(`/api/admin/groups/${gid}`, { scheduleLevel: 'full' });
    assert.equal((await day(bob, ID.alice, '2026-10-26')).items[0].activityId, ACT.Nord, 'the group opens it');
    // a co-employeur always sees its own employer's slots in full, the rest per its level
    const sec = (await week(nord, ID.alice, '2026-10-26')).days;
    assert.equal(sec[0].items[0].activityId, ACT.Nord);
    assert.equal(sec[1].items[0].masked, 'busy', 'Usine Sud slot: « Indisponible » for Structure Nord');

    // 'none': only oneself
    const ext = await admin.post('/api/admin/groups', { name: 'Externes', scheduleLevel: 'none', memberIds: [ID.charlie] });
    assert.equal(ext.status, 201);
    assert.equal((await admin.put('/api/admin/settings', { visibilityDefault: 'full' })).status, 200);
    assert.deepEqual((await charlie.get('/api/employees')).json.employees.map((e) => e.id), [ID.charlie]);
    assert.equal((await charlie.get(`/api/schedule?user=${ID.alice}&from=2026-10-26&to=2026-10-26`)).status, 404);
    assert.deepEqual((await charlie.get('/api/global?date=2026-10-26')).json.employees.map((e) => e.id), [ID.charlie]);
    // deleting a group makes its notes private again
    assert.equal((await admin.del(`/api/admin/groups/${gid}`)).json.notesMadePrivate, 1);
    assert.deepEqual(await notes(bob), ['', 'pour tous']);
  } finally { await s.close(); }
});

test('périodes: a confirmed period in the past takes over those days, and a one-off made there follows its copy', async () => {
  const s = await startServer({ logins: ['alice'] });                    // today = Mon 26 Oct 2026
  try {
    const alice = s.as('alice');
    const cancel = await alice.post('/api/events', { mode: 'ponctual', date: '2026-10-19', status: 'cancelled', start: '08:30', end: '12:30',
      activityId: ACT.Nord, locationId: 1, replaces: { eventId: 23, date: '2026-10-19' } });
    assert.equal(cancel.status, 201, cancel.text);
    const before = await recapTotal(alice, ID.alice, '2026-10-12', '2026-10-25');
    const r = await alice.post('/api/periods', { name: 'Rattrapage', from: '2026-10-12', to: '2026-10-25', confirmPast: true });
    assert.equal(r.status, 201, r.text);
    const followed = s.db.get('SELECT replaces_event_id AS e FROM events WHERE id = ?', cancel.json.event.id).e;
    assert.equal(s.db.get('SELECT period_id AS p FROM events WHERE id = ?', followed).p, r.json.period.id, 'the cancellation now replaces the period copy');
    assert.ok(!(await day(alice, ID.alice, '2026-10-19')).items.some((i) => i.activityId === ACT.Nord && i.status === 'active'), 'still cancelled');
    assert.deepEqual(await recapTotal(alice, ID.alice, '2026-10-12', '2026-10-25'), before, 'a copy of the usual timetable: same hours');
  } finally { await s.close(); }
});

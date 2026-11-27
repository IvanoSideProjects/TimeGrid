import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ID, ACT } from './helpers.js';

const week = (s, who, userId, from, to, view = 'actual') => s.as(who).get(`/api/schedule?user=${userId}&from=${from}&to=${to}&view=${view}`).then((r) => r.json);
const itemsOn = (sched, date) => sched.days.find((d) => d.date === date).items;
const row = (s, id) => s.db.get('SELECT * FROM events WHERE id = ?', id);
const recapMinutes = (s, who, userId, from, to) => s.as(who).get(`/api/recap?user=${userId}&from=${from}&to=${to}`).then((r) => [r.json.totals.baselineMinutes, r.json.totals.workedMinutes]);

test('editing a weekly slot from this week closes the old one yesterday and opens a new one today; the past is untouched', async () => {
  const s = await startServer({ logins: ['delphine'] });                  // today = Mon 26 Oct 2026
  const before = await recapMinutes(s, 'delphine', 1, '2026-10-12', '2026-10-25');
  const r = await s.as('delphine').put('/api/events/1', { start: '09:00', referenceDate: '2026-10-26' });
  assert.equal(r.status, 200);
  assert.equal(r.json.effectiveFrom, '2026-10-26');
  assert.notEqual(r.json.event.id, 1, 'a NEW slot, so the old one keeps describing the past');
  assert.equal(row(s, 1).valid_to, '2026-10-25');
  assert.equal(row(s, 1).start_time, '08:30');
  assert.equal(r.json.event.valid_from, '2026-10-26');
  assert.equal(r.json.event.valid_to, null);

  const sched = await week(s, 'delphine', 1, '2026-10-19', '2026-11-08');
  assert.equal(itemsOn(sched, '2026-10-19')[0].start, '08:30', 'last Monday: unchanged');
  assert.equal(itemsOn(sched, '2026-10-26')[0].start, '09:00', 'this Monday: new');
  assert.equal(itemsOn(sched, '2026-11-02')[0].start, '09:00');
  assert.deepEqual(await recapMinutes(s, 'delphine', 1, '2026-10-12', '2026-10-25'), before, 'past recap did not move by one minute');
  await s.close();
});

test('mid-week the change starts TODAY, not on Monday: the days already gone keep their old hours', async () => {
  const s = await startServer({ logins: ['delphine'], now: '2026-10-28T09:00:00Z' });           // Wednesday
  const r = await s.as('delphine').put('/api/events/3', { end: '14:00', referenceDate: '2026-10-27' });   // Tuesday slot, week on screen = this week
  assert.equal(r.status, 200);
  assert.equal(r.json.effectiveFrom, '2026-10-28');
  const sched = await week(s, 'delphine', 1, '2026-10-27', '2026-11-03');
  assert.equal(itemsOn(sched, '2026-10-27').find((i) => i.activityId === ACT.Sigma && i.start === '08:30').end, '13:00', 'Tuesday already passed');
  assert.equal(itemsOn(sched, '2026-11-03').find((i) => i.activityId === ACT.Sigma && i.start === '08:30').end, '14:00', 'next Tuesday changed');
  await s.close();
});

test('the week on screen is the reference: a future week starts the change on that week\'s Monday', async () => {
  const s = await startServer({ logins: ['delphine'] });
  const r = await s.as('delphine').put('/api/events/5', { end: '13:00', referenceDate: '2026-11-12' });   // looking at the week of 9 Nov
  assert.equal(r.json.effectiveFrom, '2026-11-09');
  const sched = await week(s, 'delphine', 1, '2026-10-26', '2026-11-15');
  const thursday = (d) => itemsOn(sched, d).find((i) => i.activityId === ACT.Zeta && i.start === '08:30').end;
  assert.deepEqual([thursday('2026-10-29'), thursday('2026-11-05'), thursday('2026-11-12')], ['12:30', '12:30', '13:00']);
  await s.close();
});

test('a template change that reaches a past week first asks for a confirmation (create, edit or delete)', async () => {
  const s = await startServer({ logins: ['delphine', 'admin'] });
  const eventsBefore = s.db.get('SELECT count(*) AS n FROM events').n;
  const attempts = [
    await s.as('delphine').put('/api/events/1', { start: '09:00', referenceDate: '2026-10-19' }),
    await s.as('delphine').del('/api/events/1?referenceDate=2026-10-20'),
    await s.as('delphine').post('/api/events', { mode: 'weekly', dayOfWeek: 4, start: '07:00', end: '08:00', activityId: ACT.Delta, locationId: 2, referenceDate: '2026-10-05' }),
    await s.as('admin').put('/api/events/1', { start: '09:00', referenceDate: '2026-10-19' }),     // an admin too
  ];
  for (const r of attempts) {
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'PAST_CONFIRM');
    assert.match(r.json.error.message, /jours passés/);
    assert.equal(r.json.error.details.to, '2026-10-25', 'up to yesterday');
  }
  assert.equal(attempts[2].json.error.details.from, '2026-10-05');
  assert.equal(s.db.get('SELECT count(*) AS n FROM events').n, eventsBefore);
  assert.equal(row(s, 1).valid_to, null);
  assert.equal(s.db.get('SELECT count(*) AS n FROM audit_log').n, 0, 'an unconfirmed change leaves no trace');
  await s.close();
});

test('confirmed: editing a slot from a past week rewrites that week on, and the past recap follows', async () => {
  const s = await startServer({ logins: ['delphine'] });                  // today = Mon 26 Oct 2026
  const before = await recapMinutes(s, 'delphine', 1, '2026-10-12', '2026-10-18');
  const r = await s.as('delphine').put('/api/events/1', { start: '09:00', referenceDate: '2026-10-19', confirmPast: true });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.effectiveFrom, '2026-10-19');
  assert.equal(row(s, 1).valid_to, '2026-10-18');
  const sched = await week(s, 'delphine', 1, '2026-10-12', '2026-10-26');
  assert.equal(itemsOn(sched, '2026-10-12')[0].start, '08:30', 'two weeks ago: unchanged');
  assert.equal(itemsOn(sched, '2026-10-19')[0].start, '09:00', 'last week: changed');
  assert.deepEqual(await recapMinutes(s, 'delphine', 1, '2026-10-12', '2026-10-18'), before, 'the week before the change did not move');

  const del = await s.as('delphine').del('/api/events/2?referenceDate=2026-10-12&confirmPast=1');
  assert.equal(del.status, 200, del.text);
  assert.equal(row(s, 2).valid_to, '2026-10-11');
  await s.close();
});

test('a slot has a start and an end date: changing only them edits the slot in place, past days after confirmation', async () => {
  const s = await startServer({ logins: ['delphine'] });                  // today = Mon 26 Oct 2026
  const future = await s.as('delphine').put('/api/events/1', { validTo: '2026-12-31' });
  assert.equal(future.status, 200, future.text);
  assert.equal(future.json.event.id, 1, 'no split: the same slot');
  assert.equal(row(s, 1).valid_to, '2026-12-31');
  const sched = await week(s, 'delphine', 1, '2026-12-28', '2027-01-10');
  assert.ok(itemsOn(sched, '2026-12-28').length && !itemsOn(sched, '2027-01-04').some((i) => i.eventId === 1), 'ends on 31 Dec');

  assert.equal((await s.as('delphine').put('/api/events/1', { validTo: '2026-10-11' })).json.error.code, 'PAST_CONFIRM');
  const ok = await s.as('delphine').put('/api/events/1', { validTo: '2026-10-11', confirmPast: true });
  assert.equal(ok.status, 200, ok.text);
  assert.ok(!itemsOn(await week(s, 'delphine', 1, '2026-10-12', '2026-10-18'), '2026-10-12').some((i) => i.eventId === 1));

  const bad = await s.as('delphine').put('/api/events/1', { validFrom: '2026-11-01', validTo: '2026-10-01', confirmPast: true });
  assert.equal(bad.json.error.code, 'INVALID_RANGE');
  const created = await s.as('delphine').post('/api/events', { mode: 'weekly', dayOfWeek: 4, start: '07:00', end: '08:00', activityId: ACT.Delta, locationId: 2, validFrom: '2026-11-05', validTo: '2026-11-26' });
  assert.equal(created.status, 201, created.text);
  assert.deepEqual([created.json.event.valid_from, created.json.event.valid_to], ['2026-11-05', '2026-11-26']);
  await s.close();
});

test('the confirmation counts stand-alone one-off entries already on the past days of the slot', async () => {
  const s = await startServer({ logins: ['delphine'] });
  const add = await s.as('delphine').post('/api/events', { mode: 'ponctual', date: '2026-10-19', start: '14:00', end: '15:00', activityId: ACT.Delta, locationId: 2 });
  assert.equal(add.status, 201, add.text);
  const r = await s.as('delphine').put('/api/events/1', { start: '09:00', referenceDate: '2026-10-19' });
  assert.equal(r.json.error.code, 'PAST_CONFIRM');
  assert.equal(row(s, 1).day_of_week, 0, 'slot 1 is on Mondays, like 19 Oct');
  assert.equal(r.json.error.details.oneOffs, 1);
  assert.match(r.json.error.message, /1 saisie ponctuelle existe/);
  await s.close();
});

test('the current week is NOT "the past": looking at it is allowed, and the change starts today', async () => {
  const s = await startServer({ logins: ['delphine'], now: '2026-10-30T09:00:00Z' });     // Friday
  const r = await s.as('delphine').put('/api/events/1', { start: '09:00', referenceDate: '2026-10-26' });
  assert.equal(r.status, 200);
  assert.equal(r.json.effectiveFrom, '2026-10-30');
  await s.close();
});

test('deleting a weekly slot from a future week ends it there; earlier weeks keep it', async () => {
  const s = await startServer({ logins: ['delphine'] });
  const before = await recapMinutes(s, 'delphine', 1, '2026-10-12', '2026-11-08');
  const r = await s.as('delphine').del('/api/events/2?referenceDate=2026-11-09');
  assert.equal(r.status, 200);
  assert.equal(row(s, 2).valid_to, '2026-11-08');
  const sched = await week(s, 'delphine', 1, '2026-11-02', '2026-11-09');
  assert.ok(itemsOn(sched, '2026-11-02').some((i) => i.start === '13:30'));
  assert.ok(!itemsOn(sched, '2026-11-09').some((i) => i.start === '13:30'));
  assert.deepEqual(await recapMinutes(s, 'delphine', 1, '2026-10-12', '2026-11-08'), before);
  assert.equal((await s.as('delphine').del('/api/events/2?referenceDate=2026-11-16')).json.error.code, 'SLOT_ENDED');
  await s.close();
});

test('a slot that has not started yet is edited in place, and really removed when deleted (the journal keeps it)', async () => {
  const s = await startServer({ logins: ['delphine'] });
  const c = await s.as('delphine').post('/api/events', { mode: 'weekly', dayOfWeek: 4, start: '07:00', end: '08:00', activityId: ACT.Delta, locationId: 2, referenceDate: '2026-11-16' });
  assert.equal(c.json.event.valid_from, '2026-11-16');
  const id = c.json.event.id;
  const u = await s.as('delphine').put(`/api/events/${id}`, { start: '07:30', referenceDate: '2026-11-09' });
  assert.equal(u.json.event.id, id, 'same row, nothing in the past to protect');
  assert.equal(row(s, id).start_time, '07:30');
  assert.equal(row(s, id).valid_from, '2026-11-16', 'it still starts when it was meant to');
  await s.as('delphine').del(`/api/events/${id}?referenceDate=2026-11-09`);
  assert.equal(row(s, id), undefined);
  assert.equal(s.db.get("SELECT count(*) AS n FROM audit_changes WHERE op = 'delete' AND table_name = 'events'").n, 1);
  await s.close();
});

test('ponctual changes that replace an edited slot follow the new slot, or are detached when it no longer happens that day', async () => {
  const s = await startServer({ logins: ['delphine'] });
  const c = s.as('delphine');
  const p = await c.post('/api/events', { mode: 'ponctual', date: '2026-11-02', start: '08:30', end: '12:30', activityId: ACT.Delta, locationId: 2, status: 'cancelled', replaces: { eventId: 1, date: '2026-11-02' } });
  assert.equal(p.status, 201);
  const pid = p.json.event.id;
  const u = await c.put('/api/events/1', { start: '09:00', referenceDate: '2026-10-26' });
  const newId = u.json.event.id;
  assert.equal(row(s, pid).replaces_event_id, newId, 'follows the new slot');
  assert.equal(row(s, pid).replaces_date, '2026-11-02');
  const day = itemsOn(await week(s, 'delphine', 1, '2026-11-02', '2026-11-02'), '2026-11-02');
  assert.deepEqual(day.filter((i) => i.kind === 'recurring').map((i) => i.start), ['13:30'], 'the new 09:00 slot is replaced (cancelled) that day, the afternoon one is not');

  await c.put(`/api/events/${newId}`, { dayOfWeek: 2, referenceDate: '2026-10-26' });                 // Monday -> Wednesday
  assert.equal(row(s, pid).replaces_event_id, null, 'no Monday slot any more: detached');
  assert.equal(row(s, pid).replaces_date, null);
  assert.equal(row(s, pid).status, 'cancelled', 'nothing the user entered is lost');
  await s.close();
});

test('bi-weekly edit without saying which parity keeps the rhythm exactly, also across the year boundary', async () => {
  const s = await startServer({ logins: ['delphine'] });
  const c = s.as('delphine');
  const before = await week(s, 'delphine', 1, '2026-10-26', '2026-12-27', 'template');
  const wedBefore = before.days.filter((d) => d.items.some((i) => i.activityId === ACT.Gamma)).map((d) => d.date);

  const u1 = await c.put('/api/events/7', { start: '09:00', referenceDate: '2026-10-28' });              // slot 7 = even weeks, Wednesday
  assert.equal(u1.status, 200);
  assert.equal(u1.json.event.cycle_anchor, '2026-10-26');
  assert.equal(u1.json.event.mode, 'biweekly_even');
  const after = await week(s, 'delphine', 1, '2026-10-26', '2026-12-27', 'template');
  assert.deepEqual(after.days.filter((d) => d.items.some((i) => i.activityId === ACT.Gamma)).map((d) => d.date), wedBefore, 'same weeks');
  assert.equal(itemsOn(after, '2026-10-28').find((i) => i.activityId === ACT.Gamma).start, '09:00');

  // January 2027: the slot now shows up in ISO-odd weeks. Editing it from there must not flip it.
  s.clock.set('2027-01-05T09:00:00Z');
  await s.login('delphine');                                                // (the old session idled out during the time travel: correct)
  const u2 = await c.put(`/api/events/${u1.json.event.id}`, { end: '12:45', referenceDate: '2027-01-06' });
  assert.equal(u2.status, 200);
  assert.equal(u2.json.event.mode, 'biweekly_odd', 'labelled as the calendar shows it where it appears now');
  assert.equal(u2.json.event.cycle_anchor, '2027-01-04');
  const jan = await week(s, 'delphine', 1, '2027-01-04', '2027-01-24', 'template');
  assert.deepEqual(jan.days.filter((d) => d.items.some((i) => i.activityId === ACT.Gamma)).map((d) => d.date), ['2027-01-06', '2027-01-20']);

  // Explicitly choosing the OTHER parity is a real change of weeks
  const u3 = await c.put(`/api/events/${u2.json.event.id}`, { mode: 'biweekly_even', referenceDate: '2027-01-06' });
  assert.equal(u3.json.event.cycle_anchor, '2027-01-11');
  const flipped = await week(s, 'delphine', 1, '2027-01-04', '2027-01-24', 'template');
  assert.deepEqual(flipped.days.filter((d) => d.items.some((i) => i.activityId === ACT.Gamma)).map((d) => d.date), ['2027-01-13']);
  await s.close();
});

test('weekly -> bi-weekly: the parity typed is relative to the week on screen', async () => {
  const s = await startServer({ logins: ['delphine'] });
  const r = await s.as('delphine').put('/api/events/5', { mode: 'biweekly_odd', referenceDate: '2026-11-03' });   // looking at W45 (odd)
  assert.equal(r.json.event.cycle_anchor, '2026-11-02');
  assert.equal(r.json.event.valid_from, '2026-11-02');
  const sched = await week(s, 'delphine', 1, '2026-10-26', '2026-11-22');
  const thursdays = sched.days.filter((d) => d.items.some((i) => i.activityId === ACT.Zeta && i.start === '08:30')).map((d) => d.date);
  assert.deepEqual(thursdays, ['2026-10-29', '2026-11-05', '2026-11-19'], 'every week until the change, then every second week starting with the odd week 45');
  await s.close();
});

test('an edit that changes nothing is a no-op: no new row, no journal entry', async () => {
  const s = await startServer({ logins: ['delphine'] });
  const n = s.db.get('SELECT count(*) AS n FROM events').n;
  const r = await s.as('delphine').put('/api/events/1', { start: '08:30', end: '12:30', referenceDate: '2026-10-26' });
  assert.equal(r.status, 200);
  assert.equal(r.json.auditId, null);
  assert.equal(s.db.get('SELECT count(*) AS n FROM events').n, n);
  assert.equal(s.db.get('SELECT count(*) AS n FROM audit_log').n, 0);
  await s.close();
});

test('who may edit what, and what is validated', async () => {
  const s = await startServer({ logins: ['delphine', 'eliott', 'admin', 'nord'] });
  const ok = { mode: 'ponctual', date: '2026-11-03', start: '09:00', end: '10:00', activityId: ACT.Delta, locationId: 2 };
  assert.equal((await s.as('eliott').post('/api/events', { ...ok, userId: ID.delphine })).status, 403, 'a user cannot write into somebody else\'s timetable');
  assert.equal((await s.as('eliott').put('/api/events/1', { start: '09:00' })).status, 403);
  assert.equal((await s.as('eliott').del('/api/events/1')).status, 403);
  assert.equal((await s.as('admin').post('/api/events', { ...ok, userId: ID.delphine })).status, 201, 'an admin can');
  assert.equal((await s.as('nord').post('/api/events', { ...ok, userId: ID.delphine })).status, 403, 'a co-employeur is read-only');
  assert.equal((await s.as('nord').put('/api/events/1', { start: '09:00' })).status, 403);
  assert.equal((await s.as('nord').del('/api/events/1')).status, 403);

  const c = s.as('delphine');
  const code = async (body) => (await c.post('/api/events', { ...ok, ...body })).json.error?.code;
  assert.equal(await code({ activityId: ACT.Sud }), 'ACTIVITY_NOT_IN_LIST', 'only employers of her own list');
  assert.equal(await code({ locationId: 99 }), 'UNKNOWN_LOCATION');
  assert.equal(await code({ start: '10:00', end: '09:00' }), 'INVALID_TIMES');
  assert.equal(await code({ start: '09:00', end: '09:00' }), 'INVALID_TIMES');
  assert.equal(await code({ start: '9:00' }), 'INVALID_FIELD');
  assert.equal(await code({ end: '24:30' }), 'INVALID_FIELD');
  assert.equal(await code({ date: '2026-02-30' }), 'INVALID_FIELD');
  assert.equal(await code({ status: 'maybe' }), 'INVALID_FIELD');
  assert.equal(await code({ mode: 'sometimes' }), 'INVALID_FIELD');
  assert.equal(await code({ comment: 'x'.repeat(501) }), 'INVALID_FIELD');
  assert.equal(await code({ replaces: { eventId: 23, date: '2026-11-03' } }), 'INVALID_REPLACES', 'cannot replace somebody else\'s slot');
  assert.equal(await code({ replaces: { eventId: 3, date: '2026-11-04' } }), 'NOT_A_SLOT_OCCURRENCE', 'slot 3 is a Tuesday');
  assert.equal(await code({ mode: 'weekly', dayOfWeek: 7 }), 'INVALID_FIELD');
  assert.equal((await c.post('/api/events', { ...ok, replaces: { eventId: 3, date: '2026-11-03' } })).status, 201);
  assert.equal(await code({ replaces: { eventId: 3, date: '2026-11-03' } }), 'ALREADY_REPLACED');
  await s.close();
});

test('ponctual changes can be edited and deleted, on any date (including the past), and deleting restores the slot', async () => {
  const s = await startServer({ logins: ['delphine'] });
  const c = s.as('delphine');
  const p = await c.post('/api/events', { mode: 'ponctual', date: '2026-10-13', start: '09:00', end: '11:00', activityId: ACT.Sigma, locationId: 1, replaces: { eventId: 3, date: '2026-10-13' }, comment: 'visite' });
  assert.equal(p.status, 201);
  const id = p.json.event.id;
  // Tuesday = slot 3 (08:30-13:00, 4.5 h) + slot 4 (14:00-16:30, 2.5 h). The change replaces slot 3 with 2 h.
  assert.equal((await recapMinutes(s, 'delphine', 1, '2026-10-13', '2026-10-13'))[1], 150 + 120);
  const u = await c.put(`/api/events/${id}`, { status: 'recup' });
  assert.equal(u.json.event.status, 'recup');
  assert.equal((await recapMinutes(s, 'delphine', 1, '2026-10-13', '2026-10-13'))[1], 150, 'recup acts like a delete for the hours: only the afternoon slot counts');
  assert.equal(itemsOn(await week(s, 'delphine', 1, '2026-10-13', '2026-10-13'), '2026-10-13')[0].status, 'recup', 'but it stays on the timetable');
  assert.equal((await c.put(`/api/events/${id}`, { mode: 'weekly' })).json.error.code, 'MODE_CHANGE_UNSUPPORTED');
  assert.equal((await c.del(`/api/events/${id}`)).status, 200);
  assert.equal((await recapMinutes(s, 'delphine', 1, '2026-10-13', '2026-10-13'))[1], 270 + 150, 'both Tuesday slots are back (7 h)');
  await s.close();
});

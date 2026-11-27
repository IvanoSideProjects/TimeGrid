import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ID, ACT } from './helpers.js';

const snap = (s) => JSON.stringify({
  events: s.db.all('SELECT * FROM events ORDER BY id'),
  lists: s.db.all('SELECT * FROM user_activities ORDER BY user_id, activity_id'),
});
const hist = (s, who, q = '') => s.as(who).get(`/api/history${q}`).then((r) => r.json.entries);

test('undo of past recurring hours asks for a confirmation; today/future recurring and past ponctual rows do not', async (t) => {
  const s = await startServer({ logins: ['delphine'] });
  t.after(() => s.close());
  const c = s.as('delphine');
  s.db.run('DELETE FROM events WHERE user_id = ? AND id != 1', ID.delphine);
  const minutes = async () => (await c.get('/api/recap?from=2026-10-26&to=2026-10-26')).json.totals.workedMinutes;
  assert.equal(await minutes(), 240);
  const create = (body) => c.post('/api/events', { mode: 'weekly', dayOfWeek: 0, start: '07:00', end: '08:00', activityId: ACT.Delta, locationId: 2, ...body });
  const old = await create({});
  assert.equal(old.status, 201);
  assert.equal(await minutes(), 300);
  s.clock.set('2026-11-12T10:00:00Z');
  await s.login('delphine');
  const state = snap(s);
  const logs = s.db.get('SELECT count(*) AS n FROM audit_log').n;
  const refused = await c.post(`/api/history/${old.json.auditId}/revert`);
  assert.equal(refused.status, 409);
  assert.equal(refused.json.error.code, 'PAST_CONFIRM');
  assert.equal(await minutes(), 300);
  assert.equal(snap(s), state);
  assert.equal(s.db.get('SELECT count(*) AS n FROM audit_log').n, logs);
  for (const body of [{ referenceDate: '2026-11-12' }, { referenceDate: '2026-11-16' }, { mode: 'ponctual', date: '2026-10-26' }]) {
    const created = await create(body);
    assert.equal(created.status, 201);
    assert.equal((await c.post(`/api/history/${created.json.auditId}/revert`)).status, 200);
    assert.equal(snap(s), state);
  }
  // Closing the old row yesterday leaves its past coverage unchanged.
  const edited = await c.put('/api/events/1', { start: '09:00' });
  assert.equal(edited.status, 200);
  assert.equal(s.db.get('SELECT valid_to FROM events WHERE id = 1').valid_to, '2026-11-11');
  assert.equal((await c.post('/api/history/' + edited.json.auditId + '/revert')).status, 200);
  assert.equal(snap(s), state, 'same-day undo restores the old row exactly');
  assert.equal(await minutes(), 300);
  // Confirmed: the old slot goes, the past day is recalculated.
  const confirmed = await c.post(`/api/history/${old.json.auditId}/revert`, { confirmPast: true });
  assert.equal(confirmed.status, 200);
  assert.equal(await minutes(), 240);
  assert.equal((await c.post(`/api/history/${old.json.auditId}/revert`, { confirmPast: true })).json.error.code, 'ALREADY_REVERTED');
});

test('undo of a model edit whose range change has reached past days asks for a confirmation', async (t) => {
  const s = await startServer({ logins: ['delphine'], now: '2026-11-05T10:00:00Z' });
  t.after(() => s.close());
  const c = s.as('delphine');
  const edited = await c.put('/api/events/1', { start: '09:00' });
  assert.equal(edited.status, 200);
  assert.equal(s.db.get('SELECT valid_to FROM events WHERE id = 1').valid_to, '2026-11-04');
  s.clock.set('2026-11-12T10:00:00Z');
  await s.login('delphine');
  const state = snap(s);
  const logs = s.db.get('SELECT count(*) AS n FROM audit_log').n;
  const refused = await c.post('/api/history/' + edited.json.auditId + '/revert');
  assert.equal(refused.status, 409);
  assert.equal(refused.json.error.code, 'PAST_CONFIRM');
  assert.deepEqual(refused.json.error.details, { from: '2026-11-05', to: '2026-11-11', oneOffs: 0 }, 'the past days the undo would change');
  assert.equal(snap(s), state, 'asking changes nothing');
  assert.equal(s.db.get('SELECT count(*) AS n FROM audit_log').n, logs);
  const confirmed = await c.post('/api/history/' + edited.json.auditId + '/revert', { confirmPast: true });
  assert.equal(confirmed.status, 200);
  assert.equal(s.db.get('SELECT valid_to FROM events WHERE id = 1').valid_to, null, 'the old row covers every day again');
  assert.equal(s.db.get("SELECT count(*) AS n FROM events WHERE user_id = ? AND start_time = '09:00'", ID.delphine).n, 0);
  assert.equal(s.db.get('SELECT count(*) AS n FROM audit_log').n, logs + 1, 'the undo is journalled once');
});

test('range-only undo asks before changing past coverage but not for a future model edit on a later day', async (t) => {
  const s = await startServer({ logins: ['delphine'], now: '2026-11-05T10:00:00Z' });
  t.after(() => s.close());
  const c = s.as('delphine');
  // Model deletion only updates valid_to, without inserting a new row.
  const deleted = await c.del('/api/events/1');
  assert.equal(deleted.status, 200);
  s.clock.set('2026-11-12T10:00:00Z');
  await s.login('delphine');
  const state = snap(s);
  const refused = await c.post('/api/history/' + deleted.json.auditId + '/revert');
  assert.equal(refused.status, 409);
  assert.equal(refused.json.error.code, 'PAST_CONFIRM');
  assert.equal(snap(s), state);
  const edited = await c.put('/api/events/2', { start: '10:00', referenceDate: '2026-11-16' });
  assert.equal(edited.status, 200);
  s.clock.set('2026-11-13T10:00:00Z');
  await s.login('delphine');
  assert.equal((await c.post('/api/history/' + edited.json.auditId + '/revert')).status, 200);
  assert.equal(snap(s), state);
});

test('undo of a période-only change over past days asks for a confirmation (no slots involved)', async (t) => {
  const s = await startServer({ logins: ['delphine'] });                     // today: 2026-10-26
  t.after(() => s.close());
  const c = s.as('delphine');
  const pastPeriod = (body) => c.post('/api/periods', { name: 'Rattrapage', copyUsual: false, confirmPast: true, ...body });
  // a slot-less période created over past days: undoing it gives those days back to the usual timetable
  const created = await pastPeriod({ from: '2026-10-05', to: '2026-10-11' });
  assert.equal(created.status, 201, created.text);
  const asked = await c.post(`/api/history/${created.json.auditId}/revert`);
  assert.equal(asked.json.error?.code, 'PAST_CONFIRM');
  assert.deepEqual(asked.json.error.details, { from: '2026-10-05', to: '2026-10-25', oneOffs: 0 });
  assert.equal(s.db.get('SELECT count(*) AS n FROM periods').n, 1, 'asking changes nothing');
  assert.equal((await c.post(`/api/history/${created.json.auditId}/revert`, { confirmPast: true })).status, 200);
  assert.equal(s.db.get('SELECT count(*) AS n FROM periods').n, 0);
  // only its end moved back: undoing it gives the période those past days again, from the day after the new end
  const p = await pastPeriod({ from: '2026-10-12', to: '2026-10-25' });
  const moved = await c.patch(`/api/periods/${p.json.period.id}`, { to: '2026-10-18', confirmPast: true });
  assert.equal(moved.status, 200, moved.text);
  const again = await c.post(`/api/history/${moved.json.auditId}/revert`);
  assert.equal(again.json.error?.code, 'PAST_CONFIRM');
  assert.equal(again.json.error.details.from, '2026-10-19');
  assert.equal((await c.post(`/api/history/${moved.json.auditId}/revert`, { confirmPast: true })).status, 200);
  assert.equal(s.db.get('SELECT date_to FROM periods WHERE id = ?', p.json.period.id).date_to, '2026-10-25');
  // renaming a past période moves no hours: its undo does not ask
  const renamed = await c.patch(`/api/periods/${p.json.period.id}`, { name: 'Autre nom' });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal((await c.post(`/api/history/${renamed.json.auditId}/revert`)).status, 200);
});

test('private history masks both snapshots and summaries for admins, preserving owner reads and undo', async (t) => {
  const s = await startServer({ logins: ['alice', 'admin'] });
  t.after(() => s.close());
  const owner = s.as('alice'), admin = s.as('admin');
  const privateId = s.db.get('SELECT id FROM activities WHERE is_private = 1').id;
  const created = await owner.post('/api/events', {
    mode: 'ponctual', date: '2026-10-30', start: '07:00', end: '08:00',
    activityId: privateId, locationId: 2, comment: 'PRIVATE-HISTORY-COMMENT',
  });
  assert.equal(created.status, 201);
  const updated = await owner.put(`/api/events/${created.json.event.id}`, { comment: 'PRIVATE-HISTORY-UPDATED', locationId: 3, status: 'recup' });
  assert.equal(updated.status, 200);
  const beforeRead = snap(s);
  const auditBeforeRead = s.db.all('SELECT * FROM audit_changes ORDER BY audit_id, seq');
  for (const id of [created.json.auditId, updated.json.auditId]) {
    const mine = await owner.get(`/api/history/${id}`);
    assert.equal(mine.status, 200);
    assert.ok(mine.text.includes('PRIVATE-HISTORY-'));
    assert.ok(mine.json.changes[0].after.location_id);
    const other = await admin.get(`/api/history/${id}`);
    assert.equal(other.status, 200);
    assert.ok(!other.text.includes('PRIVATE-HISTORY-'));
    for (const change of other.json.changes) for (const row of [change.before, change.after].filter(Boolean)) {
      assert.equal(row.location_id, null);
      assert.equal(row.comment, '');
      assert.equal(row.status, 'active');
      assert.equal(row.absence_type_id, null);
      assert.equal(row.comment_visibility, 'private');
    }
    assert.equal(other.json.summary, 'Modification de créneaux « Privé ».');
    assert.equal((await hist(s, 'admin')).find((e) => e.id === id).summary, other.json.summary);
  }
  assert.equal(snap(s), beforeRead, 'masking never changes stored snapshots or events');
  assert.deepEqual(s.db.all('SELECT * FROM audit_changes ORDER BY audit_id, seq'), auditBeforeRead);
  assert.equal((await admin.post(`/api/history/${updated.json.auditId}/revert`)).status, 403);
  const undone = await owner.post(`/api/history/${updated.json.auditId}/revert`);
  assert.equal(undone.status, 200);
  assert.equal(s.db.get('SELECT comment FROM events WHERE id = ?', created.json.event.id).comment, 'PRIVATE-HISTORY-COMMENT');
  assert.ok(!(await admin.get(`/api/history/${undone.json.auditId}`)).text.includes('PRIVATE-HISTORY-'));
  const cancelled = await owner.put(`/api/events/${created.json.event.id}`, { status: 'cancelled' });
  assert.equal(cancelled.status, 200);
  assert.equal((await admin.get(`/api/history/${cancelled.json.auditId}`)).json.changes[0].after, null);
  assert.equal((await owner.get(`/api/history/${cancelled.json.auditId}`)).json.changes[0].after.comment, 'PRIVATE-HISTORY-COMMENT');
  const deleted = await owner.del(`/api/events/${created.json.event.id}`);
  assert.equal(deleted.status, 200);
  assert.ok(!(await admin.get(`/api/history/${deleted.json.auditId}`)).text.includes('PRIVATE-HISTORY-'));
});

test('every change is journalled with who, what and for whom, in plain French', async () => {
  const s = await startServer({ logins: ['delphine', 'admin'] });
  await s.as('delphine').put('/api/events/1', { start: '09:00', referenceDate: '2026-10-26' });
  await s.as('admin').post('/api/events', { userId: ID.delphine, mode: 'ponctual', date: '2026-10-29', start: '09:00', end: '10:00', activityId: ACT.Zeta, locationId: 1, status: 'recup', replaces: { eventId: 5, date: '2026-10-29' } });
  const entries = await hist(s, 'admin');
  assert.equal(entries.length, 2);
  const [recup, tpl] = entries;                                       // newest first
  assert.equal(tpl.actor.name, 'Delphine');
  assert.equal(tpl.targetUserId, ID.delphine);
  assert.equal(tpl.action, 'template.update');
  assert.match(tpl.summary, /Créneau modifié à partir du 26\/10\/2026 : lundi 08:30–12:30 · Forge Delta → lundi 09:00–12:30 · Forge Delta/);
  assert.equal(recup.actor.name, 'Admin');
  assert.match(recup.summary, /Changement ponctuel \(récupération\) : 29\/10\/2026 09:00–10:00 · Halle Zeta \(remplace le créneau de 08:30–12:30\)/);
  assert.ok(entries.every((e) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(e.at)));
  await s.close();
});

test('who can read the journal: an employee only what concerns him, an admin everything, a co-employeur nothing', async () => {
  const s = await startServer({ logins: ['delphine', 'eliott', 'admin', 'nord'] });
  await s.as('delphine').post('/api/events', { mode: 'ponctual', date: '2026-10-30', start: '09:00', end: '10:00', activityId: ACT.Delta, locationId: 2 });
  await s.as('eliott').post('/api/events', { mode: 'ponctual', date: '2026-10-30', start: '09:00', end: '10:00', activityId: ACT.Est, locationId: 1 });
  assert.equal((await hist(s, 'delphine')).length, 1);
  assert.equal((await hist(s, 'eliott')).length, 1);
  assert.equal((await hist(s, 'admin')).length, 2);
  assert.equal((await hist(s, 'admin', `?user=${ID.eliott}`)).length, 1);
  assert.equal((await hist(s, 'delphine', `?user=${ID.eliott}`)).length, 1, 'the filter cannot widen what an employee may see');
  assert.equal((await hist(s, 'delphine', `?user=${ID.eliott}`))[0].targetUserId, ID.delphine);
  assert.equal((await s.as('nord').get('/api/history')).status, 403);
  const eliottEntry = (await hist(s, 'eliott'))[0];
  assert.equal((await s.as('delphine').get(`/api/history/${eliottEntry.id}`)).status, 404);
  assert.equal((await s.as('nord').get(`/api/history/${eliottEntry.id}`)).status, 403);
  assert.equal((await s.as('nord').post(`/api/history/${eliottEntry.id}/revert`)).status, 403);
  const detail = (await s.as('admin').get(`/api/history/${eliottEntry.id}`)).json;
  assert.equal(detail.changes.length, 1);
  assert.equal(detail.changes[0].op, 'insert');
  assert.equal(detail.changes[0].before, null);
  assert.equal(detail.changes[0].after.activity_id, ACT.Est);
  await s.close();
});

test('undoing a template edit restores the old slot, removes the new one, and the recap is back to what it was', async () => {
  const s = await startServer({ logins: ['delphine'] });
  s.db.run("UPDATE events SET valid_from = '2026-10-26' WHERE mode != 'ponctual'");
  const c = s.as('delphine');
  const before = snap(s);
  const recap0 = (await c.get('/api/recap?from=2026-10-26&to=2026-11-22')).json.totals;
  const u = await c.put('/api/events/1', { start: '10:00', referenceDate: '2026-10-26' });
  assert.notDeepEqual((await c.get('/api/recap?from=2026-10-26&to=2026-11-22')).json.totals, recap0);
  assert.notEqual(snap(s), before);
  const r = await c.post(`/api/history/${u.json.auditId}/revert`);
  assert.equal(r.status, 200);
  assert.equal(snap(s), before, 'database rows are exactly as before, down to updated_at');
  assert.deepEqual((await c.get('/api/recap?from=2026-10-26&to=2026-11-22')).json.totals, recap0);
  await s.close();
});

test('undo works for every kind of action: ponctual create / update / delete, template create / delete, list change', async () => {
  const s = await startServer({ logins: ['delphine', 'admin'] });
  s.db.run("UPDATE events SET valid_from = '2026-10-26' WHERE mode != 'ponctual'");
  const c = s.as('delphine'), a = s.as('admin');
  let base = snap(s);
  const check = async (label, auditId, who = c) => {
    const r = await who.post(`/api/history/${auditId}/revert`);
    assert.equal(r.status, 200, `${label}: ${r.text}`);
    assert.equal(snap(s), base, `${label}: state restored`);
  };

  const pc = await c.post('/api/events', { mode: 'ponctual', date: '2026-11-03', start: '09:00', end: '10:00', activityId: ACT.Delta, locationId: 2, replaces: { eventId: 3, date: '2026-11-03' } });
  await check('ponctual create', pc.json.auditId);

  const pc2 = await c.post('/api/events', { mode: 'ponctual', date: '2026-11-03', start: '09:00', end: '10:00', activityId: ACT.Delta, locationId: 2 });
  base = snap(s);
  const pu = await c.put(`/api/events/${pc2.json.event.id}`, { start: '09:30', comment: 'changed', status: 'recup' });
  await check('ponctual update', pu.json.auditId);

  const pd = await c.del(`/api/events/${pc2.json.event.id}`);
  assert.equal(s.db.get('SELECT count(*) AS n FROM events WHERE id = ?', pc2.json.event.id).n, 0);
  await check('ponctual delete (same id comes back)', pd.json.auditId);
  assert.equal(s.db.get('SELECT start_time FROM events WHERE id = ?', pc2.json.event.id).start_time, '09:00');

  base = snap(s);
  const tc = await c.post('/api/events', { mode: 'weekly', dayOfWeek: 4, start: '07:00', end: '08:00', activityId: ACT.Delta, locationId: 2, referenceDate: '2026-11-02' });
  await check('template create', tc.json.auditId);

  const td = await c.del('/api/events/2?referenceDate=2026-11-09');
  assert.equal(s.db.get('SELECT valid_to FROM events WHERE id = 2').valid_to, '2026-11-08');
  await check('template delete', td.json.auditId);
  assert.equal(s.db.get('SELECT valid_to FROM events WHERE id = 2').valid_to, null);

  const list = (await a.get(`/api/admin/users/${ID.delphine}/activities`)).json.items;
  const lu = await a.put(`/api/admin/users/${ID.delphine}/activities`, { items: list.filter((i) => i.activityId !== ACT.Omega || false).map((i) => ({ activityId: i.activityId, color: i.color, defaultLocationId: i.defaultLocationId })) });
  assert.equal(lu.status, 200);
  assert.ok(lu.json.auditId);
  await check('employee list change', lu.json.auditId, a);
  await s.close();
});

test('undo is refused while newer changes touch the same rows, and says which ones; peeling them in order works', async () => {
  const s = await startServer({ logins: ['delphine'] });
  s.db.run("UPDATE events SET valid_from = '2026-10-26' WHERE mode != 'ponctual'");
  const c = s.as('delphine');
  const original = snap(s);
  const e1 = await c.put('/api/events/1', { start: '09:00', referenceDate: '2026-10-26' });
  const afterE1 = snap(s);
  const e2 = await c.put(`/api/events/${e1.json.event.id}`, { start: '10:00', referenceDate: '2026-11-02' });
  const blocked = await c.post(`/api/history/${e1.json.auditId}/revert`);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.error.code, 'REVERT_CONFLICT');
  assert.deepEqual(blocked.json.error.details.newerEntries, [e2.json.auditId]);
  assert.equal(s.db.get('SELECT count(*) AS n FROM audit_log WHERE action = ?', 'revert').n, 0, 'a refused undo changes nothing and logs nothing');

  assert.equal((await c.post(`/api/history/${e2.json.auditId}/revert`)).status, 200);
  assert.equal(snap(s), afterE1);
  assert.equal((await c.post(`/api/history/${e1.json.auditId}/revert`)).status, 200);
  assert.equal(snap(s), original);
  await s.close();
});

test('undo restores the ponctual changes a template edit had re-pointed', async () => {
  const s = await startServer({ logins: ['delphine'], now: '2026-10-25T10:00:00Z' });
  s.db.run("UPDATE events SET valid_from = '2026-10-26' WHERE mode != 'ponctual'");
  const c = s.as('delphine');
  const p = await c.post('/api/events', { mode: 'ponctual', date: '2026-11-02', start: '08:30', end: '12:30', activityId: ACT.Delta, locationId: 2, status: 'cancelled', replaces: { eventId: 1, date: '2026-11-02' } });
  const before = snap(s);
  const e = await c.put('/api/events/1', { start: '09:00', referenceDate: '2026-11-02' });
  assert.notEqual(s.db.get('SELECT replaces_event_id FROM events WHERE id = ?', p.json.event.id).replaces_event_id, 1);
  assert.equal((await c.post(`/api/history/${e.json.auditId}/revert`)).status, 200);
  assert.equal(s.db.get('SELECT replaces_event_id FROM events WHERE id = ?', p.json.event.id).replaces_event_id, 1, 'pointing at the original slot again');
  assert.equal(snap(s), before);
  await s.close();
});

test('an action can be undone once; an undo is itself journalled but cannot be undone; account administration is logged, never undoable', async () => {
  const s = await startServer({ logins: ['delphine', 'admin'] });
  const c = s.as('delphine'), a = s.as('admin');
  const p = await c.post('/api/events', { mode: 'ponctual', date: '2026-11-03', start: '09:00', end: '10:00', activityId: ACT.Delta, locationId: 2 });
  const undo = await c.post(`/api/history/${p.json.auditId}/revert`);
  assert.equal((await c.post(`/api/history/${p.json.auditId}/revert`)).json.error.code, 'ALREADY_REVERTED');
  assert.equal((await c.post(`/api/history/${undo.json.auditId}/revert`)).json.error.code, 'NOT_REVERTIBLE');
  const entries = await hist(s, 'delphine');
  assert.equal(entries[0].action, 'revert');
  assert.equal(entries[0].reverts, p.json.auditId);
  assert.equal(entries[0].canRevert, false);
  assert.match(entries[0].summary, /^Annulation : Changement ponctuel/);
  assert.equal(entries[1].revertedBy, entries[0].id);
  assert.equal(entries[1].canRevert, false);

  await a.post('/api/admin/users', { login: 'tmp1', name: 'Tmp', role: 'user' });
  const adminEntry = (await hist(s, 'admin'))[0];
  assert.equal(adminEntry.action, 'user.create');
  assert.equal(adminEntry.revertible, false);
  assert.equal((await a.post(`/api/history/${adminEntry.id}/revert`)).json.error.code, 'NOT_REVERTIBLE');
  assert.ok(!JSON.stringify(entries).includes('scrypt'), 'no password hash ever reaches the journal');
  assert.equal(s.db.get("SELECT count(*) AS n FROM audit_changes WHERE before_json LIKE '%password%' OR after_json LIKE '%password%'").n, 0);
  await s.close();
});

test('an employee may undo his own changes; undoing somebody else\'s (even on his timetable) is for admins', async () => {
  const s = await startServer({ logins: ['delphine', 'admin'] });
  const byAdmin = await s.as('admin').post('/api/events', { userId: ID.delphine, mode: 'ponctual', date: '2026-11-03', start: '09:00', end: '10:00', activityId: ACT.Delta, locationId: 2 });
  const seen = (await hist(s, 'delphine'))[0];
  assert.equal(seen.actor.name, 'Admin', 'the employee sees who changed his timetable');
  assert.equal(seen.canRevert, false);
  assert.equal((await s.as('delphine').post(`/api/history/${byAdmin.json.auditId}/revert`)).status, 403);
  assert.equal((await s.as('admin').post(`/api/history/${byAdmin.json.auditId}/revert`)).status, 200);
  await s.close();
});

test('undo that would orphan something is refused cleanly (nothing half-done)', async () => {
  const s = await startServer({ logins: ['delphine'] });
  const c = s.as('delphine');
  const slot = await c.post('/api/events', { mode: 'weekly', dayOfWeek: 4, start: '07:00', end: '08:00', activityId: ACT.Delta, locationId: 2, referenceDate: '2026-11-02' });
  await c.post('/api/events', { mode: 'ponctual', date: '2026-11-06', start: '07:00', end: '08:00', activityId: ACT.Delta, locationId: 2, status: 'cancelled', replaces: { eventId: slot.json.event.id, date: '2026-11-06' } });
  const state = snap(s);
  const logs = s.db.get('SELECT count(*) AS n FROM audit_log').n;
  const r = await c.post(`/api/history/${slot.json.auditId}/revert`);
  assert.equal(r.status, 409);
  assert.equal(r.json.error.code, 'REVERT_BLOCKED');
  assert.equal(snap(s), state);
  assert.equal(s.db.get('SELECT count(*) AS n FROM audit_log').n, logs);
  await s.close();
});

test('row ids freed by an undo may be reused later without confusing the journal', async () => {
  const s = await startServer({ logins: ['delphine'] });
  const c = s.as('delphine');
  const a = await c.post('/api/events', { mode: 'ponctual', date: '2026-11-03', start: '09:00', end: '10:00', activityId: ACT.Delta, locationId: 2 });
  await c.post(`/api/history/${a.json.auditId}/revert`);                          // frees the highest id
  const b = await c.post('/api/events', { mode: 'ponctual', date: '2026-11-04', start: '11:00', end: '12:00', activityId: ACT.Zeta, locationId: 1 });
  assert.equal(b.json.event.id, a.json.event.id, 'SQLite reuses the freed id');
  const r = await c.post(`/api/history/${a.json.auditId}/revert`);                // already undone: still refused, the newcomer is safe
  assert.equal(r.json.error.code, 'ALREADY_REVERTED');
  assert.equal(s.db.get('SELECT start_time FROM events WHERE id = ?', b.json.event.id).start_time, '11:00');
  // and the newcomer's own journal entry still undoes exactly the newcomer
  assert.equal((await c.post(`/api/history/${b.json.auditId}/revert`)).status, 200);
  assert.equal(s.db.get('SELECT count(*) AS n FROM events WHERE id = ?', b.json.event.id).n, 0);
  await s.close();
});

test('history paging', async () => {
  const s = await startServer({ logins: ['delphine'] });
  for (let i = 0; i < 7; i++) await s.as('delphine').post('/api/events', { mode: 'ponctual', date: '2026-11-03', start: `0${i + 1}:00`, end: `0${i + 1}:30`, activityId: ACT.Delta, locationId: 2 });
  const p1 = await hist(s, 'delphine', '?limit=3');
  const p2 = await hist(s, 'delphine', `?limit=3&before=${p1[2].id}`);
  const p3 = await hist(s, 'delphine', `?limit=3&before=${p2[2].id}`);
  assert.deepEqual([p1.length, p2.length, p3.length], [3, 3, 1]);
  assert.deepEqual([...p1, ...p2, ...p3].map((e) => e.id), [7, 6, 5, 4, 3, 2, 1]);
  await s.close();
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ID, ACT } from './helpers.js';
import { easterSunday, frenchHolidays } from '../src/lib/holidays.js';

// Congés: not worked, hours counted.  Jours fériés: planned slots shown as « Férié », hours counted.

test('the French holiday calendar is computed for any year (Easter-based dates included)', () => {
  assert.deepEqual([2024, 2025, 2026, 2027, 2038].map(easterSunday), ['2024-03-31', '2025-04-20', '2026-04-05', '2027-03-28', '2038-04-25']);
  const h = frenchHolidays(2026);
  assert.equal(h.length, 11);
  const by = Object.fromEntries(h.map((x) => [x.name, x.date]));
  assert.equal(by['Lundi de Pâques'], '2026-04-06');
  assert.equal(by['Ascension'], '2026-05-14');
  assert.equal(by['Lundi de Pentecôte'], '2026-05-25');
  assert.equal(by['Armistice 1918'], '2026-11-11');
  assert.deepEqual(h.map((x) => x.date), [...h.map((x) => x.date)].sort(), 'sorted');
});

/** An employee who has a planned (recurring) slot on that date, with its minutes. */
async function plannedOn(s, date) {
  const a = s.as('admin');
  for (const e of (await a.get('/api/employees')).json.employees) {
    const day = (await a.get(`/api/schedule?user=${e.id}&from=${date}&to=${date}&view=template`)).json.days[0];
    if (day.items.length) return { id: e.id, minutes: day.items.reduce((t, i) => t + i.minutes, 0) };
  }
  throw new Error(`nobody planned on ${date}`);
}

test('a public holiday: planned slots become « Férié », counted, so the recap shows no deficit', async () => {
  const s = await startServer({ logins: ['admin'] });
  const a = s.as('admin');
  const who = await plannedOn(s, '2026-11-11');
  const day = (await a.get(`/api/schedule?user=${who.id}&from=2026-11-11&to=2026-11-11`)).json.days[0];
  assert.deepEqual(day.holiday, { name: 'Armistice 1918', source: 'national' });
  assert.ok(day.items.length && day.items.every((i) => i.status === 'ferie' && i.counted));
  assert.equal(day.workedMinutes, who.minutes);
  const recap = (await a.get(`/api/recap?user=${who.id}&from=2026-11-11&to=2026-11-11`)).json;
  assert.equal(recap.totals.deltaMinutes, 0);
  assert.equal(recap.totals.ferieMinutes, who.minutes);
  // the template view (editing the usual week) is not affected
  assert.ok((await a.get(`/api/schedule?user=${who.id}&from=2026-11-11&to=2026-11-11&view=template`)).json.days[0].items.every((i) => i.status === 'active'));
  // an extra shift entered that day is real work
  const act = (await a.get('/api/employees')).json.employees.find((e) => e.id === who.id).activities[0].activityId;
  assert.equal((await a.post('/api/events', { userId: who.id, mode: 'ponctual', date: '2026-11-11', start: '20:00', end: '21:00', activityId: act, locationId: 1 })).status, 201);
  const after = (await a.get(`/api/recap?user=${who.id}&from=2026-11-11&to=2026-11-11`)).json.totals;
  assert.equal(after.deltaMinutes, 60);
  await s.close();
});

test('admins adjust the holidays: an extra day off (pont), a national holiday worked here; validation; journal', async () => {
  const s = await startServer({ logins: ['admin', 'alice'] });
  const a = s.as('admin');
  const y = (await a.get('/api/admin/holidays?year=2026')).json;
  assert.equal(y.national.length, 11);
  assert.ok(y.national.every((h) => h.worked === false));
  assert.deepEqual(y.extras, []);

  const pont = await plannedOn(s, '2026-11-10');
  assert.equal((await a.put('/api/admin/holidays/2026-11-10', { kind: 'extra', name: 'Pont du 11 novembre' })).status, 200);
  let d = (await s.as('alice').get(`/api/schedule?user=${pont.id}&from=2026-11-10&to=2026-11-10`)).json.days[0];
  assert.deepEqual(d.holiday, { name: 'Pont du 11 novembre', source: 'extra' });
  assert.ok(d.items.every((i) => i.status === 'ferie'));

  const worked = await plannedOn(s, '2026-11-11');
  assert.equal((await a.put('/api/admin/holidays/2026-11-11', { kind: 'removed' })).status, 200);
  d = (await a.get(`/api/schedule?user=${worked.id}&from=2026-11-11&to=2026-11-11`)).json.days[0];
  assert.equal(d.holiday, null);
  assert.ok(d.items.every((i) => i.status === 'active'));
  const listed = (await a.get('/api/admin/holidays?year=2026')).json;
  assert.equal(listed.national.find((h) => h.date === '2026-11-11').worked, true);
  assert.deepEqual(listed.extras, [{ date: '2026-11-10', name: 'Pont du 11 novembre' }]);

  assert.equal((await a.put('/api/admin/holidays/2026-11-12', { kind: 'removed' })).json.error.code, 'NOT_A_NATIONAL_HOLIDAY');
  assert.equal((await a.put('/api/admin/holidays/2026-12-25', { kind: 'extra', name: 'x' })).json.error.code, 'ALREADY_A_HOLIDAY');
  assert.equal((await a.put('/api/admin/holidays/2026-02-30', { kind: 'extra' })).status, 422);
  assert.equal((await s.as('alice').put('/api/admin/holidays/2026-11-12', { kind: 'extra' })).status, 403);

  assert.equal((await a.del('/api/admin/holidays/2026-11-11')).status, 200);
  assert.equal((await a.get(`/api/schedule?user=${worked.id}&from=2026-11-11&to=2026-11-11`)).json.days[0].holiday.name, 'Armistice 1918');
  assert.equal((await a.del('/api/admin/holidays/2026-11-11')).status, 404);
  assert.equal(s.db.get("SELECT count(*) AS n FROM audit_log WHERE action LIKE 'holiday.%'").n, 3);
  await s.close();
});

test('congé on one slot: shown as leave, hours counted, no deficit', async () => {
  const s = await startServer({ logins: ['delphine'] });
  const c = s.as('delphine');
  // Delphine's Monday 08:30-12:30 Forge Delta slot (event 1) on Monday 2 Nov
  const r = await c.post('/api/events', { mode: 'ponctual', date: '2026-11-02', start: '08:30', end: '12:30', activityId: ACT.Delta, locationId: 2, status: 'conge', replaces: { eventId: 1, date: '2026-11-02' } });
  assert.equal(r.status, 201);
  const day = (await c.get(`/api/schedule?user=${ID.delphine}&from=2026-11-02&to=2026-11-02`)).json.days[0];
  const it = day.items.find((i) => i.start === '08:30');
  assert.deepEqual([it.status, it.counted], ['conge', true]);
  const recap = (await c.get('/api/recap?from=2026-11-02&to=2026-11-02')).json;
  assert.equal(recap.totals.deltaMinutes, 0);
  assert.equal(recap.totals.congeMinutes, 240);
  assert.equal(recap.rows.find((x) => x.activityId === ACT.Delta).congeMinutes, 240);
  assert.match(s.db.get('SELECT summary FROM audit_log ORDER BY id DESC LIMIT 1').summary, /\(congé\)/);
  // and back to a normal working slot
  assert.equal((await c.put(`/api/events/${r.json.event.id}`, { status: 'active' })).json.event.status, 'active');
  assert.equal((await c.put(`/api/events/${r.json.event.id}`, { status: 'ferie' })).json.error.code, 'INVALID_FIELD', 'férié is computed, never stored');
  await s.close();
});

test('congés over a date range: every planned slot becomes congé, holidays skipped, one undoable journal entry', async () => {
  const s = await startServer({ logins: ['admin', 'delphine', 'alice'] });
  const c = s.as('delphine');
  const before = (await c.get('/api/recap?from=2026-11-09&to=2026-11-13')).json.totals;
  const r = await c.post('/api/leave', { from: '2026-11-09', to: '2026-11-13', comment: 'Congés d\'automne' });
  assert.equal(r.status, 201, r.text);
  assert.ok(r.json.count > 0);
  const days = (await c.get(`/api/schedule?user=${ID.delphine}&from=2026-11-09&to=2026-11-13`)).json.days;
  for (const d of days) {
    for (const i of d.items) {
      if (d.date === '2026-11-11') assert.equal(i.status, 'ferie', 'the public holiday stays a holiday');
      else assert.equal(i.status, 'conge', `${d.date} ${i.start}`);
    }
  }
  const after = (await c.get('/api/recap?from=2026-11-09&to=2026-11-13')).json.totals;
  assert.equal(after.workedMinutes, before.baselineMinutes, 'every planned hour is counted');
  assert.equal(after.deltaMinutes, 0);
  assert.ok(after.congeMinutes > 0);

  const entry = (await c.get('/api/history')).json.entries[0];
  assert.match(entry.summary, /Congés de Delphine du 09\/11\/2026 au 13\/11\/2026/);
  assert.equal((await c.post(`/api/history/${entry.id}/revert`)).status, 200);
  const undone = (await c.get(`/api/schedule?user=${ID.delphine}&from=2026-11-09&to=2026-11-13`)).json.days;
  assert.ok(undone.flatMap((d) => d.items).every((i) => i.status !== 'conge'), 'one click undoes the whole period');

  assert.equal((await c.post('/api/leave', { from: '2026-11-13', to: '2026-11-09' })).json.error.code, 'INVALID_RANGE');
  assert.equal((await c.post('/api/leave', { from: '2026-01-01', to: '2026-12-31' })).json.error.code, 'RANGE_TOO_LARGE');
  assert.equal((await c.post('/api/leave', { from: '2026-11-14', to: '2026-11-15' })).json.error.code, 'NOTHING_PLANNED');
  assert.equal((await s.as('alice').post('/api/leave', { userId: ID.delphine, from: '2026-11-09', to: '2026-11-13' })).status, 403);
  assert.equal((await s.as('admin').post('/api/leave', { userId: ID.delphine, from: '2026-11-16', to: '2026-11-16' })).status, 201, 'an admin may enter leave for anybody');
  await s.close();
});

test('an action journalled before migration 003 (with the old personal colour) can still be undone', async () => {
  const s = await startServer({ logins: ['admin'] });
  const row = s.db.get('SELECT * FROM user_activities WHERE user_id = ? AND activity_id = ?', ID.alice, ACT.Delta);
  const old = { ...row, sort_order: row.sort_order + 5, color: '#10b981' };   // what a v2 snapshot looked like
  s.db.run('UPDATE user_activities SET sort_order = ? WHERE user_id = ? AND activity_id = ?', old.sort_order, ID.alice, ACT.Delta);
  const id = s.db.run(`INSERT INTO audit_log (actor_user_id, actor_name, action, target_user_id, summary, revertible) VALUES (?, 'Admin', 'list.update', ?, 'ancienne entrée', 1)`, ID.admin, ID.alice).lastInsertRowid;
  s.db.run(`INSERT INTO audit_changes (audit_id, seq, table_name, pk, op, before_json, after_json) VALUES (?, 1, 'user_activities', ?, 'update', ?, ?)`,
    id, JSON.stringify([ID.alice, ACT.Delta]), JSON.stringify({ ...row, color: '#6b7280' }), JSON.stringify(old));
  const r = await s.as('admin').post(`/api/history/${id}/revert`);
  assert.equal(r.status, 200, r.text);
  assert.equal(s.db.get('SELECT sort_order FROM user_activities WHERE user_id = ? AND activity_id = ?', ID.alice, ACT.Delta).sort_order, row.sort_order);
  await s.close();
});

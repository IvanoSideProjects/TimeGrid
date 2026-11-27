import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ID, ACT } from './helpers.js';
import { addDays } from '../src/lib/dates.js';

// Since v1.1 every account sees the whole timetable (employer, place, times, status).
// What stays private: notes (comments) — only the employee concerned and administrators read them —,
// other people's recaps, the history of other people, and everything administrative.
const SECRETS = ['SECRET-COMMENT-42', 'visite médicale', 'TOP-SECRET-ALICE'];

async function populate(s) {
  const a = s.as('admin');
  const mk = (userId, activityId, date, start, end, status, replacesId, comment, locationId = 3) => a.post('/api/events', {
    userId, mode: 'ponctual', date, start, end, activityId, locationId, status, comment, replaces: replacesId ? { eventId: replacesId, date } : undefined });
  assert.equal((await mk(ID.alice, ACT.Sud, '2026-10-12', '08:30', '12:30', 'active', 23, SECRETS[0])).status, 201);     // Structure Nord slot swapped to another employer
  assert.equal((await mk(ID.bob, ACT.Nord, '2026-10-14', '08:00', '12:00', 'recup', 30, SECRETS[1])).status, 201);   // recup
  assert.equal((await mk(ID.eliott, ACT.Nord, '2026-10-15', '13:30', '15:00', 'cancelled', 19, SECRETS[2])).status, 201); // cancellation
  assert.equal((await mk(ID.delphine, ACT.Nord, '2026-10-20', '17:00', '18:00', 'active', null, SECRETS[0], 2)).status, 201);  // extra, with comment
}

test('a co-employeur sees the whole timetable of every employee (employer, place, status), read-only', async () => {
  const s = await startServer({ logins: ['admin', 'nord'] });
  await populate(s);
  const co = s.as('nord');
  const employees = (await co.get('/api/employees')).json.employees;
  assert.deepEqual(employees.map((e) => e.name), ['Admin', 'Alice', 'Bob', 'Charlie', 'Delphine', 'Eliott'], 'everybody, not only its own employees');
  assert.ok(employees.every((e) => Array.isArray(e.activities)));

  const r = (await co.get(`/api/schedule?user=${ID.alice}&from=2026-10-12&to=2026-10-18`)).json;
  const items = r.days.flatMap((d) => d.items);
  assert.ok(items.some((i) => i.activityId === ACT.Sud), 'other employers are visible');
  assert.ok(items.every((i) => i.locationId && i.status && i.comment === ''), 'place and status yes, note never');
  const swapped = r.days.find((d) => d.date === '2026-10-12').items.find((i) => i.start === '08:30');
  assert.equal(swapped.activityId, ACT.Sud);

  const g = (await co.get('/api/global?date=2026-10-12')).json;
  assert.equal(g.employees.length, 6);
  assert.ok(g.employees.flatMap((e) => e.days.flatMap((d) => d.items)).some((i) => i.activityId !== ACT.Nord));
  assert.equal(g.masked, undefined, 'there is no masked mode any more');
  await s.close();
});

test('notes stay private: only the employee concerned and administrators ever receive them (exhaustive scan)', async () => {
  const s = await startServer({ logins: ['admin', 'nord', 'charlie', 'alice'] });
  await populate(s);
  const scan = async (who, skipOwn) => {
    const c = s.as(who);
    const bodies = [];
    const grab = async (url) => { const r = await c.get(url); assert.equal(r.status, 200, `${who} ${url}`); bodies.push(r.text); return r.json; };
    await grab('/api/meta');
    const employees = (await grab('/api/employees')).employees;
    for (const e of employees) {
      if (e.id === skipOwn) continue;
      for (let monday = '2026-09-28'; monday <= '2026-11-30'; monday = addDays(monday, 7)) {
        await grab(`/api/schedule?user=${e.id}&from=${monday}&to=${addDays(monday, 6)}`);
        await grab(`/api/schedule?user=${e.id}&from=${monday}&to=${addDays(monday, 6)}&view=template`);
      }
    }
    for (let monday = '2026-09-28'; monday <= '2026-11-30'; monday = addDays(monday, 7)) bodies.push((await c.get(`/api/global?date=${monday}`)).text);
    return bodies.join('\n');
  };
  for (const who of ['nord', 'charlie']) {
    const all = await scan(who);
    for (const secret of SECRETS) assert.ok(!all.includes(secret), `${who} received a note: ${secret}`);
    assert.ok(!all.includes('scrypt'));
  }
  // Alice reads her own notes, never anybody else's
  const alice = (await s.as('alice').get(`/api/schedule?user=${ID.alice}&from=2026-10-12&to=2026-10-12`)).json;
  assert.ok(alice.days[0].items.some((i) => i.comment === SECRETS[0]));
  assert.ok(!(await scan('alice', ID.alice)).includes(SECRETS[1]));
  // admins read everything
  const adminView = (await s.as('admin').get('/api/global?date=2026-10-12')).text;
  for (const secret of SECRETS.slice(0, 2)) assert.ok(adminView.includes(secret), secret);
  await s.close();
});

test('a regular employee sees every colleague\'s timetable in full (minus notes) but edits only his own', async () => {
  const s = await startServer({ logins: ['alice'] });
  const al = s.as('alice');
  const g = (await al.get('/api/global?date=2026-10-12')).json;
  assert.equal(g.employees.length, 6);
  for (const e of g.employees) for (const d of e.days) for (const i of d.items) assert.ok(i.activityId && i.locationId && !i.busy, 'no « occupé » any more');
  const delphine = await al.get(`/api/schedule?user=${ID.delphine}&from=2026-10-12&to=2026-10-18`);
  assert.equal(delphine.status, 200);
  assert.ok(delphine.json.days.flatMap((d) => d.items).length > 0);
  assert.equal((await al.post('/api/events', { userId: ID.delphine, mode: 'ponctual', date: '2026-10-30', start: '09:00', end: '10:00', activityId: ACT.Delta, locationId: 1 })).status, 403);
  assert.equal((await al.get(`/api/recap?user=${ID.delphine}&from=2026-10-12&to=2026-10-18`)).status, 403, 'recaps stay personal');
  assert.equal((await al.get('/api/recap/overview?from=2026-10-12&to=2026-10-18')).json.rows.length, 1);
  assert.ok((await al.get(`/api/history?user=${ID.delphine}`)).json.entries.every((e) => e.targetUserId === ID.alice), 'history stays personal');
  await s.close();
});

test('the co-employeur recap covers the employees of its structure, for its own employer only (swap / récup / cancellation)', async () => {
  const s = await startServer({ logins: ['admin', 'nord'] });
  const ledger = async () => Object.fromEntries((await s.as('nord').get('/api/recap?from=2026-10-12&to=2026-10-18')).json.rows.map((x) => [x.name, x.workedMinutes]));
  const before = await ledger();
  await populate(s);
  const r = (await s.as('nord').get('/api/recap?from=2026-10-12&to=2026-10-18')).json;
  assert.equal(r.kind, 'coemployeur');
  assert.deepEqual(r.rows.map((x) => x.name), ['Admin', 'Alice', 'Bob', 'Charlie', 'Delphine', 'Eliott']);
  const after = await ledger();
  assert.equal(after.Alice - before.Alice, -240, 'swapped to Usine Sud: the 4 h no longer count for Structure Nord (and the Usine Sud hours never do)');
  assert.equal(after.Bob - before.Bob, -240, 'récup: not counted');
  assert.equal(after.Eliott - before.Eliott, -90, 'cancelled: not counted');
  assert.equal(after.Charlie, before.Charlie);

  // a structure that only Alice and Charlie work for sees only them in its recap
  const created = await s.as('admin').post('/api/admin/users', { login: 'usine', role: 'coemployeur', activityId: ACT.Sud });
  await s.login('usine', created.json.temporaryPassword);
  await s.as('usine').post('/api/auth/password', { current: created.json.temporaryPassword, next: 'usine-new-password-1' });
  assert.deepEqual((await s.as('usine').get('/api/recap?from=2026-10-12&to=2026-10-18')).json.rows.map((x) => x.name), ['Alice', 'Charlie']);
  assert.equal((await s.as('usine').get('/api/employees')).json.employees.length, 6, 'but it sees the whole team');
  await s.close();
});

test('a co-employeur is read-only and locked out of everything administrative', async () => {
  const s = await startServer({ logins: ['nord'] });
  const co = s.as('nord');
  for (const [m, u, b] of [
    ['get', '/api/admin/users'], ['get', '/api/admin/activities'], ['get', '/api/admin/locations'], ['get', '/api/admin/holidays'],
    ['post', '/api/admin/users', { login: 'x1', name: 'x', role: 'admin' }], ['patch', `/api/admin/users/${ID.admin}`, { isActive: false }],
    ['put', `/api/admin/users/${ID.alice}/activities`, { items: [] }], ['get', `/api/admin/users/${ID.alice}/activities`],
    ['put', '/api/admin/holidays/2026-11-12', { kind: 'extra', name: 'x' }],
    ['get', '/api/history'], ['get', '/api/recap/overview?from=2026-10-12&to=2026-10-18'],
    ['post', '/api/events', { userId: ID.alice, mode: 'ponctual', date: '2026-10-30', start: '09:00', end: '10:00', activityId: 1, locationId: 1 }],
    ['post', '/api/leave', { userId: ID.alice, from: '2026-10-26', to: '2026-10-30' }],
    ['put', '/api/me/activities/1', { defaultLocationId: 1 }], ['post', '/api/locations', { name: 'X' }],
  ]) {
    const r = await co[m](u, b);
    assert.equal(r.status, 403, `${m.toUpperCase()} ${u}`);
  }
  assert.equal((await co.get(`/api/schedule?user=${ID.nord}&from=2026-10-12&to=2026-10-12`)).status, 404, 'it has no timetable of its own');
  await s.close();
});

test('unauthenticated requests see nothing; deactivated employees disappear for everybody but admins', async () => {
  const s = await startServer({ logins: ['delphine', 'admin'] });
  const anon = (u) => s.request('GET', u);
  for (const u of ['/api/meta', '/api/employees', '/api/schedule?from=2026-10-12&to=2026-10-12', '/api/global?date=2026-10-12', '/api/recap?from=2026-10-12&to=2026-10-18', '/api/history', '/api/admin/users']) {
    assert.equal((await anon(u)).status, 401, u);
  }
  await s.as('admin').patch(`/api/admin/users/${ID.eliott}`, { isActive: false });
  const c = s.as('delphine');
  assert.ok(!(await c.get('/api/employees')).json.employees.some((e) => e.id === ID.eliott));
  assert.equal((await c.get(`/api/schedule?user=${ID.eliott}&from=2026-10-12&to=2026-10-12`)).status, 404);
  assert.equal((await s.as('admin').get(`/api/schedule?user=${ID.eliott}&from=2026-10-12&to=2026-10-12`)).status, 200);
  assert.equal((await c.get('/api/admin/users')).status, 403);
  await s.close();
});

test('any employee may create a place; a co-employeur may not', async () => {
  const s = await startServer({ logins: ['alice', 'nord'] });
  const r = await s.as('alice').post('/api/locations', { name: 'Salle Verte', color: '#22c55e' });
  assert.equal(r.status, 201); assert.equal(r.json.name, 'Salle Verte');
  assert.equal((await s.as('alice').post('/api/locations', { name: 'Salle Verte' })).status, 409);
  assert.equal((await s.as('nord').post('/api/locations', { name: 'X' })).status, 403);
  assert.ok((await s.as('alice').get('/api/meta')).json.locations.some((l) => l.name === 'Salle Verte'));
  await s.close();
});

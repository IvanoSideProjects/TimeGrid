import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ID, ACT, PASSWORD, makeDb, tmpDir } from './helpers.js';
import { bootstrap } from '../src/services/bootstrap.js';
import { loadConfig } from '../src/config.js';
import fs from 'node:fs';

test('absence counted changes require explicit confirmation for existing entries, including past dates', async (t) => {
  const s = await startServer({ logins: ['admin', 'delphine'] });
  t.after(() => s.close());
  const a = s.as('admin');
  const type = (await a.post('/api/admin/absence-types', { name: 'Confirmation', counted: true })).json;
  const url = `/api/admin/absence-types/${type.id}`;
  assert.equal((await a.patch(url, { counted: false })).status, 200, 'unused type');
  for (const date of ['2026-10-20', '2026-11-03']) {
    assert.equal((await s.as('delphine').post('/api/events', {
      mode: 'ponctual', date, start: '09:00', end: '10:00', activityId: ACT.Delta,
      locationId: 1, status: 'absence', absenceTypeId: type.id,
    })).status, 201);
  }
  assert.equal((await a.patch(url, { counted: false })).status, 200, 'unchanged counted');
  assert.equal((await a.patch(url, { color: '#123456' })).status, 200, 'counted omitted');
  const before = { ...s.db.get('SELECT * FROM absence_types WHERE id = ?', type.id) };
  const logs = s.db.get('SELECT count(*) AS n FROM audit_log').n;
  for (const confirmRecalc of [undefined, false, 'true', 1]) {
    const r = await a.patch(url, { name: 'Must not persist', counted: true, confirmRecalc });
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'CONFIRM_REQUIRED');
    assert.match(r.json.error.message, /2 entrées/);
    assert.match(r.json.error.message, /dont 1 avant aujourd'hui/);
    assert.deepEqual({ ...s.db.get('SELECT * FROM absence_types WHERE id = ?', type.id) }, before);
    assert.equal(s.db.get('SELECT count(*) AS n FROM audit_log').n, logs);
  }
  assert.equal((await a.patch(url, { counted: true, confirmRecalc: true })).json.counted, true);
  assert.equal((await a.patch(url, { counted: false })).json.error.code, 'CONFIRM_REQUIRED', 'both directions');
  assert.equal((await a.patch(url, { counted: false, confirmRecalc: true })).json.counted, false);
});

test('accounts: creation rules, unique logins, one co-employeur per activity, name taken from the activity', async () => {
  const s = await startServer({ logins: ['admin'] });
  const a = s.as('admin');
  assert.equal((await a.post('/api/admin/users', { login: 'carl', name: 'Carl', role: 'user' })).status, 201);
  assert.equal((await a.post('/api/admin/users', { login: 'CARL', name: 'Other', role: 'user' })).json.error.code, 'LOGIN_TAKEN');
  assert.equal((await a.post('/api/admin/users', { login: 'bad login!', name: 'X', role: 'user' })).json.error.code, 'INVALID_FIELD');
  assert.equal((await a.post('/api/admin/users', { login: 'noname', role: 'user' })).json.error.code, 'INVALID_FIELD');
  assert.equal((await a.post('/api/admin/users', { login: 'weakpw', name: 'W', role: 'user', password: 'short' })).json.error.code, 'WEAK_PASSWORD');
  assert.equal((await a.post('/api/admin/users', { login: 'nord2', role: 'coemployeur', activityId: ACT.Nord })).json.error.code, 'COEMPLOYEUR_EXISTS');
  assert.equal((await a.post('/api/admin/users', { login: 'ghost', role: 'coemployeur', activityId: 999 })).json.error.code, 'UNKNOWN_ACTIVITY');

  const usine = await a.post('/api/admin/users', { login: 'usine', role: 'coemployeur', activityId: ACT.Sud, name: 'ignored' });
  assert.equal(usine.status, 201);
  assert.equal(usine.json.user.name, 'Usine Sud');
  assert.equal(s.db.get('SELECT display_name FROM users WHERE login = ?', 'usine').display_name, null);
  // renaming the activity renames the account everywhere
  await a.patch(`/api/admin/activities/${ACT.Sud}`, { name: 'Usine Sud Association' });
  assert.equal(s.db.get('SELECT name FROM v_users WHERE login = ?', 'usine').name, 'Usine Sud Association');
  assert.equal((await a.patch(`/api/admin/users/${usine.json.user.id}`, { name: 'Nope' })).json.error.code, 'NAME_FROM_ACTIVITY');
  assert.equal((await a.patch(`/api/admin/users/${usine.json.user.id}`, { role: 'admin' })).json.error.code, 'ROLE_LOCKED');
  assert.ok(!JSON.stringify((await a.get('/api/admin/users')).json).includes('scrypt'), 'the user list never carries hashes');
  await s.close();
});

test('last administrator is protected; role changes; self-deactivation refused', async () => {
  const s = await startServer({ logins: ['admin'] });
  const a = s.as('admin');
  assert.equal((await a.patch(`/api/admin/users/${ID.admin}`, { isActive: false })).json.error.code, 'LAST_ADMIN');
  assert.equal((await a.patch(`/api/admin/users/${ID.admin}`, { role: 'user' })).json.error.code, 'LAST_ADMIN');
  assert.equal((await a.patch(`/api/admin/users/${ID.delphine}`, { role: 'admin' })).status, 200);
  assert.equal((await s.login('delphine')).json.user.role, 'admin');
  assert.equal((await a.patch(`/api/admin/users/${ID.admin}`, { isActive: false })).json.error.code, 'SELF_DEACTIVATION');
  assert.equal((await s.as('delphine').patch(`/api/admin/users/${ID.admin}`, { isActive: false })).status, 200, 'now another admin exists');
  await s.close();
});

test('password reset by an admin: temporary password, forced change, old password and sessions dead', async () => {
  const s = await startServer({ logins: ['admin', 'bob'] });
  const r = await s.as('admin').patch(`/api/admin/users/${ID.bob}`, { resetPassword: true });
  assert.match(r.json.temporaryPassword, /^[A-Za-z0-9-]{16}$/);
  assert.equal((await s.as('bob').get('/api/auth/me')).status, 401, 'existing sessions are gone');
  assert.equal((await s.request('POST', '/api/auth/login', { body: { login: 'bob', password: PASSWORD } })).status, 401);
  const l = await s.login('bob', r.json.temporaryPassword);
  assert.equal(l.json.user.mustChangePassword, true);
  await s.close();
});

test('each employee\'s list: admins only; add / reorder / archive / delete; warnings; used employers are archived, never deleted', async () => {
  const s = await startServer({ logins: ['admin', 'delphine', 'eliott'] });
  const a = s.as('admin');
  assert.equal((await s.as('delphine').put(`/api/admin/users/${ID.delphine}/activities`, { items: [] })).status, 403, 'an employee cannot edit his own list');
  const list = (await a.get(`/api/admin/users/${ID.eliott}/activities`)).json.items;
  assert.deepEqual(list.map((i) => i.name), ['Bloc Est', 'Atelier Ouest', 'Galerie Kappa', 'Structure Nord', 'Domaine Beta', 'Terrain Lambda']);

  // add Halle Zeta, drop Terrain Lambda (Eliott has a Friday slot for it -> archived), reorder
  const items = [ACT.Zeta, ACT.Est, ACT.Ouest, ACT.Kappa, ACT.Nord, ACT.Beta].map((id) => ({ activityId: id }));
  const r = await a.put(`/api/admin/users/${ID.eliott}/activities`, { items });
  assert.equal(r.status, 200);
  const byName = Object.fromEntries(r.json.items.map((i) => [i.name, i]));
  assert.equal(byName['Halle Zeta'].sortOrder, 0);
  assert.equal(byName['Terrain Lambda'].isActive, false, 'archived, not deleted: Eliott\'s history needs it');
  assert.deepEqual(r.json.warnings, [{ activityId: ACT.Lambda, name: 'Terrain Lambda', recurringSlots: 1 }]);
  // the archived employer disappears from pickers but still shows in the recap while it has hours
  assert.equal((await s.as('eliott').post('/api/events', { mode: 'ponctual', date: '2026-11-03', start: '09:00', end: '10:00', activityId: ACT.Lambda, locationId: 1 })).json.error.code, 'ACTIVITY_NOT_IN_LIST');
  assert.equal((await s.as('eliott').post('/api/events', { mode: 'ponctual', date: '2026-11-03', start: '09:00', end: '10:00', activityId: ACT.Zeta, locationId: 1 })).status, 201);
  const recap = (await s.as('eliott').get('/api/recap?from=2026-10-12&to=2026-10-18')).json;
  const soup = recap.rows.find((x) => x.name === 'Terrain Lambda');
  assert.ok(soup && soup.isActive === false && soup.baselineMinutes === 240);

  // an employer never used can really be removed
  const r2 = await a.put(`/api/admin/users/${ID.eliott}/activities`, { items: items.filter((i) => i.activityId !== ACT.Zeta || false).concat([{ activityId: ACT.Lambda, isActive: true }]) });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.items.find((i) => i.name === 'Terrain Lambda').isActive, true, 'restored');
  assert.equal(r2.json.items.some((i) => i.name === 'Halle Zeta'), true, 'Halle Zeta is used by the ponctual created above: archived rather than removed');
  const charlie = (await a.get(`/api/admin/users/${ID.charlie}/activities`)).json.items;
  const r3 = await a.put(`/api/admin/users/${ID.admin}/activities`, { items: [{ activityId: ACT.Nord }, { activityId: ACT.Omega }] });
  const r4 = await a.put(`/api/admin/users/${ID.admin}/activities`, { items: [{ activityId: ACT.Nord }] });
  assert.equal(r4.json.items.length, 1, 'Comptoir Omega was never used by the admin: really removed');
  assert.ok(charlie.length === 2 && r3.status === 200);

  assert.equal((await a.put(`/api/admin/users/${ID.eliott}/activities`, { items: [{ activityId: 1 }, { activityId: 1 }] })).json.error.code, 'DUPLICATE_ACTIVITY');
  assert.equal((await a.put(`/api/admin/users/${ID.eliott}/activities`, { items: [{ activityId: 999 }] })).json.error.code, 'UNKNOWN_ACTIVITY');
  assert.equal((await a.put(`/api/admin/users/${ID.eliott}/activities`, { items: 'x' })).json.error.code, 'INVALID_FIELD');
  assert.equal((await a.put(`/api/admin/users/${ID.nord}/activities`, { items: [{ activityId: 2 }] })).json.error.code, 'NO_LIST_FOR_COEMPLOYEUR');
  await s.close();
});

test('activities and locations: create / rename / archive, unique names, archived places refused for new entries', async () => {
  const s = await startServer({ logins: ['admin', 'delphine'] });
  const a = s.as('admin');
  const act = await a.post('/api/admin/activities', { name: 'NOUVEAU', defaultLocationId: 1 });
  assert.equal(act.status, 201);
  assert.equal((await a.post('/api/admin/activities', { name: 'nouveau' })).json.error.code, 'NAME_TAKEN', 'case-insensitive');
  assert.equal((await a.patch(`/api/admin/activities/${act.json.id}`, { name: 'Usine Sud' })).json.error.code, 'NAME_TAKEN');
  assert.equal((await a.patch(`/api/admin/activities/${act.json.id}`, { isActive: false })).json.isActive, false);
  assert.equal((await a.post('/api/admin/activities', { name: 'X', defaultLocationId: 99 })).json.error.code, 'UNKNOWN_LOCATION');

  const loc = await a.post('/api/admin/locations', { name: 'Salle B', color: '#123abc' });
  assert.equal(loc.status, 201);
  assert.equal((await a.post('/api/admin/locations', { name: 'salle b' })).json.error.code, 'NAME_TAKEN');
  assert.equal((await a.post('/api/admin/locations', { name: 'Bad', color: 'red' })).json.error.code, 'INVALID_FIELD');
  const ev = { mode: 'ponctual', date: '2026-11-03', start: '09:00', end: '10:00', activityId: ACT.Delta, locationId: loc.json.id };
  assert.equal((await s.as('delphine').post('/api/events', ev)).status, 201);
  await a.patch(`/api/admin/locations/${loc.json.id}`, { isActive: false });
  assert.equal((await s.as('delphine').post('/api/events', ev)).json.error.code, 'UNKNOWN_LOCATION');
  assert.ok(!(await s.as('delphine').get('/api/meta')).json.locations.some((l) => l.id === loc.json.id), 'archived places leave the pickers');
  await s.close();
});

test('colours: one per employer, set by an admin, shown to everybody; an employee only picks his default place', async () => {
  const s = await startServer({ logins: ['admin', 'delphine', 'bob'] });
  const a = s.as('admin'), c = s.as('delphine');
  const r = await c.put(`/api/me/activities/${ACT.Delta}`, { color: '#ABCDEF', defaultLocationId: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.json.defaultLocationId, 1);
  assert.notEqual(r.json.color, '#abcdef', 'a personal colour is ignored');
  assert.equal((await c.put(`/api/me/activities/${ACT.Sud}`, { defaultLocationId: 1 })).status, 404, 'not in her list');
  assert.equal((await c.put('/api/me/location-colors/2', { color: '#111111' })).status, 404, 'personal place colours are gone');

  assert.equal((await a.patch(`/api/admin/activities/${ACT.Delta}`, { color: '#123ABC' })).json.color, '#123abc');
  assert.equal((await a.patch(`/api/admin/activities/${ACT.Delta}`, { color: 'blue' })).json.error.code, 'INVALID_FIELD');
  for (const who of [c, s.as('bob')]) {
    assert.equal((await who.get('/api/meta')).json.activities.find((x) => x.id === ACT.Delta).color, '#123abc', 'the same colour for everybody');
  }
  assert.equal((await c.get('/api/employees')).json.employees.find((e) => e.id === ID.delphine).activities.find((x) => x.activityId === ACT.Delta).color, '#123abc');
  const created = await a.post('/api/admin/activities', { name: 'COULEUR', color: '#00ff00' });
  assert.equal(created.json.color, '#00ff00');

  // a co-employeur account's colour IS its employer's colour
  await a.patch(`/api/admin/users/${ID.nord}`, { color: '#222222' });
  assert.equal((await a.get('/api/admin/activities')).json.activities.find((x) => x.id === ACT.Nord).color, '#222222');
  assert.equal((await a.get('/api/admin/users')).json.users.find((u) => u.id === ID.nord).color, '#222222');
  await s.close();
});

test('first start on an empty database: default places, initial admin from the environment, forced password change', async () => {
  const { db, dir } = makeDb({ withSeed: false });
  const cfg = loadConfig({ DB_PATH: ':memory:', INITIAL_ADMIN_LOGIN: 'Directrice', INITIAL_ADMIN_PASSWORD: 'first-start-secret' });
  const logs = [];
  await bootstrap(db, cfg, (m) => logs.push(m));
  assert.deepEqual(db.all('SELECT name FROM locations ORDER BY id').map((l) => l.name), ['Sur_Site', 'Teletravail', 'Hors_Site']);
  const u = db.get('SELECT login, role, must_change_password FROM users');
  assert.deepEqual({ ...u }, { login: 'directrice', role: 'admin', must_change_password: 1 });
  await bootstrap(db, cfg, () => {});
  assert.equal(db.get('SELECT count(*) AS n FROM users').n, 1, 'idempotent');
  assert.equal(db.get('SELECT count(*) AS n FROM locations').n, 3);
  db.close(); fs.rmSync(dir, { recursive: true });

  const { db: db2, dir: dir2 } = makeDb({ withSeed: false });
  const warn = [];
  await bootstrap(db2, loadConfig({}), (m) => warn.push(m));
  assert.equal(db2.get('SELECT count(*) AS n FROM users').n, 0);
  assert.match(warn.join(' '), /INITIAL_ADMIN_LOGIN/);
  await assert.rejects(bootstrap(db2, loadConfig({ INITIAL_ADMIN_LOGIN: 'x1', INITIAL_ADMIN_PASSWORD: 'short' }), () => {}), /10 caract/);
  db2.close(); fs.rmSync(dir2, { recursive: true });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ID, PASSWORD } from './helpers.js';
import { hashPassword, verifyPassword } from '../src/auth/password.js';

test('every seeded account logs in with the demo password; login is case-insensitive', async () => {
  const s = await startServer({ logins: [] });
  for (const name of Object.keys(ID)) {
    const r = await s.request('POST', '/api/auth/login', { body: { login: name.toUpperCase(), password: PASSWORD } });
    assert.equal(r.status, 200, name);
    assert.equal(r.json.user.id, ID[name]);
    assert.equal(r.json.user.mustChangePassword, false);
    assert.ok(!('password_hash' in r.json.user) && !r.text.includes('scrypt$'));
  }
  const secr = (await s.request('POST', '/api/auth/login', { body: { login: 'nord', password: PASSWORD } })).json.user;
  assert.deepEqual([secr.role, secr.name, secr.activityId], ['coemployeur', 'Structure Nord', 1]);   // takes the activity's name
  await s.close();
});

test('wrong password, unknown login and deactivated account all look the same', async () => {
  const s = await startServer({ logins: ['admin'] });
  const a = await s.request('POST', '/api/auth/login', { body: { login: 'delphine', password: 'wrong-password' } });
  const b = await s.request('POST', '/api/auth/login', { body: { login: 'nobody', password: 'wrong-password' } });
  await s.as('admin').patch(`/api/admin/users/${ID.eliott}`, { isActive: false });
  const c = await s.request('POST', '/api/auth/login', { body: { login: 'eliott', password: PASSWORD } });
  for (const r of [a, b, c]) { assert.equal(r.status, 401); assert.equal(r.json.error.code, 'INVALID_CREDENTIALS'); }
  assert.equal(a.text, b.text); assert.equal(b.text, c.text);
  await s.close();
});

test('brute force: 5 failures lock that login for the window, with Retry-After; other logins unaffected; success resets', async () => {
  const s = await startServer({ logins: [] });
  for (let i = 0; i < 5; i++) assert.equal((await s.request('POST', '/api/auth/login', { body: { login: 'bob', password: 'bad-bad-bad' } })).status, 401);
  const locked = await s.request('POST', '/api/auth/login', { body: { login: 'bob', password: PASSWORD } });   // even the right password is refused
  assert.equal(locked.status, 429);
  assert.equal(locked.json.error.code, 'RATE_LIMITED');
  assert.ok(Number(locked.headers.get('retry-after')) > 0);
  assert.equal((await s.request('POST', '/api/auth/login', { body: { login: 'alice', password: PASSWORD } })).status, 200);
  s.clock.set('2026-10-26T10:16:00Z');                                  // window is 15 minutes
  assert.equal((await s.request('POST', '/api/auth/login', { body: { login: 'bob', password: PASSWORD } })).status, 200);
  await s.close();
});

test('session cookie: HttpOnly, SameSite=Lax, Secure only behind HTTPS proxy; token is not stored in clear', async () => {
  const s = await startServer({ logins: [], env: { TRUST_PROXY: '1' } });
  const plain = await s.request('POST', '/api/auth/login', { body: { login: 'delphine', password: PASSWORD } });
  const c1 = plain.headers.get('set-cookie');
  assert.match(c1, /HttpOnly/); assert.match(c1, /SameSite=Lax/); assert.match(c1, /Path=\//); assert.match(c1, /Max-Age=\d+/);
  assert.doesNotMatch(c1, /Secure/);
  const behind = await s.request('POST', '/api/auth/login', { body: { login: 'delphine', password: PASSWORD }, headers: { 'X-Forwarded-Proto': 'https', 'X-Real-IP': '203.0.113.7' } });
  assert.match(behind.headers.get('set-cookie'), /Secure/);
  const token = c1.split(';')[0].split('=')[1];
  assert.equal(s.db.get('SELECT count(*) AS n FROM sessions WHERE token_hash = ?', token).n, 0, 'the database holds a hash, not the token');
  assert.equal(s.db.get('SELECT count(*) AS n FROM sessions').n, 2);
  await s.close();
});

test('logout really ends the session; idle expiry slides; absolute lifetime caps it', async () => {
  const s = await startServer({ logins: ['delphine'] });
  const me = (name) => s.as(name).get('/api/auth/me');
  assert.equal((await me('delphine')).status, 200);
  const cookie = (await s.request('POST', '/api/auth/login', { body: { login: 'delphine', password: PASSWORD } })).headers.get('set-cookie').split(';')[0];
  assert.equal((await s.request('GET', '/api/auth/me', { cookie })).status, 200);
  assert.equal((await s.request('POST', '/api/auth/logout', { cookie, body: {} })).status, 200);
  assert.equal((await s.request('GET', '/api/auth/me', { cookie })).status, 401, 'revoked server-side, not just forgotten by the browser');

  const c2 = (await s.request('POST', '/api/auth/login', { body: { login: 'delphine', password: PASSWORD } })).headers.get('set-cookie').split(';')[0];
  s.clock.set('2026-11-05T10:00:00Z');                                   // +10 days, idle limit is 14
  assert.equal((await s.request('GET', '/api/auth/me', { cookie: c2 })).status, 200);
  s.clock.set('2026-11-18T10:00:00Z');                                   // +13 days since last use (it slid forward)
  assert.equal((await s.request('GET', '/api/auth/me', { cookie: c2 })).status, 200);
  s.clock.set('2026-12-10T10:00:00Z');                                   // > 14 days idle
  assert.equal((await s.request('GET', '/api/auth/me', { cookie: c2 })).status, 401);

  const c3 = (await s.request('POST', '/api/auth/login', { body: { login: 'delphine', password: PASSWORD } })).headers.get('set-cookie').split(';')[0];
  for (let day = 10; day <= 130; day += 10) {                           // used every 10 days: never idle, but the hard cap is 90 days
    s.clock.set(new Date(Date.parse('2026-12-10T10:00:00Z') + day * 86400000).toISOString());
    const r = await s.request('GET', '/api/auth/me', { cookie: c3 });
    assert.equal(r.status, day < 90 ? 200 : 401, `day ${day}`);
    if (r.status === 401) break;
  }
  await s.close();
});

test('deactivating an account kills its sessions at once', async () => {
  const s = await startServer({ logins: ['admin', 'eliott'] });
  assert.equal((await s.as('eliott').get('/api/auth/me')).status, 200);
  await s.as('admin').patch(`/api/admin/users/${ID.eliott}`, { isActive: false });
  assert.equal((await s.as('eliott').get('/api/auth/me')).status, 401);
  await s.close();
});

test('CSRF guard: mutating requests need the X-TimeGrid header and JSON', async () => {
  const s = await startServer({ logins: ['delphine'] });
  const cookie = (await s.login('delphine')) && s.as('delphine');
  const ev = { mode: 'ponctual', date: '2026-10-30', start: '09:00', end: '10:00', activityId: 3, locationId: 2 };
  const noHeader = await fetch(s.base + '/api/events', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: s.app && (await sessionCookie(s)) }, body: JSON.stringify(ev) });
  assert.equal(noHeader.status, 403);
  const form = await fetch(s.base + '/api/events', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-TimeGrid': '1', Cookie: await sessionCookie(s) }, body: 'a=b' });
  assert.equal(form.status, 415);
  assert.equal((await cookie.post('/api/events', ev)).status, 201);
  await s.close();
});
async function sessionCookie(s) {
  const r = await s.request('POST', '/api/auth/login', { body: { login: 'delphine', password: PASSWORD } });
  return r.headers.get('set-cookie').split(';')[0];
}

test('forced password change: a reset account can do nothing else until it picks its own password', async () => {
  const s = await startServer({ logins: ['admin'] });
  const created = await s.as('admin').post('/api/admin/users', { login: 'newbie', name: 'Newbie', role: 'user' });
  assert.equal(created.status, 201);
  const temp = created.json.temporaryPassword;
  assert.match(temp, /^[A-Za-z0-9]{4}-[A-Za-z0-9]{5}-[A-Za-z0-9]{5}$/);
  const l = await s.login('newbie', temp);
  assert.equal(l.json.user.mustChangePassword, true);
  const n = s.as('newbie');
  assert.equal((await n.get('/api/meta')).json.error.code, 'PASSWORD_CHANGE_REQUIRED');
  assert.equal((await n.get('/api/auth/me')).status, 200);
  assert.equal((await n.post('/api/auth/password', { current: temp, next: 'short' })).json.error.code, 'WEAK_PASSWORD');
  assert.equal((await n.post('/api/auth/password', { current: 'not-the-one', next: 'a-long-new-password' })).json.error.code, 'WRONG_CURRENT_PASSWORD');
  assert.equal((await n.post('/api/auth/password', { current: temp, next: 'a-long-new-password' })).status, 200);
  assert.equal((await n.get('/api/meta')).status, 200);
  assert.equal((await s.request('POST', '/api/auth/login', { body: { login: 'newbie', password: temp } })).status, 401, 'old password is dead');
  assert.equal((await s.request('POST', '/api/auth/login', { body: { login: 'newbie', password: 'a-long-new-password' } })).status, 200);
  await s.close();
});

test('changing a password signs out the other devices', async () => {
  const s = await startServer({ logins: ['bob'] });
  const other = (await s.request('POST', '/api/auth/login', { body: { login: 'bob', password: PASSWORD } })).headers.get('set-cookie').split(';')[0];
  assert.equal((await s.as('bob').post('/api/auth/password', { current: PASSWORD, next: 'brand-new-secret-1' })).status, 200);
  assert.equal((await s.as('bob').get('/api/auth/me')).status, 200, 'this device stays signed in');
  assert.equal((await s.request('GET', '/api/auth/me', { cookie: other })).status, 401, 'the other one is out');
  await s.close();
});

test('scrypt: self-describing, upgradable, constant-shape verification', async () => {
  const h = await hashPassword('correct horse battery');
  assert.match(h, /^scrypt\$32768\$8\$3\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  assert.deepEqual(await verifyPassword('correct horse battery', h), { ok: true, needsRehash: false });
  assert.equal((await verifyPassword('correct horse batterz', h)).ok, false);
  // an older, cheaper hash still verifies and is flagged for silent upgrade
  const crypto = await import('node:crypto');
  const salt = crypto.randomBytes(16);
  const weak = crypto.scryptSync('legacy-password', salt, 32, { N: 16384, r: 8, p: 1 });
  const stored = `scrypt$16384$8$1$${salt.toString('base64')}$${weak.toString('base64')}`;
  assert.deepEqual(await verifyPassword('legacy-password', stored), { ok: true, needsRehash: true });
  assert.equal((await verifyPassword('x', 'not-a-hash')).ok, false);
  assert.equal((await verifyPassword('x', 'scrypt$99999999999$8$1$AA==$AA==')).ok, false, 'absurd cost parameters are refused, not executed');
});

test('a weak legacy hash is upgraded at the next successful login', async () => {
  const s = await startServer({ logins: [] });
  const crypto = await import('node:crypto');
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync('legacy-password', salt, 32, { N: 16384, r: 8, p: 1 });
  s.db.run('UPDATE users SET password_hash = ? WHERE id = ?', `scrypt$16384$8$1$${salt.toString('base64')}$${key.toString('base64')}`, ID.charlie);
  assert.equal((await s.request('POST', '/api/auth/login', { body: { login: 'charlie', password: 'legacy-password' } })).status, 200);
  assert.match(s.db.get('SELECT password_hash FROM users WHERE id = ?', ID.charlie).password_hash, /^scrypt\$32768\$8\$3\$/);
  assert.equal((await s.request('POST', '/api/auth/login', { body: { login: 'charlie', password: 'legacy-password' } })).status, 200);
  await s.close();
});

test('API protocol hygiene: unknown route 404, wrong method 405, bad JSON 400, huge body 413, errors never leak stack traces', async () => {
  const s = await startServer({ logins: ['delphine'] });
  assert.equal((await s.request('GET', '/api/nope')).status, 404);
  assert.equal((await s.request('GET', '/index.html')).status, 404);
  assert.equal((await s.request('PUT', '/api/auth/me', { body: {} })).status, 405);
  const bad = await fetch(s.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-TimeGrid': '1' }, body: '{not json' });
  assert.equal(bad.status, 400);
  const big = await fetch(s.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-TimeGrid': '1' }, body: JSON.stringify({ login: 'x'.repeat(400000) }) });
  assert.equal(big.status, 413);
  const r = await s.request('GET', '/api/schedule?from=2026-02-30&to=2026-03-01', { cookie: s.as && undefined });
  assert.equal(r.status, 401);
  const noisy = await s.as('delphine').get('/api/schedule?from=banana&to=2026-03-01');
  assert.equal(noisy.status, 422);
  assert.ok(!noisy.text.includes('node:') && !noisy.text.includes('at '));
  await s.close();
});

test('demo data: activity ids match ACT, and the docs give the same demo password and logins', async () => {
  const { makeDb, ACT, backendRoot } = await import('./helpers.js');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { db } = makeDb();
  const acts = db.all('SELECT id, name FROM activities WHERE is_private = 0 ORDER BY id');
  assert.deepEqual(Object.fromEntries(acts.map((a) => [a.name.split(' ').at(-1), a.id])), ACT);
  db.close();
  const seed = fs.readFileSync(path.join(backendRoot, 'db/seed_demo.sql'), 'utf8');
  assert.ok(seed.includes(PASSWORD), 'db/seed_demo.sql gives the demo password');
  // The docs are not in the Docker image (its build runs these tests) nor in the deploy-only public repo.
  for (const doc of ['../DEVELOPMENT.md', 'README.md']) {
    const file = path.join(backendRoot, doc);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.includes(PASSWORD), `${doc} gives the demo password`);
    if (doc === '../DEVELOPMENT.md') {
      for (const login of Object.keys(ID)) assert.ok(text.includes(`\`${login}\``), `DEVELOPMENT.md lists ${login}`);
    }
  }
});

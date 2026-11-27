// The real thing: `node server.js` as a child process, like Docker will run it.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir, backendRoot, PASSWORD, startServer, ID } from './helpers.js';

import net from 'node:net';

// Every server this file starts is killed when the file ends, even if an assertion failed half-way
// (a leftover server would answer the next run's health check on the same port).
const children = new Set();
// `after` runs once the file's tests are done: without it a server left running by a failed assertion keeps this
// test process alive until the runner's timeout, and the 'exit' hook below never fires.
const killAll = () => { for (const c of children) { try { c.kill('SIGKILL'); } catch { /* already gone */ } } };
after(killAll);
process.on('exit', killAll);

/** A port nobody listens on right now. */
const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.once('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

async function boot(dir, extraEnv = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(backendRoot, 'server.js')], {
    env: { PATH: process.env.PATH, DB_PATH: path.join(dir, 'data', 'timegrid.db'), PORT: String(port), HOST: '127.0.0.1', LOG_REQUESTS: '0', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(child); child.once('exit', () => children.delete(child));
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) return { child, base, port, log: () => out }; } catch { /* not yet */ }
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode}):\n${out}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill('SIGKILL');
  throw new Error(`server did not start:\n${out}`);
}
const stop = (srv) => new Promise((resolve) => { srv.child.once('exit', (code, sig) => resolve({ code, sig })); srv.child.kill('SIGTERM'); });
const call = async (base, method, url, { body, cookie } = {}) => {
  const res = await fetch(base + url, { method, headers: { 'X-TimeGrid': '1', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined, headers: res.headers };
};

// Windows has no SIGTERM (a child is simply terminated) and no /proc: these two tests describe the Linux server.
const LINUX_ONLY = process.platform === 'win32' ? 'Linux uniquement (signaux, /proc)' : false;

test('cold start on an empty folder: creates the database, migrates, makes the first admin; clean shutdown; restart keeps everything', { skip: LINUX_ONLY }, async () => {
  const dir = tmpDir('tg-life-');
  const env = { INITIAL_ADMIN_LOGIN: 'directrice', INITIAL_ADMIN_PASSWORD: 'first-start-secret' };

  let srv = await boot(dir, env);
  const health = (await call(srv.base, 'GET', '/api/health')).json;
  assert.deepEqual([health.status, health.schemaVersion, health.expectedSchemaVersion], ['ok', 5, 5]);
  assert.match(srv.log(), /administrateur initial créé/);
  assert.ok(fs.existsSync(path.join(dir, 'data', 'timegrid.db')), 'the database lives in the bind-mounted folder');

  const login = await call(srv.base, 'POST', '/api/auth/login', { body: { login: 'directrice', password: 'first-start-secret' } });
  assert.equal(login.status, 200);
  assert.equal(login.json.user.mustChangePassword, true);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await call(srv.base, 'POST', '/api/auth/password', { cookie, body: { current: 'first-start-secret', next: 'my-own-long-password' } })).status, 200);
  const created = await call(srv.base, 'POST', '/api/admin/activities', { cookie, body: { name: 'MaStructure', defaultLocationId: 1 } });
  assert.equal(created.status, 201);
  assert.equal((await call(srv.base, 'GET', '/api/meta', { cookie })).json.locations.length, 3);

  const { code, sig } = await stop(srv);
  assert.deepEqual([code, sig], [0, null], 'SIGTERM = graceful exit code 0');
  const wal = path.join(dir, 'data', 'timegrid.db-wal');
  assert.ok(!fs.existsSync(wal) || fs.statSync(wal).size === 0, 'the WAL was folded back into the main file at shutdown');

  // restart: nothing lost, same session still valid, no second admin, no re-seeding
  srv = await boot(dir, env);
  assert.equal((await call(srv.base, 'GET', '/api/auth/me', { cookie })).status, 200, 'sessions live in the database, so they survive a restart');
  assert.equal((await call(srv.base, 'GET', '/api/admin/activities', { cookie })).json.activities.length, 1 + 1);   // + the built-in « Privé »
  assert.equal((await call(srv.base, 'GET', '/api/admin/users', { cookie })).json.users.length, 1);
  await stop(srv);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a crash (kill -9) in the middle of activity loses nothing that was acknowledged (WAL recovery)', async () => {
  const dir = tmpDir('tg-crash-');
  const env = { INITIAL_ADMIN_LOGIN: 'boss', INITIAL_ADMIN_PASSWORD: 'first-start-secret' };
  const srv = await boot(dir, env);
  const cookie = (await call(srv.base, 'POST', '/api/auth/login', { body: { login: 'boss', password: 'first-start-secret' } })).headers.get('set-cookie').split(';')[0];
  await call(srv.base, 'POST', '/api/auth/password', { cookie, body: { current: 'first-start-secret', next: 'my-own-long-password' } });
  for (let i = 0; i < 5; i++) assert.equal((await call(srv.base, 'POST', '/api/admin/activities', { cookie, body: { name: `ACT${i}` } })).status, 201);
  srv.child.kill('SIGKILL');
  await new Promise((r) => srv.child.once('exit', r));
  const again = await boot(dir, env);
  assert.equal((await call(again.base, 'GET', '/api/admin/activities', { cookie })).json.activities.length, 5 + 1);   // + the built-in « Privé »
  assert.equal(((await call(again.base, 'GET', '/api/health')).json).status, 'ok');
  await stop(again);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('memory stays under the 100 MB budget under load (logins + reads + writes)', { skip: LINUX_ONLY }, async () => {
  const dir = tmpDir('tg-mem-');
  const srv = await boot(dir, { INITIAL_ADMIN_LOGIN: 'boss', INITIAL_ADMIN_PASSWORD: 'first-start-secret' });
  const rss = () => Number(fs.readFileSync(`/proc/${srv.child.pid}/status`, 'utf8').match(/VmRSS:\s+(\d+) kB/)[1]) / 1024;
  const idle = rss();
  const cookie = (await call(srv.base, 'POST', '/api/auth/login', { body: { login: 'boss', password: 'first-start-secret' } })).headers.get('set-cookie').split(';')[0];
  await call(srv.base, 'POST', '/api/auth/password', { cookie, body: { current: 'first-start-secret', next: 'my-own-long-password' } });
  // 40 simultaneous password verifications (each one needs ~32 MiB of scrypt memory; the server lets only two run at once)
  const burst = await Promise.all(Array.from({ length: 40 }, () => call(srv.base, 'POST', '/api/auth/login', { body: { login: 'boss', password: 'wrong-password-xx' } })));
  assert.ok(burst.every((r) => r.status === 401 || r.status === 429));
  for (let i = 0; i < 300; i++) await call(srv.base, 'GET', '/api/schedule?user=1&from=2026-10-01&to=2026-11-11', { cookie });
  const loaded = rss();
  console.log(`      RSS idle ${idle.toFixed(0)} MB, after load ${loaded.toFixed(0)} MB`);
  assert.ok(loaded < 100, `RSS ${loaded.toFixed(0)} MB`);
  await stop(srv);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('concurrency: parallel readers and writers on the shared database never fail or corrupt', async () => {
  const s = await startServer({ logins: ['admin', 'delphine', 'eliott', 'alice'] });
  const jobs = [];
  for (let i = 0; i < 60; i++) {
    const who = ['delphine', 'eliott', 'alice', 'admin'][i % 4];
    jobs.push(s.as(who).get(`/api/schedule?user=${who === 'admin' ? 1 : ID[who]}&from=2026-10-19&to=2026-10-25`));
    if (i % 3 === 0 && who !== 'admin') {
      const act = { delphine: 3, eliott: 4, alice: 3 }[who];
      jobs.push(s.as(who).post('/api/events', { mode: 'ponctual', date: `2026-11-${String(1 + (i % 28)).padStart(2, '0')}`, start: '09:00', end: '10:00', activityId: act, locationId: 1 }));
    }
  }
  const res = await Promise.all(jobs);
  assert.ok(res.every((r) => r.status === 200 || r.status === 201), JSON.stringify(res.filter((r) => ![200, 201].includes(r.status)).slice(0, 2).map((r) => r.text)));
  const writes = res.filter((r) => r.status === 201).length;
  assert.equal(s.db.get("SELECT count(*) AS n FROM audit_log WHERE action = 'ponctual.create'").n, writes);
  assert.equal(s.db.get("SELECT count(*) AS n FROM audit_changes").n, writes);
  assert.equal(s.db.pragma('integrity_check'), 'ok');
  assert.deepEqual(s.db.all('PRAGMA foreign_key_check'), []);
  await s.close();
});

test('an external process (the CSV backup script) can read the database while the API is writing', async () => {
  const dir = tmpDir('tg-wal-');
  const srv = await boot(dir, { INITIAL_ADMIN_LOGIN: 'boss', INITIAL_ADMIN_PASSWORD: 'first-start-secret' });
  const cookie = (await call(srv.base, 'POST', '/api/auth/login', { body: { login: 'boss', password: 'first-start-secret' } })).headers.get('set-cookie').split(';')[0];
  await call(srv.base, 'POST', '/api/auth/password', { cookie, body: { current: 'first-start-secret', next: 'my-own-long-password' } });
  const { openDb } = await import('../src/db/connection.js');
  const reader = openDb(path.join(dir, 'data', 'timegrid.db'));
  let writes = 0, reads = 0;
  for (let i = 0; i < 20; i++) {
    const w = call(srv.base, 'POST', '/api/admin/activities', { cookie, body: { name: `W${i}` } });
    reads += reader.get('SELECT count(*) AS n FROM activities').n >= 0 ? 1 : 0;      // never blocked by the writer
    assert.equal((await w).status, 201); writes++;
  }
  assert.equal(reader.get('SELECT count(*) AS n FROM activities').n, 20 + 1);                 // + the built-in « Privé »
  assert.equal([writes, reads].join(), '20,20');
  reader.close();
  await stop(srv);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('reset-password CLI recovers a locked-out administrator without any SQL', async () => {
  const dir = tmpDir('tg-cli-');
  const env = { INITIAL_ADMIN_LOGIN: 'boss', INITIAL_ADMIN_PASSWORD: 'first-start-secret' };
  const srv = await boot(dir, env);
  await stop(srv);
  const out = await new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(backendRoot, 'src', 'cli', 'reset-password.js'), 'boss'],
      { env: { PATH: process.env.PATH, DB_PATH: path.join(dir, 'data', 'timegrid.db') } });
    let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; });
    p.on('exit', (c) => (c === 0 ? resolve(o) : reject(new Error(o))));
  });
  const temp = out.match(/: ([A-Za-z0-9-]{16})/)[1];
  const again = await boot(dir, env);
  assert.equal((await call(again.base, 'POST', '/api/auth/login', { body: { login: 'boss', password: 'first-start-secret' } })).status, 401);
  const ok = await call(again.base, 'POST', '/api/auth/login', { body: { login: 'boss', password: temp } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.user.mustChangePassword, true);
  await stop(again);
  fs.rmSync(dir, { recursive: true, force: true });
});

// Test harness: a real server on a random port, a real SQLite file (schema + seed + migrations), real HTTP.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db/connection.js';
import { migrate } from '../src/db/migrate.js';
import { createApp } from '../src/http/app.js';
import { loadConfig } from '../src/config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const backendRoot = path.resolve(here, '..');
export const schemaFile = path.join(backendRoot, 'db', 'schema.sql');
export const seedFile = path.join(backendRoot, 'db', 'seed_demo.sql');
export const migrationsDir = path.join(backendRoot, 'db', 'migrations');

export const PASSWORD = 'TimeGridDemo';
export const ID = { delphine: 1, eliott: 2, admin: 3, alice: 4, bob: 5, charlie: 6, nord: 7 };
export const ACT = { Nord: 1, Sud: 2, Delta: 3, Est: 4, Ouest: 5, Kappa: 6, Beta: 7, Lambda: 8, Sigma: 9, Gamma: 10, Zeta: 11, Omega: 12 };   // keys = second word of each activity name

export function tmpDir(prefix = 'tg-') { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

/** A migrated database file. withSeed = demo data (loaded on the v1 baseline, then upgraded, like the real path). */
export function makeDb({ withSeed = true } = {}) {
  const dir = tmpDir();
  const file = path.join(dir, 'timegrid.db');
  const db = openDb(file);
  if (withSeed) {
    db.exec(fs.readFileSync(schemaFile, 'utf8'));
    db.exec(fs.readFileSync(seedFile, 'utf8'));
  }
  migrate(db, { schemaFile, migrationsDir, backupDir: path.join(dir, 'pre') });
  return { db, file, dir };
}

/**
 * Starts the API. The clock is mutable: tests call `clock.set('2027-01-04T10:00:00Z')` to travel in time.
 * The default "today" is Monday 26 Oct 2026 (the first day of ISO week 44, an even week).
 */
export async function startServer({ withSeed = true, env = {}, now = '2026-10-26T10:00:00Z', logins = Object.keys(ID) } = {}) {
  const { db, file, dir } = makeDb({ withSeed });
  const cfg = loadConfig({ DB_PATH: file, APP_TIMEZONE: 'Europe/Paris', LOG_REQUESTS: '0', ...env });
  const clock = { t: Date.parse(now), now() { return this.t; }, set(iso) { this.t = Date.parse(iso); } };
  const app = createApp({ db, cfg, clock, log: () => {} });
  const server = http.createServer(app.handle);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  server.unref();                       // a failed test must not keep the process alive
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(method, url, { body, cookie, headers = {} } = {}) {
    const h = { 'X-TimeGrid': '1', ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (cookie) h.Cookie = cookie;
    const res = await fetch(base + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json; try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
    return { status: res.status, json, text, headers: res.headers };
  }

  const sessions = new Map();
  async function login(name, password = PASSWORD) {
    const r = await request('POST', '/api/auth/login', { body: { login: name, password } });
    if (r.status !== 200) throw new Error(`login ${name} -> ${r.status} ${r.text}`);
    sessions.set(name, r.headers.get('set-cookie').split(';')[0]);
    return r;
  }
  /** Authenticated client: as('alice').get('/api/...') */
  function as(name) {
    const cookie = () => sessions.get(name);
    return {
      get: (u) => request('GET', u, { cookie: cookie() }),
      post: (u, body) => request('POST', u, { cookie: cookie(), body: body ?? {} }),
      put: (u, body) => request('PUT', u, { cookie: cookie(), body }),
      patch: (u, body) => request('PATCH', u, { cookie: cookie(), body }),
      del: (u) => request('DELETE', u, { cookie: cookie() }),
    };
  }
  if (withSeed) await Promise.all(logins.map((n) => login(n)));

  return {
    base, db, file, dir, cfg, clock, request, login, as, app,
    async close() { await new Promise((r) => { server.close(r); server.closeAllConnections?.(); }); db.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

export const hours = (m) => m / 60;

// Entry point: open the database, bring it to the latest schema, create the first admin if needed, serve.
import http from 'node:http';
import { loadConfig } from './src/config.js';
import { openDb } from './src/db/connection.js';
import { migrate } from './src/db/migrate.js';
import { bootstrap } from './src/services/bootstrap.js';
import { createApp } from './src/http/app.js';
import { purgeExpiredSessions } from './src/auth/sessions.js';

const cfg = loadConfig();
const log = (m) => console.log(m);

const db = openDb(cfg.dbPath);
const result = migrate(db, { schemaFile: cfg.schemaFile, migrationsDir: cfg.migrationsDir, backupDir: cfg.preMigrationBackupDir, log });
if (result.applied.length) log(`base mise à jour : v${result.from} -> v${result.to}`);
await bootstrap(db, cfg, log);
purgeExpiredSessions(db, Date.now());

// TEST / DEMO ONLY: TG_TEST_NOW=2026-10-26T09:00:00+01:00 makes the server believe it is that moment (the clock then
// runs normally from there), so browser tests and manual screenshots always see the same weeks. Never set in production.
let clock;
if (process.env.TG_TEST_NOW) {
  const offset = Date.parse(process.env.TG_TEST_NOW) - Date.now();
  if (Number.isNaN(offset)) throw new Error('TG_TEST_NOW : date invalide');
  clock = { now: () => Date.now() + offset };
  log(`ATTENTION : horloge de test (TG_TEST_NOW=${process.env.TG_TEST_NOW})`);
}
const { handle } = createApp({ db, cfg, log, ...(clock ? { clock } : {}) });
const server = http.createServer(handle);
server.requestTimeout = 30_000;
server.headersTimeout = 15_000;
server.keepAliveTimeout = 65_000;               // longer than nginx's, so nginx never reuses a connection we just closed

const sweeper = setInterval(() => {
  try { purgeExpiredSessions(db, Date.now()); } catch (e) { log(`nettoyage des sessions : ${e.message}`); }
}, 3_600_000);
sweeper.unref();

server.listen(cfg.port, cfg.host, () => log(`TimeGrid API : http://${cfg.host}:${cfg.port}  (base ${cfg.dbPath}, v${db.pragma('user_version')})`));

let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  log(`${signal} : arrêt propre`);
  server.close(() => {
    try { db.exec('PRAGMA optimize'); db.checkpoint(); db.close(); } catch (e) { log(`fermeture de la base : ${e.message}`); }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// `npm run migrate` : apply pending migrations without starting the server.
import { loadConfig } from '../config.js';
import { openDb } from './connection.js';
import { migrate } from './migrate.js';

const cfg = loadConfig();
const db = openDb(cfg.dbPath);
const r = migrate(db, { schemaFile: cfg.schemaFile, migrationsDir: cfg.migrationsDir, backupDir: cfg.preMigrationBackupDir, log: console.log });
console.log(r.applied.length ? `base à jour : v${r.from} -> v${r.to} (${r.applied.join(', ')})` : `base déjà à jour (v${r.to})`);
db.close();

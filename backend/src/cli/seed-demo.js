// Loads the DEMO data (7 accounts, all with the password "TimeGridDemo") into a brand-new database.
//   npm run seed-demo          -> refuses if the database already contains anything
// For testing only: never run this on the association's real database.
import fs from 'node:fs';
import { loadConfig } from '../config.js';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import path from 'node:path';

const cfg = loadConfig();
const db = openDb(cfg.dbPath);
if (Number(db.pragma('user_version')) !== 0) {
  console.error(`refus : la base ${cfg.dbPath} n'est pas vide (version ${db.pragma('user_version')}). Le jeu de démonstration ne se charge que dans une base neuve.`);
  db.close();
  process.exit(1);
}
db.exec(fs.readFileSync(cfg.schemaFile, 'utf8'));                                  // v1 baseline ...
db.exec(fs.readFileSync(path.join(path.dirname(cfg.schemaFile), 'seed_demo.sql'), 'utf8'));
const r = migrate(db, { schemaFile: cfg.schemaFile, migrationsDir: cfg.migrationsDir, backupDir: cfg.preMigrationBackupDir, log: console.log });   // ... then the same upgrade path real data takes
console.log(`jeu de démonstration chargé (v${r.to}). Comptes : delphine, eliott, admin, alice, bob, charlie, nord — mot de passe : TimeGridDemo`);
db.close();

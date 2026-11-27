// Brings any database file up to the latest schema, unattended, on every start.
//
//   user_version 0   empty file          -> db/schema.sql (= version 1), then every migration
//   user_version N   existing database   -> every db/migrations/NNN_*.sql with NNN > N, in order
//
// Each SQL file runs in its own transaction and ends with `PRAGMA user_version = NNN`, so a failure
// leaves the database exactly as it was. Before touching an existing database a VACUUM INTO copy
// is written to the pre-migration folder (the five most recent are kept).
import fs from 'node:fs';
import path from 'node:path';

const FILE_RE = /^(\d{3})_[a-z0-9_]+\.sql$/;

export function listMigrations(dir) {
  return fs.readdirSync(dir)
    .map((f) => ({ file: f, m: FILE_RE.exec(f) }))
    .filter((x) => x.m)
    .map((x) => ({ version: Number(x.m[1]), path: path.join(dir, x.file), name: x.file }))
    .sort((a, b) => a.version - b.version);
}

export function latestVersion(dir) {
  const all = listMigrations(dir);
  return all.length ? all[all.length - 1].version : 1;
}

function stamp(d = new Date()) {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function pruneOld(dir, keep) {
  const files = fs.readdirSync(dir).filter((f) => f.startsWith('pre-migration-') && f.endsWith('.db')).sort();
  for (const f of files.slice(0, Math.max(0, files.length - keep))) fs.unlinkSync(path.join(dir, f));
}

export function migrate(db, { schemaFile, migrationsDir, backupDir, log = () => {}, now = () => new Date() }) {
  const current = Number(db.pragma('user_version'));
  const steps = [];
  if (current < 1) steps.push({ version: 1, path: schemaFile, name: 'schema.sql' });
  for (const m of listMigrations(migrationsDir)) if (m.version > Math.max(current, 1)) steps.push(m);
  if (steps.length === 0) return { from: current, to: current, applied: [] };

  if (current >= 1 && db.file !== ':memory:') {
    const dest = path.join(backupDir, `pre-migration-v${String(current).padStart(3, '0')}-${stamp(now())}.db`);
    db.snapshotTo(dest);
    pruneOld(backupDir, 5);
    log(`copie de sécurité avant migration : ${dest}`);
  }

  const applied = [];
  for (const step of steps) {
    const sql = fs.readFileSync(step.path, 'utf8');
    log(`migration ${step.name} ...`);
    try {
      db.exec(sql);
    } catch (e) {
      try { if (db.inTransaction) db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw new Error(`échec de la migration ${step.name} (base inchangée) : ${e.message}`);
    } finally {
      // A migration that rebuilds a table turns foreign keys off around its transaction; never leave them off.
      db.exec('PRAGMA foreign_keys = ON');
    }
    const now_ = Number(db.pragma('user_version'));
    if (now_ !== step.version) {
      throw new Error(`la migration ${step.name} aurait dû finir par PRAGMA user_version = ${step.version} (trouvé ${now_})`);
    }
    applied.push(step.name);
  }

  db.resetStatements?.();                     // tables were rebuilt: statements prepared earlier may describe old columns
  const violations = db.all('PRAGMA foreign_key_check');
  if (violations.length) throw new Error(`contraintes de clés étrangères violées après migration : ${JSON.stringify(violations.slice(0, 3))}`);
  return { from: current, to: steps[steps.length - 1].version, applied };
}

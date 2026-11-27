import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db/connection.js';
import { migrate, listMigrations } from '../src/db/migrate.js';
import { makeDb, tmpDir, schemaFile, seedFile, migrationsDir, ID } from './helpers.js';
import { addDays, isoParity, dateRange } from '../src/lib/dates.js';
import { expandDays, rowToSlot } from '../src/services/occurrences.js';

test('a brand-new empty file is brought to the latest version, in WAL mode, with foreign keys enforced', () => {
  const { db, dir } = makeDb({ withSeed: false });
  assert.equal(db.pragma('user_version'), 5);
  assert.equal(String(db.pragma('journal_mode')).toLowerCase(), 'wal');
  assert.equal(db.pragma('foreign_keys'), 1);
  assert.equal(db.pragma('synchronous'), 1);                     // NORMAL
  assert.equal(db.pragma('busy_timeout'), 5000);
  assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
  assert.equal(db.pragma('integrity_check'), 'ok');
  db.close(); fs.rmSync(dir, { recursive: true });
});

test('per-connection pragmas are re-applied on EVERY open (they are not stored in the file)', () => {
  const { db, file, dir } = makeDb({ withSeed: false });
  db.close();
  const again = openDb(file);
  assert.equal(again.pragma('foreign_keys'), 1);
  assert.equal(again.pragma('synchronous'), 1);
  assert.equal(again.pragma('busy_timeout'), 5000);
  assert.throws(() => again.run("INSERT INTO events (user_id, activity_id, location_id, mode, day_of_week, start_time, end_time) VALUES (999, 1, 1, 'weekly', 0, '08:00', '09:00')"), /FOREIGN KEY/);
  again.close(); fs.rmSync(dir, { recursive: true });
});

test('re-running the migrator on an up-to-date database does nothing', () => {
  const { db, dir } = makeDb();
  const r = migrate(db, { schemaFile, migrationsDir, backupDir: path.join(dir, 'pre') });
  assert.deepEqual(r.applied, []);
  db.close(); fs.rmSync(dir, { recursive: true });
});

test('upgrade of an existing v1 database: pre-migration copy is written, data kept, anchors reproduce ISO parity in the creation year', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'v1.db');
  const db = openDb(file);
  db.exec(fs.readFileSync(schemaFile, 'utf8'));
  db.exec(fs.readFileSync(seedFile, 'utf8'));
  assert.equal(db.pragma('user_version'), 1);
  const before = db.get('SELECT count(*) AS n FROM events').n;

  const r = migrate(db, { schemaFile, migrationsDir, backupDir: path.join(dir, 'pre') });
  assert.deepEqual(r.applied, ['002_cycle_anchor_and_audit.sql', '003_colors_leave_holidays.sql', '004_family_a_groups.sql', '005_calendar_feeds.sql']);
  assert.equal(db.get('SELECT count(*) AS n FROM events').n, before);
  assert.equal(db.pragma('user_version'), 5);

  const backups = fs.readdirSync(path.join(dir, 'pre'));
  assert.equal(backups.length, 1);
  const copy = openDb(path.join(dir, 'pre', backups[0]));
  assert.equal(copy.pragma('user_version'), 1, 'the safety copy is the v1 database');
  assert.equal(copy.get('SELECT count(*) AS n FROM events').n, before);
  copy.close();

  // every legacy bi-weekly slot now behaves exactly like the old ISO-parity rule during all of 2026
  const rows = db.all("SELECT * FROM events WHERE mode LIKE 'biweekly%'");
  assert.ok(rows.length >= 7);
  for (const row of rows) {
    assert.ok(row.cycle_anchor, `slot ${row.id} has an anchor`);
    const slot = rowToSlot(row);
    for (const d of dateRange('2026-01-01', '2026-12-27')) {
      const days = expandDays({ slots: [slot], ponctuals: [] }, d, d);
      const parityRule = isoParity(d) === (row.mode === 'biweekly_odd' ? 'odd' : 'even') && days[0].date && new Date(d + 'T12:00:00Z').getUTCDay() === ((row.day_of_week + 1) % 7);
      assert.equal(days[0].baseline.length === 1, !!parityRule, `${d} slot ${row.id}`);
    }
  }
  db.close(); fs.rmSync(dir, { recursive: true });
});

test('a failing migration leaves the database untouched', () => {
  const dir = tmpDir();
  const mig = path.join(dir, 'migrations'); fs.mkdirSync(mig);
  fs.copyFileSync(path.join(migrationsDir, '002_cycle_anchor_and_audit.sql'), path.join(mig, '002_cycle_anchor_and_audit.sql'));
  fs.writeFileSync(path.join(mig, '003_broken.sql'), "BEGIN IMMEDIATE;\nCREATE TABLE ok_table (id INTEGER);\nCREATE TABLE ok_table (id INTEGER);\nPRAGMA user_version = 3;\nCOMMIT;\n");
  const db = openDb(path.join(dir, 'x.db'));
  assert.throws(() => migrate(db, { schemaFile, migrationsDir: mig, backupDir: path.join(dir, 'pre') }), /003_broken\.sql/);
  assert.equal(db.pragma('user_version'), 2, 'stays at the last good version');
  assert.equal(db.get("SELECT count(*) AS n FROM sqlite_master WHERE name = 'ok_table'").n, 0, 'the half-applied step was rolled back');
  assert.equal(db.inTransaction, false);
  db.close(); fs.rmSync(dir, { recursive: true });
});

test('migration files are numbered without gaps', () => {
  const v = listMigrations(migrationsDir).map((m) => m.version);
  assert.deepEqual(v, v.map((_, i) => i + 2));
});

test('cycle_anchor rules are enforced by the database itself', () => {
  const { db, dir } = makeDb();
  const ins = (mode, anchor) => db.run(
    `INSERT INTO events (user_id, activity_id, location_id, mode, day_of_week, start_time, end_time, cycle_anchor) VALUES (1, 3, 2, ?, 0, '08:00', '09:00', ?)`, mode, anchor);
  assert.throws(() => ins('biweekly_even', null), /cycle_anchor/);                   // bi-weekly needs an anchor
  assert.throws(() => ins('weekly', '2026-10-26'), /cycle_anchor/);                  // weekly must not have one
  assert.throws(() => ins('biweekly_even', '2026-10-27'), /CHECK|constraint/i);      // not a Monday
  assert.throws(() => ins('biweekly_odd', '2026-10-26'), /parite|cycle_anchor/);     // W44 is even, mode says odd
  assert.doesNotThrow(() => ins('biweekly_even', '2026-10-26'));
  assert.doesNotThrow(() => ins('biweekly_odd', '2026-11-02'));
  db.close(); fs.rmSync(dir, { recursive: true });
});

test('one replacement per (slot, date)', () => {
  const { db, dir } = makeDb();
  const rep = () => db.run(
    `INSERT INTO events (user_id, activity_id, location_id, mode, specific_date, start_time, end_time, status, replaces_event_id, replaces_date) VALUES (1, 3, 2, 'ponctual', '2026-11-02', '08:00', '09:00', 'cancelled', 1, '2026-11-02')`);
  rep();
  assert.throws(rep, /UNIQUE/);
  db.close(); fs.rmSync(dir, { recursive: true });
});

test('the journal is append-only: not even SQL can edit or erase history', () => {
  const { db, dir } = makeDb();
  db.run(`INSERT INTO audit_log (actor_name, action, summary) VALUES ('t', 'test.x', 's')`);
  db.run(`INSERT INTO audit_changes (audit_id, seq, table_name, pk, op, before_json, after_json) VALUES (1, 1, 'events', '[1]', 'insert', NULL, '{}')`);
  assert.throws(() => db.run('UPDATE audit_log SET summary = ?', 'x'), /ajout seul/);
  assert.throws(() => db.run('DELETE FROM audit_log'), /ajout seul/);
  assert.throws(() => db.run("UPDATE audit_changes SET op = 'delete'"), /ajout seul/);
  assert.throws(() => db.run('DELETE FROM audit_changes'), /ajout seul/);
  db.close(); fs.rmSync(dir, { recursive: true });
});

test('migration 003 on a v2 database: employer colours derived, events rebuilt intact, foreign keys still enforced', () => {
  const dir = tmpDir();
  const mig2 = path.join(dir, 'mig2'); fs.mkdirSync(mig2);
  fs.copyFileSync(path.join(migrationsDir, '002_cycle_anchor_and_audit.sql'), path.join(mig2, '002_cycle_anchor_and_audit.sql'));
  const db = openDb(path.join(dir, 'v2.db'));
  db.exec(fs.readFileSync(schemaFile, 'utf8'));
  db.exec(fs.readFileSync(seedFile, 'utf8'));
  migrate(db, { schemaFile, migrationsDir: mig2, backupDir: path.join(dir, 'pre') });
  assert.equal(db.pragma('user_version'), 2);
  const snapshot = db.all('SELECT * FROM events ORDER BY id');

  const mig3 = path.join(dir, 'mig3'); fs.mkdirSync(mig3);
  for (const f of ['002_cycle_anchor_and_audit.sql', '003_colors_leave_holidays.sql']) fs.copyFileSync(path.join(migrationsDir, f), path.join(mig3, f));
  const r = migrate(db, { schemaFile, migrationsDir: mig3, backupDir: path.join(dir, 'pre') });
  assert.deepEqual(r.applied, ['003_colors_leave_holidays.sql']);
  assert.equal(db.pragma('foreign_keys'), 1, 'foreign keys are back on after the rebuild');
  assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
  assert.equal(db.pragma('integrity_check'), 'ok');
  assert.deepEqual(db.all('SELECT * FROM events ORDER BY id'), snapshot, 'every slot survives the rebuild unchanged');

  // colours: the co-employeur's colour for its employer, the most common personal choice for the others
  assert.equal(db.get('SELECT color FROM activities WHERE id = 1').color, '#3b82f6');
  assert.equal(db.get('SELECT color FROM v_users WHERE id = ?', ID.nord).color, '#3b82f6');
  assert.ok(db.all('SELECT color FROM activities').every((a) => /^#[0-9a-f]{6}$/i.test(a.color)));
  // personal colours and the masked views are gone
  for (const gone of ['user_location_colors', 'v_coemployeur_slots', 'v_coemployeur_replaced']) {
    assert.equal(db.get('SELECT count(*) AS n FROM sqlite_master WHERE name = ?', gone).n, 0, gone);
  }
  assert.ok(!db.all('PRAGMA table_info(user_activities)').map((c) => c.name).includes('color'));
  // the new status exists, the rules still hold
  assert.doesNotThrow(() => db.run(`INSERT INTO events (user_id, activity_id, location_id, mode, specific_date, start_time, end_time, status) VALUES (1, 3, 2, 'ponctual', '2026-11-02', '08:00', '09:00', 'conge')`));
  assert.throws(() => db.run(`INSERT INTO events (user_id, activity_id, location_id, mode, day_of_week, start_time, end_time, status) VALUES (1, 3, 2, 'weekly', 0, '08:00', '09:00', 'conge')`), /CHECK/);
  assert.throws(() => db.run(`INSERT INTO events (user_id, activity_id, location_id, mode, specific_date, start_time, end_time, status) VALUES (1, 3, 2, 'ponctual', '2026-11-02', '08:00', '09:00', 'holiday')`), /CHECK/);
  assert.throws(() => db.run(`INSERT INTO events (user_id, activity_id, location_id, mode, specific_date, start_time, end_time, replaces_event_id, replaces_date) VALUES (1, 3, 2, 'ponctual', '2026-11-02', '08:00', '09:00', 99999, '2026-11-02')`), /FOREIGN KEY/);
  assert.throws(() => db.run(`INSERT INTO events (user_id, activity_id, location_id, mode, day_of_week, start_time, end_time, cycle_anchor) VALUES (1, 3, 2, 'biweekly_odd', 0, '08:00', '09:00', '2026-10-26')`), /parite|cycle_anchor/);
  assert.throws(() => db.run(`INSERT INTO holidays (date, kind) VALUES ('2026-11-12', 'maybe')`), /CHECK/);
  db.close(); fs.rmSync(dir, { recursive: true });
});

test('migration 004 on a v3 database: events and journal rebuilt intact, Privé for every employee, new rules enforced', () => {
  const dir = tmpDir();
  const mig3 = path.join(dir, 'mig3'); fs.mkdirSync(mig3);
  for (const f of ['002_cycle_anchor_and_audit.sql', '003_colors_leave_holidays.sql']) fs.copyFileSync(path.join(migrationsDir, f), path.join(mig3, f));
  const db = openDb(path.join(dir, 'v3.db'));
  db.exec(fs.readFileSync(schemaFile, 'utf8'));
  db.exec(fs.readFileSync(seedFile, 'utf8'));
  migrate(db, { schemaFile, migrationsDir: mig3, backupDir: path.join(dir, 'pre') });
  db.run(`INSERT INTO audit_log (actor_name, action, summary, revertible) VALUES ('t', 'test', 'avant 004', 1)`);
  db.run(`INSERT INTO audit_changes (audit_id, seq, table_name, pk, op, after_json) VALUES (1, 1, 'events', '[1]', 'insert', '{}')`);
  const events = db.all('SELECT * FROM events ORDER BY id');
  const journal = db.all('SELECT * FROM audit_changes ORDER BY id');

  const r = migrate(db, { schemaFile, migrationsDir, backupDir: path.join(dir, 'pre') });
  assert.deepEqual(r.applied, ['004_family_a_groups.sql', '005_calendar_feeds.sql']);
  assert.equal(db.pragma('foreign_keys'), 1);
  assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
  assert.equal(db.pragma('integrity_check'), 'ok');
  const pick = (rows, like) => rows.map((x) => Object.fromEntries(Object.keys(like[0]).map((k) => [k, x[k]])));
  assert.deepEqual(pick(db.all('SELECT * FROM events ORDER BY id'), events), events, 'every slot survives');
  assert.ok(db.all('SELECT * FROM events').every((e) => e.comment_visibility === 'private' && e.absence_type_id === null && e.period_id === null && e.swap_date === null));
  assert.deepEqual(db.all('SELECT * FROM audit_changes ORDER BY id'), journal, 'journal copied unchanged');
  assert.throws(() => db.run('DELETE FROM audit_changes'), /ajout seul/, 'still append-only');
  const priv = db.get('SELECT id FROM activities WHERE is_private = 1').id;
  assert.equal(db.get('SELECT count(*) AS n FROM user_activities WHERE activity_id = ?', priv).n, 6, 'every employee, not the co-employeur');
  assert.equal(db.get('SELECT count(*) AS n FROM absence_types').n, 4);
  assert.throws(() => db.run(`INSERT INTO events (user_id, activity_id, location_id, mode, day_of_week, start_time, end_time, swap_date) VALUES (1, 3, 2, 'weekly', 0, '08:00', '09:00', '2026-11-02')`), /CHECK/);
  assert.throws(() => db.run(`INSERT INTO events (user_id, activity_id, location_id, mode, specific_date, start_time, end_time, comment_visibility) VALUES (1, 3, 2, 'ponctual', '2026-11-02', '08:00', '09:00', 'everybody')`), /CHECK/);
  db.close(); fs.rmSync(dir, { recursive: true });
});

test('snapshotTo produces a restorable copy while the database is open', () => {
  const { db, dir } = makeDb();
  const dest = path.join(dir, 'snap', 'copy.db');
  db.snapshotTo(dest);
  const copy = openDb(dest);
  assert.equal(copy.get('SELECT count(*) AS n FROM events').n, db.get('SELECT count(*) AS n FROM events').n);
  assert.equal(copy.pragma('integrity_check'), 'ok');
  copy.close(); db.close(); fs.rmSync(dir, { recursive: true });
});

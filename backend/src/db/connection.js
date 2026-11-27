// The ONLY file that knows which SQLite driver is used (Node's built-in `node:sqlite`).
// Swapping to another driver later means rewriting this file, nothing else.
//
// Why a built-in driver: no native module to compile, no npm package to age or break. Its API is
// still marked "experimental" in Node 22/24, so the surface used here is deliberately tiny
// (exec / prepare / run / get / all) and the test suite (npm test) is the safety net for any Node upgrade.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// journal_mode=WAL lives in the database FILE, but these are per CONNECTION and must be set on every open:
//   foreign_keys  OFF by default in SQLite! Without it every FOREIGN KEY of the schema is decoration.
//   synchronous   NORMAL is the recommended pairing with WAL (a power cut may lose the last commit, never corrupt).
//   busy_timeout  wait instead of failing when the CLI backup script touches the file at the same time.
const CONNECTION_PRAGMAS = `
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  PRAGMA temp_store = MEMORY;
  PRAGMA wal_autocheckpoint = 1000;
`;

const plain = (row) => (row === undefined ? undefined : Object.assign({}, row));   // node:sqlite rows have a null prototype

export class Db {
  constructor(raw, file) {
    this.raw = raw;
    this.file = file;
    this._stmts = new Map();
  }

  _stmt(sql) {
    let s = this._stmts.get(sql);
    if (!s) {
      if (this._stmts.size > 500) this._stmts.clear();      // dynamic SQL must not grow memory forever
      s = this.raw.prepare(sql);
      this._stmts.set(sql, s);
    }
    return s;
  }

  exec(sql) { this.raw.exec(sql); }
  /** Forget prepared statements (after a schema change: a statement prepared before it may describe old columns). */
  resetStatements() { this._stmts.clear(); }
  run(sql, ...params) { const r = this._stmt(sql).run(...params); return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }; }
  get(sql, ...params) { return plain(this._stmt(sql).get(...params)); }
  all(sql, ...params) { return this._stmt(sql).all(...params).map(plain); }
  pragma(name) { const row = this.get(`PRAGMA ${name}`); return row ? Object.values(row)[0] : undefined; }
  get inTransaction() { return this.raw.isTransaction; }

  /**
   * Run `fn` in one write transaction. BEGIN IMMEDIATE takes the write lock up front, so there is no
   * "read then upgrade to write" deadlock window. Whatever `fn` throws rolls everything back.
   * Not re-entrant on purpose: a service that needs to be atomic opens the transaction, helpers don't.
   */
  tx(fn) {
    if (this.inTransaction) throw new Error('transaction imbriquée');
    this.exec('BEGIN IMMEDIATE');
    try {
      const out = fn(this);
      this.exec('COMMIT');
      return out;
    } catch (e) {
      try { if (this.inTransaction) this.exec('ROLLBACK'); } catch { /* the original error matters more */ }
      throw e;
    }
  }

  /** Consistent, restorable copy of the live database (VACUUM INTO is safe while the app runs). */
  snapshotTo(destFile) {
    fs.mkdirSync(path.dirname(destFile), { recursive: true });
    if (fs.existsSync(destFile)) throw new Error(`le fichier existe déjà : ${destFile}`);
    this.exec(`VACUUM INTO '${destFile.replaceAll("'", "''")}'`);
  }

  /** Fold the WAL file back into the main file (used at clean shutdown). */
  checkpoint() { this.exec('PRAGMA wal_checkpoint(TRUNCATE)'); }

  close() {
    this._stmts.clear();
    if (this.raw.isOpen) this.raw.close();
  }
}

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const raw = new DatabaseSync(file);
  const db = new Db(raw, file);
  db.exec(CONNECTION_PRAGMAS);
  // Fail loudly rather than run for years with constraints silently off.
  if (db.pragma('foreign_keys') !== 1) throw new Error('PRAGMA foreign_keys n\'a pas pu être activé');
  if (file !== ':memory:' && String(db.pragma('journal_mode')).toLowerCase() !== 'wal') {
    throw new Error('le mode WAL n\'a pas pu être activé (disque réseau ? SQLite WAL exige un disque local)');
  }
  return db;
}

// Journalled writes.
//
// Every change to a timetable or to an employee's list goes through a ChangeSet instead of raw SQL.
// It performs the write AND remembers the row before / after, then `commit()` stores the whole action
// in audit_log + audit_changes IN THE SAME TRANSACTION: either the change and its history both exist,
// or neither does. The undo engine (services/history.js) only ever replays these rows.
import { conflict } from '../lib/errors.js';

// Which tables may be journalled (and therefore undone) and how a row is identified.
const TABLES = {
  events:          { pk: ['id'] },
  user_activities: { pk: ['user_id', 'activity_id'] },
  periods:         { pk: ['id'] },
};

export function columnsOf(db, table) {
  return db.all(`PRAGMA table_info(${table})`).map((c) => c.name);
}

export class ChangeSet {
  /**
   * @param db      Db instance (must already be inside db.tx)
   * @param meta    { actor: {id, name}, action, targetUserId, nowIso, revertsId?, revertible? }
   */
  constructor(db, meta) {
    this.db = db;
    this.meta = meta;
    this.changes = [];
    this._cols = {};
  }

  cols(table) {
    if (!TABLES[table]) throw new Error(`table non journalisée : ${table}`);
    return (this._cols[table] ??= columnsOf(this.db, table));
  }

  pkValues(table, rowOrPk) {
    return TABLES[table].pk.map((k) => rowOrPk[k]);
  }

  row(table, pk) {
    const where = TABLES[table].pk.map((k) => `${k} = ?`).join(' AND ');
    return this.db.get(`SELECT * FROM ${table} WHERE ${where}`, ...this.pkValues(table, pk));
  }

  _check(table, obj) {
    const cols = this.cols(table);
    for (const k of Object.keys(obj)) if (!cols.includes(k)) throw new Error(`colonne inconnue ${table}.${k}`);
  }

  insert(table, values) {
    this._check(table, values);
    const keys = Object.keys(values);
    const cols = this.cols(table);
    const stamped = { ...values };
    if (cols.includes('created_at') && stamped.created_at === undefined) stamped.created_at = this.meta.nowIso;
    if (cols.includes('updated_at') && stamped.updated_at === undefined) stamped.updated_at = this.meta.nowIso;
    const k = Object.keys(stamped);
    const res = this.db.run(
      `INSERT INTO ${table} (${k.join(', ')}) VALUES (${k.map(() => '?').join(', ')})`,
      ...k.map((c) => stamped[c]));
    const pk = TABLES[table].pk.length === 1 && TABLES[table].pk[0] === 'id'
      ? { id: values.id ?? res.lastInsertRowid }
      : Object.fromEntries(TABLES[table].pk.map((c) => [c, values[c]]));
    const after = this.row(table, pk);
    this.changes.push({ table, pk: this.pkValues(table, pk), op: 'insert', before: null, after });
    return after;
  }

  /** `patch` holds only the columns to change. Returns the new row (or the unchanged one if nothing differs). */
  update(table, pk, patch) {
    this._check(table, patch);
    const before = this.row(table, pk);
    if (!before) throw new Error(`ligne introuvable ${table} ${JSON.stringify(pk)}`);
    const real = Object.keys(patch).filter((c) => c !== 'updated_at' && before[c] !== patch[c]);
    if (real.length === 0) return before;                       // nothing to do, nothing to log
    const set = { ...patch };
    if (this.cols(table).includes('updated_at') && set.updated_at === undefined) set.updated_at = this.meta.nowIso;
    const k = Object.keys(set);
    const where = TABLES[table].pk.map((c) => `${c} = ?`).join(' AND ');
    this.db.run(`UPDATE ${table} SET ${k.map((c) => `${c} = ?`).join(', ')} WHERE ${where}`,
      ...k.map((c) => set[c]), ...this.pkValues(table, pk));
    const after = this.row(table, pk);
    this.changes.push({ table, pk: this.pkValues(table, pk), op: 'update', before, after });
    return after;
  }

  delete(table, pk) {
    const before = this.row(table, pk);
    if (!before) return;
    const where = TABLES[table].pk.map((c) => `${c} = ?`).join(' AND ');
    this.db.run(`DELETE FROM ${table} WHERE ${where}`, ...this.pkValues(table, pk));
    this.changes.push({ table, pk: this.pkValues(table, pk), op: 'delete', before, after: null });
  }

  get isEmpty() { return this.changes.length === 0; }

  /** Writes the journal entry. Returns its id, or null if the action changed nothing. */
  commit(summary) {
    if (this.changes.length === 0) return null;
    const { actor, action, targetUserId, nowIso, revertsId = null, revertible = true } = this.meta;
    const res = this.db.run(
      `INSERT INTO audit_log (at, actor_user_id, actor_name, action, target_user_id, summary, revertible, reverts_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      nowIso, actor.id ?? null, actor.name, action, targetUserId ?? null, summary, revertible ? 1 : 0, revertsId);
    const auditId = res.lastInsertRowid;
    this.changes.forEach((c, i) => {
      this.db.run(
        `INSERT INTO audit_changes (audit_id, seq, table_name, pk, op, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        auditId, i + 1, c.table, JSON.stringify(c.pk), c.op,
        c.before ? JSON.stringify(c.before) : null, c.after ? JSON.stringify(c.after) : null);
    });
    return auditId;
  }
}

/** An audit entry that records an action without undoable row changes (account administration). */
export function logInfo(db, { actor, action, targetUserId = null, summary, nowIso }) {
  return db.run(
    `INSERT INTO audit_log (at, actor_user_id, actor_name, action, target_user_id, summary, revertible)
     VALUES (?, ?, ?, ?, ?, ?, 0)`,
    nowIso, actor.id ?? null, actor.name, action, targetUserId, summary).lastInsertRowid;
}

export { TABLES as JOURNALLED_TABLES, conflict };

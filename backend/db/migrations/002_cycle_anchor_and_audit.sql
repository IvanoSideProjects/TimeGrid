-- =====================================================================================
-- TimeGrid : migration 002  (user_version 1 -> 2)
--
--  A. events.cycle_anchor      strictly alternating two-week cycle, immune to 53-week years
--  B. uq_events_override       one replacement per (recurring slot, date)
--  C. v_coemployeur_slots      now carries cycle_anchor (the masked path needs it to expand slots)
--  D. audit_log / audit_changes  append-only history: who changed what, and the means to undo it
-- =====================================================================================
PRAGMA foreign_keys = ON;
BEGIN IMMEDIATE;


-- ---- A. cycle_anchor -------------------------------------------------------------------
-- A bi-weekly slot happens in the week of `cycle_anchor` (a Monday), every second week before it and
-- every second week after it, forever. ISO week numbers are only used to NAME the weeks at the moment
-- the user picks "semaine paire" / "semaine impaire" (the anchor is then a week of that parity).
-- Plain ISO parity would put two odd weeks in a row at the end of a 53-week year (2026, 2032, 2037):
-- with an anchor the rhythm simply carries on and the two kinds of weeks swap names at that boundary.
ALTER TABLE events ADD COLUMN cycle_anchor TEXT
    CHECK (cycle_anchor IS NULL
           OR (cycle_anchor GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
               AND date(cycle_anchor) = cycle_anchor
               AND strftime('%w', cycle_anchor) = '1'));              -- a Monday

-- Existing bi-weekly slots behaved as "ISO parity": give them the anchor that reproduces exactly that
-- inside the ISO year in which they were created (week 1 for odd, week 2 for even).
UPDATE events
SET cycle_anchor = date(
        date(strftime('%Y', date(COALESCE(valid_from, substr(created_at, 1, 10)), '-3 days', 'weekday 4')) || '-01-04',
             '-' || ((CAST(strftime('%w', strftime('%Y', date(COALESCE(valid_from, substr(created_at, 1, 10)), '-3 days', 'weekday 4')) || '-01-04') AS INTEGER) + 6) % 7) || ' days'),
        CASE mode WHEN 'biweekly_even' THEN '+7 days' ELSE '+0 days' END)
WHERE mode IN ('biweekly_odd', 'biweekly_even') AND cycle_anchor IS NULL;

-- SQLite cannot add a table CHECK to an existing table without rebuilding it, so the rule
-- "anchor present  <=>  bi-weekly, and its week has the parity the mode announces" lives in triggers.
CREATE TRIGGER trg_events_cycle_ins
BEFORE INSERT ON events
BEGIN
    SELECT CASE WHEN (NEW.mode IN ('biweekly_odd', 'biweekly_even')) <> (NEW.cycle_anchor IS NOT NULL)
           THEN RAISE(ABORT, 'cycle_anchor : requis pour une recurrence une semaine sur deux, interdit sinon') END;
    SELECT CASE WHEN NEW.cycle_anchor IS NOT NULL
                 AND ((CAST(strftime('%j', date(NEW.cycle_anchor, '-3 days', 'weekday 4')) AS INTEGER) - 1) / 7 + 1) % 2
                     <> CASE NEW.mode WHEN 'biweekly_odd' THEN 1 ELSE 0 END
           THEN RAISE(ABORT, 'cycle_anchor : la parite de la semaine d''ancrage doit correspondre au mode') END;
END;

CREATE TRIGGER trg_events_cycle_upd
BEFORE UPDATE OF mode, cycle_anchor ON events
BEGIN
    SELECT CASE WHEN (NEW.mode IN ('biweekly_odd', 'biweekly_even')) <> (NEW.cycle_anchor IS NOT NULL)
           THEN RAISE(ABORT, 'cycle_anchor : requis pour une recurrence une semaine sur deux, interdit sinon') END;
    SELECT CASE WHEN NEW.cycle_anchor IS NOT NULL
                 AND ((CAST(strftime('%j', date(NEW.cycle_anchor, '-3 days', 'weekday 4')) AS INTEGER) - 1) / 7 + 1) % 2
                     <> CASE NEW.mode WHEN 'biweekly_odd' THEN 1 ELSE 0 END
           THEN RAISE(ABORT, 'cycle_anchor : la parite de la semaine d''ancrage doit correspondre au mode') END;
END;


-- ---- B. one replacement per slot and date -----------------------------------------------
CREATE UNIQUE INDEX uq_events_override
    ON events (replaces_event_id, replaces_date) WHERE replaces_event_id IS NOT NULL;


-- ---- C. masked view gets the anchor ----------------------------------------------------
DROP VIEW v_coemployeur_slots;
CREATE VIEW v_coemployeur_slots AS
SELECT id AS event_id, user_id, activity_id, mode, day_of_week, specific_date,
       start_time, end_time, valid_from, valid_to, cycle_anchor
FROM events
WHERE status = 'active';


-- ---- D. history -----------------------------------------------------------------------
--
-- audit_log      one row per user-visible action ("créneau déplacé", "liste modifiée", "annulation de ...")
-- audit_changes  the exact rows that action touched, before and after, in order. That is what makes an
--                action undoable: undoing = replaying the inverse of each row change, newest first.
--
-- Both tables are APPEND-ONLY (triggers below): history that can be edited is not history. actor / target
-- are plain integers, not foreign keys, and actor_name is a snapshot: the log must outlive renames and
-- deactivated accounts. Only events and user_activities changes are undoable; account administration
-- (passwords, roles) is logged for information but deliberately never revertible.
CREATE TABLE audit_log (
    id             INTEGER PRIMARY KEY,
    at             TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    actor_user_id  INTEGER,
    actor_name     TEXT    NOT NULL,
    action         TEXT    NOT NULL CHECK (action GLOB '[a-z]*'),
    target_user_id INTEGER,                                   -- the employee whose timetable / list was affected
    summary        TEXT    NOT NULL,                          -- one human sentence, in French
    revertible     INTEGER NOT NULL DEFAULT 0 CHECK (revertible IN (0, 1)),
    reverts_id     INTEGER REFERENCES audit_log (id) ON DELETE RESTRICT
);
-- an action can be undone at most once (the undo is itself not undoable: to redo, do the action again)
CREATE UNIQUE INDEX uq_audit_reverts ON audit_log (reverts_id) WHERE reverts_id IS NOT NULL;
CREATE INDEX idx_audit_target ON audit_log (target_user_id, id DESC);

CREATE TABLE audit_changes (
    id           INTEGER PRIMARY KEY,
    audit_id     INTEGER NOT NULL REFERENCES audit_log (id) ON DELETE RESTRICT,
    seq          INTEGER NOT NULL,
    table_name   TEXT    NOT NULL CHECK (table_name IN ('events', 'user_activities')),
    pk           TEXT    NOT NULL,                            -- JSON array of the primary-key values
    op           TEXT    NOT NULL CHECK (op IN ('insert', 'update', 'delete')),
    before_json  TEXT,
    after_json   TEXT,
    UNIQUE (audit_id, seq),
    CHECK ((op = 'insert') = (before_json IS NULL)),
    CHECK ((op = 'delete') = (after_json IS NULL))
);

CREATE TRIGGER trg_audit_log_append_only_u BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'le journal est en ajout seul'); END;
CREATE TRIGGER trg_audit_log_append_only_d BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'le journal est en ajout seul'); END;
CREATE TRIGGER trg_audit_changes_append_only_u BEFORE UPDATE ON audit_changes
BEGIN SELECT RAISE(ABORT, 'le journal est en ajout seul'); END;
CREATE TRIGGER trg_audit_changes_append_only_d BEFORE DELETE ON audit_changes
BEGIN SELECT RAISE(ABORT, 'le journal est en ajout seul'); END;


PRAGMA user_version = 2;
COMMIT;

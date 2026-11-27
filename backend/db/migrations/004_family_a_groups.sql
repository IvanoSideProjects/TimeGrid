-- =====================================================================================
-- TimeGrid : migration 004  (user_version 3 -> 4)   — version 1.3
--
--  A. « Privé »            a built-in activity every employee always has in his list. Its hours count for no
--                          employer; colleagues (and administrators) only see « Privé » and the times; only the
--                          person concerned may create or change it (rule enforced in services/visibility.js).
--  B. absence_types        Maladie, Formation… set by an administrator: counted or not, detail shown or « Absent ».
--  C. groups               named groups of accounts, set by an administrator. They drive who sees what:
--                          groups.schedule_level and the note visibility « group:<id> ». Also used by the Vue Globale.
--  D. periods              a person's seasonal timetable (« Saison 2027 », 1 May – 31 Oct): inside a period the
--                          recurring slots of that period replace the usual ones.
--  E. settings             administrator settings (mandatory note, planning alerts, default visibility).
--  F. events rebuilt       status 'absence' + absence_type_id, comment_visibility, swap_date (day exchanges),
--                          period_id (slots of a period).
--  G. audit_changes        may now journal `periods` (creating / ending a period can be undone).
-- =====================================================================================

PRAGMA foreign_keys = OFF;
BEGIN IMMEDIATE;


-- ---- A. Privé ----------------------------------------------------------------------------------
ALTER TABLE activities ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0 CHECK (is_private IN (0, 1));
CREATE UNIQUE INDEX uq_activities_private ON activities (is_private) WHERE is_private = 1;

INSERT INTO activities (name, color, is_private)
SELECT 'Privé', '#94a3b8', 1 WHERE NOT EXISTS (SELECT 1 FROM activities WHERE name = 'Privé');
UPDATE activities SET is_private = 1 WHERE name = 'Privé';

-- every employee (not the co-employeur accounts) has it, now and when created later
INSERT INTO user_activities (user_id, activity_id, sort_order, is_active)
SELECT u.id, a.id, 1000, 1 FROM users u, activities a
 WHERE a.is_private = 1 AND u.role <> 'coemployeur'
   AND NOT EXISTS (SELECT 1 FROM user_activities x WHERE x.user_id = u.id AND x.activity_id = a.id);

CREATE TRIGGER trg_users_private_activity
AFTER INSERT ON users
WHEN NEW.role <> 'coemployeur'
BEGIN
    INSERT OR IGNORE INTO user_activities (user_id, activity_id, sort_order, is_active)
    SELECT NEW.id, id, 1000, 1 FROM activities WHERE is_private = 1;
END;

CREATE TRIGGER trg_users_no_private_coemployeur_ins
BEFORE INSERT ON users
WHEN NEW.coemployeur_activity_id IN (SELECT id FROM activities WHERE is_private = 1)
BEGIN
    SELECT RAISE(ABORT, 'l''activite Prive ne peut pas avoir de compte co-employeur');
END;

CREATE TRIGGER trg_users_no_private_coemployeur_upd
BEFORE UPDATE OF coemployeur_activity_id ON users
WHEN NEW.coemployeur_activity_id IN (SELECT id FROM activities WHERE is_private = 1)
BEGIN
    SELECT RAISE(ABORT, 'l''activite Prive ne peut pas avoir de compte co-employeur');
END;


-- ---- B. absence types --------------------------------------------------------------------------
--   counted      1: the hours of the absent slot count in the recap (like a congé); 0: they do not
--   show_detail  1: colleagues see the type (« Formation »); 0: they only see « Absent » (e.g. Maladie)
CREATE TABLE absence_types (
    id           INTEGER PRIMARY KEY,
    name         TEXT    NOT NULL UNIQUE COLLATE NOCASE CHECK (length(trim(name)) > 0 AND length(name) <= 40),
    color        TEXT    NOT NULL DEFAULT '#94a3b8'
                         CHECK (color GLOB '#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]'),
    counted      INTEGER NOT NULL DEFAULT 1 CHECK (counted IN (0, 1)),
    show_detail  INTEGER NOT NULL DEFAULT 1 CHECK (show_detail IN (0, 1)),
    sort_order   INTEGER NOT NULL DEFAULT 0,
    is_active    INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
INSERT INTO absence_types (name, color, counted, show_detail, sort_order) VALUES
    ('Maladie',               '#94a3b8', 1, 0, 1),
    ('Formation',             '#8b5cf6', 1, 1, 2),
    ('Absence autorisée',     '#64748b', 1, 1, 3),
    ('Absence non rémunérée', '#475569', 0, 1, 4);


-- ---- C. groups ---------------------------------------------------------------------------------
--   schedule_level  what the members see of OTHER people's timetables (NULL = this group sets no rule):
--                   'full' employer, place, times  ·  'busy' times only (« Indisponible »)  ·  'none' nothing
--   A member of several groups gets the most open level among them; nobody in a group with a rule gets the
--   default (settings.visibility_default). Administrators, the person himself and a co-employeur for ITS OWN
--   employer's slots always see the full detail.
CREATE TABLE groups (
    id              INTEGER PRIMARY KEY,
    name            TEXT    NOT NULL UNIQUE COLLATE NOCASE CHECK (length(trim(name)) > 0 AND length(name) <= 60),
    color           TEXT    NOT NULL DEFAULT '#6366f1'
                            CHECK (color GLOB '#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]'),
    schedule_level  TEXT    CHECK (schedule_level IS NULL OR schedule_level IN ('full', 'busy', 'none')),
    created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE TABLE group_members (
    group_id  INTEGER NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
    user_id   INTEGER NOT NULL REFERENCES users (id)  ON DELETE CASCADE,
    PRIMARY KEY (group_id, user_id)
) WITHOUT ROWID;
CREATE INDEX idx_group_members_user ON group_members (user_id);


-- ---- D. periods --------------------------------------------------------------------------------
CREATE TABLE periods (
    id          INTEGER PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    name        TEXT    NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 60),
    date_from   TEXT    NOT NULL CHECK (date_from GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(date_from) = date_from),
    date_to     TEXT    NOT NULL CHECK (date_to   GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(date_to) = date_to),
    created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE (id, user_id),
    CHECK (date_from <= date_to)
);
CREATE INDEX idx_periods_user ON periods (user_id, date_from);

CREATE TRIGGER trg_periods_no_overlap_ins
BEFORE INSERT ON periods
WHEN EXISTS (SELECT 1 FROM periods p WHERE p.user_id = NEW.user_id AND p.date_from <= NEW.date_to AND p.date_to >= NEW.date_from)
BEGIN
    SELECT RAISE(ABORT, 'periode : chevauche une autre periode de ce salarie');
END;

CREATE TRIGGER trg_periods_no_overlap_upd
BEFORE UPDATE OF date_from, date_to, user_id ON periods
WHEN EXISTS (SELECT 1 FROM periods p WHERE p.user_id = NEW.user_id AND p.id <> NEW.id AND p.date_from <= NEW.date_to AND p.date_to >= NEW.date_from)
BEGIN
    SELECT RAISE(ABORT, 'periode : chevauche une autre periode de ce salarie');
END;


-- ---- E. settings (values are JSON; defaults live in services/settings.js) ----------------------
CREATE TABLE settings (
    key         TEXT PRIMARY KEY CHECK (key GLOB '[a-z]*'),
    value       TEXT NOT NULL,
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
) WITHOUT ROWID;


-- ---- F. events rebuilt -------------------------------------------------------------------------
CREATE TABLE events_new (
    id                 INTEGER PRIMARY KEY,
    user_id            INTEGER NOT NULL,
    activity_id        INTEGER NOT NULL,
    location_id        INTEGER NOT NULL REFERENCES locations (id) ON DELETE RESTRICT,

    mode               TEXT    NOT NULL CHECK (mode IN ('weekly', 'biweekly_odd', 'biweekly_even', 'ponctual')),
    day_of_week        INTEGER CHECK (day_of_week BETWEEN 0 AND 6),
    specific_date      TEXT    CHECK (specific_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                                      AND date(specific_date) = specific_date),
    start_time         TEXT    NOT NULL,
    end_time           TEXT    NOT NULL,

    --  'active'     normal slot (worked)            'recup'    shown, NOT counted (compensated time off)
    --  'cancelled'  gone, not counted               'conge'    shown as leave, counted (paid leave)
    --  'absence'    shown as an absence of type absence_type_id, counted if that type is counted
    status             TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled', 'recup', 'conge', 'absence')),
    absence_type_id    INTEGER REFERENCES absence_types (id) ON DELETE RESTRICT,
    comment            TEXT    NOT NULL DEFAULT '',
    --  who may read the note besides the person and the administrators: 'private' | 'team' | 'group:<id>'
    comment_visibility TEXT    NOT NULL DEFAULT 'private'
                               CHECK (comment_visibility IN ('private', 'team') OR comment_visibility GLOB 'group:[0-9]*'),

    replaces_event_id  INTEGER,
    replaces_date      TEXT    CHECK (replaces_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                                      AND date(replaces_date) = replaces_date),
    valid_from         TEXT    CHECK (valid_from GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                                      AND date(valid_from) = valid_from),
    valid_to           TEXT    CHECK (valid_to GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                                      AND date(valid_to) = valid_to),
    --  day exchange: on the entry that arrived, the day it came from; on the cancelled one, the day it went to
    swap_date          TEXT    CHECK (swap_date IS NULL OR (swap_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                                      AND date(swap_date) = swap_date)),
    --  a recurring slot that belongs to one of the person's periods (NULL = the usual timetable)
    period_id          INTEGER,

    created_at         TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at         TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    cycle_anchor       TEXT
        CHECK (cycle_anchor IS NULL
               OR (cycle_anchor GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                   AND date(cycle_anchor) = cycle_anchor
                   AND strftime('%w', cycle_anchor) = '1')),

    UNIQUE (id, user_id),
    FOREIGN KEY (user_id, activity_id) REFERENCES user_activities (user_id, activity_id)
        ON DELETE RESTRICT ON UPDATE CASCADE,
    FOREIGN KEY (replaces_event_id, user_id) REFERENCES events (id, user_id)
        ON DELETE RESTRICT,
    FOREIGN KEY (period_id, user_id) REFERENCES periods (id, user_id)
        ON DELETE RESTRICT,

    CHECK (start_time GLOB '[0-2][0-9]:[0-5][0-9]' AND end_time GLOB '[0-2][0-9]:[0-5][0-9]'
           AND start_time < end_time AND end_time <= '24:00'),
    CHECK (
        (mode = 'ponctual'
            AND specific_date IS NOT NULL AND day_of_week IS NULL
            AND valid_from IS NULL AND valid_to IS NULL AND period_id IS NULL)
        OR
        (mode <> 'ponctual'
            AND specific_date IS NULL AND day_of_week IS NOT NULL
            AND status = 'active' AND swap_date IS NULL
            AND replaces_event_id IS NULL AND replaces_date IS NULL)
    ),
    CHECK ((status = 'absence') = (absence_type_id IS NOT NULL)),
    CHECK (replaces_event_id IS NULL OR replaces_date IS NOT NULL),
    CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_from <= valid_to)
);

INSERT INTO events_new (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time,
                        status, comment, replaces_event_id, replaces_date, valid_from, valid_to, created_at, updated_at, cycle_anchor)
SELECT id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time,
       status, comment, replaces_event_id, replaces_date, valid_from, valid_to, created_at, updated_at, cycle_anchor
FROM events;

DROP TABLE events;
ALTER TABLE events_new RENAME TO events;

CREATE INDEX idx_events_user_date      ON events (user_id, specific_date);
CREATE INDEX idx_events_specific_date  ON events (specific_date) WHERE specific_date IS NOT NULL;
CREATE INDEX idx_events_activity_date  ON events (activity_id, specific_date);
CREATE INDEX idx_events_recurring      ON events (user_id, day_of_week) WHERE specific_date IS NULL;
CREATE INDEX idx_events_user_activity  ON events (user_id, activity_id);
CREATE INDEX idx_events_replaces       ON events (replaces_event_id) WHERE replaces_event_id IS NOT NULL;
CREATE INDEX idx_events_location       ON events (location_id);
CREATE INDEX idx_events_period         ON events (period_id) WHERE period_id IS NOT NULL;
CREATE INDEX idx_events_absence_type   ON events (absence_type_id) WHERE absence_type_id IS NOT NULL;
CREATE UNIQUE INDEX uq_events_override ON events (replaces_event_id, replaces_date) WHERE replaces_event_id IS NOT NULL;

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


-- ---- G. the journal may hold `periods` -----------------------------------------------------------
-- The append-only triggers forbid UPDATE / DELETE of rows; rebuilding the table copies every row unchanged.
CREATE TABLE audit_changes_new (
    id           INTEGER PRIMARY KEY,
    audit_id     INTEGER NOT NULL REFERENCES audit_log (id) ON DELETE RESTRICT,
    seq          INTEGER NOT NULL,
    table_name   TEXT    NOT NULL CHECK (table_name IN ('events', 'user_activities', 'periods')),
    pk           TEXT    NOT NULL,
    op           TEXT    NOT NULL CHECK (op IN ('insert', 'update', 'delete')),
    before_json  TEXT,
    after_json   TEXT,
    UNIQUE (audit_id, seq),
    CHECK ((op = 'insert') = (before_json IS NULL)),
    CHECK ((op = 'delete') = (after_json IS NULL))
);
INSERT INTO audit_changes_new (id, audit_id, seq, table_name, pk, op, before_json, after_json)
SELECT id, audit_id, seq, table_name, pk, op, before_json, after_json FROM audit_changes;
DROP TABLE audit_changes;
ALTER TABLE audit_changes_new RENAME TO audit_changes;
CREATE INDEX idx_audit_changes_row ON audit_changes (table_name, pk, audit_id);

CREATE TRIGGER trg_audit_changes_append_only_u BEFORE UPDATE ON audit_changes
BEGIN SELECT RAISE(ABORT, 'le journal est en ajout seul'); END;
CREATE TRIGGER trg_audit_changes_append_only_d BEFORE DELETE ON audit_changes
BEGIN SELECT RAISE(ABORT, 'le journal est en ajout seul'); END;


PRAGMA user_version = 4;
COMMIT;
PRAGMA foreign_keys = ON;

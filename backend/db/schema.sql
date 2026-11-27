-- =====================================================================================
-- TimeGrid : SQLite schema, baseline v1
--
-- Applied once by backend/src/db/migrate.js when `PRAGMA user_version` = 0.
-- Every later change is a numbered file in backend/db/migrations/ (002_*.sql, ...).
--
-- CONVENTIONS (read before touching anything)
--  * Dates   : civil local dates 'YYYY-MM-DD'.  NEVER converted to/from UTC. The shift of
--              Monday 12 Oct is stored as '2026-10-12' whatever the server time zone is.
--  * Times   : 'HH:MM' wall-clock, 24-hour. An end_time may be '24:00' (end of day).
--  * Weekdays: 0 = Monday ... 6 = Sunday (same as the front end).
--  * created_at / updated_at / last_login_at / expires_at: UTC ISO-8601 'YYYY-MM-DDTHH:MM:SSZ'.
--  * Nothing with history is ever hard-deleted: users, activities and locations carry
--    is_active; events that other rows depend on are protected by ON DELETE RESTRICT.
-- =====================================================================================


-- ---- Connection pragmas -------------------------------------------------------------
-- journal_mode = WAL is stored IN the database file: set once, it stays.
-- The three others are PER CONNECTION and are lost on every reconnect: backend/src/db/
-- connection.js must run them again on each open. (Forgetting foreign_keys = ON silently
-- disables every FOREIGN KEY below.)
PRAGMA journal_mode = WAL;
PRAGMA synchronous  = NORMAL;   -- safe with WAL: a power cut can lose the last commits, never corrupt the file
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

BEGIN IMMEDIATE;


-- =====================================================================================
-- locations : Sur_Site, Teletravail, Hors_Site ...
-- =====================================================================================
CREATE TABLE locations (
    id          INTEGER PRIMARY KEY,
    name        TEXT    NOT NULL UNIQUE COLLATE NOCASE CHECK (length(trim(name)) > 0),
    color       TEXT    NOT NULL DEFAULT '#6b7280'
                        CHECK (color GLOB '#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]'),
    is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);


-- =====================================================================================
-- activities : the employers / "co-employeurs" (COHUE, ETE, TFT, CIE AS, Soupline ...)
-- NOCASE only folds ASCII case; accent-insensitive matching ("Café" = "Cafe") stays in the app.
-- =====================================================================================
CREATE TABLE activities (
    id                   INTEGER PRIMARY KEY,
    name                 TEXT    NOT NULL UNIQUE COLLATE NOCASE CHECK (length(trim(name)) > 0),
    default_location_id  INTEGER REFERENCES locations (id) ON DELETE SET NULL,
    is_active            INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);


-- =====================================================================================
-- users : employees, admins and co-employeur accounts. Everybody logs in.
--
--  role 'user'         standard worker: own timetable, own recap
--  role 'admin'        same as user + sees every employee + manages accounts and lists
--  role 'coemployeur'  external employer account. It "is" one activity: it carries that
--                      activity's name, has no timetable of its own, and sees only the
--                      slots of THAT activity, reduced to start/end, for every employee
--                      whose list (user_activities) contains the activity.
--
-- password_hash is self-describing ("scrypt$N$r$p$salt$hash"), so the cost can be raised
-- later and old hashes upgraded at next login, with no migration.
-- Applications read users through v_users (below), which never exposes password_hash.
-- =====================================================================================
CREATE TABLE users (
    id                       INTEGER PRIMARY KEY,
    login                    TEXT    NOT NULL UNIQUE COLLATE NOCASE
                                     CHECK (login COLLATE BINARY = lower(trim(login)) AND length(login) >= 2),   -- BINARY: the column's NOCASE would make this always true
    display_name             TEXT    CHECK (display_name IS NULL OR length(trim(display_name)) > 0),
    role                     TEXT    NOT NULL CHECK (role IN ('user', 'admin', 'coemployeur')),
    coemployeur_activity_id  INTEGER REFERENCES activities (id) ON DELETE RESTRICT,
    password_hash            TEXT    NOT NULL,
    must_change_password     INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1)),
    color                    TEXT    NOT NULL DEFAULT '#6366f1'
                                     CHECK (color GLOB '#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]'),
    is_active                INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    last_login_at            TEXT,
    created_at               TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at               TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),

    -- a co-employeur has an activity and takes its name; everybody else has a name of their own
    CHECK ((role = 'coemployeur') = (coemployeur_activity_id IS NOT NULL)),
    CHECK ((role = 'coemployeur') = (display_name IS NULL))
);

-- one co-employeur account per activity (drop this index to allow several logins per employer)
CREATE UNIQUE INDEX uq_users_coemployeur_activity
    ON users (coemployeur_activity_id) WHERE coemployeur_activity_id IS NOT NULL;


-- =====================================================================================
-- user_activities : each employee's list of co-employeurs.
--
-- This single list drives three things:
--   1. the activities shown in that employee's "Rapport récapitulatif";
--   2. the activities the employee may put on a slot (enforced by events' composite FK);
--   3. which employees a co-employeur can see (every employee whose list holds its activity).
-- Because (3) gives a third party visibility, only an admin edits these lists.
-- is_active = 0 archives a link: hidden from pickers and from new recaps, history untouched.
-- color / default_location_id are the employee's personal choices (userActivityColors and
-- userDefaultLocations of the old localStorage state).
-- =====================================================================================
CREATE TABLE user_activities (
    user_id              INTEGER NOT NULL REFERENCES users (id)      ON DELETE CASCADE,
    activity_id          INTEGER NOT NULL REFERENCES activities (id) ON DELETE RESTRICT,
    color                TEXT    NOT NULL DEFAULT '#6b7280'
                                 CHECK (color GLOB '#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]'),
    default_location_id  INTEGER REFERENCES locations (id) ON DELETE SET NULL,
    sort_order           INTEGER NOT NULL DEFAULT 0,
    is_active            INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (user_id, activity_id)
) WITHOUT ROWID;

CREATE INDEX idx_user_activities_activity ON user_activities (activity_id, user_id);

-- A co-employeur account has no timetable, hence no list.
CREATE TRIGGER trg_user_activities_employees_only
BEFORE INSERT ON user_activities
WHEN (SELECT role FROM users WHERE id = NEW.user_id) = 'coemployeur'
BEGIN
    SELECT RAISE(ABORT, 'un compte co-employeur ne peut pas avoir de liste d''activites');
END;

CREATE TRIGGER trg_users_role_guard
BEFORE UPDATE OF role ON users
WHEN NEW.role = 'coemployeur' AND OLD.role <> 'coemployeur'
     AND EXISTS (SELECT 1 FROM user_activities WHERE user_id = OLD.id)
BEGIN
    SELECT RAISE(ABORT, 'impossible de transformer en co-employeur un compte qui a une liste d''activites');
END;


-- =====================================================================================
-- user_location_colors : personal colour per location (userLocationColors of the old state)
-- =====================================================================================
CREATE TABLE user_location_colors (
    user_id      INTEGER NOT NULL REFERENCES users (id)     ON DELETE CASCADE,
    location_id  INTEGER NOT NULL REFERENCES locations (id) ON DELETE CASCADE,
    color        TEXT    NOT NULL
                         CHECK (color GLOB '#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]'),
    PRIMARY KEY (user_id, location_id)
) WITHOUT ROWID;


-- =====================================================================================
-- events : recurring template slots AND date-specific changes, in one table.
--
--  mode 'weekly'        every week on day_of_week
--  mode 'biweekly_odd'  odd  ISO weeks only   \  which week is odd/even is decided by the app
--  mode 'biweekly_even' even ISO weeks only   /  (services/occurrences.js), not by this schema
--  mode 'ponctual'      ONE date (specific_date): the old "Mode Ponctuel" ('regular' in the old code)
--
--  status (ponctual only; replaces the old isCancelled / isRecup pair, which could contradict each other)
--    'active'     normal slot
--    'cancelled'  the slot is gone and its hours are not counted (a cancellation)
--    'recup'      the slot stays on the timetable but its hours are NOT counted (comp time)
--
--  replaces_event_id + replaces_date (ponctual only)
--    "this ponctual entry replaces THAT recurring slot on THAT date". Without it a change is
--    just extra time. The FK is composite (id, user_id) so a change can only replace a slot of
--    the same person. RESTRICT: a recurring slot that past changes point to cannot be deleted;
--    it is ended with valid_to instead, so history stays computable.
--
--  valid_from / valid_to (recurring only, inclusive, NULL = unbounded)
--    Without them, editing a template today would silently rewrite every past recap.
--    The API ends the old slot (valid_to) and creates the new one (valid_from). Left NULL,
--    behaviour is exactly the old app's.
--
--  comment : '' means "no comment" (the UI shows its 'pas de commentaire' placeholder).
-- =====================================================================================
CREATE TABLE events (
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

    status             TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled', 'recup')),
    comment            TEXT    NOT NULL DEFAULT '',

    replaces_event_id  INTEGER,
    replaces_date      TEXT    CHECK (replaces_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                                      AND date(replaces_date) = replaces_date),
    valid_from         TEXT    CHECK (valid_from GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                                      AND date(valid_from) = valid_from),
    valid_to           TEXT    CHECK (valid_to GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                                      AND date(valid_to) = valid_to),

    created_at         TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at         TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),

    -- target of the self-reference below
    UNIQUE (id, user_id),

    -- an employee can only use an activity that is in his own list
    FOREIGN KEY (user_id, activity_id) REFERENCES user_activities (user_id, activity_id)
        ON DELETE RESTRICT ON UPDATE CASCADE,
    FOREIGN KEY (replaces_event_id, user_id) REFERENCES events (id, user_id)
        ON DELETE RESTRICT,

    CHECK (start_time GLOB '[0-2][0-9]:[0-5][0-9]' AND end_time GLOB '[0-2][0-9]:[0-5][0-9]'
           AND start_time < end_time AND end_time <= '24:00'),

    CHECK (
        (mode = 'ponctual'
            AND specific_date IS NOT NULL AND day_of_week IS NULL
            AND valid_from IS NULL AND valid_to IS NULL)
        OR
        (mode <> 'ponctual'
            AND specific_date IS NULL AND day_of_week IS NOT NULL
            AND status = 'active'
            AND replaces_event_id IS NULL AND replaces_date IS NULL)
    ),
    CHECK (replaces_event_id IS NULL OR replaces_date IS NOT NULL),
    CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_from <= valid_to)
);

-- Hot paths: one user's week/month  |  everybody's week (global view)  |  one employer's slots
CREATE INDEX idx_events_user_date      ON events (user_id, specific_date);
CREATE INDEX idx_events_specific_date  ON events (specific_date) WHERE specific_date IS NOT NULL;
CREATE INDEX idx_events_activity_date  ON events (activity_id, specific_date);
CREATE INDEX idx_events_recurring      ON events (user_id, day_of_week) WHERE specific_date IS NULL;
-- foreign-key child lookups (RESTRICT checks)
CREATE INDEX idx_events_user_activity  ON events (user_id, activity_id);
CREATE INDEX idx_events_replaces       ON events (replaces_event_id) WHERE replaces_event_id IS NOT NULL;
CREATE INDEX idx_events_location       ON events (location_id);


-- =====================================================================================
-- sessions : server-side login sessions. Survive restarts, can really be revoked at logout.
-- Only the SHA-256 of the cookie token is stored, never the token itself.
-- =====================================================================================
CREATE TABLE sessions (
    token_hash    TEXT    PRIMARY KEY,
    user_id       INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    last_seen_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    expires_at    TEXT    NOT NULL
) WITHOUT ROWID;

CREATE INDEX idx_sessions_user    ON sessions (user_id);
CREATE INDEX idx_sessions_expires ON sessions (expires_at);


-- =====================================================================================
-- VIEWS
-- =====================================================================================

-- Every API read of "who is this user" goes through here: password_hash cannot leak, and a
-- co-employeur's name is always its activity's current name (rename the activity, done).
CREATE VIEW v_users AS
SELECT u.id,
       u.login,
       u.role,
       u.coemployeur_activity_id,
       COALESCE(a.name, u.display_name) AS name,
       u.color,
       u.is_active,
       u.must_change_password,
       u.last_login_at,
       u.created_at
FROM users u
LEFT JOIN activities a ON a.id = u.coemployeur_activity_id;

-- The ONLY two views the co-employeur code path may read. They carry no comment, no location,
-- no label and no recurrence note. They do not filter by employer: the route adds
-- WHERE activity_id = <the co-employeur's activity> (the one row filter SQLite cannot hold).

-- Slots that count as time worked: active ones only (cancelled and recup are not).
CREATE VIEW v_coemployeur_slots AS
SELECT id AS event_id, user_id, activity_id, mode, day_of_week, specific_date,
       start_time, end_time, valid_from, valid_to
FROM events
WHERE status = 'active';

-- "This recurring slot did not happen on this date". Says nothing about what replaced it,
-- so a swap to another employer (or a recup, or a cancellation) reveals nothing.
CREATE VIEW v_coemployeur_replaced AS
SELECT b.user_id, b.activity_id, b.id AS baseline_event_id, o.replaces_date AS date
FROM events o
JOIN events b ON b.id = o.replaces_event_id AND b.user_id = o.user_id
WHERE o.mode = 'ponctual';


PRAGMA user_version = 1;
COMMIT;

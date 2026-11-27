-- =====================================================================================
-- TimeGrid : migration 003  (user_version 2 -> 3)
--
--  A. activities.color          one colour per employer (= per co-employeur), shown everywhere.
--                               Replaces the personal colours (user_activities.color, user_location_colors).
--  B. events.status 'conge'     paid leave: the person does not work, the hours ARE counted.
--                               SQLite cannot change a CHECK in place: `events` is rebuilt (official 12-step
--                               procedure: foreign keys off, copy, swap, re-create indexes / triggers, check).
--  C. holidays                  association-specific days off (ponts) and national holidays that are worked
--                               here. The national calendar itself is computed (src/lib/holidays.js).
--  D. privacy simplified        every account sees the whole timetable: the co-employeur masked views go.
-- =====================================================================================

-- Must be outside the transaction to take effect (it is turned back on at the end of this file).
PRAGMA foreign_keys = OFF;
BEGIN IMMEDIATE;


-- ---- A. employer colours --------------------------------------------------------------------
ALTER TABLE activities ADD COLUMN color TEXT NOT NULL DEFAULT '#6366f1'
    CHECK (color GLOB '#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]');

-- Start from what people already saw: the co-employeur account's colour, else the colour most employees
-- had picked for that employer (ignoring the grey default), else a palette colour.
UPDATE activities SET color = COALESCE(
    (SELECT u.color FROM users u WHERE u.coemployeur_activity_id = activities.id),
    (SELECT ua.color FROM user_activities ua
      WHERE ua.activity_id = activities.id AND lower(ua.color) <> '#6b7280'
      GROUP BY lower(ua.color) ORDER BY count(*) DESC, min(ua.user_id) LIMIT 1),
    CASE activities.id % 10
        WHEN 0 THEN '#0ea5e9' WHEN 1 THEN '#3b82f6' WHEN 2 THEN '#f59e0b' WHEN 3 THEN '#10b981' WHEN 4 THEN '#ec4899'
        WHEN 5 THEN '#8b5cf6' WHEN 6 THEN '#06b6d4' WHEN 7 THEN '#64748b' WHEN 8 THEN '#14b8a6' ELSE '#ef4444' END);

-- A co-employeur account takes its employer's colour (v_users below), so the two can never disagree.
DROP VIEW v_users;
CREATE VIEW v_users AS
SELECT u.id,
       u.login,
       u.role,
       u.coemployeur_activity_id,
       COALESCE(a.name, u.display_name) AS name,
       COALESCE(a.color, u.color) AS color,
       u.is_active,
       u.must_change_password,
       u.last_login_at,
       u.created_at
FROM users u
LEFT JOIN activities a ON a.id = u.coemployeur_activity_id;

-- Personal colours are gone: the employer's colour is the one shown, for everybody.
DROP TABLE user_location_colors;
ALTER TABLE user_activities DROP COLUMN color;


-- ---- D. masked views (read only by the old co-employeur path) ------------------------------
DROP VIEW v_coemployeur_slots;
DROP VIEW v_coemployeur_replaced;


-- ---- B. events rebuilt with the new status --------------------------------------------------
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

    --  'active'     normal slot (worked)
    --  'cancelled'  gone, not counted
    --  'recup'      shown, NOT counted (compensated time off)
    --  'conge'      shown as leave, counted (paid leave)
    status             TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled', 'recup', 'conge')),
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


-- ---- C. holidays -------------------------------------------------------------------------------
-- The French national holidays are computed every year (src/lib/holidays.js); this table only holds the
-- association's own adjustments, set by an administrator:
--   kind 'extra'    an additional day off for everybody (a "pont", a closing day): planned slots shown as
--                   « Férié », hours counted;
--   kind 'removed'  a national holiday that is worked here: that day is an ordinary day.
CREATE TABLE holidays (
    date        TEXT    PRIMARY KEY
                        CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(date) = date),
    name        TEXT    NOT NULL DEFAULT '' CHECK (length(name) <= 80),
    kind        TEXT    NOT NULL CHECK (kind IN ('extra', 'removed')),
    created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
) WITHOUT ROWID;


PRAGMA user_version = 3;
COMMIT;
PRAGMA foreign_keys = ON;

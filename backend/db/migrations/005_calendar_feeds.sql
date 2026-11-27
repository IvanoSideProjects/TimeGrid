-- =====================================================================================
-- TimeGrid : migration 005  (user_version 4 -> 5)   — version 1.0
--
--  calendar_feeds   one private subscription link per employee (« lien d'agenda »): calendar applications
--                   (Outlook, Google, Apple…) read /api/ical/<token>.ics on their own schedule.
--
--  The token is the access control: a calendar application cannot log in. It is stored as is, so the person can
--  display the link again; it only opens that person's own timetable, read-only, and « Régénérer » replaces it
--  (the old link stops working at once).
--    detail 'full'  employer, place and note of each slot        'busy'  only « Occupé » and the times
-- =====================================================================================
PRAGMA foreign_keys = ON;
BEGIN IMMEDIATE;

CREATE TABLE calendar_feeds (
    user_id       INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    token         TEXT    NOT NULL UNIQUE CHECK (length(token) >= 40),
    detail        TEXT    NOT NULL DEFAULT 'full' CHECK (detail IN ('full', 'busy')),
    created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    last_read_at  TEXT
) WITHOUT ROWID;

PRAGMA user_version = 5;
COMMIT;

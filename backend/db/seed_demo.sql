-- =====================================================================================
-- TimeGrid : DEMO DATA (test phase only). Fictional names (structures, people), made up for the demo.
--
--   Every account has the password  TimeGridDemo   (stored as a scrypt hash, never in clear).
--   Logins: delphine, eliott, admin, alice, bob, charlie  +  nord (co-employeur of Structure Nord).
--
-- BEFORE REAL USE: do not load this file in production. Create real accounts from the admin
-- screen, or change every password.
-- Load with:  npm run seed-demo   (new empty database only; applies schema, this file, then the migrations)
--        or:  sqlite3 data/timegrid.db < backend/db/schema.sql   then   < backend/db/seed_demo.sql   (start the server afterwards to upgrade)
-- =====================================================================================
PRAGMA foreign_keys = ON;
BEGIN IMMEDIATE;

-- locations
INSERT INTO locations (id, name, color) VALUES (1, 'Sur_Site', '#10b981');
INSERT INTO locations (id, name, color) VALUES (2, 'Teletravail', '#3b82f6');
INSERT INTO locations (id, name, color) VALUES (3, 'Hors_Site', '#f97316');

-- activities (= co-employeurs)
INSERT INTO activities (id, name, default_location_id) VALUES (1, 'Structure Nord', 1);
INSERT INTO activities (id, name, default_location_id) VALUES (2, 'Usine Sud', 3);
INSERT INTO activities (id, name, default_location_id) VALUES (3, 'Forge Delta', 2);
INSERT INTO activities (id, name, default_location_id) VALUES (4, 'Bloc Est', 1);
INSERT INTO activities (id, name, default_location_id) VALUES (5, 'Atelier Ouest', 1);
INSERT INTO activities (id, name, default_location_id) VALUES (6, 'Galerie Kappa', 1);
INSERT INTO activities (id, name, default_location_id) VALUES (7, 'Domaine Beta', 1);
INSERT INTO activities (id, name, default_location_id) VALUES (8, 'Terrain Lambda', 1);
INSERT INTO activities (id, name, default_location_id) VALUES (9, 'Jardin Sigma', 1);
INSERT INTO activities (id, name, default_location_id) VALUES (10, 'Espace Gamma', 1);
INSERT INTO activities (id, name, default_location_id) VALUES (11, 'Halle Zeta', 1);
INSERT INTO activities (id, name, default_location_id) VALUES (12, 'Comptoir Omega', 1);

-- users  (display_name is NULL for a co-employeur: it takes its activity's name)
INSERT INTO users (id, login, display_name, role, coemployeur_activity_id, password_hash, color) VALUES (1, 'delphine', 'Delphine', 'user', NULL, 'scrypt$32768$8$3$6/+C8pPZ4ADzz+H2megVyg==$NGuH0tNfxGH10jC3vkd5xKF44naMBtnoutS1D4kzkzu8ga3HWTl9g8Rzh+vfpYgjmxh7HxJ2kbuFXmsIP0eKvA==', '#8b5cf6');
INSERT INTO users (id, login, display_name, role, coemployeur_activity_id, password_hash, color) VALUES (2, 'eliott', 'Eliott', 'user', NULL, 'scrypt$32768$8$3$xgj+tkjGng8TSImP19PMbA==$eCnjIc/Zz0EV7g+VW3po8lhPwHIejxP90noLO90o7LlvdWGndTku0PoilgjBo1fjthjFw80U08rQUPv21hPeaw==', '#f59e0b');
INSERT INTO users (id, login, display_name, role, coemployeur_activity_id, password_hash, color) VALUES (3, 'admin', 'Admin', 'admin', NULL, 'scrypt$32768$8$3$HfUjcF7OLAxlcaO0ENYtBg==$aF/yemLvhCzTWPxGzVTPXa1KccmlfEvGo7O597PckDGI4Mcd1fviNyjKzY56jHEayWhdY1jxlyNUa2nyIr24tQ==', '#4f46e5');
INSERT INTO users (id, login, display_name, role, coemployeur_activity_id, password_hash, color) VALUES (4, 'alice', 'Alice', 'user', NULL, 'scrypt$32768$8$3$XOA/wfZeNHzph0iymDcKwg==$DllaLbE2kWPe9olyGnDm0YcrD7JwT0qkCoVyR1B1C3+0B8E2XN0SrPtmxZPa6Ux4W2Y4kXsAz989BJtZ9RV+0w==', '#ec4899');
INSERT INTO users (id, login, display_name, role, coemployeur_activity_id, password_hash, color) VALUES (5, 'bob', 'Bob', 'user', NULL, 'scrypt$32768$8$3$6qae/ipTQsZrprA2zALC3g==$sg7YxrD/d7xr3Hw8VAPnfm2UGgAhnQPZ5cPotsDfOSfF/02cmmcsmAGczKdUCBF7HBSfaV6BqKvGl7Py16LkgA==', '#06b6d4');
INSERT INTO users (id, login, display_name, role, coemployeur_activity_id, password_hash, color) VALUES (6, 'charlie', 'Charlie', 'user', NULL, 'scrypt$32768$8$3$Y+tc9mFJBD39uwPBsg3EFg==$pUilw1grl/mjiYm+HOAzg/F0GQQ9rMqbU4K3av0qWca9ZLh+ih3gPLWZQFpM71diL70Kfc40XNOB3yi+Zzo43Q==', '#10b981');
INSERT INTO users (id, login, display_name, role, coemployeur_activity_id, password_hash, color) VALUES (7, 'nord', NULL, 'coemployeur', 1, 'scrypt$32768$8$3$ygGKx/EIAEuwvOSx6Gyu6g==$3AOiOBJ7KpTj6zxxRAAKd8C+JKt77feKqQYdQajv+BDFmaQgYSigGkmXiIbpGVptsOoXrxcMoRFWkwK8n8JNeQ==', '#3b82f6');

-- user_activities : each employee's list of co-employeurs (+ personal colour / default location)
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (1, 3, '#10b981', 2, 0);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (1, 9, '#f97316', NULL, 1);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (1, 11, '#d97706', NULL, 2);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (1, 10, '#6366f1', NULL, 3);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (1, 1, '#3b82f6', NULL, 4);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (1, 12, '#ef4444', NULL, 5);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (2, 4, '#ec4899', NULL, 0);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (2, 5, '#8b5cf6', NULL, 1);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (2, 6, '#06b6d4', NULL, 2);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (2, 1, '#3b82f6', NULL, 3);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (2, 7, '#64748b', NULL, 4);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (2, 8, '#14b8a6', NULL, 5);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (3, 1, '#6b7280', NULL, 0);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (4, 1, '#3b82f6', NULL, 0);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (4, 2, '#f59e0b', NULL, 1);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (4, 3, '#10b981', NULL, 2);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (5, 3, '#6b7280', NULL, 0);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (5, 1, '#6b7280', NULL, 1);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (6, 2, '#6b7280', NULL, 0);
INSERT INTO user_activities (user_id, activity_id, color, default_location_id, sort_order) VALUES (6, 1, '#6b7280', NULL, 1);

-- user_location_colors
INSERT INTO user_location_colors (user_id, location_id, color) VALUES (1, 1, '#10b981');
INSERT INTO user_location_colors (user_id, location_id, color) VALUES (1, 2, '#3b82f6');
INSERT INTO user_location_colors (user_id, location_id, color) VALUES (1, 3, '#f97316');
INSERT INTO user_location_colors (user_id, location_id, color) VALUES (2, 1, '#10b981');
INSERT INTO user_location_colors (user_id, location_id, color) VALUES (2, 2, '#3b82f6');
INSERT INTO user_location_colors (user_id, location_id, color) VALUES (2, 3, '#f97316');

-- events  (old mode 'regular' -> 'ponctual'; 'pas de commentaire' -> '')
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (1, 1, 3, 2, 'weekly', 0, NULL, '08:30', '12:30', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (2, 1, 3, 2, 'weekly', 0, NULL, '13:30', '16:30', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (3, 1, 9, 1, 'weekly', 1, NULL, '08:30', '13:00', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (4, 1, 9, 1, 'weekly', 1, NULL, '14:00', '16:30', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (5, 1, 11, 1, 'weekly', 3, NULL, '08:30', '12:30', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (6, 1, 11, 1, 'weekly', 3, NULL, '13:30', '15:30', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (7, 1, 10, 1, 'biweekly_even', 2, NULL, '08:30', '12:30', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (8, 1, 1, 1, 'biweekly_even', 2, NULL, '13:30', '17:30', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (9, 1, 12, 1, 'biweekly_odd', 4, NULL, '08:30', '13:00', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (10, 1, 12, 1, 'biweekly_odd', 4, NULL, '14:00', '17:30', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (11, 2, 4, 1, 'weekly', 0, NULL, '08:30', '12:30', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (12, 2, 4, 1, 'weekly', 0, NULL, '13:30', '16:30', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (13, 2, 5, 1, 'weekly', 1, NULL, '08:30', '12:30', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (14, 2, 5, 1, 'weekly', 1, NULL, '13:30', '17:30', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (15, 2, 6, 1, 'weekly', 2, NULL, '08:30', '12:00', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (16, 2, 5, 1, 'weekly', 2, NULL, '13:15', '15:15', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (17, 2, 1, 1, 'weekly', 2, NULL, '15:15', '17:15', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (18, 2, 7, 1, 'weekly', 3, NULL, '08:30', '12:30', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (19, 2, 1, 1, 'weekly', 3, NULL, '13:30', '15:00', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (20, 2, 4, 1, 'weekly', 3, NULL, '15:00', '16:00', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (21, 2, 8, 1, 'weekly', 4, NULL, '08:30', '12:30', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (22, 2, 5, 1, 'biweekly_odd', 4, NULL, '13:30', '17:30', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (23, 4, 1, 1, 'weekly', 0, NULL, '08:30', '12:30', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (24, 4, 2, 3, 'weekly', 1, NULL, '13:00', '17:00', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (25, 4, 3, 2, 'biweekly_odd', 3, NULL, '09:00', '13:00', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (26, 4, 3, 2, 'biweekly_even', 4, NULL, '14:00', '18:00', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (27, 4, 1, 1, 'ponctual', NULL, '2026-10-14', '10:00', '14:00', 'Remplacement ponctuel sur site principal');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (28, 4, 2, 3, 'ponctual', NULL, '2026-10-12', '13:30', '17:30', 'Session de formation extraordinaire');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (29, 5, 3, 2, 'weekly', 0, NULL, '09:00', '13:00', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (30, 5, 1, 1, 'weekly', 2, NULL, '08:00', '12:00', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (31, 5, 1, 1, 'ponctual', NULL, '2026-10-15', '10:00', '15:00', 'Mission ponctuelle de support technique');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (32, 6, 2, 3, 'weekly', 1, NULL, '08:00', '12:00', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (33, 6, 1, 1, 'weekly', 4, NULL, '09:00', '17:00', '');
INSERT INTO events (id, user_id, activity_id, location_id, mode, day_of_week, specific_date, start_time, end_time, comment) VALUES (34, 3, 1, 1, 'weekly', 0, NULL, '08:00', '12:00', 'Reunion direction');

COMMIT;

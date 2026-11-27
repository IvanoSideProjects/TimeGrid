// Human-readable backup: every table an association member could care about, as CSV files that open directly in
// Excel / LibreOffice (UTF-8 with BOM, « ; » separator, French headers, decimal comma, no password hashes).
//
//   node src/cli/export-csv.js <output-dir> [--month YYYY-MM]
//
// Also writes a consistent binary copy of the database (VACUUM INTO: safe while the server is running, WAL included).
// Run by backup_to_csv.sh on the 1st of every month. Exit code 0 only if everything was written.
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { openDb } from '../db/connection.js';
import { recapForEmployee } from '../services/recap.js';
import { addDays } from '../lib/dates.js';
import { holidaysBetween } from '../lib/holidays.js';

const args = process.argv.slice(2);
const mi = args.indexOf('--month');
const outDir = args.find((a, i) => !a.startsWith('--') && i !== mi + 1 || (mi === -1 && !a.startsWith('--')));
if (!outDir) { console.error('usage : node src/cli/export-csv.js <dossier-de-sortie> [--month AAAA-MM]'); process.exit(2); }

const cfg = loadConfig();
const todayIn = (tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const today = todayIn(cfg.timeZone);

// default period = the month that just ended (the script runs on the 1st)
let month = mi !== -1 ? args[mi + 1] : null;
if (!month) month = addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) { console.error(`mois invalide : ${month}`); process.exit(2); }
const monthFrom = `${month}-01`;
const nextMonth = (() => { const [y, m] = month.split('-').map(Number); return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`; })();
const monthTo = addDays(nextMonth, -1);
const yearFrom = `${month.slice(0, 4)}-01-01`;

fs.mkdirSync(outDir, { recursive: true });
const db = openDb(cfg.dbPath);

/* ---------- consistent binary copy first (cannot run inside a transaction) ---------- */
const copy = path.join(outDir, `timegrid_${today}.db`);
if (fs.existsSync(copy)) fs.rmSync(copy);
db.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);

/* ---------- CSV helpers ---------- */
const text = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const num = (n) => String(n ?? '').replace('.', ',');
const hours = (min) => num((Math.round((min / 60) * 100) / 100).toFixed(2));
const yn = (v) => (v ? 'oui' : 'non');
function write(name, headers, rows) {
  const lines = [headers.map(text).join(';'), ...rows.map((r) => r.join(';'))];
  fs.writeFileSync(path.join(outDir, name), '﻿' + lines.join('\r\n') + '\r\n');
  return rows.length;
}
const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const MODES = { weekly: 'Hebdomadaire', biweekly_odd: 'Bi-hebdomadaire (semaines impaires)', biweekly_even: 'Bi-hebdomadaire (semaines paires)', ponctual: 'Ponctuel' };
const STATUS = { active: 'actif', cancelled: 'annulé', recup: 'récup (non compté)', conge: 'congé (compté)', absence: 'absence' };
const ROLE = { user: 'Utilisateur', admin: 'Administrateur', coemployeur: 'Co-employeur' };

const counts = {};
db.exec('BEGIN');                                  // one consistent view for all files
try {
  counts['salaries.csv'] = write('salaries.csv', ['Identifiant', 'Nom', 'Rôle', 'Activité (co-employeur)', 'Actif', 'Dernière connexion (UTC)'],
    db.all(`SELECT u.login, u.name, u.role, a.name AS activity, u.is_active, u.last_login_at FROM v_users u LEFT JOIN activities a ON a.id = u.coemployeur_activity_id ORDER BY u.name COLLATE NOCASE`)
      .map((r) => [text(r.login), text(r.name), text(ROLE[r.role] || r.role), text(r.activity), yn(r.is_active), text(r.last_login_at)]));

  counts['activites.csv'] = write('activites.csv', ['Activité (co-employeur)', 'Couleur', 'Lieu par défaut', 'Active'],
    db.all(`SELECT a.name, a.color, l.name AS loc, a.is_active FROM activities a LEFT JOIN locations l ON l.id = a.default_location_id ORDER BY a.name COLLATE NOCASE`)
      .map((r) => [text(r.name), text(r.color), text(r.loc), yn(r.is_active)]));

  counts['lieux.csv'] = write('lieux.csv', ['Lieu', 'Couleur', 'Actif'],
    db.all('SELECT name, color, is_active FROM locations ORDER BY name COLLATE NOCASE').map((r) => [text(r.name), text(r.color), yn(r.is_active)]));

  counts['listes_coemployeurs.csv'] = write('listes_coemployeurs.csv', ['Salarié', 'Co-employeur (activité)', 'Actif dans la liste', 'Lieu par défaut', 'Ordre'],
    db.all(`SELECT u.name AS user, a.name AS act, ua.is_active, l.name AS loc, ua.sort_order FROM user_activities ua
              JOIN v_users u ON u.id = ua.user_id JOIN activities a ON a.id = ua.activity_id LEFT JOIN locations l ON l.id = ua.default_location_id
             ORDER BY u.name COLLATE NOCASE, ua.sort_order`).map((r) => [text(r.user), text(r.act), yn(r.is_active), text(r.loc), r.sort_order]));

  counts['creneaux.csv'] = write('creneaux.csv',
    ['Salarié', 'Type', 'Jour (récurrent)', 'Date (ponctuel)', 'Début', 'Fin', 'Durée (h)', 'Activité', 'Lieu', 'Statut', 'Commentaire', 'Remplace le créneau du', 'Valable du', 'Valable jusqu\'au', 'Créé le (UTC)'],
    db.all(`SELECT e.*, u.name AS user, a.name AS act, l.name AS loc, t.name AS abs FROM events e JOIN v_users u ON u.id = e.user_id JOIN activities a ON a.id = e.activity_id JOIN locations l ON l.id = e.location_id LEFT JOIN absence_types t ON t.id = e.absence_type_id
             ORDER BY u.name COLLATE NOCASE, e.mode = 'ponctual', COALESCE(e.specific_date, ''), e.day_of_week, e.start_time`)
      .map((e) => {
        const [sh, sm] = e.start_time.split(':').map(Number), [eh, em] = e.end_time.split(':').map(Number);
        return [text(e.user), text(MODES[e.mode]), text(e.day_of_week == null ? '' : DAYS[e.day_of_week]), text(e.specific_date), text(e.start_time), text(e.end_time), hours((eh * 60 + em) - (sh * 60 + sm)),
          text(e.act), text(e.loc), text(STATUS[e.status] + (e.abs ? ` (${e.abs})` : '')), text(e.comment), text(e.replaces_date), text(e.valid_from), text(e.valid_to), text(e.created_at)];
      }));

  const admin = { id: 0, role: 'admin' };
  const people = db.all(`SELECT id, name FROM v_users WHERE role <> 'coemployeur' ORDER BY name COLLATE NOCASE`);
  const recapRows = (from, to) => people.flatMap((p) => recapForEmployee(db, admin, p.id, from, to).rows
    .filter((r) => r.baselineMinutes || r.workedMinutes)
    .map((r) => [text(p.name), text(r.name), hours(r.baselineMinutes), hours(r.workedMinutes), hours(r.congeMinutes), hours(r.ferieMinutes), hours(r.absenceMinutes), hours(r.deltaMinutes), text(r.deltaMinutes > 0 ? 'Excédent' : r.deltaMinutes < 0 ? 'Déficit' : 'Équilibré')]));
  const recapHead = ['Salarié', 'Co-employeur', 'Heures du modèle', 'Heures comptées', 'dont congés (h)', 'dont jours fériés (h)', 'dont absences comptées (h)', 'Écart (h)', 'Solde'];
  counts[`recap_mensuel_${month}.csv`] = write(`recap_mensuel_${month}.csv`, recapHead, recapRows(monthFrom, monthTo));
  counts[`recap_cumul_${month.slice(0, 4)}.csv`] = write(`recap_cumul_${month.slice(0, 4)}.csv`, recapHead, recapRows(yearFrom, monthTo));

  counts[`jours_feries_${month.slice(0, 4)}.csv`] = write(`jours_feries_${month.slice(0, 4)}.csv`, ['Date', 'Jour férié', 'Origine'],
    [...holidaysBetween(db, yearFrom, `${month.slice(0, 4)}-12-31`)].map(([d, h]) => [text(d), text(h.name), text(h.source === 'extra' ? 'ajouté par l\'association' : 'national')]));

  counts['journal.csv'] = write('journal.csv', ['Date (UTC)', 'Auteur', 'Action', 'Salarié concerné', 'Résumé', 'Annulable', 'Annulation de l\'entrée n°'],
    db.all(`SELECT l.id, l.at, l.actor_name, l.action, t.name AS target, l.summary, l.revertible, l.reverts_id FROM audit_log l LEFT JOIN v_users t ON t.id = l.target_user_id ORDER BY l.id`)
      .map((r) => [text(r.at), text(r.actor_name), text(r.action), text(r.target), text(r.summary), yn(r.revertible), r.reverts_id ?? '']));
} finally { db.exec('COMMIT'); }
db.close();

fs.writeFileSync(path.join(outDir, 'LISEZMOI.txt'), [
  `Sauvegarde TimeGrid du ${today} (récapitulatifs : mois de ${month} et cumul de l'année).`, '',
  'Les fichiers .csv s\'ouvrent dans Excel ou LibreOffice (séparateur « ; », encodage UTF-8).',
  '  salaries.csv, activites.csv, lieux.csv, listes_coemployeurs.csv : les listes de référence',
  '  creneaux.csv : tous les créneaux (modèle hebdomadaire / bi-hebdomadaire et modifications ponctuelles)',
  `  recap_mensuel_${month}.csv, recap_cumul_${month.slice(0, 4)}.csv : heures du modèle, heures comptées (travail + congés + jours fériés) et écart par salarié et co-employeur`,
  `  jours_feries_${month.slice(0, 4)}.csv : les jours fériés de l'année (nationaux et ajoutés par l'association)`,
  '  journal.csv : historique de toutes les modifications',
  `  timegrid_${today}.db : copie complète de la base de données (pour une restauration technique ; jamais de mots de passe en clair).`, '',
  'Restauration : voir README.md, section « Backups and restore ».', ''].join('\r\n'));

for (const [f, n] of Object.entries(counts)) console.log(`${f} : ${n} ligne(s)`);
console.log(`copie de la base : ${copy}`);

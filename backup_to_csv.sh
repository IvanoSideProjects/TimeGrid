#!/usr/bin/env bash
# Monthly human-readable backup: CSV files (Excel / LibreOffice) + a consistent copy of the database,
# written to ${BACKUP_DIR:-/backups}/YYYY-MM/.   Cron: 0 2 1 * *  (installed by install.sh, see crontab.example)
#
# Safe while the application is running (SQLite VACUUM INTO). Exit code != 0 and a line in backup.log on any failure.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

[ -f .env ] && set -a && . ./.env && set +a
BACKUP_DIR="${BACKUP_DIR:-/backups}"
STAMP="$(date +%Y-%m)"
TARGET="${BACKUP_DIR}/${STAMP}"
LOG="${BACKUP_DIR}/backup.log"
KEEP_DB_DAYS="${KEEP_DB_DAYS:-400}"       # binary copies are large: keep ~13 months; the CSV files are tiny and kept forever

mkdir -p "$BACKUP_DIR"
log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" | tee -a "$LOG" >&2; }
trap 'log "ERREUR : la sauvegarde a échoué (ligne $LINENO)"' ERR

log "début de la sauvegarde -> $TARGET"
# inside the container /backups is the bind-mounted ${BACKUP_DIR}
if docker compose ps --status running --services 2>/dev/null | grep -qx app; then
  docker compose exec -T app node src/cli/export-csv.js "/backups/${STAMP}"
else
  log "le conteneur 'app' ne tourne pas : sauvegarde via un conteneur temporaire"
  docker compose run --rm --no-deps -T app node src/cli/export-csv.js "/backups/${STAMP}"
fi

# verify instead of trusting the exit code
for f in salaries.csv creneaux.csv journal.csv LISEZMOI.txt; do
  [ -s "${TARGET}/${f}" ] || { log "ERREUR : fichier manquant ou vide : ${TARGET}/${f}"; exit 1; }
done
ls "${TARGET}"/timegrid_*.db >/dev/null

find "$BACKUP_DIR" -mindepth 2 -maxdepth 2 -name 'timegrid_*.db' -mtime +"$KEEP_DB_DAYS" -delete 2>/dev/null || true
log "sauvegarde terminée : $(ls "$TARGET" | wc -l) fichiers dans $TARGET"

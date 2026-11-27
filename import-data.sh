#!/usr/bin/env bash
# Puts the archive made by export-data.sh into THIS install (a fresh clone), then you start it with docker compose.
#   sudo ./import-data.sh ~/timegrid-data-YYYYMMDD-HHMM.tar.gz
#   docker compose up -d --build
# Never overwrites: it refuses if this install already has a database. Keeps .env and certificates already here.
# At start-up the database is upgraded to the current schema by itself, after a copy to data/pre-migration/.
set -euo pipefail

ARCHIVE="${1:?Usage : import-data.sh ARCHIVE.tar.gz}"
ARCHIVE="$(cd "$(dirname "$ARCHIVE")" && pwd)/$(basename "$ARCHIVE")"
cd "$(dirname "$(readlink -f "$0")")"
APP_DIR="$(pwd)"
[ -s data/timegrid.db ] && { echo "Ce dossier a déjà une base (data/timegrid.db) : rien n'est écrasé. Import annulé."; exit 1; }

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
tar -xzf "$ARCHIVE" -C "$WORK"
SRC="$WORK/timegrid-data"
[ -s "$SRC/timegrid.db" ] && [ -f "$SRC/manifest.txt" ] || { echo "Archive invalide (base ou manifest.txt manquant)."; exit 1; }
EXPECTED="$(sed -n 's/^sha256=//p' "$SRC/manifest.txt" | tr -d '\r')"
ACTUAL="$(sha256sum "$SRC/timegrid.db" | cut -d' ' -f1)"
[ "$EXPECTED" = "$ACTUAL" ] || { echo "ERREUR : la base de l'archive ne correspond pas à son empreinte. Import annulé."; exit 1; }

mkdir -p data certbot/conf certbot/www
cp "$SRC/timegrid.db" data/timegrid.db
cp "$SRC/manifest.txt" data/import-manifest.txt
if [ -f "$SRC/.env" ] && [ ! -f .env ]; then cp "$SRC/.env" .env; chmod 600 .env; fi
if [ -d "$SRC/certbot/conf" ] && [ -z "$(ls -A certbot/conf)" ]; then cp -a "$SRC/certbot/conf/." certbot/conf/; fi
[ -f .env ] || { cp .env.example .env; echo "ATTENTION : pas de .env dans l'archive : renseignez DOMAIN et LETSENCRYPT_EMAIL dans $APP_DIR/.env"; }
set -a; . ./.env; set +a
mkdir -p "${BACKUP_DIR:-/backups}"
chmod +x backup_to_csv.sh update.sh 2>/dev/null || true

# monthly backup: this folder's line replaces the old install's one
OLD="$(sed -n 's/^source=//p' "$SRC/manifest.txt" | tr -d '\r')"
if command -v crontab >/dev/null; then
  CRON_LINE="0 2 1 * * ${APP_DIR}/backup_to_csv.sh >> /var/log/timegrid-backup.log 2>&1"
  ( crontab -l 2>/dev/null | grep -vF "${APP_DIR}/backup_to_csv.sh" | { if [ -n "$OLD" ]; then grep -vF "${OLD}/backup_to_csv.sh"; else cat; fi; } || true
    echo "$CRON_LINE" ) | crontab -
  echo "Sauvegarde mensuelle : $CRON_LINE"
else
  echo "ATTENTION : crontab absent, sauvegarde mensuelle non installée."
fi
command -v systemctl >/dev/null && systemctl enable docker >/dev/null 2>&1 || true

echo
sed 's/^/   /' data/import-manifest.txt
echo
echo "Données en place dans $APP_DIR. Étape suivante : docker compose up -d --build"

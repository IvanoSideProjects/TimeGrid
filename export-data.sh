#!/usr/bin/env bash
# Takes everything a TimeGrid install needs out of an existing install, into ONE archive, then stops that install.
#   sudo ./export-data.sh ~/timegrid                    -> ./timegrid-data-YYYYMMDD-HHMM.tar.gz
#   sudo ./export-data.sh ~/timegrid /root/out.tar.gz   (choose the archive name)
# Works with any TimeGrid version (it uses the old install's own image). The database is copied in one consistent
# file (SQLite VACUUM INTO) and checked (integrity, schema, counts) before anything is stopped for good.
# The archive holds the database, .env and the certificates: keep it private (it is created mode 600).
set -euo pipefail

OLD="${1:?Usage : export-data.sh DOSSIER_DE_L_ANCIENNE_INSTALLATION [ARCHIVE.tar.gz]}"
OLD="$(cd "$OLD" && pwd)"
OUT="${2:-timegrid-data-$(date +%Y%m%d-%H%M).tar.gz}"
case "$OUT" in /*) ;; *) OUT="$PWD/$OUT" ;; esac
[ -f "$OLD/docker-compose.yml" ] || { echo "Pas d'installation TimeGrid dans $OLD (docker-compose.yml absent)."; exit 1; }
[ -s "$OLD/data/timegrid.db" ] || { echo "Base introuvable : $OLD/data/timegrid.db"; exit 1; }
[ -e "$OUT" ] && { echo "$OUT existe déjà : choisissez un autre nom."; exit 1; }

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"; rm -f "$OLD/data/export-tmp.db"' EXIT
cd "$OLD"

echo "1/4 Arrêt de l'application (plus aucune modification possible)…"
docker compose stop app >/dev/null

echo "2/4 Copie cohérente de la base et vérification…"
rm -f data/export-tmp.db
docker compose run --rm --no-deps -T app node -e "
const { DatabaseSync } = require('node:sqlite');
const src = new DatabaseSync('/app/data/timegrid.db');
src.exec(\"VACUUM INTO '/app/data/export-tmp.db'\"); src.close();
const d = new DatabaseSync('/app/data/export-tmp.db');
const q = (s) => Object.values(d.prepare(s).get())[0];
const ok = q('PRAGMA integrity_check');
console.log('integrity=' + ok); console.log('schema=' + q('PRAGMA user_version'));
console.log('users=' + q('SELECT COUNT(*) FROM users')); console.log('events=' + q('SELECT COUNT(*) FROM events'));
console.log('journal=' + q('SELECT COUNT(*) FROM audit_log'));
d.close(); if (ok !== 'ok') process.exit(2);" 2>"$WORK/run.err" | tr -d '\r' > "$WORK/counts.txt" || true
if ! grep -qx 'integrity=ok' "$WORK/counts.txt"; then
  grep -v ExperimentalWarning "$WORK/run.err" | grep -v 'trace-warnings' >&2 || true
  echo "ERREUR : copie impossible ou non intègre. L'ancienne installation est intacte : cd $OLD && docker compose up -d"; exit 1
fi

echo "3/4 Création de l'archive…"
mkdir -p "$WORK/timegrid-data"
cp data/export-tmp.db "$WORK/timegrid-data/timegrid.db"
[ -f .env ] && cp .env "$WORK/timegrid-data/.env"
[ -d certbot/conf ] && mkdir -p "$WORK/timegrid-data/certbot" && cp -a certbot/conf "$WORK/timegrid-data/certbot/"
{ echo "source=$OLD"; echo "date=$(date '+%Y-%m-%d %H:%M:%S')"; cat "$WORK/counts.txt"
  echo "sha256=$(sha256sum "$WORK/timegrid-data/timegrid.db" | cut -d' ' -f1)"; } > "$WORK/timegrid-data/manifest.txt"
( umask 077; tar -czf "$OUT" -C "$WORK" timegrid-data )
chmod 600 "$OUT"

echo "4/4 Arrêt de l'ancienne installation (sa base reste intacte dans $OLD/data)…"
docker compose down >/dev/null

echo
sed 's/^/   /' "$WORK/timegrid-data/manifest.txt"
echo
echo "Archive prête : $OUT"
echo "Étape suivante, dans le dossier du nouveau clone : sudo ./import-data.sh $OUT"
echo "Pour revenir à l'ancienne version à tout moment : cd $OLD && docker compose up -d"

#!/usr/bin/env bash
# One-time installation on a fresh Debian/Ubuntu VPS (OVH): creates the folders, starts the stack, installs the monthly backup.
#   sudo ./install.sh planning.clientdomain.fr contact@clientdomain.fr
# Safe to run again (it never overwrites .env, the database or the certificates).
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
APP_DIR="$(pwd)"

command -v docker >/dev/null || { echo "Docker n'est pas installé : https://docs.docker.com/engine/install/"; exit 1; }
docker compose version >/dev/null || { echo "Le plugin « docker compose » est requis."; exit 1; }

if [ ! -f .env ]; then
  DOMAIN="${1:-}"; EMAIL="${2:-}"
  [ -n "$DOMAIN" ] || read -rp "Nom de domaine (ex. planning.clientdomain.fr) : " DOMAIN
  [ -n "$EMAIL" ] || read -rp "E-mail de contact pour Let's Encrypt : " EMAIL
  cp .env.example .env
  sed -i "s|^DOMAIN=.*|DOMAIN=${DOMAIN}|; s|^LETSENCRYPT_EMAIL=.*|LETSENCRYPT_EMAIL=${EMAIL}|" .env
  echo ".env créé."
fi
set -a; . ./.env; set +a
BACKUP_DIR="${BACKUP_DIR:-/backups}"

mkdir -p data certbot/conf certbot/www "$BACKUP_DIR"
chmod +x backup_to_csv.sh update.sh 2>/dev/null || true

# first administrator: only when there is no database yet; the password is shown once and is not stored anywhere
ADMIN_PASSWORD=""
if [ ! -s data/timegrid.db ]; then
  ADMIN_PASSWORD="$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 16)"
  export INITIAL_ADMIN_LOGIN="${INITIAL_ADMIN_LOGIN:-admin}" INITIAL_ADMIN_PASSWORD="$ADMIN_PASSWORD"
fi

docker compose up -d --build

echo -n "Démarrage de l'application "
for _ in $(seq 1 60); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' timegrid-app 2>/dev/null || true)" = healthy ] && { echo " ok"; break; }
  echo -n "."; sleep 2
done

# monthly backup: 1st of the month, 02:00 (idempotent)
CRON_LINE="0 2 1 * * ${APP_DIR}/backup_to_csv.sh >> /var/log/timegrid-backup.log 2>&1"
( crontab -l 2>/dev/null | grep -vF "${APP_DIR}/backup_to_csv.sh" || true; echo "$CRON_LINE" ) | crontab -
echo "Sauvegarde mensuelle installée (cron) : $CRON_LINE"

# containers come back after a reboot as long as the Docker service itself starts at boot
command -v systemctl >/dev/null && systemctl enable docker >/dev/null 2>&1 || true

echo
echo "TimeGrid est lancé : https://${DOMAIN}"
echo "(un certificat provisoire est utilisé jusqu'à ce que Let's Encrypt réponde : le DNS de ${DOMAIN} doit pointer vers ce serveur, ports 80 et 443 ouverts.)"
if [ -n "$ADMIN_PASSWORD" ]; then
  echo
  echo "  Administrateur : ${INITIAL_ADMIN_LOGIN}"
  echo "  Mot de passe provisoire : ${ADMIN_PASSWORD}   <- noté une seule fois, à changer à la première connexion"
fi

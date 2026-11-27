#!/bin/sh
# Runs before nginx starts (official image hook). Zero intervention: a self-signed certificate lets nginx boot on a brand-new
# server; the certbot container obtains the real one, and this watcher switches to it (and picks up every renewal).
set -eu
DOMAIN="${DOMAIN:?DOMAIN is not set}"
mkdir -p /etc/nginx/selfsigned /var/www/certbot
if [ ! -s /etc/nginx/selfsigned/fullchain.pem ]; then
  openssl req -x509 -nodes -newkey rsa:2048 -days 3650 -subj "/CN=${DOMAIN}" \
    -keyout /etc/nginx/selfsigned/privkey.pem -out /etc/nginx/selfsigned/fullchain.pem 2>/dev/null
fi
/usr/local/bin/tls-select.sh
# check every 30 minutes for the first day (the first certificate usually arrives within minutes), then every 6 hours
nohup sh -c 'n=0; while :; do if [ $n -lt 48 ]; then sleep 1800; n=$((n+1)); else sleep 21600; fi; /usr/local/bin/tls-select.sh reload || true; done' >/dev/null 2>&1 &

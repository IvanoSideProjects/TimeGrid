#!/bin/sh
# Points nginx at the Let's Encrypt certificate when it exists, otherwise at the temporary self-signed one.
# With the argument "reload" it also asks the running nginx to re-read certificates (renewals, first issuance).
set -eu
DOMAIN="${DOMAIN:?DOMAIN is not set}"
LIVE="/etc/letsencrypt/live/${DOMAIN}"
OUT=/etc/nginx/tls-active.conf
if [ -s "${LIVE}/fullchain.pem" ] && [ -s "${LIVE}/privkey.pem" ]; then
  CERT="${LIVE}/fullchain.pem"; KEY="${LIVE}/privkey.pem"
else
  CERT=/etc/nginx/selfsigned/fullchain.pem; KEY=/etc/nginx/selfsigned/privkey.pem
fi
printf 'ssl_certificate %s;\nssl_certificate_key %s;\n' "$CERT" "$KEY" > "${OUT}.new"
mv "${OUT}.new" "$OUT"
if [ "${1:-}" = "reload" ]; then nginx -t -q && nginx -s reload; fi

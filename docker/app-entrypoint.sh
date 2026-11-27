#!/bin/sh
# The data folder is a HOST bind mount (./data): whatever owner it has on the host, make it writable for the
# unprivileged "node" user, then drop root. Zero manual chown needed on a fresh VPS.
set -e
if [ "$(id -u)" = "0" ]; then
  mkdir -p /app/data /backups
  chown -R node:node /app/data
  chown node:node /backups 2>/dev/null || true
  exec su-exec node "$@"
fi
exec "$@"

#!/usr/bin/env bash
# Install the latest version from GitHub, in one command:
#   sudo ./update.sh
# 1. fetches the new version (git pull, as the owner of this folder, with his GitHub key)
# 2. backs up (CSV + consistent copy of the database)
# 3. rebuilds: the Docker build runs the backend test suite; if a test fails, the running version is left as it is
# 4. restarts; the database is upgraded at start-up if needed, after a copy to data/pre-migration/
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

# git runs as the folder's owner: root has neither his SSH key nor his ~/.ssh/config, and git refuses a folder
# owned by someone else.
OWNER="$(stat -c %U .)"
as_owner() { if [ "$(id -un)" = "$OWNER" ]; then "$@"; else sudo -u "$OWNER" "$@"; fi; }

# After the pull this script restarts from the freshly pulled copy, so a new update.sh always runs in full.
if [ "${TIMEGRID_PULLED:-}" != 1 ]; then
  BEFORE="$(as_owner git rev-parse --short HEAD)"
  as_owner git pull --ff-only
  AFTER="$(as_owner git rev-parse --short HEAD)"
  if [ "$BEFORE" = "$AFTER" ] && [ "${1:-}" != "--force" ]; then
    echo "Déjà à jour ($AFTER). Pour reconstruire quand même : sudo ./update.sh --force"; exit 0
  fi
  echo "Nouvelle version : $BEFORE -> $AFTER"
  TIMEGRID_PULLED=1 exec bash "$0" "$@"
fi

bash ./backup_to_csv.sh                 # through bash: works even if the file lost its executable bit
# on its own line: with `cmd && echo`, set -e would NOT stop here when the tests fail
docker build --target test -t timegrid-test:local . >/dev/null
echo "tests : ok"
docker compose up -d --build
docker image prune -f >/dev/null
echo "mise à jour terminée : $(as_owner git log -1 --format='%h %s')"

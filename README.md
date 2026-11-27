# TimeGrid

Timetable app for an association whose employees work for several co-employeurs.
Runs with Docker on one Linux server: nginx (frontend + HTTPS), a Node API, SQLite, certbot.

## Install (once)

Prerequisites: a Debian/Ubuntu server with Docker Engine and the compose plugin, ports 80 and 443 open,
and a DNS record (type A) for your domain pointing at the server.

```bash
sudo git clone https://github.com/IvanoSideProjects/TimeGrid.git /opt/timegrid
cd /opt/timegrid
sudo ./install.sh planning.example.org contact@example.org
```

`install.sh` creates `.env` (from `.env.example`) and the data folders, starts the stack, installs the monthly
backup in cron and enables Docker at boot. It prints the first administrator's temporary password once
(login `admin`); it must be changed at first login. Until Let's Encrypt issues the certificate, nginx serves a
temporary self-signed one; the real one is installed and renewed automatically.

Persistent state lives in host folders next to `docker-compose.yml`: `./data` (database), `./certbot`
(certificates) and `BACKUP_DIR` (monthly CSV backups, `/backups` by default). Keep `./data` on a local disk.

## Update

```bash
cd /opt/timegrid && sudo ./update.sh
```

It pulls the new version, takes a backup, runs the backend tests inside the build and restarts. A failed test
leaves the running version in place.

## Backups and restore

`backup_to_csv.sh` runs on the 1st of each month at 02:00 (or by hand: `sudo ./backup_to_csv.sh`) and writes CSV
files plus a copy of the database to `/backups/YYYY-MM/`. Copy that folder off the server.

Restore a database copy:

```bash
cd /opt/timegrid
docker compose stop app
mv data/timegrid.db data/timegrid.db.broken; rm -f data/timegrid.db-wal data/timegrid.db-shm
cp /backups/2026-09/timegrid_2026-09-01.db data/timegrid.db
docker compose up -d
```

## Everyday commands

| Task | Command |
|---|---|
| Status / logs | `docker compose ps` · `docker compose logs -f app` |
| Start / stop | `docker compose up -d` · `docker compose stop` |
| Forgotten admin password | `docker compose exec app node src/cli/reset-password.js admin` |
| Change domain or timezone | edit `.env`, then `docker compose up -d` |
| Move to another server | `export-data.sh` on the old one, `import-data.sh` on the new one |

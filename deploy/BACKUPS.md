# Backups

Three layers, each covering what the one before can't:

| Layer | Where | What | Kept |
|---|---|---|---|
| In-app nightly copy | this server, `data/backups/` | `buzz.db` only | 7 days |
| Hetzner Backups | Hetzner, same data center | whole server image | 7 daily images |
| **Off-site (restic)** | Hetzner Storage Box, **Helsinki** | `buzz.db` (fresh copy), every MariaDB/Postgres dump (WordPress, Umami, Strapi…), all of `/opt` (`.env` files, Caddyfile, compose files, uploads), cron + scripts | 7 daily, 4 weekly, 6 monthly |

The off-site copy is encrypted on the server before it leaves (restic, AES-256). Hetzner
can't read it. **Without the restic password it can't be read by anyone**, so that password
lives in two places: `/root/.restic-password` on the server and Michael's password manager.

Admin > Settings > Server shows "Last off-site backup" (and FAILED if a night fails).

## One-time setup

1. Hetzner Console > Storage Boxes > Create: Helsinki, BX11, SSH support on, generate a
   password (save it in the password manager). Note the username (`u123456`).
2. On the server:
   ```sh
   sudo bash /opt/telluride-buzz/deploy/offsite-backup-setup.sh u123456
   ```
   It installs restic, makes an SSH key for the box (asks for the Storage Box password once),
   makes the encryption password, runs the first backup, schedules 3:15 AM nightly
   (`/etc/cron.d/offsite-backup`), and prints the encryption password ONCE to save.
3. `sudo offsite-backup restore-test` must end with `RESTORE TEST PASSED`.

Optional alerting: put a healthchecks.io ping URL in `HC_URL=` in `/etc/offsite-backup.env`;
a missed or failed night then emails you.

## Everyday

```sh
sudo offsite-backup snapshots       # list what's stored
sudo offsite-backup restore-test    # restore latest to a temp folder and check it (do monthly)
sudo tail -50 /var/log/offsite-backup.log
```

Skip more paths: add restic patterns to `/etc/offsite-backup.exclude`.
After the script changes in the repo: `sudo install -m 755 /opt/telluride-buzz/deploy/offsite-backup.sh /usr/local/bin/offsite-backup`.

## Restore

Settings for every restic command below: `sudo -i`, then
`set -a; . /etc/offsite-backup.env; set +a; export RESTIC_REPOSITORY RESTIC_PASSWORD_FILE`.

**One file or folder** (for example the Town Buzz `.env`):
```sh
restic restore latest --target /tmp/r --include /opt/telluride-buzz/.env
```

**Town Buzz database:**
```sh
restic restore latest --target /tmp/r --include /var/backups/offsite/buzz.db
cd /opt/telluride-buzz && docker compose stop
cp data/buzz.db data/buzz.db.before-restore; rm -f data/buzz.db-wal data/buzz.db-shm
cp /tmp/r/var/backups/offsite/buzz.db data/buzz.db && chown 1000:1000 data/buzz.db
docker compose up -d
```

**A MariaDB or Postgres database:** restore `/var/backups/offsite/<container>.sql.gz`, then
`zcat file.sql.gz | docker exec -i <container> mariadb -uroot -p"$PW"` (or
`psql -U <user>` for Postgres).

**Server lost entirely:** easiest is Hetzner Console > Servers > Backups > rebuild from the
newest image. If Hetzner's image is gone too: new Ubuntu server, install Docker + restic,
put the Storage Box SSH key and the restic password back (from the password manager), then
`restic restore latest --target /` and load the dumps as above, then `docker compose up -d`
in each project folder. Point DNS (Porkbun) at the new IP if it changed.

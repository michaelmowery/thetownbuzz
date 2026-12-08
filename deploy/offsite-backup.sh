#!/bin/bash
# Off-site backup for the Hetzner box (host meander-me), run as root.
# Installed as /usr/local/bin/offsite-backup by deploy/offsite-backup-setup.sh.
#
#   offsite-backup               nightly run: fresh DB copies + dumps, encrypted restic
#                                snapshot to the Storage Box, retention, status file
#   offsite-backup restore-test  restore the latest snapshot to a temp folder and check it
#   offsite-backup snapshots     list snapshots
#
# Settings live in /etc/offsite-backup.env (root only, never in the repo):
#   RESTIC_REPOSITORY=sftp:uNNNNNN@uNNNNNN.your-storagebox.de:restic-meander
#   RESTIC_PASSWORD_FILE=/root/.restic-password
#   HC_URL=            optional healthchecks.io ping URL (gets /fail on errors)
# Extra paths to skip: /etc/offsite-backup.exclude (one restic pattern per line).
set -euo pipefail

ENV_FILE=/etc/offsite-backup.env
STAGE=/var/backups/offsite          # fresh DB copies and dumps go here, then into the snapshot
APP=/opt/telluride-buzz
STATUS="$APP/data/offsite-status.json"   # the app shows this in admin > Settings > Server
LOG=/var/log/offsite-backup.log
PATHS=(/opt /etc/cron.d /etc/offsite-backup.exclude /usr/local/bin)

[ "$(id -u)" = 0 ] || { echo "Run as root (sudo offsite-backup)"; exit 1; }
[ -r "$ENV_FILE" ] || { echo "Missing $ENV_FILE. Run deploy/offsite-backup-setup.sh first."; exit 1; }
set -a; . "$ENV_FILE"; set +a
export RESTIC_REPOSITORY RESTIC_PASSWORD_FILE

log() { echo "$(date '+%F %T') $*"; }
ping_hc() { [ -n "${HC_URL:-}" ] && curl -fsS -m 10 --retry 3 -o /dev/null "$HC_URL$1" || true; }
write_status() { # ok|failed, message
  [ -d "$APP/data" ] || return 0
  printf '{"ok":%s,"at":"%s","message":"%s"}\n' "$([ "$1" = ok ] && echo true || echo false)" \
    "$(date -u +%FT%TZ)" "$(echo "$2" | tr -d '"\\' | head -c 200)" > "$STATUS.tmp"
  chmod 644 "$STATUS.tmp"; mv "$STATUS.tmp" "$STATUS"
}

# ---------- 1. consistent database copies ----------
copy_buzz_db() {
  # VACUUM INTO inside the app container: a consistent copy while the app keeps running.
  local tmp="offsite-copy.db"
  if docker exec telluride-buzz node --no-warnings -e "
      const { DatabaseSync } = require('node:sqlite');
      const fs = require('fs');
      try { fs.unlinkSync('/data/$tmp'); } catch {}
      new DatabaseSync('/data/buzz.db', { readOnly: true }).exec(\"VACUUM INTO '/data/$tmp'\");" 2>/dev/null; then
    mv "$APP/data/$tmp" "$STAGE/buzz.db"
    log "buzz.db: fresh copy ($(du -h "$STAGE/buzz.db" | cut -f1))"
  else
    # App down? Fall back to the newest nightly copy the app wrote itself.
    local last; last=$(ls -1 "$APP"/data/backups/buzz-*.db 2>/dev/null | sort | tail -1 || true)
    [ -n "$last" ] || { log "buzz.db: no copy possible"; return 1; }
    cp "$last" "$STAGE/buzz.db"
    log "buzz.db: app not reachable, used $(basename "$last")"
  fi
}

dump_container_dbs() {
  # Every running MariaDB/MySQL and Postgres server container gets a full logical dump.
  # Match on the image name without its tag (umami:postgresql-latest is the app, not a
  # database) and only dump where the dump tool is really inside the container.
  local name image repo
  while read -r name image; do
    repo=${image%%:*}; repo=${repo##*/}
    case "$repo" in
      mariadb|mysql|*-mariadb|*-mysql)
        docker exec "$name" sh -c 'command -v mariadb-dump || command -v mysqldump' >/dev/null 2>&1 \
          || { log "$name: no dump tool inside, skipped"; continue; }
        docker exec "$name" sh -c '
          pw="${MARIADB_ROOT_PASSWORD:-${MYSQL_ROOT_PASSWORD:-}}"
          bin=$(command -v mariadb-dump || command -v mysqldump)
          exec "$bin" -uroot -p"$pw" --all-databases --single-transaction --routines --events' \
          | gzip > "$STAGE/$name.sql.gz"
        log "$name: mariadb dump ($(du -h "$STAGE/$name.sql.gz" | cut -f1))" ;;
      postgres|postgresql|postgis|*-postgres|*-postgresql|*-postgis)
        docker exec "$name" sh -c 'command -v pg_dumpall' >/dev/null 2>&1 \
          || { log "$name: no pg_dumpall inside, skipped"; continue; }
        docker exec "$name" sh -c 'exec pg_dumpall -U "${POSTGRES_USER:-postgres}"' \
          | gzip > "$STAGE/$name.sql.gz"
        log "$name: postgres dump ($(du -h "$STAGE/$name.sql.gz" | cut -f1))" ;;
    esac
  done < <(docker ps --format '{{.Names}} {{.Image}}')
}

# ---------- 2. nightly run ----------
run_backup() {
  rm -rf "$STAGE"; mkdir -p "$STAGE"; chmod 700 "$STAGE"
  copy_buzz_db
  dump_container_dbs
  docker ps -a --format '{{.Names}}\t{{.Image}}\t{{.Status}}' > "$STAGE/containers.txt"

  touch /etc/offsite-backup.exclude
  log "restic backup starting"
  restic backup --quiet --tag nightly --exclude-caches \
    --exclude-file /etc/offsite-backup.exclude \
    --exclude 'node_modules' --exclude '.git' --exclude '.cache' \
    --exclude "$APP/data/buzz.db*" --exclude "$APP/data/offsite-copy.db" \
    "$STAGE" "${PATHS[@]}"

  # Keep 7 daily, 4 weekly, 6 monthly. Prune and verify once a week (Sunday).
  if [ "$(date +%u)" = 7 ]; then
    restic forget --quiet --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune
    restic check --quiet
    log "weekly prune + check done"
  else
    restic forget --quiet --keep-daily 7 --keep-weekly 4 --keep-monthly 6
  fi

  local snap; snap=$(restic snapshots --latest 1 --json | grep -o '"short_id":"[^"]*"' | head -1 | cut -d'"' -f4)
  rm -rf "$STAGE"
  log "done, snapshot $snap"
  write_status ok "snapshot $snap"
}

# ---------- 3. restore test ----------
restore_test() {
  dir=$(mktemp -d /var/tmp/restore-test.XXXX)
  trap 'rm -rf "$dir" "$APP/data/restore-test.db"' EXIT
  log "restoring latest snapshot's database files to $dir"
  restic restore latest --target "$dir" --include "$STAGE" >/dev/null
  local got="$dir$STAGE"
  ls -lh "$got"

  # buzz.db: integrity check + a few counts, using the app's own Node.
  cp "$got/buzz.db" "$APP/data/restore-test.db"; chmod 644 "$APP/data/restore-test.db"
  docker exec telluride-buzz node --no-warnings -e "
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync('/data/restore-test.db', { readOnly: true });
    const ok = db.prepare('PRAGMA integrity_check').get();
    const n = (t) => { try { return db.prepare('SELECT COUNT(*) c FROM ' + t).get().c; } catch { return 'n/a'; } };
    console.log('buzz.db integrity:', Object.values(ok)[0], '| towns:', n('towns'), '| sources:', n('sources'), '| items:', n('items'));
    if (Object.values(ok)[0] !== 'ok') process.exit(1);"

  # Dumps: gzip intact and not empty.
  local f
  for f in "$got"/*.sql.gz; do
    [ -e "$f" ] || continue
    gzip -t "$f" && [ "$(zcat "$f" | head -c 1000 | wc -c)" -gt 100 ] \
      && echo "$(basename "$f"): ok ($(zcat "$f" | wc -l) lines)" \
      || { echo "$(basename "$f"): BROKEN"; exit 1; }
  done

  # Config files came back too.
  restic restore latest --target "$dir/cfg" --include "$APP/.env" --include /opt/meander.me/infra/Caddyfile >/dev/null
  for f in "$APP/.env" /opt/meander.me/infra/Caddyfile; do
    [ -s "$dir/cfg$f" ] && echo "$f: ok" || { echo "$f: MISSING"; exit 1; }
  done
  log "RESTORE TEST PASSED"
}

case "${1:-backup}" in
  backup)
    exec >>"$LOG" 2>&1
    ping_hc /start
    set -E   # (a plain "if run_backup" would switch off set -e inside it)
    trap 'log "FAILED at line $LINENO"; write_status failed "backup failed, see $LOG"; ping_hc /fail' ERR
    run_backup
    ping_hc "" ;;
  restore-test) restore_test ;;
  snapshots) restic snapshots ;;
  *) echo "usage: offsite-backup [backup|restore-test|snapshots]"; exit 2 ;;
esac

#!/bin/bash
# One-time setup of off-site backups to a Hetzner Storage Box. Run as root on the server:
#   sudo bash /opt/telluride-buzz/deploy/offsite-backup-setup.sh uNNNNNN
# (uNNNNNN = the Storage Box username from Hetzner Console.)
# Safe to run again: it keeps the existing key, password and repository.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
BOX_USER=${1:?usage: offsite-backup-setup.sh uNNNNNN}
case "$BOX_USER" in u[0-9]*) ;; *) echo "Storage Box username looks like u123456."; exit 1;; esac
BOX_HOST="$BOX_USER.your-storagebox.de"
HERE=$(cd "$(dirname "$0")" && pwd)

echo "== 1/6 Installing restic"
command -v restic >/dev/null || { apt-get update -qq && apt-get install -y -qq restic; }
restic self-update >/dev/null 2>&1 || true
restic version

echo "== 2/6 SSH key for the Storage Box"
mkdir -p /root/.ssh && chmod 700 /root/.ssh
[ -f /root/.ssh/storagebox ] || ssh-keygen -q -t ed25519 -N '' -C "meander-me offsite backup" -f /root/.ssh/storagebox
if ! grep -q "Host $BOX_HOST" /root/.ssh/config 2>/dev/null; then
  cat >> /root/.ssh/config <<EOF

Host $BOX_HOST
  User $BOX_USER
  Port 23
  IdentityFile /root/.ssh/storagebox
  IdentitiesOnly yes
  ServerAliveInterval 60
EOF
  chmod 600 /root/.ssh/config
fi
ssh-keyscan -p 23 "$BOX_HOST" 2>/dev/null >> /root/.ssh/known_hosts
sort -u -o /root/.ssh/known_hosts /root/.ssh/known_hosts

if ssh -o BatchMode=yes "$BOX_HOST" ls >/dev/null 2>&1; then
  echo "Key already works."
else
  echo "Enter the Storage Box password ONCE when asked (from Hetzner Console):"
  ssh -o PubkeyAuthentication=no "$BOX_HOST" install-ssh-key < /root/.ssh/storagebox.pub
  ssh -o BatchMode=yes "$BOX_HOST" ls >/dev/null && echo "Key works."
fi

echo "== 3/6 Encryption password"
NEW_PW=no
if [ ! -s /root/.restic-password ]; then
  (umask 077; openssl rand -base64 33 > /root/.restic-password)
  NEW_PW=yes
fi

echo "== 4/6 Settings in /etc/offsite-backup.env"
if [ ! -f /etc/offsite-backup.env ]; then
  (umask 077; cat > /etc/offsite-backup.env <<EOF
RESTIC_REPOSITORY=sftp:$BOX_HOST:restic-meander
RESTIC_PASSWORD_FILE=/root/.restic-password
# Optional: a healthchecks.io ping URL, so a missed or failed night emails you.
HC_URL=
EOF
)
fi
touch /etc/offsite-backup.exclude
set -a; . /etc/offsite-backup.env; set +a
export RESTIC_REPOSITORY RESTIC_PASSWORD_FILE
restic cat config >/dev/null 2>&1 || restic init

echo "== 5/6 Installing the script and the nightly schedule"
install -m 755 "$HERE/offsite-backup.sh" /usr/local/bin/offsite-backup
cat > /etc/cron.d/offsite-backup <<'EOF'
# Off-site backup to the Hetzner Storage Box, 3:15 AM server time, every night.
15 3 * * * root /usr/local/bin/offsite-backup
EOF
cat > /etc/logrotate.d/offsite-backup <<'EOF'
/var/log/offsite-backup.log { monthly rotate 6 compress missingok notifempty }
EOF

if [ "$NEW_PW" = yes ]; then
  echo
  echo "================ SAVE THIS NOW ================"
  echo "Backup encryption password (put it in your password manager as"
  echo "\"meander-me restic backup\" with repository $RESTIC_REPOSITORY):"
  echo
  cat /root/.restic-password
  echo
  echo "Without it the backups can't be opened if this server is lost."
  echo "Do not paste it into chat or email. Clear the screen after: clear"
  echo "==============================================="
fi

echo "== 6/6 First backup (a few minutes)"
if /usr/local/bin/offsite-backup; then
  tail -n 20 /var/log/offsite-backup.log; restic snapshots
else
  echo "First backup FAILED:"; tail -n 20 /var/log/offsite-backup.log; exit 1
fi

echo "Next: sudo offsite-backup restore-test"

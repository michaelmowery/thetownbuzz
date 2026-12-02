#!/bin/sh
# Telluride.Buzz deploy, run on the server. Installed once as
# /usr/local/bin/telluride-buzz-deploy and tied to the GitHub deploy key with a
# forced command, so that key can run this script and nothing else.
# It clones the repo itself; nothing is uploaded from GitHub.
set -eu
# The repo is private: the server reads it with its own read-only GitHub deploy key
# (made by deploy/setup-repo-key.sh). Without that key it tries the public address.
KEY="$HOME/.ssh/thetownbuzz_github_read"
if [ -f "$KEY" ]; then
  REPO=git@github.com:michaelmowery/thetownbuzz.git
  export GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new"
else
  REPO=https://github.com/michaelmowery/thetownbuzz
fi
APP=/opt/telluride-buzz

# One deploy at a time; a second push waits its turn.
exec 9>/var/lock/telluride-buzz-deploy.lock
flock -w 600 9

# The only input is the commit GitHub asks for (optional, must be a hex SHA).
WANT=${SSH_ORIGINAL_COMMAND:-}
case "$WANT" in
  *[!0-9a-f]*|'') WANT= ;;
esac
[ ${#WANT} -ge 7 ] && [ ${#WANT} -le 40 ] || WANT=

SRC=$(mktemp -d)
trap 'rm -rf "$SRC"' EXIT
# Full history (commits only, no old file contents) so the build number can count them.
git clone -q --filter=blob:none "$REPO" "$SRC"
if [ -n "$WANT" ]; then
  git -C "$SRC" checkout -q "$WANT" 2>/dev/null || echo "Commit $WANT not found yet, deploying latest main."
fi
echo "Deploying $(git -C "$SRC" log -1 --format='%h %s')"

# Stamp the build: build number = commits on main up to this one, so it only
# ever goes up. The app shows it in footers, admin Settings and /api/version.
printf '{"build":%s,"commit":"%s","deployedAt":"%s"}\n' \
  "$(git -C "$SRC" rev-list --count HEAD)" "$(git -C "$SRC" rev-parse HEAD)" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  > "$SRC/config/build.json"

rsync -a --exclude .git --exclude .env --exclude data/ "$SRC"/ "$APP"/
cd "$APP"
docker compose up -d --build
docker image prune -f >/dev/null 2>&1 || true

# Wait for the container's health check.
for i in $(seq 1 30); do
  s=$(docker inspect -f '{{.State.Health.Status}}' telluride-buzz 2>/dev/null || echo unknown)
  [ "$s" = healthy ] && { echo "Deployed and healthy."; exit 0; }
  sleep 2
done
echo "Container did not report healthy within 60 s (status: $s)." >&2
docker compose logs --tail 40 buzz >&2 || true
exit 1

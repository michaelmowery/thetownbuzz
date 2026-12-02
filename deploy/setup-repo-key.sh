#!/bin/bash
# Lets the server read the PRIVATE repo, so automatic deploys keep working.
# Run once on your Mac from the repo folder (after pulling main):
#   bash deploy/setup-repo-key.sh
# Uses your "hetzner" SSH alias (or pass another one). It:
#   1. makes a key on the server that can only READ this one repo (GitHub deploy key)
#   2. adds it to GitHub (with gh), or opens the page for you to paste it
#   3. installs the updated deploy script, then runs a deploy to check it works
# The key never leaves the server; only its public half goes to GitHub.
set -euo pipefail
ALIAS=${1:-hetzner}
REPO=michaelmowery/thetownbuzz
cd "$(dirname "$0")/.."

echo "1/3 Making a read-only key on the server"
PUB=$(ssh "$ALIAS" 'set -e; umask 077; mkdir -p ~/.ssh; K=~/.ssh/thetownbuzz_github_read;
  [ -f "$K" ] || ssh-keygen -q -t ed25519 -N "" -C "hetzner-read-thetownbuzz" -f "$K";
  ssh-keygen -F github.com >/dev/null 2>&1 || ssh-keyscan -t ed25519 github.com >> ~/.ssh/known_hosts 2>/dev/null;
  cat "$K.pub"')

echo "2/3 Adding it to GitHub as a read-only deploy key"
if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
  printf '%s\n' "$PUB" > /tmp/tb-read.pub
  gh repo deploy-key add /tmp/tb-read.pub -R "$REPO" -t "Hetzner server (read only)" || echo "(It may already be there; carrying on.)"
  rm -f /tmp/tb-read.pub
else
  printf '%s' "$PUB" | pbcopy
  open "https://github.com/$REPO/settings/keys/new"
  read -rp "The key is on your clipboard. In GitHub: Title 'Hetzner server (read only)', paste it, leave 'Allow write access' OFF, Add key. Then press Return. "
fi

echo "3/3 Installing the deploy script and deploying"
ssh "$ALIAS" 'cat > /tmp/tb-deploy.sh && install -m 755 /tmp/tb-deploy.sh /usr/local/bin/telluride-buzz-deploy && rm /tmp/tb-deploy.sh' < deploy/server-deploy.sh
ssh "$ALIAS" /usr/local/bin/telluride-buzz-deploy
echo
echo "Done. Pushes to main deploy automatically again."

#!/usr/bin/env bash
# Proves the full track-setup for www.sanctify.in on google.in against a live
# SerpBear: configure searxng, import all 78 keywords, report, and show status.
# Positions come back "—" because SearXNG cannot reach Google from this sandbox;
# everything else is real. Self-terminating.
set -uo pipefail

SB_SRC=/projects/sandbox/serpbear-src
REPO=/projects/sandbox/Keywords-Tracker

export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh" >/dev/null 2>&1
nvm use 22 >/dev/null 2>&1

cd "$SB_SRC" || exit 1
set -a; . "$REPO/.env"; set +a
export PORT=8899
export SERPBEAR_URL=http://127.0.0.1:8899
rm -f data/settings.json data/database.sqlite 2>/dev/null

./node_modules/.bin/next start -p 8899 -H 127.0.0.1 > /tmp/sb.log 2>&1 &
SB=$!
trap 'kill $SB 2>/dev/null' EXIT
for i in $(seq 1 45); do curl -s --max-time 2 -o /dev/null http://127.0.0.1:8899/login && break; sleep 1; done

CLI="$REPO/scripts/serpbear.mjs"
step() { printf '\n\033[1m### %s\033[0m\n' "$1"; }

step "configure searxng (google.in results, no API key)"
node "$CLI" configure --scraper searxng

step "import all keywords for www.sanctify.in (country IN)"
node "$CLI" import "$REPO/sanctify-keywords.csv" --domain www.sanctify.in

step "status"
node "$CLI" status

step "report (core money terms; positions '—' = SearXNG can't reach Google here)"
node "$CLI" report --domain www.sanctify.in --csv | head -14

#!/usr/bin/env bash
# End-to-end verification against a real SerpBear instance.
#
# Boots the patched build (which includes the SearXNG scraper), exercises every
# CLI command plus the MCP server, then shuts down. Self-terminating.
#
# Sandbox note: runs on port 8899 because port 3000 is intercepted here.
set -uo pipefail

SB_SRC=/projects/sandbox/serpbear-src
REPO=/projects/sandbox/Keywords-Tracker
PORT_OVERRIDE=8899

export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh" >/dev/null 2>&1
nvm use 22 >/dev/null 2>&1

cd "$SB_SRC" || exit 1
set -a; . "$REPO/.env"; set +a
# Must come AFTER sourcing .env, which sets PORT=3000 (intercepted in this sandbox).
export PORT="$PORT_OVERRIDE"
export SEARXNG_URL="http://searxng:8080"
export SERPBEAR_URL="http://127.0.0.1:$PORT"

rm -f data/settings.json data/database.sqlite 2>/dev/null

./node_modules/.bin/next start -p "$PORT" -H 127.0.0.1 > /tmp/e2e.log 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null; wait $SRV 2>/dev/null' EXIT

for i in $(seq 1 45); do
  curl -s --max-time 2 -o /dev/null "http://127.0.0.1:$PORT/login" 2>/dev/null && break
  kill -0 $SRV 2>/dev/null || { echo "server died"; cat /tmp/e2e.log; exit 1; }
  sleep 1
done

CLI="$REPO/scripts/serpbear.mjs"
PASS=0; FAIL=0
step() { printf '\n\033[1m### %s\033[0m\n' "$1"; }
check() { if [ "$1" -eq 0 ]; then PASS=$((PASS+1)); else FAIL=$((FAIL+1)); echo "  ^^ UNEXPECTED EXIT $1"; fi; }

step "1. doctor (nothing configured yet — expect failures)"
node "$CLI" doctor; echo "exit=$? (expect 1)"

step "2. configure --scraper searxng (no API key)"
node "$CLI" configure --scraper searxng; check $?

step "3. import (6 keywords, 3 countries, 2 devices)"
node "$CLI" import "$REPO/keywords.example.csv" --domain example.com; check $?

step "4. re-import (dedup must skip all 6)"
node "$CLI" import "$REPO/keywords.example.csv" --domain example.com; check $?

step "5. competitor domain for comparison"
cat > /tmp/rival.csv <<'EOF'
keyword,country,device,domain
best running shoes,US,desktop,rival.com
best running shoes,US,mobile,rival.com
trail running shoes,US,desktop,rival.com
EOF
node "$CLI" import /tmp/rival.csv; check $?

step "6. report"
node "$CLI" report --domain example.com; check $?

step "7. report --csv"
node "$CLI" report --domain example.com --csv; check $?

step "8. changes (no history yet — must degrade gracefully)"
node "$CLI" changes --domain example.com; check $?

step "9. compare (head-to-head)"
node "$CLI" compare --domains example.com,rival.com; check $?

step "10. export markdown"
node "$CLI" export --domain example.com --out /tmp/report.md; check $?
head -14 /tmp/report.md | sed 's/^/    /'

step "11. discover (Google autocomplete, no API key)"
node "$CLI" discover "running shoes" --limit 8 --out /tmp/discovered.csv; check $?
echo "  --- generated CSV ---"; head -5 /tmp/discovered.csv | sed 's/^/    /'

step "12. import the discovered keywords"
node "$CLI" import /tmp/discovered.csv --domain example.com; check $?

step "13. delete — dry-run must not delete, --yes must"
BEFORE=$(node "$CLI" report --domain example.com --csv | tail -n +2 | wc -l)
node "$CLI" delete --domain example.com --match "affordable"; check $?
MID=$(node "$CLI" report --domain example.com --csv | tail -n +2 | wc -l)
node "$CLI" delete --domain example.com --match "affordable" --yes; check $?
AFTER=$(node "$CLI" report --domain example.com --csv | tail -n +2 | wc -l)
echo "  counts: before=$BEFORE afterDryRun=$MID afterDelete=$AFTER"
[ "$BEFORE" -eq "$MID" ] && echo "  ✓ dry run deleted nothing" || { echo "  ✗ dry run DELETED data"; FAIL=$((FAIL+1)); }
[ "$AFTER" -lt "$MID" ] && echo "  ✓ --yes actually deleted" || { echo "  ✗ --yes deleted nothing"; FAIL=$((FAIL+1)); }

step "14. validation rejects bad country/device"
printf 'keyword,country,device\nok,US,desktop\nbad,USA,desktop\nbad2,US,tablet\n' > /tmp/bad.csv
node "$CLI" import /tmp/bad.csv --domain example.com; echo "exit=$? (expect 1)"
node "$CLI" import /tmp/bad.csv --domain example.com --force; check $?

step "15. unknown domain must error clearly"
node "$CLI" report --domain nope.com; echo "exit=$? (expect 1)"

step "16. status"
node "$CLI" status; check $?

step "17. doctor (now configured)"
node "$CLI" doctor; echo "exit=$? (SearXNG unreachable from host is a warning, not a failure)"

step "18. MCP server protocol handshake + tools"
node - <<'NODE'
const { spawn } = require('child_process');
const p = spawn('node', [process.env.REPO + '/scripts/mcp-server.mjs'], {
  stdio: ['pipe','pipe','inherit'], env: process.env,
});
let buf = '';
const replies = [];
p.stdout.on('data', d => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i+1);
    if (line) replies.push(JSON.parse(line));
  }
});
const send = o => p.stdin.write(JSON.stringify(o) + '\n');

send({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2024-11-05',capabilities:{}}});
send({jsonrpc:'2.0',id:2,method:'tools/list'});
send({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'get_status',arguments:{}}});
send({jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'list_domains',arguments:{}}});
send({jsonrpc:'2.0',id:5,method:'tools/call',params:{name:'get_rankings',arguments:{domain:'example.com',limit:3}}});
send({jsonrpc:'2.0',id:6,method:'tools/call',params:{name:'compare_domains',arguments:{domains:['example.com','rival.com']}}});
send({jsonrpc:'2.0',id:7,method:'tools/call',params:{name:'bogus_tool',arguments:{}}});

setTimeout(() => {
  p.stdin.end();
  const byId = Object.fromEntries(replies.map(r => [r.id, r]));
  const ok = (c, m) => console.log(`  ${c ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m'} ${m}`);

  ok(byId[1]?.result?.protocolVersion === '2024-11-05', 'initialize returns protocolVersion');
  ok(byId[1]?.result?.serverInfo?.name === 'keywords-tracker', 'serverInfo.name');
  const tools = byId[2]?.result?.tools || [];
  ok(tools.length === 9, `tools/list returns 9 tools (got ${tools.length})`);
  ok(tools.every(t => t.name && t.description && t.inputSchema), 'every tool has name+description+inputSchema');

  const status = JSON.parse(byId[3]?.result?.content?.[0]?.text || '{}');
  ok(status.scraper === 'searxng', `get_status reports scraper=searxng (got ${status.scraper})`);
  ok(status.scraper_needs_api_key === false, 'get_status: searxng needs no API key');

  const doms = JSON.parse(byId[4]?.result?.content?.[0]?.text || '{}');
  ok(Array.isArray(doms.domains) && doms.domains.length >= 2, `list_domains returns ${doms.domains?.length} domains`);

  const ranks = JSON.parse(byId[5]?.result?.content?.[0]?.text || '{}');
  ok(typeof ranks.total === 'number' && Array.isArray(ranks.rankings), 'get_rankings returns total + rankings');
  ok(ranks.rankings.length <= 3, 'get_rankings honours limit');

  const cmp = JSON.parse(byId[6]?.result?.content?.[0]?.text || '{}');
  ok(cmp.shared_keywords >= 1, `compare_domains found ${cmp.shared_keywords} shared keyword(s)`);
  ok(!!cmp.wins_by_domain, 'compare_domains reports wins_by_domain');

  ok(byId[7]?.error?.code === -32602, 'unknown tool -> JSON-RPC -32602');

  process.exit(0);
}, 6000);
NODE
REPO="$REPO" node -e '1' >/dev/null 2>&1

echo
echo "==================================="
echo "CLI steps passed: $PASS   unexpected failures: $FAIL"
echo "==================================="

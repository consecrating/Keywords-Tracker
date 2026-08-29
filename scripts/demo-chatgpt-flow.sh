#!/usr/bin/env bash
# Walks the exact ChatGPT-web setup locally and prints what you should see at
# each step, including the JSON ChatGPT receives from real tool calls.
# Self-terminating.
set -uo pipefail

REPO=/projects/sandbox/Keywords-Tracker
SB_SRC=/projects/sandbox/serpbear-src
TOKEN=demo-token-abc123

export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh" >/dev/null 2>&1
nvm use 22 >/dev/null 2>&1

cd "$SB_SRC" || exit 1
set -a; . "$REPO/.env"; set +a
export PORT=8899
export SERPBEAR_URL=http://127.0.0.1:8899

./node_modules/.bin/next start -p 8899 -H 127.0.0.1 > /tmp/sb.log 2>&1 &
SB=$!
node "$REPO/scripts/mcp-http.mjs" --port 8788 --read-only --token "$TOKEN" > /tmp/mcp.log 2>&1 &
MH=$!
trap 'kill $SB $MH 2>/dev/null' EXIT

for i in $(seq 1 40); do curl -s --max-time 2 -o /dev/null http://127.0.0.1:8899/login && break; sleep 1; done
for i in $(seq 1 15); do curl -s --max-time 2 -o /dev/null http://127.0.0.1:8788/healthz && break; sleep 1; done

URL="http://127.0.0.1:8788/mcp/$TOKEN"
call() {
  curl -s --max-time 12 -X POST "$URL" -H 'Content-Type: application/json' -d "$1"
}
text() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).result.content[0].text)}catch(e){console.log(s)}})'; }

echo "======== what you see when the server starts ========"
cat /tmp/mcp.log

echo
echo "======== verifying before you hand the URL to ChatGPT ========"
echo "\$ curl -s http://localhost:8788/healthz"
curl -s --max-time 5 http://127.0.0.1:8788/healthz; echo

echo
echo "\$ curl -sX POST http://localhost:8788/mcp/\$TOKEN -d '{...tools/list}'"
call '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const t=JSON.parse(s).result.tools;console.log("  "+t.length+" tools: "+t.map(x=>x.name).join(", "))})'

echo
echo "======== what ChatGPT actually receives ========"
echo "--- you ask: \"which keywords am I tracking and where do they rank?\""
echo "--- ChatGPT calls: get_rankings"
call '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_rankings","arguments":{"limit":3}}}' | text

echo
echo "--- you ask: \"how do I compare to rival.com?\""
echo "--- ChatGPT calls: compare_domains"
call '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"compare_domains","arguments":{"domains":["example.com","rival.com"],"limit":3}}}' | text

echo
echo "--- you ask: \"find keyword ideas for trail running\""
echo "--- ChatGPT calls: discover_keywords  (free Google autocomplete)"
call '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"discover_keywords","arguments":{"seeds":["trail running shoes"],"limit":6}}}' | text

echo
echo "======== read-only refuses writes ========"
echo "--- you ask: \"add 'best trail shoes' to tracking\""
call '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"add_keywords","arguments":{"domain":"example.com","keywords":["best trail shoes"]}}}' | text

#!/usr/bin/env bash
# Verifies both MCP transports against a live SerpBear instance.
#   stdio  -> scripts/mcp-server.mjs
#   HTTP   -> scripts/mcp-http.mjs  (the ChatGPT web path)
# Self-terminating.
set -uo pipefail

SB_SRC=/projects/sandbox/serpbear-src
REPO=/projects/sandbox/Keywords-Tracker
SB_PORT=8899
MCP_PORT=8788
TOKEN=testtoken123

export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh" >/dev/null 2>&1
nvm use 22 >/dev/null 2>&1

cd "$SB_SRC" || exit 1
set -a; . "$REPO/.env"; set +a
export PORT="$SB_PORT"
export SERPBEAR_URL="http://127.0.0.1:$SB_PORT"

./node_modules/.bin/next start -p "$SB_PORT" -H 127.0.0.1 > /tmp/mcp-sb.log 2>&1 &
SB=$!
node "$REPO/scripts/mcp-http.mjs" --port "$MCP_PORT" --token "$TOKEN" > /tmp/mcp-http.log 2>&1 &
MH=$!
trap 'kill $SB $MH 2>/dev/null' EXIT

for i in $(seq 1 45); do
  curl -s --max-time 2 -o /dev/null "http://127.0.0.1:$SB_PORT/login" 2>/dev/null && break
  sleep 1
done
for i in $(seq 1 20); do
  curl -s --max-time 2 -o /dev/null "http://127.0.0.1:$MCP_PORT/healthz" 2>/dev/null && break
  sleep 1
done

PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); printf '  \033[32m✓\033[0m %s\n' "$1"; }
no()  { FAIL=$((FAIL+1)); printf '  \033[31m✗\033[0m %s\n' "$1"; }
try() { if [ "$1" = "$2" ]; then ok "$3"; else no "$3 (expected [$2] got [$1])"; fi; }

MCP="http://127.0.0.1:$MCP_PORT/mcp/$TOKEN"
post() { curl -s --max-time 10 -X POST "$MCP" -H 'Content-Type: application/json' -d "$1"; }

printf '\n\033[1m=== HTTP transport (ChatGPT web path) ===\033[0m\n'

try "$(curl -s --max-time 5 "http://127.0.0.1:$MCP_PORT/healthz" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).ok))')" \
    "true" "/healthz responds"

INIT=$(curl -s -D /tmp/h.txt --max-time 10 -X POST "$MCP" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{}}}')
try "$(echo "$INIT" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).result.protocolVersion))')" \
    "2024-11-05" "initialize returns protocolVersion"
try "$(grep -ci '^mcp-session-id:' /tmp/h.txt)" "1" "initialize sets Mcp-Session-Id header"

try "$(post '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).result.tools.length))')" \
    "9" "tools/list returns 9 tools"

try "$(post '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_status","arguments":{}}}' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const t=JSON.parse(s).result.content[0].text;console.log(JSON.parse(t).scraper)})')" \
    "searxng" "tools/call get_status works end-to-end"

try "$(post '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"nope","arguments":{}}}' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).error.code))')" \
    "-32602" "unknown tool -> -32602"

# SSE negotiation
try "$(curl -s --max-time 8 -X POST "$MCP" -H 'Content-Type: application/json' -H 'Accept: text/event-stream' \
      -d '{"jsonrpc":"2.0","id":5,"method":"tools/list"}' | head -1 | tr -d '\r')" \
    "event: message" "Accept: text/event-stream yields an SSE event"

# Notifications get 202 with no body
try "$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 -X POST "$MCP" -H 'Content-Type: application/json' \
      -d '{"jsonrpc":"2.0","method":"notifications/initialized"}')" \
    "202" "notification returns 202"

# Batch
try "$(post '[{"jsonrpc":"2.0","id":10,"method":"ping"},{"jsonrpc":"2.0","id":11,"method":"tools/list"}]' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).length))')" \
    "2" "JSON-RPC batch returns 2 responses"

try "$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 -X DELETE "$MCP")" "204" "DELETE ends session (204)"
try "$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 -X PUT "$MCP")" "405" "PUT rejected (405)"

printf '\n\033[1m=== auth ===\033[0m\n'
try "$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 -X POST "http://127.0.0.1:$MCP_PORT/mcp" \
      -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')" \
    "401" "bare /mcp without token -> 401"
try "$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 -X POST "http://127.0.0.1:$MCP_PORT/mcp" \
      -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" \
      -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')" \
    "200" "bearer token accepted"
try "$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 -X POST "http://127.0.0.1:$MCP_PORT/mcp" \
      -H 'Content-Type: application/json' -H "Authorization: Bearer wrongtoken" \
      -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')" \
    "401" "wrong bearer token -> 401"
try "$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "http://127.0.0.1:$MCP_PORT/nope")" \
    "404" "unknown path -> 404"

printf '\n\033[1m=== read-only mode ===\033[0m\n'
node "$REPO/scripts/mcp-http.mjs" --port 8790 --token ro --read-only > /tmp/mcp-ro.log 2>&1 &
RO=$!
sleep 2
RO_URL="http://127.0.0.1:8790/mcp/ro"
try "$(curl -s --max-time 8 -X POST "$RO_URL" -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).result.tools.length))')" \
    "7" "read-only hides the 2 write tools"
try "$(curl -s --max-time 8 -X POST "$RO_URL" -H 'Content-Type: application/json' \
      -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"add_keywords","arguments":{"domain":"x.com","keywords":["a"]}}}' \
      | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).result.isError))')" \
    "true" "read-only refuses add_keywords"
kill $RO 2>/dev/null

printf '\n\033[1m=== stdio transport (Kiro / Claude / ChatGPT desktop) ===\033[0m\n'
STDIO_OUT=$(printf '%s\n%s\n%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_domains","arguments":{}}}' \
  | node "$REPO/scripts/mcp-server.mjs" 2>/dev/null)
try "$(echo "$STDIO_OUT" | wc -l)" "3" "stdio returns 3 responses"
try "$(echo "$STDIO_OUT" | sed -n 1p | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).result.serverInfo.name))')" \
    "keywords-tracker" "stdio initialize ok"
try "$(echo "$STDIO_OUT" | sed -n 2p | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).result.tools.length))')" \
    "9" "stdio tools/list returns 9"
try "$(echo "$STDIO_OUT" | sed -n 3p | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const t=JSON.parse(s).result.content[0].text;console.log(Array.isArray(JSON.parse(t).domains))})')" \
    "true" "stdio tools/call returns domain data"

printf '\n===================================\n'
printf 'passed: %s   failed: %s\n' "$PASS" "$FAIL"
printf '===================================\n'
[ "$FAIL" -eq 0 ]

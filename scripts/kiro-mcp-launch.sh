#!/usr/bin/env bash
#
# Launcher for the Keywords-Tracker MCP server under Kiro.
#
# Kiro starts MCP servers with a minimal PATH that does NOT include nvm, so a
# bare `node` is not found. This script locates a usable Node (>=18 for built-in
# fetch) and execs the stdio MCP server, preserving stdin/stdout so the MCP
# JSON-RPC stream works untouched.
#
# Backend connection is taken from the environment Kiro passes through
# (SERPBEAR_URL, USER_NAME, PASSWORD); anything unset falls back to the repo .env.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVER="$HERE/mcp-server.mjs"

find_node() {
  # 1. Already on PATH?
  if command -v node >/dev/null 2>&1; then command -v node; return; fi
  # 2. nvm's default alias, then any installed version (prefer newest).
  local nvm_root="${NVM_DIR:-$HOME/.nvm}/versions/node"
  if [ -d "$nvm_root" ]; then
    local def=""
    [ -f "${NVM_DIR:-$HOME/.nvm}/alias/default" ] && def="$(cat "${NVM_DIR:-$HOME/.nvm}/alias/default" 2>/dev/null)"
    if [ -n "$def" ]; then
      local hit
      hit="$(ls -d "$nvm_root"/v"$def"* 2>/dev/null | sort -V | tail -1)"
      [ -n "$hit" ] && [ -x "$hit/bin/node" ] && { echo "$hit/bin/node"; return; }
    fi
    local newest
    newest="$(ls -d "$nvm_root"/v* 2>/dev/null | sort -V | tail -1)"
    [ -n "$newest" ] && [ -x "$newest/bin/node" ] && { echo "$newest/bin/node"; return; }
  fi
  # 3. Common system locations.
  for c in /usr/local/bin/node /usr/bin/node /opt/homebrew/bin/node; do
    [ -x "$c" ] && { echo "$c"; return; }
  done
  return 1
}

NODE="$(find_node)" || {
  echo "kiro-mcp-launch: could not find a Node.js runtime (need >=18)" >&2
  exit 127
}

exec "$NODE" "$SERVER" "$@"

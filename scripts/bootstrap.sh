#!/usr/bin/env bash
#
# bootstrap.sh — create a working .env for SerpBear with secure random secrets.
#
# Safe to re-run: existing values are preserved. Only placeholder/empty
# values for PASSWORD, SECRET and APIKEY are filled in.
#
# Usage:
#   ./scripts/bootstrap.sh              # create/repair .env
#   ./scripts/bootstrap.sh --force      # regenerate SECRET/APIKEY/PASSWORD
#   ./scripts/bootstrap.sh --show       # print the login credentials
#
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$REPO_ROOT/.env"
EXAMPLE_FILE="$REPO_ROOT/.env.example"

FORCE=0
SHOW_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --show)  SHOW_ONLY=1 ;;
    -h|--help) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

if [ "$SHOW_ONLY" = "1" ]; then
  [ -f "$ENV_FILE" ] || { echo "No .env yet. Run: ./scripts/bootstrap.sh" >&2; exit 1; }
  echo "SerpBear login (from .env):"
  grep -E '^(USER_NAME|PASSWORD)=' "$ENV_FILE" | sed 's/^/  /'
  grep -E '^NEXT_PUBLIC_APP_URL=' "$ENV_FILE" | sed 's/^/  /'
  exit 0
fi

# A secret generator that does not depend on python being present.
gen() {
  local bytes="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c "import secrets,sys; print(secrets.token_hex(int(sys.argv[1])))" "$bytes"
  else
    # /dev/urandom fallback
    LC_ALL=C tr -dc 'a-f0-9' < /dev/urandom | head -c $((bytes * 2)); echo
  fi
}

gen_password() {
  if command -v openssl >/dev/null 2>&1; then
    # url-safe-ish, no shell metacharacters
    openssl rand -base64 24 | tr -d '\n' | tr '+/=' 'Ab9'
  else
    gen 12
  fi
}

if [ ! -f "$ENV_FILE" ]; then
  [ -f "$EXAMPLE_FILE" ] || { echo "Missing .env.example" >&2; exit 1; }
  cp "$EXAMPLE_FILE" "$ENV_FILE"
  echo "Created .env from .env.example"
else
  echo "Found existing .env — preserving your values"
fi

# set_kv KEY VALUE  — replace the value for KEY, or append if the key is absent.
set_kv() {
  local key="$1" val="$2"
  if grep -qE "^${key}=" "$ENV_FILE"; then
    # Use a temp file so this works identically on GNU and BSD sed.
    awk -v k="$key" -v v="$val" -F= '
      BEGIN { OFS="=" }
      $1 == k { print k "=" v; next }
      { print }
    ' "$ENV_FILE" > "$ENV_FILE.tmp" && mv "$ENV_FILE.tmp" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$val" >> "$ENV_FILE"
  fi
}

current() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2- || true; }

# Values that still look like placeholders from .env.example.
is_placeholder() {
  case "$1" in
    ""|change_me*|generate_a_long_random_hex_string|generate_another_random_hex_string) return 0 ;;
    *) return 1 ;;
  esac
}

for key in SECRET APIKEY PASSWORD SEARXNG_SECRET; do
  val="$(current "$key")"
  if [ "$FORCE" = "1" ] || is_placeholder "$val"; then
    case "$key" in
      SECRET)         new="$(gen 32)" ;;   # 64 hex chars — encrypts stored API keys
      APIKEY)         new="$(gen 24)" ;;   # 48 hex chars — SerpBear's own REST API
      SEARXNG_SECRET) new="$(gen 32)" ;;   # required by SearXNG's server.secret_key
      PASSWORD)       new="$(gen_password)" ;;
    esac
    set_kv "$key" "$new"
    echo "  set $key"
  else
    echo "  kept $key (already set)"
  fi
done

# USER_NAME must never be blank or the app cannot be logged into.
[ -n "$(current USER_NAME)" ] || set_kv USER_NAME admin

chmod 600 "$ENV_FILE" 2>/dev/null || true

echo
echo "Done. Your login:"
grep -E '^(USER_NAME|PASSWORD)=' "$ENV_FILE" | sed 's/^/  /'
echo
echo "Next:"
echo "  docker compose up -d"
echo "  ./scripts/serpbear.mjs configure --scraper serper --api-key <YOUR_KEY>"
echo "  ./scripts/serpbear.mjs import keywords.csv --domain example.com"

# Keywords Tracker — Self-Hosted Google Rank Tracking

Track hundreds of keywords' Google rankings from your own server using only
open-source containers. **No SERP API subscription, no API keys, no per-search billing.**

Built on [SerpBear](https://github.com/towfiqi/serpbear) (UI, history, alerts) and
[SearXNG](https://github.com/searxng/searxng) (open-source metasearch engine that
fetches the results), plus a CLI and an MCP server on top.

```bash
./scripts/bootstrap.sh
docker compose -f docker-compose.selfhosted.yml up -d --build
./scripts/serpbear.mjs configure --scraper searxng
./scripts/serpbear.mjs discover "running shoes" --out keywords.csv
./scripts/serpbear.mjs import keywords.csv --domain yourdomain.com
./scripts/serpbear.mjs report --domain yourdomain.com
```

---

## What you get

| Capability | How |
|---|---|
| Google rankings with **zero API keys** | Self-hosted SearXNG scraper patched into SerpBear |
| **Keyword research** with zero API keys | `discover` — Google autocomplete expansion |
| **Bulk import** hundreds of keywords | `import` from CSV, deduplicating and batched |
| **Competitor comparison** | `compare --domains you.com,rival.com` |
| **Movement tracking** (gainers/losers) | `changes --days 7` |
| **Reports** | `report`, `export` to Markdown, `--csv` / `--json` everywhere |
| **Self-diagnosis** | `doctor` checks the whole stack and prints fixes |
| **Ask your AI assistant** about rankings | MCP server for Kiro, Claude, Cursor, Gemini CLI, ChatGPT |
| **Git-versioned history** | GitHub Action commits a dated snapshot daily |
| Web UI, charts, email alerts | SerpBear at <http://localhost:3000> |

---

## Why the extra SearXNG container?

SerpBear doesn't scrape Google itself — it delegates to a "scraper" provider.
Every provider it ships requires a **paid** API key (serper.dev, SerpApi,
SearchApi, ValueSerp, HasData…), and the formerly-free ones (ScrapingRobot,
ScrapingAnt, SpaceSerp) no longer work. The only keyless option upstream is
`proxy`, which needs proxy IPs you supply.

So this repo adds a **SearXNG scraper**. SearXNG is open source, runs in a
container beside SerpBear, and returns Google results as JSON.

That's why the app image is **built locally** instead of pulled: the published
`towfiqi/serpbear` image has no SearXNG provider. `Dockerfile` clones SerpBear at
a pinned commit, injects `serpbear-patch/searxng.ts`, registers it, and builds.
The patch step fails the build loudly if upstream's layout ever changes, rather
than shipping an image that silently lacks the scraper.

---

## Setup

```bash
# 1. Generate .env with secure random secrets (idempotent — safe to re-run)
./scripts/bootstrap.sh

# 2. Build and start SerpBear + SearXNG
docker compose -f docker-compose.selfhosted.yml up -d --build

# 3. Point SerpBear at SearXNG (no API key)
./scripts/serpbear.mjs configure --scraper searxng

# 4. Confirm everything is healthy
./scripts/serpbear.mjs doctor
```

The UI is at <http://localhost:3000>. Log in with the credentials `bootstrap.sh`
wrote to `.env` — see them again with `./scripts/bootstrap.sh --show`.

> `doctor` can't reach SearXNG from your host shell, because SearXNG is internal
> to the compose network. That's reported as a warning, not an error. To check it
> from inside:
> ```bash
> docker compose -f docker-compose.selfhosted.yml exec app \
>   wget -qO- "http://searxng:8080/search?q=test&format=json" | head -c 200
> ```

---

## Finding keywords (no API key)

`discover` expands seed terms using Google's autocomplete endpoint — the same
one behind the search box dropdown. No key, no account.

```bash
# standard: seed + intent prefixes (best, top, how to, vs, …)
./scripts/serpbear.mjs discover "running shoes"

# deep: also appends a-z and 0-9 — many more ideas, ~40x the requests
./scripts/serpbear.mjs discover "running shoes" --deep

# several seeds, saved import-ready
./scripts/serpbear.mjs discover "running shoes" "trail shoes" \
    --country GB --out keywords.csv
```

One seed in standard mode runs 16 queries and typically returns 150+ unique
keywords. It's an undocumented endpoint, so it's best-effort — the command warns
you if requests start failing rather than silently returning a short list.

---

## Tracking keywords

Keywords live in a CSV. Only `keyword` is mandatory:

```csv
keyword,country,device,city,tags
best running shoes,US,desktop,,footwear
best running shoes,US,mobile,,footwear
running shoes for flat feet,GB,desktop,,footwear
waterproof running jacket,GB,mobile,London,apparel
marathon training plan,IN,desktop,,content
```

- `country` — **uppercase** 2-letter code (`US`, `GB`, `IN`). Invalid codes are rejected.
- `device` — `desktop` or `mobile`. The same keyword on both is two rows; they rank differently.
- `city` — optional; empty means country-level results.
- `tags` — optional, comma-separated; handy for filtering in the UI.
- `domain` — optional extra column, so one file can cover several sites.

```bash
# preview without writing
./scripts/serpbear.mjs import keywords.csv --domain example.com --dry-run

# import (creates the domain; safe to re-run — duplicates are skipped)
./scripts/serpbear.mjs import keywords.csv --domain example.com

# defaults for rows that omit a column
./scripts/serpbear.mjs import keywords.csv --domain example.com --country GB --device mobile

# skip invalid rows instead of aborting
./scripts/serpbear.mjs import keywords.csv --domain example.com --force
```

Re-importing is a no-op: rows matching an existing keyword + country + device are
skipped, so you can keep one CSV as the source of truth and re-run after adding lines.

```bash
# remove keywords (dry run unless --yes)
./scripts/serpbear.mjs delete --domain example.com --match "affordable"
./scripts/serpbear.mjs delete --domain example.com --match "affordable" --yes
```

---

## Reading results

```bash
./scripts/serpbear.mjs report                            # every domain
./scripts/serpbear.mjs report --domain example.com        # one domain
./scripts/serpbear.mjs report --domain example.com --top 10   # only positions 1-10
./scripts/serpbear.mjs report --domain example.com --ranking  # only what ranks
./scripts/serpbear.mjs report --domain example.com --csv  > rankings.csv
```

```
example.com  6 keywords, 4 ranking, avg position 8.5
KEYWORD                      GEO/DEVICE  POS  RANKING URL
best running shoes           US/desktop  7    example.com/shoes
best running shoes           US/mobile   9    example.com/shoes
running shoes for flat feet  GB/desktop  12   example.com/guides/flat-feet
trail running shoes          US/desktop  —
```

`—` means not found in the scraped results; `scraping…` means the check is running.

### What moved

```bash
./scripts/serpbear.mjs changes --days 7 --domain example.com
```

```
example.com  last 7 day(s): 2 up, 1 down
KEYWORD                      GEO/DEVICE  WAS  NOW  CHANGE
best running shoes           US/desktop  11   7    ▲ 4
running shoes for flat feet  GB/desktop  —    18   new
trail running shoes          US/desktop  9    14   ▼ 5
```

### Versus competitors

Track the same keywords for a rival domain, then:

```bash
./scripts/serpbear.mjs compare --domains example.com,rival.com
```

```
KEYWORD              GEO/DEVICE  EXAMPLE.COM  RIVAL.COM
best running shoes   US/desktop  7            3
trail running shoes  US/desktop  14           ·

  example.com   ranks for 2, best on 1
  rival.com     ranks for 1, best on 1
```
(the better position is highlighted; `·` = not tracked for that domain)

### Reports

```bash
./scripts/serpbear.mjs export --domain example.com --out report.md
```

Markdown with per-domain summaries (keywords tracked, ranking, top 3, top 10,
average position) and a full position table. `--csv` and `--json` are available on
`report`, `changes` and `compare` for piping into other tools.

---

## Ask your AI assistant

Dependency-free [MCP](https://modelcontextprotocol.io) servers in two transports,
sharing one set of tools:

| Client | Transport | Run |
|---|---|---|
| Kiro, Claude, Cursor, Gemini CLI, ChatGPT **desktop**/Codex | stdio | `scripts/mcp-server.mjs` |
| ChatGPT **web** (developer-mode connector) | HTTPS | `scripts/mcp-http.mjs` |

**stdio** — for anything that can launch a local process:

```json
{
  "mcpServers": {
    "keywords-tracker": {
      "command": "node",
      "args": ["/absolute/path/to/Keywords-Tracker/scripts/mcp-server.mjs"]
    }
  }
}
```

**ChatGPT web** can't start a local process — it only connects to MCP servers
reachable over HTTPS. Run the HTTP transport and tunnel it:

```bash
node scripts/mcp-http.mjs --port 8788 --read-only
cloudflared tunnel --url http://localhost:8788   # or: ngrok http 8788
```

Then add the printed `https://…/mcp/<token>` URL as a custom connector. Full
walkthrough, including security notes: **[`docs/chatgpt-connector.md`](docs/chatgpt-connector.md)**.

Either way, ask things like *"which keywords dropped this week?"*, *"how does
example.com compare to rival.com?"*, *"find keyword ideas around trail running
and track the best ten"*.

Nine tools: `list_domains`, `get_rankings`, `get_ranking_changes`,
`get_keyword_history`, `compare_domains`, `discover_keywords`, `add_keywords`,
`refresh_rankings`, `get_status`.

Two deliberate design choices:
- Results are paginated and capped at 100 rows. A tool that dumped every keyword
  would flood the model's context window and make its answers worse.
- `--read-only` serves only the 7 read tools and refuses `add_keywords` /
  `refresh_rankings`. Use it whenever the server is internet-facing — the HTTP
  transport also requires a token, which lives in the URL path.

---

## Automated history

`.github/workflows/rank-snapshot.yml` commits a dated CSV + Markdown snapshot to
`snapshots/` every morning, giving you a git-diffable ranking history.

Set repository secrets `SERPBEAR_URL` and `SERPBEAR_PASSWORD` (plus optional
`SERPBEAR_USERNAME`). The runner has to reach your instance, so this suits a
public deployment; for a LAN-only instance run the same commands from a local cron job.

SerpBear also re-checks everything on its own daily cron, so day to day you only
need `report`.

---

## Expectations and limits

**This scrapes Google indirectly, so treat it as best-effort.** Google rate-limits
and CAPTCHAs automated traffic:

- Keep volume sane. Hundreds of keywords **once a day** is realistic; hundreds
  every few minutes is not, and will start returning empty results.
- Expect occasional gaps. A keyword may show `—` on one run and a position on the
  next. History is retained, so trends survive individual failures.
- Google sees SearXNG's requests, not yours. Being blocked shows up as empty
  results, not as a ban on your Google account.
- Scraping search results is contrary to Google's Terms of Service. That's the
  trade-off for not paying for a licensed SERP API.

**If you own the sites you track, add Google Search Console.** It's free,
official, unlimited and fully compliant, and reports true average position plus
clicks and impressions straight from Google. It only covers domains you can
verify, so it complements rather than replaces the above:
[`docs/google-search-console.md`](docs/google-search-console.md).

---

## Files

| File | Purpose |
|------|---------|
| `docker-compose.selfhosted.yml` | **Recommended.** SerpBear + SearXNG, no API keys |
| `Dockerfile` | Builds SerpBear with the SearXNG scraper patched in |
| `serpbear-patch/searxng.ts` | The SearXNG scraper adapter |
| `serpbear-patch/register-searxng.mjs` | Registers the scraper during the build; fails loudly |
| `searxng/settings.yml` | SearXNG config (JSON format on, limiter off) |
| `scripts/bootstrap.sh` | Generates `.env` with secure secrets |
| `scripts/serpbear.mjs` | The CLI (`--help` for everything) |
| `scripts/mcp-server.mjs` | MCP over stdio (Kiro, Claude, Cursor, ChatGPT desktop) |
| `scripts/mcp-http.mjs` | MCP over HTTPS (ChatGPT web connectors) |
| `scripts/lib/mcp-tools.mjs` | Tool definitions shared by both transports |
| `scripts/lib/api.mjs` | Shared SerpBear client |
| `scripts/lib/discover.mjs` | Keyless keyword expansion |
| `scripts/e2e-verify.sh` | Exercises every CLI command against a live instance |
| `scripts/verify-mcp.sh` | Verifies both MCP transports, auth and read-only mode |
| `docs/chatgpt-connector.md` | Connecting ChatGPT, with security guidance |
| `keywords.example.csv` | CSV template |
| `.github/workflows/rank-snapshot.yml` | Daily snapshot committed to the repo |
| `docker-compose.yml` | Plain upstream image — **needs a paid API key** |
| `docker-compose.prod.yml` + `Caddyfile` | Public HTTPS deployment via Caddy |
| `docs/reverse-proxy-nginx.md` | Nginx + Certbot alternative |
| `docs/google-search-console.md` | Free official position data for your own sites |

---

## Using a paid API instead

If you'd rather pay for reliability than self-host the scraping, `docker-compose.yml`
runs the stock image and any upstream provider works:

```bash
docker compose up -d
./scripts/serpbear.mjs configure --scraper serper --api-key YOUR_KEY
```

serper.dev is usually cheapest at roughly $1 per 1,000 searches. Every other
command behaves identically.

---

## Production (HTTPS on a real domain)

`docker-compose.prod.yml` puts SerpBear behind Caddy with automatic Let's Encrypt
certificates. It uses the **stock upstream image**, so to keep the free SearXNG
scraper in production, merge the `build:` block and the `searxng` service from
`docker-compose.selfhosted.yml`.

```bash
# 1. Point a DNS A record at this server, open ports 80 and 443.
# 2. In .env set:
#      SERPBEAR_DOMAIN=serpbear.yourdomain.com
#      ACME_EMAIL=you@example.com
#      NEXT_PUBLIC_APP_URL=https://serpbear.yourdomain.com
docker compose -f docker-compose.prod.yml up -d
```

Prefer Nginx? See [`docs/reverse-proxy-nginx.md`](docs/reverse-proxy-nginx.md).

---

## Notes

- **Never commit `.env`.** It's gitignored, and `bootstrap.sh` also `chmod 600`s it.
- SerpBear's `APIKEY` only authorises a few read endpoints — adding keywords and
  changing settings need a login. That's why the CLI signs in with
  `USER_NAME`/`PASSWORD` rather than using `APIKEY`.
- Data (SQLite DB, settings, queues) lives in the `serpbear_appdata` volume — back it up.
- **Keep SearXNG unpublished.** Its rate limiter is disabled for SerpBear's
  benefit, so exposing it would leave an open search proxy on the internet.
- Point the CLI at a remote instance with `SERPBEAR_URL=https://serpbear.example.com`.

## Common commands

```bash
docker compose -f docker-compose.selfhosted.yml up -d --build   # start / rebuild
docker compose -f docker-compose.selfhosted.yml logs -f app     # SerpBear logs
docker compose -f docker-compose.selfhosted.yml logs -f searxng # SearXNG logs
docker compose -f docker-compose.selfhosted.yml down            # stop (data kept)
./scripts/serpbear.mjs --help
```

## Credits

- [SerpBear](https://github.com/towfiqi/serpbear) by towfiqi — MIT
- [SearXNG](https://github.com/searxng/searxng) — AGPL-3.0

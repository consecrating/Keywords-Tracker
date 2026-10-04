# Keywords-Tracker

## Free tracking engine (no paid services)

**Why this exists:** SerpBear (below) cannot track a single keyword until you
configure a scraper — and every working scraper option is a paid API. This
repo now ships a **free rank-tracking engine** in `tracker/` that needs no
paid service at all:

- **Google Search Console API** (free, official) → real clicks, impressions,
  CTR and average position per query for sites you verified in GSC.
- **Careful self-hosted SERP scraper** → exact top-20 organic ranks from
  google.co.in, with jittered delays, block detection, and resume.
- **SQLite store + trend reports + alerts** → daily Markdown/JSON reports
  (movers vs yesterday/7d, page-1 changes, coverage honesty) and alerts for
  sharp drops, page-1 losses, and competitors entering the top 3.
- **Keyword suggestions** → give one seed keyword, get a ranked pick-list
  from Google Autocomplete (with alphabet expansion) + related searches;
  the owner picks numbers (`1,4,7-9`) and only picked keywords get tracked.
- **Bulk tracking** → CSV bulk import with validation/dedupe report,
  round-robin daily rotation (`--daily-budget N`) so 500 keywords rotate
  across ~N days without throttling, plus bulk pause/resume per client
  or pattern.

**Honest limits:** free Google scraping gets throttled — expect partial
coverage on big keyword sets, run small daily batches, and treat GSC as
ground truth. Blocked keywords are reported as blocked, never faked.

**Quickstart:**
```bash
pip install -r tracker/requirements.txt   # only 'requests'
cp tracker/keywords.example.csv tracker/keywords.csv   # add real keywords
# import once:
python3 -c "import sys; sys.path.insert(0,'tracker'); import store;
conn=store.connect(); store.init_db();
print(store.import_keywords_csv(conn,'tracker/keywords.csv'));
conn.commit()"
python3 tracker/run_daily.py              # GSC (if configured) -> scrape -> report -> alerts
# reports land in reports/<client>-<date>.md
```
Optional: set `GSC_CREDENTIALS=/path/to/service-account.json` and
`GSC_SITES="sc-domain:example.com"` for the free GSC data pull. Daily cron:
`0 6 * * * cd /path/to/Keywords-Tracker && python3 tracker/run_daily.py`.

**Suggest keywords:**
```bash
python3 tracker/suggest.py --keyword "goa casino" --country IN
# -> suggestions/goa-casino-<date>.md : numbered ranked ideas (autocomplete + related searches)
python3 tracker/suggest.py --keyword "goa casino" --pick --client "Casino Pride" --domain cpofficial.in
# type e.g. 1,4,7-9 — only picked keywords get tracked
python3 tracker/suggest.py --seeds-file seeds.txt   # one seed per line
```

**Bulk import + rotation:**
```bash
python3 tracker/import_bulk.py --csv tracker/keywords.csv --dry-run   # preview first
python3 tracker/import_bulk.py --csv tracker/keywords.csv
python3 tracker/run_daily.py --daily-budget 40   # round-robin rotation for large sets
python3 tracker/manage.py --deactivate-client "Old Client"   # pause tracking, keep history
```

The agent skill `skills/rank-tracker/SKILL.md` documents how to operate it.

---

# SerpBear — Self-Hosted SERP / Keyword Rank Tracker

Docker Compose setup for [SerpBear](https://github.com/towfiqi/serpbear), an open-source
Google search-position tracker and keyword-research app.

## What's here

| File | Purpose |
|------|---------|
| `docker-compose.yml` | **Local** setup — runs `towfiqi/serpbear:latest` on `localhost:3000` |
| `docker-compose.prod.yml` | **Production** setup — SerpBear behind Caddy with automatic HTTPS |
| `Caddyfile` | Caddy reverse-proxy + TLS config used by the prod compose |
| `.env.example` | Template for all environment variables |
| `.env` | Your actual config (git-ignored — **never commit real secrets**) |
| `.gitignore` | Keeps `.env` and local data out of git |
| `docs/reverse-proxy-nginx.md` | Nginx + Certbot alternative to Caddy |
| `docs/google-search-console.md` | Step-by-step Google Search Console integration |

## Quick start

```bash
# 1. Copy the env template (a ready-to-use .env with generated secrets is already provided)
cp .env.example .env      # skip if .env already exists

# 2. Edit .env — at minimum set USER_NAME and PASSWORD
#    SECRET and APIKEY are already filled with secure random values.

# 3. Start it
docker compose up -d

# 4. Open the app
#    http://localhost:3000   (login with USER_NAME / PASSWORD from .env)
```

## Generating your own secrets

```bash
python3 -c "import secrets; print('SECRET='+secrets.token_hex(32))"
python3 -c "import secrets; print('APIKEY='+secrets.token_hex(24))"
```

## Production deployment (HTTPS on a real domain)

Uses `docker-compose.prod.yml` + `Caddyfile`. Caddy fetches & auto-renews Let's Encrypt certs.

```bash
# 1. Point a DNS A record (and AAAA if using IPv6) at this server's public IP,
#    and open ports 80 and 443 in the firewall.

# 2. In .env set:
#      SERPBEAR_DOMAIN=serpbear.yourdomain.com
#      ACME_EMAIL=you@example.com
#      NEXT_PUBLIC_APP_URL=https://serpbear.yourdomain.com

# 3. Launch (app stays internal; only Caddy is exposed on 80/443)
docker compose -f docker-compose.prod.yml up -d
```

Prefer Nginx? See [`docs/reverse-proxy-nginx.md`](docs/reverse-proxy-nginx.md).

## Google Search Console integration

For real clicks/impressions/position data per keyword, connect GSC via a Google service account.
Full walkthrough: [`docs/google-search-console.md`](docs/google-search-console.md).

## After first login — you MUST configure a scraper

SerpBear does **not** scrape Google itself. Go to **Settings → Scraper** and add a
provider or your own proxies, otherwise no rankings will be fetched:

- **serper.dev** — cheapest pay-as-you-go (~$1 / 1000 requests)
- **SerpApi / SearchApi / HasData** — subscription tiers
- **Your own proxy IPs** — free if you already have proxies

> Note: the previously-free scrapers (ScrapingRobot, ScrapingAnt, SpaceSerp) no longer work.
> Hosting SerpBear is free, but fetching rankings has an ongoing cost.

## Optional integrations

- **Email alerts:** Settings → Notification → add SMTP (ElasticEmail / Sendpulse have free tiers).
- **Google Search Console:** set `SEARCH_CONSOLE_CLIENT_EMAIL` / `SEARCH_CONSOLE_PRIVATE_KEY` in `.env` for real visit/impression data.
- **Screenshots:** add your own free `SCREENSHOT_API` key from [thum.io](https://www.thum.io) to avoid the shared 1000/month limit.

## Common commands

```bash
docker compose up -d        # start / apply changes
docker compose logs -f app  # view logs
docker compose pull && docker compose up -d   # update to latest version
docker compose down         # stop (data is preserved in the named volume)
```

## Production notes

- Set `NEXT_PUBLIC_APP_URL` to your real domain and put SerpBear behind a reverse proxy
  (Caddy / Nginx / Traefik) with HTTPS.
- Data (SQLite DB, settings, scrape queues) lives in the `serpbear_appdata` Docker volume — back it up.

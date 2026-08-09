# SerpBear — Self-Hosted SERP / Keyword Rank Tracker

Docker Compose setup for [SerpBear](https://github.com/towfiqi/serpbear), an open-source
Google search-position tracker and keyword-research app.

## What's here

| File | Purpose |
|------|---------|
| `docker-compose.yml` | Runs the official `towfiqi/serpbear:latest` image with a persistent data volume and healthcheck |
| `.env.example` | Template for all environment variables |
| `.env` | Your actual config (git-ignored — **never commit real secrets**) |
| `.gitignore` | Keeps `.env` and local data out of git |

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

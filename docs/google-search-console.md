# Google Search Console Integration

Connecting Google Search Console (GSC) lets SerpBear show **real** search data for each
tracked keyword — actual clicks, impressions, CTR, and average position — and discover new
keywords/pages/countries that are already sending you traffic.

SerpBear authenticates to the GSC API with a **Google service account**. You provide two values:

| SerpBear env var | Where it comes from |
|------------------|---------------------|
| `SEARCH_CONSOLE_CLIENT_EMAIL` | the `client_email` field of the service-account JSON key |
| `SEARCH_CONSOLE_PRIVATE_KEY`  | the `private_key` field of the service-account JSON key |

## Step 1 — Create a Google Cloud project

1. Go to <https://console.cloud.google.com/> and create a new project (or reuse one).

## Step 2 — Enable the Search Console API

1. In the Cloud Console, open **APIs & Services → Library**.
2. Search for **"Google Search Console API"** and click **Enable**.

## Step 3 — Create a service account + JSON key

1. Go to **APIs & Services → Credentials → Create credentials → Service account**.
2. Give it a name (e.g. `serpbear-gsc`) and create it. No roles are required.
3. Open the new service account → **Keys → Add key → Create new key → JSON**.
4. A `.json` file downloads. Open it — you'll need two fields:
   - `client_email`  → looks like `serpbear-gsc@your-project.iam.gserviceaccount.com`
   - `private_key`   → a long `-----BEGIN PRIVATE KEY-----...` block

## Step 4 — Grant the service account access in Search Console

1. Open <https://search.google.com/search-console>.
2. Select your property → **Settings → Users and permissions → Add user**.
3. Paste the service account's `client_email` as the user.
4. Give it **Full** (or **Restricted**) access. **Restricted** is enough for read-only data.

> The service-account email must be added to **every** GSC property you want SerpBear to read.

## Step 5 — Put the credentials in your `.env`

The `private_key` contains newline characters. In the `.env` file, put it on a **single line**
wrapped in double quotes, with the line breaks written as literal `\n`:

```dotenv
SEARCH_CONSOLE_CLIENT_EMAIL=serpbear-gsc@your-project.iam.gserviceaccount.com
SEARCH_CONSOLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg...\n...rest of the key...\n-----END PRIVATE KEY-----\n"
```

Tip — convert the multi-line key from the JSON file into the single-line `\n` form:

```bash
# Prints the private_key value ready to paste after SEARCH_CONSOLE_PRIVATE_KEY=
python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['private_key'].replace(chr(10),'\\\\n'))" service-account.json
```

## Step 6 — Restart and connect

```bash
docker compose up -d            # local
# or
docker compose -f docker-compose.prod.yml up -d   # production
```

Then in SerpBear: open a domain → **Search Console** tab (or the domain's settings) and the GSC
data will load. If it doesn't, double-check that the service-account email was added to that exact
property and that the Search Console API is enabled in the Cloud project.

## Troubleshooting

- **403 / Forbidden or "Not authorized":** the service-account email isn't added to that GSC property, or the Search Console API isn't enabled.
- **No data at all:** confirm the `private_key` newlines are `\n` and the whole value is quoted.
- **Domain-property mismatch:** for a *Domain* property (`sc-domain:example.com`) vs a *URL-prefix* property (`https://example.com/`), make sure the one you added the service account to matches the domain you track.

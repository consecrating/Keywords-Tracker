# Accessing your rank tracker from ChatGPT

## Before you start: plan requirement

Custom MCP connectors on ChatGPT web need **developer mode**, which is **not
available on the Free tier**. OpenAI lists eligibility as *Pro, Plus, Business,
Enterprise and Education accounts on the web*
([developer mode docs](https://developers.openai.com/api/docs/guides/developer-mode)).

Sources differ slightly on what each paid tier gets: OpenAI's help centre frames
full MCP support and developer mode as **Business / Enterprise / Edu**
([help article](https://help.openai.com/en/articles/12584461-developer-mode-and-full-mcp-connectors-in-chatgpt-beta)),
while third-party write-ups report **Plus and Pro being limited to read-only
connectors**. Either way this repo works, because `--read-only` is the
recommended mode anyway — and it's also the mode with the least risk.

**On Free, or blocked by an admin?** Skip to
[Alternative: skip MCP entirely](#alternative-skip-mcp-entirely) — you can still
get the same answers by uploading a report file, with no tunnel and no exposure.

---

There are two ways in, and which one you need depends on **which ChatGPT you use**.

| You use | Transport | What to run | Effort |
|---|---|---|---|
| ChatGPT **desktop app** or **Codex CLI** | stdio | `scripts/mcp-server.mjs` | config only |
| ChatGPT **web** (chatgpt.com) | HTTPS | `scripts/mcp-http.mjs` + a tunnel | ~10 min |

The reason for the split: ChatGPT web cannot start a program on your machine. It
only connects to MCP servers it can reach over HTTPS, so a local stdio server is
invisible to it. The desktop app and Codex hosts *can* launch local processes, so
they use stdio directly. ([OpenAI: Connect from ChatGPT](https://developers.openai.com/apps-sdk/deploy/connect-chatgpt/),
[OpenAI: Codex MCP](https://developers.openai.com/codex/mcp))

---

## Option A — ChatGPT desktop app / Codex CLI (easiest)

Add the server to your Codex MCP config:

```toml
# ~/.codex/config.toml
[mcp_servers.keywords-tracker]
command = "node"
args = ["/absolute/path/to/Keywords-Tracker/scripts/mcp-server.mjs"]
```

Restart the app. Nothing needs to be exposed to the internet — SerpBear stays on
localhost. This is the recommended route if it's available to you.

---

## Option B — ChatGPT web (developer mode connector)

### 1. Start the HTTP transport

```bash
cd /path/to/Keywords-Tracker
node scripts/mcp-http.mjs --port 8788 --read-only
```

It prints a URL containing an auto-generated token:

```
MCP HTTP server listening on http://127.0.0.1:8788
  endpoint   /mcp/3f9c1e77a2b4...
  mode       read-only
  tools      7
```

Pin your own token so the URL survives restarts:

```bash
node scripts/mcp-http.mjs --port 8788 --read-only --token "$(openssl rand -hex 24)"
```

**Start with `--read-only`.** It serves the 7 read tools and refuses
`add_keywords` and `refresh_rankings`. Drop the flag only once you're happy for
ChatGPT to modify what you track.

### 2. Expose it over HTTPS

ChatGPT requires HTTPS, so a plain `http://localhost` URL will not work. Use a tunnel:

```bash
# Cloudflare Tunnel
cloudflared tunnel --url http://localhost:8788

# or ngrok
ngrok http 8788
```

Either prints a public HTTPS hostname. OpenAI also ships a Secure MCP Tunnel you
can select directly in connector settings.

Your connector URL is that hostname **plus the token path**:

```
https://your-tunnel-hostname.example.com/mcp/3f9c1e77a2b4...
```

Sanity-check it before handing it to ChatGPT:

```bash
curl -s https://your-tunnel-hostname.example.com/healthz
# {"ok":true,"server":"keywords-tracker","readOnly":true}

curl -s -X POST https://your-tunnel-hostname.example.com/mcp/YOUR_TOKEN \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | head -c 300
```

### 3. Enable developer mode in ChatGPT

- **Personal account:** Settings → Apps & Connectors → Advanced settings → enable developer mode.
- **Workspace:** an admin must enable it first, under Workspace Settings →
  Permissions & Roles → Connected Data → Developer mode / Create custom MCP connectors.
  ([OpenAI help](https://help.openai.com/en/articles/12584461-developer-mode-and-full-mcp-connectors-in-chatgpt-beta))

### 4. Add the connector

Settings → Apps & Connectors → **Create** / Add custom connector:

- **URL:** your full `https://…/mcp/<token>` URL
- **Authentication:** **No authentication**

Choosing "no authentication" is fine here *because the token is inside the URL* —
that is what keeps the endpoint private. ChatGPT also supports OAuth and Mixed
auth if you'd rather front this with a real authorization server.
([developer mode docs](https://developers.openai.com/api/docs/guides/developer-mode))

### 5. Turn it on in a chat and ask away

Enable the connector for the conversation, then try:

- "Which of my keywords dropped in the last 7 days?"
- "How does example.com compare to rival.com on shared keywords?"
- "Show my keywords ranking in the top 10."
- "What's the position history for 'best running shoes'?"
- "Find keyword ideas around trail running." *(uses free Google autocomplete)*

---

## Security

This server can read everything you track, and — without `--read-only` — add and
delete keywords. Treat exposure seriously.

- **The token is a password.** It sits in the URL, so anyone with that URL has
  whatever access the server allows. Don't paste it into shared docs or issues.
- **Use `--read-only` for anything internet-facing.** It's the difference between
  leaking read access and handing over write access.
- **Never use `--token none` on a public tunnel.** That disables auth entirely.
- **Bind to localhost.** The default is `127.0.0.1`; the tunnel is the only way
  in. Use `--host 0.0.0.0` only behind a reverse proxy you control.
- **Tunnels are public URLs.** A free ngrok/Cloudflare hostname is reachable by
  anyone who learns it. Shut the tunnel down when you're not using it, or put
  Cloudflare Access in front for real authentication.
- **Rotate by restarting** with a new `--token`; the old URL dies immediately.

For anything long-lived, prefer a proper deployment behind your own HTTPS
reverse proxy with authentication, rather than a development tunnel.

---

## Alternative: skip MCP entirely

If connectors are more setup than you want, the CLI already emits
model-friendly output you can paste into any chat:

```bash
./scripts/serpbear.mjs report --csv        > rankings.csv
./scripts/serpbear.mjs changes --days 7 --csv
./scripts/serpbear.mjs export --out report.md
```

Upload `report.md` or `rankings.csv` to ChatGPT and ask about it directly. No
tunnel, no exposure, and it works on every plan.

---

## Troubleshooting

| Symptom | Cause |
|---|---|
| ChatGPT can't reach the server | Missing token path, or HTTP instead of HTTPS. Check `/healthz` in a browser first. |
| 401 from your own curl | Token wrong, or you called bare `/mcp`. Use the full `/mcp/<token>` path or send `Authorization: Bearer <token>`. |
| Connector added but no tools | Confirm `tools/list` returns 9 (or 7 read-only) via the curl above. |
| Tools listed but every call errors | The MCP server can't reach SerpBear. Run `./scripts/serpbear.mjs doctor`. |
| Write tools missing | You're running `--read-only`. That's intended. |
| Works, then stops | The tunnel hostname changed. Free tunnels get a new URL on restart; update the connector. |

Verify both transports at any time:

```bash
./scripts/verify-mcp.sh
```

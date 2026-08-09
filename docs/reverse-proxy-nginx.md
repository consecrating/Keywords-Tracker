# Alternative: Nginx + Let's Encrypt (Certbot)

The recommended production setup uses **Caddy** (`docker-compose.prod.yml` + `Caddyfile`) because
it obtains and renews HTTPS certificates automatically with zero config. Use this Nginx guide only
if you already run Nginx or prefer it.

There are two common ways to do TLS with Nginx. Pick one.

---

## Option A — Nginx already installed on the host (recommended for existing servers)

Keep the **base** `docker-compose.yml` (it publishes SerpBear on `127.0.0.1:3000`), then proxy to it.

1. Bind SerpBear to localhost only. In `docker-compose.yml` change the port line to:

   ```yaml
   ports:
     - "127.0.0.1:3000:3000"
   ```

   and set in `.env`: `NEXT_PUBLIC_APP_URL=https://serpbear.yourdomain.com`

2. Create `/etc/nginx/sites-available/serpbear.conf`:

   ```nginx
   server {
       listen 80;
       server_name serpbear.yourdomain.com;

       location / {
           proxy_pass          http://127.0.0.1:3000;
           proxy_http_version  1.1;
           proxy_set_header    Host              $host;
           proxy_set_header    X-Real-IP         $remote_addr;
           proxy_set_header    X-Forwarded-For   $proxy_add_x_forwarded_for;
           proxy_set_header    X-Forwarded-Proto $scheme;
           proxy_set_header    Upgrade           $http_upgrade;
           proxy_set_header    Connection        "upgrade";
       }
   }
   ```

3. Enable it and get a certificate (Certbot rewrites the config to add HTTPS + redirect):

   ```bash
   sudo ln -s /etc/nginx/sites-available/serpbear.conf /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d serpbear.yourdomain.com
   ```

   Certbot installs a systemd timer that auto-renews the certificate.

---

## Option B — Fully containerised Nginx + Certbot

If you don't want Nginx on the host, run it as a container alongside SerpBear. This is more moving
parts than Caddy for the same result, so **prefer `docker-compose.prod.yml` (Caddy)** unless you
specifically need Nginx.

1. Get certificates once with a standalone Certbot container (stop anything on port 80 first):

   ```bash
   docker run --rm -p 80:80 \
     -v "$PWD/letsencrypt:/etc/letsencrypt" \
     certbot/certbot certonly --standalone \
     -d serpbear.yourdomain.com --agree-tos -m you@example.com -n
   ```

2. Add `nginx.conf` (TLS server block proxying to `app:3000`) and an `nginx` service to a compose
   file, mounting `./letsencrypt` and `./nginx.conf`. Renew with a periodic
   `certbot renew` container and reload Nginx.

Because renewal/reload orchestration is manual with Nginx, Caddy remains the lower-maintenance
choice for this app.

---

## DNS reminder (applies to all options)

Before requesting certificates, create a DNS **A** record (and **AAAA** if you use IPv6) pointing
your domain/subdomain at the server's public IP, and make sure ports **80** and **443** are open in
the firewall. Certificate issuance fails if the domain doesn't resolve to the server yet.

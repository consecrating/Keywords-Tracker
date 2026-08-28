# Builds SerpBear with the free self-hosted SearXNG scraper added.
#
# Upstream ships no SearXNG provider, and every provider it does ship (except
# "proxy") needs a paid API key. This image clones SerpBear at a pinned commit,
# drops in serpbear-patch/searxng.ts, registers it, and builds — so rank
# tracking works with nothing but open-source containers.
#
#   docker compose -f docker-compose.selfhosted.yml build
#
# Bump SERPBEAR_REF to move to a newer upstream version.

ARG SERPBEAR_REPO=https://github.com/towfiqi/serpbear.git
ARG SERPBEAR_REF=a1328fb4142dde40e0011c646339c4d4dbabdaca

# ---------------------------------------------------------------- Stage 1: source
FROM node:22-alpine AS source
RUN apk add --no-cache git
WORKDIR /src
ARG SERPBEAR_REPO
ARG SERPBEAR_REF
RUN git clone "$SERPBEAR_REPO" . && git checkout "$SERPBEAR_REF"

# Inject and register the SearXNG scraper.
COPY serpbear-patch/searxng.ts ./scrapers/services/searxng.ts
COPY serpbear-patch/register-searxng.mjs /tmp/register-searxng.mjs
RUN node /tmp/register-searxng.mjs

# ------------------------------------------------------------------ Stage 2: deps
FROM node:22-alpine AS deps
WORKDIR /app
COPY --from=source /src/package.json ./
RUN npm install

# --------------------------------------------------------------- Stage 3: builder
FROM node:22-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=source /src ./
RUN rm -rf data __tests__ __mocks__ .git
RUN npm run build

# ---------------------------------------------------------------- Stage 4: runner
# Mirrors upstream's runner stage so runtime behaviour is unchanged.
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs && \
    mkdir -p /app/data && chown nextjs:nodejs /app/data

COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

COPY --from=builder --chown=nextjs:nodejs /app/cron.js ./
COPY --from=builder --chown=nextjs:nodejs /app/email ./email
COPY --from=builder --chown=nextjs:nodejs /app/database ./database
COPY --from=builder --chown=nextjs:nodejs /app/.sequelizerc ./.sequelizerc
COPY --from=builder --chown=nextjs:nodejs /app/entrypoint.sh ./entrypoint.sh

# Runtime deps Next.js file-tracing does not reliably include (see upstream).
RUN chmod +x /app/entrypoint.sh && \
    rm -f package.json && npm init -y && \
    npm install --no-package-lock \
      croner@9.0.0 \
      cryptr@6.4.0 \
      dotenv@16.0.3 \
      @googleapis/searchconsole@1.0.5 \
      sequelize-cli@6.6.5 \
      concurrently@7.6.0 \
      @isaacs/ttlcache@1.4.1 && \
    npm cache clean --force && \
    rm -rf /tmp/* /root/.npm

USER nextjs
EXPOSE 3000

ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["npx", "concurrently", "node server.js", "node cron.js"]

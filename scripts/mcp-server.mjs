#!/usr/bin/env node
/**
 * MCP server exposing keyword rankings to AI assistants.
 *
 * Implements the Model Context Protocol over stdio with no dependencies:
 * JSON-RPC 2.0 framed as newline-delimited JSON, `initialize` handshake,
 * `tools/list` and `tools/call`.
 *
 * Works with any MCP client — Kiro, Claude Desktop/Code, Cursor, Gemini CLI, and
 * ChatGPG developer-mode connectors (via an stdio->HTTP bridge).
 *
 * Kiro / Claude / Cursor config:
 *   {
 *     "mcpServers": {
 *       "keywords-tracker": {
 *         "command": "node",
 *         "args": ["/absolute/path/to/Keywords-Tracker/scripts/mcp-server.mjs"]
 *       }
 *     }
 *   }
 *
 * Design note: tools return compact summaries rather than raw dumps. A tool that
 * returned every keyword would flood the model's context, so list results are
 * capped and callers page through with offset/limit.
 */

import {
  api, baseUrl, getSettings, listDomains, getKeywords, getKeywordFull,
  historyPoints, hasRank, chunk,
} from './lib/api.mjs';
import { discoverKeywords } from './lib/discover.mjs';

const SERVER_INFO = { name: 'keywords-tracker', version: '1.0.0' };
const PROTOCOL_VERSION = '2024-11-05';
const MAX_ROWS = 100;

/* ---------------------------------------------------------------- tool specs */

const TOOLS = [
  {
    name: 'list_domains',
    description: 'List the domains being rank-tracked, with keyword counts and average position.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_rankings',
    description: 'Current Google positions for tracked keywords. Returns at most 100 rows; use offset to page.',
    inputSchema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'Domain to query. Omit for all domains.' },
        only_ranking: { type: 'boolean', description: 'Only keywords that currently rank.' },
        max_position: { type: 'number', description: 'Only positions <= this value.' },
        match: { type: 'string', description: 'Case-insensitive substring filter on the keyword.' },
        limit: { type: 'number', description: `Rows to return (default 50, max ${MAX_ROWS}).` },
        offset: { type: 'number', description: 'Rows to skip, for paging.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_ranking_changes',
    description: 'Position movement over the last N days: which keywords improved, declined, appeared or dropped out.',
    inputSchema: {
      type: 'object',
      properties: {
        domain: { type: 'string' },
        days: { type: 'number', description: 'Look-back window in days (default 7).' },
        limit: { type: 'number', description: `Rows to return (default 50, max ${MAX_ROWS}).` },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_keyword_history',
    description: 'Full position history for one keyword, as a date-ordered series.',
    inputSchema: {
      type: 'object',
      properties: {
        domain: { type: 'string' },
        keyword: { type: 'string', description: 'Exact keyword text.' },
        country: { type: 'string', description: '2-letter code, e.g. US. Defaults to the first match.' },
        device: { type: 'string', enum: ['desktop', 'mobile'] },
      },
      required: ['domain', 'keyword'],
      additionalProperties: false,
    },
  },
  {
    name: 'compare_domains',
    description: 'Head-to-head Google positions for keywords tracked on two or more domains.',
    inputSchema: {
      type: 'object',
      properties: {
        domains: { type: 'array', items: { type: 'string' }, minItems: 2 },
        limit: { type: 'number' },
      },
      required: ['domains'],
      additionalProperties: false,
    },
  },
  {
    name: 'discover_keywords',
    description: 'Expand seed terms into keyword ideas using Google autocomplete. Free, no API key. Does not add them to tracking.',
    inputSchema: {
      type: 'object',
      properties: {
        seeds: { type: 'array', items: { type: 'string' }, minItems: 1 },
        country: { type: 'string', description: '2-letter code, default US.' },
        deep: { type: 'boolean', description: 'Also try a-z / 0-9 expansions for many more ideas.' },
        limit: { type: 'number', description: 'Max ideas to return (default 100).' },
      },
      required: ['seeds'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_keywords',
    description: 'Start tracking new keywords for a domain. Creates the domain if needed and skips duplicates.',
    inputSchema: {
      type: 'object',
      properties: {
        domain: { type: 'string' },
        keywords: { type: 'array', items: { type: 'string' }, minItems: 1 },
        country: { type: 'string', description: '2-letter code, default US.' },
        device: { type: 'string', enum: ['desktop', 'mobile'], description: 'Default desktop.' },
        tags: { type: 'string', description: 'Comma-separated tags.' },
      },
      required: ['domain', 'keywords'],
      additionalProperties: false,
    },
  },
  {
    name: 'refresh_rankings',
    description: 'Queue an immediate re-check of tracked keywords. Scraping happens in the background.',
    inputSchema: {
      type: 'object',
      properties: { domain: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'get_status',
    description: 'Health of the tracker: reachability, which scraper is configured, and tracking totals.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

/* -------------------------------------------------------------- tool handlers */

const clampLimit = (n, def = 50) => Math.max(1, Math.min(MAX_ROWS, Number(n) || def));

async function gatherKeywords(domain) {
  const domains = domain ? [domain] : await listDomains();
  const out = [];
  for (const d of domains) {
    for (const k of await getKeywords(d)) out.push({ ...k, domain: d });
  }
  return out;
}

const HANDLERS = {
  async list_domains() {
    const domains = await listDomains();
    if (!domains.length) return { domains: [], note: 'No domains tracked yet. Use add_keywords to start.' };
    const rows = [];
    for (const d of domains) {
      const kws = await getKeywords(d);
      const ranked = kws.filter((k) => hasRank(k.position));
      rows.push({
        domain: d,
        keywords: kws.length,
        ranking: ranked.length,
        average_position: ranked.length
          ? Number((ranked.reduce((s, k) => s + k.position, 0) / ranked.length).toFixed(1)) : null,
        top_10: ranked.filter((k) => k.position <= 10).length,
      });
    }
    return { domains: rows };
  },

  async get_rankings(args = {}) {
    let all = await gatherKeywords(args.domain);
    if (args.only_ranking) all = all.filter((k) => hasRank(k.position));
    if (args.max_position) all = all.filter((k) => hasRank(k.position) && k.position <= Number(args.max_position));
    if (args.match) {
      const n = String(args.match).toLowerCase();
      all = all.filter((k) => k.keyword.toLowerCase().includes(n));
    }
    all.sort((a, b) => (hasRank(a.position) ? a.position : 1e9) - (hasRank(b.position) ? b.position : 1e9));

    const total = all.length;
    const offset = Math.max(0, Number(args.offset) || 0);
    const limit = clampLimit(args.limit);
    const page = all.slice(offset, offset + limit);

    return {
      total,
      returned: page.length,
      offset,
      has_more: offset + page.length < total,
      rankings: page.map((k) => ({
        domain: k.domain,
        keyword: k.keyword,
        country: k.country,
        device: k.device,
        position: hasRank(k.position) ? k.position : null,
        url: k.url || null,
        scraping: !!k.updating,
      })),
    };
  },

  async get_ranking_changes(args = {}) {
    const days = Number(args.days) || 7;
    const cutoff = Date.now() - days * 86400_000;
    const all = await gatherKeywords(args.domain);
    const rows = [];

    for (const k of all) {
      let history = k.history;
      if (days > 7) {
        const full = await getKeywordFull(k.ID);
        if (full?.history) history = full.history;
      }
      const points = historyPoints(history);
      if (points.length < 2) continue;
      const latest = points.at(-1);
      const baseline = points.filter((p) => p.ts <= cutoff).at(-1) ?? points[0];
      if (baseline.date === latest.date) continue;

      const from = baseline.position;
      const to = latest.position;
      let status;
      let change = null;
      if (!hasRank(from) && hasRank(to)) status = 'entered';
      else if (hasRank(from) && !hasRank(to)) status = 'dropped_out';
      else if (hasRank(from) && hasRank(to)) {
        change = from - to; // positive = improved
        status = change > 0 ? 'improved' : change < 0 ? 'declined' : 'unchanged';
      } else continue;

      rows.push({
        domain: k.domain,
        keyword: k.keyword,
        country: k.country,
        device: k.device,
        was: hasRank(from) ? from : null,
        now: hasRank(to) ? to : null,
        change,
        status,
      });
    }

    const order = { improved: 0, entered: 1, declined: 2, dropped_out: 3, unchanged: 4 };
    rows.sort((a, b) => order[a.status] - order[b.status] || Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0));
    const limit = clampLimit(args.limit);

    return {
      window_days: days,
      summary: {
        improved: rows.filter((r) => r.status === 'improved').length,
        declined: rows.filter((r) => r.status === 'declined').length,
        entered: rows.filter((r) => r.status === 'entered').length,
        dropped_out: rows.filter((r) => r.status === 'dropped_out').length,
      },
      total: rows.length,
      returned: Math.min(rows.length, limit),
      changes: rows.slice(0, limit),
      note: rows.length ? undefined : 'No history spans that window yet; SerpBear records one point per scrape.',
    };
  },

  async get_keyword_history(args) {
    const kws = await getKeywords(args.domain);
    let matches = kws.filter((k) => k.keyword.toLowerCase() === String(args.keyword).toLowerCase());
    if (args.country) matches = matches.filter((k) => k.country === String(args.country).toUpperCase());
    if (args.device) matches = matches.filter((k) => k.device === args.device);
    if (!matches.length) {
      return { error: `keyword "${args.keyword}" is not tracked for ${args.domain}` };
    }
    const k = matches[0];
    const full = await getKeywordFull(k.ID);
    const points = historyPoints(full?.history ?? k.history);
    return {
      domain: args.domain,
      keyword: k.keyword,
      country: k.country,
      device: k.device,
      current_position: hasRank(k.position) ? k.position : null,
      url: k.url || null,
      best_position: points.filter((p) => hasRank(p.position)).reduce((b, p) => Math.min(b, p.position), Infinity) || null,
      data_points: points.length,
      history: points.map((p) => ({ date: p.date, position: hasRank(p.position) ? p.position : null })),
    };
  },

  async compare_domains(args) {
    const domains = args.domains;
    const index = new Map();
    for (const d of domains) {
      for (const k of await getKeywords(d)) {
        const key = `${k.keyword.toLowerCase()}|${k.country}|${k.device}`;
        if (!index.has(key)) index.set(key, { keyword: k.keyword, country: k.country, device: k.device, positions: {} });
        index.get(key).positions[d] = hasRank(k.position) ? k.position : null;
      }
    }
    let shared = [...index.values()].filter((e) => Object.keys(e.positions).length > 1);
    const best = (e) => Math.min(...domains.map((d) => e.positions[d]).filter((v) => hasRank(v)).concat(1e9));
    shared.sort((a, b) => best(a) - best(b));
    const limit = clampLimit(args.limit);

    const wins = {};
    for (const d of domains) {
      wins[d] = shared.filter((e) => {
        const v = e.positions[d];
        if (!hasRank(v)) return false;
        return domains.every((o) => o === d || !hasRank(e.positions[o]) || e.positions[o] > v);
      }).length;
    }

    return {
      domains,
      shared_keywords: shared.length,
      wins_by_domain: wins,
      comparison: shared.slice(0, limit),
      note: shared.length ? undefined : 'No keywords are tracked on more than one of those domains.',
    };
  },

  async discover_keywords(args) {
    const res = await discoverKeywords(args.seeds, {
      country: String(args.country || 'US').toUpperCase(),
      deep: !!args.deep,
    });
    const limit = Math.max(1, Math.min(500, Number(args.limit) || 100));
    return {
      queries_run: res.queriesRun,
      found: res.keywords.length,
      returned: Math.min(res.keywords.length, limit),
      keywords: res.keywords.slice(0, limit),
      warning: res.failures
        ? `${res.failures} autocomplete request(s) failed (${res.sampleError}); results may be partial`
        : undefined,
    };
  },

  async add_keywords(args) {
    const domain = String(args.domain);
    const country = String(args.country || 'US').toUpperCase();
    const device = args.device || 'desktop';
    if (!/^[A-Z]{2}$/.test(country)) return { error: `country must be a 2-letter code, got "${country}"` };

    const existing = await listDomains();
    if (!existing.includes(domain)) await api('POST', '/api/domains', { domains: [domain] });

    const already = new Set(
      (existing.includes(domain) ? await getKeywords(domain) : [])
        .map((k) => `${k.keyword}|${k.device}|${k.country}`.toLowerCase()),
    );

    const payload = [];
    let skipped = 0;
    for (const kw of args.keywords) {
      const keyword = String(kw).trim();
      if (!keyword) continue;
      const key = `${keyword}|${device}|${country}`.toLowerCase();
      if (already.has(key)) { skipped++; continue; }
      already.add(key);
      payload.push({ keyword, device, country, domain, city: '', tags: args.tags || '' });
    }
    if (!payload.length) return { added: 0, skipped, note: 'All of those keywords are already tracked.' };

    let added = 0;
    for (const batch of chunk(payload, 50)) {
      const res = await api('POST', '/api/keywords', { keywords: batch });
      added += (res.keywords || []).length;
    }
    const settings = await getSettings();
    return {
      added,
      skipped,
      domain,
      warning: !settings.scraper_type || settings.scraper_type === 'none'
        ? 'No scraper is configured, so these will never get positions.' : undefined,
      note: 'A scrape was queued automatically; positions appear within a few minutes.',
    };
  },

  async refresh_rankings(args = {}) {
    const settings = await getSettings();
    if (!settings.scraper_type || settings.scraper_type === 'none') {
      return { error: 'No scraper configured; nothing to refresh.' };
    }
    const domains = args.domain ? [args.domain] : await listDomains();
    const queued = {};
    for (const d of domains) {
      const ids = (await getKeywords(d)).map((k) => k.ID);
      if (!ids.length) continue;
      await api('POST', `/api/refresh?id=${ids.join(',')}`);
      queued[d] = ids.length;
    }
    return { queued, note: 'Scraping runs in the background; re-check with get_rankings.' };
  },

  async get_status() {
    const settings = await getSettings();
    const domains = await listDomains();
    let total = 0;
    let ranked = 0;
    for (const d of domains) {
      const kws = await getKeywords(d);
      total += kws.length;
      ranked += kws.filter((k) => hasRank(k.position)).length;
    }
    const scraper = settings.scraper_type && settings.scraper_type !== 'none' ? settings.scraper_type : null;
    return {
      url: baseUrl(),
      version: settings.version || null,
      scraper: scraper,
      scraper_needs_api_key: scraper ? !['searxng', 'proxy'].includes(scraper) : null,
      domains: domains.length,
      keywords: total,
      ranking: ranked,
      failed_queue: settings.failed_queue?.length || 0,
      warning: scraper ? undefined : 'No scraper configured — rankings will stay empty.',
    };
  },
};

/* ------------------------------------------------------------- JSON-RPC plumbing */

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

const result = (id, value) => send({ jsonrpc: '2.0', id, result: value });
const rpcError = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

async function handleMessage(msg) {
  const { id, method, params } = msg;

  // Notifications have no id and expect no response.
  if (id === undefined || id === null) return;

  switch (method) {
    case 'initialize':
      return result(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });

    case 'ping':
      return result(id, {});

    case 'tools/list':
      return result(id, { tools: TOOLS });

    case 'tools/call': {
      const name = params?.name;
      const handler = HANDLERS[name];
      if (!handler) return rpcError(id, -32602, `Unknown tool: ${name}`);
      try {
        const value = await handler(params.arguments || {});
        return result(id, {
          content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
          isError: !!value?.error,
        });
      } catch (err) {
        // Report tool failures as content so the model can react, per MCP guidance.
        return result(id, {
          content: [{ type: 'text', text: JSON.stringify({ error: err.message }, null, 2) }],
          isError: true,
        });
      }
    }

    // Declared-but-empty capabilities keep permissive clients happy.
    case 'resources/list':
      return result(id, { resources: [] });
    case 'prompts/list':
      return result(id, { prompts: [] });

    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', async (data) => {
  buffer += data;
  let idx;
  while ((idx = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      rpcError(null, -32700, 'Parse error');
      continue;
    }
    try {
      await handleMessage(msg);
    } catch (err) {
      rpcError(msg?.id ?? null, -32603, err.message);
    }
  }
});

process.stdin.on('end', () => process.exit(0));

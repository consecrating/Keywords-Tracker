#!/usr/bin/env node
/**
 * serpbear.mjs — bulk keyword rank tracking for a self-hosted SerpBear instance.
 *
 * Zero runtime dependencies (Node 18+ built-in fetch). Config comes from ./.env.
 *
 * Run with --help for the full command list.
 */

import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import {
  ENV, api, baseUrl, ApiError, getSettings, listDomains, getKeywords, getKeywordFull,
  resolveDomains, chunk, historyPoints, hasRank,
  SCRAPER_IDS, KEYLESS_SCRAPERS, COMPUTED_SETTING_FIELDS,
} from './lib/api.mjs';
import { discoverKeywords } from './lib/discover.mjs';

/* ------------------------------------------------------------------- output */

const TTY = process.stdout.isTTY;
const C = TTY
  ? {
    dim: '\x1b[2m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m',
    cyan: '\x1b[36m', bold: '\x1b[1m', off: '\x1b[0m',
  }
  : { dim: '', red: '', green: '', yellow: '', cyan: '', bold: '', off: '' };

const log = (...a) => console.log(...a);
const warn = (m) => console.error(`${C.yellow}warning:${C.off} ${m}`);
const die = (m) => { console.error(`${C.red}error:${C.off} ${m}`); process.exit(1); };

function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const eq = key.indexOf('=');
      if (eq !== -1) { out.flags[key.slice(0, eq)] = key.slice(eq + 1); continue; }
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out.flags[key] = true;
      else { out.flags[key] = next; i++; }
    } else out._.push(a);
  }
  return out;
}

/** Render an aligned text table. */
function table(head, rows, { indent = '' } = {}) {
  if (!rows.length) return;
  const w = head.map((h, i) => Math.max(stripAnsi(h).length, ...rows.map((r) => stripAnsi(String(r[i] ?? '')).length)));
  const line = (cells) => indent + cells.map((c, i) => {
    const s = String(c ?? '');
    return s + ' '.repeat(Math.max(0, w[i] - stripAnsi(s).length));
  }).join('  ').trimEnd();
  log(C.dim + line(head) + C.off);
  for (const r of rows) log(line(r));
}

const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');

const csvEscape = (v) => {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

/* --------------------------------------------------------------- CSV parsing */

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') { inQuotes = true; continue; }
    if (ch === ',') { row.push(field); field = ''; continue; }
    if (ch === '\r') continue;
    if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const VALID_DEVICES = new Set(['desktop', 'mobile']);

function readKeywordFile(file, defaults) {
  if (!existsSync(file)) die(`file not found: ${file}`);
  const rows = parseCsv(readFileSync(file, 'utf8'));
  if (!rows.length) die(`${file} contains no rows`);

  const header = rows[0].map((h) => h.trim().toLowerCase());
  const hasHeader = header.includes('keyword');
  const bodyRows = hasHeader ? rows.slice(1) : rows;
  const items = [];
  const problems = [];

  bodyRows.forEach((cols, n) => {
    const lineNo = hasHeader ? n + 2 : n + 1;
    const get = (name) => {
      if (!hasHeader) return undefined;
      const i = header.indexOf(name);
      return i === -1 ? undefined : (cols[i] ?? '').trim();
    };

    const keyword = (hasHeader ? get('keyword') : cols[0] ?? '').trim();
    if (!keyword) return;

    const countryRaw = get('country') || defaults.country;
    const country = String(countryRaw).trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(country)) {
      problems.push(`line ${lineNo}: country "${countryRaw}" must be a 2-letter code (e.g. US, GB, IN)`);
      return;
    }

    const device = String(get('device') || defaults.device).trim().toLowerCase();
    if (!VALID_DEVICES.has(device)) {
      problems.push(`line ${lineNo}: device "${device}" must be desktop or mobile`);
      return;
    }

    const domain = (get('domain') || defaults.domain || '').trim();
    if (!domain) {
      problems.push(`line ${lineNo}: no domain — pass --domain or add a domain column`);
      return;
    }

    items.push({ keyword, device, country, domain, city: get('city') || '', tags: get('tags') || defaults.tags || '' });
  });

  return { items, problems };
}

/* ------------------------------------------------------------ configure/status */

async function cmdConfigure(flags) {
  const scraper = flags.scraper;
  if (!scraper) {
    die(`--scraper is required. Options: ${SCRAPER_IDS.join(', ')}\n`
      + '  searxng needs no API key and is the default for this repo:\n'
      + '    ./scripts/serpbear.mjs configure --scraper searxng');
  }
  if (!SCRAPER_IDS.includes(scraper)) die(`unknown scraper "${scraper}". Options: ${SCRAPER_IDS.join(', ')}`);

  const apiKey = flags['api-key'] ?? ENV.SCRAPER_API_KEY;
  if (!KEYLESS_SCRAPERS.has(scraper) && !apiKey) {
    die(`--api-key is required for "${scraper}" (or set SCRAPER_API_KEY in .env)\n`
      + '  To avoid API keys entirely, use: --scraper searxng');
  }

  const current = await getSettings();
  const next = { ...current };
  for (const f of COMPUTED_SETTING_FIELDS) delete next[f];

  next.scraper_type = scraper;
  // NOTE: upstream SerpBear misspells this field as "scaping_api" — must match.
  if (scraper === 'proxy') {
    if (!flags.proxy) die('--proxy is required when using --scraper proxy (e.g. "http://user:pass@ip:port")');
    next.proxy = String(flags.proxy);
  } else if (scraper === 'searxng') {
    next.scaping_api = '';
  } else {
    next.scaping_api = String(apiKey);
  }

  if (flags['retry-failed'] !== undefined) next.scrape_retry = flags['retry-failed'] !== 'false';
  if (flags.strategy) next.scrape_strategy = String(flags.strategy);

  await api('PUT', '/api/settings', { settings: next });

  const after = await getSettings();
  if (after.scraper_type !== scraper) {
    die(`settings did not persist (scraper_type is "${after.scraper_type}").\n`
      + `  If "${scraper}" is unknown to this build, rebuild the image:\n`
      + '    docker compose -f docker-compose.selfhosted.yml up -d --build');
  }

  log(`${C.green}✓${C.off} scraper set to ${C.bold}${scraper}${C.off}`);
  if (scraper === 'searxng') {
    const known = (after.available_scrapers || []).some((s) => s.value === 'searxng');
    if (!known) {
      warn('this SerpBear image does not list "searxng" as an available scraper.');
      warn('rebuild with: docker compose -f docker-compose.selfhosted.yml up -d --build');
    }
    log(`  no API key needed — queries go to ${ENV.SEARXNG_URL || 'http://searxng:8080'}`);
  } else if (scraper === 'proxy') {
    log(`  proxy list stored: ${after.proxy ? 'yes' : `${C.red}NO${C.off}`}`);
  } else {
    const keySaved = !!after.scaping_api;
    log(`  API key stored (encrypted): ${keySaved ? 'yes' : `${C.red}NO${C.off}`}`);
    if (!keySaved) warn('key did not save — rankings will fail. Check SECRET is set in .env.');
  }
  log('\nNext: ./scripts/serpbear.mjs import keywords.csv --domain example.com');
}

async function cmdStatus() {
  log(`${C.bold}SerpBear${C.off} at ${baseUrl()}`);
  const settings = await getSettings();
  const scraper = settings.scraper_type && settings.scraper_type !== 'none' ? settings.scraper_type : null;
  log(`  version   ${settings.version || 'unknown'}`);
  log(`  scraper   ${scraper ? `${C.green}${scraper}${C.off}` : `${C.red}not configured${C.off}`}`);
  if (scraper === 'searxng') {
    log(`  endpoint  ${ENV.SEARXNG_URL || 'http://searxng:8080'} ${C.dim}(no API key needed)${C.off}`);
  } else if (scraper === 'proxy') {
    log(`  proxies   ${settings.proxy ? 'configured' : `${C.red}missing${C.off}`}`);
  } else if (scraper) {
    log(`  api key   ${settings.scaping_api ? 'stored' : `${C.red}missing${C.off}`}`);
  }
  const failed = settings.failed_queue?.length || 0;
  if (failed) log(`  ${C.yellow}failed queue: ${failed}${C.off}`);

  const domains = await listDomains();
  if (!domains.length) { log('\n  no domains tracked yet'); return; }
  log(`\n  ${C.bold}domains${C.off}`);
  const rows = [];
  for (const d of domains) {
    const kws = await getKeywords(d);
    rows.push([d, kws.length, kws.filter((k) => hasRank(k.position)).length, kws.filter((k) => k.updating).length]);
  }
  table(['DOMAIN', 'KEYWORDS', 'RANKING', 'SCRAPING'], rows, { indent: '    ' });
  if (!scraper) {
    log(`\n  ${C.yellow}Rankings stay empty until a scraper is configured:${C.off}`);
    log('    ./scripts/serpbear.mjs configure --scraper searxng');
  }
}

/* ------------------------------------------------------------------- doctor */

async function cmdDoctor() {
  let problems = 0;
  const ok = (m) => log(`  ${C.green}✓${C.off} ${m}`);
  const bad = (m, fix) => { problems++; log(`  ${C.red}✗${C.off} ${m}`); if (fix) log(`      ${C.dim}fix: ${fix}${C.off}`); };
  const meh = (m, fix) => { log(`  ${C.yellow}!${C.off} ${m}`); if (fix) log(`      ${C.dim}${fix}${C.off}`); };

  log(`${C.bold}Environment${C.off}`);
  for (const key of ['USER_NAME', 'PASSWORD', 'SECRET']) {
    if (ENV[key]) ok(`${key} is set`);
    else bad(`${key} missing from .env`, './scripts/bootstrap.sh');
  }
  if (!ENV.APIKEY) meh('APIKEY not set (only needed for SerpBear\'s own REST API)', './scripts/bootstrap.sh');

  log(`\n${C.bold}SerpBear${C.off}`);
  let settings;
  try {
    settings = await getSettings();
    ok(`reachable at ${baseUrl()} and login works`);
    ok(`version ${settings.version || 'unknown'}`);
  } catch (err) {
    bad(`${err.message}`, 'docker compose -f docker-compose.selfhosted.yml up -d --build');
    log(`\n${C.red}${problems} problem(s) found.${C.off}`);
    process.exit(1);
  }

  const scraper = settings.scraper_type;
  if (!scraper || scraper === 'none') {
    bad('no scraper configured', './scripts/serpbear.mjs configure --scraper searxng');
  } else {
    ok(`scraper is "${scraper}"`);
    if (!KEYLESS_SCRAPERS.has(scraper) && !settings.scaping_api) {
      bad(`scraper "${scraper}" has no API key stored`, `./scripts/serpbear.mjs configure --scraper ${scraper} --api-key <KEY>`);
    }
    if (scraper === 'searxng') {
      const listed = (settings.available_scrapers || []).some((s) => s.value === 'searxng');
      if (listed) ok('this build includes the SearXNG scraper');
      else bad('this image lacks the SearXNG scraper', 'docker compose -f docker-compose.selfhosted.yml up -d --build');
    }
  }

  // SearXNG is on an internal Docker network, so this check only succeeds when
  // run from inside the compose network or with SEARXNG_URL pointed at a
  // reachable address.
  if (scraper === 'searxng') {
    log(`\n${C.bold}SearXNG${C.off}`);
    const url = (ENV.SEARXNG_URL || 'http://searxng:8080').replace(/\/+$/, '');
    const probe = `${url}/search?q=%21google+test&format=json`;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8000);
      const res = await fetch(probe, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
      clearTimeout(t);
      if (res.status === 403) {
        bad('SearXNG refused format=json (403)', 'ensure searxng/settings.yml has search.formats including "json", then restart searxng');
      } else if (!res.ok) {
        bad(`SearXNG returned HTTP ${res.status}`, 'docker compose -f docker-compose.selfhosted.yml logs searxng');
      } else {
        const body = await res.json().catch(() => null);
        if (body && Array.isArray(body.results)) {
          ok(`JSON API works (${body.results.length} results for a probe query)`);
          if (body.results.length === 0) {
            meh('probe returned 0 results — Google may be rate-limiting SearXNG',
              'retry later; sustained emptiness means Google is blocking the instance');
          }
        } else bad('SearXNG responded but without a results array', 'check searxng/settings.yml');
      }
    } catch (err) {
      meh(`could not reach ${url} from here (${err.name === 'AbortError' ? 'timeout' : err.message})`,
        'expected when running on the host: SearXNG is internal to the compose network. '
        + 'Verify inside instead: docker compose -f docker-compose.selfhosted.yml exec app wget -qO- '
        + '"http://searxng:8080/search?q=test&format=json"');
    }
  }

  log(`\n${C.bold}Tracking${C.off}`);
  const domains = await listDomains();
  if (!domains.length) {
    meh('no domains tracked yet', './scripts/serpbear.mjs import keywords.csv --domain example.com');
  } else {
    let total = 0;
    let ranked = 0;
    for (const d of domains) {
      const kws = await getKeywords(d);
      total += kws.length;
      ranked += kws.filter((k) => hasRank(k.position)).length;
    }
    ok(`${domains.length} domain(s), ${total} keyword(s), ${ranked} currently ranking`);
    if (total && !ranked) {
      meh('no keyword has a position yet',
        'if this persists after a refresh, the scraper is returning nothing — check logs');
    }
  }

  const failed = settings.failed_queue?.length || 0;
  if (failed) meh(`${failed} keyword(s) in the failed queue`, './scripts/serpbear.mjs refresh');

  log('');
  if (problems) { log(`${C.red}${problems} problem(s) found.${C.off}`); process.exit(1); }
  log(`${C.green}All checks passed.${C.off}`);
}

/* ------------------------------------------------------------------- import */

async function cmdImport(positional, flags) {
  const file = positional[0];
  if (!file) die('usage: serpbear.mjs import <keywords.csv> [--domain example.com]');

  const { items, problems } = readKeywordFile(file, {
    domain: flags.domain ? String(flags.domain) : '',
    country: flags.country ? String(flags.country) : 'US',
    device: flags.device ? String(flags.device) : 'desktop',
    tags: flags.tags ? String(flags.tags) : '',
  });

  if (problems.length) {
    for (const p of problems) warn(p);
    if (!flags.force) die(`${problems.length} row(s) invalid. Fix them, or re-run with --force to skip them.`);
  }
  if (!items.length) die('no valid keywords found');

  const domains = [...new Set(items.map((i) => i.domain))];

  // --dry-run must work with no backend, so you can validate a CSV before the
  // tracker exists. We still try to reach it (for accurate dedup counts) but
  // degrade gracefully when it's unreachable instead of erroring out.
  const isDryRun = !!flags['dry-run'];
  let backendReachable = true;
  let existingSet = new Set();
  const seen = new Map();

  try {
    const settings = await getSettings();
    if (!settings.scraper_type || settings.scraper_type === 'none') {
      warn('no SERP scraper is configured — keywords will be added but never ranked.');
      warn('run: ./scripts/serpbear.mjs configure --scraper searxng');
    }
    existingSet = new Set(await listDomains());
    for (const d of domains) {
      if (!existingSet.has(d)) { seen.set(d, new Set()); continue; }
      const kws = await getKeywords(d);
      seen.set(d, new Set(kws.map((k) => `${k.keyword}|${k.device}|${k.country}`.toLowerCase())));
    }
  } catch (err) {
    if (!isDryRun) throw err; // a real import needs the backend
    backendReachable = false;
    for (const d of domains) seen.set(d, new Set());
  }

  const fresh = [];
  let skipped = 0;
  for (const it of items) {
    const key = `${it.keyword}|${it.device}|${it.country}`.toLowerCase();
    if (seen.get(it.domain)?.has(key)) { skipped++; continue; }
    seen.get(it.domain)?.add(key);
    fresh.push(it);
  }

  log(`${C.bold}Import plan${C.off}`);
  log(`  file            ${file}`);
  log(`  domains         ${domains.join(', ')}`);
  log(`  parsed          ${items.length}`);
  log(`  already tracked ${backendReachable ? skipped : `${C.dim}unknown (backend offline)${C.off}`}`);
  log(`  to add          ${C.bold}${fresh.length}${C.off}`);

  if (isDryRun) {
    if (!backendReachable) {
      log(`\n${C.yellow}note:${C.off} backend offline, so dedup against already-tracked keywords was skipped.`);
    }
    log(`${C.dim}--dry-run: nothing was written.${C.off}`);
    for (const k of fresh.slice(0, 12)) {
      log(`  ${C.dim}+${C.off} ${k.keyword}  [${k.country}/${k.device}${k.city ? '/' + k.city : ''}]  ${k.domain}`);
    }
    if (fresh.length > 12) log(`  ${C.dim}… and ${fresh.length - 12} more${C.off}`);
    return;
  }
  if (!fresh.length) { log('\nNothing to add.'); return; }

  for (const d of domains) {
    if (!existingSet.has(d)) {
      await api('POST', '/api/domains', { domains: [d] });
      log(`  ${C.green}+${C.off} created domain ${d}`);
    }
  }

  const batches = chunk(fresh, Number(flags.batch) || 50);
  let added = 0;
  for (let i = 0; i < batches.length; i++) {
    const res = await api('POST', '/api/keywords', { keywords: batches[i] });
    added += (res.keywords || []).length;
    log(`  batch ${i + 1}/${batches.length}: +${(res.keywords || []).length} (total ${added})`);
  }

  log(`\n${C.green}✓${C.off} added ${C.bold}${added}${C.off} keywords`);
  log(`SerpBear queues a scrape automatically. Check with:\n  ./scripts/serpbear.mjs report --domain ${domains[0]}`);
}

/* ----------------------------------------------------------------- discover */

async function cmdDiscover(positional, flags) {
  const seeds = positional.length ? positional : (flags.seed ? [String(flags.seed)] : []);
  if (!seeds.length) {
    die('usage: serpbear.mjs discover "<seed keyword>" [more seeds...] [--deep] [--out file.csv]');
  }

  const country = String(flags.country || 'US').toUpperCase();
  const deep = !!flags.deep;

  log(`${C.bold}Discovering keywords${C.off} ${C.dim}(Google autocomplete, no API key)${C.off}`);
  log(`  seeds    ${seeds.join(', ')}`);
  log(`  country  ${country}`);
  log(`  mode     ${deep ? 'deep (a-z + 0-9 expansions)' : 'standard (intent prefixes)'}`);
  process.stderr.write('  working  ');

  const res = await discoverKeywords(seeds, {
    country,
    deep,
    concurrency: Number(flags.concurrency) || 5,
    onProgress: ({ done, total }) => {
      if (TTY) process.stderr.write(`\r  working  ${done}/${total} queries`);
    },
  });
  if (TTY) process.stderr.write('\n');

  log(`\n  ${res.queriesRun} queries -> ${C.bold}${res.keywords.length}${C.off} unique keywords`);
  if (res.failures) {
    warn(`${res.failures} query/queries failed (${res.sampleError}) — Google may be rate-limiting; results may be partial`);
  }
  if (!res.keywords.length) { log('\nNo suggestions returned.'); return; }

  const limit = Number(flags.limit) || res.keywords.length;
  const chosen = res.keywords.slice(0, limit);

  const outFile = flags.out ? String(flags.out) : null;
  if (outFile) {
    const device = String(flags.device || 'desktop').toLowerCase();
    const lines = ['keyword,country,device,city,tags'];
    for (const k of chosen) lines.push([k, country, device, '', flags.tags || 'discovered'].map(csvEscape).join(','));
    writeFileSync(outFile, `${lines.join('\n')}\n`);
    log(`\n${C.green}✓${C.off} wrote ${chosen.length} keywords to ${C.bold}${outFile}${C.off}`);
    log('Review it, then import:');
    log(`  ./scripts/serpbear.mjs import ${outFile} --domain example.com`);
  } else {
    log('');
    for (const k of chosen.slice(0, 40)) log(`  ${k}`);
    if (chosen.length > 40) log(`  ${C.dim}… and ${chosen.length - 40} more${C.off}`);
    log(`\n${C.dim}Tip: add --out keywords.csv to save these in import-ready form.${C.off}`);
  }
}

/* ------------------------------------------------------------------- report */

const fmtPosition = (k) => {
  if (k.updating) return `${C.dim}scraping…${C.off}`;
  return hasRank(k.position) ? String(k.position) : '—';
};

async function collect(domainFlag) {
  const domains = await resolveDomains(domainFlag);
  if (!domains.length) throw new ApiError('no domains tracked yet — run: serpbear.mjs import <csv> --domain <domain>');
  const all = [];
  for (const d of domains) {
    for (const k of await getKeywords(d)) all.push({ ...k, domain: d });
  }
  return { domains, all };
}

async function cmdReport(flags) {
  const { domains, all } = await collect(flags.domain);

  if (flags.json) { log(JSON.stringify(all, null, 2)); return; }
  if (flags.csv) {
    log('domain,keyword,country,device,city,position,url,last_updated');
    for (const k of all) {
      log([k.domain, k.keyword, k.country, k.device, k.city || '',
        hasRank(k.position) ? k.position : '', k.url || '', k.lastUpdated || ''].map(csvEscape).join(','));
    }
    return;
  }
  if (!all.length) { log('No keywords tracked yet.'); return; }

  const top = Number(flags.top) || 0;
  for (const d of domains) {
    let forDomain = all.filter((k) => k.domain === d);
    if (!forDomain.length) continue;
    if (flags.ranking) forDomain = forDomain.filter((k) => hasRank(k.position));
    if (top) forDomain = forDomain.filter((k) => hasRank(k.position) && k.position <= top);
    forDomain.sort((a, b) => {
      const ap = hasRank(a.position) ? a.position : 1e9;
      const bp = hasRank(b.position) ? b.position : 1e9;
      return ap - bp || a.keyword.localeCompare(b.keyword);
    });

    const ranked = all.filter((k) => k.domain === d && hasRank(k.position));
    const avg = ranked.length ? (ranked.reduce((s, k) => s + k.position, 0) / ranked.length).toFixed(1) : '—';
    log(`\n${C.bold}${d}${C.off}  ${C.dim}${all.filter((k) => k.domain === d).length} keywords, `
      + `${ranked.length} ranking, avg position ${avg}${C.off}`);
    table(['KEYWORD', 'GEO/DEVICE', 'POS', 'RANKING URL'], forDomain.map((k) => [
      k.keyword, `${k.country}/${k.device}`, fmtPosition(k), (k.url || '').replace(/^https?:\/\//, '').slice(0, 44),
    ]));
  }

  const pending = all.filter((k) => k.updating).length;
  if (pending) log(`\n${C.dim}${pending} keyword(s) still scraping — re-run in a minute.${C.off}`);
  const unranked = all.filter((k) => !k.updating && !hasRank(k.position)).length;
  if (unranked && !flags.ranking && !top) log(`${C.dim}${unranked} keyword(s) not in the results ("—").${C.off}`);
}

/* ------------------------------------------------------------------ changes */

async function cmdChanges(flags) {
  const days = Number(flags.days) || 7;
  const { domains, all } = await collect(flags.domain);
  if (!all.length) { log('No keywords tracked yet.'); return; }

  const cutoff = Date.now() - days * 86400_000;
  const rows = [];

  for (const k of all) {
    // The plural endpoint trims history to 7 days; fetch the full series when we
    // need a longer window.
    let history = k.history;
    if (days > 7) {
      const full = await getKeywordFull(k.ID);
      if (full?.history) history = full.history;
    }
    const points = historyPoints(history);
    if (!points.length) continue;

    const latest = points.at(-1);
    const baseline = points.filter((p) => p.ts <= cutoff).at(-1) ?? points[0];
    if (!baseline || baseline.date === latest.date) continue;

    const from = baseline.position;
    const to = latest.position;
    let delta = null;
    let kind;
    if (!hasRank(from) && hasRank(to)) kind = 'new';
    else if (hasRank(from) && !hasRank(to)) kind = 'lost';
    else if (hasRank(from) && hasRank(to)) {
      delta = from - to; // positive = moved up (smaller number is better)
      if (delta > 0) kind = 'up';
      else if (delta < 0) kind = 'down';
      else kind = 'flat';
    } else kind = 'flat';

    rows.push({ ...k, from, to, delta, kind });
  }

  if (flags.csv) {
    log('domain,keyword,country,device,from_position,to_position,change,status');
    for (const r of rows) {
      log([r.domain, r.keyword, r.country, r.device,
        hasRank(r.from) ? r.from : '', hasRank(r.to) ? r.to : '',
        r.delta ?? '', r.kind].map(csvEscape).join(','));
    }
    return;
  }
  if (flags.json) { log(JSON.stringify(rows, null, 2)); return; }

  if (!rows.length) {
    log(`No position history spanning ${days} day(s) yet.`);
    log(`${C.dim}SerpBear records one data point per scrape, so changes appear after a couple of runs.${C.off}`);
    return;
  }

  const arrow = (r) => {
    if (r.kind === 'up') return `${C.green}▲ ${r.delta}${C.off}`;
    if (r.kind === 'down') return `${C.red}▼ ${Math.abs(r.delta)}${C.off}`;
    if (r.kind === 'new') return `${C.cyan}new${C.off}`;
    if (r.kind === 'lost') return `${C.red}lost${C.off}`;
    return `${C.dim}—${C.off}`;
  };
  const posOf = (v) => (hasRank(v) ? String(v) : '—');

  for (const d of domains) {
    const forDomain = rows.filter((r) => r.domain === d);
    if (!forDomain.length) continue;
    const rank = { up: 0, new: 1, down: 2, lost: 3, flat: 4 };
    forDomain.sort((a, b) => rank[a.kind] - rank[b.kind] || Math.abs(b.delta ?? 0) - Math.abs(a.delta ?? 0));

    const up = forDomain.filter((r) => r.kind === 'up').length;
    const down = forDomain.filter((r) => r.kind === 'down').length;
    log(`\n${C.bold}${d}${C.off}  ${C.dim}last ${days} day(s): ${C.green}${up} up${C.off}${C.dim}, `
      + `${C.red}${down} down${C.off}${C.dim}${C.off}`);
    table(['KEYWORD', 'GEO/DEVICE', 'WAS', 'NOW', 'CHANGE'], forDomain.map((r) => [
      r.keyword, `${r.country}/${r.device}`, posOf(r.from), posOf(r.to), arrow(r),
    ]));
  }
}

/* ------------------------------------------------------------------ compare */

async function cmdCompare(flags) {
  const domainList = flags.domains ? String(flags.domains).split(',').map((s) => s.trim()).filter(Boolean) : null;
  if (!domainList || domainList.length < 2) {
    die('usage: serpbear.mjs compare --domains you.com,rival.com[,rival2.com]\n'
      + '  Compares positions for keywords tracked on more than one of the domains.');
  }
  const domains = await resolveDomains(domainList.join(','));

  const byDomain = new Map();
  for (const d of domains) byDomain.set(d, await getKeywords(d));

  // Key on keyword+country+device so we compare like with like.
  const index = new Map();
  for (const [d, kws] of byDomain) {
    for (const k of kws) {
      const key = `${k.keyword.toLowerCase()}|${k.country}|${k.device}`;
      if (!index.has(key)) index.set(key, { keyword: k.keyword, country: k.country, device: k.device, pos: {} });
      index.get(key).pos[d] = hasRank(k.position) ? k.position : null;
    }
  }

  let entries = [...index.values()];
  if (!flags.all) entries = entries.filter((e) => Object.keys(e.pos).length > 1);
  if (!entries.length) {
    die('no keywords are tracked on more than one of those domains.\n'
      + '  Import the same keywords for each domain first, or pass --all to list everything.');
  }

  const best = (e) => {
    const vals = domains.map((d) => e.pos[d]).filter((v) => v !== null && v !== undefined);
    return vals.length ? Math.min(...vals) : 1e9;
  };
  entries.sort((a, b) => best(a) - best(b) || a.keyword.localeCompare(b.keyword));

  if (flags.csv) {
    log(['keyword', 'country', 'device', ...domains, 'winner'].map(csvEscape).join(','));
    for (const e of entries) {
      const winner = domains.reduce((w, d) => {
        const v = e.pos[d];
        if (v === null || v === undefined) return w;
        return (w === null || v < e.pos[w]) ? d : w;
      }, null);
      log([e.keyword, e.country, e.device, ...domains.map((d) => (hasRank(e.pos[d]) ? e.pos[d] : '')), winner || ''].map(csvEscape).join(','));
    }
    return;
  }
  if (flags.json) { log(JSON.stringify(entries, null, 2)); return; }

  log(`${C.bold}Head-to-head${C.off}  ${C.dim}${entries.length} shared keyword(s)${C.off}`);
  const rows = entries.map((e) => {
    const winner = domains.reduce((w, d) => {
      const v = e.pos[d];
      if (v === null || v === undefined) return w;
      return (w === null || v < e.pos[w]) ? d : w;
    }, null);
    return [
      e.keyword,
      `${e.country}/${e.device}`,
      ...domains.map((d) => {
        const v = e.pos[d];
        if (v === null || v === undefined) return `${C.dim}·${C.off}`;
        return d === winner ? `${C.green}${v}${C.off}` : String(v);
      }),
    ];
  });
  table(['KEYWORD', 'GEO/DEVICE', ...domains.map((d) => d.slice(0, 20).toUpperCase())], rows);

  log('');
  for (const d of domains) {
    const wins = entries.filter((e) => {
      const v = e.pos[d];
      if (v === null || v === undefined) return false;
      return domains.every((o) => o === d || !hasRank(e.pos[o]) || e.pos[o] > v);
    }).length;
    const tracked = entries.filter((e) => hasRank(e.pos[d])).length;
    log(`  ${d.padEnd(28)} ranks for ${tracked}, best on ${C.bold}${wins}${C.off}`);
  }
  log(`\n${C.dim}·  = not tracked for that domain${C.off}`);
}

/* ------------------------------------------------------------------- export */

async function cmdExport(flags) {
  const { domains, all } = await collect(flags.domain);
  const out = flags.out ? String(flags.out) : null;
  const when = new Date().toISOString().slice(0, 16).replace('T', ' ');

  const lines = [`# Keyword Ranking Report`, '', `Generated ${when} UTC`, ''];
  for (const d of domains) {
    const kws = all.filter((k) => k.domain === d);
    if (!kws.length) continue;
    const ranked = kws.filter((k) => hasRank(k.position));
    const avg = ranked.length ? (ranked.reduce((s, k) => s + k.position, 0) / ranked.length).toFixed(1) : '—';
    const top3 = ranked.filter((k) => k.position <= 3).length;
    const top10 = ranked.filter((k) => k.position <= 10).length;

    lines.push(`## ${d}`, '');
    lines.push(`- Keywords tracked: **${kws.length}**`);
    lines.push(`- Ranking: **${ranked.length}**`);
    lines.push(`- Top 3: **${top3}**  |  Top 10: **${top10}**`);
    lines.push(`- Average position: **${avg}**`, '');
    lines.push('| Keyword | Geo/Device | Position | URL |');
    lines.push('|---|---|---|---|');
    const sorted = [...kws].sort((a, b) => {
      const ap = hasRank(a.position) ? a.position : 1e9;
      const bp = hasRank(b.position) ? b.position : 1e9;
      return ap - bp || a.keyword.localeCompare(b.keyword);
    });
    for (const k of sorted) {
      const pos = hasRank(k.position) ? k.position : '—';
      const url = k.url ? k.url.replace(/^https?:\/\//, '') : '';
      lines.push(`| ${k.keyword} | ${k.country}/${k.device} | ${pos} | ${url} |`);
    }
    lines.push('');
  }

  const md = lines.join('\n');
  if (out) {
    writeFileSync(out, md);
    log(`${C.green}✓${C.off} wrote ${out}`);
  } else log(md);
}

/* ---------------------------------------------------------- refresh / delete */

async function cmdRefresh(flags) {
  const domains = await resolveDomains(flags.domain);
  if (!domains.length) die('no domains tracked yet');

  const settings = await getSettings();
  if (!settings.scraper_type || settings.scraper_type === 'none') {
    die('no scraper configured — run: serpbear.mjs configure --scraper searxng');
  }

  for (const d of domains) {
    const ids = (await getKeywords(d)).map((k) => k.ID);
    if (!ids.length) { log(`  ${d}: no keywords`); continue; }
    await api('POST', `/api/refresh?id=${ids.join(',')}`);
    log(`  ${C.green}✓${C.off} ${d}: queued ${ids.length} keyword(s)`);
  }
  log('\nScraping runs in the background. Check with: serpbear.mjs report');
}

async function cmdDelete(flags) {
  const domain = flags.domain ? String(flags.domain) : null;
  if (!domain) die('usage: serpbear.mjs delete --domain example.com [--match "text"] [--yes]');
  await resolveDomains(domain);

  let kws = await getKeywords(domain);
  if (flags.match) {
    const needle = String(flags.match).toLowerCase();
    kws = kws.filter((k) => k.keyword.toLowerCase().includes(needle));
  }
  if (!kws.length) { log('Nothing matches.'); return; }

  log(`${C.bold}Would delete ${kws.length} keyword(s) from ${domain}${C.off}`);
  for (const k of kws.slice(0, 15)) log(`  - ${k.keyword} [${k.country}/${k.device}]`);
  if (kws.length > 15) log(`  ${C.dim}… and ${kws.length - 15} more${C.off}`);

  if (!flags.yes) { log(`\n${C.yellow}Dry run.${C.off} Re-run with --yes to actually delete.`); return; }

  for (const batch of chunk(kws.map((k) => k.ID), 50)) {
    await api('DELETE', `/api/keywords?id=${batch.join(',')}`);
  }
  log(`\n${C.green}✓${C.off} deleted ${kws.length} keyword(s)`);
}

/* --------------------------------------------------------------------- main */

const HELP = `${C.bold}serpbear.mjs${C.off} — self-hosted Google rank tracking

USAGE
  ./scripts/serpbear.mjs <command> [options]

SETUP
  doctor                       Diagnose the whole stack and suggest fixes
  status                       Connection, scraper config, keyword counts
  configure --scraper searxng  Use the free self-hosted scraper (no API key)
  configure --scraper serper --api-key <key>
                               Use a paid provider instead

KEYWORDS
  discover "<seed>" [...]      Expand seeds into keyword ideas via Google
                               autocomplete (free, no API key)
      --deep                   Also try a-z and 0-9 expansions (many more ideas)
      --out keywords.csv       Save import-ready CSV
      --country US  --limit N  --device desktop|mobile
  import <file.csv> [--domain d]
                               Bulk-add keywords; creates the domain if needed
      --dry-run --force --batch 50
      --country US --device desktop --tags "a,b"
  delete --domain d [--match "text"] [--yes]
                               Remove keywords (dry run unless --yes)

RESULTS
  report [--domain d]          Current rankings
      --ranking                Only keywords that rank
      --top 10                 Only positions 1..10
      --csv | --json
  changes [--domain d]         Movement vs N days ago (gainers/losers)
      --days 7  --csv | --json
  compare --domains you.com,rival.com
                               Head-to-head positions on shared keywords
      --all  --csv | --json
  export [--domain d] [--out report.md]
                               Markdown report with summary stats
  refresh [--domain d]         Queue an immediate re-check

CSV FORMAT (header required; only "keyword" is mandatory)
  keyword,country,device,city,tags
  best running shoes,US,desktop,,footwear
  running shoes,GB,mobile,London,footwear

  country must be an uppercase 2-letter code; device is desktop or mobile.
  An optional "domain" column lets one file cover several sites.

CONFIG
  Reads .env for USER_NAME, PASSWORD, PORT, SEARXNG_URL.
  Override the target with SERPBEAR_URL=https://serpbear.example.com
`;

async function main() {
  const { _: positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional.shift();
  if (!cmd || flags.help || cmd === 'help') { log(HELP); return; }

  const commands = {
    doctor: () => cmdDoctor(),
    status: () => cmdStatus(),
    configure: () => cmdConfigure(flags),
    discover: () => cmdDiscover(positional, flags),
    import: () => cmdImport(positional, flags),
    delete: () => cmdDelete(flags),
    report: () => cmdReport(flags),
    changes: () => cmdChanges(flags),
    compare: () => cmdCompare(flags),
    export: () => cmdExport(flags),
    refresh: () => cmdRefresh(flags),
  };

  const fn = commands[cmd];
  if (!fn) die(`unknown command "${cmd}". Run with --help.`);

  try {
    await fn();
  } catch (err) {
    die(err instanceof ApiError ? err.message : (err.stack || err.message));
  }
}

main();

/**
 * Shared SerpBear client used by scripts/serpbear.mjs and scripts/mcp-server.mjs.
 *
 * Auth note: SerpBear's APIKEY only authorises a handful of read routes. Adding
 * domains/keywords and writing settings are not among them, so this client logs
 * in with USER_NAME/PASSWORD and reuses the session cookie.
 */

import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function loadEnv() {
  const envPath = join(REPO_ROOT, '.env');
  const env = {};
  if (existsSync(envPath)) {
    for (const rawLine of readFileSync(envPath, 'utf8').split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if (val.length > 1 && ((val[0] === '"' && val.at(-1) === '"') || (val[0] === "'" && val.at(-1) === "'"))) {
        val = val.slice(1, -1);
      }
      env[key] = val;
    }
  }
  return { ...env, ...process.env };
}

export const ENV = loadEnv();

export function baseUrl() {
  const explicit = ENV.SERPBEAR_URL;
  if (explicit) return explicit.replace(/\/$/, '');
  return `http://localhost:${ENV.PORT || '3000'}`;
}

export class ApiError extends Error {}

let COOKIE = null;

export async function login() {
  if (COOKIE) return COOKIE;
  const username = ENV.USER_NAME;
  const password = ENV.PASSWORD;
  if (!username || !password) {
    throw new ApiError('USER_NAME / PASSWORD missing from .env — run ./scripts/bootstrap.sh first');
  }

  let res;
  try {
    res = await fetch(`${baseUrl()}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
  } catch (err) {
    throw new ApiError(`cannot reach SerpBear at ${baseUrl()} — is it running? (${err.message})`);
  }

  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success !== true) {
    throw new ApiError(`login failed (HTTP ${res.status}): ${body.error || 'check USER_NAME/PASSWORD in .env'}`);
  }

  const setCookie = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie')].filter(Boolean);
  const token = setCookie.map((c) => c.split(';')[0]).join('; ');
  if (!token) throw new ApiError('login succeeded but no session cookie was returned');
  COOKIE = token;
  return COOKIE;
}

export async function api(method, path, body) {
  const cookie = await login();
  const res = await fetch(`${baseUrl()}${path}`, {
    method,
    headers: { cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  if (!res.ok) throw new ApiError(`${method} ${path} -> HTTP ${res.status}: ${json.error || text.slice(0, 200)}`);
  if (json && json.error) throw new ApiError(`${method} ${path}: ${json.error}`);
  return json;
}

/* ------------------------------------------------------------- domain helpers */

export const COMPUTED_SETTING_FIELDS = [
  'available_scrapers', 'failed_queue', 'version', 'search_console_integrated',
];

export const SCRAPER_IDS = [
  'searxng',
  'serper', 'serpapi', 'searchapi', 'valueserp', 'hasdata',
  'serply', 'spaceSerp', 'scrapingant', 'scrapingrobot', 'crazyserp', 'proxy',
];

export const KEYLESS_SCRAPERS = new Set(['searxng', 'proxy']);

export async function getSettings() {
  const { settings } = await api('GET', '/api/settings');
  return settings || {};
}

export async function listDomains() {
  const { domains } = await api('GET', '/api/domains');
  return (domains || []).map((d) => d.domain);
}

export async function getKeywords(domain) {
  const { keywords } = await api('GET', `/api/keywords?domain=${encodeURIComponent(domain)}`);
  return keywords || [];
}

/**
 * Full history for one keyword. The plural /api/keywords endpoint trims history
 * to the last 7 days; the singular endpoint returns all of it.
 */
export async function getKeywordFull(id) {
  const { keyword } = await api('GET', `/api/keyword?id=${encodeURIComponent(id)}`);
  return keyword || null;
}

export async function resolveDomains(requested) {
  const all = await listDomains();
  if (!requested) return all;
  const wanted = String(requested).split(',').map((s) => s.trim()).filter(Boolean);
  const missing = wanted.filter((w) => !all.includes(w));
  if (missing.length) {
    throw new ApiError(`domain(s) not tracked: ${missing.join(', ')}\n  tracked: ${all.join(', ') || '(none)'}`);
  }
  return wanted;
}

export function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * Turn a keyword's history object ({ "2026-08-01": 12, ... }) into a sorted array.
 */
export function historyPoints(history) {
  if (!history || typeof history !== 'object') return [];
  return Object.entries(history)
    .map(([date, position]) => ({ date, ts: new Date(date).getTime(), position: Number(position) }))
    .filter((p) => Number.isFinite(p.ts))
    .sort((a, b) => a.ts - b.ts);
}

/** Position 0 / missing means "not found in results" — treat as no rank. */
export const hasRank = (p) => Number.isFinite(p) && p > 0;

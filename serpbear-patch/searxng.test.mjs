/**
 * Tests for the SearXNG scraper adapter.
 *
 * The adapter is TypeScript compiled inside the Docker build, so this test
 * transpiles it first (types are erased; no typechecking needed here):
 *
 *   npx --yes esbuild serpbear-patch/searxng.ts \
 *       --format=esm --platform=node --outfile=/tmp/searxng.build.mjs
 *   node serpbear-patch/searxng.test.mjs
 */
import assert from 'node:assert/strict';

process.env.SEARXNG_URL = 'http://searxng:8080/';
const { default: searxng } = await import('/tmp/searxng.build.mjs');

const countries = { US: ['United States', 'Washington', 'en', 1], DE: ['Germany', 'Berlin', 'de', 2] };

/* ---------- scrapeURL ---------- */
const url = searxng.scrapeURL(
  { keyword: 'best running shoes', country: 'US', device: 'desktop' },
  {}, countries, { page: 2, start: 10, num: 10 },
);
assert.ok(url.startsWith('http://searxng:8080/search?'), 'base URL, trailing slash trimmed');
const q = new URL(url).searchParams;
assert.equal(q.get('q'), '!google best running shoes', 'uses the !google bang to pin to Google only');
assert.equal(q.get('format'), 'json', 'requests JSON');
assert.equal(q.get('language'), 'en', 'language derived from country data');
assert.equal(q.get('pageno'), '2', 'pagination passed through');

const de = new URL(searxng.scrapeURL({ keyword: 'laufschuhe', country: 'DE' }, {}, countries, null));
assert.equal(de.searchParams.get('language'), 'de', 'per-country language');
assert.equal(de.searchParams.get('pageno'), '1', 'defaults to page 1');

/* ---------- serpExtractor reorders by engine-reported position ----------
 * SearXNG re-ranks merged results by its own score, so array order is NOT
 * Google's order. positions[] carries the true rank. Getting this wrong would
 * silently report incorrect positions, so it is the key assertion here. */
const scrambled = [
  { url: 'https://c.com', title: 'C', positions: [3] },
  { url: 'https://a.com', title: 'A', positions: [1] },
  { url: 'https://b.com', title: 'B', positions: [2] },
];
const out = searxng.serpExtractor(scrambled);
assert.deepEqual(out.map((r) => r.url), ['https://a.com', 'https://b.com', 'https://c.com'], 'sorted by Google rank');
assert.deepEqual(out.map((r) => r.position), [1, 2, 3], 'renumbered 1..n');

/* ---------- accepts a stringified payload ---------- */
assert.deepEqual(
  searxng.serpExtractor(JSON.stringify(scrambled)).map((r) => r.url),
  out.map((r) => r.url),
  'handles a JSON string as well as an array',
);

/* ---------- fallback when positions are absent ---------- */
assert.deepEqual(
  searxng.serpExtractor([{ url: 'https://x.com', title: 'X' }, { url: 'https://y.com', title: 'Y' }]).map((r) => r.url),
  ['https://x.com', 'https://y.com'],
  'falls back to array order',
);

/* ---------- skips malformed entries ---------- */
const cleaned = searxng.serpExtractor([
  { url: 'https://ok.com', title: 'OK', positions: [1] },
  { url: 'https://no-title.com', positions: [2] },
  { title: 'no url', positions: [3] },
  { url: 'https://ok2.com', title: 'OK2', positions: [4] },
]);
assert.deepEqual(cleaned.map((r) => r.url), ['https://ok.com', 'https://ok2.com'], 'drops entries missing url/title');
assert.deepEqual(cleaned.map((r) => r.position), [1, 2], 'renumbers contiguously after dropping');

/* ---------- degenerate input ---------- */
assert.deepEqual(searxng.serpExtractor([]), [], 'empty results');
assert.deepEqual(searxng.serpExtractor({ not: 'an array' }), [], 'non-array input is safe');

/* ---------- metadata SerpBear relies on ---------- */
assert.equal(searxng.id, 'searxng');
assert.equal(searxng.resultObjectKey, 'results', 'must match SearXNG\'s {"results":[...]}');
assert.equal(searxng.headers().Accept, 'application/json');

console.log('All SearXNG adapter assertions passed.');

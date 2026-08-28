/**
 * Keyword expansion with no API key.
 *
 * Uses Google's public autocomplete endpoint — the same one that powers the
 * search box dropdown. It needs no key and no account. It is an undocumented
 * endpoint rather than a supported API, so treat it as best-effort: it can rate
 * limit, and the shape could change without notice.
 *
 * Expansion strategy (the standard "alphabet soup" technique):
 *   1. the seed itself
 *   2. seed + each letter a-z          -> "running shoes a", "running shoes b" ...
 *   3. question / intent prefixes      -> "best running shoes", "how running shoes"
 *   4. seed + each digit 0-9           -> catches "top 10", years, sizes
 * Each query returns up to ~10 suggestions, so one seed yields a few hundred
 * candidates before dedup.
 */

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz'.split('');
const DIGITS = '0123456789'.split('');
const PREFIXES = [
  'best', 'top', 'cheap', 'affordable', 'buy', 'how to', 'what is', 'why',
  'where to', 'when to', 'which', 'vs', 'alternative to', 'review of', 'is',
];

const AUTOCOMPLETE = 'https://suggestqueries.google.com/complete/search';

/** One autocomplete call. Returns [] on any failure rather than throwing. */
async function suggest(query, { country = 'US', language = 'en', timeoutMs = 5000 } = {}) {
  const params = new URLSearchParams({
    client: 'firefox', // returns clean JSON: [query, [suggestions]]
    hl: language,
    gl: country.toLowerCase(),
    q: query,
  });

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${AUTOCOMPLETE}?${params}`, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; keywords-tracker)' },
    });
    if (!res.ok) return { suggestions: [], error: `HTTP ${res.status}` };
    const data = await res.json();
    const list = Array.isArray(data) && Array.isArray(data[1]) ? data[1] : [];
    return { suggestions: list.filter((s) => typeof s === 'string') };
  } catch (err) {
    return { suggestions: [], error: err.name === 'AbortError' ? 'timeout' : err.message };
  } finally {
    clearTimeout(timer);
  }
}

/** Run tasks with bounded concurrency so we don't hammer the endpoint. */
async function mapLimit(items, limit, fn) {
  const results = [];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Expand one or more seeds into a deduplicated keyword list.
 *
 * @param {string[]} seeds
 * @param {object}   opts
 * @param {string}   opts.country      2-letter code, default US
 * @param {string}   opts.language     default en
 * @param {boolean}  opts.deep         include a-z and 0-9 expansions
 * @param {number}   opts.concurrency  parallel requests, default 5
 * @param {number}   opts.delayMs      pause between batches, default 120
 * @param {function} opts.onProgress   ({done,total}) => void
 */
export async function discoverKeywords(seeds, opts = {}) {
  const {
    country = 'US', language = 'en', deep = false,
    concurrency = 5, delayMs = 120, onProgress,
  } = opts;

  const queries = [];
  for (const seed of seeds) {
    const s = seed.trim();
    if (!s) continue;
    queries.push(s);
    for (const p of PREFIXES) queries.push(`${p} ${s}`);
    if (deep) {
      for (const l of ALPHABET) queries.push(`${s} ${l}`);
      for (const d of DIGITS) queries.push(`${s} ${d}`);
    }
  }

  const found = new Map(); // lowercased keyword -> original casing
  let done = 0;
  const errors = [];

  for (const batch of chunkArray(queries, concurrency)) {
    /* eslint-disable no-await-in-loop */
    const batchResults = await mapLimit(batch, concurrency, (q) => suggest(q, { country, language }));
    for (const r of batchResults) {
      if (r.error) errors.push(r.error);
      for (const s of r.suggestions) {
        const key = s.trim().toLowerCase();
        if (key && !found.has(key)) found.set(key, s.trim());
      }
    }
    done += batch.length;
    onProgress?.({ done, total: queries.length });
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    /* eslint-enable no-await-in-loop */
  }

  // Drop the seeds themselves from the suggestion list; they are already tracked.
  const seedSet = new Set(seeds.map((s) => s.trim().toLowerCase()));
  const keywords = [...found.entries()]
    .filter(([k]) => !seedSet.has(k))
    .map(([, original]) => original)
    .sort((a, b) => a.localeCompare(b));

  return {
    keywords,
    queriesRun: queries.length,
    failures: errors.length,
    // Surfaced so the caller can warn about rate limiting rather than silently
    // returning a short list.
    sampleError: errors[0],
  };
}

function chunkArray(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

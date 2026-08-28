/**
 * Registers the SearXNG scraper in SerpBear's scrapers/index.ts at image-build time.
 *
 * Runs inside the Docker build against a fresh upstream checkout. It is
 * idempotent, and it exits non-zero if registration cannot be verified so a
 * broken patch fails the build instead of silently shipping an image whose
 * scraper list is missing SearXNG.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const INDEX = 'scrapers/index.ts';
const SERVICE = 'scrapers/services/searxng.ts';

const fail = (msg) => { console.error(`[patch] FAILED: ${msg}`); process.exit(1); };

if (!existsSync(INDEX)) fail(`${INDEX} not found — upstream layout changed?`);
if (!existsSync(SERVICE)) fail(`${SERVICE} not found — the scraper was not copied in`);

let src = readFileSync(INDEX, 'utf8');

if (src.includes("./services/searxng")) {
  console.log('[patch] searxng already registered, nothing to do');
} else {
  // 1. Add the import after the first existing import line.
  const importMatch = src.match(/^import .+;$/m);
  if (!importMatch) fail('no import statement found in scrapers/index.ts');
  src = src.replace(importMatch[0], `${importMatch[0]}\nimport searxng from './services/searxng';`);

  // 2. Add it as the first entry of the default-exported array.
  const arrayMatch = src.match(/export default \[\s*\n/);
  if (!arrayMatch) fail('could not find "export default [" array in scrapers/index.ts');
  src = src.replace(arrayMatch[0], `${arrayMatch[0]}   searxng,\n`);

  writeFileSync(INDEX, src);
  console.log('[patch] registered searxng in scrapers/index.ts');
}

// Verify both the import and the array entry really landed.
const final = readFileSync(INDEX, 'utf8');
const hasImport = /import\s+searxng\s+from\s+'\.\/services\/searxng';/.test(final);
const hasEntry = /export default \[[\s\S]*?\bsearxng\b[\s\S]*?\]/.test(final);
if (!hasImport) fail('import statement missing after patch');
if (!hasEntry) fail('searxng missing from the exported scraper array after patch');

console.log('[patch] verified: searxng import + array entry present');

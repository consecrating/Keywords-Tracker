// Builds a curated, import-ready keyword list for www.sanctify.in on google.in.
//
// Source: real Google-autocomplete discovery (country IN) filtered to
// commercial, local-intent terms, plus obvious service+location and brand
// combinations the agency should own. Informational noise (courses, jobs,
// "what is", "goals/goat", competitor brands) is deliberately excluded.
import { writeFileSync } from 'node:fs';

// Core money keywords — tracked on BOTH desktop and mobile, since local
// "in goa" searches are heavily mobile.
const core = [
  'digital marketing agency in goa',
  'digital marketing agency goa',
  'best digital marketing agency in goa',
  'best digital marketing agency goa',
  'top digital marketing agency in goa',
  'digital marketing company in goa',
  'best digital marketing company in goa',
  'digital marketing companies in goa',
  'advertising agency in goa',
  'best advertising agency in goa',
  'advertising companies in goa',
  'seo agency in goa',
  'best seo agency in goa',
  'seo company in goa',
  'best seo company in goa',
  'top seo company in goa',
  'seo services in goa',
  'local seo services in goa',
  'social media marketing agency in goa',
  'social media marketing agency goa',
  'best social media marketing agency in goa',
  'web design company in goa',
  'web designing company in goa',
  'graphic design company in goa',
];

// Secondary / long-tail — desktop only to keep scrape volume sane.
const secondary = [
  'digital marketing agency in north goa',
  'digital marketing agency in south goa',
  'marketing agency in goa',
  'marketing agency goa',
  'best marketing agency in goa',
  'top marketing agencies in goa',
  'creative agency in goa',
  'creative agency goa',
  'digital agency in goa',
  'google ads agency in goa',
  'ppc agency in goa',
  'sem services in goa',
  'social media marketing companies in goa',
  'newspaper ad agency in goa',
  'outdoor advertising agency in goa',
  'real estate digital marketing agency in goa',
  'advertising agency in goa india',
  'graphic design services in goa',
  'logo design company in goa',
  'website development company in goa',
  'digital marketing agency in vasco',
  'advertising agency in vasco goa',
];

// Brand terms — cheap to track and a canary for brand-SERP problems.
const brand = [
  'sanctify',
  'sanctify goa',
  'sanctify digital marketing',
  'sanctify advertising',
];

const rows = ['keyword,country,device,city,tags'];
const add = (kw, device, tags) => rows.push([kw, 'IN', device, '', tags].join(','));

for (const kw of core) { add(kw, 'desktop', 'core'); add(kw, 'mobile', 'core'); }
for (const kw of secondary) add(kw, 'desktop', 'secondary');
for (const kw of brand) { add(kw, 'desktop', 'brand'); add(kw, 'mobile', 'brand'); }

writeFileSync('sanctify-keywords.csv', `${rows.join('\n')}\n`);

const total = rows.length - 1;
console.log(`Wrote sanctify-keywords.csv: ${total} keyword rows`);
console.log(`  core:      ${core.length} terms x2 devices = ${core.length * 2}`);
console.log(`  secondary: ${secondary.length} (desktop)`);
console.log(`  brand:     ${brand.length} x2 devices = ${brand.length * 2}`);
console.log('  country:   IN (google.in) for every row');

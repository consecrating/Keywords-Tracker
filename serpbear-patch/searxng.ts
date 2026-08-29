/**
 * SearXNG scraper for SerpBear — free, self-hosted, no API key.
 *
 * SearXNG (https://github.com/searxng/searxng) is an open-source metasearch
 * engine. We run our own instance and ask it for Google results as JSON, so no
 * third-party SERP API subscription is involved.
 *
 * Requirements on the SearXNG side:
 *   1. `search.formats` must include `json`, otherwise /search?format=json
 *      returns 403 Forbidden (SearXNG defaults to html only).
 *   2. The rate limiter should be off for this private instance, since every
 *      request comes from SerpBear rather than a browser.
 * Both are handled by searxng/settings.yml in this repo.
 *
 * Configuration:
 *   SEARXNG_URL environment variable (default http://searxng:8080), which is
 *   the service name used in docker-compose.selfhosted.yml.
 */

interface SearxngResult {
   url?: string;
   title?: string;
   /** Position(s) reported by each upstream engine, e.g. [3]. */
   positions?: number[];
   engine?: string;
   engines?: string[];
}

const SEARXNG_BASE = (process.env.SEARXNG_URL || 'http://searxng:8080').replace(/\/+$/, '');

const searxng: ScraperSettings = {
   id: 'searxng',
   name: 'SearXNG (self-hosted, free)',
   website: 'github.com/searxng/searxng',
   // SearXNG returns {"results":[...]}
   resultObjectKey: 'results',
   allowsCity: false,

   headers: () => ({
      // SearXNG returns JSON only when it is actually requested.
      Accept: 'application/json',
   }),

   scrapeURL: (keyword, _settings, countryData, pagination) => {
      const country = (keyword.country || 'US').toUpperCase();
      // countries[CC] = [name, capital, languageCode, ...]
      const lang = countryData?.[country]?.[2] || 'en';
      const page = pagination?.page || 1;

      // The `!google` bang restricts the metasearch to Google only, so the
      // ordering we read back reflects Google's ranking rather than SearXNG's
      // blend of several engines.
      const query = `!google ${keyword.keyword}`;

      const params = new URLSearchParams({
         q: query,
         format: 'json',
         language: lang,
         pageno: String(page),
         safesearch: '0',
      });

      return `${SEARXNG_BASE}/search?${params.toString()}`;
   },

   serpExtractor: (content) => {
      const results: SearxngResult[] = typeof content === 'string' ? JSON.parse(content) : (content as any);
      if (!Array.isArray(results)) return [];

      // SearXNG re-ranks merged results by its own score. Because we pinned the
      // query to a single engine, `positions` carries Google's original rank —
      // sort by it so relative order is faithful. Fall back to array order for
      // any item that does not report a position.
      const ordered = results
         .map((item, index) => {
            const reported = Array.isArray(item.positions) && item.positions.length
               ? Math.min(...item.positions.filter((n) => typeof n === 'number' && n > 0))
               : undefined;
            return { item, sortKey: reported ?? index + 1 };
         })
         .sort((a, b) => a.sortKey - b.sortKey);

      const extracted = [];
      let position = 0;
      for (const { item } of ordered) {
         const { url, title } = item;
         if (!url || !title) continue;
         position += 1;
         extracted.push({ title, url, position });
      }
      return extracted;
   },
};

export default searxng;

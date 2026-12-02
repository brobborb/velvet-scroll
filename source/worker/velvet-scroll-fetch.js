/* Velvet Scroll: downloading free books for the website.
   A Cloudflare Worker. Browsers only let a website download a file from another site if that site allows it, and
   Project Gutenberg, arXiv and similar free libraries don't. So for these few public libraries only, the Velvet Scroll
   website asks this Worker, which downloads the book and passes it straight back.
   Find details uses it the same way, for book databases and covers the website can't read directly.
   (The browser extensions don't need this: they can download from any site you allow.)

   It only fetches from the libraries listed in HOSTS, only for velvetscroll.net and the beta site, only GET, and
   only files up to 300 MB. Nothing is stored or logged by the Worker: the book passes straight through.
   The one exception is Project Gutenberg's public list of its books (its catalogue, updated weekly): Cloudflare keeps
   a copy for a day, so readers share one download instead of each fetching it from Gutenberg.

   Setting it up (no settings needed): Cloudflare → Workers & Pages → Create → Create Worker → name it
   velvet-scroll-fetch → Deploy → Edit code → replace everything with this file → Deploy.
   It answers at https://fetch.velvetscroll.net (a Worker route on velvetscroll.net, so the zone's rate limiting rule covers
   it; the DNS record is an AAAA 100:: placeholder, proxied). That address is FETCHER in source/bookroll.html. */

const ORIGINS = ['https://velvetscroll.net', 'https://www.velvetscroll.net', 'https://brobborb.github.io'];
const HOSTS = ['gutenberg.org', 'pglaf.org', 'gutenberg.net.au', 'e-book.au', 'arxiv.org', 'fadedpage.com', 'wikisource.org',
  'ws-export.wmcloud.org', 'archive.org',
  'oapen.org', 'zenodo.org', 'europepmc.org', 'plos.org', 'hal.science', 'archives-ouvertes.fr', 'osf.io',
  // Find details: the book databases and their covers, for any the website can't read directly
  'openlibrary.org', 'gutendex.com', 'wikidata.org', 'wikimedia.org',
  // references: Crossref, for filling in a DOI's details
  'crossref.org'];
const MAX = 300 * 1024 * 1024;
// Project Gutenberg's catalogue files (pg_catalog.csv and .csv.gz): cached at Cloudflare for a day
const isCatalogue = u => /(^|\.)(gutenberg\.org|pglaf\.org)$/.test(u.hostname) && /\/cache\/epub\/feeds\/pg_catalog\.csv(\.gz)?$/.test(u.pathname);
const allowedHost = h => HOSTS.some(d => h === d || h.endsWith('.' + d));

function headers(origin){
  return {'Access-Control-Allow-Origin':origin, 'Access-Control-Allow-Methods':'GET, OPTIONS', Vary:'Origin',
    'Access-Control-Expose-Headers':'Content-Length, Content-Type, Content-Disposition, X-Final-URL'};
}

export default {
  async fetch(req){
    const origin = req.headers.get('Origin') || '';
    if(!ORIGINS.includes(origin)) return new Response('Velvet Scroll book downloads', {status: origin ? 403 : 200});
    const h = headers(origin);
    if(req.method === 'OPTIONS') return new Response(null, {status:204, headers:h});
    if(req.method !== 'GET') return new Response('GET only', {status:405, headers:h});
    let target;
    try{ target = new URL(new URL(req.url).searchParams.get('url') || ''); }catch(e){ return new Response('Bad address', {status:400, headers:h}); }
    // follow redirects ourselves, so every step stays within the listed libraries
    for(let hop = 0; hop < 6; hop++){
      if(target.protocol !== 'https:' && target.protocol !== 'http:' || !allowedHost(target.hostname)) return new Response('Not a supported library', {status:403, headers:h});
      const cat = isCatalogue(target);
      const r = await fetch(target.href, {redirect:'manual', headers:{'User-Agent':'VelvetScroll/1.0 (+https://velvetscroll.net; one book for one reader)', Accept:'*/*'},
        ...(cat ? {cf:{cacheEverything:true, cacheTtl:86400}} : {})});
      if(r.status >= 300 && r.status < 400 && r.headers.get('Location')){ target = new URL(r.headers.get('Location'), target); continue; }
      const len = +r.headers.get('Content-Length') || 0;
      if(len > MAX) return new Response('Too large', {status:413, headers:h});
      const out = new Headers(h);
      // when the library compressed its answer (Project Gutenberg's catalogue, say), fetch has already unpacked it, so the
      // library's Content-Length is for the packed size and would cut the file short: leave it out then
      const packed = !!r.headers.get('Content-Encoding');
      for(const k of ['Content-Type', 'Content-Length', 'Content-Disposition']) if(r.headers.get(k) && !(packed && k === 'Content-Length')) out.set(k, r.headers.get(k));
      out.set('X-Final-URL', target.href); out.set('Cache-Control', cat && r.ok ? 'public, max-age=86400' : 'no-store');
      return new Response(r.body, {status:r.status, headers:out});
    }
    return new Response('Too many redirects', {status:508, headers:h});
  }
};

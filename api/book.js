// /book: counts $1 call clicks without touching Healthie, then 302s to the booking page.
// Logs one line per hit. Nothing personal: no IP, no user agent, no cookies, no query beyond the tags below.
// The /book path is rewritten to this function in vercel.json.
// Each click is also written to the book-clicks Worker (D1). The redirect never waits on that write.

import { waitUntil } from '@vercel/functions';

const STORE_URL = 'https://book-clicks.vera-tracking.workers.dev/click';

const SITE = 'fsd';
const HEALTHIE_BASE =
  'https://secure.gethealthie.com/appointments/embed_appt?dietitian_id=3464974&require_offering=true&offering_id=245235&hide_package_images=false&primary_color=000000';
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
const BOT_PATTERN = /bot|crawl|spider|preview|facebookexternalhit|slurp|embedly|whatsapp|telegram|headless|monitor|curl|python|wget/i;

// Letters, digits, dash, underscore and dot only, 40 characters max. An address or name cannot be typed into a tag.
function clean(value) {
  if (Array.isArray(value)) value = value[0];
  if (value == null) return '-';
  const v = String(value).replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40);
  return v || '-';
}

// Our own pages: path only. Other sites: host only. Never a query string.
function refLabel(referer) {
  if (!referer) return '-';
  try {
    const u = new URL(String(referer));
    const host = u.hostname.replace(/^www\./, '');
    if (host === SITE_HOST || host.endsWith('.' + SITE_HOST)) {
      const path = u.pathname.replace(/[^A-Za-z0-9_./-]/g, '').slice(0, 80);
      return 'self:' + (path || '/');
    }
    return 'ext:' + host.replace(/[^A-Za-z0-9.-]/g, '').slice(0, 60);
  } catch (err) {
    return '-';
  }
}

const SITE_HOST = 'fewersweatydays.com';

export default function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).end();
  }

  const q = req.query || {};
  const tags = {};
  for (const key of UTM_KEYS) tags[key] = clean(q[key]);
  const src = clean(q.src);
  const bot = BOT_PATTERN.test(String(req.headers['user-agent'] || '')) ? 1 : 0;

  // One structured line. Count with a runtime-log text search on "book_click" and the src value.
  console.log(
    'book_click site=' + SITE +
    ' path=/book' +
    ' src=' + src +
    ' utm_source=' + tags.utm_source +
    ' utm_medium=' + tags.utm_medium +
    ' utm_campaign=' + tags.utm_campaign +
    ' utm_content=' + tags.utm_content +
    ' utm_term=' + tags.utm_term +
    ' ref=' + refLabel(req.headers.referer) +
    ' bot=' + bot +
    ' ts=' + new Date().toISOString()
  );

  // Durable copy. Same fields as the log line. Runs after the redirect is sent, 1.2 s cap, failure is only logged.
  const storeKey = process.env.BOOK_CLICKS_KEY;
  if (storeKey) {
    const row = {
      site: SITE, path: '/book', src: src,
      utm_source: tags.utm_source, utm_medium: tags.utm_medium, utm_campaign: tags.utm_campaign,
      utm_content: tags.utm_content, utm_term: tags.utm_term,
      ref: refLabel(req.headers.referer), bot: bot, ts: new Date().toISOString(),
    };
    const write = fetch(STORE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-book-key': storeKey },
      body: JSON.stringify(row),
      signal: AbortSignal.timeout(1200),
    })
      .then((r) => { if (!r.ok) console.warn('book_store status=' + r.status); })
      .catch(() => { console.warn('book_store failed'); });
    try { waitUntil(write); } catch (err) { /* no waitUntil: the write is best effort */ }
  }

  let target = HEALTHIE_BASE;
  for (const key of UTM_KEYS) {
    if (tags[key] !== '-') target += '&' + key + '=' + encodeURIComponent(tags[key]);
  }

  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Location', target);
  return res.status(302).end();
}

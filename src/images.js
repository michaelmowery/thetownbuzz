// Story pictures for the feed. Most feeds send one with each post (rss.js reads it);
// for the rest we look once at the article's own preview image (og:image, the picture a
// site shares for each story) and save the address with the item. Images are shown
// straight from the publisher's site; nothing is downloaded or stored here but the URL.
import { decodeEntities, cleanImageUrl } from './rss.js';

const UA = process.env.USER_AGENT || 'TellurideBuzz/0.1 (+https://telluride.buzz; telluridebuzz@gmail.com)';
const HEAD_BYTES = 256 * 1024; // the preview image is in <head>; never read a whole page

/** The preview image a page declares: og:image, then twitter:image, then link rel=image_src. */
export function pagePreviewImage(html, base) {
  const head = String(html || '').slice(0, HEAD_BYTES);
  const metas = head.match(/<meta\b[^>]*>/gi) || [];
  const want = ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src'];
  const found = {};
  for (const m of metas) {
    const key = (m.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i)?.[1] || '').toLowerCase();
    const val = m.match(/\bcontent\s*=\s*["']([^"']+)["']/i)?.[1];
    if (want.includes(key) && val && !found[key]) found[key] = decodeEntities(val);
  }
  const link = head.match(/<link\b[^>]*rel\s*=\s*["']image_src["'][^>]*>/i)?.[0]?.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
  for (const u of [...want.map((k) => found[k]), link && decodeEntities(link)]) {
    const clean = u && cleanImageUrl(u, base);
    if (clean) return clean;
  }
  return null;
}

/** Reads the start of a page (up to HEAD_BYTES, stopping at </head>). */
export async function fetchHead(url, { timeoutMs = 8000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (!/html|xml/i.test(res.headers.get('content-type') || 'text/html')) { ctrl.abort(); return ''; }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let text = '';
    while (text.length < HEAD_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
      if (/<\/head>/i.test(text)) break;
    }
    ctrl.abort();
    return text;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One pass: look up pictures for a few stories that have none yet. Each link is
 * looked up once; a page with no picture (or that fails) is saved as '' and never retried.
 */
export async function fillImages(db, { get = fetchHead, max = 6, log = console } = {}) {
  const rows = db.itemsNeedingImage(max);
  let found = 0;
  const done = new Set();
  for (const r of rows) {
    if (done.has(r.link)) continue;
    done.add(r.link);
    let image = null;
    try {
      image = pagePreviewImage(await get(r.link), r.link);
    } catch (e) {
      log.debug?.(`image lookup failed for ${r.link}: ${e.message}`);
    }
    db.setImageForLink(r.link, image);
    if (image) found++;
  }
  return { looked: done.size, found };
}

/** Looks up a few pictures every couple of minutes, gently, so no site gets a burst. */
export function startImageFiller(db, { everyMs = 2 * 60e3, log = console, get } = {}) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { await fillImages(db, { get, log }); } catch (e) { log.warn?.(`image lookups: ${e.message}`); } finally { busy = false; }
  };
  const first = setTimeout(tick, 30e3);
  const timer = setInterval(tick, everyMs);
  return { stop() { clearTimeout(first); clearInterval(timer); }, tick };
}

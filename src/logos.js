// Business logos for resource listings (Food & drink, Shops, Lodging). Each listing's
// own website already publishes a small square logo for phones and browser tabs
// (apple-touch-icon, <link rel="icon">, /favicon.ico). We look it up on the server,
// keep one small copy in the database and serve it from /logo/<id>, so visitors never
// load anything from the business's site. No image library: we read the size from the
// file header and only keep files that are small (MAX_LOGO_BYTES) and big enough to
// look sharp (MIN_PX). A listing with no usable logo shows a colored first letter.
//
// A background pass looks up a few listings a minute (new ones, ones whose website
// changed, and failures again after a month). The admin can refresh one now, upload
// their own, or turn the logo off for a listing.
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { cleanUrl, checkHost, attrs, decode } from './page-info.js';
import { pagePreviewImage } from './images.js';

const UA = process.env.PAGE_INFO_UA || 'Mozilla/5.0 (compatible; TheTownBuzz/0.1; +https://thetown.buzz)';
export const MAX_LOGO_BYTES = 150 * 1024;
const MIN_PX = 32;   // smaller looks blurry at card size
const GOOD_PX = 64;  // stop looking once one this big turns up
const HEAD_BYTES = 256 * 1024;
const MAX_TRIES = 5; // image downloads per listing

// A "website" that is really a page on someone else's platform: its icon is the
// platform's logo, not the business's.
const PLATFORMS = ['facebook.com', 'fb.com', 'instagram.com', 'yelp.com', 'tripadvisor.com', 'google.com', 'goo.gl', 'g.page',
  'linktr.ee', 'linkedin.com', 'twitter.com', 'x.com', 'tiktok.com', 'youtube.com', 'toasttab.com', 'opentable.com', 'resy.com',
  'doordash.com', 'ubereats.com', 'grubhub.com', 'booking.com', 'airbnb.com', 'vrbo.com', 'expedia.com', 'hotels.com',
  'nextdoor.com', 'mapquest.com', 'foursquare.com', 'allevents.in', 'eventbrite.com'];
export function platformHost(website) {
  let h;
  try { h = new URL(website).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; }
  return PLATFORMS.find((p) => h === p || h.endsWith(`.${p}`)) || null;
}
export const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };

// ---------- reading image files ----------
const MIME_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/x-icon': 'ico', 'image/svg+xml': 'svg' };
export const logoExt = (mime) => MIME_EXT[mime] || 'img';

/**
 * What an image file is and how big, from its first bytes: { mime, w, h, data }.
 * An .ico with a PNG inside gives just its biggest PNG (smaller and sharper). Null for
 * anything that isn't a picture we can show, including SVGs with scripts in them.
 */
export function imageInfo(buf) {
  if (!buf || buf.length < 12) return null;
  const b = Buffer.from(buf);
  const at = (s, i = 0) => b.subarray(i, i + s.length).equals(Buffer.from(s, 'latin1'));
  if (at('\x89PNG\r\n\x1a\n') && b.length >= 24) return { mime: 'image/png', w: b.readUInt32BE(16), h: b.readUInt32BE(20), data: b };
  if (at('GIF8')) return { mime: 'image/gif', w: b.readUInt16LE(6), h: b.readUInt16LE(8), data: b };
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { i += m === 0xff ? 1 : 2; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { mime: 'image/jpeg', w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5), data: b };
      i += 2 + b.readUInt16BE(i + 2);
    }
    return null;
  }
  if (at('RIFF') && at('WEBP', 8) && b.length >= 30) {
    if (at('VP8 ', 12)) return { mime: 'image/webp', w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff, data: b };
    if (at('VP8L', 12)) { const v = b.readUInt32LE(21); return { mime: 'image/webp', w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1, data: b }; }
    if (at('VP8X', 12)) return { mime: 'image/webp', w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1, data: b };
    return null;
  }
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) {
    const n = b.readUInt16LE(4);
    let best = null;
    for (let k = 0; k < n && 6 + 16 * k + 16 <= b.length; k++) {
      const e = 6 + 16 * k;
      const w = b[e] || 256;
      const size = b.readUInt32LE(e + 8);
      const off = b.readUInt32LE(e + 12);
      if (!best || w > best.w) best = { w, h: b[e + 1] || 256, size, off };
    }
    if (!best) return null;
    const inner = b.subarray(best.off, best.off + best.size);
    if (inner.length === best.size && inner.subarray(0, 8).equals(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'))) {
      const png = imageInfo(inner);
      if (png) return { ...png, data: Buffer.from(inner) };
    }
    return { mime: 'image/x-icon', w: best.w, h: best.h, data: b };
  }
  const text = b.subarray(0, 4096).toString('utf8').replace(/^﻿/, '').trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?<svg\b/i.test(text)) {
    const all = b.toString('utf8');
    // Shown only in <img> and served with a sandbox, but don't keep anything active anyway.
    if (/<script|<foreignObject|\bon\w+\s*=|javascript:|<iframe|<embed|<object/i.test(all)) return null;
    return { mime: 'image/svg+xml', w: 512, h: 512, data: b, vector: true };
  }
  return null;
}

// ---------- finding the logo on a page ----------
/**
 * Places to look for a logo, best first: { url, kind, size }. Touch icons are made
 * for phone home screens (square, 180px or so); big icon links next; SVG icons; the
 * share image only if it turns out square; then the usual file names.
 */
export function logoCandidates(html, pageUrl) {
  const head = String(html || '').slice(0, HEAD_BYTES);
  const out = [];
  const add = (href, kind, size, score) => {
    if (!href) return;
    let url;
    if (/^data:image\//i.test(href)) url = href;
    else { try { url = new URL(decode(href).trim(), pageUrl).href; } catch { return; } if (!/^https?:/.test(url)) return; }
    if (!out.some((c) => c.url === url)) out.push({ url, kind, size, score });
  };
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const rels = String(a.rel || '').toLowerCase().split(/\s+/);
    const sizes = String(a.sizes || '').toLowerCase();
    const size = Math.max(0, ...[...sizes.matchAll(/(\d+)x(\d+)/g)].map((x) => Math.min(Number(x[1]), Number(x[2]))));
    const svg = /svg/i.test(a.type || '') || /\.svg(\?|$)/i.test(a.href || '') || sizes === 'any';
    if (rels.includes('apple-touch-icon') || rels.includes('apple-touch-icon-precomposed')) add(a.href, 'touch', size || 180, 1000 + Math.min(size || 180, 512));
    else if (rels.includes('icon')) {
      if (svg) add(a.href, 'icon', 512, 950);
      else if (size >= GOOD_PX) add(a.href, 'icon', size, 900 + Math.min(size, 512));
      else add(a.href, 'icon', size, !size ? 300 : size >= MIN_PX ? 400 + size : 50); // a known 16px icon is a last resort
    }
  }
  const og = pagePreviewImage(head, pageUrl);
  if (og) add(og, 'share', 0, 250);
  try {
    const root = new URL('/', pageUrl).href;
    add(`${root}apple-touch-icon.png`, 'guess', 180, 500);
    add(`${root}favicon.ico`, 'guess', 0, 100);
  } catch { /* bad page url */ }
  return out.sort((a, b) => b.score - a.score);
}

// ---------- fetching ----------
const status = (msg, code) => Object.assign(new Error(msg), { status: code });

/** GET with each redirect checked against private addresses, the body cut at `max` bytes. */
async function get(href, { accept, max, timeoutMs = 8000, lookup = dns.lookup, fetchImpl = fetch } = {}) {
  let url = cleanUrl(href);
  for (let hop = 0; hop < 6; hop++) {
    await checkHost(url, lookup);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, { signal: ctrl.signal, redirect: 'manual', headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'en-US,en;q=0.8' } });
      if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.get('location')) {
        url = cleanUrl(new URL(res.headers.get('location'), url).href);
        continue;
      }
      if (!res.ok) throw status(`HTTP ${res.status}`, res.status);
      if (Number(res.headers.get('content-length') || 0) > max) throw status('too large', 413);
      const chunks = [];
      let n = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        n += value.length;
        if (n > max) { ctrl.abort(); if (accept.startsWith('image')) throw status('too large', 413); break; }
        // A page's icons are in <head>; stop there.
        if (!accept.startsWith('image') && /<\/head>/i.test(Buffer.from(value).toString('latin1'))) { ctrl.abort(); break; }
      }
      return { body: Buffer.concat(chunks), url, type: res.headers.get('content-type') || '' };
    } catch (e) {
      if (e.name === 'AbortError') throw status('timed out', 504);
      if (e.cause && !e.status) throw status(`couldn't connect (${e.cause.code || e.cause.message})`, 502);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw status('too many redirects', 508);
}

async function getImage(url, opts) {
  if (url.startsWith('data:')) {
    const m = url.match(/^data:image\/[\w.+-]+(;base64)?,(.*)$/is);
    if (!m) return null;
    const data = m[1] ? Buffer.from(m[2], 'base64') : Buffer.from(decodeURIComponent(m[2]), 'utf8');
    return data.length <= MAX_LOGO_BYTES ? imageInfo(data) : null;
  }
  const r = await get(url, { ...opts, accept: 'image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5', max: MAX_LOGO_BYTES });
  return imageInfo(r.body);
}

const usable = (img, kind) => img && (img.vector || Math.min(img.w, img.h) >= MIN_PX)
  // A share image is usually a wide photo; only a squarish one is a logo.
  && (kind !== 'share' || (img.w / img.h > 0.8 && img.w / img.h < 1.25));

/**
 * Look up one website's logo. { ok: true, mime, data, w, h, src } or
 * { ok: false, status: 'none' | 'blocked' | 'error', note }.
 */
export async function findLogo(website, opts = {}) {
  if (!website) return { ok: false, status: 'none', note: 'No website.' };
  const p = platformHost(website);
  if (p) return { ok: false, status: 'none', note: `The website is a page on ${p}, so its icon isn't theirs.` };
  let page = { body: Buffer.alloc(0), url: website };
  let pageErr = null;
  try {
    page = await get(website, { ...opts, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', max: HEAD_BYTES });
  } catch (e) { pageErr = e; }
  // Even when the page is blocked, the usual icon files sometimes aren't.
  const cands = logoCandidates(page.body.toString('utf8'), page.url).slice(0, MAX_TRIES + 2);
  let best = null;
  let tries = 0;
  for (const c of cands) {
    if (tries >= MAX_TRIES) break;
    if (!c.url.startsWith('data:')) tries++;
    let img = null;
    try { img = await getImage(c.url, opts); } catch { continue; }
    if (!usable(img, c.kind)) continue;
    const px = img.vector ? 512 : Math.min(img.w, img.h);
    if (!best || px > best.px) best = { ...img, px, src: c.url.startsWith('data:') ? 'inline' : c.url };
    if (px >= GOOD_PX) break;
  }
  if (best) return { ok: true, mime: best.mime, data: best.data, w: best.w, h: best.h, src: best.src };
  if (pageErr && [401, 403, 429, 503].includes(pageErr.status)) return { ok: false, status: 'blocked', note: `The site blocks our server (${pageErr.message}).` };
  if (pageErr) return { ok: false, status: 'error', note: `Couldn't load the site: ${pageErr.message}.` };
  return { ok: false, status: 'none', note: 'The site has no logo big enough to use.' };
}

/** An uploaded logo from the admin (a data: URL). { mime, data, w, h } or { error }. */
export function readUpload(dataUrl) {
  const m = String(dataUrl || '').match(/^data:([\w/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!m) return { error: 'Pick a PNG, JPG, WebP, GIF or SVG file.' };
  const data = Buffer.from(m[2], 'base64');
  if (data.length > MAX_LOGO_BYTES) return { error: `That file is ${Math.round(data.length / 1024)} KB. Use one under ${MAX_LOGO_BYTES / 1024} KB (a square about 256 pixels is plenty).` };
  const img = imageInfo(data);
  if (!img) return { error: "That file isn't a picture we can use. Try a PNG or JPG." };
  if (!img.vector && Math.min(img.w, img.h) < MIN_PX) return { error: `That picture is only ${img.w}×${img.h} pixels. Use one at least ${GOOD_PX} pixels square.` };
  return { mime: img.mime, data: img.data, w: img.w, h: img.h };
}

export const logoHash = (data) => crypto.createHash('sha256').update(data).digest('hex').slice(0, 32);

// ---------- background pass ----------
/** Look up logos for a few listings that need one. Returns how many were looked up. */
export async function fillLogos(db, { max = 3, find = findLogo, log = console } = {}) {
  db.pruneLogos();
  const rows = db.resourcesNeedingLogo(max);
  for (const r of rows) {
    let res;
    try { res = await find(r.website); } catch (e) { res = { ok: false, status: 'error', note: e.message }; }
    db.saveLogo(r.id, { ...res, website: r.website, status: res.ok ? 'ok' : res.status, host: hostOf(r.website) });
    log.debug?.(`logo ${r.townId}/${r.id}: ${res.ok ? 'found' : res.note}`);
  }
  return rows.length;
}

/** Every minute, a few listings; the first pass fills in every existing listing over an hour or so. */
export function startLogoFiller(db, { everyMs = 60e3, log = console, find, onChange = () => {} } = {}) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { if (await fillLogos(db, { log, find })) onChange(); } catch (e) { log.warn?.(`logo lookups: ${e.message}`); } finally { busy = false; }
  };
  const first = setTimeout(tick, 45e3);
  const timer = setInterval(tick, everyMs);
  return { stop() { clearTimeout(first); clearInterval(timer); }, tick };
}

// Telluride.Buzz home screen. Polls /api/home every 60 s while visible.
import { wxIcon, hourlyChart, dayRows, snowBars, checkLine, checkPanel } from './wx.js?v=41';
import { skyTile, skyPanel } from './sky.js?v=39';
import * as motion from './motion.js?v=1';

const POLL_MS = 60e3;
const STALE_MS = { weather: 45 * 60e3, roads: 20 * 60e3, lifts: 90 * 60e3, events: 6 * 3600e3 };
const CATEGORY_LABEL = { weather: 'Weather', roads: 'Roads', lifts: 'Lifts & Snow', events: 'Events', sky: 'Sun & Moon', town: 'Town', news: 'News', alerts: 'Alerts', prefs: 'Preferences', 'compare-weather': 'Compare weather', 'compare-lifts': 'Compare ski areas' };

const $ = (s, el = document) => el.querySelector(s);
const state = { data: null, filter: null, lastOk: 0, timer: null, feed: [], seen: new Set() };

// ---------- helpers ----------
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function safeUrl(u) {
  try { const x = new URL(u, location.href); return /^https?:$/.test(x.protocol) ? x.href : null; } catch { return null; }
}
function ago(t) {
  if (!t) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
const TZ = 'America/Denver';
function eventTime(t) {
  const d = new Date(t);
  const dayKey = (x) => x.toLocaleDateString('en-CA', { timeZone: TZ });
  const today = dayKey(new Date());
  const tomorrow = dayKey(new Date(Date.now() + 86400e3));
  const day = dayKey(d) === today ? 'Today' : dayKey(d) === tomorrow ? 'Tomorrow' : d.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' });
  const time = d.toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
  return time === '12:00 AM' ? day : `${day} · ${time}`;
}

const ICON_ALERT = '<svg class="alert-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg>';

// ---------- render: alerts ----------
const shownAlerts = new Set(); // alerts already on screen, so only new ones slide in
/** Draws the alert banners; returns how many weren't on screen before. */
function renderAlerts(alerts) {
  const el = $('#alerts');
  let fresh = 0;
  el.innerHTML = alerts.map((a) => {
    const link = safeUrl(a.link);
    const key = `${a.sourceLabel}|${a.title}`;
    const isNew = !shownAlerts.has(key);
    if (isNew) { shownAlerts.add(key); fresh++; }
    return `<details class="alert ${a.severity >= 2 ? 'severe' : 'notice'}${isNew ? ' is-new' : ''}">
      <summary>${ICON_ALERT}<div><div class="alert-title">${esc(a.title)}</div>
        <div class="alert-meta">${esc(a.sourceLabel)} · ${ago(a.publishedAt)}${a.expiresAt ? ` · until ${esc(eventTime(a.expiresAt))}` : ''}</div></div></summary>
      <div class="alert-body">${esc(a.summary || '')}${link ? `\n\n<a href="${esc(link)}" target="_blank" rel="noopener">Read at ${esc(a.sourceLabel)} ↗</a>` : ''}</div>
    </details>`;
  }).join('');
  return fresh;
}

// ---------- render: tiles ----------
const SRC_SHORT = { weather: 'NWS', roads: 'CDOT', lifts: 'Resort' };
const SRC_LONG = { weather: 'the National Weather Service', roads: 'CDOT', lifts: 'the resort' };
/** Clock time in Telluride: "5:42 AM", "Yesterday 5:42 PM" or "Nov 19, 5:42 PM". */
function clock(t) {
  const d = new Date(t);
  const time = d.toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
  const key = (x) => x.toLocaleDateString('en-CA', { timeZone: TZ });
  if (key(d) === key(new Date())) return time;
  if (key(d) === key(new Date(Date.now() - 86400e3))) return `Yesterday ${time}`;
  return `${d.toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric' })}, ${time}`;
}
const tileMeta = {}; // name -> { checked, source, stale }

/**
 * Top right of a tile: how long since we last got data (red when it's old).
 * Bottom: when the source itself last updated it, e.g. "NWS updated 5:42 AM".
 */
function tileAge(name, tile) {
  const el = $(`.tile[data-tile="${name}"] [data-age]`);
  const srcEl = $(`.tile[data-tile="${name}"] [data-src]`);
  const at = tile ? (tile.dataAt !== undefined ? tile.dataAt : tile.updatedAt) : null;
  const source = tile?.sourceAt || null;
  tileMeta[name] = { checked: at, source, stale: false };
  if (srcEl) {
    if (tile?.shortName) { SRC_SHORT[name] = tile.shortName; SRC_LONG[name] = tile.shortName; } // e.g. NMDOT for New Mexico roads
    srcEl.innerHTML = source && SRC_SHORT[name] ? `${esc(SRC_SHORT[name])} updated<b>${esc(clock(source))}</b>`
      // Some resorts don't post a time; say when we last read their report instead.
      : name === 'lifts' && tile?.ok && (tile.dataAt ?? tile.updatedAt) ? `Checked<b>${esc(clock(tile.dataAt ?? tile.updatedAt))}</b>` : '';
    srcEl.title = source ? `Last updated by ${SRC_LONG[name]}: ${new Date(source).toLocaleString('en-US', { timeZone: TZ })}${name === 'lifts' ? '. Numbers shown as the resort reports them.' : ''}` : '';
  }
  if (!at) { el.textContent = ''; el.classList.remove('stale'); return; }
  const stale = Date.now() - at > STALE_MS[name];
  tileMeta[name].stale = stale;
  // Only speak up when our copy is old; the source's own time is at the bottom.
  el.textContent = stale ? `as of ${ago(at)}` : '';
  el.classList.toggle('stale', stale);
  el.title = `We last checked ${SRC_LONG[name] || 'the source'} ${new Date(at).toLocaleString('en-US', { timeZone: TZ })}`;
}

function setTile(name, html) {
  $(`.tile[data-tile="${name}"] [data-body]`).innerHTML = html;
}

const unavailable = (msg) => `<div class="tile-error">${esc(msg || 'Not available right now.')}</div>`;

/** Is it daytime right now (sun or moon on the icon)? */
function nowIsDay(w) {
  const h = w.hourly?.[0];
  if (h?.isDaytime != null) return h.isDaytime;
  const hr = Number(new Date().toLocaleString('en-US', { timeZone: TZ, hour: 'numeric', hour12: false }));
  return hr >= 6 && hr < 18;
}

function renderWeather(w) {
  if (!w || !w.ok) return setTile('weather', unavailable(w?.error));
  setTile('weather', `
    <div class="wx-now">${wxIcon(w.short, nowIsDay(w), 40)}<div class="big">${w.temp ?? '–'}°<small>${esc(w.unit || 'F')}</small></div></div>
    <div>${esc(w.short)}</div>
    <div class="muted">${w.hi != null ? `High ${w.hi}°` : ''}${w.hi != null && w.lo != null ? ' · ' : ''}${w.lo != null ? `Low ${w.lo}°` : ''}</div>
    ${w.snow ? `<div><span class="snowline">❄ ${esc(w.snow)} new snow</span></div>` : ''}
    ${checkLine(w.check)}`);
}

function renderRoads(r) {
  if (!r) return setTile('roads', unavailable());
  const rows = (r.routes || []).map((x) => `
    <div class="route"><span class="dot ${esc(x.level)}"></span><div><b>${esc(x.label)}</b> <span class="st">${esc(x.status)}</span></div></div>`).join('');
  setTile('roads', `${rows}${r.error ? `<div class="tile-error">${esc(r.error)}</div>` : ''}`);
}

/**
 * Headline new snow, the same way for every resort: last 24 hours, or overnight when
 * the resort gives no 24-hour number. (The server fills newSnow; older data doesn't.)
 */
function newSnow(r) {
  if (r.newSnowWindow !== undefined) return [r.newSnow, r.newSnowWindow];
  if (r.new24 != null) return [r.new24, '24h'];
  return r.overnight != null ? [r.overnight, 'overnight'] : [null, null];
}

/**
 * The secondary snow totals under the tile's big numbers, always in this order and
 * with missing ones left out: 'Overnight 3" · 48h 8" · 7 days 8" · Season 24"'.
 * Overnight only shows when it adds something to the headline; 72h only stands in
 * when there's no 7-day number.
 */
function snowLine(r) {
  const [, win] = newSnow(r);
  const bits = [
    win === '24h' && r.overnight != null && r.overnight !== r.new24 ? `Overnight ${r.overnight}"` : null,
    r.new48 != null ? `48h ${r.new48}"` : null,
    r.new7d == null && r.new72 != null ? `72h ${r.new72}"` : null,
    r.new7d != null ? `7 days ${r.new7d}"` : null,
    r.season != null ? `Season ${r.season}"` : null,
  ].filter(Boolean);
  const cond = r.condition ? `<div class="snow-cond">${esc(r.condition)}</div>` : '';
  return bits.length || cond ? `<div class="snow-line">${bits.map((b) => `<span>${esc(b)}</span>`).join('')}</div>${cond}` : '';
}

/** Each resort in the Lifts & Snow tile (older servers sent one resort at the top level). */
const resortsIn = (l) => (l?.resorts?.length ? l.resorts : l ? [l] : []);

function renderLifts(l) {
  const list = resortsIn(l);
  if (!list.some((r) => r.ok)) return setTile('lifts', unavailable(l?.error));
  // Fixed four boxes for every resort; a number the resort doesn't give shows as a dash.
  const dash = '<span class="muted">–</span>';
  const stat = (v, label, suffix = '') => `<div class="stat"><b>${v == null ? dash : `${v}${suffix}`}</b><span>${label}</span></div>`;
  const ratio = (a, b, label) => `<div class="stat"><b>${a == null ? dash : `${a}${b != null ? `<small class="muted">/${b}</small>` : ''}`}</b><span>${label}</span></div>`;
  if (list.length === 1) {
    const r = list[0];
    const [snow, win] = newSnow(r);
    return setTile('lifts', `<div class="mountain">${esc(r.name || r.sourceLabel || '')}</div><div class="stats">
    ${stat(snow, win === 'overnight' ? 'New (overnight)' : 'New (24h)', '"')}
    ${stat(r.base, 'Base', '"')}
    ${ratio(r.liftsOpen, r.liftsTotal, 'Lifts open')}
    ${ratio(r.trailsOpen, r.trailsTotal, 'Runs open')}
  </div>${snowLine(r)}`);
  }
  // Several mountains: one compact row each.
  setTile('lifts', list.map((r) => {
    if (!r.ok) return `<div class="mtn-row"><b>${esc(r.name)}</b><span>No report</span></div>`;
    const [snow, win] = newSnow(r);
    const bits = [snow != null ? `${snow}" ${win === 'overnight' ? 'overnight' : '24h'}` : null, r.base != null ? `${r.base}" base` : null, r.liftsOpen != null ? `${r.liftsOpen}${r.liftsTotal != null ? `/${r.liftsTotal}` : ''} lifts` : null, r.trailsOpen != null ? `${r.trailsOpen}${r.trailsTotal != null ? `/${r.trailsTotal}` : ''} runs` : null].filter(Boolean);
    return `<div class="mtn-row"><b>${esc(r.name)}</b><span>${esc(bits.join(' · ') || 'Report posted')}</span></div>`;
  }).join(''));
}

function renderSky(s) {
  if (!s || !s.ok) return setTile('sky', unavailable(s?.error));
  setTile('sky', skyTile(s));
}

function renderEvents(events) {
  if (!events?.length) return setTile('events', '<div class="tile-error">Nothing listed for the next few days.</div>');
  setTile('events', events.slice(0, 3).map((e) => `
    <div class="event"><time>${esc(eventTime(e.startsAt))}</time>${esc(e.title)}</div>`).join(''));
}

// ---------- render: feed ----------
// Story pictures load straight from the publisher, lazily, with no referrer. One that
// fails to load is removed (see the error listener on #feed). A picture several posts
// share is a site's logo or stock image, not the story's, so it is left out.
const IMG_CATS = new Set(['news', 'town', 'events']);
let sharedImgs = new Set();
function noteSharedImages(items) {
  const n = new Map();
  for (const p of items) if (p.image) n.set(p.image, (n.get(p.image) || 0) + 1);
  sharedImgs = new Set([...n].filter(([, c]) => c > 1).map(([u]) => u));
}
const postImage = (p) => (p.image && IMG_CATS.has(p.category) && p.severity < 2 && !sharedImgs.has(p.image) ? safeUrl(p.image) : null);

function postHtml(p, { featured = false } = {}) {
  const link = safeUrl(p.link);
  const img = postImage(p);
  const now = Date.now();
  const when = p.category === 'events' && p.startsAt
    ? (p.startsAt <= now && (!p.expiresAt || p.expiresAt > now) && now - p.startsAt < 86400e3 ? 'Happening now' : eventTime(p.startsAt))
    : ago(p.publishedAt);
  const pic = img ? `<${link ? `a href="${esc(link)}" target="_blank" rel="noopener" tabindex="-1" aria-hidden="true"` : 'div'} class="post-img ${featured ? 'feature' : 'thumb'}"><img src="${esc(img)}" alt="" loading="${featured ? 'eager' : 'lazy'}" decoding="async" referrerpolicy="no-referrer"></${link ? 'a' : 'div'}>` : '';
  return `<li class="post sev-${p.severity}${img ? ` has-img${featured ? ' featured' : ''}` : ''}" data-id="${p.id}">
    ${pic}<div class="post-meta"><span class="src ${esc(p.category)}">${esc(p.sourceLabel)}</span><span class="cat cat-${esc(p.category)}">${esc(CATEGORY_LABEL[p.category] || '')}</span><span>·</span><time>${esc(when)}</time></div>
    <h3 class="post-title">${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(p.title)}</a>` : esc(p.title)}</h3>
    ${p.summary ? `<p class="post-sum">${esc(p.summary)}</p>` : ''}
    <div class="post-actions">
      ${p.summary && p.summary.length > 160 ? '<button data-expand>More</button>' : ''}
      ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">Source ↗</a>` : ''}
    </div>
  </li>`;
}

// ---------- send to a friend ----------
// "Enjoying the Buzz?" Three quiet ways to pass the town's site along: "Send to a friend"
// in the round account menu, a footer link, and one small card in the Live feed. The card
// shows only from the 3rd day someone visits, never while an emergency alert is
// up, and never on a filtered feed. "Not now" hides it for 30 days; a second "Not now" or
// any share hides it for good. Phones get the system share sheet (Web Share API); where
// there is none, the link is copied. Clicks are counted in Umami (share-open, share-done,
// share-card-shown, share-card-dismiss), with nothing personal.
const SHARE_KEY = 'buzz-share';
const SHARE_DAYS = 3;
const SHARE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4M8 8l4-4 4 4M6 12H5a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1h-1"/></svg>';
const shareGet = () => { try { return JSON.parse(localStorage.getItem(SHARE_KEY)) || {}; } catch { return {}; } };
const shareSet = (s) => { try { localStorage.setItem(SHARE_KEY, JSON.stringify(s)); } catch { /* storage blocked */ } };
const shareTrack = (name, data) => window.buzzTrack?.(name, data);
(() => {
  // Count the days this device has opened this town (once per calendar day).
  const s = shareGet();
  const today = new Date().toLocaleDateString('en-CA', { timeZone: TZ });
  if (s.last !== today) { s.days = (s.days || 0) + 1; s.last = today; shareSet(s); }
})();
const siteName = () => document.body.dataset.site || document.title.split(':')[0];
const townName = () => document.body.dataset.townName || 'town';

/** The town's home page, tagged so Umami can count visits that came from a share. */
function shareUrl() { return `${location.origin}/?utm_source=share`; }

let toastTimer = null;
function shareToast(msg) {
  let t = $('#share-toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'share-toast';
    t.className = 'share-toast';
    t.setAttribute('role', 'status');
    document.body.append(t);
  }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3600);
}

async function shareBuzz(where) {
  const url = shareUrl();
  const data = { title: siteName(), text: `${townName()} news, weather, roads and snow, live in one place. Thought you'd like it:`, url };
  shareTrack('share-open', { where });
  const done = (method) => {
    shareTrack('share-done', { where, method });
    shareSet({ ...shareGet(), shared: Date.now() });
    $('#share-card')?.remove();
  };
  if (navigator.share && (!navigator.canShare || navigator.canShare(data))) {
    try { await navigator.share(data); return done('native'); } catch (e) {
      if (e?.name === 'AbortError') return; // closed the share sheet
    }
  }
  try {
    await navigator.clipboard.writeText(url.replace('?utm_source=share', ''));
    shareToast('Link copied. Paste it into a text or email to a friend.');
    done('copy');
  } catch {
    // No clipboard either (old browser, blocked): open an email instead.
    location.href = `mailto:?subject=${encodeURIComponent(siteName())}&body=${encodeURIComponent(`${data.text} ${url}`)}`;
    done('email');
  }
}

function shareCardWanted() {
  const s = shareGet();
  if (s.shared || (s.no || 0) >= 2 || (s.snooze || 0) > Date.now()) return false;
  if ((s.days || 0) < SHARE_DAYS || state.filter) return false;
  if ((state.data?.alerts || []).some((a) => a.severity >= 3)) return false; // never during an emergency
  return true;
}
/** Puts the card after the 5th post of the drawn feed (redrawn feeds get it back in place). */
function placeShareCard(list) {
  const posts = list.querySelectorAll(':scope > li.post');
  if (posts.length < 6 || !shareCardWanted()) return;
  const first = !shareCardWanted.seen;
  shareCardWanted.seen = true;
  posts[4].insertAdjacentHTML('afterend', `<li class="share-card" id="share-card">
    <span class="share-bee" aria-hidden="true">🐝</span>
    <div class="share-text"><b>Enjoying the Buzz?</b><span>Send ${esc(siteName())} to a friend who'd like it.</span></div>
    <div class="share-actions"><button type="button" class="share-go" data-share="card">${SHARE_SVG}<span>Send to a friend</span></button>
    <button type="button" class="share-no" data-share-no>Not now</button></div>
  </li>`);
  if (first) shareTrack('share-card-shown', { day: shareGet().days || 0 });
}
document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-share]');
  if (go) { e.preventDefault(); return shareBuzz(go.dataset.share); }
  if (e.target.closest('[data-share-no]')) {
    const s = shareGet();
    s.no = (s.no || 0) + 1;
    s.snooze = Date.now() + 30 * 86400e3;
    shareSet(s);
    shareTrack('share-card-dismiss', { times: s.no });
    $('#share-card')?.remove();
  }
});

// ---------- show / hide (Preferences) ----------
const HIDE_KEY = 'buzz-hide';
function hidden() { return new Set((document.documentElement.dataset.hide || '').split(' ').filter(Boolean)); }
function setHidden(key, hide) {
  const h = hidden();
  if (hide) h.add(key); else h.delete(key);
  document.documentElement.dataset.hide = [...h].join(' ');
  try { localStorage.setItem(HIDE_KEY, JSON.stringify([...h])); } catch { /* storage blocked: this visit only */ }
  window.dispatchEvent(new Event('buzz-prefs')); // account.js syncs it
}
// Feed topics the person hid ("feed-roads" etc.). The filtered views from a panel still show everything.
const shownInFeed = (p) => state.filter || !hidden().has(`feed-${p.category}`);

/** Draws the feed. Posts whose ids are in `fresh` (new since the last poll) glow in. */
function renderFeed(items, fresh = null) {
  state.feed = items;
  const el = $('#feed');
  const visible = items.filter(shownInFeed);
  noteSharedImages(items);
  // The top story: the first of the top three posts with a picture gets it large.
  const lead = visible.slice(0, 3).find((p) => postImage(p))?.id;
  el.innerHTML = visible.length ? visible.map((p) => {
    const html = postHtml(p, { featured: p.id === lead });
    return fresh?.has(p.id) ? html.replace('<li class="post ', '<li class="post is-new ') : html;
  }).join('')
    : `<li class="empty">${items.length ? 'Nothing here from the topics you chose. Change them in Preferences.' : 'No posts yet. New items appear here as sources update.'}</li>`;
  placeShareCard(el);
  $('#more').hidden = items.length < 40;
}

// ---------- filter ----------
// cat === null shows everything. From a pill the page stays put; from a panel it scrolls to the feed.
function setFilter(cat, scroll = true) {
  state.filter = cat && state.filter !== cat ? cat : null;
  document.querySelectorAll('.feed-pill').forEach((b) => b.setAttribute('aria-current', String((b.dataset.cat || null) === state.filter)));
  document.querySelectorAll('.tile').forEach((t) => t.setAttribute('aria-pressed', String(t.dataset.tile === state.filter)));
  loadFeed();
  if (state.filter && scroll) { showTab('feed'); $('.feed-wrap').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
}

// The feed is sorted by relevance (server side), so "More" pages by position, not by time.
async function loadFeed(offset = 0) {
  if (!state.filter && !offset && state.data) return renderFeed(state.data.feed);
  const q = new URLSearchParams();
  if (state.filter) q.set('category', state.filter);
  if (offset) q.set('offset', offset);
  try {
    const r = await fetch(`/api/feed?${q}`);
    const { items } = await r.json();
    if (offset) {
      const have = new Set(state.feed.map((p) => p.id));
      const fresh = items.filter((p) => !have.has(p.id));
      state.feed = state.feed.concat(fresh);
      noteSharedImages(state.feed);
      $('#feed').insertAdjacentHTML('beforeend', fresh.filter(shownInFeed).map((p) => postHtml(p)).join(''));
      $('#more').hidden = items.length < 40;
    } else renderFeed(items);
  } catch { /* keep what is on screen */ }
}

// ---------- status ----------
function setStatus() {
  const el = $('#status');
  const offline = !navigator.onLine;
  const stale = Date.now() - state.lastOk > 3 * POLL_MS;
  el.classList.toggle('offline', offline);
  el.classList.toggle('stale', !offline && stale);
  $('#status-text').textContent = offline ? 'Offline' : state.lastOk ? (stale ? `Updated ${ago(state.lastOk)}` : 'Live') : 'Loading…';
}

// ---------- load ----------
async function refresh() {
  try {
    const r = await fetch('/api/home', { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    const data = await r.json();
    const first = !state.data;
    // Before redrawing: the tile numbers and contents, so changes can be animated.
    const numbers = motion.readNumbers();
    const bodies = {};
    document.querySelectorAll('.tile[data-tile]').forEach((el) => { bodies[el.dataset.tile] = $('[data-body]', el).innerHTML; });
    // Posts we haven't shown before (none count as new on the first load).
    const freshPosts = new Set();
    for (const p of data.feed || []) { if (!first && !state.seen.has(p.id)) freshPosts.add(p.id); state.seen.add(p.id); }
    state.data = data;
    state.lastOk = Date.now();
    const freshAlerts = renderAlerts(data.alerts || []);
    const t = data.tiles || {};
    renderWeather(t.weather); renderRoads(t.roads); renderLifts(t.lifts); renderEvents(data.events); renderSky(data.sky);
    for (const name of ['weather', 'roads', 'lifts']) tileAge(name, t[name]);
    tileAge('events', null);
    if (!state.filter) renderFeed(data.feed || [], freshPosts);
    renderPanel();
    try {
      motion.sweep();
      if (first) { motion.tilesIn(); motion.bee(); } else {
        motion.countUp(numbers);
        motion.sheen(Object.keys(bodies).filter((n) => n !== 'sky' && $(`.tile[data-tile="${n}"] [data-body]`).innerHTML !== bodies[n]));
        const shown = state.filter ? 0 : (data.feed || []).filter((p) => freshPosts.has(p.id) && shownInFeed(p)).length;
        if (shown || freshAlerts) motion.ping();
        motion.newPostsButton(shown);
      }
    } catch { /* animations are decoration only */ }
  } catch {
    // Network or server hiccup: leave the last good screen up, status shows staleness.
  }
  setStatus();
}

function schedule() {
  clearTimeout(state.timer);
  if (document.visibilityState === 'visible') state.timer = setTimeout(async () => { await refresh(); schedule(); }, POLL_MS);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { refresh(); schedule(); } else clearTimeout(state.timer);
});
window.addEventListener('online', () => { refresh(); setStatus(); });
window.addEventListener('offline', setStatus);

// Tapping a tile opens its expanded panel; the panel has a button to filter the feed.
document.querySelectorAll('.tile').forEach((t) => t.addEventListener('click', () => openPanel(t.dataset.tile)));
document.querySelectorAll('.feed-pill').forEach((b) => b.addEventListener('click', () => {
  const cat = b.dataset.cat || null;
  if (cat !== state.filter) setFilter(cat, false);
}));
$('#more').addEventListener('click', () => {
  if (state.feed.length) loadFeed(state.feed.length);
});
// A picture that fails to load (moved, blocked, hotlink-protected) is simply removed.
$('#feed').addEventListener('error', (e) => {
  if (e.target.tagName !== 'IMG') return;
  const post = e.target.closest('.post');
  e.target.closest('.post-img')?.remove();
  post?.classList.remove('has-img', 'featured');
}, true);

$('#feed').addEventListener('click', (e) => {
  const b = e.target.closest('[data-expand]');
  if (!b) return;
  const post = b.closest('.post');
  post.classList.toggle('open');
  b.textContent = post.classList.contains('open') ? 'Less' : 'More';
});
setInterval(setStatus, 15e3);

refresh().then(schedule);

// ---------- expanded tile panel ----------
const panel = $('#panel');
const srcLink = (url, label) => { const u = safeUrl(url); return u ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(label)} ↗</a>` : ''; };
const hourLabel = (t) => new Date(t).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric' });
const dayLabel = (t) => eventTime(t).split(' · ')[0];

function panelWeather(w) {
  if (!w || !w.ok) return unavailable(w?.error);
  const chart = hourlyChart(w.hourly);
  const days = dayRows(w.periods);
  const snow = snowBars(w.periods);
  const periods = (w.periods || []).map((p) => `<div class="p-card period">${wxIcon(p.short, p.isDaytime, 34)}<b>${esc(p.name)}</b>
    <span class="t ${p.isDaytime ? '' : 'night'}">${p.temp ?? '–'}°</span>
    <p>${esc(p.detail || p.short)}</p></div>`).join('');
  return `<div class="p-card p-now">${wxIcon(w.short, nowIsDay(w), 64)}<div class="big">${w.temp ?? '–'}°<small>${esc(w.unit || 'F')}</small></div>
      <div class="p-now-text"><div><b>${esc(w.short)}</b></div>
      <div class="muted">${w.hi != null ? `High ${w.hi}°` : ''}${w.hi != null && w.lo != null ? ' · ' : ''}${w.lo != null ? `Low ${w.lo}°` : ''}${w.wind ? ` · Wind ${esc(w.wind)}` : ''}</div>
      ${w.snow ? `<div><span class="snowline">❄ ${esc(w.snow)} new snow</span></div>` : ''}</div></div>
    ${chart ? `<h3>Next 24 hours</h3><div class="p-card wx-chart-card">${chart}</div>` : ''}
    ${days ? `<h3>Next 7 days</h3><div class="p-card wx-days-card">${days}</div>` : ''}
    ${snow ? `<h3>Snow expected</h3><div class="p-card">${snow}</div>` : ''}
    ${periods ? `<h3>Forecast details</h3>${periods}` : ''}
    <h3>Forecast check</h3>${checkPanel(w.check)}
    <div class="p-actions">${srcLink(w.link, 'Full forecast at weather.gov')}<button data-filter="weather">Weather posts</button></div>`;
}

function panelRoads(r) {
  if (!r) return unavailable();
  const routes = (r.routes || []).map((x) => {
    const lines = [
      ...(x.events || []).map((e) => `<li>${esc(e.title)}${e.summary ? `<small>${esc(e.summary)}</small>` : ''}</li>`),
      ...(x.conditions || []).map((c) => `<li>${esc(c)}</li>`),
    ].join('');
    return `<div class="p-card p-route"><div class="p-route-head"><span class="dot ${esc(x.level)}"></span><b>${esc(x.label)}</b>${x.note ? `<span class="note">${esc(x.note)}</span>` : ''}</div>
      ${lines ? `<ul>${lines}</ul>` : `<div class="status">${esc(x.status)}</div>`}</div>`;
  }).join('');
  return `<div class="roads-map-wrap"><div class="roads-map" id="roads-map-slot"></div>
      <div class="map-legend"><span><i class="lg ok"></i>Open</span><span><i class="lg caution"></i>Caution</span><span><i class="lg closed"></i>Closed</span><span class="muted">Tap a line or dot for details</span></div></div>
    ${r.error ? `<div class="p-card tile-error">${esc(r.error)}</div>` : ''}${routes}
    <div class="p-actions">${srcLink(r.link, r.linkText || 'Live map at COtrip')}<button data-filter="roads">Road posts</button></div>
    ${r.disclaimer ? `<p class="p-fine"><strong>Road data source:</strong> ${esc(r.disclaimer)}</p>` : ''}`;
}

/** When the resort's own numbers disagree (more overnight than in 24 hours), say they're the resort's, not ours. */
function resortNote(r) {
  if (r.overnight == null || r.new24 == null || r.overnight <= r.new24) return '';
  return `<p class="p-fine p-resort-note">Shown as the resort reports them. Their overnight and 24-hour totals don't always line up.</p>`;
}

function panelLifts(l) {
  const list = resortsIn(l);
  if (!list.length) return unavailable(l?.error);
  const stat = (v, label, suffix = '"') => (v == null ? '' : `<div class="p-card"><b>${v}${suffix}</b><span>${label}</span></div>`);
  const ratio = (a, b, label) => (a == null ? '' : `<div class="p-card"><b>${a}${b != null ? `<small class="muted">/${b}</small>` : ''}</b><span>${label}</span>
    ${b ? `<div class="meter"><i data-pct="${Math.round((100 * a) / b)}"></i></div>` : ''}</div>`);
  const one = (r) => {
    const name = esc(r.name || r.sourceLabel || 'The resort');
    if (!r.ok) return `<h3 class="p-mountain">${name}</h3>${unavailable(r.error)}<div class="p-actions">${srcLink(r.link, 'Snow report')}</div>`;
    const updated = r.sourceAt ? `<span class="muted"> · updated ${esc(clock(r.sourceAt))}</span>` : '';
    return `<h3 class="p-mountain">${name}${updated}</h3>
    <h4>Snow</h4><div class="p-stats">${stat(r.overnight, 'Overnight')}${stat(r.new24, 'Last 24 hours')}${stat(r.new48, 'Last 48 hours')}${stat(r.new72, 'Last 72 hours')}${stat(r.new7d, 'Last 7 days')}</div>${resortNote(r)}
    <h4>On the ground</h4><div class="p-stats">${stat(r.base, 'Base depth')}${stat(r.season, 'Season total')}${r.condition ? `<div class="p-card"><b class="p-word">${esc(r.condition)}</b><span>Snow condition</span></div>` : ''}</div>
    <h4>On the mountain</h4><div class="p-stats">${ratio(r.liftsOpen, r.liftsTotal, 'Lifts open')}${ratio(r.trailsOpen, r.trailsTotal, 'Runs open')}</div>
    <div class="p-actions">${srcLink(r.link, `Full report at ${r.sourceLabel || 'the resort'}`)}</div>`;
  };
  return `${list.map(one).join('')}<div class="p-actions"><button data-filter="lifts">Snow posts</button></div>`;
}

const dayKey = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: TZ });
let calOffset = 0; // months from the current one

function calendarHtml(events) {
  const has = new Map();
  for (const e of events) { const k = dayKey(e.startsAt); has.set(k, (has.get(k) || 0) + 1); }
  const today = dayKey(Date.now());
  const [ty, tm] = today.split('-').map(Number);
  const first = new Date(Date.UTC(ty, tm - 1 + calOffset, 1));
  const y = first.getUTCFullYear(), m = first.getUTCMonth() + 1;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lastKey = dayKey(Date.now() + 30 * 86400e3);
  const pad = (n) => String(n).padStart(2, '0');
  let cells = '<span></span>'.repeat(first.getUTCDay());
  for (let d = 1; d <= days; d++) {
    const k = `${y}-${pad(m)}-${pad(d)}`;
    const n = has.get(k) || 0;
    const cls = [k === today ? 'today' : '', n ? 'has' : '', k < today ? 'past' : ''].join(' ').trim();
    cells += n
      ? `<button class="${cls}" data-day="${k}" aria-label="${esc(dayLabel(Date.parse(`${k}T12:00:00-07:00`)))}: ${n} event${n > 1 ? 's' : ''}">${d}<i></i></button>`
      : `<span class="${cls}">${d}</span>`;
  }
  const title = first.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const canNext = `${y}-${pad(m)}-${pad(days)}` < lastKey;
  return `<div class="p-card cal">
    <div class="cal-head"><button data-cal="-1" aria-label="Previous month" ${calOffset <= 0 ? 'disabled' : ''}>‹</button><b>${esc(title)}</b><button data-cal="1" aria-label="Next month" ${canNext ? '' : 'disabled'}>›</button></div>
    <div class="cal-grid cal-dow"><span>S</span><span>M</span><span>T</span><span>W</span><span>T</span><span>F</span><span>S</span></div>
    <div class="cal-grid">${cells}</div></div>`;
}

function panelEvents(events) {
  if (!events?.length) return '<div class="p-card tile-error">Nothing listed for the next few weeks.</div>';
  let lastDay = '';
  return calendarHtml(events) + events.map((e) => {
    const day = dayLabel(e.startsAt);
    const head = day !== lastDay ? `<div class="p-day" id="day-${dayKey(e.startsAt)}">${esc(day)}</div>` : '';
    lastDay = day;
    const time = eventTime(e.startsAt).split(' · ')[1] || 'All day';
    const link = safeUrl(e.link);
    return `${head}<div class="p-card p-event"><time>${esc(time)}</time><div>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(e.title)}</a>` : `<b>${esc(e.title)}</b>`}
      ${e.summary ? `<small>${esc(e.summary)}</small>` : ''}<small>${esc(e.sourceLabel)}</small></div></div>`;
  }).join('') + '<div class="p-actions"><button data-filter="events">Event posts</button></div>';
}

// ---------- roads map (Leaflet + OpenStreetMap, loaded only when needed) ----------
let leafletReady = null;
let roadsMap = null, roadsLayer = null;
function loadLeaflet() {
  leafletReady ||= new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = '/vendor/leaflet/leaflet.css';
    document.head.append(css);
    const js = document.createElement('script');
    js.src = '/vendor/leaflet/leaflet.js';
    js.onload = () => resolve(window.L);
    js.onerror = () => { leafletReady = null; reject(new Error('map failed to load')); };
    document.head.append(js);
  });
  return leafletReady;
}
const LEVEL_COLOR = { ok: '#3d7a4f', caution: '#c27c12', closed: '#a5432a', unknown: '#8a8478' };

async function drawRoadsMap(r) {
  const el = $('#roads-map');
  if (!el || !r) return;
  let L;
  try { L = await loadLeaflet(); } catch { el.innerHTML = '<div class="tile-error map-err">The map could not load. Use the live map link below.</div>'; return; }
  if (!roadsMap || roadsMap.getContainer() !== el) {
    roadsMap?.remove();
    roadsMap = L.map(el, { scrollWheelZoom: false, zoomSnap: 0.5 }).setView(r.center || [37.94, -107.81], 9);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 17,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    }).addTo(roadsMap);
    roadsLayer = L.layerGroup().addTo(roadsMap);
    roadsMap.fitAfterOpen = true;
  }
  roadsLayer.clearLayers();
  const bounds = [];
  const add = (geo, level, html, weight, opacity = 0.9) => {
    for (const path of geo || []) {
      const color = LEVEL_COLOR[level] || LEVEL_COLOR.unknown;
      const layer = path.length === 1
        ? L.circleMarker(path[0], { radius: 8, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 })
        : L.polyline(path, { color, weight, opacity, lineCap: 'round' });
      layer.bindPopup(html).addTo(roadsLayer);
      bounds.push(...path);
    }
  };
  // Every followed highway, in its overall color (green when clear), under the reported stretches.
  for (const route of r.routes || []) {
    add(route.shape, route.level, `<b>${esc(route.label)}</b>${route.note ? ` · ${esc(route.note)}` : ''}<br>${esc(route.status || '')}`, 4, route.level === 'ok' ? 0.85 : 0.5);
  }
  for (const route of r.routes || []) {
    for (const s of route.segments || []) add(s.geo, s.level, `<b>${esc(route.label)}</b><br>${esc(s.text)}`, 5);
  }
  for (const route of r.routes || []) {
    for (const e of route.events || []) add(e.geo, e.level, `<b>${esc(route.label)}</b><br>${esc(e.title)}${e.summary ? `<br><small>${esc(e.summary)}</small>` : ''}`, 7);
  }
  setTimeout(() => {
    roadsMap.invalidateSize();
    if (roadsMap.fitAfterOpen && bounds.length) roadsMap.fitBounds(bounds, { padding: [24, 24], maxZoom: 12 });
    roadsMap.fitAfterOpen = false;
  }, 250);
}


// ---------- compare towns (icon on Weather and Lifts & Snow) ----------
// The table lists the towns this visitor picked in Preferences > Compare with.
// The pick is saved on this device for this town site; until they choose, towns
// within ~150 miles are on. The town you're on is always shown.
const COMPARE_KEY = 'buzz-compare';
const cmp = { data: null, at: 0, loading: null, error: false, sort: { weather: ['hi', -1], lifts: ['new24', -1] } };
function loadCompare() {
  if (cmp.data && Date.now() - cmp.at < 60e3) return Promise.resolve(cmp.data);
  if (!cmp.loading) {
    cmp.loading = fetch('/api/compare').then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
      .then((d) => { cmp.data = d; cmp.at = Date.now(); cmp.error = false; return d; })
      .catch((e) => { cmp.error = !cmp.data; throw e; })
      .finally(() => { cmp.loading = null; });
  }
  return cmp.loading;
}
/** Load (or refresh) the compare data, then redraw the panel if it needs it. */
function ensureCompare() {
  loadCompare().then(() => {}, () => {}).then(() => {
    if (openTile && (openTile.startsWith('compare-') || openTile === 'prefs')) renderPanel();
  });
}
function savedPicks() {
  try { const v = JSON.parse(localStorage.getItem(COMPARE_KEY)); return Array.isArray(v) ? new Set(v) : null; } catch { return null; }
}
function isPicked(t, saved = savedPicks()) {
  if (t.id === cmp.data?.here) return true;
  return saved ? saved.has(t.id) : !!t.nearby;
}
function setPicked(id, on) {
  const saved = savedPicks();
  const ids = new Set((cmp.data?.towns || []).filter((t) => isPicked(t, saved)).map((t) => t.id));
  if (on) ids.add(id); else ids.delete(id);
  ids.delete(cmp.data?.here);
  try { localStorage.setItem(COMPARE_KEY, JSON.stringify([...ids])); } catch { /* storage blocked: nothing saved */ }
  window.dispatchEvent(new Event('buzz-prefs'));
}
function resetPicks() { try { localStorage.removeItem(COMPARE_KEY); } catch { /* storage blocked */ } window.dispatchEvent(new Event('buzz-prefs')); }

const deg = (v) => (v == null ? '–' : `${Math.round(v)}°`);
const inch = (v) => (v == null ? '–' : `${v}″`);
const frac = (a, b) => (a == null ? '–' : b ? `${a}/${b}` : String(a));
const weekday = (t) => new Date(t).toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short' });
const milesText = (t) => (t.id === cmp.data?.here ? 'This town' : t.distanceMi != null ? `${t.distanceMi} mi` : '');

/** Columns for each table: key, header, value for sorting (higher is better), and the text shown. */
function compareCols(kind, rows) {
  if (kind === 'lifts') {
    return [
      { k: 'new24', h: '24 hr', v: (r) => r.new24, f: (r) => inch(r.new24) },
      { k: 'new48', h: '48 hr', v: (r) => r.new48, f: (r) => inch(r.new48) },
      { k: 'new7d', h: '7 day', v: (r) => r.new7d, f: (r) => inch(r.new7d) },
      { k: 'base', h: 'Base', v: (r) => r.base, f: (r) => inch(r.base) },
      { k: 'season', h: 'Season', v: (r) => r.season, f: (r) => inch(r.season) },
      { k: 'lifts', h: 'Lifts', v: (r) => r.liftsOpen, f: (r) => frac(r.liftsOpen, r.liftsTotal) },
      { k: 'runs', h: 'Runs', v: (r) => r.trailsOpen, f: (r) => frac(r.trailsOpen, r.trailsTotal) },
    ];
  }
  // Day columns follow this town's forecast; other towns are matched by date.
  const here = rows.find((r) => r.town.id === cmp.data.here) || rows[0];
  const days = (here?.w?.days || []).slice(0, 3);
  const dayFor = (r, d, i) => (d.start ? r.w?.days?.find((x) => x.start && dayKey(x.start) === dayKey(d.start)) : r.w?.days?.[i]);
  return [
    { k: 'temp', h: 'Now', v: (r) => r.w?.temp, f: (r) => deg(r.w?.temp) },
    { k: 'hi', h: 'High', v: (r) => r.w?.hi, f: (r) => deg(r.w?.hi) },
    { k: 'lo', h: 'Low', v: (r) => r.w?.lo, f: (r) => deg(r.w?.lo) },
    ...days.map((d, i) => ({ k: `d${i}`, h: d.start ? weekday(d.start) : String(d.name || '').slice(0, 3), v: (r) => dayFor(r, d, i)?.temp, f: (r) => deg(dayFor(r, d, i)?.temp) })),
    // Snow: sooner sorts first; no snow in the forecast sorts last.
    { k: 'snow', h: 'Snow', best: false, v: (r) => (r.w?.snow?.start ? -r.w.snow.start : null), f: (r) => (r.w?.snow ? (r.w.snow.start ? `${weekday(r.w.snow.start)}${/night/i.test(r.w.snow.name) ? ' night' : ''}` : r.w.snow.name) : 'None') },
  ];
}

function compareTable(kind) {
  if (!cmp.data) {
    ensureCompare();
    return cmp.error ? unavailable("Couldn't load the other towns. Try again in a minute.") : '<div class="skeleton"></div>';
  }
  if (Date.now() - cmp.at > 60e3) ensureCompare();
  const saved = savedPicks();
  const towns = cmp.data.towns.filter((t) => isPicked(t, saved));
  const rows = kind === 'lifts'
    ? towns.flatMap((t) => t.resorts.map((r) => ({ town: t, r, name: r.name })))
    : towns.filter((t) => t.weather).map((t) => ({ town: t, w: t.weather, name: t.name }));
  const others = towns.length - 1;
  const lead = `<div class="cmp-lead"><span>${others ? `${others} other town${others === 1 ? '' : 's'} picked` : 'No other towns picked yet'}</span><button class="cmp-edit" data-cmp-edit>Edit towns</button></div>`;
  if (!rows.length || (rows.length === 1 && !others)) {
    const msg = kind === 'lifts' ? 'None of your picked towns have a ski area report yet. Add more towns to compare.' : 'Pick some towns to compare with.';
    return `${lead}<div class="cmp-scroll"><p class="cmp-none">${esc(msg)}</p></div>`;
  }
  const cols = compareCols(kind, rows);
  const [sk, dir] = cmp.sort[kind];
  const byName = sk === 'name';
  const col = byName ? null : cols.find((c) => c.k === sk) || cols[0];
  const val = (r, c) => { const v = c.v(kind === 'lifts' ? r.r : r); return Number.isFinite(v) ? v : null; };
  rows.sort((a, b) => {
    if (byName) return a.name.localeCompare(b.name) * dir;
    const x = val(a, col), y = val(b, col);
    if (x == null || y == null) return (x == null) - (y == null) || a.name.localeCompare(b.name);
    return (y - x) * -dir || a.name.localeCompare(b.name);
  });
  // Per column, only when the values differ: ski areas mark the most (green);
  // weather marks the warmest red and the coldest blue.
  const range = new Map(cols.filter((c) => c.best !== false).map((c) => {
    const vals = rows.map((r) => val(r, c)).filter((v) => v != null);
    return [c.k, vals.length > 1 && new Set(vals).size > 1 ? { max: Math.max(...vals), min: Math.min(...vals) } : null];
  }));
  const head = `<tr><th scope="col"${byName ? ` aria-sort="${dir > 0 ? 'ascending' : 'descending'}"` : ''}><button data-sort="name">${kind === 'lifts' ? 'Ski area' : 'Town'}</button></th>${cols.map((c) => `<th scope="col"${c.k === col?.k ? ` aria-sort="${dir < 0 ? 'descending' : 'ascending'}"` : ''}><button data-sort="${c.k}">${esc(c.h)}</button></th>`).join('')}</tr>`;
  const body = rows.map((r) => {
    const here = r.town.id === cmp.data.here;
    const sub = kind === 'lifts' ? [r.town.name, milesText(r.town)].filter(Boolean).join(' · ') : milesText(r.town);
    const name = here ? `<b>${esc(r.name)}</b>` : `<a href="${esc(safeUrl(r.town.url) || '#')}">${esc(r.name)}</a>`;
    const cells = cols.map((c) => {
      const v = val(r, c);
      const rg = range.get(c.k);
      const cls = v == null ? ' class="dim"'
        : rg && v === rg.max ? (kind === 'lifts' ? ' class="best"' : ' class="hot"')
          : rg && v === rg.min && kind !== 'lifts' ? ' class="cold"' : '';
      return `<td${cls}>${esc(c.f(kind === 'lifts' ? r.r : r))}</td>`;
    }).join('');
    return `<tr${here ? ' class="here"' : ''}><td>${name}<small>${esc(sub)}</small></td>${cells}</tr>`;
  }).join('');
  const missing = kind === 'lifts' ? towns.filter((t) => !t.resorts.length).map((t) => t.name) : towns.filter((t) => !t.weather).map((t) => t.name);
  const note = kind === 'lifts'
    ? `From each ski area's own snow report. Green marks the most.${missing.length ? ` No ski area report for ${missing.join(', ')}.` : ''}`
    : `National Weather Service forecasts for each town. In each column, red marks the warmest and blue the coldest.${missing.length ? ` No forecast right now for ${missing.join(', ')}.` : ''}`;
  return `${lead}<div class="cmp-scroll"><table class="cmp">${head}${body}</table></div><p class="prefs-note">${esc(note)} Tap a column to sort, or a town to open its page.</p>`;
}
const panelCompareWeather = () => compareTable('weather');
const panelCompareLifts = () => compareTable('lifts');

// ---------- towns (Settings): pin and compare in one list ----------
// Pins are shared with the header picker and thetown.buzz (towns.js, window.BUZZ_PINS);
// compare picks are this town site's (savedPicks above).
const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg>';
function townsPrefsHtml() {
  const P = window.BUZZ_PINS;
  const intro = `<p class="prefs-note prefs-lead">${STAR.replace('<svg', '<svg class="inline-star"')} Pin puts a town first in the town picker on every town site. Compare adds it to the tables behind the compare icon on Weather and Lifts &amp; Snow.</p>`;
  if (!cmp.data) {
    ensureCompare();
    return `${intro}<div class="toggles"><p class="cmp-none">${cmp.error ? "Couldn't load the town list. Try again in a minute." : 'Loading towns…'}</p></div>`;
  }
  const saved = savedPicks();
  const pins = new Set(P ? P.list() : []);
  const groups = new Map();
  for (const t of cmp.data.towns) {
    const g = t.stateName || 'Other';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(t);
  }
  const showStates = groups.size > 1;
  const row = (t) => {
    const here = t.id === cmp.data.here;
    const what = t.resorts.length ? t.resorts.map((r) => r.name).join(', ') : 'Weather only';
    const sub = here ? 'This town' : [milesText(t), what].filter(Boolean).join(' · ');
    const pinned = pins.has(t.id);
    return `<div class="town-row" data-q="${esc(`${t.name} ${t.state} ${t.stateName}`.toLowerCase())}">
      <span>${esc(t.name)}<small>${esc(sub)}</small></span>
      ${P ? `<button class="town-pin" aria-pressed="${pinned}" data-pin-town="${esc(t.id)}" aria-label="${pinned ? 'Unpin' : 'Pin'} ${esc(t.name)}" title="${pinned ? 'Pinned' : 'Pin'}">${STAR}</button>` : ''}
      <button class="town-cmp" role="checkbox" aria-checked="${isPicked(t, saved)}" data-cmp-town="${esc(t.id)}"${here ? ' disabled title="Always compared"' : ''}>Compare</button>
    </div>`;
  };
  const list = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([g, ts]) => `<div data-town-group>${showStates ? `<p class="cmp-state">${esc(g)}</p>` : ''}${ts.map(row).join('')}</div>`).join('');
  const search = cmp.data.towns.length > 8 ? '<input class="cmp-search" type="search" id="town-search" placeholder="Search towns" aria-label="Search towns" autocomplete="off">' : '';
  const count = pins.size ? `${pins.size} pinned` : 'None pinned yet';
  return `${intro}${search}<div class="toggles town-list">${list}</div>
    <p class="prefs-note">${esc(count)}. <button class="prefs-reset" data-cmp-reset>Reset Compare to towns within ${cmp.data.nearbyMi} miles</button></p>`;
}
/** Redraw Settings and keep the town search as it was. */
function redrawKeepingSearch() {
  const q = $('#town-search', panel)?.value || '';
  const body = $('#panel-body');
  const top = body.scrollTop;
  renderPanel();
  body.scrollTop = top;
  const box = $('#town-search', panel);
  if (box && q) { box.value = q; box.dispatchEvent(new Event('input', { bubbles: true })); }
}
// A pin changed (here, in the picker, or on another tab's page): redraw Settings if open.
window.addEventListener('buzz-pins', () => { if (openTile === 'prefs') redrawKeepingSearch(); });

// ---------- preferences ----------
const THEME_INFO = [
  ['lake', 'Blue Lake', 'Alpine blue with gold'],
  ['trailhead', 'Trailhead', 'Forest green and amber'],
  ['aspen', 'Aspen', 'Burnt orange and gold'],
  ['columbine', 'Columbine', 'Purple with gold'],
];
const currentTheme = () => document.documentElement.dataset.palette || 'lake';
const themeInfo = () => window.BUZZ_THEME || { key: 'buzz-theme', townDefault: 'lake' };
function setTheme(t) {
  document.documentElement.dataset.palette = t;
  // Saved for this town only. Picking the town's own colors clears the pick, so the
  // town keeps following its default if that changes later.
  const { key, townDefault } = themeInfo();
  try {
    if (t === townDefault) localStorage.removeItem(key); else localStorage.setItem(key, t);
  } catch { /* storage blocked: applies for this visit only */ }
  const m = document.querySelector('meta[name="theme-color"]');
  if (m && window.BUZZ_THEMES?.[t]) m.content = window.BUZZ_THEMES[t];
  window.dispatchEvent(new Event('buzz-prefs'));
}
// ---------- account (Settings) ----------
// Sign-in and sync live in account.js (window.BUZZ_ACCOUNT); this draws the Settings part.
const acctUi = { msg: '', email: '', busy: false, confirmDelete: false, openedAt: Date.now() };
const A = () => window.BUZZ_ACCOUNT;
const signedIn = () => !!A()?.state().signedIn;
function accountPrefsHtml() {
  const a = A()?.state();
  if (!a || !a.loaded || !a.open) return '';
  const msg = `<p class="acct-msg" role="status">${esc(acctUi.msg)}</p>`;
  const dis = acctUi.busy ? ' disabled' : '';
  const head = '<h3 id="prefs-account">Account</h3>';
  if (a.signedIn) {
    const when = (t) => { const days = Math.floor((Date.now() - t) / 86400e3); return days < 1 ? 'today' : days < 2 ? 'yesterday' : new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
    const devs = (a.devices || []).map((d) => `<li>${esc(d.label)} <small>${d.current ? '(this device)' : `(last used ${esc(when(d.lastSeen))})`}</small></li>`).join('');
    const manage = acctUi.manage ? `<div class="acct-manage">
      ${devs ? `<p class="acct-devs-title">Signed in on</p><ul class="acct-devs">${devs}</ul>` : ''}
      <p class="prefs-links">
        <button class="res-btn" data-acct="signout"${dis}>Sign out</button>
        ${(a.devices || []).length > 1 ? `<button class="res-btn" data-acct="signout-all"${dis}>Sign out everywhere</button>` : ''}
        <a class="res-btn" href="/api/account/export" download>Download my data</a>
      </p>
      <p class="prefs-links"><button class="acct-delete${acctUi.confirmDelete ? ' armed' : ''}" data-acct="delete"${dis}>${acctUi.confirmDelete ? 'Tap again to delete your account for good' : 'Delete my account'}</button></p>
    </div>` : '';
    return `${head}<div class="toggles"><div class="acct-row"><span>Signed in as <strong>${esc(a.email)}</strong><small>Your settings here sync to every device you sign in on.</small></span>
      <button class="res-btn" data-acct="manage" aria-expanded="${!!acctUi.manage}">${acctUi.manage ? 'Done' : 'Manage'}</button></div></div>
      ${manage}${msg}`;
  }
  if (a.step === 'code') {
    return `${head}
    <p class="prefs-note prefs-lead">We emailed a 6-digit code to <strong>${esc(a.pendingEmail)}</strong>. Type it here, or tap the button in the email. It works for 15 minutes.</p>
    <form class="acct-form" data-acct-form="verify">
      <div class="daily-row"><label class="sr-only" for="acct-code">Code</label>
        <input id="acct-code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" maxlength="7" placeholder="123456" value="${esc(acctUi.code || '')}" required>
        <button class="push-btn" type="submit"${dis}>${acctUi.busy ? 'Checking…' : 'Sign in'}</button></div>
    </form>
    <p class="prefs-links"><button class="prefs-reset" data-acct="back">Use a different email</button></p>
    ${msg}`;
  }
  if (!acctUi.form) {
    return `${head}<div class="toggles"><div class="acct-row"><span>Not signed in<small>Sign in to keep your hearts, pinned towns and settings on every device. No password needed.</small></span>
      <button class="push-btn" data-acct="form">Sign in</button></div></div>${msg}`;
  }
  return `${head}
    <p class="prefs-note prefs-lead">Type your email and we'll send you a 6-digit code. No password needed. Without an account, everything stays on this device. <a href="/privacy">Privacy</a></p>
    <form class="acct-form" data-acct-form="start">
      <div class="daily-row"><label class="sr-only" for="acct-email">Email</label>
        <input id="acct-email" name="email" type="email" autocomplete="email" placeholder="you@example.com" value="${esc(acctUi.email || '')}" required>
        <button class="push-btn" type="submit"${dis}>${acctUi.busy ? 'Sending…' : 'Email me a code'}</button></div>
      <input class="sr-only" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">
    </form>
    ${msg}`;
}
const DAILY_TIMES = ['05:00', '06:00', '07:00', '08:00']; // same as SEND_TIMES in src/newsletter.js
// The Daily Buzz for this town: a switch when signed in (the address is already proven),
// otherwise a link to the sign-up page with its confirm email.
function dailyPrefsHtml() {
  const a = A()?.state();
  if (!a?.loaded || !a.dailyOpen) return '';
  const town = document.body.dataset.townName || 'this town';
  if (a.signedIn) {
    const on = a.daily === 'active';
    const note = a.daily === 'blocked' ? "Our emails to this address didn't get through, so we stopped. Email feedback@thetown.buzz to turn it back on."
      : on ? `Every morning to ${a.email}. Every email has a one-click unsubscribe.` : `A short morning email about ${town}: alerts, weather, roads, snow and today's events.`;
    const label = (t) => { const h = Number(t.slice(0, 2)); return `${h % 12 || 12} AM`; };
    const time = on ? `<label class="acct-row daily-time-row"><span>Arrives at<small>${esc(town)} time. Changes start with the next email.</small></span>
      <select data-daily-time${acctUi.busy ? ' disabled' : ''}>${DAILY_TIMES.map((t) => `<option value="${t}"${t === a.dailyTime ? ' selected' : ''}>${label(t)}</option>`).join('')}
      ${a.dailyTime && !DAILY_TIMES.includes(a.dailyTime) ? `<option value="" selected>${esc(a.dailyTime)}</option>` : ''}</select></label>` : '';
    return `<button class="toggle" role="switch" aria-checked="${on}" data-daily${acctUi.busy || a.daily === 'blocked' ? ' disabled' : ''}>
      <span>Daily Buzz email<small>${esc(note)}</small></span><i class="switch" aria-hidden="true"></i></button>${time}`;
  }
  return `<div class="acct-row"><span>Daily Buzz email<small>A short morning email about ${esc(town)}. Sign in above to turn it on with one tap.</small></span>
    <a class="res-btn" href="/daily">Sign up</a></div>`;
}
async function accountAction(fn, after = '') {
  acctUi.busy = true; acctUi.msg = ''; renderPanel();
  try { await fn(); acctUi.msg = after; } catch (x) { acctUi.msg = x.message; }
  acctUi.busy = false; acctUi.confirmDelete = false;
  if (openTile === 'prefs') renderPanel();
}
// Sign-in state changed, or another device's settings arrived: redraw what depends on them.
window.addEventListener('buzz-account', () => { if (openTile === 'prefs') renderPanel(); });
window.addEventListener('buzz-synced', () => {
  if (!state.filter) renderFeed(state.data?.feed || []);
  if (openTile === 'prefs') renderPanel();
});

const PREFS_SECTIONS = [['prefs-account', 'Account'], ['prefs-notify', 'Notifications'], ['prefs-look', 'Look'], ['prefs-home', 'Home screen'], ['prefs-towns', 'Towns'], ['prefs-help', 'Help']];
function panelPrefs() {
  const cur = currentTheme();
  const { townDefault } = themeInfo();
  const town = document.body.dataset.townName || 'this town';
  const where = signedIn() ? 'Synced to your account.' : 'Saved on this device.';
  const account = accountPrefsHtml();
  const jump = PREFS_SECTIONS.filter(([id]) => id !== 'prefs-account' || account)
    .map(([id, label]) => `<button class="prefs-jump-btn" data-jump="${id}">${esc(label)}</button>`).join('');
  const nameOf = (id) => THEME_INFO.find((x) => x[0] === id)?.[1] || id;
  return `<nav class="prefs-jump" aria-label="Settings sections">${jump}</nav>
    ${account}
    <h3 id="prefs-notify">Notifications</h3>
    <div class="toggles notify-list">${pushPrefsHtml()}${dailyPrefsHtml()}</div>
    <h3 id="prefs-look">Look</h3>
    <div class="swatches" role="radiogroup" aria-label="Color theme">${THEME_INFO.map(([id, name]) => `
      <button class="swatch-opt" role="radio" aria-checked="${id === cur}" data-theme="${id}"><span class="swatch sw-${id}"><i></i><i></i><i></i></span><b>${esc(name)}</b></button>`).join('')}</div>
    <p class="prefs-note">For ${esc(town)} only (its own colors are ${esc(nameOf(townDefault))}). Road and alert colors never change, and dark mode follows your device.</p>
    <h3 id="prefs-home">Home screen</h3>
    <p class="prefs-sub">Tiles</p>
    <div class="toggles">${SHOW_OPTS.map(toggleHtml).join('')}</div>
    <p class="prefs-sub">Topics in the live feed</p>
    <div class="toggles">${FEED_OPTS.map(toggleHtml).join('')}</div>
    <p class="prefs-note">Emergency and weather warnings in the red banner always show. ${where}</p>
    <h3 id="prefs-towns">Towns</h3>
    ${townsPrefsHtml()}
    <h3 id="prefs-help">Help</h3>
    <p class="prefs-links"><a class="push-btn" href="${esc(document.body.dataset.feedbackUrl || '')}">Send feedback</a>
      <a class="res-btn" href="${esc(document.body.dataset.supportUrl || '')}">Report a problem</a>
      <a class="res-btn" href="/privacy">Privacy</a></p>
    <p class="prefs-note">Ideas, a missing place or something that bugs you: we read every one.</p>`;
}
const SHOW_OPTS = [
  ['weather', 'Weather tile'], ['roads', 'Roads tile'], ['lifts', 'Lifts & Snow tile'], ['events', 'Events tile'], ['sky', 'Sun & Moon tile'],
  ['feed', 'Live feed'],
];
const FEED_OPTS = [
  ['feed-weather', 'Weather'], ['feed-roads', 'Roads'], ['feed-lifts', 'Snow report'], ['feed-events', 'Events'],
  ['feed-town', 'Town and County news'], ['feed-news', 'Local news'],
];
function toggleHtml([key, label]) {
  const on = !hidden().has(key);
  return `<button class="toggle" role="switch" aria-checked="${on}" data-toggle="${esc(key)}"><span>${esc(label)}</span><i class="switch" aria-hidden="true"></i></button>`;
}

const panelSky = (s) => (s?.ok ? skyPanel(s, state.data?.town?.name) : unavailable(s?.error));
const PANELS = { weather: panelWeather, roads: panelRoads, lifts: panelLifts, events: panelEvents, sky: panelSky, prefs: panelPrefs, 'compare-weather': panelCompareWeather, 'compare-lifts': panelCompareLifts };
let openTile = null;
let closing = false;

function renderPanel() {
  if (!openTile || !state.data) return;
  const t = state.data.tiles || {};
  const data = openTile === 'events' ? state.data.events : openTile === 'sky' ? state.data.sky : t[openTile];
  const body = $('#panel-body');
  const scroll = body.scrollTop;
  const liveMap = $('#roads-map', body);
  body.innerHTML = PANELS[openTile](data);
  const slot = $('#roads-map-slot', body);
  if (slot) {
    if (liveMap) slot.replaceWith(liveMap); else slot.id = 'roads-map';
    drawRoadsMap(data);
  }
  body.scrollTop = scroll;
  body.querySelectorAll('[data-pct]').forEach((i) => { i.style.width = `${i.dataset.pct}%`; }); // CSP: no inline style attributes
  body.querySelectorAll('[data-left]').forEach((i) => { i.style.left = `${i.dataset.left}%`; i.style.right = `${i.dataset.right}%`; });
  body.querySelectorAll('[data-h]').forEach((i) => { i.style.height = `${i.dataset.h}%`; });
  body.querySelectorAll('[data-x]').forEach((i) => { i.style.left = `${i.dataset.x}%`; if (i.dataset.y) i.style.top = `${i.dataset.y}%`; });
  const src = $(`.tile[data-tile="${openTile}"] [data-age]`);
  const meta = tileMeta[openTile];
  const checked = meta?.checked ? `checked ${ago(meta.checked)}` : '';
  $('#panel-age').textContent = meta?.source ? `${SRC_SHORT[openTile]} updated ${clock(meta.source)}` : (meta?.stale ? src.textContent : checked);
  $('#panel-age').className = meta?.stale ? 'tile-age stale' : 'tile-age';
  $('#panel-age').title = src ? src.title : '';
}

function openPanel(name) {
  if (name !== openTile) calOffset = 0;
  openTile = name;
  $('#panel-title').textContent = CATEGORY_LABEL[name];
  $('#panel-body').scrollTop = 0;
  renderPanel();
  panel.classList.remove('closing');
  panel.style.transform = '';
  if (!panel.open) panel.showModal();
  document.documentElement.classList.add('panel-open');
  history.pushState({ panel: name }, '');
}

function closePanel(fromHistory = false) {
  if (!panel.open || closing) return;
  closing = true;
  const done = () => {
    closing = false;
    panel.classList.remove('closing');
    panel.style.transform = '';
    panel.close();
    document.documentElement.classList.remove('panel-open');
    (openTile === 'prefs' ? $('#prefs-btn') : openTile.startsWith('compare-') ? $(`[data-compare="${openTile.slice(8)}"]`) : $(`.tile[data-tile="${openTile}"]`))?.focus();
    openTile = null;
  };
  if (!fromHistory && history.state?.panel) history.back();
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return done();
  panel.classList.add('closing');
  setTimeout(done, 170);
}

document.querySelectorAll('.tile-expand').forEach((b) => b.addEventListener('click', () => openPanel(b.dataset.open)));
document.querySelectorAll('.tile-compare').forEach((b) => b.addEventListener('click', () => openPanel(`compare-${b.dataset.compare}`)));
$('#panel-close').addEventListener('click', () => closePanel());
// ---------- round account button (upper right) ----------
// Signed out: a person icon; its menu offers Sign in and Settings. Signed in: the person's
// initials in a circle; its menu shows who's signed in, Settings, Account & devices, Sign out.
// If accounts are off on the server, the button just opens Settings, like the old gear.
const meBtn = $('#prefs-btn');
const meMenu = $('#me-menu');
const PERSON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.6"/><path d="M5 19.5c.9-3.4 3.7-5.2 7-5.2s6.1 1.8 7 5.2"/></svg>';
const ME_ICONS = {
  settings: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>',
  account: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="13" height="9" rx="1.5"/><path d="M7 18h5M18 9h3v10h-3z"/></svg>',
  admin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/></svg>',
  out: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10"/></svg>',
  share: SHARE_SVG,
};
/** "jane.doe@x.com" -> "JD", "michael@x.com" -> "M". */
function initialsOf(email) {
  const parts = String(email || '').split('@')[0].split(/[._\-+\d]+/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] || '?')[0]).toUpperCase();
}
function drawMe() {
  const a = A()?.state();
  const on = !!a?.signedIn;
  meBtn.classList.toggle('signed-in', on);
  const ini = $('#me-initials');
  ini.hidden = !on;
  ini.textContent = on ? initialsOf(a.email) : '';
  const label = on ? `Account: signed in as ${a.email}` : a?.open ? 'Sign in and settings' : 'Settings';
  meBtn.setAttribute('aria-label', label);
  meBtn.title = on ? a.email : a?.open ? 'Sign in' : 'Settings';
  if (!meMenu.hidden) meMenu.innerHTML = meMenuHtml();
}
function meMenuHtml() {
  const a = A()?.state();
  const item = (act, icon, text) => `<button class="me-item" role="menuitem" data-me="${act}">${ME_ICONS[icon]}<span>${text}</span></button>`;
  if (a?.signedIn) {
    return `<div class="me-head"><span class="me-avatar" aria-hidden="true">${esc(initialsOf(a.email))}</span>
      <span><b>Signed in</b><small>${esc(a.email)}</small></span></div>
      ${a.admin ? `<a class="me-item" role="menuitem" href="${esc(a.admin.url)}">${ME_ICONS.admin}<span>${a.admin.role === 'admin' ? 'Admin' : 'Editor pages'}</span></a>` : ''}
      ${item('settings', 'settings', 'Settings')}${item('account', 'account', 'Account &amp; devices')}${item('share', 'share', 'Send to a friend')}
      <div class="me-sep" role="separator"></div>${item('signout', 'out', 'Sign out')}`;
  }
  return `<div class="me-head"><span class="me-avatar guest" aria-hidden="true">${PERSON_SVG}</span>
      <span><b>Not signed in</b><small>Keep your hearts, pinned towns and colors on every device. No password.</small></span></div>
    <button class="me-signin" role="menuitem" data-me="signin">Sign in</button>
    ${item('settings', 'settings', 'Settings')}${item('share', 'share', 'Send to a friend')}`;
}
function setMe(open) {
  meMenu.hidden = !open;
  meBtn.setAttribute('aria-expanded', String(open));
  if (!open) return;
  meMenu.innerHTML = meMenuHtml();
  meMenu.querySelector('[role="menuitem"]')?.focus({ preventScroll: true });
}
// Open Settings at its Account section (the sign-in form, or Manage opened).
function openAccount(signin) {
  if (signin) { acctUi.form = true; acctUi.msg = ''; } else acctUi.manage = true;
  openPanel('prefs');
  if (signin) setTimeout(() => $('#acct-email', panel)?.focus(), 60); // after the menu closes and the panel settles
}
meBtn.addEventListener('click', () => {
  const a = A()?.state();
  if (!a?.open) return openPanel('prefs');
  setMe(meMenu.hidden);
});
meMenu.addEventListener('click', (e) => {
  const b = e.target.closest('[data-me]');
  if (!b) return;
  const what = b.dataset.me;
  setMe(false);
  if (what === 'settings') return openPanel('prefs');
  if (what === 'signin') { window.umami?.track?.('account-menu-signin'); return openAccount(true); }
  if (what === 'account') return openAccount(false);
  if (what === 'share') return shareBuzz('menu');
  if (what === 'signout') return accountAction(() => A().signOut(false), 'Signed out. Your settings stay on this device.');
});
document.addEventListener('click', (e) => { if (!meMenu.hidden && !meMenu.contains(e.target) && !meBtn.contains(e.target)) setMe(false); });
document.addEventListener('keydown', (e) => {
  if (meMenu.hidden) return;
  if (e.key === 'Escape') { setMe(false); meBtn.focus(); return; }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const items = [...meMenu.querySelectorAll('[role="menuitem"]')];
    const i = items.indexOf(document.activeElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  }
});
window.addEventListener('buzz-account', drawMe);
drawMe();
$('#prefs-link').addEventListener('click', (e) => { e.preventDefault(); openPanel('prefs'); });
panel.addEventListener('cancel', (e) => { e.preventDefault(); closePanel(); }); // Esc
panel.addEventListener('change', (e) => {
  const sel = e.target.closest('[data-daily-time]');
  if (sel && A() && sel.value) accountAction(() => A().setDaily(true, sel.value), 'Delivery time saved.');
});
panel.addEventListener('click', (e) => {
  if (e.target === panel) return closePanel(); // tap on the backdrop
  const f = e.target.closest('[data-filter]');
  if (f) { closePanel(); if (state.filter !== f.dataset.filter) setFilter(f.dataset.filter); return; }
  if (e.target.closest('[data-push]')) return togglePush();
  const dl = e.target.closest('[data-daily]');
  if (dl && A() && !dl.disabled) return accountAction(() => A().setDaily(dl.getAttribute('aria-checked') !== 'true'));
  const jb = e.target.closest('[data-jump]');
  if (jb) {
    const h = document.getElementById(jb.dataset.jump);
    const body = $('#panel-body');
    if (h) body.scrollTo({ top: h.offsetTop - body.offsetTop - 8, behavior: 'smooth' });
    return;
  }
  const ac = e.target.closest('[data-acct]');
  if (ac && A()) {
    const what = ac.dataset.acct;
    if (what === 'back') { acctUi.msg = ''; acctUi.code = ''; return A().back(); }
    if (what === 'manage') { acctUi.manage = !acctUi.manage; acctUi.confirmDelete = false; acctUi.msg = ''; return renderPanel(); }
    if (what === 'form') { acctUi.form = true; renderPanel(); return $('#acct-email', panel)?.focus(); }
    if (what === 'signout') return accountAction(() => A().signOut(false), 'Signed out. Your settings stay on this device.');
    if (what === 'signout-all') return accountAction(() => A().signOut(true), 'Signed out on every device.');
    if (what === 'delete') {
      if (!acctUi.confirmDelete) { acctUi.confirmDelete = true; return renderPanel(); }
      return accountAction(() => A().remove(), 'Your account is deleted. Settings stay on this device only.');
    }
  }
  const tg = e.target.closest('[data-toggle]');
  if (tg) {
    const key = tg.dataset.toggle;
    setHidden(key, !hidden().has(key));
    if (key.startsWith('feed-') && !state.filter) renderFeed(state.data?.feed || []);
    return renderPanel();
  }
  const so = e.target.closest('[data-sort]');
  if (so && openTile?.startsWith('compare-')) {
    const kind = openTile.slice(8);
    const [k, d] = cmp.sort[kind];
    // Numbers sort high to low first; town names A to Z.
    cmp.sort[kind] = [so.dataset.sort, so.dataset.sort === k ? -d : so.dataset.sort === 'name' ? 1 : -1];
    return renderPanel();
  }
  if (e.target.closest('[data-cmp-edit]')) {
    openTile = 'prefs';
    $('#panel-title').textContent = CATEGORY_LABEL.prefs;
    history.replaceState({ panel: 'prefs' }, '');
    renderPanel();
    const h = document.getElementById('prefs-towns');
    const body = $('#panel-body');
    if (h) body.scrollTop = h.offsetTop - body.offsetTop - 8;
    return;
  }
  const pt = e.target.closest('.town-pin[data-pin-town]');
  if (pt) { window.BUZZ_PINS?.set(pt.dataset.pinTown, pt.getAttribute('aria-pressed') !== 'true'); return; }
  const ct = e.target.closest('[data-cmp-town]');
  if (ct && !ct.disabled) {
    setPicked(ct.dataset.cmpTown, ct.getAttribute('aria-checked') !== 'true');
    return redrawKeepingSearch();
  }
  if (e.target.closest('[data-cmp-reset]')) { resetPicks(); return redrawKeepingSearch(); }
  const th = e.target.closest('[data-theme]');
  if (th) { setTheme(th.dataset.theme); return redrawKeepingSearch(); }
  const nav = e.target.closest('[data-cal]');
  if (nav) { calOffset = Math.max(0, calOffset + Number(nav.dataset.cal)); return renderPanel(); }
  const day = e.target.closest('[data-day]');
  if (day) {
    const head = document.getElementById(`day-${day.dataset.day}`);
    const body = $('#panel-body');
    if (head) body.scrollTo({ top: head.offsetTop - body.offsetTop - 8, behavior: 'smooth' });
  }
});
panel.addEventListener('submit', (e) => {
  const f = e.target.closest('[data-acct-form]');
  if (!f || !A()) return;
  e.preventDefault();
  if (f.dataset.acctForm === 'start') {
    const email = f.elements.email.value.trim();
    acctUi.email = email;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { acctUi.msg = "That email address doesn't look right."; return renderPanel(); }
    return accountAction(() => A().start(email, { website: f.elements.website.value, openedAt: acctUi.openedAt }))
      .then(() => $('#acct-code', panel)?.focus());
  }
  const code = f.elements.code.value.replace(/\D/g, '');
  if (code.length !== 6) { acctUi.msg = 'Enter the 6-digit code from the email.'; return renderPanel(); }
  return accountAction(() => A().verify(code).then(() => { acctUi.code = ''; }), "You're signed in. Your settings now follow you to every device.");
});
panel.addEventListener('input', (e) => {
  // Keep what's typed if the panel redraws (town list loading, sync arriving).
  if (e.target.id === 'acct-email') { acctUi.email = e.target.value; return; }
  if (e.target.id === 'acct-code') { acctUi.code = e.target.value; return; }
  if (e.target.id !== 'town-search') return;
  const q = e.target.value.trim().toLowerCase();
  panel.querySelectorAll('.town-row').forEach((b) => { b.hidden = !!q && !b.dataset.q.includes(q); });
  panel.querySelectorAll('[data-town-group]').forEach((g) => { g.hidden = !g.querySelector('.town-row:not([hidden])'); });
});
window.addEventListener('popstate', () => { if (panel.open) closePanel(true); });

// Swipe down on the handle or header to close (phones).
(() => {
  let y0 = null, dy = 0;
  const start = (e) => { if (e.target.closest('button')) return; y0 = e.touches[0].clientY; dy = 0; panel.style.transition = 'none'; };
  const move = (e) => {
    if (y0 == null) return;
    dy = Math.max(0, e.touches[0].clientY - y0);
    panel.style.transform = `translateY(${dy}px)`;
  };
  const end = () => {
    if (y0 == null) return;
    y0 = null;
    panel.style.transition = 'transform .18s ease-out';
    if (dy > 90) closePanel(); else panel.style.transform = '';
  };
  for (const el of [$('.panel-grab'), $('.panel-head')]) {
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: true });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
  }
})();

// ---------- push alerts ----------
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function b64ToBytes(s) {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function pushState(reg) {
  const sub = await reg.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? sub : null;
}

const PUSH_TEXT = {
  off: 'Get a notification for winter storm warnings, road closures and county emergencies.',
  on: 'On for this device. You will get winter storm warnings, road closures and county emergencies.',
  ios: 'On iPhone, alerts need the app on your home screen: tap Share, then "Add to Home Screen", and open Buzz from there.',
  blocked: 'Blocked in your browser. Click the icon at the left of the address bar, set Notifications to Allow, then tap this switch again.',
  dismissed: 'Your browser did not turn notifications on. If you see a bell or "Notifications blocked" in the address bar, click it and choose Allow, then tap the switch again.',
  unsupported: 'This browser cannot show alerts. Try Chrome, Edge, Firefox or Safari.',
  error: 'Could not change alerts. Please try again.',
  loading: 'Checking…',
};

// Push state lives here and is shown in Preferences (gear icon).
const push = { mode: 'loading', detail: '', busy: '' };
function setPush(mode, detail = '') {
  Object.assign(push, { mode, detail, busy: '' });
  if (openTile === 'prefs') renderPanel();
}
function setPushBusy(msg) {
  push.busy = msg;
  if (openTile === 'prefs') renderPanel();
}
function pushPrefsHtml() {
  const { mode, detail, busy } = push;
  const note = busy || PUSH_TEXT[mode] + (detail ? ` (${detail})` : '');
  if (mode === 'ios' || mode === 'unsupported') {
    return `<div class="acct-row"><span>Push alerts<small class="push-note">${esc(note)}</small></span></div>`;
  }
  const on = mode === 'on';
  const cls = ['blocked', 'dismissed', 'error'].includes(mode) && !busy ? ' warn' : '';
  return `<button class="toggle" role="switch" aria-checked="${on}" data-push${busy || mode === 'loading' ? ' disabled' : ''}>
      <span>Push alerts on this device<small class="push-status${cls}" aria-live="polite">${esc(note)}</small></span><i class="switch" aria-hidden="true"></i></button>`;
}

// Chrome can hold the permission prompt behind a small address-bar chip, leaving
// requestPermission() pending; tell the person where to look instead of going quiet.
function askPermission() {
  const hint = setTimeout(() => setPushBusy('Waiting for your browser. Look for a notification prompt or a bell icon in the address bar and choose Allow.'), 1500);
  return Promise.resolve(Notification.requestPermission()).finally(() => clearTimeout(hint));
}

let pushReg = null;

async function togglePush() {
  if (push.busy) return;
  try {
    if (Notification.permission === 'denied') return setPush('blocked');
    const reg = pushReg || await navigator.serviceWorker.ready;
    const existing = await pushState(reg);
    if (existing) {
      setPushBusy('Turning off alerts…');
      await fetch('/api/push/unsubscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: existing }) });
      await existing.unsubscribe();
      window.buzzTrack?.('alerts-off');
      return setPush('off');
    }
    setPushBusy('Turning on alerts…');
    const perm = await askPermission();
    if (perm === 'denied') return setPush('blocked');
    if (perm !== 'granted') return setPush('dismissed');
    setPushBusy('Turning on alerts…');
    const kr = await fetch('/api/push/key');
    if (!kr.ok) throw new Error(`server ${kr.status}`);
    const { publicKey } = await kr.json();
    const old = await reg.pushManager.getSubscription();
    if (old) await old.unsubscribe().catch(() => {}); // stale sub from another key
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
    const r = await fetch('/api/push/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub }) });
    if (!r.ok) throw new Error(`server ${r.status}`);
    setPush('on');
    window.buzzTrack?.('alerts-on');
  } catch (e) {
    console.warn('[push]', e);
    setPush('error', e?.message ? String(e.message).slice(0, 80) : '');
  }
}

(function initPush() {
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (!supported) return setPush(isIOS && !standalone ? 'ios' : 'unsupported');
  navigator.serviceWorker.register('/sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then(async (reg) => {
      pushReg = reg;
      if (Notification.permission === 'denied') return setPush('blocked');
      setPush((await pushState(reg)) ? 'on' : 'off');
    })
    .catch((e) => { console.warn('[push] service worker', e); setPush('error', 'service worker did not start'); });
})();

// ---------- tabs: Live feed | Essentials | Food & drink | Shops | Lodging ----------
// A tab's hash (#essentials, #eat, #shop, #stay; old #resources links mean Essentials)
// or a section inside a panel (like #medical) opens that tab, so the header phone icon,
// footer link and shared links all land on it.
// A function, not a constant: showTab can run (from setFilter) before this line does.
function tabList() {
  return [['feed', 'feed-panel'], ['essentials', 'res-panel'], ['eat', 'eat-panel'], ['shop', 'shop-panel'], ['stay', 'stay-panel']]
    .filter(([id, panel]) => document.getElementById(`tab-${id}`) && document.getElementById(panel));
}
function showTab(which, scroll = false) {
  for (const [id, panel] of tabList()) {
    document.getElementById(`tab-${id}`).setAttribute('aria-selected', String(id === which));
    document.getElementById(panel).hidden = id !== which;
  }
  if (scroll) $('.feed-wrap').scrollIntoView({ behavior: 'smooth', block: 'start' });
  // Keep the picked tab in view when the tab row scrolls sideways on a phone.
  document.getElementById(`tab-${which}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  motion.placeTabInk();
}
function tabFromHash(scroll) {
  let id = decodeURIComponent(location.hash.slice(1));
  if (!id) return;
  if (id === 'resources') id = 'essentials';
  if (tabList().some(([t]) => t === id)) { showTab(id, scroll); return; }
  const el = document.getElementById(id);
  const home = el && tabList().find(([, panel]) => panel !== 'feed-panel' && document.getElementById(panel).contains(el));
  if (home) {
    showTab(home[0]);
    if (el.tagName === 'DETAILS') { el.open = true; if (scroll) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  }
}
document.querySelectorAll('.tabs [role=tab]').forEach((t) => t.addEventListener('click', (e) => {
  e.preventDefault();
  history.replaceState(null, '', t.getAttribute('href'));
  const id = t.id.replace(/^tab-/, '');
  if (t.getAttribute('aria-selected') !== 'true') window.buzzTrack?.('tab', { tab: id });
  showTab(id);
}));
document.querySelectorAll('.tabs [role=tab]').forEach((t, i, all) => t.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const other = all[(i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
  other.focus(); other.click();
}));
window.addEventListener('hashchange', () => tabFromHash(true));
tabFromHash(false);
motion.placeTabInk();

// Back from the sign-in link in the email (/account/signin sends people to /?signedin=1).
if (new URLSearchParams(location.search).has('signedin')) {
  history.replaceState(null, '', location.pathname + location.hash);
  acctUi.msg = "You're signed in. Your settings now follow you to every device.";
  openPanel('prefs');
}

// Telluride.Buzz: one small process that ingests feeds on a schedule and serves the
// PWA plus a JSON API. Designed to sit behind the existing Caddy on the Hetzner box.
import { buildInfo } from './version.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { ALL_TOWNS_KEY, noticesFor, renderNotices } from './notice.js';
import { startScheduler } from './scheduler.js';
import { startImageFiller } from './images.js';
import { startLogoFiller } from './logos.js';
import { seedDemo } from './demo.js';
import { loadVapid, validSubscription, pushNewAlerts } from './push.js';
import { aliasRedirect, renderTemplate, TEMPLATED, townUrl } from './brand.js';
import { ADMIN_HOSTS, HUB_HOSTS, adminHostRedirect, hubLogo, renderHub, snapshot, townForPath } from './hub.js';
import { LEGAL, legalFor, legalNav } from './legal.js';
import { checkFeedback, createLimiter } from './feedback.js';
import { importConfigs, loadTowns } from './towns.js';
import { createAdmin } from './admin.js';
import { appCodeSize, siteSize } from './site-size.js';
import { sourceHealth } from './health.js';
import { importResources, renderResources } from './resources.js';
import { baseUrl, feedSnapshot, guideDescription, guideEntries, guideFor, guideJsonLd, guideNav, homeJsonLd, robotsTxt, seoHead, sitemapXml, townSitemap } from './seo.js';
import crypto from 'node:crypto';
import { createAnalytics } from './analytics.js';
import { skyFor } from './sky.js';
import { compareData } from './compare.js';
import { createNewsletter } from './newsletter.js';
import { createFacebook } from './facebook.js';
import { createResend, createLogSender } from './resend.js';
import { confirmAsk, confirmDone, signupForm, signupPage, timeAsk, timeDone, unsubAsk, unsubDone } from './email-pages.js';
import { fillActuals, forecastCheck } from './forecast-check.js';
import { COOKIE as ACCOUNT_COOKIE, SESSION_DAYS, createAccounts, deviceLabel } from './accounts.js';
import { homesKey, hopHosts, hopUrl, knownHost, safeBack } from './signin-hop.js';
import { createPeople } from './people.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const CONFIG_DIR = process.env.CONFIG_DIR || path.join(ROOT, 'config');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
process.env.DATA_DIR = DATA_DIR;
const PORT = Number(process.env.PORT || 3000);
const DEMO = process.env.DEMO === '1';

const log = {
  info: (...a) => console.log(new Date().toISOString(), ...a),
  warn: (...a) => console.warn(new Date().toISOString(), 'WARN', ...a),
};

// ---------- data ----------
const analytics = createAnalytics(process.env, { log });
const db = openDb(DEMO ? ':memory:' : path.join(DATA_DIR, 'buzz.db'));

// ---------- towns ----------
// Towns and their sources live in the database. config/*.json is imported once per
// town (first start after this change); after that the admin is where towns change.
const configs = fs.existsSync(CONFIG_DIR)
  ? fs.readdirSync(CONFIG_DIR).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, f), 'utf8')))
  : [];
importConfigs(db, configs, { log });
// Resource seeds (config/resources/<town>.json), also imported once per town.
const RES_DIR = path.join(CONFIG_DIR, 'resources');
importResources(db, fs.existsSync(RES_DIR)
  ? fs.readdirSync(RES_DIR).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(RES_DIR, f), 'utf8')))
  : [], { log });

let towns = [];        // every town, drafts included
let publicTowns = [];  // live towns: the town picker and thetown.buzz list these
let byHost = new Map();
let defaultTown = null;
const homeCache = new Map(); // townId -> { at, body }
const compareCache = new Map(); // townId -> { at, body }
const templateCache = new Map(); // `${town.id}:${file}` -> { mtime, body, etag }
let hubCache = null; // { at, mtime, body, etag }

function refreshTowns() {
  towns = loadTowns(db);
  if (!towns.length) throw new Error(`No towns in the database and no town config in ${CONFIG_DIR}`);
  publicTowns = towns.filter((t) => t.status !== 'draft');
  byHost = new Map();
  for (const t of towns) for (const h of t.hostnames || []) byHost.set(h.toLowerCase(), t);
  // Unknown hostnames (the sslip.io test address, a bare IP) get the default town.
  defaultTown = towns.find((t) => t.default) || publicTowns[0] || towns[0];
  for (const t of towns) db.pruneStatus(t.id, t.sources.map((s) => s.key));
  homeCache.clear();
  compareCache.clear();
  templateCache.clear();
  hubCache = null;
}
refreshTowns();
/** Towns shown in a town's picker: the live ones, plus itself while it is a draft. */
const pickerTowns = (town) => (town.status === 'draft' ? [...publicTowns, town] : publicTowns);
const hostOf = (req) => String(req.headers.host || '').split(':')[0].toLowerCase();
const townFor = (req) => byHost.get(hostOf(req)) || defaultTown;
// Web push (VAPID keys live in DATA_DIR/vapid.json, created on first run).
const vapid = DEMO ? null : loadVapid(DATA_DIR);
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'https://telluride.buzz';
const MAX_SUBSCRIPTIONS = 5000;

let scheduler = { reload() {}, runNow: () => false, stop() {} };
let imageFiller = { stop() {} };
let logoFiller = { stop() {}, tick() {} };
if (DEMO) {
  towns.forEach((t) => seedDemo(db, t));
  log.info('DEMO mode: sample data loaded, no feeds polled');
} else {
  let pushing = false;
  const afterRun = async (town) => {
    if (pushing) return;
    pushing = true;
    try { await pushNewAlerts(db, town, vapid, VAPID_SUBJECT, { log }); } finally { pushing = false; }
  };
  scheduler = startScheduler(db, towns, { log, afterRun });
  imageFiller = startImageFiller(db, { log });
  // Business logos for Food & drink, Shops and Lodging: a few listings a minute.
  logoFiller = startLogoFiller(db, { log, onChange: () => templateCache.clear() });
  // Forecast vs. actual: look up what really happened, once an hour (cheap when nothing is due).
  const checkActuals = () => fillActuals(db, towns, { log })
    .then((n) => { if (n) { log.info(`forecast check: ${n} day(s) filled in`); homeCache.clear(); } })
    .catch((e) => log.warn(`forecast check: ${e.message}`));
  setTimeout(checkActuals, 5 * 60e3);
  setInterval(checkActuals, 3600e3);
}

// ---------- admin ----------
let appCode = null; // the code only changes on a deploy, so it is measured once
const admin = createAdmin({
  db,
  log,
  serverInfo: () => {
    let lastBackup = '';
    try {
      const last = fs.readdirSync(path.join(DATA_DIR, 'backups')).filter((f) => /^buzz-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().pop();
      if (last) lastBackup = last.slice(5, 15);
    } catch { /* none yet */ }
    // Written by the off-site backup on the host (deploy/offsite-backup.sh).
    let offsite = null;
    try { offsite = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'offsite-status.json'), 'utf8')); } catch { /* not set up */ }
    return {
      demo: DEMO, analytics: analytics.enabled, push: !!vapid, pushSubscribers: db.countSubscriptions(),
      lastBackup, offsite, visitorAccounts: accounts.count(), accountsOpen: accounts.open(),
      facebookPages: (() => { const c = facebook.adminState().filter((f) => f.connected); return c.length ? `${c.length} (${c.map((f) => f.id).join(', ')})` : 'None yet'; })(),
      uptimeSec: Math.round(process.uptime()), rssMb: Math.round(process.memoryUsage().rss / 1048576), node: process.version, build: buildInfo,
    };
  },
  siteSize: () => siteSize({ db, dataDir: DATA_DIR, demo: DEMO, appCode: appCode ??= appCodeSize(ROOT) }),
  runNow: (townId, key) => scheduler.runNow(townId, key),
  // People setup links go out through the Daily Buzz sender (set up below, used later).
  sendEmail: { get live() { return !!sender?.live; }, sendOne: (m) => sender.sendOne(m) },
  onResources() { templateCache.clear(); logoFiller.tick(); }, // a new or changed website gets its logo looked up now
  onChange() {
    const before = new Set(towns.map((t) => t.id));
    refreshTowns();
    if (DEMO) towns.filter((t) => !before.has(t.id)).forEach((t) => seedDemo(db, t));
    const r = scheduler.reload(towns);
    if (r) log.info(`scheduler: ${r.started} started, ${r.stopped} stopped, ${r.running} running`);
  },
});

// ---------- the Daily Buzz email ----------
// RESEND_API_KEY turns real sending on; without it emails only go to the log.
// The From address must be on a domain verified in Resend (daily.thetown.buzz).
const EMAIL_FROM = process.env.EMAIL_FROM || 'buzz@daily.thetown.buzz';
const sender = !DEMO && process.env.RESEND_API_KEY
  ? createResend({ apiKey: process.env.RESEND_API_KEY, from: EMAIL_FROM, replyTo: process.env.EMAIL_REPLY_TO || 'feedback@thetown.buzz', log })
  : createLogSender({ from: EMAIL_FROM, log });
const newsletter = createNewsletter({
  db, sender, log, getTowns: () => towns, allowLogOnly: DEMO,
  getData: (town) => ({ alerts: db.alerts(town.id), tiles: db.getTiles(town.id), events: db.upcomingEvents(town.id, 30, 2),
    feed: db.feed(town.id, { limit: 40 }), sky: skyFor(town) }),
});
if (!DEMO) newsletter.start();

// The Daily Buzz on each town's Facebook Page (src/facebook.js), once a Page is in .env.
const facebook = createFacebook({
  db, log, getTowns: () => towns, timeFor: (id) => newsletter.settingsFor(id).time,
  getData: (town) => ({ alerts: db.alerts(town.id), tiles: db.getTiles(town.id), events: db.upcomingEvents(town.id, 30, 2),
    feed: db.feed(town.id, { limit: 40 }), sky: skyFor(town) }),
});
if (!DEMO) facebook.start();

// ---------- visitor accounts (src/accounts.js) ----------
// Sign-in emails go through the same sender as the Daily Buzz.
const accounts = createAccounts({ db, sender, log, allowLogOnly: DEMO });
const accountsPrune = setInterval(() => { try { accounts.prune(); } catch (e) { log.warn(`accounts prune: ${e.message}`); } }, 3600e3);

// Nightly backup: a consistent copy of the database, 7 days kept.
function backup() {
  if (DEMO) return;
  try {
    const day = new Date().toISOString().slice(0, 10);
    const dir = path.join(DATA_DIR, 'backups');
    db.backupTo(path.join(dir, `buzz-${day}.db`));
    const files = fs.readdirSync(dir).filter((f) => /^buzz-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    files.slice(0, -7).forEach((f) => fs.unlinkSync(path.join(dir, f)));
    log.info(`backup written: backups/buzz-${day}.db`);
  } catch (e) {
    log.warn(`backup failed: ${e.message}`);
  }
}
setTimeout(backup, 60e3);
const backupTimer = setInterval(backup, 24 * 3600e3);

// ---------- API ----------

function home(town) {
  const c = homeCache.get(town.id);
  if (c && Date.now() - c.at < 15e3) return c.body;
  const body = JSON.stringify({
    town: { id: town.id, name: town.name },
    serverTime: Date.now(),
    alerts: db.alerts(town.id),
    tiles: withForecastCheck(db.getTiles(town.id), town),
    events: db.upcomingEvents(town.id, 40, 30),
    sky: skyFor(town),
    feed: db.feed(town.id, { limit: 40 }),
  });
  homeCache.set(town.id, { at: Date.now(), body });
  return body;
}

function withForecastCheck(tiles, town) {
  if (tiles.weather) {
    try { tiles.weather.check = forecastCheck(db, town); } catch (e) { log.warn(`[${town.id}] forecast check: ${e.message}`); }
  }
  return tiles;
}

// Every live town's weather and ski numbers, for the compare tables on the tiles.
function compare(town) {
  const c = compareCache.get(town.id);
  if (c && Date.now() - c.at < 30e3) return c.body;
  const body = JSON.stringify(compareData(town, publicTowns.some((t) => t.id === town.id) ? publicTowns : [town, ...publicTowns], (t) => db.getTiles(t.id)));
  compareCache.set(town.id, { at: Date.now(), body });
  return body;
}

const CATEGORIES = new Set(['weather', 'roads', 'lifts', 'events', 'town', 'news', 'alerts']);

function health(town) {
  const sources = sourceHealth(town, db.sourceStatus(town.id)).map((s) => ({
    source: s.key,
    ok: s.color === 'green',
    color: s.color,
    lastRun: s.lastRun,
    lastOk: s.lastOk,
    error: s.error,
    failures: s.failures,
  }));
  return { ok: true, build: buildInfo, demo: DEMO, pushSubscribers: db.countSubscriptions(), analytics: analytics.enabled, uptimeSec: Math.round(process.uptime()), rssMb: Math.round(process.memoryUsage().rss / 1048576), sources };
}

// ---------- static ----------
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(req, res, urlPath, town) {
  let p = decodeURIComponent(urlPath);
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'Forbidden');
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      // Clean URLs (/about -> about.html), then SPA-style fallback.
      if (!path.extname(p) && fs.existsSync(path.join(PUBLIC, `${path.basename(p)}.html`)) && path.dirname(p) === '/') return serveStatic(req, res, `${p}.html`, town);
      if (!path.extname(p)) return serveStatic(req, res, '/', town);
      return send(res, 404, 'Not found');
    }
    const ext = path.extname(file);
    if (TEMPLATED.has(p)) return serveTemplate(req, res, file, ext, st, town);
    // Code and pages revalidate every time (cheap 304s via ETag) so a deploy never
    // leaves a browser with new HTML and old CSS/JS. Images and vendor files cache.
    const noCache = ['.html', '.css', '.js', '.webmanifest'].includes(ext) && !p.startsWith('/vendor/');
    const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': noCache ? 'no-cache' : 'public, max-age=3600', ...SECURITY_HEADERS });
      return res.end();
    }
    res.writeHead(200, {
      'Content-Type': TYPES[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': noCache ? 'no-cache' : 'public, max-age=3600',
      ETag: etag,
      ...SECURITY_HEADERS,
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

const siteOf = (town) => town.brand?.siteName || `${town.name} Buzz`;

/** Per-request values for a page template: listings, search tags, first-paint posts. */
// The header's message area (see notice.js).
function siteNotices(town) {
  let all = null;
  try { all = JSON.parse(db.getMeta(ALL_TOWNS_KEY) || 'null'); } catch { /* ignore a bad value */ }
  return renderNotices(noticesFor(town, all, Date.now(), { daily: newsletter.openFor(town) }));
}

function pageExtras(file, town, guide) {
  const name = path.basename(file);
  const site = siteOf(town);
  const now = Date.now();
  if (guide) {
    // /food-drink, /shops, /lodging, /essentials: one home page tab on its own address.
    const list = db.listResources(town.id);
    const title = guide.title(town);
    const description = guideDescription(list, town, guide);
    return {
      resources: renderResources(list, town, now, guide.tab), pageTitle: title, pageDescription: description,
      h1: guide.h1(town), lede: guide.lede, guideNav: guideNav(guide.path),
      // An empty list is a thin page: kept out of search until it has listings.
      seo: seoHead(town, { path: guide.path, title: `${title} · ${site}`, description, noindex: !guideEntries(list, guide.tab).length, jsonLd: guideJsonLd(list, town, guide, now) }),
    };
  }
  if (name === 'resources.html') {
    // The all-in-one page stays for old links; the guide pages are what search engines get.
    return { resources: renderResources(db.listResources(town.id), town),
      seo: seoHead(town, { path: '/resources', title: `Essentials · ${site}`, description: `Local guide for ${town.name}.`, noindex: true }) };
  }
  if (name === 'index.html') {
    // Home page: one panel per tab (Essentials, Food & drink, Shops, Lodging).
    const list = db.listResources(town.id);
    return { resources: renderResources(list, town, now, 'essentials'), eat: renderResources(list, town, now, 'eat'),
      shop: renderResources(list, town, now, 'shop'), stay: renderResources(list, town, now, 'stay'),
      feedSnapshot: feedSnapshot(db.feed(town.id, { limit: 20 }), town),
      dailySignup: newsletter.openFor(town) ? `<section class="daily-box" aria-label="Daily Buzz email">${signupForm(town, { compact: true, turnstile: newsletter.turnstileSiteKey() })}</section>` : '',
      seo: seoHead(town, { path: '/', title: `${site}: ${town.name} News, Weather, Roads & Snow Right Now`,
        description: `The real-time pulse of ${town.name}: what's happening in our town, right now, from sources you can trust.`, jsonLd: homeJsonLd(town) }) };
  }
  if (name === 'about.html') {
    return { seo: seoHead(town, { path: '/about', title: `About · ${site}`, description: `What ${site} is, where its information comes from, and how to report a problem.` }) };
  }
  return {};
}

// Pages, manifest and service worker are filled in per town (see brand.js).
function serveTemplate(req, res, file, ext, st, town, guide = null) {
  const key = `${town.id}:${file}:${guide?.path || ''}`;
  let c = templateCache.get(key);
  // Pages with resources are also re-rendered every 10 minutes, so a sponsorship
  // starts and ends on its dates without anyone touching the admin.
  if (!c || c.mtime !== st.mtimeMs || (c.expires && Date.now() > c.expires)) {
    const extra = ext === '.html' ? { ...pageExtras(file, town, guide), notices: siteNotices(town) } : {};
    const text = renderTemplate(fs.readFileSync(file, 'utf8'), ext, town, pickerTowns(town), extra);
    const body = Buffer.from(ext === '.html' ? analytics.inject(text, town.id) : text);
    // The home page carries a snapshot of the feed, so it is rebuilt every 2 minutes.
    // Messages with an end date, and sponsorships, need the page rebuilt now and then too.
    const ttl = extra.feedSnapshot !== undefined ? 2 * 60_000 : extra.resources || extra.notices ? 10 * 60_000 : 0;
    c = { mtime: st.mtimeMs, expires: ttl ? Date.now() + ttl : 0, body, etag: `"${crypto.createHash('sha1').update(body).digest('base64url').slice(0, 16)}"` };
    templateCache.set(key, c);
  }
  const headers = { 'Cache-Control': 'no-cache', ETag: c.etag, Vary: 'Host', ...SECURITY_HEADERS };
  if (req.headers['if-none-match'] === c.etag) { res.writeHead(304, headers); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Content-Length': c.body.length, ...headers });
  res.end(req.method === 'HEAD' ? undefined : c.body);
}

// Pages that read the same on thetown.buzz and every town site: /privacy, /terms,
// /acceptable-use (text in legal.js) and /feedback (feedback.js). On thetown.buzz they
// carry the umbrella's logo and name; on a town site, the town's.
function servePage(req, res, town, { file: name, path: urlPath, title, description, extra = {} }, onHub) {
  const file = path.join(PUBLIC, name);
  const st = fs.statSync(file);
  const key = `page:${onHub ? 'hub' : town.id}:${urlPath}`; // cleared with the other pages when towns change
  let c = templateCache.get(key);
  if (!c || c.mtime !== st.mtimeMs) {
    const site = onHub ? 'thetown.buzz' : siteOf(town);
    const seo = onHub
      ? `<link rel="canonical" href="https://thetown.buzz${urlPath}">`
      : seoHead(town, { path: urlPath, title: `${title} · ${site}`, description });
    const values = {
      pageTitle: title, pageDescription: description, h1: title, seo, ...extra,
      ...(onHub ? { site, logo: hubLogo({ cls: 'logo', width: 132, height: 58 }), townMenu: '' } : {}),
    };
    const text = renderTemplate(fs.readFileSync(file, 'utf8'), '.html', town, pickerTowns(town), values);
    const body = Buffer.from(analytics.inject(text, onHub ? 'hub' : town.id));
    c = { mtime: st.mtimeMs, body, etag: `"${crypto.createHash('sha1').update(body).digest('base64url').slice(0, 16)}"` };
    templateCache.set(key, c);
  }
  const headers = { 'Cache-Control': 'no-cache', ETag: c.etag, Vary: 'Host', ...SECURITY_HEADERS };
  if (req.headers['if-none-match'] === c.etag) { res.writeHead(304, headers); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Content-Length': c.body.length, ...headers });
  res.end(req.method === 'HEAD' ? undefined : c.body);
}

const legalPage = (page) => ({ file: 'legal.html', path: page.path, title: page.title, description: page.description,
  extra: { guideNav: legalNav(page.path), legalBody: page.body, legalUpdated: LEGAL.lastUpdated } });
// The Daily Buzz pages (/daily, and the confirm and unsubscribe links). Not cached: the
// link pages differ per person.
function serveEmailPage(req, res, town, page) {
  const site = siteOf(town);
  const text = renderTemplate(fs.readFileSync(path.join(PUBLIC, 'email.html'), 'utf8'), '.html', town, pickerTowns(town), {
    pageTitle: page.title, pageDescription: page.description || `${site}: the Daily Buzz email.`, h1: page.title, emailBody: page.body,
    seo: page.index ? seoHead(town, { path: '/daily', title: `${page.title} · ${site}`, description: `${site} in your inbox every morning.` }) : '<meta name="robots" content="noindex">',
  });
  const body = Buffer.from(analytics.inject(text, town.id));
  res.writeHead(page.status || 200, { 'Content-Type': TYPES['.html'], 'Content-Length': body.length, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', ...SECURITY_HEADERS });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function readForm(req, limit = 4096) {
  return new Promise((resolve) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size <= limit) chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(''));
  });
}

async function handleEmail(req, res, url, town) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
  const reply = (body, status = 200) => send(res, status, JSON.stringify(body), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
  if (url.pathname === '/api/email/subscribe') {
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, 'Use application/json');
    let body;
    try { body = await readJson(req, 4096); } catch { return reply({ ok: false, error: 'Bad request' }, 400); }
    const r = await newsletter.subscribe(town, body, ip);
    return r.ok ? reply({ ok: true }) : reply({ ok: false, error: r.error }, r.status || 400);
  }
  if (url.pathname === '/api/email/resend') {
    const rawBody = await readForm(req, 256 * 1024);
    const r = newsletter.webhook(req.headers, rawBody);
    return send(res, r.status, r.status === 200 ? 'ok' : 'refused', undefined, { 'Cache-Control': 'no-store' });
  }
  const token = url.searchParams.get('t') || '';
  if (url.pathname === '/email/confirm') return serveEmailPage(req, res, town, confirmDone(town, newsletter.confirm(token)));
  if (url.pathname === '/email/unsubscribe') {
    const form = await readForm(req);
    const info = newsletter.unsubscribe(token);
    // Gmail and Yahoo's one-click unsubscribe (RFC 8058) posts this; it wants a plain 200.
    if (/List-Unsubscribe=One-Click/.test(form)) return send(res, info ? 200 : 404, info ? 'Unsubscribed' : 'Unknown link', undefined, { 'Cache-Control': 'no-store' });
    return serveEmailPage(req, res, town, unsubDone(town, info));
  }
  if (url.pathname === '/email/time') {
    const time = new URLSearchParams(await readForm(req)).get('time') || '';
    return serveEmailPage(req, res, town, timeDone(town, newsletter.setTime(token, time), token));
  }
  return send(res, 404, 'Not found');
}

// Admin's Email page (admins only). The admin's own cookie and rules (see admin.js).
async function handleEmailAdmin(req, res, url) {
  const who = admin.signedIn(req);
  const reply = (body, status = 200) => sendAdmin(res, { status, body });
  if (!who) return reply({ ok: false, error: 'Sign in first' }, 401);
  if (who.role !== 'admin') return reply({ ok: false, error: 'Only admins can do that.' }, 403);
  const route = `${req.method} ${url.pathname.slice('/api/admin'.length)}`;
  const townOf = (id) => towns.find((t) => t.id === id);
  if (route === 'GET /email') return reply({ ok: true, ...newsletter.adminState(), facebook: facebook.adminState(), me: who.email || '' });
  if (route === 'GET /email/facebook/preview') {
    const t = townOf(url.searchParams.get('town'));
    if (!t) return reply({ ok: false, error: 'No such town' }, 404);
    const p = facebook.preview(t);
    return reply({ ok: true, message: p ? p.message : '', link: p ? p.link : '', connected: !!facebook.pageFor(t) });
  }
  if (route === 'GET /email/preview') {
    const t = townOf(url.searchParams.get('town'));
    if (!t) return reply({ ok: false, error: 'No such town' }, 404);
    const p = newsletter.preview(t);
    const html = p ? p.html : '<p style="font-family:sans-serif;padding:20px">Nothing to put in the email yet.</p>';
    return send(res, 200, html, TYPES['.html'], { 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; frame-ancestors 'none'" });
  }
  if (req.method !== 'POST') return reply({ ok: false, error: 'Not found' }, 404);
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, 'Use application/json');
  const body = await readJson(req, 8192).catch(() => ({}));
  try {
    if (route === 'POST /email/town') {
      newsletter.saveTown(String(body.town || ''), { on: body.on, time: body.time });
      templateCache.clear(); // the home page's sign-up box shows or hides
      return reply({ ok: true });
    }
    if (route === 'POST /email/test') {
      const t = townOf(body.town);
      if (!t) return reply({ ok: false, error: 'No such town' }, 404);
      const r = await newsletter.sendTest(t, body.to);
      log.info(`newsletter: test for ${t.id} sent by ${who.email || 'owner'}`);
      return reply({ ok: true, ...r, live: !!sender.live });
    }
    if (route === 'POST /email/remove') return reply({ ok: newsletter.remove(body.id) });
    if (route === 'POST /email/facebook/town') { facebook.saveTown(String(body.town || ''), { on: body.on }); return reply({ ok: true }); }
    if (route === 'POST /email/facebook/check' || route === 'POST /email/facebook/post') {
      const t = townOf(body.town);
      if (!t) return reply({ ok: false, error: 'No such town' }, 404);
      if (route === 'POST /email/facebook/check') return reply({ ok: true, ...(await facebook.check(t)) });
      const r = await facebook.postNow(t);
      log.info(`facebook: ${t.id} posted by ${who.email || 'owner'}`);
      return reply({ ok: true, ...r });
    }
  } catch (e) {
    return reply({ ok: false, error: e.message }, 400);
  }
  return reply({ ok: false, error: 'Not found' }, 404);
}

// ---------- visitor accounts ----------
// One sign-in covers every *.thetown.buzz town (the cookie is on .thetown.buzz); a town on
// its own domain (telluride.buzz) keeps its own cookie, for the same account.
const staffPeople = createPeople(db); // admin/editor accounts (src/people.js), read here by email
const isLocalHost = (req) => /^(localhost|[\w-]+\.localhost|127\.0\.0\.1)(:\d+)?$/.test(String(req.headers.host || ''));
function accountCookie(req, token, maxAgeSec) {
  const host = hostOf(req);
  const domain = /(^|\.)thetown\.buzz$/.test(host) ? '; Domain=thetown.buzz' : '';
  const secure = req.headers['x-forwarded-proto'] === 'https' || !isLocalHost(req) ? '; Secure' : '';
  return `${ACCOUNT_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${domain}${secure}`;
}
// buzz_hops remembers that this browser's sign-in has been carried to the other town
// domains (as of the current list of them). Cleared on sign-in and sign-out.
const HOPS_COOKIE = 'buzz_hops';
const hopsCookie = (req, on) => accountCookie(req, on ? homesKey(towns) : '', on ? SESSION_DAYS * 86400 : 0).replace(ACCOUNT_COOKIE, HOPS_COOKIE);
const hopped = (req) => (String(req.headers.cookie || '').match(/(?:^|;\s*)buzz_hops=([\w-]+)/) || [])[1] === homesKey(towns);
/** Set-Cookie for signing in (a new sign-in hops again) or out on this domain. */
const signInCookies = (req, token) => [accountCookie(req, token, SESSION_DAYS * 86400), hopsCookie(req, false)];
const signOutCookies = (req) => [accountCookie(req, '', 0), hopsCookie(req, false)];
const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
const sameOrigin = (req) => { const o = req.headers.origin; return !o || o.replace(/^https?:\/\//, '') === String(req.headers.host || ''); };

async function handleAccount(req, res, url, town) {
  const noStore = { 'Cache-Control': 'no-store', Vary: 'Cookie' };
  const reply = (body, status = 200, headers = {}) => send(res, status, JSON.stringify(body), 'application/json; charset=utf-8', { ...noStore, ...headers });
  const route = `${req.method} ${url.pathname}`;
  if (req.method === 'POST' && !sameOrigin(req)) return reply({ ok: false, error: 'Cross-site request refused' }, 403);
  // The link from the email: a page with a button (GET), and the button's POST.
  if (url.pathname === '/account/signin') {
    const t = url.searchParams.get('t') || '';
    if (req.method === 'POST') {
      const r = accounts.verify({ token: t }, { ip: ipOf(req), label: deviceLabel(req.headers['user-agent']) });
      if (r.error) return serveEmailPage(req, res, town, signinPage(town, null, t, r.error));
      return send(res, 303, 'Signed in', undefined, { ...noStore, Location: '/?signedin=1', 'Set-Cookie': signInCookies(req, r.token) });
    }
    return serveEmailPage(req, res, town, signinPage(town, accounts.peekLink(t), t));
  }
  // Sign-in hops between town domains (see signin-hop.js). GET, since they are top-level
  // navigations; a hop can only add or remove this browser's own session.
  if (req.method === 'GET' && (url.pathname === '/account/sync' || url.pathname === '/account/hop')) {
    const hopHeaders = { ...noStore, 'Referrer-Policy': 'no-referrer' };
    const back = safeBack(towns, url.searchParams.get('back')) || '/';
    const go = (loc, cookie) => send(res, 303, 'Moving on', undefined, { ...hopHeaders, Location: loc, ...(cookie ? { 'Set-Cookie': cookie } : {}) });
    const label = deviceLabel(req.headers['user-agent']);
    if (url.pathname === '/account/sync') {
      // Start hopping from here: after signing in, or for a sign-in made before hops existed.
      const me = accounts.session(req.headers.cookie);
      const [first, ...left] = hopHosts(towns, hostOf(req), town);
      if (!me || !first) return go(back);
      return go(hopUrl(first, { token: accounts.hopToken(me.userId), left, back }), hopsCookie(req, true));
    }
    const [next, ...left] = String(url.searchParams.get('left') || '').split(',').filter((h) => knownHost(towns, h));
    if (url.searchParams.get('out')) {
      const me = accounts.session(req.headers.cookie);
      if (me) accounts.signOut(me.id);
      return go(next ? hopUrl(next, { out: true, left, back }) : back, signOutCookies(req));
    }
    const r = accounts.useHop(url.searchParams.get('t'), label);
    if (!r) return go(back);
    const onward = next ? hopUrl(next, { token: accounts.hopToken(r.user.id), left, back }) : back;
    return go(onward, [accountCookie(req, r.token, SESSION_DAYS * 86400), hopsCookie(req, true)]);
  }
  const me = accounts.session(req.headers.cookie);
  const keep = me?.renewed ? { 'Set-Cookie': accountCookie(req, me.token, SESSION_DAYS * 86400) } : {};
  if (route === 'GET /api/account') {
    if (!me) return reply({ ok: true, open: accounts.open(), signedIn: false, dailyOpen: newsletter.openFor(town) });
    // Someone with an admin or editor account (same email, password set) gets a link to it.
    const staff = staffPeople.byEmail(me.email);
    const admin = staff?.hasPassword && (staff.role === 'admin' || staff.role === 'editor')
      ? { role: staff.role, url: isLocalHost(req) ? '/admin' : 'https://admin.thetown.buzz/admin' } : null;
    return reply({ ok: true, open: true, signedIn: true, email: me.email, admin, hop: !hopped(req) && hopHosts(towns, hostOf(req), town).length > 0, prefs: accounts.prefs(me.userId), devices: accounts.devices(me.userId, me.id),
      dailyOpen: newsletter.openFor(town), daily: newsletter.openFor(town) ? newsletter.statusFor(me.email, town.id) : null,
      dailyTime: newsletter.openFor(town) ? newsletter.timeForMember(me.email, town.id) : null }, 200, keep);
  }
  if (route === 'GET /api/account/export') {
    if (!me) return reply({ ok: false, error: 'Sign in first' }, 401);
    return send(res, 200, JSON.stringify(accounts.exportData(me.userId), null, 2), 'application/json; charset=utf-8',
      { ...noStore, 'Content-Disposition': 'attachment; filename="my-thetown-buzz-data.json"' });
  }
  if (req.method !== 'POST') return reply({ ok: false, error: 'Not found' }, 404);
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, 'Use application/json');
  let body;
  try { body = await readJson(req, 64 * 1024); } catch { return reply({ ok: false, error: 'Bad request' }, 400); }
  if (route === 'POST /api/account/start') {
    const r = await accounts.start(town, body, ipOf(req));
    return r.ok ? reply({ ok: true }) : reply({ ok: false, error: r.error }, r.status || 400);
  }
  if (route === 'POST /api/account/verify') {
    const r = accounts.verify({ email: body.email, code: body.code }, { ip: ipOf(req), label: deviceLabel(req.headers['user-agent']) });
    if (r.error) return reply({ ok: false, error: r.error }, r.status || 400);
    return reply({ ok: true, email: r.user.email }, 200, { 'Set-Cookie': signInCookies(req, r.token) });
  }
  if (!me) return reply({ ok: false, error: 'Sign in first' }, 401, { 'Set-Cookie': accountCookie(req, '', 0) });
  if (route === 'POST /api/account/prefs') {
    return reply({ ok: true, prefs: accounts.savePrefs(me.userId, body.prefs, body.mode === 'merge' ? 'merge' : 'set') }, 200, keep);
  }
  if (route === 'POST /api/account/daily') {
    const r = newsletter.setForMember(town, me.email, body.on === true, body.time ?? null);
    return r.error ? reply({ ok: false, error: r.error }, 400) : reply({ ok: true, daily: r.status, dailyTime: r.time });
  }
  if (route === 'POST /api/account/signout') {
    if (body.everywhere) accounts.signOutAll(me.userId); else accounts.signOut(me.id);
    // Signing out here signs out on the other town domains too (everywhere needs no hop).
    const [first, ...left] = body.everywhere ? [] : hopHosts(towns, hostOf(req), town);
    const back = safeBack(towns, body.back);
    const hop = first && back ? hopUrl(first, { out: true, left, back }) : '';
    return reply({ ok: true, hop }, 200, { 'Set-Cookie': signOutCookies(req) });
  }
  if (route === 'POST /api/account/delete') {
    if (body.confirm !== true) return reply({ ok: false, error: 'Confirm first' }, 400);
    accounts.deleteAccount(me.userId);
    return reply({ ok: true }, 200, { 'Set-Cookie': accountCookie(req, '', 0) });
  }
  return reply({ ok: false, error: 'Not found' }, 404);
}

function signinPage(town, info, token, error = '') {
  const site = siteOf(town);
  const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  if (error || !info || !info.ok) {
    return { title: 'Link expired', status: 400, body: `<p class="lede">${e(error || 'That sign-in link has expired or was already used.')}</p><p>Open Settings (the gear) on <a href="/">${e(site)}</a> and ask for a new one. Each link works once, for 15 minutes.</p>` };
  }
  return { title: 'Sign in', body: `<p class="lede">Sign in to ${e(site)} as <strong>${e(info.email)}</strong> on this device?</p>
<form method="post" action="/account/signin?t=${encodeURIComponent(token)}"><button type="submit" class="push-btn">Sign me in</button></form>
<p class="fine">Your hearts, pinned towns and settings will then follow you to every device you sign in on.</p>` };
}

const FEEDBACK_PAGE = { file: 'feedback.html', path: '/feedback', title: 'Feedback',
  description: 'Report a problem, suggest a place or a town, or tell us what you think.' };

// /api/feedback: the form's submissions, saved for the admin's Feedback inbox.
const feedbackLimit = createLimiter();
const fbReply = (res, body, status = 200) => send(res, status, JSON.stringify(body), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
async function handleFeedback(req, res, town, onHub) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, 'Use application/json');
  let body;
  try { body = await readJson(req, 16 * 1024); } catch { return fbReply(res, { ok: false, error: 'That was too long to send.' }, 400); }
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
  if (!feedbackLimit(ip)) return fbReply(res, { ok: false, error: "You've sent a few already. Please try again in a few minutes." }, 429);
  const r = checkFeedback(body);
  if (!r.ok) return r.silent ? fbReply(res, { ok: true }) : fbReply(res, { ok: false, error: r.error }, 400);
  db.addFeedback({ town: onHub ? 'hub' : town.id, ...r.entry });
  log.info(`feedback: ${r.entry.kind} for ${onHub ? 'hub' : town.id}`);
  return fbReply(res, { ok: true });
}

// thetown.buzz home page (see hub.js). Re-rendered at most once a minute.
function serveHub(req, res) {
  const file = path.join(PUBLIC, 'hub.html');
  const st = fs.statSync(file);
  if (!hubCache || hubCache.mtime !== st.mtimeMs || Date.now() - hubCache.at > 60e3) {
    const body = Buffer.from(analytics.inject(renderHub(fs.readFileSync(file, 'utf8'), publicTowns, (t) => snapshot(db.getTiles(t.id), db.alerts(t.id))), 'hub'));
    hubCache = { at: Date.now(), mtime: st.mtimeMs, body, etag: `"${crypto.createHash('sha1').update(body).digest('base64url').slice(0, 16)}"` };
  }
  const headers = { 'Cache-Control': 'no-cache', ETag: hubCache.etag, Vary: 'Host', ...SECURITY_HEADERS };
  if (req.headers['if-none-match'] === hubCache.etag) { res.writeHead(304, headers); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Content-Length': hubCache.body.length, ...headers });
  res.end(req.method === 'HEAD' ? undefined : hubCache.body);
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  // Cloudflare Turnstile (sign-up bot check) needs its script and frame, only when it's on.
  'Content-Security-Policy': process.env.TURNSTILE_SITE_KEY && process.env.TURNSTILE_SECRET_KEY
    ? "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; img-src 'self' data: https:; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"
    : "default-src 'self'; img-src 'self' data: https:; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
};

function send(res, status, body, type = 'text/plain; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'Content-Type': type, ...SECURITY_HEADERS, ...extra });
  res.end(body);
}

const json = (res, body, maxAge = 15) =>
  send(res, 200, typeof body === 'string' ? body : JSON.stringify(body), 'application/json; charset=utf-8',
    { 'Cache-Control': `public, max-age=${maxAge}` });

function sendAdmin(res, r) {
  if (typeof r.body === 'string') return send(res, r.status, r.body, r.type || 'text/plain; charset=utf-8', { 'Cache-Control': 'no-store', ...(r.headers || {}) });
  send(res, r.status, JSON.stringify(r.body), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store', ...(r.headers || {}) });
}

function readJson(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}

async function handlePost(req, res, url, town) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, 'Use application/json');
  let body;
  try { body = await readJson(req); } catch { return send(res, 400, 'Bad request'); }
  const sub = body.subscription;
  if (url.pathname === '/api/push/subscribe') {
    if (!vapid) return send(res, 503, 'Push is off in demo mode');
    if (!validSubscription(sub)) return send(res, 400, 'Invalid subscription');
    if (db.countSubscriptions() >= MAX_SUBSCRIPTIONS) return send(res, 503, 'Subscriptions full');
    db.addSubscription(town.id, sub.endpoint);
    return json(res, { ok: true }, 0);
  }
  if (url.pathname === '/api/push/unsubscribe') {
    if (sub && typeof sub.endpoint === 'string') db.removeSubscription(sub.endpoint);
    return json(res, { ok: true }, 0);
  }
  return send(res, 404, 'Not found');
}

const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const onAdminHost = ADMIN_HOSTS.has(hostOf(req));
    const town = onAdminHost ? defaultTown : townFor(req);
    if (onAdminHost) {
      // admin.thetown.buzz: everything that isn't the admin goes to the admin sign-in.
      const to = adminHostRedirect(url.pathname);
      if (to) return send(res, 302, 'Moved', undefined, { Location: to, 'Cache-Control': 'no-store' });
      if (url.pathname === '/robots.txt') return send(res, 200, 'User-agent: *\nDisallow: /\n', TYPES['.txt'], { 'Cache-Control': 'public, max-age=3600' });
    }
    if (url.pathname === '/api/admin/email' || url.pathname.startsWith('/api/admin/email/')) {
      return handleEmailAdmin(req, res, url).catch((e) => { log.warn(`email admin failed: ${e.stack || e.message}`); sendAdmin(res, { status: 500, body: { ok: false, error: 'Server error' } }); });
    }
    if (url.pathname.startsWith('/api/admin/')) {
      return admin.handle(req, url, () => readJson(req, 512 * 1024).catch(() => ({})))
        .then((r) => sendAdmin(res, r))
        .catch((e) => { log.warn(`admin failed: ${e.stack || e.message}`); sendAdmin(res, { status: 500, body: { ok: false, error: 'Server error' } }); });
    }
    // Other addresses of a town forward to its main one (pages only; /api/ stays put).
    const moved = !onAdminHost && (req.method === 'GET' || req.method === 'HEAD') && aliasRedirect(town, hostOf(req), url.pathname, url.search);
    if (moved) return send(res, 301, `Moved to ${moved}`, undefined, { Location: moved, 'Cache-Control': 'public, max-age=3600' });
    if (/^\/admin(\.html|\.js|\.css|\/.*)?$/.test(url.pathname)) {
      if (!admin.enabled) return send(res, 404, 'Not found');
      if (url.pathname === '/admin.js' || url.pathname === '/admin.css') return serveStatic(req, res, url.pathname, town);
      // The nav's Analytics link: opens the Umami dashboard.
      if (url.pathname === '/admin/analytics') return send(res, 302, 'Moved', undefined, { Location: analytics.dashboardUrl, 'Cache-Control': 'no-store' });
      return serveStatic(req, res, '/admin.html', town);
    }
    if (url.pathname.startsWith('/stats/')) {
      return analytics.handle(req, url.pathname)
        .then((r) => send(res, r.status, req.method === 'HEAD' ? undefined : r.body, r.headers['Content-Type'], r.headers))
        .catch((e) => { log.warn(`stats failed: ${e.message}`); send(res, 502, ''); });
    }
    if (req.method === 'POST' && url.pathname === '/api/feedback') {
      return handleFeedback(req, res, town, HUB_HOSTS.has(hostOf(req))).catch((e) => { log.warn(`feedback failed: ${e.message}`); send(res, 500, 'Server error'); });
    }
    const onHubHost = HUB_HOSTS.has(hostOf(req));
    if (req.method === 'POST' && !onHubHost && (url.pathname.startsWith('/api/email/') || url.pathname === '/email/confirm' || url.pathname === '/email/unsubscribe' || url.pathname === '/email/time')) {
      return handleEmail(req, res, url, town).catch((e) => { log.warn(`email failed: ${e.message}`); send(res, 500, 'Server error'); });
    }
    if (!onHubHost && (url.pathname === '/api/account' || url.pathname.startsWith('/api/account/') || url.pathname.startsWith('/account/'))) {
      return handleAccount(req, res, url, town).catch((e) => { log.warn(`account failed: ${e.stack || e.message}`); send(res, 500, 'Server error'); });
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/push/')) {
      return handlePost(req, res, url, town).catch((e) => { log.warn(`post failed: ${e.message}`); send(res, 500, 'Server error'); });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    // /privacy, /terms, /acceptable-use: the same text on thetown.buzz and every town site.
    const legal = legalFor(url.pathname);
    if (legal) return servePage(req, res, town, legalPage(legal), HUB_HOSTS.has(hostOf(req)));
    if (!onHubHost && url.pathname === '/daily') return serveEmailPage(req, res, town, { ...signupPage(town, newsletter.openFor(town), newsletter.turnstileSiteKey()), index: newsletter.openFor(town) });
    if (!onHubHost && url.pathname === '/email/confirm') return serveEmailPage(req, res, town, confirmAsk(town, newsletter.peek(url.searchParams.get('t'), 'confirm'), url.searchParams.get('t') || ''));
    if (!onHubHost && url.pathname === '/email/unsubscribe') {
      const t = url.searchParams.get('t') || '';
      return serveEmailPage(req, res, town, unsubAsk(town, t === 'test' ? null : newsletter.peek(t, 'unsub'), t));
    }
    if (!onHubHost && url.pathname === '/email/time') {
      const t = url.searchParams.get('t') || '';
      return serveEmailPage(req, res, town, timeAsk(town, t === 'test' ? null : newsletter.peek(t, 'unsub'), t));
    }
    if (/^\/(email|daily)(\.html|\.js)?$/.test(url.pathname) && url.pathname !== '/daily.js') return send(res, 404, 'Not found');
    if (url.pathname === '/feedback') return servePage(req, res, town, FEEDBACK_PAGE, HUB_HOSTS.has(hostOf(req)));
    if (/^\/(legal|feedback)(\.html)?$/.test(url.pathname)) return send(res, 404, 'Not found'); // only via the paths above
    if (HUB_HOSTS.has(hostOf(req))) {
      // thetown.buzz: home page, /<town> redirects to that town's site, assets as usual.
      if (url.pathname === '/' || url.pathname === '/index.html') return serveHub(req, res);
      const t = townForPath(url.pathname, publicTowns);
      if (t) return send(res, 302, `Moved to ${townUrl(t)}`, undefined, { Location: townUrl(t) });
      if (!path.extname(url.pathname) && !url.pathname.startsWith('/api/') && url.pathname !== '/healthz') {
        return send(res, 302, 'Moved', undefined, { Location: '/' });
      }
    } else if (/^\/(hub|guide)(\.html)?$/.test(url.pathname)) {
      return send(res, 404, 'Not found'); // hub renders only on thetown.buzz; guide only via its paths
    }
    const guide = !HUB_HOSTS.has(hostOf(req)) && guideFor(url.pathname);
    if (guide) {
      const file = path.join(PUBLIC, 'guide.html');
      return serveTemplate(req, res, file, '.html', fs.statSync(file), town, guide);
    }
    const logoPath = url.pathname.match(/^\/logo\/(\d+)\.(png|jpg|gif|webp|ico|svg|img)$/);
    if (logoPath) {
      // A business's logo, kept on our server (logos.js). The ?v= changes with the
      // picture, so browsers can keep it for a long time.
      const l = db.getLogo(Number(logoPath[1]));
      if (!l) return send(res, 404, 'Not found', undefined, { 'Cache-Control': 'public, max-age=600' });
      return send(res, 200, req.method === 'HEAD' ? undefined : l.data, l.mime, {
        'Cache-Control': url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
        'Content-Length': l.data.length,
        // Pictures fetched from other sites: never let one run anything if opened directly.
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      });
    }
    switch (url.pathname) {
      case '/robots.txt':
        return send(res, 200, robotsTxt(HUB_HOSTS.has(hostOf(req)) ? 'https://thetown.buzz' : baseUrl(town)), TYPES['.txt'], { 'Cache-Control': 'public, max-age=3600' });
      case '/sitemap.xml': {
        const entries = HUB_HOSTS.has(hostOf(req))
          ? [{ loc: 'https://thetown.buzz/', changefreq: 'hourly' }]
          : townSitemap(town, db.listResources(town.id), { latestPost: db.feed(town.id, { limit: 1 })[0]?.publishedAt || null });
        return send(res, 200, sitemapXml(entries), 'application/xml; charset=utf-8', { 'Cache-Control': 'public, max-age=3600' });
      }
      case '/api/push/key':
        return vapid ? json(res, { publicKey: vapid.publicKey }, 3600) : send(res, 503, 'Push is off in demo mode');
      case '/api/push/latest':
        return json(res, db.latestPush(town.id) || db.alerts(town.id)[0] || null, 0);
      case '/api/home':
        return json(res, home(town));
      case '/api/compare':
        return json(res, compare(town), 30);
      case '/api/feed': {
        const cat = url.searchParams.get('category');
        const offset = Number(url.searchParams.get('offset')) || 0;
        return json(res, { items: db.feed(town.id, { category: CATEGORIES.has(cat) ? cat : null, offset, limit: 40 }) });
      }
      case '/api/health':
        return json(res, health(town), 0);
      case '/api/tls-ask': {
        // Caddy's on_demand_tls asks here before issuing a certificate, so only
        // addresses that belong to a town (or thetown.buzz) ever get one.
        const d = String(url.searchParams.get('domain') || '').toLowerCase();
        return byHost.has(d) || HUB_HOSTS.has(d) || ADMIN_HOSTS.has(d) ? send(res, 200, 'ok') : send(res, 404, 'unknown domain');
      }
      case '/api/version':
        return json(res, buildInfo, 0);
      case '/healthz':
        return send(res, 200, 'ok');
      default:
        return serveStatic(req, res, url.pathname, town);
    }
  } catch (e) {
    log.warn(`request failed: ${e.stack || e.message}`);
    send(res, 500, 'Server error');
  }
});

server.listen(PORT, () => log.info(`Buzz listening on :${PORT} (${towns.map((t) => `${t.id}${t.status === 'draft' ? ' [draft]' : ''}`).join(', ')})${admin.enabled ? ', admin on' : ''}`));

function shutdown() {
  log.info('shutting down');
  scheduler.stop();
  imageFiller.stop();
  logoFiller.stop();
  newsletter.stop();
  facebook.stop();
  clearInterval(backupTimer);
  clearInterval(accountsPrune);
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

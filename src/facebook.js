// The Daily Buzz on Facebook: once a day, each town that has a Facebook Page connected
// posts a short text version of the Daily Buzz (alerts, weather, snow, roads, today's
// events, top stories) to its Page, with a link to the town's site.
//
// - A Page is connected in the server's .env, per town (town id in capitals):
//     FACEBOOK_PAGE_ID_TELLURIDE=1234567890
//     FACEBOOK_PAGE_TOKEN_TELLURIDE=EAA...   (a Page access token with pages_manage_posts)
//   See deploy/FACEBOOK.md for getting a token that doesn't expire.
// - Each town has an on/off switch for daily posts (off until an admin turns it on) on
//   the admin's Daily Buzz page. Posts go at the town's email send time, once per local
//   day, in the same window as the email. Admins can also preview or post right away.
// - Posts go through the Graph API (POST /{page-id}/feed with the message only). Each
//   attempt is logged in email_sends with kind 'facebook'. No link card: the site's
//   logo as a big card image added nothing (Michael, Dec 2026); the links stay in the text.
import { digestContent, isDue } from './newsletter.js';
import { localDate } from './sky.js';

export const GRAPH_VERSION = 'v26.0';
const SETTINGS_KEY = 'facebook_towns'; // meta: { [townId]: { on } }
const LAST_KEY = (id) => `facebook_last:${id}`;
const MAX_LEN = 2000; // well under Facebook's limit; long posts get cut to "See more" anyway

/** The .env names for a town's Page: FACEBOOK_PAGE_ID_<ID> and FACEBOOK_PAGE_TOKEN_<ID>. */
export const envNames = (townId) => {
  const k = String(townId).toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  return { id: `FACEBOOK_PAGE_ID_${k}`, token: `FACEBOOK_PAGE_TOKEN_${k}` };
};

const deg = (n, u) => (n == null ? '' : `${n}°${u === 'C' ? 'C' : ''}`);

/**
 * The post for a day, from the same content as the email (digestContent). Pure.
 * Returns { message, link } or null when there is nothing to say.
 */
export function facebookPost(c) {
  if (!c) return null;
  const lines = [`${c.townName} Daily Buzz · ${c.shortDay}`, ''];
  for (const a of c.alerts) lines.push(`⚠️ ${a.title}${a.link ? ` ${a.link}` : ''}`);
  if (c.alerts.length) lines.push('');
  if (c.weather) {
    const w = c.weather;
    const hl = [w.hi != null && `high ${deg(w.hi, w.unit)}`, w.lo != null && `low ${deg(w.lo, w.unit)}`].filter(Boolean).join(', ');
    lines.push(`🌤️ ${w.short}${hl ? `, ${hl}` : ''}${w.snow ? `. New snow ${w.snow}` : ''}`);
  }
  if (c.snow) {
    const s = c.snow;
    const bits = [s.new24 != null && `${s.new24}" new in 24 h`, s.base != null && `${s.base}" base`, s.lifts && `${s.lifts} lifts open`].filter(Boolean);
    if (bits.length) lines.push(`⛷️ ${bits.join(' · ')}`);
  }
  if (c.roads) {
    const bad = c.roads.routes.filter((r) => r.level === 'closed' || r.level === 'caution');
    if (bad.length) lines.push(...bad.slice(0, 4).map((r) => `🚗 ${r.label}: ${r.status}`));
    else lines.push(`🚗 Roads: no closures or travel warnings on ${c.roads.routes.map((r) => r.label).slice(0, 3).join(', ')}`);
  }
  if (c.weather || c.snow || c.roads) lines.push('');
  if (c.events.length) {
    lines.push('📅 Happening today', ...c.events.slice(0, 5).map((e) => `• ${e.time} ${e.title}`), '');
  }
  if (c.stories.length) {
    lines.push('📰 Top stories', ...c.stories.slice(0, 4).map((x) => `• ${x.title}${x.source ? ` (${x.source})` : ''}`), '');
  }
  lines.push(`Live updates: ${c.url}/`, `Get the Daily Buzz by email every morning: ${c.url}/daily`);
  let message = lines.join('\n').replace(/\n{3,}/g, '\n\n');
  if (message.length > MAX_LEN) message = `${message.slice(0, MAX_LEN - 1).trimEnd()}…`;
  return { message, link: `${c.url}/` };
}

/** A short, plain reason from a Graph API error. */
export function graphError(body, status) {
  const e = body?.error || {};
  if (e.code === 190) return 'The Facebook Page token has expired or was revoked. Make a new one (deploy/FACEBOOK.md) and update .env.';
  if (e.code === 200 || e.code === 10) return `Facebook refused: the token is missing a permission (${e.message || 'needs pages_manage_posts'}).`;
  if (e.code === 368) return `Facebook blocked the post for now: ${e.message || 'temporarily restricted'}.`;
  return e.message ? `Facebook: ${e.message}` : `Facebook answered ${status}.`;
}

export function createFacebook({ db, getTowns, getData, timeFor, env = process.env, log = console, now: clock = () => Date.now(), fetchImpl = null }) {
  const raw = db.raw;
  const version = () => String(env.FACEBOOK_GRAPH_VERSION || GRAPH_VERSION).trim();
  const pageFor = (town) => {
    const n = envNames(town.id);
    const id = String(env[n.id] || '').trim();
    const token = String(env[n.token] || '').trim();
    return id && token ? { id, token } : null;
  };
  const settingsAll = () => { try { return JSON.parse(db.getMeta(SETTINGS_KEY) || '{}') || {}; } catch { return {}; } };
  const settingsFor = (id) => ({ on: false, ...(settingsAll()[id] || {}) });
  const townById = (id) => getTowns().find((t) => t.id === id) || null;
  const record = (townId, day, subject, ok, error = null) =>
    raw.prepare('INSERT INTO email_sends (town_id, kind, day, subject, sent, failed, error, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(townId, 'facebook', day, subject, ok ? 1 : 0, ok ? 0 : 1, error, clock());

  /** Today's post for a town, or null. */
  function build(town) {
    return facebookPost(digestContent(town, getData(town), clock()));
  }

  async function graph(method, path, page, params = {}) {
    const url = `https://graph.facebook.com/${version()}/${path}`;
    const body = new URLSearchParams({ ...params, access_token: page.token });
    const res = method === 'GET'
      ? await (fetchImpl || fetch)(`${url}?${body}`, { signal: AbortSignal.timeout(15000) })
      : await (fetchImpl || fetch)(url, { method, body, signal: AbortSignal.timeout(15000) });
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok || data?.error) throw new Error(graphError(data, res.status));
    return data;
  }

  /** Post today's Buzz to the town's Page now. Returns { id, message }. */
  async function postNow(town) {
    const page = pageFor(town);
    const day = localDate(town.timezone || 'America/Denver', clock());
    if (!page) throw new Error(`No Facebook Page for ${town.name} yet. Add ${envNames(town.id).id} and ${envNames(town.id).token} to .env.`);
    const post = build(town);
    if (!post) { record(town.id, day, '', false, 'Not posted: nothing to report today.'); throw new Error('There is nothing to post yet (no weather, alerts, roads, events or stories).'); }
    const subject = post.message.split('\n')[0];
    try {
      const r = await graph('POST', `${encodeURIComponent(page.id)}/feed`, page, { message: post.message });
      record(town.id, day, subject, true);
      db.setMeta(LAST_KEY(town.id), day); // a post by hand counts as today's, so the daily one doesn't repeat it
      log.info?.(`facebook: ${town.id} posted ${r.id}`);
      return { id: r.id, message: post.message };
    } catch (e) {
      record(town.id, day, subject, false, e.message);
      log.warn?.(`facebook: ${town.id} post failed: ${e.message}`);
      throw e;
    }
  }

  /** Is the Page connected and the token good? Returns { name, link }. */
  async function check(town) {
    const page = pageFor(town);
    if (!page) throw new Error(`No Facebook Page for ${town.name} yet.`);
    const r = await graph('GET', encodeURIComponent(page.id), page, { fields: 'name,link' });
    return { name: r.name || '', link: r.link || '' };
  }

  // Every minute: post what's due.
  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      for (const town of getTowns()) {
        if (town.status === 'draft' || !settingsFor(town.id).on || !pageFor(town)) continue;
        const tz = town.timezone || 'America/Denver';
        if (!isDue({ tz, time: timeFor(town.id), lastDay: db.getMeta(LAST_KEY(town.id)), now: clock() })) continue;
        // Marked before posting: after a crash mid-post, missing a day beats posting twice.
        db.setMeta(LAST_KEY(town.id), localDate(tz, clock()));
        try { await postNow(town); } catch { /* logged and recorded in postNow */ }
      }
    } finally { busy = false; }
  }
  let timer = null;
  const start = () => { timer = setInterval(() => tick().catch((e) => log.warn?.(`facebook tick: ${e.message}`)), 60e3); timer.unref?.(); };
  const stop = () => clearInterval(timer);

  function adminState() {
    const last = {};
    for (const r of raw.prepare("SELECT town_id, MAX(at) AS at FROM email_sends WHERE kind = 'facebook' AND sent > 0 GROUP BY town_id").all()) last[r.town_id] = r.at;
    return getTowns().map((t) => ({ id: t.id, connected: !!pageFor(t), on: settingsFor(t.id).on, lastPosted: last[t.id] || null, env: envNames(t.id) }));
  }
  function saveTown(id, { on }) {
    if (!townById(id)) throw new Error('No such town');
    const all = settingsAll();
    all[id] = { ...settingsFor(id), on: !!on };
    db.setMeta(SETTINGS_KEY, JSON.stringify(all));
  }
  function preview(town) { return build(town); }

  return { postNow, check, preview, tick, start, stop, adminState, saveTown, settingsFor, pageFor };
}

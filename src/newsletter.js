// The Daily Buzz: a morning email per town (alerts, weather, roads, snow, today's
// events, top stories, sunrise and sunset), sent through Resend (src/resend.js).
//
// - Sign-up is double opt-in: /api/email/subscribe saves a 'pending' row and emails a
//   confirm link; nothing else is sent until it is used. Pending rows go after 7 days.
// - Confirm and unsubscribe links carry an HMAC of the row id (key kept in meta), so
//   there is nothing secret in the table and old confirm links die on re-sign-up.
//   Opening a link shows a page with a button; the POST does the work, so mail
//   scanners that open links can't confirm or unsubscribe anyone. Unsubscribe also
//   takes RFC 8058 one-click POSTs from Gmail and Yahoo (List-Unsubscribe-Post header).
// - Each town has an on/off switch and a send time (default 7:30 in its own time zone, after the
//   resorts post their morning snow reports)
//   on the admin's Email page. A town's email goes once per local day, within 3 hours
//   of its send time (a server that was down all morning skips that day).
// - Resend's signed webhook (/api/email/resend) turns off addresses that hard bounce,
//   mark the email as spam, or that Resend has suppressed.
import crypto from 'node:crypto';
import { createLimiter } from './feedback.js';
import { localDate } from './sky.js';
import { LEGAL } from './legal.js';
import { TOWN_THEMES, townTheme, townUrl } from './brand.js';
import { verifyWebhook } from './resend.js';

export const DEFAULT_TIME = '07:30';
/** The delivery times a subscriber can pick (town time). Michael, 2026-12-25. */
export const SEND_TIMES = ['05:00', '06:00', '07:00', '08:00'];
export const PICK_DEFAULT = '07:00';         // what the sign-up box starts on
export const validPick = (s) => SEND_TIMES.includes(String(s || ''));
/** "07:00" -> "7 AM", "07:30" -> "7:30 AM". */
export function timeLabel(hm) {
  const [h, m] = String(hm || '').split(':').map(Number);
  if (!Number.isFinite(h)) return '';
  const h12 = h % 12 || 12;
  return `${h12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
}
const OLD_DEFAULT = '06:30';                 // towns saved with the old default move to the new one (once)
const MOVED_KEY = 'newsletter_time_0730';
export const SEND_WINDOW_MIN = 180;       // send no later than this after the send time
const PENDING_DAYS = 7;
// Sign-up abuse limits. Bots typing other people's addresses can't subscribe anyone (double
// opt-in), but every confirm email spends sending quota and sender reputation, so:
const RESEND_CONFIRM_MS = 10 * 60e3;       // one confirm email per address per 10 minutes...
const CONFIRMS_PER_ADDRESS = 3;            // ...and at most 3 to an address until it confirms
const CONFIRMS_PER_HOUR = 15;              // all addresses together
const CONFIRMS_PER_DAY = 30;               // default; EMAIL_CONFIRM_DAILY_MAX overrides
const SEND_LIMIT_PER_DAY = 100;            // provider's daily limit (Resend free); EMAIL_DAILY_LIMIT overrides
const DAILY_HEADROOM = 5;                  // confirms never eat into what tomorrow's dailies need
const IP_PER_DAY = 10;                     // sign-up tries per IP per day (plus 5 per 10 minutes)
const CONFIRM_DAY_KEY = 'newsletter_confirms_day'; // meta: { day, n } (UTC day)
const MIN_FILL_MS = 1500;
const SETTINGS_KEY = 'newsletter_towns';   // meta: { [townId]: { on, time } }
const SECRET_KEY = 'newsletter_secret';
const LAST_KEY = (id, time) => `newsletter_last:${id}@${time}`; // local day the town's batch for that time went
export const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[a-z]{2,}$/i;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const siteOf = (town) => town.brand?.siteName || `${town.name} Buzz`;
const baseOf = (town) => townUrl(town).replace(/\/$/, '');
const safeUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '');

/** Local date and HH:MM in a time zone. */
export function localParts(tz, t = Date.now()) {
  const hm = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(t);
  return { ymd: localDate(tz, t), hm };
}
const toMin = (hm) => { const [h, m] = String(hm).split(':').map(Number); return h * 60 + m; };
export const validTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));

/** Is this town's email due now? */
export function isDue({ tz, time = DEFAULT_TIME, lastDay = null, now = Date.now() }) {
  const { ymd, hm } = localParts(tz, now);
  if (lastDay === ymd) return false;
  const late = toMin(hm) - toMin(time);
  return late >= 0 && late < SEND_WINDOW_MIN;
}

/** Check a sign-up form. Returns { ok, email } or { ok: false, error, silent? }. */
export function checkSignup(body = {}, now = Date.now()) {
  if (body.website) return { ok: false, silent: true, error: 'spam' };
  const opened = Number(body.openedAt);
  if (opened && now - opened < MIN_FILL_MS) return { ok: false, silent: true, error: 'too fast' };
  const email = String(body.email || '').trim().toLowerCase();
  if (!email || email.length > 200 || !EMAIL_RE.test(email)) return { ok: false, error: "That email address doesn't look right." };
  return { ok: true, email };
}

// ---------- the email itself ----------

const fmtTime = (tz, t) => new Date(t).toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
const fmtDay = (tz, t) => new Date(t).toLocaleDateString('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric' });
const shortDay = (tz, t) => new Date(t).toLocaleDateString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' });
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s; };

/**
 * What goes in a town's email today, from what the site already shows. Pure: give it
 * { alerts, tiles, events, feed, sky } (as the API has them). Returns null when there
 * is nothing worth sending.
 */
export function digestContent(town, data, now = Date.now()) {
  const tz = town.timezone || 'America/Denver';
  const today = localDate(tz, now);
  const alerts = (data.alerts || []).slice(0, 3);
  const alertIds = new Set(alerts.map((a) => a.id));
  const w = data.tiles?.weather;
  const weather = w?.ok ? {
    short: w.periods?.[0]?.short || w.short || '', hi: w.hi, lo: w.lo, unit: w.unit || 'F', snow: w.snow || null,
    detail: clip(w.periods?.[0]?.detail || '', 260), name: w.periods?.[0]?.name || 'Today',
    later: w.periods?.[1] ? { name: w.periods[1].name, detail: clip(w.periods[1].detail, 200) } : null,
    link: safeUrl(w.link), source: w.sourceLabel || 'National Weather Service',
  } : null;
  const r = data.tiles?.roads;
  const roads = r?.ok && r.routes?.length ? {
    routes: r.routes.slice(0, 6).map((x) => ({ label: x.label, status: x.status, level: x.level })),
    link: safeUrl(r.link), source: r.sourceLabel || '', fine: r.shortName || '',
  } : null;
  const l = data.tiles?.lifts;
  const snow = l?.ok && [l.new24, l.base, l.liftsOpen].some((x) => x != null) ? {
    new24: l.new24, overnight: l.overnight, base: l.base, condition: l.condition || '',
    lifts: l.liftsOpen != null && l.liftsTotal ? `${l.liftsOpen} of ${l.liftsTotal}` : null,
    trails: l.trailsOpen != null && l.trailsTotal ? `${l.trailsOpen} of ${l.trailsTotal}` : null,
    link: safeUrl(l.link), source: l.sourceLabel || '',
  } : null;
  const events = (data.events || []).filter((e) => e.startsAt && localDate(tz, e.startsAt) === today).slice(0, 6)
    .map((e) => ({ title: clip(e.title, 120), time: fmtTime(tz, e.startsAt), link: safeUrl(e.link), source: e.sourceLabel || '' }));
  const skip = new Set(['events', 'weather', 'lifts', 'roads']);
  const stories = (data.feed || [])
    .filter((x) => !alertIds.has(x.id) && !skip.has(x.category) && x.publishedAt > now - 48 * 3600e3)
    .slice(0, 6)
    .map((x) => ({ title: clip(x.title, 140), summary: clip(x.summary, 180), link: safeUrl(x.link), source: x.sourceLabel || '' }));
  const sky = data.sky?.ok && data.sky.today?.sunrise ? {
    sunrise: fmtTime(tz, data.sky.today.sunrise), sunset: data.sky.today.sunset ? fmtTime(tz, data.sky.today.sunset) : null,
    moon: data.sky.moon?.name || null,
  } : null;
  if (!alerts.length && !weather && !roads && !snow && !events.length && !stories.length) return null;
  return {
    site: siteOf(town), townName: town.name, url: baseOf(town), day: fmtDay(tz, now), shortDay: shortDay(tz, now), today,
    color: TOWN_THEMES[townTheme(town)], logo: emailLogo(town),
    alerts: alerts.map((a) => ({ title: a.title, summary: clip(a.summary, 240), link: safeUrl(a.link), source: a.sourceLabel || '' })),
    weather, roads, snow, events, stories, sky,
  };
}

/** Subject line: the same every day, e.g. "Telluride Daily Buzz · Wed, Dec 9". */
export function digestSubject(c) {
  return `${c.townName} Daily Buzz · ${c.shortDay}`;
}

/** Inbox preview text (shown after the subject): the day's lead item. */
export function digestPreheader(c) {
  const lead = c.alerts[0]?.title
    || (c.weather ? `${c.weather.short}${c.weather.hi != null ? `, high ${c.weather.hi}°` : ''}` : '')
    || c.stories[0]?.title || `Today in ${c.townName}`;
  return clip(lead, 140);
}

// ---------- email look: a logo built from HTML (no images, so it shows even when images are off) ----------
const SERIF = "Georgia,'Times New Roman',serif";
const SANS = 'Arial,Helvetica,sans-serif';
const AMBER = '#d98e2b';

/** The town's logo as email-safe HTML: name in white beside the blue ".buzz" circle (red rock for rock towns). */
export function emailLogo(town) {
  const word = String(town.brand?.logoWord || town.name.toLowerCase()).trim();
  const style = town.brand?.logo || 'thetown';
  const dot = style === 'rock' ? '#d9784a' : '#5aa3d6';
  const ink = style === 'rock' ? '#4a1c0a' : '#1a4360';
  const inside = style === 'own'
    ? `<span style="font:700 17px ${SERIF};color:${ink}">.buzz</span>`
    : `<span style="font:700 12px ${SERIF};color:${ink};display:block;line-height:13px;padding-top:6px">thetown</span><span style="font:700 15px ${SERIF};color:${ink};display:block;line-height:16px">.buzz</span>`;
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>
<td style="font:700 30px/1 ${SERIF};color:#f6efe2;padding-right:4px;white-space:nowrap">${esc(word)}</td>
<td style="width:60px;height:60px;border-radius:30px;background:${dot};text-align:center;vertical-align:middle">${inside}</td>
<td style="font-size:22px;padding-left:6px;vertical-align:bottom">&#128029;</td>
</tr></table>`;
}

/** Shared header band: logo on the town color, then a thin amber line and the kicker. */
function emailHeader(color, logo, kicker) {
  return `<tr><td style="background:${color};padding:22px 24px 18px">${logo}
  <div style="font:700 12px ${SANS};letter-spacing:2px;text-transform:uppercase;color:#f3d9a8;margin-top:12px">${kicker}</div>
</td></tr>
<tr><td style="height:4px;line-height:4px;font-size:0;background:${AMBER}">&nbsp;</td></tr>`;
}

const UNSUB = '%%UNSUBSCRIBE_URL%%'; // replaced per person at send time
const TIME_URL = '%%TIME_URL%%';      // "Change time" page, per person
const TIME_NOW = '%%SEND_TIME%%';     // the person's delivery time, e.g. "7 AM"
/** Fill in one person's links. */
const personal = (s, { unsub, timeUrl, time }) => s.replaceAll(UNSUB, unsub).replaceAll(TIME_URL, timeUrl).replaceAll(TIME_NOW, time);

/** HTML and plain text for one day's email. The footer's unsubscribe link is filled per person. */
export function renderDigest(c, { postalAddress = '' } = {}) {
  const a = (href, text, style = '') => (href ? `<a href="${esc(href)}" style="color:${c.color};${style}">${esc(text)}</a>` : esc(text));
  const h2 = (t, icon = '') => `<h2 style="font:700 18px ${SERIF};color:${c.color};margin:28px 0 10px;padding-bottom:6px;border-bottom:2px solid #f3d9a8">${icon ? `<span style="font-size:18px">${icon}</span>&nbsp; ` : ''}${esc(t)}</h2>`;
  const src = (s, href) => (s ? `<p style="margin:4px 0 0;font-size:12px;color:#6b7781">${href ? a(href, s, 'color:#6b7781') : esc(s)}</p>` : '');
  const p = (html, style = '') => `<p style="margin:0 0 6px;${style}">${html}</p>`;
  const deg = (n, u) => (n == null ? '' : `${n}°${u === 'C' ? 'C' : ''}`);
  const LEVEL = { closed: '#b3261e', caution: '#a86200', ok: '#2e7d32', unknown: '#6b7781' };
  const parts = [];
  const text = [`${c.site.toUpperCase()} · THE DAILY BUZZ`, c.day, ''];

  if (c.alerts.length) {
    parts.push(...c.alerts.map((x) => `<div style="background:#fdecea;border-left:4px solid #b3261e;padding:10px 12px;margin:0 0 10px;border-radius:4px">
      ${p(`<strong style="color:#b3261e">${a(x.link, x.title, 'color:#b3261e')}</strong>`)}${x.summary ? p(esc(x.summary), 'font-size:14px') : ''}${src(x.source)}</div>`));
    c.alerts.forEach((x) => text.push(`ALERT: ${x.title}`, x.summary, x.link, ''));
  }
  if (c.weather) {
    const w = c.weather;
    const hl = [w.hi != null && `High ${deg(w.hi, w.unit)}`, w.lo != null && `low ${deg(w.lo, w.unit)}`].filter(Boolean).join(', ');
    parts.push(h2('Weather', '&#127780;&#65039;'),
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f3ea;border-radius:8px;margin:0 0 8px"><tr><td style="padding:12px 14px">
        <div style="font:700 20px ${SERIF};color:#1d2731">${esc(w.short)}</div>
        ${hl || w.snow ? `<div style="font-size:15px;color:#3c4852;margin-top:2px">${esc(hl)}${w.snow ? `${hl ? ' · ' : ''}<strong style="color:${c.color}">New snow ${esc(w.snow)}</strong>` : ''}</div>` : ''}
      </td></tr></table>`,
      w.detail ? p(`${esc(w.name)}: ${esc(w.detail)}`, 'font-size:14px;color:#3c4852') : '',
      w.later?.detail ? p(`${esc(w.later.name)}: ${esc(w.later.detail)}`, 'font-size:14px;color:#3c4852') : '',
      src(w.source, w.link));
    text.push('WEATHER', `${w.short}${hl ? ` · ${hl}` : ''}${w.snow ? ` · New snow ${w.snow}` : ''}`, w.detail ? `${w.name}: ${w.detail}` : '', '');
  }
  if (c.roads) {
    parts.push(h2('Roads', '&#128663;'), ...c.roads.routes.map((x) => p(`<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${LEVEL[x.level] || LEVEL.unknown};margin-right:6px"></span><strong>${esc(x.label)}</strong> · ${esc(x.status)}`)),
      src(c.roads.source, c.roads.link));
    text.push('ROADS', ...c.roads.routes.map((x) => `${x.label}: ${x.status}`), '');
  }
  if (c.snow) {
    const s = c.snow;
    const bits = [s.new24 != null && `${s.new24}" new in 24 h`, s.base != null && `${s.base}" base`, s.lifts && `${s.lifts} lifts open`, s.trails && `${s.trails} trails`, s.condition].filter(Boolean);
    parts.push(h2('Lifts & snow', '&#9975;&#65039;'), p(esc(bits.join(' · '))), src(s.source, s.link));
    text.push('LIFTS & SNOW', bits.join(' · '), '');
  }
  if (c.events.length) {
    parts.push(h2('Happening today', '&#128197;'), ...c.events.map((e) => p(`<span style="color:#6b7781;font-size:14px">${esc(e.time)}</span> &nbsp;${a(e.link, e.title)}`)));
    text.push('TODAY', ...c.events.map((e) => `${e.time}  ${e.title}${e.link ? ` <${e.link}>` : ''}`), '');
  }
  if (c.stories.length) {
    parts.push(h2('Top stories', '&#128240;'), ...c.stories.map((x) => `<div style="margin:0 0 12px">${p(`<strong>${a(x.link, x.title, 'text-decoration:none')}</strong>`)}${x.summary ? p(esc(x.summary), 'font-size:14px;color:#3c4852') : ''}${src(x.source)}</div>`));
    text.push('TOP STORIES', ...c.stories.flatMap((x) => [`${x.title} (${x.source})`, x.link, '']));
  }
  if (c.sky) {
    const line = [`Sunrise ${c.sky.sunrise}`, c.sky.sunset && `sunset ${c.sky.sunset}`, c.sky.moon].filter(Boolean).join(' · ');
    parts.push(h2('Sun & moon', '&#127749;'), p(esc(line)));
    text.push('SUN & MOON', line, '');
  }
  const address = postalAddress ? `${LEGAL.operator}, ${postalAddress}` : LEGAL.operator;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(c.site)}</title></head>
<body style="margin:0;padding:0;background:#efe9dd">
<div style="display:none;max-height:0;overflow:hidden">${esc(digestPreheader(c))}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#efe9dd"><tr><td align="center" style="padding:20px 8px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden">
${emailHeader(c.color, c.logo, `The Daily Buzz &middot; ${esc(c.day)}`)}
<tr><td style="padding:20px 24px 8px;font:15px/1.5 ${SANS};color:#1d2731">
<p style="margin:0 0 4px;font:700 22px ${SERIF};color:#1d2731">Good morning, ${esc(c.townName)}!</p>
<p style="margin:0 0 6px;color:#3c4852">Here's what's buzzing today.</p>
${parts.join('\n')}
<p style="margin:30px 0 6px;text-align:center"><a href="${esc(c.url)}/" style="display:inline-block;background:${c.color};color:#ffffff;text-decoration:none;font:bold 16px ${SANS};padding:13px 24px;border-radius:999px">Open ${esc(c.site)} for live updates &rarr;</a></p>
<p style="margin:14px 0 8px;text-align:center;font:italic 15px ${SERIF};color:#3c4852">Have a great day out there. &mdash; The Buzz &#128029;</p>
${(() => {
  const subj = `The Daily Buzz for ${c.townName}`;
  const body = `I get this ${c.townName} morning email and thought you'd like it. Sign up free: ${c.url}/daily`;
  const mail = `mailto:?subject=${encodeURIComponent(subj)}&body=${encodeURIComponent(body)}`;
  return `<p style="margin:0 0 8px;text-align:center;font-size:14px;color:#3c4852">Enjoying the Buzz? <a href="${esc(mail)}" style="color:${c.color}">Send it to a friend</a>. They can sign up at ${a(`${c.url}/daily`, `${c.url.replace(/^https?:\/\//, '')}/daily`)}.</p>`;
})()}
</td></tr>
<tr><td style="padding:16px 24px 22px;font:12px/1.5 ${SANS};color:#6b7781;background:#faf7f1;border-top:1px solid #ece4d4">
  You're getting this because you signed up for the Daily Buzz for ${esc(c.townName)} at ${a(`${c.url}/`, c.url.replace(/^https?:\/\//, ''), 'color:#6b7781')}.
  Not for emergencies: call 911. Every item links to its source.<br>
  Arrives at ${TIME_NOW} each morning · <a href="${TIME_URL}" style="color:#6b7781">Change time</a><br>
  <a href="${UNSUB}" style="color:#6b7781">Unsubscribe</a> · <a href="${esc(c.url)}/privacy" style="color:#6b7781">Privacy</a><br>
  ${esc(address)}
</td></tr>
</table></td></tr></table></body></html>`;
  text.push(`Live updates: ${c.url}/`, '', `Enjoying the Buzz? Send it to a friend. They can sign up at ${c.url}/daily`, '', `You're getting this because you signed up for the Daily Buzz for ${c.townName}. Not for emergencies: call 911.`,
    `Arrives at ${TIME_NOW} each morning. Change time: ${TIME_URL}`, `Unsubscribe: ${UNSUB}`, address);
  return { subject: digestSubject(c), html, text: text.filter((x, i, all) => !(x === '' && all[i - 1] === '')).join('\n') };
}

export function confirmMessage(town, link) {
  const site = siteOf(town);
  const color = TOWN_THEMES[townTheme(town)];
  const li = (icon, t) => `<tr><td style="width:30px;font-size:18px;padding:4px 0;vertical-align:top">${icon}</td><td style="padding:5px 0;font:15px/1.4 ${SANS};color:#1d2731">${t}</td></tr>`;
  return {
    subject: `Confirm your ${site} Daily Buzz email`,
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(site)}</title></head>
<body style="margin:0;padding:0;background:#efe9dd">
<div style="display:none;max-height:0;overflow:hidden">One click and ${esc(town.name)} lands in your inbox every morning.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#efe9dd"><tr><td align="center" style="padding:20px 8px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;background:#ffffff;border-radius:12px;overflow:hidden">
${emailHeader(color, emailLogo(town), 'The Daily Buzz')}
<tr><td style="padding:24px 26px 8px;font:15px/1.5 ${SANS};color:#1d2731">
<h1 style="font:700 24px ${SERIF};margin:0 0 10px;color:#1d2731">One click to go!</h1>
<p style="margin:0 0 14px">Someone (hopefully you) asked for the Daily Buzz for ${esc(town.name)}. Every morning, you'll get:</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 6px">
${li('&#9888;&#65039;', 'Alerts that matter today')}
${li('&#127780;&#65039;', 'The weather, plus new snow')}
${li('&#128663;', 'Road conditions')}
${li('&#128197;', "What's happening around town")}
${li('&#128240;', 'The top local stories, each linked to its source')}
</table>
<p style="text-align:center;margin:26px 0 22px"><a href="${esc(link)}" style="background:${color};color:#ffffff;text-decoration:none;font:bold 17px ${SANS};padding:14px 28px;border-radius:999px;display:inline-block">Yes, send me the Daily Buzz &#128029;</a></p>
<p style="font-size:13px;color:#6b7781;margin:0 0 6px">If you didn't ask for this, just ignore this email and you won't hear from us again. The link works for ${PENDING_DAYS} days.</p>
</td></tr>
<tr><td style="padding:14px 26px 20px;font:12px/1.5 ${SANS};color:#6b7781;background:#faf7f1;border-top:1px solid #ece4d4">${esc(site)} &middot; ${esc(LEGAL.operator)}</td></tr>
</table></td></tr></table></body></html>`,
    text: `Someone (hopefully you) asked for the Daily Buzz for ${town.name}. Every morning: alerts, weather and new snow, roads, what's happening around town, and the top local stories, each linked to its source.\n\nConfirm here: ${link}\n\nIf you didn't ask for this, ignore this email and you won't hear from us again. The link works for ${PENDING_DAYS} days.\n\n${site} · ${LEGAL.operator}`,
  };
}

// ---------- subscribers, sending, links ----------

export function createNewsletter({ db, sender, getTowns, env = process.env, log = console, now: clock = () => Date.now(), getData, allowLogOnly = false, fetchImpl = null }) {
  const raw = db.raw;
  let secret = db.getMeta(SECRET_KEY);
  if (!secret) { secret = crypto.randomBytes(32).toString('base64url'); db.setMeta(SECRET_KEY, secret); }
  const mac = (...parts) => crypto.createHmac('sha256', secret).update(parts.join(':')).digest('base64url').slice(0, 32);
  const same = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  const postalAddress = () => String(env.EMAIL_POSTAL_ADDRESS || '').trim();
  const limit = createLimiter();
  const limitDay = createLimiter({ max: IP_PER_DAY, windowMs: 24 * 3600e3 });
  let confirmsThisHour = { at: 0, n: 0 };
  const num = (v, d) => (Number.isFinite(Number(v)) && String(v).trim() !== '' ? Number(v) : d);
  /** Confirm emails left today: the daily cap, less what the active subscribers' dailies will need. */
  function confirmBudget(n = clock()) {
    const day = new Date(n).toISOString().slice(0, 10);
    let used = { day, n: 0 };
    try { const v = JSON.parse(db.getMeta(CONFIRM_DAY_KEY) || 'null'); if (v?.day === day) used = v; } catch { /* reset */ }
    const active = raw.prepare("SELECT COUNT(*) AS n FROM email_subs WHERE status = 'active'").get().n;
    const room = num(env.EMAIL_DAILY_LIMIT, SEND_LIMIT_PER_DAY) - active - DAILY_HEADROOM;
    return { used, left: Math.min(num(env.EMAIL_CONFIRM_DAILY_MAX, CONFIRMS_PER_DAY), room) - used.n };
  }
  const turnstileOn = () => !!(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY);
  /** Cloudflare Turnstile check (only when both keys are set). */
  async function turnstileOk(token, ip) {
    if (!turnstileOn()) return true;
    if (!token) return false;
    try {
      const body = new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: String(token).slice(0, 2048), ...(ip ? { remoteip: ip } : {}) });
      const res = await (fetchImpl || fetch)('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body, signal: AbortSignal.timeout(8000) });
      return !!(await res.json())?.success;
    } catch (e) { log.warn?.(`newsletter: turnstile check failed: ${e.message}`); return false; }
  }

  const settingsAll = () => { try { return JSON.parse(db.getMeta(SETTINGS_KEY) || '{}') || {}; } catch { return {}; } };
  // Dec 2026: the default moved from 6:30 to 7:30 (after the morning snow reports). Towns
  // saved at 6:30 were on the old default, so move them too, once.
  if (!db.getMeta(MOVED_KEY)) {
    const all = settingsAll();
    for (const v of Object.values(all)) if (v && v.time === OLD_DEFAULT) v.time = DEFAULT_TIME;
    db.setMeta(SETTINGS_KEY, JSON.stringify(all));
    db.setMeta(MOVED_KEY, '1');
  }
  const settingsFor = (id) => ({ on: true, time: DEFAULT_TIME, ...(settingsAll()[id] || {}) });
  const townById = (id) => getTowns().find((t) => t.id === id) || null;
  /**
   * Is sign-up open on this town's site? Live towns that are switched on, and only once
   * real sending works (a confirm email that only goes to the log would strand people).
   * allowLogOnly: demo mode and tests.
   */
  const openFor = (town) => !!town && town.status !== 'draft' && settingsFor(town.id).on && (!!sender.live || allowLogOnly);

  const row = (id) => raw.prepare('SELECT * FROM email_subs WHERE id = ?').get(Number(id)) || null;
  const confirmToken = (r) => `${r.id}.${mac('confirm', r.id, r.created_at)}`;
  const unsubToken = (r) => `${r.id}.${mac('unsub', r.id)}`;
  function fromToken(token, kind) {
    const m = String(token || '').match(/^(\d+)\.([\w-]{32})$/);
    if (!m) return null;
    const r = row(m[1]);
    if (!r) return null;
    const want = kind === 'confirm' ? mac('confirm', r.id, r.created_at) : mac('unsub', r.id);
    return same(want, m[2]) ? r : null;
  }
  const linkFor = (town, path, token) => `${townUrl(town).replace(/\/$/, '')}${path}?t=${encodeURIComponent(token)}`;

  async function sendConfirm(town, r) {
    const n = clock();
    const b = confirmBudget(n);
    if (b.left <= 0) { log.warn?.('newsletter: daily confirm-email cap reached'); throw new Error('Too many sign-ups today. Please try again tomorrow.'); }
    if (n - confirmsThisHour.at > 3600e3) confirmsThisHour = { at: n, n: 0 };
    if (confirmsThisHour.n >= CONFIRMS_PER_HOUR) throw new Error('Too many sign-ups right now. Please try again in an hour.');
    confirmsThisHour.n++;
    db.setMeta(CONFIRM_DAY_KEY, JSON.stringify({ day: b.used.day, n: b.used.n + 1 }));
    const m = confirmMessage(town, linkFor(town, '/email/confirm', confirmToken(r)));
    await sender.sendOne({ to: r.email, ...m, tag: 'confirm', metadata: { town: town.id } });
    raw.prepare('UPDATE email_subs SET confirm_sent = ?, confirm_count = confirm_count + 1 WHERE id = ?').run(n, r.id);
  }

  /** A sign-up from a town site. Always answers the same way, so it can't be used to look up who subscribes. */
  async function subscribe(town, body, ip = '') {
    if (!openFor(town)) return { ok: false, status: 404, error: "This town's email isn't open for sign-ups yet." };
    if (!limit(ip, clock()) || !limitDay(ip, clock())) return { ok: false, status: 429, error: "You've tried a few times already. Please wait a while and try again." };
    const c = checkSignup(body, clock());
    if (!c.ok) return c.silent ? { ok: true } : { ok: false, status: 400, error: c.error };
    if (!(await turnstileOk(body.turnstile, ip))) return { ok: false, status: 400, error: "We couldn't check that you're a person. Please reload the page and try again." };
    const n = clock();
    const pick = validPick(body.time) ? body.time : PICK_DEFAULT;
    let r = raw.prepare('SELECT * FROM email_subs WHERE email = ? AND town_id = ?').get(c.email, town.id);
    if (r && (r.status === 'active' || r.status === 'bounced' || r.status === 'complained')) return { ok: true };
    if (r && r.status === 'pending' && r.confirm_sent && n - r.confirm_sent < RESEND_CONFIRM_MS) return { ok: true };
    if (r && r.status === 'pending' && n - r.created_at >= PENDING_DAYS * 86400e3) { // old link expired: start over
      raw.prepare('UPDATE email_subs SET created_at = ?, confirm_count = 0 WHERE id = ?').run(n, r.id);
      r = row(r.id);
    }
    if (r && r.status === 'pending' && r.confirm_count >= CONFIRMS_PER_ADDRESS) return { ok: true }; // looks like someone else's address
    if (!r) {
      const id = Number(raw.prepare('INSERT INTO email_subs (email, town_id, status, created_at, send_time) VALUES (?, ?, ?, ?, ?)').run(c.email, town.id, 'pending', n, pick).lastInsertRowid);
      r = row(id);
    } else if (r.status === 'unsubscribed') {
      raw.prepare("UPDATE email_subs SET status = 'pending', created_at = ?, confirmed_at = NULL, ended_at = NULL, confirm_count = 0, send_time = ? WHERE id = ?").run(n, pick, r.id);
      r = row(r.id);
    } else {
      raw.prepare('UPDATE email_subs SET send_time = ? WHERE id = ?').run(pick, r.id); // still pending: the latest pick wins
    }
    try {
      await sendConfirm(town, r);
    } catch (e) {
      log.warn?.(`newsletter: confirm email failed for ${town.id}: ${e.message}`);
      return { ok: false, status: 502, error: /Too many/.test(e.message) ? e.message : "We couldn't send the confirm email just now. Please try again in a few minutes." };
    }
    log.info?.(`newsletter: sign-up for ${town.id} (confirm sent)`);
    return { ok: true };
  }

  /** Look a link up without changing anything (the page shown before the button). */
  function peek(token, kind) {
    const r = fromToken(token, kind);
    if (!r) return null;
    return { email: r.email, town: townById(r.town_id), status: r.status, time: timeOf(r) };
  }
  /** The person's delivery time: their pick, or the town's send time. */
  const timeOf = (r) => r.send_time || settingsFor(r.town_id).time;
  /** "Change time" link from the email (same signed token as unsubscribe). */
  function setTime(token, time) {
    const r = fromToken(token, 'unsub');
    if (!r) return null;
    if (!validPick(time)) return { email: r.email, town: townById(r.town_id), status: r.status, time: timeOf(r), error: 'Pick one of the times.' };
    if (r.status === 'active' || r.status === 'pending') {
      raw.prepare('UPDATE email_subs SET send_time = ? WHERE id = ?').run(time, r.id);
      log.info?.(`newsletter: time changed to ${time} for ${r.town_id}`);
    }
    return { email: r.email, town: townById(r.town_id), status: r.status, time };
  }
  const timeLink = (town, r) => linkFor(town, '/email/time', unsubToken(r));
  function confirm(token) {
    const r = fromToken(token, 'confirm');
    if (!r) return null;
    if (r.status === 'pending') raw.prepare("UPDATE email_subs SET status = 'active', confirmed_at = ? WHERE id = ?").run(clock(), r.id);
    if (r.status === 'pending') log.info?.(`newsletter: confirmed for ${r.town_id}`);
    return { email: r.email, town: townById(r.town_id), status: r.status === 'pending' ? 'active' : r.status, time: timeOf(r) };
  }
  function unsubscribe(token) {
    const r = fromToken(token, 'unsub');
    if (!r) return null;
    if (r.status === 'active' || r.status === 'pending') {
      raw.prepare("UPDATE email_subs SET status = 'unsubscribed', ended_at = ? WHERE id = ?").run(clock(), r.id);
      log.info?.(`newsletter: unsubscribed from ${r.town_id}`);
    }
    return { email: r.email, town: townById(r.town_id), status: 'unsubscribed' };
  }

  function end(email, status, townId = null) {
    const e = String(email || '').trim().toLowerCase();
    if (!e) return 0;
    const sql = `UPDATE email_subs SET status = ?, ended_at = ? WHERE email = ? AND status IN ('active', 'pending')${townId ? ' AND town_id = ?' : ''}`;
    return Number(raw.prepare(sql).run(status, clock(), e, ...(townId ? [townId] : [])).changes);
  }
  /**
   * Resend webhook (email.bounced, email.complained, email.suppressed). Takes the raw
   * body and headers so the signature can be checked. Temporary bounces are ignored.
   */
  function webhook(headers = {}, rawBody = '') {
    if (!verifyWebhook(String(env.RESEND_WEBHOOK_SECRET || ''), headers, rawBody, clock())) return { status: 401 };
    let ev;
    try { ev = JSON.parse(rawBody); } catch { return { status: 400 }; }
    const to = Array.isArray(ev?.data?.to) ? ev.data.to : [ev?.data?.to].filter(Boolean);
    let status = null;
    if (ev.type === 'email.complained') status = 'complained';
    else if (ev.type === 'email.suppressed') status = 'bounced';
    else if (ev.type === 'email.bounced' && ev.data?.bounce?.type !== 'Temporary') status = 'bounced';
    let n = 0;
    if (status) for (const addr of to) n += end(addr, status);
    if (n) log.info?.(`newsletter: ${ev.type} turned off ${n} sign-up(s)`);
    return { status: 200 };
  }

  const record = (townId, kind, day, subject, sent, failed, error = null, time = null) =>
    raw.prepare('INSERT INTO email_sends (town_id, kind, day, subject, sent, failed, error, at, send_time) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(townId, kind, day, subject, sent, failed, error, clock(), time);

  /** Today's email for a town, or null when there is nothing to say. */
  function build(town) {
    const c = digestContent(town, getData(town), clock());
    return c ? renderDigest(c, { postalAddress: postalAddress() }) : null;
  }

  /** Confirmed subscribers of a town whose delivery time is `time` (all of them when null). */
  function subsAt(town, time = null) {
    const all = raw.prepare("SELECT * FROM email_subs WHERE town_id = ? AND status = 'active' ORDER BY id").all(town.id);
    return time ? all.filter((r) => timeOf(r) === time) : all;
  }
  /** The delivery times this town has subscribers for, earliest first. */
  const timesFor = (town) => [...new Set(subsAt(town).map(timeOf))].sort();

  /**
   * Send today's email to the town's confirmed subscribers at one delivery time (everyone
   * when time is null). Someone who already got today's email (they moved to a later time
   * after it went) is skipped.
   */
  async function sendDaily(town, time = null) {
    const tz = town.timezone || 'America/Denver';
    const day = localDate(tz, clock());
    if (!postalAddress()) {
      record(town.id, 'daily', day, '', 0, 0, 'Not sent: EMAIL_POSTAL_ADDRESS is missing from .env (the law needs a mailing address in every newsletter).', time);
      log.warn?.(`newsletter: ${town.id} not sent, EMAIL_POSTAL_ADDRESS is not set`);
      return { sent: 0, failed: 0, skipped: 'no postal address' };
    }
    const subs = subsAt(town, time).filter((r) => !r.last_sent || localDate(tz, r.last_sent) !== day);
    if (!subs.length) return { sent: 0, failed: 0, skipped: 'no subscribers' };
    const mail = build(town);
    if (!mail) { record(town.id, 'daily', day, '', 0, 0, 'Not sent: nothing to report today.', time); return { sent: 0, failed: 0, skipped: 'empty' }; }
    const messages = subs.map((r) => {
      const unsub = linkFor(town, '/email/unsubscribe', unsubToken(r));
      const links = { unsub, timeUrl: timeLink(town, r), time: timeLabel(timeOf(r)) };
      return {
        to: r.email, subject: mail.subject, html: personal(mail.html, links), text: personal(mail.text, links),
        from: `"${siteOf(town).replace(/"/g, '')}" <${sender.from}>`,
        tag: 'daily', metadata: { town: town.id },
        headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      };
    });
    // Same town, day and time = same key, so a retry after a crash can't double-send through Resend.
    const results = await sender.sendBatch(messages, { key: `daily:${town.id}:${day}${time ? `:${time}` : ''}` });
    let sent = 0, failed = 0;
    const errors = new Set();
    const n = clock();
    results.forEach((x, i) => {
      if (x.ok) { sent++; raw.prepare('UPDATE email_subs SET last_sent = ? WHERE id = ?').run(n, subs[i].id); return; }
      failed++;
      errors.add(x.error);
    });
    record(town.id, 'daily', day, mail.subject, sent, failed, errors.size ? [...errors].slice(0, 3).join('; ') : null, time);
    log.info?.(`newsletter: ${town.id} daily${time ? ` (${time})` : ''} sent to ${sent}${failed ? `, ${failed} failed` : ''}`);
    return { sent, failed };
  }

  /** The admin's "Send a test": today's email for a town to one address. */
  async function sendTest(town, to) {
    const email = String(to || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw new Error("That email address doesn't look right.");
    const mail = build(town);
    if (!mail) throw new Error('There is nothing to put in the email yet (no weather, alerts, roads, events or stories).');
    const unsub = `${townUrl(town).replace(/\/$/, '')}/email/unsubscribe?t=test`;
    const links = { unsub, timeUrl: unsub, time: timeLabel(settingsFor(town.id).time) };
    const [r] = await sender.sendBatch([{ to: email, subject: `[Test] ${mail.subject}`, html: personal(mail.html, links), text: personal(mail.text, links),
      from: `"${siteOf(town).replace(/"/g, '')}" <${sender.from}>`, tag: 'test', metadata: { town: town.id } }]);
    record(town.id, 'test', localDate(town.timezone || 'America/Denver', clock()), `[Test] ${mail.subject}`, r.ok ? 1 : 0, r.ok ? 0 : 1, r.ok ? null : r.error);
    if (!r.ok) throw new Error(r.error);
    return { subject: mail.subject };
  }

  /** The preview the admin opens in a new tab (unsubscribe link goes nowhere). */
  function preview(town) {
    const mail = build(town);
    const links = { unsub: '#', timeUrl: '#', time: timeLabel(settingsFor(town.id).time) };
    return mail ? { subject: mail.subject, html: personal(mail.html, links), text: personal(mail.text, { ...links, unsub: '(link)', timeUrl: '(link)' }) } : null;
  }

  // Every minute: send what's due, and clear out sign-ups nobody confirmed.
  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      raw.prepare("DELETE FROM email_subs WHERE status = 'pending' AND created_at < ?").run(clock() - PENDING_DAYS * 86400e3);
      for (const town of getTowns()) {
        if (!openFor(town)) continue;
        const tz = town.timezone || 'America/Denver';
        // One batch per delivery time people picked (5, 6, 7, 8 AM, or the town's time).
        for (const time of timesFor(town)) {
          if (!isDue({ tz, time, lastDay: db.getMeta(LAST_KEY(town.id, time)), now: clock() })) continue;
          // Marked before sending: after a crash mid-send, missing a day beats sending twice.
          db.setMeta(LAST_KEY(town.id, time), localDate(tz, clock()));
          try { await sendDaily(town, time); } catch (e) { log.warn?.(`newsletter: ${town.id} ${time} send failed: ${e.message}`); record(town.id, 'daily', localDate(tz, clock()), '', 0, 0, e.message, time); }
        }
      }
    } finally { busy = false; }
  }
  let timer = null;
  const start = () => { timer = setInterval(() => tick().catch((e) => log.warn?.(`newsletter tick: ${e.message}`)), 60e3); timer.unref?.(); };
  const stop = () => clearInterval(timer);

  // ---------- admin ----------
  function adminState() {
    const counts = {};
    for (const r of raw.prepare('SELECT town_id, status, COUNT(*) AS n FROM email_subs GROUP BY town_id, status').all()) {
      (counts[r.town_id] ||= {})[r.status] = r.n;
    }
    const byTime = {};
    for (const r of raw.prepare("SELECT town_id, send_time, COUNT(*) AS n FROM email_subs WHERE status = 'active' GROUP BY town_id, send_time").all()) {
      const k = r.send_time || settingsFor(r.town_id).time;
      (byTime[r.town_id] ||= {})[k] = (byTime[r.town_id][k] || 0) + r.n;
    }
    const lastSend = {};
    for (const r of raw.prepare("SELECT town_id, MAX(at) AS at FROM email_sends WHERE kind = 'daily' AND sent > 0 GROUP BY town_id").all()) lastSend[r.town_id] = r.at;
    return {
      live: !!sender.live,
      from: sender.from,
      replyTo: String(env.EMAIL_REPLY_TO || 'feedback@thetown.buzz'),
      postalAddress: postalAddress(),
      webhook: !!String(env.RESEND_WEBHOOK_SECRET || ''),
      towns: getTowns().map((t) => {
        const s = settingsFor(t.id);
        return { id: t.id, name: t.name, state: t.state || '', status: t.status, url: townUrl(t), tz: t.timezone || 'America/Denver',
          on: s.on, time: s.time, open: openFor(t), counts: counts[t.id] || {}, byTime: byTime[t.id] || {}, lastSent: lastSend[t.id] || null };
      }),
      sends: raw.prepare('SELECT * FROM email_sends ORDER BY at DESC LIMIT 30').all()
        .map((r) => ({ town: r.town_id, kind: r.kind, day: r.day, time: r.send_time || null, subject: r.subject, sent: r.sent, failed: r.failed, error: r.error, at: r.at })),
      subscribers: raw.prepare('SELECT * FROM email_subs ORDER BY created_at DESC LIMIT 1000').all()
        .map((r) => ({ id: r.id, email: r.email, town: r.town_id, status: r.status, time: timeOf(r), picked: !!r.send_time, createdAt: r.created_at, confirmedAt: r.confirmed_at, endedAt: r.ended_at, lastSent: r.last_sent })),
    };
  }
  function saveTown(id, { on, time }) {
    if (!townById(id)) throw new Error('No such town');
    if (time != null && !validTime(time)) throw new Error('Use a time like 07:30.');
    const all = settingsAll();
    all[id] = { ...settingsFor(id), ...(on != null ? { on: !!on } : {}), ...(time != null ? { time } : {}) };
    db.setMeta(SETTINGS_KEY, JSON.stringify(all));
  }
  function remove(id) {
    return raw.prepare('DELETE FROM email_subs WHERE id = ?').run(Number(id)).changes > 0;
  }

  // ---------- signed-in visitors (Settings switch) ----------
  // Their address is already proven by the sign-in code, so no confirm email is needed.
  /** 'active' | 'pending' | 'off' | 'blocked' (bounced or marked as spam) for an address and town. */
  function statusFor(email, townId) {
    const r = raw.prepare('SELECT status FROM email_subs WHERE email = ? AND town_id = ?').get(String(email || '').toLowerCase(), townId);
    if (!r || r.status === 'unsubscribed') return 'off';
    return r.status === 'bounced' || r.status === 'complained' ? 'blocked' : r.status;
  }
  /** A signed-in visitor's delivery time for a town (their pick, or the town's time). */
  function timeForMember(email, townId) {
    const r = raw.prepare('SELECT * FROM email_subs WHERE email = ? AND town_id = ?').get(String(email || '').toLowerCase(), townId);
    return r ? timeOf(r) : PICK_DEFAULT;
  }
  /**
   * Turn a town's Daily Buzz on or off for a signed-in visitor, and/or set their delivery
   * time (one of SEND_TIMES). Returns { status, time } or { error }.
   */
  function setForMember(town, email, on, time = null) {
    const e = String(email || '').trim().toLowerCase();
    if (!e) return { error: 'Sign in first' };
    if (time != null && !validPick(time)) return { error: 'Pick one of the times.' };
    const now0 = clock();
    const r = raw.prepare('SELECT * FROM email_subs WHERE email = ? AND town_id = ?').get(e, town.id);
    if (!on) {
      if (r && (r.status === 'active' || r.status === 'pending')) {
        raw.prepare("UPDATE email_subs SET status = 'unsubscribed', ended_at = ? WHERE id = ?").run(now0, r.id);
        log.info?.(`newsletter: turned off in Settings for ${town.id}`);
      }
      return { status: statusFor(e, town.id), time: timeForMember(e, town.id) };
    }
    if (!openFor(town)) return { error: "This town's email isn't open yet." };
    if (r && (r.status === 'bounced' || r.status === 'complained')) return { error: "Our emails to this address didn't get through before, so we stopped sending. Email feedback@thetown.buzz and we'll turn it back on." };
    if (!r) raw.prepare("INSERT INTO email_subs (email, town_id, status, created_at, confirmed_at, send_time) VALUES (?, ?, 'active', ?, ?, ?)").run(e, town.id, now0, now0, time || PICK_DEFAULT);
    else {
      if (r.status !== 'active') raw.prepare("UPDATE email_subs SET status = 'active', confirmed_at = ?, ended_at = NULL WHERE id = ?").run(now0, r.id);
      if (time) raw.prepare('UPDATE email_subs SET send_time = ? WHERE id = ?').run(time, r.id);
    }
    if (r?.status !== 'active') log.info?.(`newsletter: turned on in Settings for ${town.id}`);
    else if (time) log.info?.(`newsletter: time set to ${time} in Settings for ${town.id}`);
    return { status: 'active', time: timeForMember(e, town.id) };
  }

  const turnstileSiteKey = () => (turnstileOn() ? String(env.TURNSTILE_SITE_KEY) : '');
  return { subscribe, peek, confirm, unsubscribe, setTime, timeForMember, webhook, sendDaily, sendTest, preview, tick, start, stop, openFor, adminState, saveTown, remove, settingsFor, turnstileSiteKey, statusFor, setForMember };
}

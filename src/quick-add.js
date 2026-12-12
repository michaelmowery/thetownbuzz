// Quick add: paste a social post, flyer text or email and get an event or a resource
// (place or business) filled in, for the admin's Quick add page.
//
// Two ways to read the paste:
//  - rules (always): dates, times, phone numbers, web addresses, street addresses and
//    a title picked out with patterns. Free and instant, good for most posts.
//  - AI (when ANTHROPIC_API_KEY is set in .env): one Claude call with a JSON schema,
//    which also writes a short title and summary. Falls back to the rules on any error.
// Nothing is saved here: the admin shows the fields to check, then saves through the
// usual /source and /resource routes.
import { RESOURCE_CATEGORIES } from './resources.js';
import { skyFor, localDate, localMidnight } from './sky.js';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DAY = 86400e3;
const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const validDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T12:00:00Z`).toISOString().startsWith(s);

// Emoji and pictographs (posts are full of them), plus the replacement character.
const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}\u{1F3FB}-\u{1F3FF}\u{FFFD}]/gu;
const clean = (s) => String(s || '').replace(EMOJI, ' ').replace(/[ \t]+/g, ' ').trim();
const lines = (text) => String(text || '').split(/\r?\n/).map(clean).filter(Boolean);

/** A month and day (with or without a year) in the text, as YYYY-MM-DD, or ''. */
export function findDate(text, today) {
  const t = String(text || '');
  const [ty] = today.split('-').map(Number);
  // A date with no year is the next one on or after today (a week's grace for recent posts).
  const nextYear = (m, d) => {
    let s = ymd(ty, m, d);
    if (s < addDays(today, -7)) s = ymd(ty + 1, m, d);
    return validDay(s) ? s : '';
  };
  let m = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m && validDay(m[0])) return m[0];
  m = t.match(new RegExp(`\\b${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`, 'i'));
  if (m) {
    const mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1;
    const s = m[3] ? ymd(+m[3], mo, +m[2]) : nextYear(mo, +m[2]);
    if (validDay(s)) return s;
  }
  m = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}\\b(?:,?\\s+(\\d{4}))?`, 'i'));
  if (m) {
    const mo = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1;
    const s = m[3] ? ymd(+m[3], mo, +m[1]) : nextYear(mo, +m[1]);
    if (validDay(s)) return s;
  }
  m = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (m && +m[1] <= 12 && +m[2] <= 31) {
    const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : null;
    const s = y ? ymd(y, +m[1], +m[2]) : nextYear(+m[1], +m[2]);
    if (validDay(s)) return s;
  }
  if (/\btomorrow\b/i.test(t)) return addDays(today, 1);
  if (/\b(today|tonight|this evening)\b/i.test(t)) return today;
  // "this Saturday" / "on Friday": the next such day.
  m = t.match(/\b(?:this|next|on)\s+(sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)(?:day)?\b/i);
  if (m) {
    const want = DAYS.findIndex((d) => d.startsWith(m[1].toLowerCase().slice(0, 3)));
    const now = new Date(`${today}T12:00:00Z`).getUTCDay();
    return addDays(today, ((want - now + 7) % 7) || 7);
  }
  return '';
}

/** A time or time range ("6-8 pm", "7:30 PM", "noon"), "dusk", or ''. */
export function findTime(text) {
  const t = String(text || '');
  const tm = '(\\d{1,2}(?::\\d{2})?\\s*(?:[ap]\\.?m\\.?)?)';
  let m = t.match(new RegExp(`\\b${tm}\\s*(?:-|–|—|to|until|till)\\s*${tm}`, 'i'));
  if (m && /[ap]\.?m|:/i.test(m[0])) return `${m[1].trim()}-${m[2].trim()}`.replace(/\./g, '').toLowerCase();
  m = t.match(/\b(\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?)(?![a-z])/i) || t.match(/\b(?:at|@)\s*(\d{1,2}:\d{2})\b/i);
  if (m) return m[1].replace(/\./g, '').replace(/\s+/g, ' ').toLowerCase();
  if (/\bnoon\b/i.test(t)) return '12 pm';
  if (/\b(dusk|sunset|sundown|nightfall)\b/i.test(t)) return 'dusk';
  return '';
}

/** "dusk" / "sunset" turned into a clock time for the town on that day ("4:50 pm"), else the text. */
export function sunsetTime(town, day, time) {
  if (!/\b(dusk|sunset|sundown|nightfall)\b/i.test(time || '') || !validDay(day)) return time;
  const tz = town?.timezone || 'America/Denver';
  const sky = skyFor({ ...town, id: `${town?.id || 'town'}@${day}` }, localMidnight(tz, day) + 12 * 3600e3);
  if (!sky.ok || !sky.today.sunset) return '';
  const at = Math.round(sky.today.sunset / 300e3) * 300e3; // nearest 5 minutes
  const s = new Date(at).toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
  return s.replace(/[\u202f\u00a0]/g, ' ').replace(/\s?([AP])M$/, (_, x) => ` ${x.toLowerCase()}m`);
}

const URL_RE = /\bhttps?:\/\/[^\s<>"')]+|\bwww\.[a-z0-9-]+\.[^\s<>"')]+/i;
const PHONE_RE = /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/;
const STREET = '(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|way|ct|court|pl|place|pkwy|parkway|hwy|highway|cir|circle|trl|trail|loop)';
const ADDRESS_RE = new RegExp(`\\b\\d{1,6}\\s+(?:[NSEW]\\.?\\s+)?[A-Z0-9][\\w'.]*(?:\\s+[A-Z0-9][\\w'.]*){0,4}\\s+${STREET}\\b\\.?(?:,?\\s*(?:#|suite|ste\\.?|unit)\\s*\\w+)?(?:,\\s*[A-Z][a-z]+(?:\\s[A-Z][a-z]+)*)?(?:,?\\s*[A-Z]{2})?(?:\\s+\\d{5})?`, 'i');
const firstUrl = (t) => { const m = String(t).match(URL_RE); return m ? (m[0].startsWith('www.') ? `https://${m[0]}` : m[0]).replace(/[.,;]+$/, '') : ''; };

// Openers that come before the real title in posts ("Mark your calendars! Noel Night").
const OPENERS = /^(?:mark your calendars?|save the date|don'?t miss(?: it| out)?|join us(?: for)?|coming up|this (?:week(?:end)?|saturday|friday)|tonight|reminder|heads up|happening (?:now|today|tonight)|it'?s (?:almost |finally )?here|announcing|new|update)\s*[!:.,-]*\s*/i;

/** Best guess at a title: the first line, minus openers, dates and trailing punctuation. */
export function findTitle(text) {
  for (const raw of lines(text).slice(0, 4)) {
    let s = raw.replace(OPENERS, '').trim();
    // A first sentence ending "!" followed by more is usually an opener too.
    const bang = s.match(/^[^!?.]{2,40}[!]\s+(.{3,})$/);
    if (bang && !/\d/.test(bang[1].slice(0, 2))) s = bang[1];
    s = s.split(/(?<=[!?.])\s+/)[0].replace(/\s*\b\d{1,2}(?::\d{2})?\s*(?:-\s*\d{1,2}(?::\d{2})?\s*)?[ap]\.?m\.?(?![a-z]).*$/i, '');
    s = s.replace(/^(?:presenting|introducing)\s+/i, '').replace(/[\s!:.,-]+$/, '').replace(/\s+20\d\d$/, '').trim();
    if (s.length >= 3 && !/^https?:/i.test(s)) return s.length > 90 ? `${s.slice(0, 87).replace(/\s+\S*$/, '')}…` : s;
  }
  return '';
}

/** Where: "at <Place>" / "in downtown X" / a street address, or ''. */
export function findPlace(text, townName = '') {
  const t = lines(text).join('\n');
  const addr = t.match(ADDRESS_RE);
  if (addr) return addr[0].replace(/\s+/g, ' ').trim();
  const m = t.match(/\b(?:at|@|location:|where:|venue:)\s+(?:the\s+)?([A-Z][\w'&.-]*(?:\s+(?:of|the|and|&|[A-Z][\w'&.-]*)){0,6})/);
  if (m && !/^(?:dusk|noon|sunset|night|[A-Z][a-z]+day)\b/.test(m[1]) && !/^\d/.test(m[1])) return m[1].replace(/\s+(?:of|the|and|&)$/i, '').trim();
  const d = t.match(/\b(?:come|head)?\s*(downtown|main street|the plaza|town park)(?:\s+([A-Z][a-z]+))?/i);
  if (d) return `${d[1][0].toUpperCase()}${d[1].slice(1).toLowerCase()} ${d[2] || townName}`.trim();
  return '';
}

/** A few short sentences from the post body (lines not in skip), for Details or Note. */
function findDetails(text, skip = [], max = 240) {
  const raw = String(text || '').split(/\r?\n/).filter((l) => l.trim());
  const keep = (l) => !skip.some((x) => x && (l.includes(x) || x.includes(l))) && !(URL_RE.test(l) && l.replace(URL_RE, '').trim().length < 5);
  const junk = (x) => x.length <= 8 || /^(see you|hope to see|thanks?\b|#|mark your calendars?|save the date)/i.test(x);
  // Posts often list the key facts as emoji or dash bullets: those are the details.
  const bullets = raw.filter((l) => /^\s*(?:[-•*·]|[\p{Extended_Pictographic}])/u.test(l)).map(clean).map((l) => l.replace(/^[-•*·]\s*/, '').replace(/[.!]+$/, ''))
    .filter((l) => keep(l) && !junk(l));
  const parts = bullets.length >= 2 ? bullets : raw.map(clean).filter(keep)
    .flatMap((l) => l.split(/(?<=[.!?])\s+/)).map((x) => x.trim().replace(/[.!]+$/, '')).filter((x) => !junk(x));
  let out = '';
  for (const x of parts) { const next = out ? `${out}. ${x}` : x; if (next.length > max) break; out = next; }
  if (!out && parts[0]) out = parts[0].slice(0, max).replace(/\s+\S*$/, '');
  return out ? `${out}.` : '';
}

/** Say the clock time where the details mention dusk, or up front. */
const withDusk = (details, time) => (/\bat (dusk|sunset)\b/i.test(details || '')
  ? details.replace(/\bat (dusk|sunset)\b/i, (m) => `${m} (about ${time})`)
  : [`Starts at dusk (about ${time}).`, details].filter(Boolean).join(' '));

/** An event from pasted text, with the rules only. */
export function eventFromText(text, { town = {}, now = Date.now() } = {}) {
  const tz = town.timezone || 'America/Denver';
  const today = localDate(tz, now);
  const title = findTitle(text);
  const date = findDate(text, today);
  const rawTime = findTime(text);
  const time = sunsetTime(town, date, rawTime);
  const fields = {
    title, date, time,
    place: findPlace(text, town.name),
    details: findDetails(text, [title]),
    link: firstUrl(text),
  };
  if (rawTime === 'dusk' && time) fields.details = withDusk(fields.details, time);
  return fields;
}

const BIZ_WORDS = [
  ['food', /\b(restaurant|cafe|café|coffee|bakery|bar|brew(ery|pub)|pizza|taco|grill|kitchen|bistro|diner|deli|eatery|tavern|saloon|menu|dinner|lunch|breakfast)\b/i],
  ['lodging', /\b(hotel|inn|lodge|motel|b&b|bed and breakfast|suites|resort|hostel|rooms|stay)\b/i],
  ['shops', /\b(shop|store|boutique|gallery|market|outfitter|books?|gifts?|apparel|rentals?)\b/i],
  ['medical', /\b(clinic|hospital|medical|health|dental|pharmacy|urgent care)\b/i],
  ['government', /\b(town hall|county|clerk|council|courthouse|government)\b/i],
  ['transit', /\b(bus|shuttle|gondola|parking|transit|airport|taxi)\b/i],
  ['outdoors', /\b(trail|park|hike|climbing|ski|outdoor)\b/i],
  ['schools', /\b(school|library|academy|preschool|college)\b/i],
];

/** A place or business from pasted text, with the rules only. */
export function resourceFromText(text, { category = '' } = {}) {
  const t = String(text || '');
  const name = findTitle(t);
  const phones = [...t.matchAll(new RegExp(PHONE_RE.source, 'g'))].map((m) => m[0].trim());
  const hours = lines(t).find((l) => /\b(mon|tue|wed|thu|fri|sat|sun|daily|open|hours)\w*\b/i.test(l) && /\d/.test(l) && !PHONE_RE.test(l));
  const addr = t.match(ADDRESS_RE);
  const cat = RESOURCE_CATEGORIES.some((c) => c.id === category) ? category : (BIZ_WORDS.find(([, re]) => re.test(t))?.[0] || 'services');
  return {
    name, category: cat,
    phone: phones[0] || '', phone2: phones[1] && phones[1] !== phones[0] ? phones[1] : '',
    website: firstUrl(t),
    address: addr ? addr[0].replace(/\s+/g, ' ').trim() : '',
    hours: hours ? hours.replace(/^hours:?\s*/i, '').slice(0, 200) : '',
    tags: '',
    note: findDetails(t, [name, ...phones, addr?.[0], hours], 300).slice(0, 300),
  };
}

// ---------- Claude ----------
const EVENT_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['title', 'date', 'time', 'place', 'details', 'link', 'postedBy', 'notes'],
  properties: {
    title: { type: 'string', description: 'Short event name as people say it, no emoji, no date' },
    date: { type: 'string', description: 'YYYY-MM-DD, or empty if no date is given' },
    time: { type: 'string', description: 'Start or range like "6 pm" or "6-8 pm"; "dusk" if it says dusk or sunset; empty for all day' },
    place: { type: 'string', description: 'Venue and/or street address; empty if not given' },
    details: { type: 'string', description: 'One or two short plain sentences: what happens and anything people need (free parking, tickets, discounts)' },
    link: { type: 'string', description: 'A web address from the text for tickets or more info, else empty' },
    postedBy: { type: 'string', description: 'Who posted or organizes it, if the text says (e.g. "Town of Telluride"), else empty' },
    notes: { type: 'string', description: 'Anything unclear for the person adding it, else empty' },
  },
};
const RESOURCE_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['name', 'category', 'phone', 'phone2', 'website', 'address', 'hours', 'tags', 'note', 'notes'],
  properties: {
    name: { type: 'string' },
    category: { type: 'string', enum: RESOURCE_CATEGORIES.map((c) => c.id) },
    phone: { type: 'string' }, phone2: { type: 'string' },
    website: { type: 'string' }, address: { type: 'string' },
    hours: { type: 'string', description: 'Short, like "Daily 8 a.m. to 6 p.m."' },
    tags: { type: 'string', description: 'For a business: short descriptor like "Mexican · $$"; empty for civic entries' },
    note: { type: 'string', description: 'One or two short sentences a local would want' },
    notes: { type: 'string', description: 'Anything unclear for the person adding it, else empty' },
  },
};

function aiPrompt(kind, text, town, today) {
  const where = `${town.name || 'the town'}${town.state ? `, ${town.state}` : ''}`;
  return kind === 'event'
    ? `Someone pasted this into the admin of a local news site for ${where} to add one event to the town's feed. Today is ${today} in ${where}. Pull out the event. A date with no year is the next one on or after today. Use only what the text says: leave a field empty rather than guess.\n\n<pasted>\n${text}\n</pasted>`
    : `Someone pasted this into the admin of a local info site for ${where} to add one place or local business to its listings (tap-to-call, map links). Pull out the listing. Categories: ${RESOURCE_CATEGORIES.map((c) => `${c.id} (${c.label})`).join(', ')}. Use only what the text says: leave a field empty rather than guess.\n\n<pasted>\n${text}\n</pasted>`;
}

/**
 * Ask Claude to read the paste. Returns the fields, or throws. apiKey from .env;
 * model can be changed with ANTHROPIC_MODEL. Raw fetch: the app has no npm dependencies.
 */
export async function aiFields(kind, text, { town = {}, now = Date.now(), apiKey, model = 'claude-opus-5-5', fetchImpl = fetch, timeoutMs = 45e3 } = {}) {
  const today = localDate(town.timezone || 'America/Denver', now);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: ctrl.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model, max_tokens: 2000,
        output_config: { effort: 'low', format: { type: 'json_schema', schema: kind === 'event' ? EVENT_SCHEMA : RESOURCE_SCHEMA } },
        messages: [{ role: 'user', content: aiPrompt(kind, text, town, today) }],
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error?.message || `HTTP ${res.status}`);
    if (body.stop_reason === 'refusal') throw new Error('The AI declined this text.');
    const out = (body.content || []).find((b) => b.type === 'text')?.text || '';
    return JSON.parse(out);
  } finally { clearTimeout(timer); }
}

/**
 * Read a paste into fields for the Quick add form. kind: 'event' | 'resource'.
 * Returns { kind, fields, by: 'ai' | 'rules', notes, aiError? }.
 */
export async function quickParse({ kind, text, town = {}, category = '', now = Date.now(), env = process.env, fetchImpl = fetch, log = console }) {
  text = String(text || '').slice(0, 6000);
  if (!text.trim()) throw new Error('Paste the post or text first.');
  const rules = kind === 'event' ? eventFromText(text, { town, now }) : resourceFromText(text, { category });
  if (!env.ANTHROPIC_API_KEY) return { kind, fields: rules, by: 'rules', notes: '' };
  try {
    const j = await aiFields(kind, text, { town, now, apiKey: env.ANTHROPIC_API_KEY, model: env.ANTHROPIC_MODEL || undefined, fetchImpl });
    const fields = {};
    for (const k of Object.keys(rules)) fields[k] = String(j[k] ?? '').trim() || rules[k];
    if (kind === 'event') {
      fields.postedBy = String(j.postedBy || '').trim();
      if (!validDay(fields.date)) fields.date = rules.date;
      const t = sunsetTime(town, fields.date, fields.time);
      if (t !== fields.time && t) fields.details = withDusk(fields.details, t);
      fields.time = t;
    } else if (!RESOURCE_CATEGORIES.some((c) => c.id === fields.category)) fields.category = rules.category;
    return { kind, fields, by: 'ai', notes: String(j.notes || '').trim() };
  } catch (e) {
    log.warn?.(`quick add: AI read failed, using rules: ${e.message}`);
    return { kind, fields: rules, by: 'rules', notes: '', aiError: e.message };
  }
}

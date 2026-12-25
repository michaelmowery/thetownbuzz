import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { checkSignup, createNewsletter, digestContent, isDue, renderDigest } from '../src/newsletter.js';
import crypto from 'node:crypto';
import { createLogSender, createResend, toResend, verifyWebhook } from '../src/resend.js';
import { legalFor } from '../src/legal.js';

const SECRET = `whsec_${Buffer.from('test-secret-key-0123456789').toString('base64')}`;
const signed = (payload, { secret = SECRET, at = T0, id = 'msg_1' } = {}) => {
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(at / 1000));
  const sig = crypto.createHmac('sha256', Buffer.from(secret.slice(6), 'base64')).update(`${id}.${ts}.${body}`).digest('base64');
  return [{ 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `v1,${sig}` }, body];
};
const T0 = Date.parse('2026-12-03T13:40:00Z'); // 6:40 AM in Denver
const town = { id: 'telluride', name: 'Telluride', state: 'CO', status: 'live', timezone: 'America/Denver', hostnames: ['telluride.thetown.buzz'], brand: {} };
const data = {
  alerts: [{ id: 1, title: 'Winter Storm Warning', summary: 'Heavy snow above 9,000 feet.', link: 'https://weather.gov/x', sourceLabel: 'NWS' }],
  tiles: {
    weather: { ok: true, hi: 29, lo: 12, unit: 'F', short: 'Light Snow', snow: '3 to 5 inches', periods: [{ name: 'Today', short: 'Light Snow', detail: 'Snow. High near 29.' }], link: 'https://weather.gov' },
    roads: { ok: true, routes: [{ label: 'CO-145', status: 'Traction law <in effect>', level: 'caution' }], link: 'https://cotrip.org', sourceLabel: 'CDOT' },
    lifts: { ok: true, new24: 6, base: 31, liftsOpen: 9, liftsTotal: 19, sourceLabel: 'Resort' },
  },
  events: [
    { id: 5, title: 'Gondola reopening party', startsAt: Date.parse('2026-12-03T23:00:00Z'), link: 'https://x.org/e', sourceLabel: 'Town' },
    { id: 6, title: 'Tomorrow thing', startsAt: Date.parse('2026-12-04T23:00:00Z') },
  ],
  feed: [
    { id: 1, category: 'weather', title: 'Winter Storm Warning', publishedAt: T0 - 3600e3 },
    { id: 7, category: 'news', title: 'Council approves housing plan', summary: 'Vote was 5-2.', link: 'javascript:alert(1)', sourceLabel: 'Daily Planet', publishedAt: T0 - 5 * 3600e3 },
    { id: 8, category: 'news', title: 'Old story', publishedAt: T0 - 5 * 86400e3 },
  ],
  sky: { ok: true, today: { sunrise: Date.parse('2026-12-03T14:12:00Z'), sunset: Date.parse('2026-12-03T23:47:00Z') }, moon: { name: 'Waning gibbous' } },
};

test('due once a day, inside the window after the send time', () => {
  const tz = 'America/Denver';
  assert.equal(isDue({ tz, time: '06:30', now: T0 }), true);
  assert.equal(isDue({ tz, time: '06:45', now: T0 }), false); // not yet
  assert.equal(isDue({ tz, time: '06:30', lastDay: '2026-12-03', now: T0 }), false); // already sent today
  assert.equal(isDue({ tz, time: '06:30', now: T0 + 4 * 3600e3 }), false); // too late, skip the day
  assert.equal(isDue({ tz: 'America/New_York', time: '06:30', now: T0 }), true); // 8:40 there
});

test('checks the sign-up form', () => {
  assert.deepEqual(checkSignup({ email: ' Me@Example.COM ' }), { ok: true, email: 'me@example.com' });
  assert.equal(checkSignup({ email: 'nope' }).ok, false);
  assert.equal(checkSignup({ email: 'a@b.co', website: 'x' }).silent, true);
  assert.equal(checkSignup({ email: 'a@b.co', openedAt: 1000 }, 1500).silent, true);
});

test('the email: alerts, weather, roads, snow, today only, recent stories, escaped', () => {
  const c = digestContent(town, data, T0);
  assert.equal(c.events.length, 1);
  assert.equal(c.events[0].time, '4:00 PM');
  assert.deepEqual(c.stories.map((s) => s.title), ['Council approves housing plan']);
  assert.equal(c.stories[0].link, ''); // only http(s) links
  const m = renderDigest(c, { postalAddress: '123 Main St, Telluride, CO 81435' });
  assert.equal(m.subject, 'Telluride Daily Buzz · Thu, Dec 3');
  assert.match(m.html, /overflow:hidden">Winter Storm Warning<\/div>/); // lead item as inbox preview text
  assert.match(m.html, /Traction law &lt;in effect&gt;/);
  assert.doesNotMatch(m.html, /javascript:/);
  assert.match(m.html, /123 Main St/);
  assert.match(m.html, /%%UNSUBSCRIBE_URL%%/);
  assert.match(m.text, /Sunrise 7:12 AM · sunset 4:47 PM · Waning gibbous/);
  // Send-to-a-friend line: a mailto with the sign-up page, never the reader's unsubscribe link.
  assert.match(m.html, /Enjoying the Buzz\? <a href="mailto:\?subject=/);
  assert.match(m.html, /\/daily/);
  assert.doesNotMatch(m.html.match(/href="mailto:[^"]*"/)[0], /UNSUBSCRIBE/);
  assert.match(m.text, /Enjoying the Buzz\? Send it to a friend\. They can sign up at https?:\/\/\S+\/daily/);
  assert.equal(digestContent(town, {}, T0), null);
});

function setup({ env = { EMAIL_POSTAL_ADDRESS: '1 Main St', RESEND_WEBHOOK_SECRET: SECRET }, now = T0 } = {}) {
  const db = openDb(':memory:');
  const sender = createLogSender({ log: {} });
  let clock = now;
  const nl = createNewsletter({ db, sender, env, log: {}, getTowns: () => [town, { ...town, id: 'draftville', status: 'draft' }], now: () => clock, getData: () => data, allowLogOnly: true });
  return { db, sender, nl, tick: (ms) => { clock += ms; } };
}
const tokenFrom = (m, path) => decodeURIComponent(m.text.match(new RegExp(`${path}\\?t=([^\\s<>]+)`))[1]);

test('double opt-in, then the daily send, then one-click unsubscribe', async () => {
  const { db, sender, nl, tick } = setup();
  assert.deepEqual(await nl.subscribe(town, { email: 'A@b.co' }, '1.1.1.1'), { ok: true });
  assert.equal(sender.sent.length, 1);
  assert.match(sender.sent[0].text, /https:\/\/telluride\.thetown\.buzz\/email\/confirm\?t=/);
  // Same address again right away: no second email.
  await nl.subscribe(town, { email: 'a@b.co' }, '1.1.1.1');
  assert.equal(sender.sent.length, 1);
  // Pending people get nothing.
  assert.deepEqual(await nl.sendDaily(town), { sent: 0, failed: 0, skipped: 'no subscribers' });
  const token = tokenFrom(sender.sent[0], '/email/confirm');
  // New sign-ups start on 7 AM: at 6:40 nothing goes yet.
  await nl.tick();
  assert.equal(sender.sent.length, 1);
  tick(3600e3); // 7:40 AM in Denver
  assert.equal(nl.confirm('1.wrongwrongwrongwrongwrongwrongwr'), null);
  assert.equal(nl.peek(token, 'confirm').status, 'pending');
  assert.equal(nl.confirm(token).status, 'active');
  // Daily: unsubscribe link and headers per person.
  await nl.tick();
  const daily = sender.sent.at(-1);
  assert.equal(daily.kind, 'batch');
  assert.equal(daily.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  const unsub = tokenFrom(daily, '/email/unsubscribe');
  assert.ok(daily.headers['List-Unsubscribe'].includes(encodeURIComponent(unsub)));
  assert.equal(db.getMeta('newsletter_last:telluride@07:00'), '2026-12-03');
  assert.match(daily.text, /Arrives at 7 AM each morning\. Change time: https:\/\/telluride\.thetown\.buzz\/email\/time\?t=/);
  // Not twice in one day.
  const n = sender.sent.length;
  tick(60e3);
  await nl.tick();
  assert.equal(sender.sent.length, n);
  assert.equal(nl.unsubscribe(unsub).status, 'unsubscribed');
  assert.equal(nl.adminState().towns[0].counts.unsubscribed, 1);
  // Signing up again needs a new confirm; the old confirm link no longer works.
  tick(20 * 60e3);
  await nl.subscribe(town, { email: 'a@b.co' }, '1.1.1.1');
  assert.equal(nl.confirm(token), null);
});

test('each subscriber gets it at the time they picked (5, 6, 7 or 8 AM), once a day', async () => {
  const at = Date.parse('2026-12-03T11:50:00Z'); // 4:50 AM in Denver
  const { db, sender, nl, tick } = setup({ now: at });
  const join = async (email, time) => {
    await nl.subscribe(town, { email, time });
    nl.confirm(tokenFrom(sender.sent.at(-1), '/email/confirm'));
  };
  await join('five@b.co', '05:00');
  await join('eight@b.co', '08:00');
  await join('odd@b.co', '05:30'); // not a choice: falls back to 7 AM
  db.raw.prepare("INSERT INTO email_subs (email, town_id, status, created_at, confirmed_at) VALUES ('old@b.co', 'telluride', 'active', 1, 1)").run(); // signed up before picking: town time (7:30)
  const dailies = () => sender.sent.filter((m) => m.kind === 'batch').map((m) => m.to).sort();
  let clock = at; // mirrors setup's clock
  const at_ = async (hm) => { // run the clock minute by minute to this Denver time (UTC-7)
    const [h, m] = hm.split(':').map(Number);
    const target = Date.parse(`2026-12-03T${String(h + 7).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`);
    while (clock < target) { tick(60e3); clock += 60e3; await nl.tick(); }
  };
  await at_('05:01');
  assert.deepEqual(dailies(), ['five@b.co']);
  await at_('07:05');
  assert.deepEqual(dailies(), ['five@b.co', 'odd@b.co']);
  await at_('07:35');
  assert.deepEqual(dailies(), ['five@b.co', 'odd@b.co', 'old@b.co']);
  // Moving to a later time after today's email went: nothing more today.
  const five = sender.sent.filter((m) => m.kind === 'batch').find((m) => m.to === 'five@b.co');
  const t5 = tokenFrom(five, '/email/time');
  assert.match(five.text, /Arrives at 5 AM each morning/);
  assert.equal(nl.peek(t5, 'unsub').time, '05:00');
  assert.ok(nl.setTime(t5, '09:00').error);
  assert.equal(nl.setTime(t5, '08:00').time, '08:00');
  assert.equal(nl.setTime('1.nopenopenopenopenopenopenopenope', '08:00'), null);
  await at_('08:05');
  assert.deepEqual(dailies(), ['eight@b.co', 'five@b.co', 'odd@b.co', 'old@b.co']);
  const st = nl.adminState();
  assert.deepEqual(st.towns[0].byTime, { '07:00': 1, '07:30': 1, '08:00': 2 });
  assert.equal(st.subscribers.find((x) => x.email === 'old@b.co').picked, false);
  assert.ok(st.sends.some((x) => x.time === '05:00'));
  // The rest of the morning: nobody gets a second one.
  const before = sender.sent.length;
  await at_('10:00');
  assert.equal(sender.sent.length, before);
});

test('drafts and switched-off towns take no sign-ups', async () => {
  const { nl } = setup();
  assert.equal((await nl.subscribe({ ...town, id: 'draftville', status: 'draft' }, { email: 'a@b.co' })).status, 404);
  nl.saveTown('telluride', { on: false });
  assert.equal(nl.openFor(town), false);
  assert.equal((await nl.subscribe(town, { email: 'a@b.co' })).status, 404);
  assert.throws(() => nl.saveTown('telluride', { time: '25:00' }));
  nl.saveTown('telluride', { on: true, time: '07:15' });
  assert.deepEqual(nl.settingsFor('telluride'), { on: true, time: '07:15' });
});

test('no mailing address, no daily send', async () => {
  const { nl, sender } = setup({ env: {} });
  await nl.subscribe(town, { email: 'a@b.co' });
  nl.confirm(tokenFrom(sender.sent[0], '/email/confirm'));
  assert.equal((await nl.sendDaily(town)).skipped, 'no postal address');
  assert.match(nl.adminState().sends[0].error, /EMAIL_POSTAL_ADDRESS/);
});

test('Resend webhook turns off bounces and complaints, and needs a good signature', async () => {
  const { nl, sender } = setup();
  await nl.subscribe(town, { email: 'a@b.co' });
  nl.confirm(tokenFrom(sender.sent[0], '/email/confirm'));
  const complaint = { type: 'email.complained', data: { to: ['A@B.CO'] } };
  const [h, body] = signed(complaint);
  assert.equal(nl.webhook({ ...h, 'svix-signature': 'v1,AAAA' }, body).status, 401);
  assert.equal(nl.webhook(h, body.replace('complained', 'delivered')).status, 401); // body changed
  assert.equal(nl.webhook(...signed(complaint, { at: T0 - 10 * 60e3 })).status, 401); // too old
  assert.equal(nl.webhook(...signed({ type: 'email.bounced', data: { to: ['a@b.co'], bounce: { type: 'Temporary' } } })).status, 200);
  assert.equal(nl.adminState().subscribers[0].status, 'active');
  assert.equal(nl.webhook(h, body).status, 200);
  assert.equal(nl.adminState().subscribers[0].status, 'complained');
  // A complainer signing up again is quietly ignored.
  const n = sender.sent.length;
  await nl.subscribe(town, { email: 'a@b.co' });
  assert.equal(sender.sent.length, n);
});

test('a permanent bounce ends the sign-up', async () => {
  const { nl, sender } = setup();
  await nl.subscribe(town, { email: 'c@d.co' });
  nl.confirm(tokenFrom(sender.sent[0], '/email/confirm'));
  nl.webhook(...signed({ type: 'email.bounced', data: { to: ['c@d.co'], bounce: { type: 'Permanent', subType: 'General' } } }));
  assert.equal(nl.adminState().subscribers[0].status, 'bounced');
});

test('webhook signature: several signatures, whsec_ secret', () => {
  const [h, body] = signed({ a: 1 });
  assert.equal(verifyWebhook(SECRET, { ...h, 'svix-signature': `v1,bm9wZQ== ${h['svix-signature']}` }, body, T0), true);
  assert.equal(verifyWebhook('', h, body, T0), false);
});

test('no sign-up box until real sending is set up', () => {
  const db = openDb(':memory:');
  const nl = createNewsletter({ db, sender: createLogSender({ log: {} }), env: {}, log: {}, getTowns: () => [town], getData: () => data });
  assert.equal(nl.openFor(town), false);
  assert.equal(nl.adminState().towns[0].open, false);
});

test('unconfirmed sign-ups are cleared after 7 days', async () => {
  const { nl, tick } = setup();
  await nl.subscribe(town, { email: 'a@b.co' });
  tick(8 * 86400e3);
  await nl.tick();
  assert.equal(nl.adminState().subscribers.length, 0);
});

test('Resend: message shape, batches of 100 and failures', async () => {
  const m = toResend({ to: 'a@b.co', subject: 's', html: 'h', text: 't', tag: 'daily', headers: { 'List-Unsubscribe': '<x>' }, metadata: { town: 'fort collins' } }, { from: 'd@x.co', replyTo: 'r@x.co' });
  assert.deepEqual(m.to, ['a@b.co']);
  assert.equal(m.reply_to, 'r@x.co');
  assert.deepEqual(m.headers, { 'List-Unsubscribe': '<x>' });
  assert.deepEqual(m.tags, [{ name: 'kind', value: 'daily' }, { name: 'town', value: 'fort_collins' }]);
  const calls = [];
  const rs = createResend({ apiKey: 're_test', from: 'd@x.co', log: {}, wait: async () => {}, fetchImpl: async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    if (calls.length === 2) return { ok: false, status: 422, json: async () => ({ message: 'Invalid `to` field' }) };
    return { ok: true, json: async () => ({ data: [] }) };
  } });
  const msgs = Array.from({ length: 150 }, (_, i) => ({ to: `p${i}@x.co`, subject: 's', html: 'h', text: 't' }));
  const r = await rs.sendBatch(msgs, { key: 'daily:t:2026-12-08' });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://api.resend.com/emails/batch');
  assert.equal(calls[0].body.length, 100);
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer re_test');
  assert.equal(calls[1].opts.headers['Idempotency-Key'], 'daily:t:2026-12-08:100');
  assert.equal(r.filter((x) => x.ok).length, 100);
  assert.match(r[149].error, /422/);
});

test('privacy policy covers the email before it ships', () => {
  const p = legalFor('/privacy').body;
  assert.match(p, /Daily Buzz/);
  assert.match(p, /Resend/);
  assert.doesNotMatch(p, /If we add email sign-up/);
});

test('sign-up abuse limits: per address, per IP, per day, and room kept for the dailies', async () => {
  // Per address: at most 3 confirm emails, 10 minutes apart, until it confirms.
  let { sender, nl, tick } = setup();
  for (let i = 0; i < 5; i++) { await nl.subscribe(town, { email: 'victim@x.co' }, `9.9.9.${i}`); tick(11 * 60e3); }
  assert.equal(sender.sent.length, 3);
  tick(8 * 86400e3); // the old link has expired: a fresh start
  await nl.subscribe(town, { email: 'victim@x.co' }, '9.9.8.1');
  assert.equal(sender.sent.length, 4);

  // Per IP: 5 tries in 10 minutes, 10 a day.
  ({ sender, nl, tick } = setup());
  const tries = [];
  for (let i = 0; i < 6; i++) tries.push((await nl.subscribe(town, { email: `p${i}@x.co` }, '7.7.7.7')).status);
  assert.deepEqual(tries.slice(-1), [429]);
  tick(11 * 60e3);
  for (let i = 0; i < 5; i++) await nl.subscribe(town, { email: `q${i}@x.co` }, '7.7.7.7');
  assert.equal((await nl.subscribe(town, { email: 'r@x.co' }, '7.7.7.7')).status, 429); // 10 a day used

  // Per day: the cap counts across restarts, and active subscribers' dailies keep their room.
  ({ sender, nl, tick } = setup({ env: { EMAIL_POSTAL_ADDRESS: '1 Main St', EMAIL_CONFIRM_DAILY_MAX: '3', EMAIL_DAILY_LIMIT: '100' } }));
  let last;
  for (let i = 0; i < 4; i++) last = await nl.subscribe(town, { email: `d${i}@x.co` }, `6.6.6.${i}`);
  assert.equal(sender.sent.length, 3);
  assert.equal(last.status, 502);
  assert.match(last.error, /tomorrow/);
  tick(86400e3);
  assert.equal((await nl.subscribe(town, { email: 'next@x.co' }, '6.6.5.1')).ok, true);

  const s2 = setup({ env: { EMAIL_POSTAL_ADDRESS: '1 Main St', EMAIL_DAILY_LIMIT: '8' } }); // 8 - 5 headroom = 3
  for (let i = 0; i < 3; i++) {
    await s2.nl.subscribe(town, { email: `a${i}@x.co` }, `5.5.5.${i}`);
    s2.nl.confirm(tokenFrom(s2.sender.sent.at(-1), '/email/confirm'));
  }
  assert.equal((await s2.nl.subscribe(town, { email: 'z@x.co' }, '5.5.4.1')).status, 502); // 3 active: no room left today
});

test('Turnstile: off unless both keys are set; checked with Cloudflare when on', async () => {
  assert.equal(setup().nl.turnstileSiteKey(), '');
  const db = openDb(':memory:');
  const sender = createLogSender({ log: {} });
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push(String(opts.body)); return { json: async () => ({ success: opts.body.get('response') === 'good' }) }; };
  const nl = createNewsletter({ db, sender, env: { TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'sec' }, log: {}, getTowns: () => [town], now: () => T0, getData: () => data, allowLogOnly: true, fetchImpl });
  assert.equal(nl.turnstileSiteKey(), 'site');
  assert.equal((await nl.subscribe(town, { email: 'a@b.co' }, '1.1.1.1')).status, 400); // no token: not even a call
  assert.equal((await nl.subscribe(town, { email: 'a@b.co', turnstile: 'bad' }, '1.1.1.1')).status, 400);
  assert.equal((await nl.subscribe(town, { email: 'a@b.co', turnstile: 'good' }, '1.1.1.1')).ok, true);
  assert.equal(calls.length, 2);
  assert.match(calls[1], /secret=sec/);
  assert.equal(sender.sent.length, 1);
});

test('towns saved at the old 6:30 default move to 7:30, once', () => {
  const db = openDb(':memory:');
  db.setMeta('newsletter_towns', JSON.stringify({ telluride: { on: true, time: '06:30' }, durango: { on: true, time: '05:45' } }));
  const mk = () => createNewsletter({ db, sender: createLogSender({ log: {} }), env: {}, log: {}, getTowns: () => [town], now: () => T0, getData: () => data, allowLogOnly: true });
  let nl = mk();
  assert.equal(nl.settingsFor('telluride').time, '07:30');
  assert.equal(nl.settingsFor('durango').time, '05:45'); // a town's own choice stays
  assert.equal(nl.settingsFor('ouray').time, '07:30');   // never saved: the default
  nl.saveTown('telluride', { time: '06:30' });          // chosen on purpose after the move: kept
  nl = mk();
  assert.equal(nl.settingsFor('telluride').time, '06:30');
});

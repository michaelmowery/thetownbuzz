import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { checkSignup, createNewsletter, digestContent, isDue, renderDigest } from '../src/newsletter.js';
import { createLogSender, createPostmark, toPostmark } from '../src/postmark.js';
import { legalFor } from '../src/legal.js';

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
  assert.match(m.subject, /^Thu, Dec 3: Winter Storm Warning$/);
  assert.match(m.html, /Traction law &lt;in effect&gt;/);
  assert.doesNotMatch(m.html, /javascript:/);
  assert.match(m.html, /123 Main St/);
  assert.match(m.html, /%%UNSUBSCRIBE_URL%%/);
  assert.match(m.text, /Sunrise 7:12 AM · sunset 4:47 PM · Waning gibbous/);
  assert.equal(digestContent(town, {}, T0), null);
});

function setup({ env = { EMAIL_POSTAL_ADDRESS: '1 Main St', POSTMARK_WEBHOOK_KEY: 'k'.repeat(24) }, now = T0 } = {}) {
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
  assert.equal(nl.confirm('1.wrongwrongwrongwrongwrongwrongwr'), null);
  assert.equal(nl.peek(token, 'confirm').status, 'pending');
  assert.equal(nl.confirm(token).status, 'active');
  // Daily: unsubscribe link and headers per person.
  await nl.tick();
  const daily = sender.sent.at(-1);
  assert.equal(daily.kind, 'broadcast');
  assert.equal(daily.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  const unsub = tokenFrom(daily, '/email/unsubscribe');
  assert.ok(daily.headers['List-Unsubscribe'].includes(encodeURIComponent(unsub)));
  assert.equal(db.getMeta('newsletter_last:telluride'), '2026-12-03');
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

test('Postmark webhook turns off bounces and complaints, and needs the key', async () => {
  const { nl, sender } = setup();
  await nl.subscribe(town, { email: 'a@b.co' });
  nl.confirm(tokenFrom(sender.sent[0], '/email/confirm'));
  assert.equal(nl.webhook('wrong', { RecordType: 'SpamComplaint', Email: 'a@b.co' }).status, 403);
  assert.equal(nl.webhook('k'.repeat(24), { RecordType: 'Bounce', Type: 'SoftBounce', Email: 'a@b.co' }).status, 200);
  assert.equal(nl.adminState().subscribers[0].status, 'active');
  nl.webhook('k'.repeat(24), { RecordType: 'SpamComplaint', Email: 'A@B.CO' });
  assert.equal(nl.adminState().subscribers[0].status, 'complained');
  // A complainer signing up again is quietly ignored.
  const n = sender.sent.length;
  await nl.subscribe(town, { email: 'a@b.co' });
  assert.equal(sender.sent.length, n);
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

test('Postmark: message shape and batch results', async () => {
  const m = toPostmark({ to: 'a@b.co', subject: 's', html: 'h', text: 't', headers: { 'List-Unsubscribe': '<x>' }, metadata: { town: 't' } }, { from: 'd@x.co', replyTo: 'r@x.co', stream: 'broadcast' });
  assert.deepEqual(m.Headers, [{ Name: 'List-Unsubscribe', Value: '<x>' }]);
  assert.equal(m.MessageStream, 'broadcast');
  assert.equal(m.TrackOpens, false);
  const calls = [];
  const pm = createPostmark({ token: 'tok', from: 'd@x.co', log: {}, fetchImpl: async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, json: async () => [{ ErrorCode: 0 }, { ErrorCode: 406, Message: 'Inactive' }] };
  } });
  const r = await pm.sendBatch([{ to: 'a@b.co' }, { to: 'c@d.co' }]);
  assert.deepEqual(r, [{ ok: true }, { ok: false, code: 406, error: 'Inactive' }]);
  assert.equal(calls[0].url, 'https://api.postmarkapp.com/email/batch');
  assert.equal(calls[0].opts.headers['X-Postmark-Server-Token'], 'tok');
});

test('privacy policy covers the email before it ships', () => {
  const p = legalFor('/privacy').body;
  assert.match(p, /Daily Buzz/);
  assert.match(p, /Postmark/);
  assert.doesNotMatch(p, /If we add email sign-up/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createFacebook, envNames, facebookPost, graphError } from '../src/facebook.js';
import { digestContent } from '../src/newsletter.js';

const T0 = Date.parse('2026-12-03T14:40:00Z'); // 7:40 AM in Denver
const town = { id: 'telluride', name: 'Telluride', state: 'CO', status: 'live', timezone: 'America/Denver', hostnames: ['telluride.buzz'], brand: {} };
const data = {
  alerts: [{ id: 1, title: 'Winter Storm Warning', summary: 'Heavy snow.', link: 'https://weather.gov/x', sourceLabel: 'NWS' }],
  tiles: {
    weather: { ok: true, hi: 29, lo: 12, unit: 'F', short: 'Light Snow', snow: '3 to 5 inches', periods: [{ name: 'Today', short: 'Light Snow', detail: 'Snow.' }] },
    roads: { ok: true, routes: [{ label: 'CO-145', status: 'Traction law in effect', level: 'caution' }, { label: 'CO-62', status: 'Open', level: 'ok' }] },
    lifts: { ok: true, new24: 6, base: 31, liftsOpen: 9, liftsTotal: 19 },
  },
  events: [{ id: 5, title: 'Gondola party', startsAt: Date.parse('2026-12-03T23:00:00Z'), link: 'https://x.org/e' }],
  feed: [{ id: 7, category: 'news', title: 'Council approves housing plan', sourceLabel: 'Daily Planet', publishedAt: T0 - 3600e3 }],
  sky: null,
};
const env = { FACEBOOK_PAGE_ID_TELLURIDE: '123', FACEBOOK_PAGE_TOKEN_TELLURIDE: 'tok' };
const quiet = { info() {}, warn() {} };

test('env names per town', () => {
  assert.deepEqual(envNames('telluride'), { id: 'FACEBOOK_PAGE_ID_TELLURIDE', token: 'FACEBOOK_PAGE_TOKEN_TELLURIDE' });
  assert.equal(envNames('fort-collins').id, 'FACEBOOK_PAGE_ID_FORT_COLLINS');
});

test('the post: headline, alert, weather, snow, only problem roads, events, stories, links', () => {
  const p = facebookPost(digestContent(town, data, T0));
  assert.match(p.message, /^Telluride Daily Buzz · Thu, Dec 3\n/);
  assert.match(p.message, /⚠️ Winter Storm Warning https:\/\/weather.gov\/x/);
  assert.match(p.message, /Light Snow, high 29°, low 12°. New snow 3 to 5 inches/);
  assert.match(p.message, /6" new in 24 h · 31" base · 9 of 19 lifts open/);
  assert.match(p.message, /CO-145: Traction law in effect/);
  assert.doesNotMatch(p.message, /CO-62/);
  assert.match(p.message, /• 4:00 PM Gondola party/);
  assert.match(p.message, /• Council approves housing plan \(Daily Planet\)/);
  assert.match(p.message, /https:\/\/telluride.buzz\/daily/);
  assert.equal(p.link, 'https://telluride.buzz/');
  assert.equal(facebookPost(null), null);
});

test('graph errors read plainly', () => {
  assert.match(graphError({ error: { code: 190, message: 'x' } }, 400), /expired or was revoked/);
  assert.match(graphError({ error: { message: 'Bad thing' } }, 400), /Facebook: Bad thing/);
  assert.match(graphError(null, 500), /500/);
});

function setup({ envOver = env, fetchImpl, now = () => T0 } = {}) {
  const db = openDb(':memory:');
  const calls = [];
  const fb = createFacebook({ db, env: envOver, log: quiet, now, getTowns: () => [town], getData: () => data, timeFor: () => '07:30',
    fetchImpl: fetchImpl || (async (url, opts = {}) => { calls.push({ url, opts }); return { ok: true, status: 200, json: async () => ({ id: '123_456', name: 'Telluride Buzz', link: 'https://facebook.com/tb' }) }; }) });
  return { db, fb, calls };
}

test('posts to the Page feed with message, link and token, and logs it', async () => {
  const { db, fb, calls } = setup();
  const r = await fb.postNow(town);
  assert.equal(r.id, '123_456');
  assert.match(calls[0].url, /^https:\/\/graph.facebook.com\/v\d+\.0\/123\/feed$/);
  const body = new URLSearchParams(calls[0].opts.body.toString());
  assert.equal(body.get('access_token'), 'tok');
  assert.equal(body.get('link'), 'https://telluride.buzz/');
  assert.match(body.get('message'), /Telluride Daily Buzz/);
  const row = db.raw.prepare("SELECT * FROM email_sends WHERE kind = 'facebook'").get();
  assert.equal(row.sent, 1);
  assert.equal(fb.adminState()[0].lastPosted, T0);
});

test('a failed post is logged with a plain reason', async () => {
  const { db, fb } = setup({ fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 190, message: 'Session expired' } }) }) });
  await assert.rejects(fb.postNow(town), /expired or was revoked/);
  const row = db.raw.prepare("SELECT * FROM email_sends WHERE kind = 'facebook'").get();
  assert.equal(row.failed, 1);
  assert.match(row.error, /expired/);
});

test('no Page in .env: nothing connected, post refuses', async () => {
  const { fb, calls } = setup({ envOver: {} });
  assert.equal(fb.adminState()[0].connected, false);
  await assert.rejects(fb.postNow(town), /FACEBOOK_PAGE_ID_TELLURIDE/);
  assert.equal(calls.length, 0);
});

test('daily: off by default, then once a day at the send time', async () => {
  let t = T0;
  const { fb, calls } = setup({ now: () => t });
  await fb.tick();
  assert.equal(calls.length, 0); // off until turned on
  fb.saveTown('telluride', { on: true });
  await fb.tick();
  await fb.tick();
  assert.equal(calls.length, 1); // once
  t += 86400e3;
  await fb.tick();
  assert.equal(calls.length, 2); // next day
});

test('check reads the Page name', async () => {
  const { fb, calls } = setup();
  assert.deepEqual(await fb.check(town), { name: 'Telluride Buzz', link: 'https://facebook.com/tb' });
  assert.match(calls[0].url, /\/123\?fields=name%2Clink&access_token=tok$/);
});

test('a post by hand counts as today\'s: the daily one waits for tomorrow', async () => {
  let t = T0;
  const { fb, calls } = setup({ now: () => t });
  await fb.postNow(town);
  fb.saveTown('telluride', { on: true });
  await fb.tick();
  assert.equal(calls.length, 1);
  t += 86400e3;
  await fb.tick();
  assert.equal(calls.length, 2);
});

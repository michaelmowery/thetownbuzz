import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { cleanValue, createAccounts, deviceLabel, signInMessage } from '../src/accounts.js';
import { createLogSender } from '../src/resend.js';
import { legalFor } from '../src/legal.js';

const town = { id: 'telluride', name: 'Telluride', status: 'live', hostnames: ['telluride.thetown.buzz'], brand: {} };
const quiet = { info() {}, warn() {} };

function setup() {
  let now = Date.parse('2026-12-08T12:00:00Z');
  const db = openDb(':memory:');
  const sender = { ...createLogSender({ log: quiet }), live: true };
  const acc = createAccounts({ db, sender, log: quiet, now: () => now });
  const lastMail = () => sender.sent.at(-1);
  const codeOf = (m) => m.subject.match(/^(\d{6}) /)[1];
  const linkOf = (m) => m.text.match(/(https?:\/\/\S+\/account\/signin\?t=\S+)/)[1];
  const tick = (ms) => { now += ms; };
  return { db, sender, acc, lastMail, codeOf, linkOf, tick };
}
const form = { openedAt: Date.parse('2026-12-08T11:59:00Z') };

test('sign in with the emailed code creates the account and a session', async () => {
  const { acc, lastMail, codeOf } = setup();
  assert.deepEqual(await acc.start(town, { ...form, email: 'Pat@Example.com ' }, '1.1.1.1'), { ok: true });
  const m = lastMail();
  assert.equal(m.to, 'pat@example.com');
  assert.match(m.subject, /^\d{6} is your Telluride Buzz sign-in code$/);
  assert.match(m.text, /https:\/\/telluride\.thetown\.buzz\/account\/signin\?t=\d+\./);
  const r = acc.verify({ email: 'pat@example.com', code: codeOf(m) }, { label: 'Mac · Safari' });
  assert.equal(r.user.email, 'pat@example.com');
  const s = acc.session(`other=1; buzz_acct=${r.token}`);
  assert.equal(s.email, 'pat@example.com');
  assert.equal(acc.count(), 1);
  // The code works once.
  assert.ok(acc.verify({ email: 'pat@example.com', code: codeOf(m) }).error);
});

test('the link works once, and a link page can be looked at without using it', async () => {
  const { acc, lastMail, linkOf } = setup();
  await acc.start(town, { ...form, email: 'a@b.co' });
  const t = new URL(linkOf(lastMail())).searchParams.get('t');
  assert.deepEqual(acc.peekLink(t), { email: 'a@b.co', ok: true });
  assert.ok(acc.verify({ token: t }).token);
  assert.equal(acc.peekLink(t).ok, false);
  assert.ok(acc.verify({ token: t }).error);
  assert.equal(acc.peekLink(`${t}x`), null);
});

test('codes expire, and five wrong tries kill one', async () => {
  const { acc, lastMail, codeOf, tick } = setup();
  await acc.start(town, { ...form, email: 'a@b.co' });
  const code = codeOf(lastMail());
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.ok(acc.verify({ email: 'a@b.co', code: wrong }).error);
  assert.ok(acc.verify({ email: 'a@b.co', code }).error, 'dead after 5 wrong tries');
  tick(61e3);
  await acc.start(town, { ...form, email: 'a@b.co' });
  const code2 = codeOf(lastMail());
  tick(16 * 60e3);
  assert.match(acc.verify({ email: 'a@b.co', code: code2 }).error, /expired/);
});

test('abuse limits: same answer, but no flood of emails', async () => {
  const { acc, sender } = setup();
  await acc.start(town, { ...form, email: 'a@b.co' }, 'ip1');
  await acc.start(town, { ...form, email: 'a@b.co' }, 'ip2'); // within a minute: quietly skipped
  assert.equal(sender.sent.length, 1);
  assert.deepEqual(await acc.start(town, { ...form, email: 'x@b.co', website: 'spam' }, 'ip3'), { ok: true });
  assert.deepEqual(await acc.start(town, { email: 'y@b.co', openedAt: Date.parse('2026-12-08T12:00:00Z') }, 'ip3'), { ok: true }); // too fast
  assert.equal(sender.sent.length, 1);
  assert.equal((await acc.start(town, { ...form, email: 'nope' }, 'ip4')).status, 400);
  for (let i = 0; i < 5; i++) await acc.start(town, { ...form, email: `p${i}@b.co` }, 'ip5');
  assert.equal((await acc.start(town, { ...form, email: 'p9@b.co' }, 'ip5')).status, 429);
});

test('closed until real email sending works', async () => {
  const db = openDb(':memory:');
  const acc = createAccounts({ db, sender: createLogSender({ log: quiet }), log: quiet });
  assert.equal(acc.open(), false);
  assert.equal((await acc.start(town, { ...form, email: 'a@b.co' })).status, 404);
});

test('settings: newest wins; first sign-in on a device merges lists', async () => {
  const { acc, lastMail, codeOf, tick } = setup();
  await acc.start(town, { ...form, email: 'a@b.co' });
  const { user } = acc.verify({ email: 'a@b.co', code: codeOf(lastMail()) });
  let p = acc.savePrefs(user.id, { pins: ['durango'], 'hearts:telluride': ['12'], 'theme:telluride': 'aspen', 'hide:telluride': ['feed-news'] });
  assert.deepEqual(p.pins.v, ['durango']);
  tick(1000);
  // A second device's first sign-in: lists combine, single values stay the account's.
  p = acc.savePrefs(user.id, { pins: ['ouray'], 'hearts:telluride': ['12', '40'], 'theme:telluride': 'lake', 'hide:telluride': [], 'compare:telluride': null }, 'merge');
  assert.deepEqual(p.pins.v, ['durango', 'ouray']);
  assert.deepEqual(p['hearts:telluride'].v, ['12', '40']);
  assert.equal(p['theme:telluride'].v, 'aspen');
  assert.deepEqual(p['hide:telluride'].v, ['feed-news']);
  assert.equal(p['compare:telluride'].v, null);
  const before = p.pins.at;
  tick(1000);
  p = acc.savePrefs(user.id, { pins: ['ouray'] });
  assert.deepEqual(p.pins.v, ['ouray']);
  assert.ok(p.pins.at > before);
  // Junk is ignored.
  p = acc.savePrefs(user.id, { 'evil:x': 1, 'theme:telluride': 'neon', 'hearts:telluride': ['<script>'] });
  assert.equal(p['theme:telluride'].v, 'aspen');
  assert.equal(p['evil:x'], undefined);
});

test('export, sign out everywhere, delete', async () => {
  const { acc, db, lastMail, codeOf, tick } = setup();
  await acc.start(town, { ...form, email: 'a@b.co' });
  const one = acc.verify({ email: 'a@b.co', code: codeOf(lastMail()) }, { label: 'iPhone · Safari' });
  tick(61e3);
  await acc.start(town, { ...form, email: 'a@b.co' });
  const two = acc.verify({ email: 'a@b.co', code: codeOf(lastMail()) }, { label: 'Mac · Chrome' });
  acc.savePrefs(one.user.id, { pins: ['durango'] });
  db.raw.prepare("INSERT INTO email_subs (email, town_id, status, created_at) VALUES ('a@b.co', 'telluride', 'active', 1)").run();
  const x = acc.exportData(one.user.id);
  assert.equal(x.account.email, 'a@b.co');
  assert.deepEqual(x.settings.pins.value, ['durango']);
  assert.equal(x.devices.length, 2);
  assert.equal(x.dailyBuzzEmail[0].town, 'telluride');
  acc.signOutAll(one.user.id);
  assert.equal(acc.session(`buzz_acct=${one.token}`), null);
  assert.equal(acc.session(`buzz_acct=${two.token}`), null);
  assert.ok(acc.deleteAccount(one.user.id));
  assert.equal(acc.count(), 0);
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM user_prefs').get().n, 0);
  // The Daily Buzz sign-up is separate.
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM email_subs').get().n, 1);
});

test('sessions last 60 days and renew while used', async () => {
  const { acc, lastMail, codeOf, tick } = setup();
  await acc.start(town, { ...form, email: 'a@b.co' });
  const { token } = acc.verify({ email: 'a@b.co', code: codeOf(lastMail()) });
  tick(50 * 86400e3);
  assert.equal(acc.session(`buzz_acct=${token}`).renewed, true);
  tick(50 * 86400e3);
  assert.ok(acc.session(`buzz_acct=${token}`), 'renewed, so still signed in');
  tick(61 * 86400e3);
  assert.equal(acc.session(`buzz_acct=${token}`), null);
});

test('helpers', () => {
  assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'), 'iPhone · Safari');
  assert.equal(deviceLabel('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/120 Safari/537.36 Edg/120'), 'Windows · Edge');
  assert.equal(cleanValue('compare:x', null), null);
  assert.equal(cleanValue('pins', 'x'), undefined);
  const m = signInMessage(town, 'https://x/account/signin?t=1.a', '012345');
  assert.match(m.html, /012345/);
  assert.match(legalFor('/privacy').body, /Your account \(optional\)/);
  assert.doesNotMatch(legalFor('/privacy').body, /If we add accounts/);
});

test('Daily Buzz switch for signed-in visitors: on at once, off, and bounced stays off', async () => {
  const { createNewsletter } = await import('../src/newsletter.js');
  const db = openDb(':memory:');
  const sender = { ...createLogSender({ log: quiet }), live: true };
  const nl = createNewsletter({ db, sender, log: quiet, getTowns: () => [town], getData: () => ({}) });
  assert.equal(nl.statusFor('a@b.co', 'telluride'), 'off');
  assert.deepEqual(nl.setForMember(town, 'A@b.co', true), { status: 'active', time: '07:00' });
  assert.equal(nl.statusFor('a@b.co', 'telluride'), 'active');
  assert.equal(sender.sent.length, 0, 'no confirm email: the sign-in proved the address');
  assert.deepEqual(nl.setForMember(town, 'a@b.co', false), { status: 'off', time: '07:00' });
  assert.deepEqual(nl.setForMember(town, 'a@b.co', true, '05:00'), { status: 'active', time: '05:00' });
  assert.deepEqual(nl.setForMember(town, 'a@b.co', true), { status: 'active', time: '05:00' }, 'no time given: keeps their pick');
  assert.ok(nl.setForMember(town, 'a@b.co', true, '05:30').error, 'only 5, 6, 7 or 8 AM');
  db.raw.prepare("UPDATE email_subs SET status = 'bounced'").run();
  assert.equal(nl.statusFor('a@b.co', 'telluride'), 'blocked');
  assert.ok(nl.setForMember(town, 'a@b.co', true).error);
  assert.ok(nl.setForMember({ ...town, status: 'draft' }, 'c@b.co', true).error);
});

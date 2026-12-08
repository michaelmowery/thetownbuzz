import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homeOf, homesKey, hopHosts, hopUrl, knownHost, safeBack } from '../src/signin-hop.js';
import { openDb } from '../src/db.js';
import { createAccounts } from '../src/accounts.js';
import { createLogSender } from '../src/resend.js';

const telluride = { id: 'telluride', url: 'https://telluride.buzz', hostnames: ['telluride.thetown.buzz', 'telluride.buzz', 'www.telluride.buzz', 'localhost'] };
const durango = { id: 'durango', hostnames: ['durango.thetown.buzz'] };
const moab = { id: 'moab', url: 'https://moab.buzz', hostnames: ['moab.thetown.buzz', 'moab.buzz'] };
const towns = [telluride, durango, moab];

test('each town domain is its own sign-in home; *.thetown.buzz is one', () => {
  assert.equal(homeOf('durango.thetown.buzz'), 'thetown.buzz');
  assert.equal(homeOf('www.telluride.buzz'), 'telluride.buzz');
  assert.equal(homeOf('telluride.buzz'), 'telluride.buzz');
});

test('hops go to every other home, through this town\'s own thetown.buzz address', () => {
  assert.deepEqual(hopHosts(towns, 'durango.thetown.buzz', durango), ['moab.buzz', 'telluride.buzz']);
  assert.deepEqual(hopHosts(towns, 'telluride.buzz', telluride), ['moab.buzz', 'telluride.thetown.buzz']);
  assert.deepEqual(hopHosts(towns, 'moab.buzz', moab), ['moab.thetown.buzz', 'telluride.buzz']);
  // Only thetown.buzz towns: nothing to hop to. Local testing never hops.
  assert.deepEqual(hopHosts([durango, { id: 'x', hostnames: ['x.thetown.buzz'] }], 'durango.thetown.buzz', durango), []);
  assert.deepEqual(hopHosts(towns, 'localhost', telluride), []);
});

test('a hop only returns to our own towns', () => {
  assert.equal(safeBack(towns, 'https://telluride.buzz/?signedin=1'), 'https://telluride.buzz/?signedin=1');
  assert.equal(safeBack(towns, 'https://evil.example/'), null);
  assert.equal(safeBack(towns, 'http://telluride.buzz/'), null);
  assert.equal(safeBack(towns, 'javascript:alert(1)'), null);
  assert.ok(knownHost(towns, 'durango.thetown.buzz'));
  assert.ok(!knownHost(towns, 'thetown.buzz.evil.example'));
});

test('hop addresses and the homes fingerprint', () => {
  const u = new URL(hopUrl('telluride.buzz', { token: 'abc', left: ['moab.buzz'], back: 'https://durango.thetown.buzz/' }));
  assert.equal(u.origin + u.pathname, 'https://telluride.buzz/account/hop');
  assert.equal(u.searchParams.get('t'), 'abc');
  assert.equal(u.searchParams.get('left'), 'moab.buzz');
  assert.equal(new URL(hopUrl('moab.buzz', { out: true, back: '/' })).searchParams.get('out'), '1');
  assert.equal(homesKey(towns), homesKey([...towns].reverse()));
  assert.notEqual(homesKey(towns), homesKey([telluride, durango]));
});

test('a hop token signs the same account in once, for 2 minutes', () => {
  let now = Date.parse('2026-12-08T12:00:00Z');
  const quiet = { info() {}, warn() {} };
  const db = openDb(':memory:');
  const acc = createAccounts({ db, sender: { ...createLogSender({ log: quiet }), live: true }, log: quiet, now: () => now });
  db.raw.prepare("INSERT INTO users (email, created_at) VALUES ('pat@example.com', 1)").run();
  const id = db.raw.prepare('SELECT id FROM users').get().id;
  const t = acc.hopToken(id);
  acc.useHop(acc.hopToken(id), 'Phone');
  const r = acc.useHop(t, 'Phone');
  assert.equal(r.user.email, 'pat@example.com');
  assert.equal(acc.session(`buzz_acct=${r.token}`).email, 'pat@example.com');
  assert.equal(acc.useHop(t), null); // once
  assert.equal(acc.devices(id).length, 1); // a hop's session isn't listed as another device
  const late = acc.hopToken(id);
  now += 121e3;
  assert.equal(acc.useHop(late), null); // expired
  assert.equal(acc.useHop('nope'), null);
});

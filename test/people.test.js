// Admin people: admins and editors with their own email and password, setup links,
// and editors limited to their own towns on every admin route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { importConfigs } from '../src/towns.js';
import { createAdmin, editorRoutes } from '../src/admin.js';
import { normalizePerson } from '../src/people.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const configs = fs.readdirSync(path.join(root, 'config')).filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(root, 'config', f), 'utf8')));
const quiet = { info() {}, warn() {} };
const PW = 'correct horse battery';

function fakeReq(method, pathname, { body, cookie, host = 'admin.thetown.buzz' } = {}) {
  return {
    req: { method, headers: { host, cookie, 'content-type': 'application/json', 'x-forwarded-proto': 'https' }, socket: { remoteAddress: '1.2.3.4' } },
    url: new URL(`https://${host}${pathname}`),
    read: async () => body || {},
  };
}
function setup() {
  const db = openDb(':memory:');
  importConfigs(db, configs);
  const admin = createAdmin({ db, password: PW, log: quiet });
  const call = async (cookie, method, p, body) => { const r = fakeReq(method, p, { cookie, body }); return admin.handle(r.req, r.url, r.read); };
  const cookieOf = (res) => res.headers['Set-Cookie'].split(';')[0];
  return { db, admin, call, cookieOf };
}
async function owner(ctx) { return ctx.cookieOf(await ctx.call(null, 'POST', '/api/admin/login', { password: PW })); }
/** Add a person as the owner, use their setup link, return their cookie. */
async function addPerson(ctx, person, password = 'editor password 1') {
  const own = await owner(ctx);
  const added = await ctx.call(own, 'POST', '/api/admin/people', { person });
  assert.equal(added.status, 200, added.body.error);
  const token = added.body.setupUrl.split('#setup=')[1];
  assert.match(added.body.setupUrl, /^https:\/\/admin\.thetown\.buzz\/admin#setup=/);
  const done = await ctx.call(null, 'POST', '/api/admin/setup', { token, password });
  assert.equal(done.status, 200, done.body.error);
  return { cookie: ctx.cookieOf(done), token, id: added.body.person.id };
}

test('people: normalizePerson checks email, name, role and towns', () => {
  const towns = { townIds: ['telluride', 'durango'] };
  assert.match(normalizePerson({ email: 'nope', name: 'A', role: 'admin' }, towns).error, /email/);
  assert.match(normalizePerson({ email: 'a@b.co', name: '', role: 'admin' }, towns).error, /name/);
  assert.match(normalizePerson({ email: 'a@b.co', name: 'A', role: 'owner' }, towns).error, /Admin or Editor/);
  assert.match(normalizePerson({ email: 'a@b.co', name: 'A', role: 'editor', towns: ['ouray'] }, towns).error, /at least one town/);
  assert.deepEqual(normalizePerson({ email: ' Sam@Example.COM ', name: 'Sam', role: 'editor', towns: ['durango', 'durango', 'x'] }, towns).person,
    { id: null, email: 'sam@example.com', name: 'Sam', role: 'editor', towns: ['durango'] });
  assert.deepEqual(normalizePerson({ email: 'a@b.co', name: 'A', role: 'admin', towns: ['durango'] }, towns).person.towns, []);
  assert.match(normalizePerson({ email: 'a@b.co', name: 'B', role: 'admin' }, { ...towns, existing: [{ id: 1, email: 'a@b.co' }] }).error, /already has an account/);
});

test('people: setup link sets the password once; then email + password signs in', async () => {
  const ctx = setup();
  const own = await owner(ctx);
  const added = await ctx.call(own, 'POST', '/api/admin/people', { person: { email: 'sam@example.com', name: 'Sam', role: 'editor', towns: ['durango'] } });
  const token = added.body.setupUrl.split('#setup=')[1];
  assert.equal(added.body.person.status, 'invited');
  // Not signed in yet: no password, so email sign-in fails.
  assert.equal((await ctx.call(null, 'POST', '/api/admin/login', { email: 'sam@example.com', password: 'anything at all' })).status, 401);
  const info = await ctx.call(null, 'GET', `/api/admin/setup?token=${token}`);
  assert.deepEqual(info.body.person, { name: 'Sam', email: 'sam@example.com', role: 'editor' });
  assert.match((await ctx.call(null, 'POST', '/api/admin/setup', { token, password: 'short' })).body.error, /at least/);
  const done = await ctx.call(null, 'POST', '/api/admin/setup', { token, password: 'sams password 1' });
  assert.equal(done.status, 200);
  assert.match(done.headers['Set-Cookie'], /^buzz_admin=p\d+\./);
  // The link works once.
  assert.equal((await ctx.call(null, 'POST', '/api/admin/setup', { token, password: 'another one 123' })).status, 404);
  assert.equal((await ctx.call(null, 'GET', `/api/admin/setup?token=${token}`)).status, 404);
  // Email sign-in: right password works (any case of email), wrong one doesn't.
  const login = await ctx.call(null, 'POST', '/api/admin/login', { email: 'SAM@example.com', password: 'sams password 1' });
  assert.equal(login.status, 200);
  assert.equal((await ctx.call(null, 'POST', '/api/admin/login', { email: 'sam@example.com', password: 'wrong password' })).body.error, 'Wrong email or password');
  const me = await ctx.call(ctx.cookieOf(login), 'GET', '/api/admin/me');
  assert.deepEqual(me.body.me, { kind: 'person', role: 'editor', name: 'Sam', email: 'sam@example.com', towns: ['durango'] });
  // The owner's sign-in is unchanged.
  assert.equal((await ctx.call(own, 'GET', '/api/admin/me')).body.me.kind, 'owner');
});

test('people: editors see and change only their own towns', async () => {
  const ctx = setup();
  const { cookie: ed } = await addPerson(ctx, { email: 'ed@example.com', name: 'Ed', role: 'editor', towns: ['durango'] });
  const get = (p) => ctx.call(ed, 'GET', p);
  const post = (p, body) => ctx.call(ed, 'POST', p, body);

  assert.deepEqual((await get('/api/admin/towns')).body.towns.map((t) => t.id), ['durango']);
  assert.deepEqual((await get('/api/admin/health')).body.towns.map((t) => t.id), ['durango']);
  const all = (await get('/api/admin/all-resources')).body;
  assert.deepEqual(all.towns.map((t) => t.id), ['durango']);
  assert.ok(all.resources.every((r) => r.townId === 'durango'));
  assert.equal((await get('/api/admin/resources?town=durango')).status, 200);
  assert.equal((await get('/api/admin/resources?town=telluride')).status, 403);
  assert.equal((await get('/api/admin/export?town=telluride')).status, 403);
  assert.equal((await get('/api/admin/resources/export')).status, 403); // must name their town

  const res = { category: 'services', name: 'Test shop', phone: '970-555-0100' };
  assert.equal((await post('/api/admin/resource', { town: 'durango', resource: res })).status, 200);
  assert.equal((await post('/api/admin/resource', { town: 'telluride', resource: res })).status, 403);
  assert.equal((await post('/api/admin/source/toggle', { town: 'telluride', key: 'koto', enabled: false })).status, 403);
  const dur = (await get('/api/admin/towns')).body.towns[0];
  const key = dur.sources[0].key;
  assert.equal((await post('/api/admin/source/move', { town: 'durango', key, to: 'telluride', mode: 'copy' })).status, 403);
  // Quick add: editors read pastes for their own towns only.
  const paste = { kind: 'event', text: 'Tree lighting December 12 at 6 pm' };
  assert.equal((await post('/api/admin/quick-parse', { town: 'durango', ...paste })).body.fields.date.slice(5), '12-12');
  assert.equal((await post('/api/admin/quick-parse', { town: 'telluride', ...paste })).status, 403);
  assert.equal((await post('/api/admin/town', { town: { ...dur, name: 'Durango' } })).status, 200);
  assert.equal((await post('/api/admin/town', { create: true, town: { id: 'newtown', name: 'New', state: 'CO', location: { lat: 1, lon: 1 } } })).status, 403);
  assert.equal((await post('/api/admin/town', { town: { id: 'telluride', name: 'Hijacked' } })).status, 403);

  // A CSV import is held to their town: a Telluride row is skipped.
  const csv = 'town,category,name,phone\ntelluride,services,Sneaky,970-555-0101\ndurango,services,Fine,970-555-0102\n';
  const imp = await post('/api/admin/resources/import', { town: 'durango', csv, apply: true });
  assert.equal(imp.status, 200);
  assert.equal(imp.body.adds, 1);
  assert.ok(!ctx.db.listResources('telluride').some((r) => r.name === 'Sneaky'));

  // Admins-only routes.
  for (const [m, p, b] of [['GET', '/api/admin/server-settings'], ['GET', '/api/admin/people'], ['GET', '/api/admin/geocode?q=x'],
    ['POST', '/api/admin/notice', { text: 'x' }], ['POST', '/api/admin/town/delete', { town: 'durango' }], ['POST', '/api/admin/sign-out-others', {}],
    ['POST', '/api/admin/people', { person: { email: 'x@y.co', name: 'X', role: 'admin' } }], ['POST', '/api/admin/password', { current: PW, next: 'xxxxxxxxxxxx' }]]) {
    assert.equal((await ctx.call(ed, m, p, b)).status, 403, `${m} ${p}`);
  }
});

test('people: every admin route an editor may use is listed on purpose', () => {
  // A new admin route is admins only until it's added to EDITOR_ROUTES. This list is the review point.
  assert.deepEqual(Object.keys(editorRoutes()).sort(), [
    'GET /adapters', 'GET /all-resources', 'GET /export', 'GET /feedback', 'GET /health', 'GET /me', 'GET /notice', 'GET /resource-from-url',
    'GET /resources', 'GET /resources/export', 'GET /towns',
    'POST /feedback/delete', 'POST /feedback/status', 'POST /my-password', 'POST /quick-parse', 'POST /resource', 'POST /resource/checked', 'POST /resource/delete', 'POST /resource/logo', 'POST /resource/order', 'POST /resources/import',
    'POST /source', 'POST /source/cdot-auto', 'POST /source/delete', 'POST /source/from-claude', 'POST /source/move', 'POST /source/nearby-routes',
    'POST /source/run', 'POST /source/test', 'POST /source/toggle', 'POST /town',
  ].sort());
});

test('people: admins manage people; sessions end on removal, new password or sign-out-everywhere', async () => {
  const ctx = setup();
  const { cookie: boss, id: bossId } = await addPerson(ctx, { email: 'boss@example.com', name: 'Boss', role: 'admin' }, 'boss password 1');
  assert.equal((await ctx.call(boss, 'GET', '/api/admin/towns')).body.towns.length, configs.length);
  assert.equal((await ctx.call(boss, 'GET', '/api/admin/server-settings')).body.password.canChange, false);
  assert.equal((await ctx.call(boss, 'POST', '/api/admin/password', { current: PW, next: 'a brand new pass' })).status, 403);
  assert.match((await ctx.call(boss, 'POST', '/api/admin/people/delete', { id: bossId })).body.error, /yourself/);
  assert.match((await ctx.call(boss, 'POST', '/api/admin/people', { person: { id: bossId, email: 'boss@example.com', name: 'Boss', role: 'editor', towns: ['durango'] } })).body.error, /own admin role/);

  // Boss adds an editor, who signs in.
  const add = await ctx.call(boss, 'POST', '/api/admin/people', { person: { email: 'e@example.com', name: 'E', role: 'editor', towns: ['telluride'] } });
  const tok = add.body.setupUrl.split('#setup=')[1];
  const ed = ctx.cookieOf(await ctx.call(null, 'POST', '/api/admin/setup', { token: tok, password: 'e password 12' }));
  assert.equal((await ctx.call(ed, 'GET', '/api/admin/me')).status, 200);
  const list = (await ctx.call(boss, 'GET', '/api/admin/people')).body.people;
  assert.deepEqual(list.map((p) => [p.name, p.role, p.status]), [['Boss', 'admin', 'active'], ['E', 'editor', 'active']]);
  assert.ok(!JSON.stringify(list).includes('hash'));

  // Role changes apply at once (no new sign-in needed).
  await ctx.call(boss, 'POST', '/api/admin/people', { person: { id: add.body.person.id, email: 'e@example.com', name: 'E', role: 'editor', towns: ['durango'] } });
  assert.deepEqual((await ctx.call(ed, 'GET', '/api/admin/me')).body.me.towns, ['durango']);

  // A new setup link (forgotten password) doesn't end the session; using it does.
  const link = await ctx.call(boss, 'POST', '/api/admin/people/link', { id: add.body.person.id });
  assert.equal((await ctx.call(ed, 'GET', '/api/admin/me')).status, 200);
  const ed2 = ctx.cookieOf(await ctx.call(null, 'POST', '/api/admin/setup', { token: link.body.setupUrl.split('#setup=')[1], password: 'e password 34' }));
  assert.equal((await ctx.call(ed, 'GET', '/api/admin/me')).status, 401);
  assert.equal((await ctx.call(ed2, 'GET', '/api/admin/me')).status, 200);

  // Change my own password: old sessions end, this one gets a fresh cookie.
  const mine = await ctx.call(ed2, 'POST', '/api/admin/my-password', { current: 'e password 34', next: 'e password 56' });
  assert.equal(mine.status, 200);
  const ed3 = ctx.cookieOf(mine);
  assert.equal((await ctx.call(ed2, 'GET', '/api/admin/me')).status, 401);
  assert.equal((await ctx.call(ed3, 'GET', '/api/admin/me')).status, 200);

  // Changing the main admin password doesn't sign people out; "sign out every other device" does.
  const own = await owner(ctx);
  await ctx.call(own, 'POST', '/api/admin/password', { current: PW, next: 'a brand new pass' });
  assert.equal((await ctx.call(ed3, 'GET', '/api/admin/me')).status, 200);
  const kept = ctx.cookieOf(await ctx.call(boss, 'POST', '/api/admin/sign-out-others', {}));
  assert.equal((await ctx.call(ed3, 'GET', '/api/admin/me')).status, 401);
  assert.equal((await ctx.call(kept, 'GET', '/api/admin/me')).body.me.name, 'Boss');

  // Removing a person ends their session.
  const ed4 = ctx.cookieOf(await ctx.call(null, 'POST', '/api/admin/login', { email: 'e@example.com', password: 'e password 56' }));
  await ctx.call(kept, 'POST', '/api/admin/people/delete', { id: add.body.person.id });
  assert.equal((await ctx.call(ed4, 'GET', '/api/admin/me')).status, 401);
  // A forged person cookie is refused.
  assert.equal((await ctx.call(`buzz_admin=p${bossId}.${Date.now() + 1e9}.AAAA`, 'GET', '/api/admin/me')).status, 401);
});

test('feedback inbox: admins see everything, editors only their towns', async () => {
  const ctx = setup();
  const own = await owner(ctx);
  const mine = ctx.db.addFeedback({ town: 'durango', kind: 'problem', message: 'Snow tile is stale' });
  const theirs = ctx.db.addFeedback({ town: 'telluride', kind: 'feedback', message: 'Love it' });
  ctx.db.addFeedback({ town: 'hub', kind: 'town', message: 'Add Salida' });
  assert.equal((await ctx.call(own, 'GET', '/api/admin/feedback')).body.items.length, 3);
  assert.equal((await ctx.call(own, 'GET', '/api/admin/me')).body.feedbackNew, 3);
  const { cookie: ed } = await addPerson(ctx, { email: 'ed@example.com', name: 'Ed', role: 'editor', towns: ['durango'] });
  const seen = (await ctx.call(ed, 'GET', '/api/admin/feedback')).body.items;
  assert.deepEqual(seen.map((f) => f.message), ['Snow tile is stale']);
  assert.equal((await ctx.call(ed, 'POST', '/api/admin/feedback/status', { id: theirs, status: 'done' })).status, 404);
  const r = await ctx.call(ed, 'POST', '/api/admin/feedback/status', { id: mine, status: 'done' });
  assert.equal(r.body.feedbackNew, 0);
  assert.equal((await ctx.call(own, 'GET', '/api/admin/feedback?status=new')).body.items.length, 2);
  assert.equal((await ctx.call(own, 'POST', '/api/admin/feedback/delete', { id: theirs })).status, 200);
  assert.equal(ctx.db.listFeedback().length, 2);
});

test('setup links are emailed when sending is on, and still shown to copy', async () => {
  const sent = [];
  const db = openDb(':memory:');
  importConfigs(db, configs);
  const sendEmail = { live: true, async sendOne(m) { sent.push(m); return 'id'; } };
  const admin = createAdmin({ db, password: PW, log: quiet, sendEmail });
  const call = async (cookie, method, p, body) => { const r = fakeReq(method, p, { cookie, body }); return admin.handle(r.req, r.url, r.read); };
  const own = (await call(null, 'POST', '/api/admin/login', { password: PW })).headers['Set-Cookie'].split(';')[0];
  const added = await call(own, 'POST', '/api/admin/people', { person: { name: 'Sam', email: 'sam@example.com', role: 'editor', towns: ['telluride'] } });
  assert.equal(added.body.emailed, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'sam@example.com');
  assert.match(sent[0].subject, /an editor/);
  assert.ok(sent[0].text.includes(added.body.setupUrl));
  // A new link is emailed too; a failed send still returns the link to copy.
  sendEmail.sendOne = async () => { throw new Error('down'); };
  const again = await call(own, 'POST', '/api/admin/people/link', { id: added.body.person.id });
  assert.equal(again.status, 200);
  assert.equal(again.body.emailed, false);
  assert.match(again.body.setupUrl, /#setup=/);
});

test('without sending on, setup links are only shown', async () => {
  const ctx = setup();
  const own = await owner(ctx);
  const added = await ctx.call(own, 'POST', '/api/admin/people', { person: { name: 'Lee', email: 'lee@example.com', role: 'admin' } });
  assert.equal(added.body.emailed, false);
});

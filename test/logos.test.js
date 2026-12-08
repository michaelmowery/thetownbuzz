import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { openDb } from '../src/db.js';
import fs from 'node:fs';
import { importConfigs } from '../src/towns.js';
import { createAdmin } from '../src/admin.js';
import { normalizeResource, renderResources } from '../src/resources.js';
import { imageInfo, logoCandidates, findLogo, fillLogos, platformHost, readUpload } from '../src/logos.js';

const quiet = { info() {}, warn() {}, debug() {} };
const configs = ['telluride', 'durango'].map((t) => JSON.parse(fs.readFileSync(new URL(`../config/${t}.json`, import.meta.url), 'utf8')));
const setup = () => { const db = openDb(':memory:'); importConfigs(db, configs); return db; };

/** A real (tiny, valid) PNG of w×h, one color. */
function png(w, h, rgb = [200, 40, 40]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function ico(entries) {
  const head = Buffer.alloc(6 + 16 * entries.length);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(entries.length, 4);
  let off = head.length;
  entries.forEach((d, i) => {
    const info = imageInfo(d);
    const e = 6 + 16 * i;
    head[e] = info.w >= 256 ? 0 : info.w; head[e + 1] = info.h >= 256 ? 0 : info.h;
    head.writeUInt32LE(d.length, e + 8); head.writeUInt32LE(off, e + 12); off += d.length;
  });
  return Buffer.concat([head, ...entries]);
}

/** A fake web: url -> { status, type, body }. */
function web(pages) {
  const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const fetchImpl = async (url) => {
    const p = pages[url] || { status: 404, body: '' };
    const body = Buffer.isBuffer(p.body) ? p.body : Buffer.from(p.body || '');
    return new Response(body, { status: p.status || 200, headers: { 'content-type': p.type || 'text/html', ...(p.headers || {}) } });
  };
  return { lookup, fetchImpl };
}

test('logos: image sizes read from file headers; ico gives its biggest PNG; unsafe SVG refused', () => {
  assert.deepEqual((({ mime, w, h }) => ({ mime, w, h }))(imageInfo(png(180, 180))), { mime: 'image/png', w: 180, h: 180 });
  const gif = Buffer.from('GIF89a\x40\x00\x20\x00\x00\x00\x00\x00', 'latin1');
  assert.equal(imageInfo(gif).w, 64);
  const big = png(64, 64);
  const i = imageInfo(ico([png(16, 16), big]));
  assert.equal(i.mime, 'image/png');
  assert.equal(i.w, 64);
  assert.ok(i.data.equals(big));
  assert.equal(imageInfo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>')).mime, 'image/svg+xml');
  assert.equal(imageInfo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>')), null);
  assert.equal(imageInfo(Buffer.from('<!doctype html><html><body>nope</body></html>')), null);
});

test('logos: candidates put touch icons and big icons first, then share image, then guesses', () => {
  const html = `<head><link rel="icon" href="/fav-16.png" sizes="16x16"><link rel="shortcut icon" href="/favicon.ico">
    <link rel="apple-touch-icon" href="/touch.png"><link rel="icon" type="image/png" sizes="192x192" href="https://cdn.example.com/192.png">
    <link rel="mask-icon" href="/mask.svg"><meta property="og:image" content="https://cdn.example.com/share.jpg"></head>`;
  const c = logoCandidates(html, 'https://cafe.example/');
  assert.deepEqual(c.map((x) => x.url), ['https://cafe.example/touch.png', 'https://cdn.example.com/192.png', 'https://cafe.example/apple-touch-icon.png',
    'https://cafe.example/favicon.ico', 'https://cdn.example.com/share.jpg', 'https://cafe.example/fav-16.png']);
  assert.ok(!c.some((x) => x.url.includes('mask')));
});

test('logos: finds the touch icon, skips platform pages, reports blocked sites, ignores tiny icons', async () => {
  const site = web({
    'https://cafe.example/': { body: '<html><head><link rel="apple-touch-icon" href="/touch.png"></head><body>' },
    'https://cafe.example/touch.png': { type: 'image/png', body: png(180, 180) },
  });
  const got = await findLogo('https://cafe.example/', site);
  assert.equal(got.ok, true);
  assert.equal(got.w, 180);
  assert.equal(got.src, 'https://cafe.example/touch.png');

  assert.equal(platformHost('https://www.facebook.com/somecafe'), 'facebook.com');
  assert.equal(platformHost('https://cafe.example/'), null);
  const fb = await findLogo('https://www.facebook.com/somecafe', site);
  assert.equal(fb.ok, false);
  assert.match(fb.note, /facebook/);

  const blocked = await findLogo('https://shy.example/', web({ 'https://shy.example/': { status: 403 } }));
  assert.equal(blocked.status, 'blocked');

  const tiny = await findLogo('https://tiny.example/', web({
    'https://tiny.example/': { body: '<head><link rel="icon" href="/f.png"></head>' },
    'https://tiny.example/f.png': { type: 'image/png', body: png(16, 16) },
  }));
  assert.equal(tiny.ok, false);
  assert.equal(tiny.status, 'none');

  // Blocked page, but the usual file is there.
  const guess = await findLogo('https://guess.example/', web({ 'https://guess.example/': { status: 403 }, 'https://guess.example/favicon.ico': { type: 'image/x-icon', body: ico([png(48, 48)]) } }));
  assert.equal(guess.ok, true);
  assert.equal(guess.mime, 'image/png');

  // Never reaches a private address.
  const priv = await findLogo('https://inside.example/', { lookup: async () => [{ address: '10.0.0.5', family: 4 }], fetchImpl: async () => { throw new Error('should not fetch'); } });
  assert.equal(priv.ok, false);
});

test('logos: background pass fills business listings, shows them on the card, hides a host default shared by 3 sites', async () => {
  const db = setup();
  const town = { id: 'telluride', name: 'Telluride', state: 'CO', timezone: 'America/Denver' };
  const add = (r) => db.saveResource('telluride', normalizeResource(r).resource);
  const cafe = add({ name: 'Cafe One', category: 'food', website: 'https://one.example', phone: '970-555-0100' });
  const clinic = add({ name: 'Clinic', category: 'medical', website: 'https://clinic.example' });
  const wix = [2, 3, 4].map((n) => add({ name: `Shop ${n}`, category: 'shops', website: `https://s${n}.example` }));
  const own = png(120, 120, [10, 120, 60]);
  const def = png(64, 64, [0, 0, 0]);
  const find = async (w) => ({ ok: true, mime: 'image/png', data: w.includes('one') ? own : def, w: 120, h: 120, src: `${w}/x.png` });

  assert.equal(await fillLogos(db, { max: 10, find, log: quiet }), 4); // not the clinic: Essentials have no logos
  assert.equal(await fillLogos(db, { max: 10, find, log: quiet }), 0); // nothing left to do
  const list = db.listResources('telluride');
  const byId = (id) => list.find((r) => r.id === id);
  assert.match(byId(cafe).logo, /^\/logo\/\d+\.png\?v=/);
  assert.equal(byId(clinic).logo, '');
  for (const id of wix) { assert.equal(byId(id).logo, ''); assert.equal(byId(id).logoStatus, 'shared'); }
  assert.ok(db.getLogo(cafe).data.equals(own));
  assert.equal(db.getLogo(wix[0]), null);

  const html = renderResources(list, town, Date.now(), 'eat');
  assert.match(html, /<div class="res-head"><span class="res-mark"><img src="\/logo\/\d+\.png\?v=[^"]+"/);
  const shops = renderResources(list, town, Date.now(), 'shop');
  assert.match(shops, /res-mark-letter" data-l="S"/);
  assert.doesNotMatch(renderResources(list, town, Date.now(), 'essentials'), /res-mark/);

  // A changed website is looked up again; deleting the listing drops its logo.
  db.saveResource('telluride', { ...byId(cafe), website: 'https://new-one.example' });
  assert.deepEqual(db.resourcesNeedingLogo(10).map((r) => r.id), [cafe]);
  db.deleteResource('telluride', cafe);
  assert.equal(db.getLogo(cafe), null);
});

test('logos: admin upload, turn off, refresh; bad uploads explained', async () => {
  const db = setup();
  const id = db.saveResource('telluride', normalizeResource({ name: 'Bistro', category: 'food', website: 'https://bistro.example' }).resource);
  let looked = 0;
  const admin = createAdmin({ db, password: 'correct horse battery', log: quiet, deps: { findLogo: async () => { looked++; return { ok: false, status: 'blocked', note: 'The site blocks our server (HTTP 403).' }; } } });
  const call = async (p, body, cookie) => admin.handle({ method: 'POST', headers: { host: 'localhost', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, socket: {} },
    new URL(`http://localhost/api/admin${p}`), async () => body);
  const cookie = (await call('/login', { password: 'correct horse battery' })).headers['Set-Cookie'].split(';')[0];

  const up = await call('/resource/logo', { town: 'telluride', id, action: 'upload', image: `data:image/png;base64,${png(128, 128).toString('base64')}` }, cookie);
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.equal(up.body.resource.logoStatus, 'manual');
  assert.match(up.body.resource.logo, /^\/logo\//);
  assert.deepEqual(db.resourcesNeedingLogo(5), []); // an upload is never replaced automatically

  assert.equal((await call('/resource/logo', { town: 'telluride', id, action: 'upload', image: `data:image/png;base64,${png(20, 20).toString('base64')}` }, cookie)).status, 400);
  assert.match(readUpload('data:text/html;base64,PGh0bWw+').error, /PNG/);

  const off = await call('/resource/logo', { town: 'telluride', id, action: 'off' }, cookie);
  assert.equal(off.body.resource.logo, '');
  assert.equal(off.body.resource.logoStatus, 'off');

  const again = await call('/resource/logo', { town: 'telluride', id, action: 'auto' }, cookie);
  assert.equal(looked, 1);
  assert.equal(again.body.resource.logoStatus, 'blocked');
  assert.match(again.body.resource.logoNote, /blocks/);
  assert.equal((await call('/resource/logo', { town: 'durango', id, action: 'off' }, cookie)).status, 404);
});

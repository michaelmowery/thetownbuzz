import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { alertsToItems, newsToItems, npsJobs, parkCodes, shortName, npsDate } from '../src/sources/nps.js';
import { kindOf, validateSource, jobFor } from '../src/adapters.js';

const NOW = Date.UTC(2026, 11, 2, 18);
const ALERTS = { total: '2', data: [
  { id: 'a1', url: 'https://www.nps.gov/arch/planyourvisit/conditions.htm', title: 'Fiery Furnace Closed', parkCode: 'arch', description: '<p>The Fiery Furnace is closed for the season.</p>', category: 'Park Closure', lastIndexedDate: '2026-11-25 14:03:22.0' },
  { id: 'c1', url: '', title: 'Shafer Trail Road Conditions', parkCode: 'cany', description: 'Four-wheel drive needed.', category: 'Caution', lastIndexedDate: '2026-12-01 09:00:00.0' },
] };
const NEWS = { data: [
  { id: 'n1', url: 'https://www.nps.gov/arch/learn/news/x.htm', title: 'Bighorn Study', relatedParks: [{ parkCode: 'arch' }], abstract: 'A study.', releaseDate: '2026-11-20 00:00:00.0' },
  { id: 'n2', url: 'https://www.nps.gov/arch/learn/news/old.htm', title: 'Old news', parkCode: 'arch', abstract: '', releaseDate: '2026-08-01 00:00:00.0' },
] };

test('nps: park codes, names and dates', () => {
  assert.deepEqual(parkCodes('arch, CANY\nzz'), ['arch', 'cany']);
  assert.deepEqual(parkCodes(['arch', 'arch']), ['arch']);
  assert.equal(shortName('Arches National Park'), 'Arches');
  assert.equal(shortName('Natural Bridges National Monument'), 'Natural Bridges');
  assert.equal(new Date(npsDate('2026-11-25 14:03:22.0')).toISOString(), '2026-11-25T21:03:22.000Z');
});

test('nps: alerts become feed alerts with park name, category and severity', () => {
  const items = alertsToItems(ALERTS, { label: 'National Park Service' }, { now: NOW, names: { arch: 'Arches', cany: 'Canyonlands' } });
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Arches: Fiery Furnace Closed');
  assert.equal(items[0].summary, 'Park Closure · The Fiery Furnace is closed for the season.');
  assert.equal(items[0].severity, 1);
  assert.equal(items[0].category, 'alerts');
  assert.equal(items[1].severity, 0);
  assert.equal(items[1].link, 'https://www.nps.gov/cany/planyourvisit/conditions.htm');
  // An alert already seen keeps its first-seen time, so re-indexing doesn't bump it.
  const again = alertsToItems(ALERTS, { label: 'x' }, { now: NOW, seen: new Map([['a1', 123]]) });
  assert.equal(again[0].publishedAt, 123);
  assert.equal(again[0].title, 'ARCH: Fiery Furnace Closed');
});

test('nps: news releases from the last three weeks only', () => {
  const items = newsToItems(NEWS, { label: 'NPS' }, { now: NOW, names: { arch: 'Arches' } });
  assert.deepEqual(items.map((i) => i.title), ['Bighorn Study']);
  assert.equal(items[0].summary, 'Arches · A study.');
  assert.equal(items[0].category, 'news');
});

test('nps job: key in the query, alerts and news stored, no key is a clear error', async () => {
  const db = openDb(':memory:');
  const town = { id: 'moab', timezone: 'America/Denver' };
  const urls = [];
  const get = async (u) => {
    urls.push(u);
    if (u.includes('/parks?')) return { data: [{ parkCode: 'arch', fullName: 'Arches National Park' }, { parkCode: 'cany', fullName: 'Canyonlands National Park' }] };
    if (u.includes('/alerts?')) return ALERTS;
    return { data: [{ ...NEWS.data[0], releaseDate: new Date(Date.now() - 86400e3).toISOString().slice(0, 10) }] };
  };
  const [job] = npsJobs(town, { parks: ['arch', 'cany'], label: 'National Park Service', news: true }, { get, apiKey: 'k1' });
  await job.run(db);
  assert.ok(urls.every((u) => u.includes('parkCode=arch,cany') && u.includes('api_key=k1')));
  const feed = db.feed('moab', { limit: 50, eventDays: null });
  assert.deepEqual(feed.map((i) => i.title).sort(), ['Arches: Fiery Furnace Closed', 'Bighorn Study', 'Canyonlands: Shafer Trail Road Conditions']);
  const [noKey] = npsJobs(town, { parks: ['arch'] }, { get, apiKey: '' });
  await assert.rejects(() => noKey.run(db), /NPS_API_KEY is not set/);
});

test('nps adapter: validates park codes, kind is alerts, job wires through', () => {
  const town = { id: 'moab', name: 'Moab', timezone: 'America/Denver' };
  assert.match(validateSource({ adapter: 'nps', key: 'nps', label: 'NPS', settings: { parks: ['xx'] } }, town), /park code/);
  assert.equal(validateSource({ adapter: 'nps', key: 'nps', label: 'NPS', settings: { parks: ['arch'] } }, town), null);
  assert.equal(kindOf({ adapter: 'nps' }), 'alerts');
  assert.ok(jobFor(town, { adapter: 'nps', key: 'nps', label: 'NPS', settings: { parks: ['arch'] } }, { json: async () => ({}), npsKey: 'k' }));
});

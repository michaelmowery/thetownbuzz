import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { udotToItems, udotLevel, udotFeature, decodePolyline, udotJobs, suggestUdotSource } from '../src/sources/udot.js';
import { routeLabel } from '../src/cdot-routes.js';
import { redact } from '../src/http.js';
import { kindOf, validateSource } from '../src/adapters.js';

// Event times are relative to now: the job itself filters by the real clock.
const NOW = Math.floor(Date.now() / 3600e3) * 3600e3;
const s = (ms) => Math.round(ms / 1000);
const town = {
  id: 'moab', name: 'Moab', state: 'UT', timezone: 'America/Denver', location: { lat: 38.5733, lon: -109.5498 },
  bbox: { minLat: 38.223, maxLat: 38.923, minLon: -110, maxLon: -109.1 },
  cdot: { routes: [{ label: 'US-191', match: ['US-191'] }, { label: 'SR-128', match: ['SR-128'] }], keyPlaces: ['Moab'] },
};
const EVENTS = [
  { ID: 1, RoadwayName: 'US-191', Description: 'US-191 closed both directions near Moab due to a crash', EventType: 'closures', IsFullClosure: true,
    Latitude: 38.60, Longitude: -109.57, StartDate: s(NOW - 3600e3), PlannedEndDate: s(NOW + 7200e3), LastUpdated: s(NOW - 600e3) },
  { ID: 2, RoadwayName: 'SR-128', Description: 'Lane Closure on SR-128. Flagging operations', EventType: 'roadwork', EventCategory: 'Lane Closure', IsFullClosure: false,
    Latitude: 38.65, Longitude: -109.45, StartDate: s(NOW - 86400e3), PlannedEndDate: s(NOW + 86400e3), LastUpdated: s(NOW - 3600e3) },
  { ID: 3, RoadwayName: 'I-15', Description: 'Far away', EventType: 'roadwork', Latitude: 40.97, Longitude: -111.89, StartDate: s(NOW - 86400e3) },
  { ID: 4, RoadwayName: 'US-191', Description: 'US-191 roadwork near Monticello', EventType: 'roadwork', Latitude: 37.87, Longitude: -109.34, StartDate: s(NOW - 86400e3) },
  { ID: 5, RoadwayName: 'US-191', Description: 'Starts next month', EventType: 'roadwork', Latitude: 38.6, Longitude: -109.57, StartDate: s(NOW + 30 * 86400e3) },
  { ID: 6, RoadwayName: 'US-191', Description: 'Already over', EventType: 'roadwork', Latitude: 38.6, Longitude: -109.57, StartDate: s(NOW - 9 * 86400e3), PlannedEndDate: s(NOW - 86400e3) },
];

test('udot: Utah state routes and key redaction', () => {
  assert.equal(routeLabel('SR-128').label, 'SR-128');
  assert.equal(routeLabel('UT 279').label, 'SR-279');
  assert.equal(redact('https://x/api/v2/get/event?key=SECRET&format=json'), 'https://x/api/v2/get/event?key=***&format=json');
  assert.equal(redact('https://x/alerts?parkCode=arch&api_key=SECRET'), 'https://x/alerts?parkCode=arch&api_key=***');
});

test('udot: polyline decodes to lon/lat pairs', () => {
  assert.deepEqual(decodePolyline('_p~iF~ps|U_ulLnnqC'), [[-120.2, 38.5], [-120.95, 40.7]]);
  assert.equal(udotFeature({ EncodedPolyline: '_p~iF~ps|U_ulLnnqC', Latitude: 1, Longitude: 2 }).geometry.type, 'LineString');
  assert.deepEqual(udotFeature({ Latitude: 38.6, Longitude: -109.5 }).geometry, { type: 'Point', coordinates: [-109.5, 38.6] });
});

test('udot: levels', () => {
  assert.equal(udotLevel(EVENTS[0]), 'closed');
  assert.equal(udotLevel(EVENTS[1]), 'caution');
  assert.equal(udotLevel({ EventType: 'accidentsAndIncidents' }), 'caution');
  assert.equal(udotLevel({ EventType: 'roadwork', Description: 'Shoulder work' }), 'ok');
});

test('udot: keeps the town\'s highways in its box, current or imminent only', () => {
  const items = udotToItems(EVENTS, town, NOW);
  assert.deepEqual(items.map((i) => i.extId), ['1', '2']);
  assert.equal(items[0].title, 'US-191: US-191 closed both directions near Moab due to a crash');
  assert.equal(items[0].severity, 2);
  assert.equal(items[1]._level, 'caution');
  assert.equal(items[0].category, 'roads');
});

test('udot job: fills the roads tile; no key is a clear error', async () => {
  const db = openDb(':memory:');
  db.setMeta('skip-route-shapes', '1');
  let url;
  const [job] = udotJobs(town, { get: async (u) => { url = u; return EVENTS; }, apiKey: 'K1' });
  await job.run(db);
  assert.match(url, /\/api\/v2\/get\/event\?key=K1&format=json$/);
  const tile = db.getTiles('moab').roads;
  assert.equal(tile.shortName, 'UDOT');
  assert.equal(tile.routes.find((r) => r.label === 'US-191').level, 'closed');
  assert.equal(tile.routes.find((r) => r.label === 'SR-128').level, 'caution');
  const [noKey] = udotJobs(town, { get: async () => EVENTS, apiKey: '' });
  await assert.rejects(() => noKey.run(openDb(':memory:')), /UDOT_API_KEY is not set/);
});

test('udot: suggests nearby highways; adapter wiring', async () => {
  const r = await suggestUdotSource(town, { json: async () => EVENTS, udotKey: 'K' });
  const routes = JSON.parse(r.source.settings.routes);
  assert.deepEqual(routes.map((x) => x.label).sort(), ['SR-128', 'US-191']);
  assert.equal(kindOf({ adapter: 'udot' }), 'roads');
  assert.equal(validateSource({ adapter: 'udot', key: 'udot', label: 'UDOT', settings: { routes } }, town), null);
  assert.match((await suggestUdotSource({ ...town, state: 'CO' }, {})).error, /Utah/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { chartToItems, chartLevel, chartRoute, tidy, mdchartJobs, suggestChartSource, MD_EVENTS, MD_CLOSURES } from '../src/sources/mdchart.js';
import { routeLabel } from '../src/cdot-routes.js';
import { kindOf, validateSource } from '../src/adapters.js';
import { refPattern, ntadRoadnum } from '../src/route-shapes.js';

const NOW = Math.floor(Date.now() / 3600e3) * 3600e3;
const town = {
  id: 'baltimore', name: 'Baltimore', state: 'MD', timezone: 'America/New_York', location: { lat: 39.2904, lon: -76.6122 },
  bbox: { minLat: 39.19, maxLat: 39.39, minLon: -76.75, maxLon: -76.47 },
  cdot: { routes: [{ label: 'I-695', match: ['I-695'] }, { label: 'I-95', match: ['I-95'] }, { label: 'Local roads', match: ['*'] }], keyPlaces: [] },
};
// Shaped like chartexp1.sha.maryland.gov getEventMapDataJSON.do / getActiveClosureMapDataJSON.do (Dec 4 2026).
const EVENTS = { success: true, data: [
  { id: 'a1', description: 'Incident @ I-695 OUTER LOOP AT EXIT 7 MD 295', incidentType: 'Property Damage', lanesStatus: '2/4 Outer Loop-right Traffic Lanes closed',
    lat: 39.22, lon: -76.66, createTime: NOW - 900e3, startDateTime: NOW - 900e3, lastCachedDataUpdateTime: NOW - 60e3, vehicles: '2 vehicles involved.' },
  { id: 'a2', description: 'Incident @ NORTH AVE AT CHARLES ST', incidentType: 'Personal Injury', lanesStatus: '2/2 Eastbound-both Traffic Lanes closed',
    lat: 39.311, lon: -76.616, createTime: NOW - 600e3, vehicles: '0 vehicles involved.' },
  { id: 'a3', description: 'Safety Message Event @ FMT / BHT HARBOR TUNNEL HAZMAT RESTRICTIONS', lat: 39.26, lon: -76.58, createTime: NOW - 86400e3 },
  { id: 'a4', description: 'Incident @ MD 77 (E MAIN ST) @ WATER ST', incidentType: 'Other', lat: 39.62, lon: -77.41, createTime: NOW - 600e3 },
  { id: 'a5', description: 'Disabled Vehicle @ I-95 SOUTH PAST EXIT 50', lanesStatus: 'right Shoulder closed', lat: 39.27, lon: -76.6, createTime: NOW - 300e3 },
] };
const CLOSURES = { success: true, data: [
  { id: 'c1', description: 'Active Closure @ I-95 NORTH BETWEEN EXIT 53 AND EXIT 55', lanesClosed: '1/3 Northbound-right Traffic Lane closed', lanesStatus: '1/3 Northbound-right Traffic Lane closed',
    lat: 39.28, lon: -76.58, createTime: NOW - 7200e3, source: 'Lane Closure Permits' },
  { id: 'a1', description: 'duplicate id is ignored', lat: 39.22, lon: -76.66 },
] };

test('mdchart: Maryland routes, labels and shapes', () => {
  assert.equal(routeLabel('MD 140 NORTH').label, 'MD-140');
  assert.equal(chartRoute({ description: 'Incident @ I-695 OUTER LOOP AT X' }), 'I-695');
  assert.equal(chartRoute({ description: 'Incident @ NORTH AVE AT CHARLES ST' }), null);
  assert.equal(ntadRoadnum('MD-295'), 'S295');
  assert.match('MD 295', new RegExp(refPattern('MD-295')));
  assert.equal(tidy('I-695 OUTER LOOP AT EXIT 7 MD 295'), 'I-695 Outer Loop At Exit 7 MD-295');
});

test('mdchart: levels', () => {
  assert.equal(chartLevel(EVENTS.data[1]), 'closed');
  assert.equal(chartLevel(EVENTS.data[0]), 'caution');
  assert.equal(chartLevel(CLOSURES.data[0]), 'caution');
  assert.equal(chartLevel(EVENTS.data[4]), 'ok');
});

test('mdchart: keeps events in the box, routes highways, catch-all for streets, skips sign notes', () => {
  const items = chartToItems({ events: EVENTS.data, closures: CLOSURES.data }, town, NOW);
  const by = Object.fromEntries(items.map((i) => [i.extId, i]));
  assert.deepEqual(Object.keys(by).sort(), ['a1', 'a2', 'a5', 'c1']);
  assert.equal(by.a1._route, 'I-695');
  assert.match(by.a1.title, /^I-695: Property Damage at I-695 Outer Loop/);
  assert.match(by.a1.summary, /2 vehicles/);
  assert.equal(by.a2._route, 'Local roads');
  assert.equal(by.a2.severity, 2);
  assert.match(by.c1.title, /^I-95: Lane closure at/);
  // Without a catch-all route, city-street events are dropped.
  const strict = { ...town, cdot: { ...town.cdot, routes: town.cdot.routes.slice(0, 2) } };
  assert.ok(!chartToItems({ events: EVENTS.data }, strict, NOW).some((i) => i.extId === 'a2'));
});

test('mdchart job: fills the roads tile from both lists; one list failing still works', async () => {
  const db = openDb(':memory:');
  db.setMeta('skip-route-shapes', '1');
  const urls = [];
  const [job] = mdchartJobs(town, { get: async (u) => { urls.push(u); if (u === MD_CLOSURES) throw new Error('HTTP 500'); return EVENTS; } });
  await job.run(db);
  assert.deepEqual(urls.sort(), [MD_CLOSURES, MD_EVENTS].sort());
  const tile = db.getTiles('baltimore').roads;
  assert.equal(tile.shortName, 'CHART');
  assert.equal(tile.routes.find((r) => r.label === 'Local roads').level, 'closed');
  assert.equal(tile.routes.find((r) => r.label === 'I-695').level, 'caution');
  const [bad] = mdchartJobs(town, { get: async () => { throw new Error('HTTP 403'); } });
  await assert.rejects(() => bad.run(openDb(':memory:')), /CHART sent no road events \(HTTP 403\)/);
});

test('mdchart: suggests nearby highways plus Local roads; adapter wiring', async () => {
  const r = await suggestChartSource(town, { json: async (u) => (u === MD_EVENTS ? EVENTS : CLOSURES) });
  const routes = JSON.parse(r.source.settings.routes);
  assert.equal(r.source.adapter, 'mdchart');
  assert.ok(routes.some((x) => x.label === 'I-95'));
  assert.deepEqual(routes.at(-1).match, ['*']);
  assert.equal((await suggestChartSource({ ...town, state: 'CO' })).error, 'CHART roads are for Maryland towns.');
  assert.equal(kindOf({ adapter: 'mdchart' }), 'roads');
  assert.equal(validateSource({ adapter: 'mdchart', key: 'mdchart', label: 'CHART', settings: { routes } }, town), null);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { addDays, dayAhead, estimatedSnow, fillActuals, forecastCheck, localDay, observedHiLo } from '../src/forecast-check.js';
import { checkLine, checkPanel, snowVerdict, tempVerdict } from '../public/wx.js';
import { zonedEpoch } from '../src/time.js';

const TZ = 'America/Denver';
const at = (day, h) => { const [y, m, d] = day.split('-').map(Number); return zonedEpoch(TZ, y, m, d, h); };

test('day-ahead forecast: tomorrow\'s high, the night before\'s low, and snow over both', () => {
  const now = at('2026-12-02', 20);
  const tile = { periods: [
    { name: 'Tonight', start: at('2026-12-02', 18), isDaytime: false, temp: 14, short: 'Snow', detail: 'Snow. New snow accumulation of 1 to 2 inches possible.' },
    { name: 'Thursday', start: at('2026-12-03', 6), isDaytime: true, temp: 34, short: 'Snow Likely', detail: 'New snow accumulation of 2 to 4 inches possible.' },
    { name: 'Thursday Night', start: at('2026-12-03', 18), isDaytime: false, temp: 9, short: 'Clear', detail: '' },
  ] };
  assert.deepEqual(dayAhead(tile, TZ, now), { day: '2026-12-03', hi: 34, lo: 14, snowLo: 3, snowHi: 6, short: 'Snow Likely' });
  // No snow wording means a forecast of none, not unknown.
  tile.periods.forEach((p) => { p.detail = ''; });
  assert.equal(dayAhead(tile, TZ, now).snowHi, 0);
  assert.equal(dayAhead({ periods: [] }, TZ, now), null);
});

test('measured high and low use the NWS windows and skip a station that was down', () => {
  const feats = (list) => list.map(([day, h, c]) => ({ properties: { timestamp: new Date(at(day, h)).toISOString(), temperature: { value: c, qualityControl: 'V' } } }));
  const night = [19, 21, 23].map((h) => ['2026-12-02', h, -2]).concat([1, 3, 5, 7].map((h) => ['2026-12-03', h, h === 5 ? -8 : -4]));
  const day = [8, 10, 12, 14, 16, 18].map((h) => ['2026-12-03', h, h === 14 ? 3 : 0]);
  const r = observedHiLo(feats([...night, ...day, ['2026-12-03', 20, 9]]), TZ, '2026-12-03');
  assert.equal(r.hi, 37); // 3 °C, the 8pm reading is outside the window
  assert.equal(r.lo, 18); // -8 °C
  assert.deepEqual(observedHiLo(feats(day.slice(0, 2)), TZ, '2026-12-03'), { hi: null, lo: null });
});

test('estimated snow sums the 6pm-to-6pm window', () => {
  const time = [], snowfall = [];
  for (let t = at('2026-12-02', 12); t <= at('2026-12-03', 23); t += 3600e3) { time.push(t / 1000); snowfall.push(0.2); }
  assert.equal(estimatedSnow({ time, snowfall }, TZ, '2026-12-03'), 4.8);
  assert.equal(estimatedSnow({ time: [], snowfall: [] }, TZ, '2026-12-03'), null);
});

test('save forecast, fill the actual next morning, then summarize', async () => {
  const db = openDb(':memory:');
  const town = { id: 'tt', timezone: TZ };
  db.saveForecastCheck('tt', '37.9375,-107.8123', { day: '2026-12-03', hi: 34, lo: 14, snowLo: 2, snowHi: 4, short: 'Snow' });
  assert.equal(forecastCheck(db, town, at('2026-12-03', 12)).yesterday, null);
  // Not due until 9am the next morning.
  const calls = [];
  const get = async (url) => {
    calls.push(url);
    if (/\/points\/[^/]+\/stations$/.test(url)) return { features: [{ properties: { stationIdentifier: 'KTEX', name: 'Telluride Regional Airport' } }] };
    if (url.includes('/observations')) {
      const f = [];
      for (let t = at('2026-12-02', 19); t <= at('2026-12-03', 19); t += 3600e3) f.push({ properties: { timestamp: new Date(t).toISOString(), temperature: { value: -1, qualityControl: 'V' } } });
      return { features: f };
    }
    const time = [], snowfall = [];
    for (let t = at('2026-12-02', 0); t <= at('2026-12-04', 0); t += 3600e3) { time.push(t / 1000); snowfall.push(0.25); }
    return { hourly: { time, snowfall } };
  };
  const quiet = { warn() {} };
  assert.equal(await fillActuals(db, [town], { get, log: quiet, now: at('2026-12-04', 8) }), 0);
  assert.equal(calls.length, 0);
  assert.equal(await fillActuals(db, [town], { get, log: quiet, now: at('2026-12-04', 10) }), 1);
  // NWS rejects unknown query parameters on the stations list (a 400 broke the first live run).
  assert.ok(calls.some((u) => u.endsWith('/points/37.9375,-107.8123/stations')));
  // A forecast saved later never overwrites a finished day.
  db.saveForecastCheck('tt', '37.9375,-107.8123', { day: '2026-12-03', hi: 99, lo: 99, snowLo: 0, snowHi: 0, short: '' });
  const c = forecastCheck(db, town, at('2026-12-04', 10));
  assert.equal(c.yesterday.day, '2026-12-03');
  assert.deepEqual(c.yesterday.forecast, { hi: 34, lo: 14, snow: [2, 4], short: 'Snow' });
  assert.deepEqual(c.yesterday.actual, { hi: 30, lo: 30, snow: 6 });
  assert.equal(c.yesterday.station, 'Telluride Regional Airport (KTEX)');
  assert.deepEqual(c.month.hi, { n: 1, within3: 0, word: 'warm', deg: 4 });
  assert.equal(c.month.snow.snowDays, 1);
  assert.equal(await fillActuals(db, [town], { get, log: quiet, now: at('2026-12-04', 11) }), 0);
});

test('verdicts and the panel, including the empty state', () => {
  assert.deepEqual(tempVerdict(50, 40), { text: '10° cooler', cls: 'miss' });
  assert.deepEqual(tempVerdict(50, 51), { text: 'Spot on', cls: 'hit' });
  assert.deepEqual(tempVerdict(30, 33), { text: '3° warmer', cls: 'close' });
  assert.equal(snowVerdict([2, 4], 3).text, 'In range');
  assert.equal(snowVerdict([0, 0], 0).text, 'None, as forecast');
  assert.equal(snowVerdict([0, 0], 2).text, 'Surprise snow');
  assert.equal(snowVerdict([2, 4], 0).text, 'Didn’t snow');
  assert.match(checkPanel(null), /Starting now/);
  assert.equal(checkLine(null), '');
  const check = { since: '2026-12-03', yesterday: { day: '2026-12-03', forecast: { hi: 50, lo: 20, snow: [0, 0], short: 'Sunny' }, actual: { hi: 40, lo: 21, snow: 0 }, station: 'KTEX' }, recent: [], month: { days: 1, hi: { n: 1, within3: 0, word: 'warm', deg: 10 } } };
  assert.match(checkLine(check), /<b>40°<\/b>, forecast 50°.*10° cooler/);
  const html = checkPanel(check);
  assert.match(html, /None, as forecast/);
  // Before 9 AM yesterday has no result yet: the newest day still shows as a table.
  const early = { since: '2026-12-03', yesterday: null, recent: [check.yesterday, { ...check.yesterday, day: '2026-12-02' }], month: { days: 2, hi: { n: 2, within3: 0, word: 'warm', deg: 4 }, lo: { n: 2, within3: 0, word: 'cool', deg: 7 } } };
  const eh = checkPanel(early);
  assert.match(eh, /wx-check-table/);
  assert.match(eh, /Recent days/);
  assert.match(eh, /on average highs 4° too warm, lows 7° too cool/);
  assert.match(checkLine(early), /<b>40°<\/b>/);
});

test('local day helpers', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(localDay(TZ, Date.UTC(2026, 11, 3, 5)), '2026-12-02');
});

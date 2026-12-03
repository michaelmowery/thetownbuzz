// Forecast vs. actual: every town's day-ahead NWS forecast (what visitors saw on the
// Weather tile the day before) is saved, then checked against what really happened.
//
// - Forecast: saved on every NWS run during day D-1 for day D; the last one of the day wins.
//   High = NWS daytime period of D. Low = the night before D (NWS "Tonight", ending morning D).
//   Snow = that night plus the daytime of D, as NWS words it ("2 to 4 inches").
// - Actual high/low: measured at the nearest NWS weather station (usually the airport),
//   high from 7am to 7pm and low from 7pm the night before to 8am, the NWS definitions.
// - Actual snow: Open-Meteo's estimate for the town point over the same 6pm-to-6pm window
//   (weather stations don't report snowfall), labelled as an estimate.
import { fetchJson } from './http.js';
import { snowRange } from '../public/wx.js';
import { zonedEpoch } from './time.js';

const NWS = 'https://api.weather.gov';
const HOUR = 3600e3;

/** 'YYYY-MM-DD' of an instant in a time zone. */
export function localDay(tz, epochMs) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(epochMs));
}
export function addDays(day, n) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const wall = (tz, day, h) => { const [y, m, d] = day.split('-').map(Number); return zonedEpoch(tz, y, m, d, h); };

/**
 * Tomorrow's forecast from a weather tile: { day, hi, lo, snowLo, snowHi, short } or null.
 * Snow is [0, 0] when NWS forecasts none, so "no snow forecast, none fell" counts too.
 */
export function dayAhead(tile, tz, now = Date.now()) {
  const periods = (tile?.periods || []).filter((p) => p.start);
  if (!periods.length) return null;
  const day = addDays(localDay(tz, now), 1);
  const dayP = periods.find((p) => p.isDaytime && localDay(tz, p.start) === day);
  const nightP = periods.find((p) => !p.isDaytime && localDay(tz, p.start) === addDays(day, -1));
  if (!dayP) return null;
  const snows = [nightP, dayP].filter(Boolean).map((p) => snowRange(p.detail) || [0, 0]);
  return {
    day,
    hi: dayP.temp ?? null,
    lo: nightP?.temp ?? null,
    snowLo: snows.reduce((s, r) => s + r[0], 0),
    snowHi: snows.reduce((s, r) => s + r[1], 0),
    short: dayP.short || '',
  };
}

const cToF = (c) => (c * 9) / 5 + 32;

/** Measured high and low for `day` from NWS station observations (GeoJSON features). */
export function observedHiLo(features, tz, day) {
  const hiFrom = wall(tz, day, 7), hiTo = wall(tz, day, 19);
  const loFrom = wall(tz, addDays(day, -1), 19), loTo = wall(tz, day, 8);
  const obs = (features || []).map((f) => f.properties || {})
    .map((p) => ({ t: Date.parse(p.timestamp), c: p.temperature?.value, qc: p.temperature?.qualityControl }))
    .filter((o) => Number.isFinite(o.t) && typeof o.c === 'number' && o.qc !== 'X' && o.qc !== 'Q');
  const inHi = obs.filter((o) => o.t >= hiFrom && o.t <= hiTo).map((o) => o.c);
  const inLo = obs.filter((o) => o.t >= loFrom && o.t <= loTo).map((o) => o.c);
  // Too few readings means the station was down: better no number than a wrong one.
  return {
    hi: inHi.length >= 6 ? Math.round(cToF(Math.max(...inHi))) : null,
    lo: inLo.length >= 6 ? Math.round(cToF(Math.min(...inLo))) : null,
  };
}

/** Open-Meteo hourly snowfall (inches) summed from 6pm the night before to 6pm on `day`. */
export function estimatedSnow(hourly, tz, day) {
  const from = wall(tz, addDays(day, -1), 18), to = wall(tz, day, 18);
  const times = hourly?.time || [], snow = hourly?.snowfall || [];
  let sum = 0, n = 0;
  times.forEach((t, i) => {
    const ms = Number(t) * 1000; // timeformat=unixtime; the value is the hour ending then
    if (ms > from && ms <= to && typeof snow[i] === 'number') { sum += snow[i]; n++; }
  });
  return n >= 20 ? Math.round(sum * 10) / 10 : null;
}

const stationCache = new Map(); // point -> { id, name, at }

async function nearestStation(point, get) {
  const hit = stationCache.get(point);
  if (hit && Date.now() - hit.at < 7 * 24 * HOUR) return hit;
  const data = await get(`${NWS}/points/${point}/stations?limit=1`);
  const p = data.features?.[0]?.properties;
  if (!p?.stationIdentifier) throw new Error('No NWS weather station near this point');
  const entry = { id: p.stationIdentifier, name: p.name || p.stationIdentifier, at: Date.now() };
  stationCache.set(point, entry);
  return entry;
}

/**
 * Fills in actuals for finished days that have a saved forecast and no actual yet.
 * Waits until 9am the next morning so the overnight low is in. One town's failure
 * never stops the others.
 */
export async function fillActuals(db, towns, { get = fetchJson, log = console, now = Date.now() } = {}) {
  let filled = 0;
  for (const town of towns) {
    const tz = town.timezone || 'America/Denver';
    const due = db.forecastChecksDue(town.id, localDay(tz, now - 9 * HOUR), addDays(localDay(tz, now), -6));
    for (const row of due) {
      try {
        const point = row.point;
        const station = await nearestStation(point, get);
        const start = new Date(wall(tz, addDays(row.day, -1), 18)).toISOString();
        const end = new Date(wall(tz, row.day, 20)).toISOString();
        const obs = await get(`${NWS}/stations/${station.id}/observations?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}&limit=500`);
        const { hi, lo } = observedHiLo(obs.features, tz, row.day);
        const [lat, lon] = point.split(',');
        let snow = null;
        try {
          const om = await get(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=snowfall&precipitation_unit=inch&timeformat=unixtime&past_days=7&forecast_days=1`);
          snow = estimatedSnow(om.hourly, tz, row.day);
        } catch (e) { log.warn?.(`[${town.id}] forecast check snow: ${e.message}`); }
        if (hi == null && lo == null && snow == null) continue; // try again next hour
        db.saveForecastActual(town.id, row.day, { hi, lo, snow, station: `${station.name} (${station.id})` });
        filled++;
      } catch (e) {
        log.warn?.(`[${town.id}] forecast check ${row.day}: ${e.message}`);
      }
    }
  }
  return filled;
}

/** Signed difference in words: forecast minus actual. */
function bias(avg) {
  const r = Math.round(avg);
  if (Math.abs(avg) < 1) return { word: 'on target', deg: 0 };
  return { word: r > 0 ? 'warm' : 'cool', deg: Math.abs(r) };
}

/**
 * What the weather tile shows: yesterday's forecast vs. actual, the last 30 days'
 * scorecard, and when tracking started. Null when nothing has been saved yet.
 */
export function forecastCheck(db, town, now = Date.now()) {
  const tz = town.timezone || 'America/Denver';
  const today = localDay(tz, now);
  const rows = db.forecastChecks(town.id, addDays(today, -30), addDays(today, 1));
  if (!rows.length) return null;
  const done = rows.filter((r) => r.day < today && (r.obs_hi != null || r.obs_lo != null || r.obs_snow != null));
  const y = done.find((r) => r.day === addDays(today, -1)) || null;
  const pick = (r) => ({
    day: r.day,
    forecast: { hi: r.fc_hi, lo: r.fc_lo, snow: [r.fc_snow_lo, r.fc_snow_hi], short: r.fc_short },
    actual: { hi: r.obs_hi, lo: r.obs_lo, snow: r.obs_snow },
    station: r.obs_station,
  });
  const his = done.filter((r) => r.fc_hi != null && r.obs_hi != null).map((r) => r.fc_hi - r.obs_hi);
  const los = done.filter((r) => r.fc_lo != null && r.obs_lo != null).map((r) => r.fc_lo - r.obs_lo);
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const within = (a) => a.filter((d) => Math.abs(d) <= 3).length;
  const snowRows = done.filter((r) => r.obs_snow != null);
  const fcSnowDays = snowRows.filter((r) => r.fc_snow_hi >= 1).length;
  const realSnowDays = snowRows.filter((r) => r.obs_snow >= 1).length;
  const caught = snowRows.filter((r) => r.fc_snow_hi >= 1 && r.obs_snow >= 1).length;
  return {
    since: rows[0].day,
    yesterday: y ? pick(y) : null,
    recent: done.slice(-7).reverse().map(pick),
    month: {
      days: done.length,
      hi: his.length ? { n: his.length, within3: within(his), ...bias(mean(his)) } : null,
      lo: los.length ? { n: los.length, within3: within(los), ...bias(mean(los)) } : null,
      snow: snowRows.length ? { n: snowRows.length, forecastDays: fcSnowDays, snowDays: realSnowDays, caught,
        forecastTotal: Math.round(snowRows.reduce((s, r) => s + (r.fc_snow_lo + r.fc_snow_hi) / 2, 0) * 10) / 10,
        actualTotal: Math.round(snowRows.reduce((s, r) => s + r.obs_snow, 0) * 10) / 10 } : null,
    },
  };
}

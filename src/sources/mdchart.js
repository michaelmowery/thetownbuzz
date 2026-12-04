// MDOT SHA CHART: Maryland's road events (crashes and other incidents, disabled
// vehicles, congestion, and active lane or road closures) for the Roads tile, the
// feed and the banner.
//
// CHART (Coordinated Highways Action Response Team) publishes its data feeds with
// no key at chart.maryland.gov/DataFeeds/GetDataFeeds. Two statewide JSON lists
// serve every Maryland town: traffic events and active closures. Each event has a
// point (lat/lon) and a plain-text location ("Incident @ I-695 OUTER LOOP AT ...").
// A town keeps the events inside its map box on its own highways; a route whose
// match is ["*"] (for example "Local roads") takes every other event in the box,
// which suits a city where much happens off the numbered highways.
import { fetchJson, sharedJson } from '../http.js';
import { inBbox, geoOf, buildRoadsTile } from './cdot.js';
import { routeLabel, routesNear } from '../cdot-routes.js';
import { routeShapes } from '../route-shapes.js';

const BASE = process.env.MDCHART_URL || 'https://chartexp1.sha.maryland.gov/CHARTExportClientService';
export const MD_EVENTS = `${BASE}/getEventMapDataJSON.do`;
export const MD_CLOSURES = `${BASE}/getActiveClosureMapDataJSON.do`;
const LABEL = 'MDOT SHA CHART';
export const MD_ROADS_META = {
  sourceLabel: LABEL,
  shortName: 'CHART',
  link: 'https://chart.maryland.gov/',
  linkText: 'Live map at MDOT SHA CHART',
};

export const MD_DISCLAIMER =
  'Road information comes from the Maryland Department of Transportation State Highway Administration (MDOT SHA) CHART program. Incidents and closures can change quickly and CHART may not list every incident, closure or condition, so it should not be your only source. Dial 511 in Maryland or visit md511.maryland.gov for current conditions.';

// Event kinds that are not news for drivers: sign and signal notes.
const SKIP = /^(safety message event|action event)\b/i;

const shorten = (s, n) => {
  s = String(s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
const ms = (v) => (Number.isFinite(+v) && +v > 0 ? +v : null);

// CHART writes in capitals; keep road names and directions readable.
const KEEP_UP = /^(I|US|MD|FMT|BHT|BWI|JFX|NB|SB|EB|WB|[NSEW]|NE|NW|SE|SW|II|III|IV|PD|SHA|MTA|HOV|ETL)$/;
export function tidy(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase()
    .replace(/[a-z][a-z'.]*/g, (w) => (KEEP_UP.test(w.toUpperCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .replace(/\b(I|US|MD)[ -](\d)/g, (_, p, d) => `${p}-${d}`);
}

/** "Incident @ MD 140 NORTH/SOUTH AT ROSEWOOD LA" -> { kind: 'Incident', where: 'MD 140 NORTH/SOUTH AT ROSEWOOD LA' } */
export function splitName(e) {
  const text = String(e.description || e.name || '');
  const at = text.indexOf(' @ ');
  return at >= 0 ? { kind: text.slice(0, at).trim(), where: text.slice(at + 3).trim() } : { kind: '', where: text.trim() };
}

/** The highway an event is on ("MD-140", "I-695"), or null for city streets. */
export function chartRoute(e) {
  const { where } = splitName(e);
  return routeLabel(where)?.label || null;
}

/** One CHART event as a GeoJSON-like point, so the shared helpers (box, map, nearby routes) work on it. */
export function chartFeature(e) {
  const lat = Number(e.lat); const lon = Number(e.lon);
  const geometry = Number.isFinite(lat) && Number.isFinite(lon) && (lat || lon) ? { type: 'Point', coordinates: [lon, lat] } : null;
  return { type: 'Feature', id: e.id, geometry, properties: { ...e, routeName: chartRoute(e) || '' } };
}

/** closed / caution / ok for one CHART event or closure. */
export function chartLevel(e) {
  const lanes = String(e.lanesStatus || e.lanesClosed || '');
  // "2/2 Westbound-both Traffic Lanes ... closed": every travel lane one way is shut.
  for (const m of lanes.matchAll(/(\d+)\/(\d+)\s+\w*bound[^,]*Traffic Lane/gi)) if (+m[1] > 0 && +m[1] === +m[2]) return 'closed';
  if (e.closed === true || /all lanes closed|road closed|ramp closed/i.test(lanes)) return 'closed';
  if (/traffic lane/i.test(lanes) && /closed/i.test(lanes)) return 'caution';
  const { kind } = splitName(e);
  if (/^(incident|congestion|weather)/i.test(kind) || e.trafficAlert === true) return 'caution';
  return 'ok';
}

/** The town's route an event belongs to: by highway, else the catch-all ("*") route, else none. */
function routeFor(routes, e) {
  const label = chartRoute(e);
  if (label) for (const r of routes) if (r.label === label || (r.match || []).includes(label)) return r;
  return routes.find((r) => (r.match || []).includes('*')) || null;
}

function headline(e) {
  const { kind, where } = splitName(e);
  const type = String(e.incidentType || '');
  const what = /^incident$/i.test(kind) && type && !/^other$/i.test(type) ? type
    : /closure$/i.test(kind) ? (/^planned/i.test(kind) ? 'Planned closure' : 'Lane closure')
    : kind || 'Road event';
  return `${what} at ${tidy(where)}`;
}

/** Feed items for the town's roads, from CHART's statewide events and active closures. */
export function chartToItems({ events = [], closures = [] }, town, now = Date.now()) {
  const items = [];
  const seen = new Set();
  for (const e of [...events, ...closures]) {
    if (!e || typeof e !== 'object' || !e.id || seen.has(e.id)) continue;
    seen.add(e.id);
    if (SKIP.test(splitName(e).kind)) continue;
    const f = chartFeature(e);
    if (inBbox(f, town.bbox) !== true) continue;
    const route = routeFor(town.cdot.routes, e);
    if (!route) continue;
    const start = ms(e.startDateTime) || ms(e.createTime);
    if (start && start > now + 3 * 86400e3) continue; // only current or imminent
    const level = chartLevel(e);
    const head = headline(e);
    const lanes = String(e.lanesStatus || e.lanesClosed || '').trim();
    const updated = ms(e.lastCachedDataUpdateTime) || ms(e.createTime);
    items.push({
      extId: String(e.id),
      sourceLabel: LABEL,
      category: 'roads',
      title: `${route.label}: ${shorten(head, 140)}`,
      summary: shorten([lanes && `${lanes[0].toUpperCase()}${lanes.slice(1)}.`, e.publicComments, e.vehicles && !/^0 vehicles/i.test(e.vehicles) ? e.vehicles : '']
        .filter(Boolean).join(' '), 600) || null,
      link: MD_ROADS_META.link,
      severity: level === 'closed' ? 2 : level === 'caution' ? 1 : 0,
      publishedAt: Math.min(ms(e.createTime) || start || now, now),
      expiresAt: null, // CHART drops an event from its lists once it is cleared
      _route: route.label,
      _level: level,
      _geo: geoOf(f, town.bbox),
      _at: updated && updated <= now + 600e3 ? updated : null,
    });
  }
  return items;
}

const listOf = (d) => (Array.isArray(d?.data) ? d.data : Array.isArray(d) ? d : null);

async function fetchBoth(get) {
  const [ev, cl] = await Promise.allSettled([get(MD_EVENTS, { timeoutMs: 20000 }), get(MD_CLOSURES, { timeoutMs: 20000 })]);
  const events = ev.status === 'fulfilled' ? listOf(ev.value) : null;
  const closures = cl.status === 'fulfilled' ? listOf(cl.value) : null;
  if (!events && !closures) {
    const why = ev.status === 'rejected' ? ev.reason?.message : 'no event list (feed format changed?)';
    throw new Error(`CHART sent no road events (${why})`);
  }
  return { events: events || [], closures: closures || [], partial: !events || !closures };
}

export function mdchartJobs(town, { get = fetchJson } = {}) {
  const state = { incidents: [], shapes: {}, error: null, okAt: null };
  const tileView = { ...town, cdot: { ...town.cdot, disclaimer: town.cdot.disclaimer || MD_DISCLAIMER }, roadsMeta: MD_ROADS_META };
  return [{
    id: 'mdchart-events',
    everyMin: 5,
    async run(db) {
      try {
        const data = await fetchBoth(get);
        state.incidents = chartToItems(data, town);
        db.syncItems(town.id, 'mdchart-events', state.incidents);
        state.error = null;
        state.okAt = Date.now();
      } catch (e) {
        state.error = e;
        throw e;
      } finally {
        if (state.okAt) state.shapes = await routeShapes(town, db, { get });
        db.setTile(town.id, 'roads', buildRoadsTile(tileView, state));
      }
    },
  }];
}

// ---------- picking a town's highways ----------

async function mdFeatures(town, deps) {
  if (String(town.state || '').toUpperCase() !== 'MD') return { error: 'CHART roads are for Maryland towns.' };
  const lat = Number(town.location?.lat); const lon = Number(town.location?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { error: 'The town needs its map point first.' };
  try {
    const { events, closures } = await fetchBoth(deps.json || sharedJson);
    return { feats: [...events, ...closures].map(chartFeature).filter((f) => f.geometry && f.properties.routeName), point: { lat, lon } };
  } catch (e) {
    return { error: `Couldn't reach CHART (${e.message}).` };
  }
}

const asMd = (r) => ({ ...r, match: [r.label] });

/** Highways CHART currently has events on within radiusKm, closest first: { routes } or { error }. */
export async function nearbyChartRoutes(town, deps = {}, { radiusKm = 40, max = 12 } = {}) {
  const { feats, point, error } = await mdFeatures(town, deps);
  if (error) return { error };
  return { routes: routesNear(feats, point, { radiusKm, max, withKm: true }).map(asMd) };
}

/**
 * A ready-to-save CHART source for a Maryland town, or { error }. CHART lists only
 * roads with something going on, so the nearby highways are a start; a "Local roads"
 * catch-all keeps city-street events too. The admin can type more highways in.
 */
export async function suggestChartSource(town, deps = {}) {
  const { feats, point, error } = await mdFeatures(town, deps);
  if (error) return { error };
  let routes = routesNear(feats, point, { radiusKm: 20, max: 6 }).map(asMd);
  routes.push({ label: 'Local roads', match: ['*'], note: 'Other roads in the area' });
  return {
    source: { adapter: 'mdchart', label: 'Maryland Dept. of Transportation (CHART)', about: `Roads: ${routes.map((r) => r.label).join(', ')}`,
      settings: { routes: JSON.stringify(routes) } },
  };
}

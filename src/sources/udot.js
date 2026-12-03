// UDOT Traffic: Utah's road events (closures, crashes and incidents, lane closures
// and roadwork) for the Roads tile, the feed and the banner.
//
// The UDOT Traffic API (udottraffic.utah.gov/developers/doc) needs a free developer
// key, kept only in the UDOT_API_KEY environment variable (env file on the server).
// It allows 10 calls a minute; the statewide event list is one call, shared by every
// Utah town (sharedJson), every 5 minutes. Each town keeps only its own highways
// inside its map box, like NMRoads.
import { fetchJson, sharedJson } from '../http.js';
import { inBbox, geoOf, buildRoadsTile } from './cdot.js';
import { routeLabel, routesNear } from '../cdot-routes.js';
import { routeShapes } from '../route-shapes.js';

export const UDOT_EVENTS = process.env.UDOT_EVENTS_URL || 'https://www.udottraffic.utah.gov/api/v2/get/event';
const LABEL = 'UDOT Traffic';
export const UDOT_ROADS_META = {
  sourceLabel: LABEL,
  shortName: 'UDOT',
  link: 'https://udottraffic.utah.gov/',
  linkText: 'Live map at UDOT Traffic',
};

export const UDOT_DISCLAIMER =
  'Road information comes from the Utah Department of Transportation (UDOT) Traffic API. Incidents and road conditions can change quickly and UDOT may not list every incident or condition, so it should not be your only source. Dial 511 in Utah for current conditions.';

const shorten = (s, n) => {
  s = String(s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
const unix = (v) => (Number.isFinite(+v) && +v > 0 ? +v * 1000 : null);

/** Google encoded polyline → [[lon, lat], ...] (GeoJSON order). */
export function decodePolyline(str) {
  const out = [];
  let i = 0, lat = 0, lon = 0;
  const s = String(str || '');
  const next = () => {
    let shift = 0, result = 0, b;
    do {
      if (i >= s.length) return null;
      b = s.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < s.length) {
    const dLat = next(); const dLon = next();
    if (dLat == null || dLon == null) break;
    lat += dLat; lon += dLon;
    out.push([lon / 1e5, lat / 1e5]);
  }
  return out;
}

/** One UDOT event as a GeoJSON-like feature, so the CDOT/NMRoads helpers (box, map, nearby routes) work on it. */
export function udotFeature(e) {
  const line = decodePolyline(e.EncodedPolyline);
  const pts = [[e.Longitude, e.Latitude], [e.LongitudeSecondary, e.LatitudeSecondary]]
    .filter(([x, y]) => Number.isFinite(+x) && Number.isFinite(+y) && x !== null && y !== null && !(+x === 0 && +y === 0))
    .map(([x, y]) => [+x, +y]);
  const geometry = line.length > 1 ? { type: 'LineString', coordinates: line }
    : pts.length > 1 ? { type: 'LineString', coordinates: pts }
    : pts.length ? { type: 'Point', coordinates: pts[0] } : null;
  return { type: 'Feature', id: e.ID, geometry, properties: { ...e, routeName: e.RoadwayName } };
}

/** closed / caution / ok for one UDOT event. */
export function udotLevel(e) {
  const type = String(e.EventType || '');
  const text = `${e.EventCategory || ''} ${e.EventSubType || ''} ${e.Description || ''}`;
  if (e.IsFullClosure === true || /^closures?$/i.test(type) || /\broad closed\b|\bclosed to (all )?traffic\b|full closure/i.test(text)) return 'closed';
  if (/accident|incident/i.test(type) || /lane closure|lanes? closed|flagg|one lane|shoulder closed|chain|restriction/i.test(text) || +e.NumberOfAffectedLanes > 0) return 'caution';
  return 'ok';
}

/** The town's route an event belongs to (by highway name, then by key place in its box), or null. */
function routeFor(routes, e, f, town) {
  const labels = String(e.RoadwayName || '').split(/\s*[,/;]\s*/).map((n) => routeLabel(n)?.label).filter(Boolean);
  for (const r of routes) if (labels.includes(r.label)) return r;
  if (!labels.length && routes.length && inBbox(f, town.bbox)) {
    const text = `${e.Description || ''} ${e.Location || ''}`;
    if ((town.cdot.keyPlaces || []).some((k) => k && text.includes(k))) return routes[0];
  }
  return null;
}

/** Feed items for the town's highways, from UDOT's statewide event list. */
export function udotToItems(data, town, now = Date.now()) {
  const items = [];
  for (const e of Array.isArray(data) ? data : []) {
    if (!e || typeof e !== 'object') continue;
    const f = udotFeature(e);
    const route = routeFor(town.cdot.routes, e, f, town);
    if (!route) continue;
    if (inBbox(f, town.bbox) !== true) continue; // the far end of a long highway
    const start = unix(e.StartDate);
    if (start && start > now + 3 * 86400e3) continue; // only current or imminent
    const end = unix(e.PlannedEndDate);
    if (end && end < now) continue;
    const level = udotLevel(e);
    // Long project descriptions: the first block is the headline, the rest the details.
    const desc = String(e.Description || e.EventCategory || e.EventType || 'Road event').replace(/\r/g, '');
    const head = desc.split(/\n-{3,}\n?/)[0].trim() || desc;
    const where = e.Location && !head.includes(e.Location) ? `${e.Location}. ` : '';
    items.push({
      extId: String(e.ID ?? e.SourceId ?? `${route.label}-${head}`.slice(0, 120)),
      sourceLabel: LABEL,
      category: 'roads',
      title: `${route.label}: ${shorten(head, 140)}`,
      summary: shorten(`${where}${desc.length > head.length || head.length > 140 ? desc.replace(/\n-{3,}\n?/g, ' ') : ''}`, 1000) || null,
      link: UDOT_ROADS_META.link,
      severity: level === 'closed' ? 2 : level === 'caution' ? 1 : 0,
      publishedAt: Math.min(unix(e.LastUpdated) || start || now, now),
      expiresAt: end && end < now + 5 * 365 * 86400e3 ? end : null,
      _route: route.label,
      _level: level,
      _geo: geoOf(f, town.bbox),
      _at: unix(e.LastUpdated),
    });
  }
  return items;
}

const eventsUrl = (key) => `${UDOT_EVENTS}?key=${encodeURIComponent(key)}&format=json`;

export function udotJobs(town, { get = fetchJson, apiKey = process.env.UDOT_API_KEY } = {}) {
  const state = { incidents: [], shapes: {}, error: null, okAt: null };
  const tileView = { ...town, cdot: { ...town.cdot, disclaimer: town.cdot.disclaimer || UDOT_DISCLAIMER }, roadsMeta: UDOT_ROADS_META };
  return [{
    id: 'udot-events',
    everyMin: 5,
    async run(db) {
      try {
        if (!apiKey) throw new Error('UDOT_API_KEY is not set');
        const data = await get(eventsUrl(apiKey), { timeoutMs: 20000 });
        if (!Array.isArray(data)) throw new Error('UDOT sent no road events (bad key, or the format changed?)');
        state.incidents = udotToItems(data, town);
        db.syncItems(town.id, 'udot-events', state.incidents);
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

async function udotFeatures(town, deps) {
  if (String(town.state || '').toUpperCase() !== 'UT') return { error: 'UDOT roads are for Utah towns.' };
  const apiKey = deps.udotKey !== undefined ? deps.udotKey : process.env.UDOT_API_KEY;
  if (!apiKey) return { error: 'The server has no UDOT API key (UDOT_API_KEY).' };
  const lat = Number(town.location?.lat); const lon = Number(town.location?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { error: 'The town needs its map point first.' };
  const get = deps.json || sharedJson;
  try {
    const data = await get(eventsUrl(apiKey), { timeoutMs: 20000 });
    return { feats: (Array.isArray(data) ? data : []).map(udotFeature).filter((f) => f.geometry), point: { lat, lon } };
  } catch (e) {
    return { error: `Couldn't reach UDOT Traffic (${e.message}).` };
  }
}

const asUt = (r) => ({ ...r, match: [r.label] });

/** Highways UDOT currently has events on within radiusKm, closest first: { routes } or { error }. */
export async function nearbyUdotRoutes(town, deps = {}, { radiusKm = 50, max = 12 } = {}) {
  const { feats, point, error } = await udotFeatures(town, deps);
  if (error) return { error };
  return { routes: routesNear(feats, point, { radiusKm, max, withKm: true }).map(asUt) };
}

/**
 * A ready-to-save UDOT source for a Utah town, or { error }. Like NMRoads, UDOT
 * lists only highways with something going on, so a quiet day finds fewer routes;
 * the admin can type more in (US-191, SR-128…).
 */
export async function suggestUdotSource(town, deps = {}) {
  const { feats, point, error } = await udotFeatures(town, deps);
  if (error) return { error };
  let routes = routesNear(feats, point, { radiusKm: 25, max: 4 });
  if (!routes.length) routes = routesNear(feats, point, { radiusKm: 60, max: 3 });
  if (!routes.length) return { error: 'UDOT lists no highway events near this map point right now. Add the UDOT source on Feeds and type the highways in.' };
  routes = routes.map(asUt);
  return {
    source: { adapter: 'udot', label: 'Utah Dept. of Transportation (UDOT Traffic)', about: `Roads: ${routes.map((r) => r.label).join(', ')}`,
      settings: { routes: JSON.stringify(routes), keyPlaces: town.name } },
  };
}

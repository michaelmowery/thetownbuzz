// National Park Service: park alerts (closures, dangers, cautions) and news releases
// from the NPS Data API (developer.nps.gov). One source covers several parks, e.g.
// Moab follows Arches (arch) and Canyonlands (cany).
//
// The API needs a free key, kept only in the NPS_API_KEY environment variable
// (env file on the server). It goes in the query string as api_key, which
// http.js redacts from logs, errors and the health page.
import { fetchJson } from '../http.js';

export const NPS_BASE = 'https://developer.nps.gov/api/v1';
const DAY = 86400e3;

/** "2026-11-25 14:03:22.0" (no zone given; read as Mountain Standard Time) → epoch ms. */
export function npsDate(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], (+m[4] || 0) + 7, +m[5] || 0, +m[6] || 0);
}

/** Short park names for headlines: "Arches National Park" → "Arches". */
export function shortName(full) {
  return String(full || '').replace(/\s+(National (Park|Monument|Recreation Area|Historic(al)? (Site|Park)|Preserve|Seashore|Lakeshore|Memorial)|& Preserve|and Preserve)\b.*$/i, '').trim() || null;
}
const nameCache = new Map(); // parkCode → short name, for the life of the process

/** Park codes from the settings: "arch, cany" or ["arch","cany"] → ['arch','cany']. */
export function parkCodes(v) {
  return [...new Set([].concat(v ?? []).flatMap((x) => String(x).split(/[\s,]+/)).map((x) => x.trim().toLowerCase()).filter((x) => /^[a-z]{4}$/.test(x)))];
}

const SEVERITY = { 'park closure': 1, danger: 1, caution: 0, information: 0 };
const clean = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

/**
 * Alerts → feed items. Alerts have no publish date (lastIndexedDate moves when NPS
 * re-indexes), so an alert keeps the time we first saw it; on the very first read
 * the indexed date stands in.
 */
export function alertsToItems(json, cfg, { seen = new Map(), now = Date.now(), names = {} } = {}) {
  return (json?.data || []).filter((a) => a?.title).map((a) => {
    const park = names[a.parkCode] || String(a.parkCode || '').toUpperCase();
    const cat = String(a.category || '').trim();
    const id = String(a.id || `${a.parkCode}-${a.title}`);
    const indexed = npsDate(a.lastIndexedDate);
    return {
      extId: id,
      sourceLabel: cfg.label,
      category: 'alerts',
      title: `${park}: ${clean(a.title)}`,
      summary: [cat && cat !== 'Information' ? cat : null, clean(a.description)].filter(Boolean).join(' · ') || null,
      link: a.url || `https://www.nps.gov/${a.parkCode}/planyourvisit/conditions.htm`,
      severity: SEVERITY[cat.toLowerCase()] ?? 0,
      publishedAt: seen.get(id) ?? Math.min(indexed || now, now),
    };
  });
}

/** News releases from the last `days` days → feed items. */
export function newsToItems(json, cfg, { now = Date.now(), days = 21, names = {} } = {}) {
  return (json?.data || []).filter((n) => n?.title).map((n) => {
    const at = npsDate(n.releaseDate);
    if (!at || at < now - days * DAY) return null;
    const code = n.parkCode || n.relatedParks?.[0]?.parkCode;
    const park = names[code] || '';
    return {
      extId: String(n.id || n.url || n.title),
      sourceLabel: cfg.label,
      category: 'news',
      title: clean(n.title),
      summary: [park, clean(n.abstract)].filter(Boolean).join(' · ') || null,
      link: n.url || null,
      image: n.image?.url || null,
      publishedAt: Math.min(at, now),
    };
  }).filter(Boolean);
}

export function npsJobs(town, cfg, { get = fetchJson, apiKey = process.env.NPS_API_KEY } = {}) {
  const parks = parkCodes(cfg.parks);
  if (!parks.length) return [];
  return [{
    id: cfg.key || 'nps',
    everyMin: cfg.everyMin || 15,
    async run(db) {
      if (!apiKey) throw new Error('NPS_API_KEY is not set');
      const q = `parkCode=${parks.join(',')}&api_key=${encodeURIComponent(apiKey)}`;
      if (parks.some((p) => !nameCache.has(p))) {
        try {
          const info = await get(`${NPS_BASE}/parks?${q}&limit=${parks.length}&fields=fullName`);
          for (const p of info?.data || []) if (p?.parkCode) nameCache.set(p.parkCode, shortName(p.fullName));
        } catch { /* headlines fall back to the park code */ }
      }
      const names = Object.fromEntries(parks.filter((p) => nameCache.get(p)).map((p) => [p, nameCache.get(p)]));
      const alerts = await get(`${NPS_BASE}/alerts?${q}&limit=50`);
      const seen = db.firstSeen ? db.firstSeen(town.id, 'nps-alerts') : new Map();
      db.syncItems(town.id, 'nps-alerts', alertsToItems(alerts, cfg, { seen, names }));
      if (cfg.news !== false) {
        const news = await get(`${NPS_BASE}/newsreleases?${q}&limit=20&sort=-releaseDate`);
        db.syncItems(town.id, 'nps-news', newsToItems(news, cfg, { names }), { deactivateMissing: false });
      }
    },
  }];
}

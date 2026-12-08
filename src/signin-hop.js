// Sharing one sign-in across town domains.
//
// Every *.thetown.buzz town shares one cookie (Domain=thetown.buzz). A town whose main
// address is its own domain (telluride.buzz, and any added later) can't read that cookie,
// so each of those is its own "sign-in home". After signing in (or out) on one home, the
// browser hops through each other home once: /account/hop sets (or clears) the cookie
// there and sends the browser on, ending back on the page it started from.
import { createHash } from 'node:crypto';
import { townUrl } from './brand.js';

const THETOWN = 'thetown.buzz';
const isLocal = (h) => h === 'localhost' || h.endsWith('.localhost') || /^\d+\.\d+\.\d+\.\d+$/.test(h);

/** Which cookie a host shares: 'thetown.buzz' for its subdomains, else the host itself. */
export const homeOf = (host) => {
  const h = String(host || '').toLowerCase().replace(/^www\./, '');
  return h === THETOWN || h.endsWith(`.${THETOWN}`) ? THETOWN : h;
};
const mainHost = (t) => { try { return new URL(townUrl(t)).hostname.toLowerCase(); } catch { return ''; } };

/**
 * The hosts to hop through from `host` (one per other sign-in home), in a stable order.
 * The .thetown.buzz home is reached through the current town's own *.thetown.buzz
 * address when it has one, else through another town's.
 */
export function hopHosts(towns, host, town) {
  const here = homeOf(host);
  if (isLocal(String(host || ''))) return [];
  const homes = new Map();
  const thetownHost = (town?.hostnames || []).find((h) => homeOf(h) === THETOWN && h !== THETOWN && !h.startsWith('www.'))
    || towns.map(mainHost).find((h) => homeOf(h) === THETOWN && h !== THETOWN);
  for (const t of towns) {
    const h = mainHost(t);
    if (!h || isLocal(h)) continue;
    const home = homeOf(h);
    if (home === here || homes.has(home)) continue;
    homes.set(home, home === THETOWN ? thetownHost : h);
  }
  return [...homes.values()].filter(Boolean).sort();
}

/** Every host a hop may visit or return to: the towns' own addresses. */
export function knownHost(towns, host) {
  const h = String(host || '').toLowerCase();
  return towns.some((t) => (t.hostnames || []).map((x) => x.toLowerCase()).includes(h) || mainHost(t) === h);
}

/** Where to end up: the page the hop started from, if it's one of our towns; else null. */
export function safeBack(towns, back) {
  try {
    const u = new URL(String(back || ''));
    if (u.protocol !== 'https:' && !isLocal(u.hostname)) return null;
    return knownHost(towns, u.hostname) ? u.href : null;
  } catch { return null; }
}

/** The address of the next hop. `out` hops sign out; others carry a one-time token. */
export function hopUrl(host, { token = '', out = false, left = [], back = '' }) {
  const q = new URLSearchParams();
  if (out) q.set('out', '1'); else q.set('t', token);
  if (left.length) q.set('left', left.join(','));
  q.set('back', back);
  return `https://${host}/account/hop?${q}`;
}

/** A short fingerprint of every sign-in home, so adding a town domain hops once more. */
export function homesKey(towns) {
  const homes = [...new Set(towns.map(mainHost).filter((h) => h && !isLocal(h)).map(homeOf))].sort().join(',');
  return createHash('sha256').update(homes).digest('base64url').slice(0, 12);
}

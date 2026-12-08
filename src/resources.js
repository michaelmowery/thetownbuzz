// Town resources: the phone numbers, offices and links people look up (emergency
// numbers, the clinic, transit, town hall, utilities). Kept by hand in /admin and
// shown at /resources on every town's site. Civic and essential info first; local
// businesses (food, shops, services, lodging) are their own group further down.
//
// config/resources/<town>.json seeds a town once (meta key resources-imported:<id>);
// after that the database wins, like towns and sources.

/** Shared categories, in page order. Every town uses the same list. */
export const RESOURCE_CATEGORIES = [
  { id: 'emergency', label: 'Emergency' },
  { id: 'medical', label: 'Medical' },
  { id: 'government', label: 'Town & county offices' },
  { id: 'transit', label: 'Transit & parking' },
  { id: 'utilities', label: 'Utilities' },
  { id: 'roads', label: 'Roads & travel' },
  { id: 'outdoors', label: 'Trails & outdoors' },
  { id: 'schools', label: 'Schools & library' },
  // Local businesses: each tab of the home page shows its own categories.
  { id: 'food', label: 'Food & drink', group: 'business', tab: 'eat' },
  { id: 'shops', label: 'Shops', group: 'business', tab: 'shop' },
  { id: 'services', label: 'Local services', group: 'business', tab: 'shop' },
  { id: 'lodging', label: 'Lodging', group: 'business', tab: 'stay' },
];

/** Home page tabs after Live feed. Civic categories (no tab set) are Essentials. */
export const RESOURCE_TABS = [
  { id: 'essentials', label: 'Essentials', search: 'Search essentials', empty: 'Essentials for this town are on the way. In an emergency, call 911.' },
  { id: 'eat', label: 'Food & drink', search: 'Search food & drink', empty: 'Restaurants, cafes and bars are on the way.' },
  { id: 'shop', label: 'Shops', search: 'Search shops and services', empty: 'Shops and local services are on the way.' },
  { id: 'stay', label: 'Lodging', search: 'Search lodging', empty: 'Places to stay are on the way.' },
];
const tabOf = (cat) => RESOURCE_CATEGORIES.find((c) => c.id === cat)?.tab || 'essentials';
export const isBusiness = (cat) => RESOURCE_CATEGORIES.find((c) => c.id === cat)?.group === 'business';
const CAT_IDS = new Set(RESOURCE_CATEGORIES.map((c) => c.id));

// Business tabs (Food & drink, Shops, Lodging) split each category into types, read
// from the listing's tags ("Brewpub · American", "Bakery · Cafe"). Tags are checked
// in order and the first one that names a type wins, then the name; anything left
// over goes to the category's catch-all. A type with `into` and only one listing in a
// town folds into that type, so a town never gets a pill with a single place on it.
// Order here is the page order. Works for every town: nothing here is per town.
export const TYPE_GROUPS = {
  food: {
    fallback: 'restaurants',
    groups: [
      { id: 'restaurants', label: 'Restaurants', re: /\b(restaurants?|american|italian|mexican|tex-mex|latin|thai|sushi|japanese|chinese|asian|indian|french|steak ?house|steaks?|seafood|fine dining|bistro|grill|diner|mediterranean|greek|vietnamese|korean|southwestern|new american|tapas|ramen|noodles?)\b/ },
      { id: 'cafes', label: 'Cafes & bakeries', re: /\b(cafes?|coffee( ?house| shop)?|espresso|bakery|bakeries|bagels?|donuts?|doughnuts?|tea ?(house|room|shop)?|juice( bar)?|smoothies?|crepes?|patisserie)\b/ },
      { id: 'bars', label: 'Bars & breweries', re: /\b(bars?|brew(ery|eries|pub|pubs)|pubs?|saloons?|taverns?|tap ?rooms?|distiller(y|ies)|winer(y|ies)|wine|cocktails?|lounges?|beer|spirits|cidery)\b/ },
      { id: 'pizza', label: 'Pizza', re: /\b(pizzas?|pizzerias?)\b/, into: 'restaurants' },
      { id: 'quick', label: 'Quick bites', re: /\b(deli|delis|sandwich(es)?|subs|food trucks?|burgers?|ice cream|gelato|frozen yogurt|grab[- ]and[- ]go|take ?out|fast food|hot dogs?|bbq|barbecue|tacos?|burritos?)\b/, into: 'restaurants' },
      { id: 'markets', label: 'Markets & groceries', re: /\b(grocer(y|ies)|markets?|supermarkets?|liquor|butcher|natural foods|co-?op|convenience)\b/ },
    ],
  },
  shops: {
    fallback: 'other',
    groups: [
      { id: 'outdoor', label: 'Outdoor & ski', re: /\b(ski|skis|snowboards?|bikes?|bicycles?|cycling|outdoors?|mountaineering|climbing|fly ?shop|fly fishing|fishing|rentals?|gear|sporting goods|sports|tuning)\b/ },
      { id: 'clothing', label: 'Clothing', re: /\b(clothing|apparel|boutiques?|fashion|shoes|footwear|outerwear|vintage|consignment)\b/ },
      { id: 'gifts', label: 'Gifts, art & books', re: /\b(gifts?|galler(y|ies)|art|artists?|jewel(ry|ers?)|books?|bookstores?|souvenirs?|home decor|decor|toys?|crafts?|antiques?|candles?)\b/ },
      { id: 'markets', label: 'Groceries & liquor', re: /\b(grocer(y|ies)|markets?|supermarkets?|liquor|wine shop|pharmac(y|ies)|drug ?store|convenience|hardware)\b/ },
      { id: 'other', label: 'More shops', re: null },
    ],
  },
  lodging: {
    fallback: 'other',
    groups: [
      { id: 'hotels', label: 'Hotels & inns', re: /\b(hotels?|inns?|lodges?|resorts?|motels?|boutique hotel|suites)\b/ },
      { id: 'bnb', label: 'B&Bs', re: /(\bb ?& ?b\b|\bbnb\b|bed (and|&) breakfast)/, into: 'hotels' },
      { id: 'rentals', label: 'Condos & rentals', re: /\b(condos?|condominiums?|vacation rentals?|rentals?|property management|homes?|cabins?|apartments?|townhomes?|chalets?|villas?)\b/ },
      { id: 'camping', label: 'Camping & hostels', re: /\b(camp(ing|grounds?|s|site)?|rv|hostels?|huts?|yurts?|glamping)\b/ },
      { id: 'other', label: 'More places to stay', re: null },
    ],
  },
};

/** The type id for one business listing (see TYPE_GROUPS); null for other categories. */
export function typeOf(r) {
  const T = TYPE_GROUPS[r.category];
  if (!T) return null;
  // Lower case without accents, so "Café" reads as "cafe".
  const plain = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const tags = String(r.tags || '').split(/\s*[·•|,;/]\s*/).map(plain).filter(Boolean);
  for (const text of [...tags, plain(r.name)]) {
    const g = T.groups.find((x) => x.re && x.re.test(text));
    if (g) return g.id;
  }
  return T.fallback;
}

/** Split a category's rows into its types, in page order, folding lone minor types. */
function groupRows(cat, rows) {
  const T = TYPE_GROUPS[cat];
  if (!T) return null;
  const by = new Map(T.groups.map((g) => [g.id, []]));
  for (const r of rows) by.get(typeOf(r)).push(r);
  for (const g of T.groups) {
    if (g.into && by.get(g.id).length === 1) { by.get(g.into).push(...by.get(g.id)); by.set(g.id, []); }
  }
  // Keep the category's own order (sponsors first, then admin order) inside each type.
  const pos = new Map(rows.map((r, i) => [r, i]));
  return T.groups.map((g) => ({ ...g, rows: by.get(g.id).sort((a, b) => pos.get(a) - pos.get(b)) })).filter((g) => g.rows.length);
}

/** Entries not checked for this long are flagged in the admin. */
export const STALE_DAYS = 180;

// tags: a short descriptor shown on the card, e.g. "Mexican · $$" or "Ski rentals".
const LIMITS = { name: 120, phone: 40, phone2: 40, website: 300, address: 200, hours: 200, note: 400, tags: 80 };

/** Clean and validate one resource from the admin form or a seed file. */
export function normalizeResource(r = {}) {
  const out = { id: r.id ? Number(r.id) : undefined };
  for (const [k, n] of Object.entries(LIMITS)) out[k] = String(r[k] ?? '').trim().replace(/\s+/g, ' ').slice(0, n);
  out.category = String(r.category || '').trim();
  out.emergency = !!r.emergency;
  out.hidden = !!r.hidden;
  out.sort = Number.isFinite(Number(r.sort)) ? Number(r.sort) : 0;
  if (!out.name) return { error: 'Give the resource a name.' };
  if (!CAT_IDS.has(out.category)) return { error: 'Pick a category.' };
  for (const k of ['phone', 'phone2']) {
    if (out[k] && telHref(out[k]) === null) return { error: `"${out[k]}" doesn't look like a phone number.` };
  }
  if (out.website) {
    if (!/^https?:\/\//i.test(out.website)) out.website = `https://${out.website}`;
    try { const u = new URL(out.website); if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) throw 0; out.website = u.href; } catch { return { error: 'The website doesn\'t look like a web address.' }; }
  }
  // Emergency entries may be a note only (for example Mountain Rescue: "Call 911 and ask for...").
  const noteOnlyOk = out.note && (out.category === 'emergency' || out.emergency);
  if (!out.phone && !out.website && !out.address && !noteOnlyOk) {
    return { error: out.category === 'emergency' || out.emergency ? 'Add a phone number, website, address, or at least a note (for example "Call 911 and ask for Mountain Rescue").' : 'Add at least a phone number, website or address.' };
  }
  const sp = normalizeSponsor(r, out);
  if (sp.error) return sp;
  Object.assign(out, sp.sponsor);
  return { resource: out };
}

// ---------- Sponsored listings ----------
// A business listing can be sponsored between two dates (inclusive, in the town's time
// zone). While active it shows first in its category with a "Sponsored" label and an
// optional tagline and logo. Only business categories, never the Emergency box. No
// payments here: the admin turns it on by hand. After the end date it quietly goes
// back to a normal listing.
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (d) => DAY_RE.test(d) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`)) && new Date(`${d}T12:00:00Z`).toISOString().startsWith(d);
const NO_SPONSOR = { sponsored: false, sponsorFrom: '', sponsorUntil: '', sponsorTagline: '', sponsorLogo: '' };

function normalizeSponsor(r, out) {
  if (!r.sponsored) return { sponsor: { ...NO_SPONSOR } };
  const s = {
    sponsored: true,
    sponsorFrom: String(r.sponsorFrom || '').trim(),
    sponsorUntil: String(r.sponsorUntil || '').trim(),
    sponsorTagline: String(r.sponsorTagline || '').trim().replace(/\s+/g, ' ').slice(0, 80),
    sponsorLogo: String(r.sponsorLogo || '').trim().slice(0, 300),
  };
  if (!isBusiness(out.category)) return { error: 'Only business listings (food, shops, services, lodging) can be sponsored.' };
  if (out.emergency) return { error: 'A sponsored listing can\'t be in the Emergency box.' };
  if (!validDay(s.sponsorFrom) || !validDay(s.sponsorUntil)) return { error: 'Give the sponsorship a start and end date.' };
  if (s.sponsorUntil < s.sponsorFrom) return { error: 'The sponsorship ends before it starts.' };
  if (s.sponsorLogo) {
    try { const u = new URL(s.sponsorLogo); if (u.protocol !== 'https:') throw 0; s.sponsorLogo = u.href; } catch { return { error: 'The logo must be an https:// image address.' }; }
  }
  return { sponsor: s };
}

/** Today as yyyy-mm-dd in the town's time zone. */
export const townDay = (town, now = Date.now()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: town?.timezone || 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

/** Sponsored and inside its dates today. */
export const sponsorActive = (r, day) => !!(r.sponsored && r.sponsorFrom <= day && day <= r.sponsorUntil && isBusiness(r.category) && !r.emergency);

/** "active", "scheduled", "ended" or "" for the admin. */
export function sponsorState(r, day) {
  if (!r.sponsored) return '';
  if (day < r.sponsorFrom) return 'scheduled';
  if (day > r.sponsorUntil) return 'ended';
  return 'active';
}

/** tel: link for a typed number ("970-728-3844", "911", "1-800-222-1222 ext 4"), or null. */
export function telHref(phone) {
  const m = String(phone).match(/^\s*(\+?[\d\s().-]{3,})(?:\s*(?:x|ext\.?)\s*(\d{1,6}))?\s*$/i);
  if (!m) return null;
  const digits = m[1].replace(/[^\d+]/g, '');
  if (digits.replace('+', '').length < 3) return null;
  return `tel:${digits}${m[2] ? `,${m[2]}` : ''}`;
}

export const mapHref = (address, town) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(/\b[A-Z]{2}\b|\d{5}/.test(address) ? address : `${address}, ${town.name}${town.state ? `, ${town.state}` : ''}`)}`;

/** Seed a town's resources from config/resources/<town>.json, once. */
export function importResources(db, seeds, { log = null } = {}) {
  const done = [];
  for (const seed of seeds) {
    if (!seed?.town || !Array.isArray(seed.resources)) continue;
    const key = `resources-imported:${seed.town}`;
    if (db.getMeta(key)) continue;
    if (!db.listTowns().some((t) => t.id === seed.town)) continue;
    let n = 0;
    seed.resources.forEach((r, i) => {
      const { resource, error } = normalizeResource({ sort: (i + 1) * 10, ...r, id: undefined });
      if (error) { log?.warn?.(`resource seed ${seed.town}/${r.name}: ${error}`); return; }
      db.saveResource(seed.town, { ...resource, checkedAt: seed.checked ? Date.parse(/T/.test(seed.checked) ? seed.checked : `${seed.checked}T12:00:00Z`) || null : null });
      n++;
    });
    db.setMeta(key, Date.now());
    done.push(seed.town);
    log?.info?.(`imported ${n} resources for ${seed.town}`);
  }
  return done;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };

// Heart on a listing (towns.js shows it, saves hearts on the device and puts hearted
// listings first). Not in the Emergency box, which stays as it is.
export const HEART_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 20.3s-7.6-4.6-9.2-9.3C1.7 7.7 3.8 4.5 7.1 4.5c2 0 3.5 1.1 4.9 2.9 1.4-1.8 2.9-2.9 4.9-2.9 3.3 0 5.4 3.2 4.3 6.5-1.6 4.7-9.2 9.3-9.2 9.3z"/></svg>';
const heartButton = (r) => `<button type="button" class="res-heart" data-heart="${esc(r.id)}" aria-pressed="false" aria-label="Save ${esc(r.name)} to favorites" title="Save to favorites" hidden>${HEART_SVG}</button>`;

// Beside a business listing's name: its logo (logos.js keeps a copy on our server),
// or its first letter on one of a few colors, picked from the name so it never changes.
export function logoMark(r, src = r.logo) {
  if (src) {
    const external = /^https?:/i.test(src);
    return `<span class="res-mark"><img src="${esc(src)}" alt="" width="44" height="44" loading="lazy" decoding="async"${external ? ' referrerpolicy="no-referrer"' : ''}></span>`;
  }
  const plain = String(r.name || '').replace(/^(the|la|el|le)\s+/i, '');
  const letter = (plain.match(/[\p{L}\p{N}]/u)?.[0] || '•').toUpperCase();
  let n = 0;
  for (const c of String(r.name || '')) n = (n * 31 + c.codePointAt(0)) >>> 0;
  return `<span class="res-mark res-mark-letter" data-l="${esc(letter)}" data-c="${n % 8}" aria-hidden="true"></span>`;
}

function card(r, town, sponsored = false, heart = true) {
  const li = (cls) => `<li class="${cls}"${heart && r.id != null ? ` data-res="${esc(r.id)}"` : ''}>${heart && r.id != null ? `
          ${heartButton(r)}` : ''}`;
  const tel = (p) => { const h = telHref(p); return h ? `<a class="res-btn res-call" href="${esc(h)}">${esc(p)}</a>` : esc(p); };
  const bits = [];
  if (r.phone) bits.push(tel(r.phone));
  if (r.phone2) bits.push(tel(r.phone2));
  // A paid listing's link is marked sponsored, as search engines ask for paid links.
  if (r.website) bits.push(`<a class="res-btn" href="${esc(r.website)}" target="_blank" rel="${sponsored ? 'sponsored noopener' : 'noopener'}">${esc(host(r.website))}</a>`);
  if (r.address) bits.push(`<a class="res-btn" href="${esc(mapHref(r.address, town))}" target="_blank" rel="noopener">Map</a>`);
  const tags = r.tags ? `<p class="res-tags">${esc(r.tags)}</p>` : '';
  // Business listings (not in the Emergency box) lead with their logo or letter.
  const withMark = heart && isBusiness(r.category);
  const head = (extra = '') => (withMark
    ? `<div class="res-head">${logoMark(r, (sponsored && r.sponsorLogo) || r.logo)}<div class="res-title"><p class="res-name">${esc(r.name)}</p>${extra}${tags}</div></div>`
    : `<p class="res-name">${esc(r.name)}</p>${extra}
          ${tags}`);
  if (sponsored) {
    return `${li('res res-sponsored')}
          <p class="res-sponsor-label">Sponsored</p>
          ${head(r.sponsorTagline ? `<p class="res-tagline">${esc(r.sponsorTagline)}</p>` : '')}
          ${r.note ? `<p class="res-note">${esc(r.note)}</p>` : ''}
          ${r.hours ? `<p class="res-hours"><span aria-hidden="true">🕒</span> ${esc(r.hours)}</p>` : ''}
          ${r.address ? `<p class="res-meta">${esc(r.address)}</p>` : ''}
          <p class="res-actions">${bits.join(' ')}</p>
        </li>`;
  }
  return `${li(withMark ? 'res res-biz' : 'res')}
          ${head()}
          ${r.note ? `<p class="res-note">${esc(r.note)}</p>` : ''}
          ${r.hours ? `<p class="res-hours"><span aria-hidden="true">🕒</span> ${esc(r.hours)}</p>` : ''}
          ${r.address ? `<p class="res-meta">${esc(r.address)}</p>` : ''}
          <p class="res-actions">${bits.join(' ')}</p>
        </li>`;
}

/** The body of /resources: an emergency box, then one collapsible section per category. */
export function renderResources(list, town, now = Date.now(), tab = null) {
  const day = townDay(town, now);
  // With a tab (home page), only that tab's categories; without (the /resources page), all.
  const T = tab ? RESOURCE_TABS.find((t) => t.id === tab) : null;
  const inTab = (cat) => !tab || tabOf(cat) === tab;
  const cats = RESOURCE_CATEGORIES.filter((c) => inTab(c.id));
  const shown = list.filter((r) => !r.hidden && inTab(r.category));
  const withEmergency = !tab || tab === 'essentials';
  if (!shown.length) return `<p class="muted">${esc(T ? T.empty : 'Resources for this town are on the way. In an emergency, call 911.')}</p>`;
  const top = withEmergency ? list.filter((r) => !r.hidden && (r.emergency || r.category === 'emergency')) : [];
  const parts = [];
  if (top.length) {
    // Collapsed like the other sections, but red, with 911 one tap away even when closed.
    parts.push(`<details class="res-cat res-emergency" id="emergency">
      <summary><h2>Emergency</h2><span class="res-count">${top.length}</span><a class="res-btn res-call res-911" href="tel:911">911</a></summary>
      <ul class="res-list">
        ${top.map((r) => card(r, town, false, false)).join('\n        ')}
      </ul>
    </details>`);
  }
  let bizHeading = false;
  const sections = []; // { id, label } of each section shown, for the pills
  for (const c of cats) {
    if (c.id === 'emergency') continue;
    const all = shown.filter((r) => r.category === c.id);
    if (!all.length) continue;
    // Active sponsors first (keeping their admin order), then everyone else.
    const rows = [...all.filter((r) => sponsorActive(r, day)), ...all.filter((r) => !sponsorActive(r, day))];
    if (c.group === 'business' && !bizHeading && !tab) {
      bizHeading = true;
      parts.push(`<h2 class="res-group" id="local-businesses">Local businesses</h2>`);
    }
    // On a business tab each category splits into its types (Restaurants, Cafes &
    // bakeries, ...), one open section and one pill each. A category with only one
    // type keeps its own name and address (#food).
    const groups = tab && tab !== 'essentials' ? groupRows(c.id, rows) : null;
    const split = groups && groups.length > 1;
    if (split) parts.push(`<span class="res-anchor" id="${c.id}"></span>`);
    const secs = split ? groups.map((g) => ({ id: `${c.id}-${g.id}`, label: g.label, rows: g.rows })) : [{ id: c.id, label: c.label, rows }];
    for (const sec of secs) {
      sections.push(sec);
      // Business tabs start open; civic ones collapsed.
      parts.push(`<details class="res-cat" id="${sec.id}"${tab && tab !== 'essentials' ? ' open' : ''}>
      <summary><h2>${esc(sec.label)}</h2><span class="res-count">${sec.rows.length}</span></summary>
      <ul class="res-list">
        ${sec.rows.map((r) => card(r, town, sponsorActive(r, day))).join('\n        ')}
      </ul>
    </details>`);
    }
  }
  // Search box and category sub-tabs. Without JavaScript the sub-tabs are plain jump
  // links and the search box stays hidden (towns.js turns both on).
  const subCats = [...(top.length && cats.some((c) => c.id === 'emergency') ? [{ id: 'emergency', label: 'Emergency' }] : []), ...sections];
  const search = T ? T.search : 'Search resources';
  // Category pills only when there's more than one section to pick from. Favorites
  // (towns.js shows it once this device has hearted something here) is always there.
  const few = subCats.length < 2;
  const subtabs = `
      <nav class="res-subtabs" aria-label="${esc(T ? T.label : 'Resource')} categories"${few ? ' data-few' : ''}>
        <a href="#${tab === 'essentials' || !tab ? 'resources' : tab}" class="res-sub" data-cat="" aria-current="true" hidden>All</a>
        <a href="#favorites" class="res-sub res-fav" data-cat="favorites" hidden>Favorites</a>
        ${few ? '' : subCats.map((c) => `<a href="#${c.id}" class="res-sub" data-cat="${c.id}">${esc(c.label)}</a>`).join('\n        ')}
      </nav>`;
  parts.unshift(`<div class="res-tools">
      <input type="search" class="res-search" placeholder="${esc(search)}" aria-label="${esc(search)}" autocomplete="off" hidden>${subtabs}
    </div>
    <p class="res-empty muted" hidden>Nothing matches. In an emergency, call 911.</p>`);
  const checked = shown.map((r) => r.checkedAt || r.updatedAt).filter(Boolean);
  if (checked.length) {
    const d = new Date(Math.max(...checked));
    parts.push(`<p class="muted small">Last reviewed ${esc(d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: town.timezone || 'America/Denver' }))}.</p>`);
  }
  return parts.join('\n    ');
}

// ---------- CSV (admin export and import) ----------
export const CSV_COLUMNS = ['id', 'town', 'category', 'name', 'phone', 'phone2', 'website', 'address', 'hours', 'note', 'tags', 'emergency', 'hidden', 'checked'];

const csvCell = (v) => {
  const s = String(v ?? '');
  // A leading = + - @ would run as a formula in a spreadsheet; prefix it so it shows as text.
  const safe = /^[=+@\t\r]/.test(s) || (/^-/.test(s) && !/^-?[\d\s().-]+$/.test(s)) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Resources as CSV, one row each, with the town and a yyyy-mm-dd "checked" date. */
export function resourcesToCsv(list) {
  const day = (t) => (t ? new Date(t).toISOString().slice(0, 10) : '');
  const rows = list.map((r) => [r.id, r.townId, r.category, r.name, r.phone, r.phone2, r.website, r.address, r.hours, r.note, r.tags,
    r.emergency ? 'yes' : '', r.hidden ? 'yes' : '', day(r.checkedAt)]);
  return [CSV_COLUMNS, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

const sponsorFields = (r) => ({ sponsored: r.sponsored, sponsorFrom: r.sponsorFrom, sponsorUntil: r.sponsorUntil, sponsorTagline: r.sponsorTagline, sponsorLogo: r.sponsorLogo });

/** Parse CSV text (RFC 4180: quotes, doubled quotes, newlines inside quotes) into rows of strings. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  const s = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

const yes = (v) => /^(y|yes|true|1|x)$/i.test(String(v || '').trim());
const unformula = (v) => String(v ?? '').replace(/^'(?=[=+\-@])/, '');

/**
 * Turn CSV text into a plan: rows to add and rows to update, plus per-row errors.
 * Rows with an id that exists in that town update it; other rows are added.
 * A blank town cell uses defaultTown; forceTown puts every row in that town (a new
 * town's starter list, whatever its town column says). Nothing is written here.
 */
export function planCsvImport(text, { towns, existing, defaultTown = '', onlyTown = '', forceTown = '' }) {
  const rows = parseCsv(text);
  if (!rows.length) return { error: 'The file is empty.' };
  const head = rows[0].map((h) => h.trim().toLowerCase());
  if (!head.includes('name') || !head.includes('category')) return { error: 'The first row must be the column names, including name and category. Export a CSV to see the format.' };
  const townIds = new Set(towns.map((t) => t.id));
  const cats = new Map(RESOURCE_CATEGORIES.flatMap((c) => [[c.id, c.id], [c.label.toLowerCase(), c.id]]));
  const byId = new Map(existing.map((r) => [r.id, r]));
  const adds = [];
  const updates = [];
  const errors = [];
  rows.slice(1).forEach((cells, i) => {
    const line = i + 2;
    const v = Object.fromEntries(head.map((h, j) => [h, unformula(cells[j]).trim()]));
    const town = forceTown || v.town || defaultTown;
    if (forceTown) v.id = ''; // a new town has nothing to update
    if (!townIds.has(town)) { errors.push({ line, name: v.name, error: town ? `No town "${town}".` : 'Add a town column or pick a town.' }); return; }
    if (onlyTown && town !== onlyTown) { errors.push({ line, name: v.name, error: `This row is for "${town}". Switch to that town to import it.` }); return; }
    const id = v.id ? Number(v.id) : null;
    const old = id ? byId.get(id) : null;
    if (id && (!old || old.townId !== town)) { errors.push({ line, name: v.name, error: `No resource ${id} in ${town}. Clear the id to add it as new.` }); return; }
    const category = cats.get(String(v.category || '').toLowerCase()) || v.category;
    const { resource, error } = normalizeResource({
      // Sponsorship isn't in the CSV: an update keeps whatever the entry had.
      ...(old ? sponsorFields(old) : {}),
      ...v, id: id || undefined, category, sort: old?.sort,
      emergency: 'emergency' in v ? yes(v.emergency) : old?.emergency,
      hidden: 'hidden' in v ? yes(v.hidden) : old?.hidden,
    });
    if (error) { errors.push({ line, name: v.name, error }); return; }
    const checkedAt = v.checked ? Date.parse(/T/.test(v.checked) ? v.checked : `${v.checked}T12:00:00Z`) || null : null;
    if (v.checked && !checkedAt) { errors.push({ line, name: v.name, error: `"${v.checked}" isn't a date (use 2026-11-23).` }); return; }
    const item = { town, line, resource: { ...resource, ...(checkedAt ? { checkedAt } : {}) } };
    (old ? updates : adds).push(item);
  });
  return { adds, updates, errors, rows: rows.length - 1 };
}

// Buzz admin: health board, towns, sources. Plain DOM, no framework.
// Every value from the server is set as text (never innerHTML), so source names
// and error messages can't inject markup.

const $ = (sel) => document.querySelector(sel);
const view = $('#view');

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
}

async function api(path, body) {
  const res = await fetch(`/api/admin${path}`, body === undefined ? { credentials: 'same-origin' } : {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (res.status === 401 && path !== '/login') { showLogin(); throw new Error('Sign in first'); }
  if (!res.ok || data.ok === false) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { data });
  return data;
}

const ago = (t) => {
  if (!t) return 'never';
  const m = Math.round((Date.now() - t) / 60e3);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const hr = Math.round(m / 60);
  return hr < 48 ? `${hr} h ago` : `${Math.round(hr / 24)} days ago`;
};
const COLOR_WORD = { green: 'OK', amber: 'Needs a look', red: 'Failing', paused: 'Paused' };
const dot = (c) => h('span', { class: `dot ${c}`, title: COLOR_WORD[c] || c, role: 'img', 'aria-label': COLOR_WORD[c] || c });

let adapters = null;
async function getAdapters() {
  if (!adapters) adapters = (await api('/adapters')).adapters;
  return adapters;
}

// ---------- sign-in ----------
// ME: who is signed in ({ kind: owner|person, role: admin|editor, name, email, towns }).
// Editors only see their towns; the server enforces it, this just hides what they can't use.
let ME = null;
let AI_ON = false; // the server reads Quick add pastes with Claude (ANTHROPIC_API_KEY set)
const isAdmin = () => ME?.role === 'admin';
function showLogin() {
  $('#login').hidden = false;
  $('#setup').hidden = true;
  $('#nav').hidden = true;
  view.replaceChildren();
}
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').textContent = '';
  try {
    await api('/login', { email: e.target.email.value.trim(), password: e.target.password.value });
    e.target.reset();
    $('#login').hidden = true;
    route();
  } catch (err) { $('#login-error').textContent = err.message; }
});
$('#logout').addEventListener('click', async () => { setMe(false); await api('/logout', {}).catch(() => {}); ME = null; showLogin(); });

// Round account button (upper right), like the public site's: initials, then a small menu.
const KEY_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3M15 8l2 2"/></svg>';
function initialsOf(name) {
  const parts = String(name || '').trim().split(/[\s._@-]+/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : (parts[0] || '?')[0]).toUpperCase();
}
function drawMe() {
  const person = ME?.kind === 'person';
  const role = person ? (ME.role === 'admin' ? 'Admin' : 'Editor') : 'Owner';
  const ini = person ? initialsOf(ME.name || ME.email) : '';
  $('#me-initials').innerHTML = person ? '' : KEY_SVG;
  if (person) $('#me-initials').textContent = ini;
  $('#me-avatar').innerHTML = $('#me-initials').innerHTML;
  $('#me-name').textContent = person ? ME.name : 'Main admin password';
  $('#me-sub').textContent = person ? `${ME.email} · ${role}` : 'Owner sign-in';
  $('#me-settings-label').textContent = isAdmin() ? 'Admin settings' : 'My account';
  $('#me-btn').setAttribute('aria-label', person ? `Your account: ${ME.name}, ${role}` : 'Your account: owner');
  $('#me-btn').title = person ? `${ME.name} · ${role}` : 'Owner (main password)';
}
function setMe(open) {
  $('#me-menu').hidden = !open;
  $('#me-btn').setAttribute('aria-expanded', String(open));
  if (open) $('#me-menu [role="menuitem"]')?.focus({ preventScroll: true });
}
$('#me-btn').addEventListener('click', () => setMe($('#me-menu').hidden));
$('#me-menu').addEventListener('click', (e) => { if (e.target.closest('a.me-item')) setMe(false); });
document.addEventListener('click', (e) => { if (!$('#me-menu').hidden && !e.target.closest('.me-wrap')) setMe(false); });
document.addEventListener('keydown', (e) => {
  if ($('#me-menu').hidden) return;
  if (e.key === 'Escape') { setMe(false); $('#me-btn').focus(); return; }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const items = [...document.querySelectorAll('#me-menu [role="menuitem"]')];
    const i = items.indexOf(document.activeElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  }
});

// A setup link (#setup=<token>) from an admin: pick a password, then you're signed in.
async function setupPage(token) {
  $('#login').hidden = true;
  $('#nav').hidden = true;
  view.replaceChildren();
  const box = $('#setup');
  const f = $('#setup-form');
  const err = $('#setup-error');
  box.hidden = false;
  err.textContent = '';
  try {
    const r = await fetch(`/api/admin/setup?token=${encodeURIComponent(token)}`, { credentials: 'same-origin' }).then((x) => x.json());
    if (!r.ok) throw new Error(r.error || 'This setup link did not work.');
    $('#setup-who').textContent = `${r.person.name} (${r.person.email}), ${r.person.role === 'admin' ? 'admin' : 'editor'}. Pick a password for signing in to the admin.`;
    $('#setup-min').textContent = `At least ${r.minLength} characters.`;
    f.password.minLength = r.minLength;
    f.email.value = r.person.email; // lets a password manager save it under the right email
    f.hidden = false;
  } catch (x) {
    $('#setup-who').textContent = '';
    f.hidden = true;
    err.textContent = x.message;
    box.append(err);
    return;
  }
  f.onsubmit = async (e) => {
    e.preventDefault();
    err.textContent = '';
    if (f.password.value !== f.again.value) { err.textContent = "The two passwords don't match."; return; }
    try {
      await api('/setup', { token, password: f.password.value });
      f.reset();
      box.hidden = true;
      history.replaceState(null, '', '/admin#feeds');
      route();
    } catch (x) { err.textContent = x.message; }
  };
}

// ---------- town bar ----------
// Pick a town once at the top (like the public site's town picker); Feeds, Resources
// and Settings tabs underneath are all for that town. The town is remembered here.
const TOWN_KEY = 'buzz-admin-town';
let townsCache = null;
async function adminTowns(fresh = false) {
  if (!townsCache || fresh) townsCache = (await api('/towns')).towns;
  return townsCache;
}
const STATE_NAMES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas',
  KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi',
  MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina',
  SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia',
  WI: 'Wisconsin', WY: 'Wyoming' };
const townLabel = (t) => `${t.name}${t.state ? `, ${t.state}` : ''}`;
async function currentTown(wanted) {
  const towns = await adminTowns();
  const ok = (id) => towns.some((t) => t.id === id);
  const id = ok(wanted) ? wanted : ok(store.get(TOWN_KEY)) ? store.get(TOWN_KEY) : towns[0]?.id || '';
  if (id) store.set(TOWN_KEY, id);
  return id;
}
const TOWN_TABS = [['feeds', 'Feeds', (id) => `#feeds?town=${encodeURIComponent(id)}`],
  ['resources', 'Resources', (id) => `#all-resources?town=${encodeURIComponent(id)}`],
  ['settings', 'Settings', (id) => `#town/${encodeURIComponent(id)}`],
  ['add', '+ Quick add', (id) => `#add/${encodeURIComponent(id)}`]];

function townPicker(towns, current, onPick) {
  // Grouped by state (A-Z, towns A-Z in each), with a search box, like the site's picker.
  const opt = (t) => h('a', {
    href: '#', class: 'town-opt', role: 'menuitem', 'aria-current': t.id === current ? 'page' : null,
    dataset: { q: [t.name, t.state, STATE_NAMES[t.state], ...(t.hostnames || [])].filter(Boolean).join(' ').toLowerCase() },
    onclick: (e) => { e.preventDefault(); setMenu(false); if (t.id !== current) onPick(t.id); },
  }, h('span', { class: 'town-txt' }, h('strong', {}, townLabel(t)),
    h('small', {}, t.id === current ? 'Editing now' : (t.hostnames || [])[0] || '')),
  h('span', { class: `pill ${t.status}` }, t.status));
  const byState = new Map();
  for (const t of [...towns].sort((a, b) => a.name.localeCompare(b.name))) {
    const st = STATE_NAMES[t.state] || t.state || 'Other';
    if (!byState.has(st)) byState.set(st, []);
    byState.get(st).push(t);
  }
  const groups = [...byState].sort(([a], [b]) => (a === 'Other') - (b === 'Other') || a.localeCompare(b))
    .map(([st, list]) => h('div', { class: 'town-group', dataset: { group: '' } }, h('p', { class: 'town-state' }, st), ...list.map(opt)));
  const none = h('p', { class: 'muted small town-none', hidden: true }, 'No towns match.');
  const search = h('input', { type: 'search', class: 'town-search', placeholder: 'Search towns or states', 'aria-label': 'Search towns', autocomplete: 'off',
    oninput: () => {
      const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      let any = false;
      for (const a of menu.querySelectorAll('[data-q]')) { const ok = words.every((w) => a.dataset.q.includes(w)); a.hidden = !ok; any ||= ok; }
      for (const g of groups) g.hidden = !g.querySelector('[data-q]:not([hidden])');
      none.hidden = any;
    },
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); menu.querySelector('[data-q]:not([hidden])')?.click(); } } });
  const menu = h('div', { class: 'town-menu', id: 'town-menu', role: 'menu', hidden: true },
    h('p', { class: 'town-menu-title' }, 'Choose a town'), search,
    h('div', { class: 'town-groups' }, ...groups), none,
    isAdmin() ? h('a', { href: '#towns', class: 'town-all', onclick: () => setMenu(false) }, 'All towns · Add a town') : null);
  const picker = h('button', { type: 'button', class: 'town-picker', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-controls': 'town-menu',
    onclick: () => setMenu(menu.hidden) },
  h('span', {}, townLabel(towns.find((t) => t.id === current) || { name: 'Pick a town' })),
  h('span', { class: 'caret', 'aria-hidden': 'true' }, '▾'));
  function setMenu(open) {
    menu.hidden = !open;
    picker.setAttribute('aria-expanded', String(open));
    if (open) search.focus();
  }
  const close = (e) => {
    if (!document.body.contains(menu)) { document.removeEventListener('click', close); document.removeEventListener('keydown', close); return; }
    if (menu.hidden) return;
    if (e.type === 'keydown' ? e.key === 'Escape' : !menu.contains(e.target) && !picker.contains(e.target)) { setMenu(false); if (e.type === 'keydown') picker.focus(); }
  };
  document.addEventListener('click', close);
  document.addEventListener('keydown', close);
  return h('div', { class: 'town-pick' }, picker, menu);
}

/** The bar above every town page: picker, then the town's tabs. tab = feeds|resources|settings. */
async function townBar(id, tab) {
  const towns = await adminTowns();
  const t = towns.find((x) => x.id === id);
  if (!t) return null;
  return h('div', { class: 'town-bar' },
    h('div', { class: 'town-bar-top' }, townPicker(towns, id, (next) => {
      store.set(TOWN_KEY, next);
      location.hash = (TOWN_TABS.find(([k]) => k === tab) || TOWN_TABS[0])[2](next).slice(1);
    }), h('a', { class: 'small', href: townUrlOf(t), target: '_blank', rel: 'noopener' }, 'View site ↗')),
    h('nav', { class: 'town-tabs', 'aria-label': `${t.name} admin` },
      ...TOWN_TABS.map(([k, label, href]) => h('a', { href: href(id), class: 'town-tab', 'aria-current': k === tab ? 'page' : null }, label))));
}
const townUrlOf = (t) => (t.url || `https://${t.hostnames?.[0] || `${t.id}.thetown.buzz`}`).replace(/\/$/, '');

// ---------- router ----------
let timer = null;
async function route() {
  clearInterval(timer);
  townsCache = null; // names, status and new towns show up right away
  const [path, query = ''] = (location.hash.slice(1) || 'feeds').split('?');
  if (path.startsWith('setup=')) { await setupPage(path.slice(6)); return; }
  const [page, a, b] = path.split('/').map(decodeURIComponent);
  try {
    const meRes = await api('/me');
    ME = meRes.me;
    AI_ON = !!meRes.ai;
    setFeedbackCount(meRes.feedbackNew);
  } catch { return; }
  $('#login').hidden = true;
  $('#setup').hidden = true;
  $('#nav').hidden = false;
  document.querySelectorAll('[data-admin-only]').forEach((n) => { n.hidden = !isAdmin(); });
  $('#nav-settings').textContent = isAdmin() ? 'Admin settings' : 'My account';
  drawMe();
  document.querySelectorAll('[data-nav]').forEach((n) => n.toggleAttribute('aria-current',
    (n.dataset.nav === 'towns' && /^(towns|new-town)$/.test(page)) || (n.dataset.nav === 'admin-settings' && page === 'admin-settings')
    || (n.dataset.nav === 'people' && page === 'people') || (n.dataset.nav === 'feedback' && page === 'feedback') || (n.dataset.nav === 'email' && page === 'email')));
  // Editors: pages for the whole admin send them back to their town.
  if (!isAdmin() && /^(towns|new-town|people|email)$/.test(page)) { location.replace('#feeds'); return; }
  try {
    if (page === 'health') { location.replace(`#feeds${query ? `?${query}` : ''}`); return; } // old bookmarks
    // Town pages: work out the town, draw the page, then put the town bar on top.
    let town = '';
    let tab = '';
    if (page === 'feeds') {
      readFilters(query);
      town = filters.town = await currentTown(new URLSearchParams(query).get('town'));
      tab = 'feeds';
      await healthPage();
      timer = setInterval(() => healthPage(true).catch(() => {}), 30e3);
    } else if (page === 'towns') await townsPage();
    else if (page === 'admin-settings') await (isAdmin() ? adminSettingsPage() : myAccountPage());
    else if (page === 'people') await peoplePage();
    else if (page === 'feedback') await feedbackPage(query);
    else if (page === 'email') await emailPage(query);
    else if (page === 'new-town') await townPage(null);
    else if (page === 'town') { town = a; tab = 'settings'; await townPage(a); }
    else if (page === 'source') { town = a; tab = 'feeds'; await sourcePage(a, b); }
    else if (page === 'new-source') { town = a; tab = 'feeds'; await sourcePage(a, null); }
    else if (page === 'all-resources') {
      readResFilters(query);
      town = resFilters.town = await currentTown(new URLSearchParams(query).get('town'));
      tab = 'resources';
      await allResourcesPage();
    } else if (page === 'resources') { location.replace(`#all-resources?town=${encodeURIComponent(a)}`); return; }
    else if (page === 'resource') { town = a; tab = 'resources'; await resourcePage(a, b); }
    else if (page === 'new-resource') { town = a; tab = 'resources'; await resourcePage(a, null, b); }
    else if (page === 'add') { town = await currentTown(a); tab = 'add'; await quickAddPage(town, b === 'place' ? 'resource' : 'event'); }
    else location.hash = 'feeds';
    if (town) {
      store.set(TOWN_KEY, town);
      const bar = await townBar(town, tab);
      if (bar) view.prepend(bar);
    }
  } catch (err) {
    if (err.message !== 'Sign in first') view.replaceChildren(h('div', { class: 'card' }, h('p', { class: 'error' }, err.message)));
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

// ---------- filters ----------
// Health board filters live in the address (#feeds?town=durango&feed=roads&status=problems)
// so a filtered view can be bookmarked, and the last one is remembered on this device.
const FILTER_KEYS = ['town', 'feed', 'status', 'q'];
const STATUS_FILTERS = [['', 'Any status'], ['problems', 'Failing or needs a look'], ['red', 'Failing'], ['amber', 'Needs a look'], ['green', 'OK'], ['paused', 'Paused']];
const blankFilters = () => ({ town: '', feed: '', status: '', q: '' });
let filters = blankFilters();
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

function readFilters(query) {
  const p = new URLSearchParams(query);
  const fromUrl = FILTER_KEYS.some((k) => p.has(k));
  const saved = store.get('buzz-admin-filters') || {};
  filters = blankFilters();
  for (const k of FILTER_KEYS) filters[k] = String((fromUrl ? p.get(k) : saved[k]) || '');
}

function saveFilters() {
  store.set('buzz-admin-filters', filters);
  const p = new URLSearchParams();
  for (const k of FILTER_KEYS) if (filters[k]) p.set(k, filters[k]);
  const qs = p.toString();
  history.replaceState(null, '', `#feeds${qs ? `?${qs}` : ''}`); // no hashchange, so no re-route
}

function matches(s, f, townName = '') {
  if (f.feed && s.feed !== f.feed) return false;
  if (f.status === 'problems' ? !['red', 'amber'].includes(s.color) : (f.status && s.color !== f.status)) return false;
  if (f.q) {
    const hay = [s.label, s.key, s.adapterName, s.note, s.error, townName].join(' ').toLowerCase();
    if (!f.q.toLowerCase().split(/\s+/).every((w) => hay.includes(w))) return false;
  }
  return true;
}

const isFiltered = (f, withTown) => !!(f.feed || f.status || f.q || (withTown && f.town));

/** A row of selects. towns = [{id,name}] or null to hide the town picker. */
function filterBar(f, { towns, feeds, feedNames }, onChange) {
  const sel = (key, label, options) => h('label', { class: 'filter' }, label,
    h('select', { name: key, onchange: (e) => { f[key] = e.target.value; onChange(); } },
      ...options.map(([v, text]) => h('option', { value: v, selected: f[key] === v }, text))));
  const q = h('input', { type: 'search', name: 'q', value: f.q, placeholder: 'Name, key or error', autocomplete: 'off' });
  q.addEventListener('input', () => { f.q = q.value.trim(); onChange(); });
  const clear = h('button', { type: 'button', class: 'small secondary', onclick: () => {
    Object.assign(f, blankFilters(), towns ? {} : { town: f.town });
    bar.querySelectorAll('select').forEach((x) => { x.value = ''; });
    q.value = '';
    onChange();
  } }, 'Clear');
  const bar = h('div', { class: 'filters card', role: 'search' },
    towns ? sel('town', 'Town', [['', 'All towns'], ...towns.map((t) => [t.id, t.name])]) : null,
    sel('feed', 'Feed', [['', 'All feeds'], ...feeds.map((k) => [k, feedNames[k] || k])]),
    sel('status', 'Status', STATUS_FILTERS),
    h('label', { class: 'filter grow' }, 'Search', q),
    clear);
  return bar;
}

const feedList = (sources, feedNames) => {
  const have = new Set(sources.map((s) => s.feed));
  return [...Object.keys(feedNames).filter((k) => have.has(k)), ...[...have].filter((k) => !(k in feedNames))];
};

// A Colorado (CDOT) or New Mexico (NMRoads) town without roads: one click adds them,
// highways picked from its map point. Other states have no roads feed yet, so their
// Roads tile is simply left off the site.
const ROAD_DOTS = { CO: { adapter: 'cdot', name: 'CDOT' }, NM: { adapter: 'nmroads', name: 'NMRoads' }, UT: { adapter: 'udot', name: 'UDOT' }, MD: { adapter: 'mdchart', name: 'CHART' } };
function roadsCard(t) {
  const dot = ROAD_DOTS[t.state];
  if (!dot) return null;
  if (t.sources.some((s) => s.adapter === dot.adapter)) return null;
  const msg = h('span', { class: 'small', role: 'status' });
  const btn = h('button', { type: 'button', class: 'small', onclick: async () => {
    btn.disabled = true; msg.className = 'small muted'; msg.textContent = `Asking ${dot.name} for the highways near the map point…`;
    try {
      const r = await api('/source/cdot-auto', { town: t.id });
      msg.className = 'small ok-msg'; msg.textContent = `Added: ${r.roads.routes.join(', ')}. Edit the ${dot.name} source to change them.`;
      setTimeout(() => healthPage(), 1500);
    } catch (err) { btn.disabled = false; msg.className = 'small error'; msg.textContent = err.message; }
  } }, `Add ${dot.name} roads`);
  return h('div', { class: 'card' }, h('div', { class: 'row spread' },
    h('span', {}, h('strong', {}, `${t.name} has no roads yet. `), h('span', { class: 'muted small' }, 'The Roads tile stays hidden until it does.')), btn), msg);
}

// Feeds tab (and the page after Create town), "Find feeds with AI": a research prompt
// built from the town (name, state, map point, the sources it already has). Paste the
// JSON answer, preview with checkboxes, then add the ticked ones. Confirmed RSS and iCal
// feeds start running; anything else is added paused to check.
function feedsPrompt(t) {
  const place = `${t.name}${t.state ? `, ${t.state}` : ''}`;
  const point = t.location ? ` (map point ${(+t.location.lat).toFixed(4)}, ${(+t.location.lon).toFixed(4)})` : '';
  const have = t.sources.map((x) => `- ${x.label} (${x.adapter})${[].concat(x.settings?.url || [])[0] ? `: ${[].concat(x.settings.url)[0]}` : ''}`).join('\n') || '- none yet';
  return `I run ${String(t.url || '').replace(/^https?:\/\//, '') || 'a local info site'}, a real-time local information site for ${place}${point}. It shows a live feed of posts from official and trusted local sources. Find more sources for it with web search.

It already has these sources, so don't suggest them again:
${have}

Look for sources that publish timely local information for ${place} and the area around it:
- news: the local newspaper, radio or TV station, and the town or city news page
- government: the town or city, the county, and tribal or regional government if there is one (news, meeting notices, public notices)
- events: community calendars, the library, the chamber or visitor center, arts and recreation (iCal feeds if they have them)
- schools: the school district and local colleges (news, closures, calendars)
- utilities: electric, gas, water and trash providers (outage and service notices)
- emergency: county emergency management, sheriff, police and fire, the hospital, and public health (alerts and notices)

Skip weather and roads (the site already gets them from the National Weather Service and the state DOT), and skip social media accounts.

Answer with ONLY one JSON code block (\`\`\`json ... \`\`\`) in exactly this shape:

{
"suggestedSources": [
  { "label": "Who publishes it", "type": "rss | ical | other", "kind": "news | town | events | alerts", "hasEvents": false, "url": "https://...", "why": "what it would add (county alerts, school closures, events)" }
]
}

Rules:
- kind sets where its posts sort in the live feed: "news" for newspapers, radio and blogs (sorted by post date); "town" for town, county, school and utility news; "events" for calendars and event listings (sorted by when the event happens); "alerts" only for official emergency notices (sheriff, emergency management, public health, utility outages).
- hasEvents: true for a news feed that also posts event listings with dates in them.
- type "rss" is an RSS or Atom feed address and "ical" is an iCal (.ics or webcal) calendar address. Use them only for feed addresses you actually found and opened. Use "other" for a useful page that has no feed.
- Only include URLs you actually found. Never guess a feed address.
- Say in "why" if a feed needs checking (old posts, not sure it updates).
- Up to 25 sources, most useful first.`;
}

function aiFeedsCard(townId, { title = 'Find feeds with AI', onAdded = () => healthPage(true) } = {}) {
  let t = null;
  const load = () => api('/towns').then((r) => { t = r.towns.find((x) => x.id === townId) || null; card.refresh(); }).catch(() => {});
  const SKIP_DONE = /^Already added/;
  async function preview(text, out, clear) {
    let j;
    try { j = parseAiJson(text, true); } catch { throw new Error(BAD_JSON); }
    const suggested = Array.isArray(j) ? j : j.suggestedSources;
    const plan = await api('/source/from-claude', { town: townId, suggestedSources: suggested });
    const checks = plan.sources.map((x) => h('input', { type: 'checkbox', value: x.index, checked: true, 'aria-label': `Add ${x.label}` }));
    const addBtn = h('button', { type: 'button' }, 'Add ticked sources');
    const msg = h('span', { class: 'small', role: 'status' });
    const sync = () => { const n = checks.filter((c) => c.checked).length; addBtn.disabled = !n; addBtn.textContent = n ? `Add ${n} source${n === 1 ? '' : 's'}` : 'Add ticked sources'; };
    checks.forEach((c) => c.addEventListener('change', sync));
    addBtn.addEventListener('click', async () => {
      addBtn.disabled = true; msg.className = 'small muted'; msg.textContent = 'Adding…';
      try {
        const r = await api('/source/from-claude', { town: townId, suggestedSources: suggested, pick: checks.filter((c) => c.checked).map((c) => +c.value) });
        const on = r.added.filter((x) => x.enabled).length;
        out.replaceChildren(h('p', { class: 'ok-msg' }, `Added ${r.added.length} source${r.added.length === 1 ? '' : 's'}: ${on} running, ${r.added.length - on} paused to check. They're on the Feeds tab.`));
        clear();
        load(); // the next prompt lists them as already added
        onAdded(r);
      } catch (e) { addBtn.disabled = false; msg.className = 'small error'; msg.textContent = e.message; }
    });
    sync();
    const skipped = plan.skipped.filter((x) => x.url || !SKIP_DONE.test(x.reason));
    out.replaceChildren(...[
      plan.sources.length
        ? h('ul', { class: 'ai-feeds' }, ...plan.sources.map((x, i) => h('li', {},
          h('label', { class: 'check' }, checks[i],
            h('span', {}, h('strong', {}, x.label), ' ', h('span', { class: `pill ${x.enabled ? 'on' : 'off'}` }, x.enabled ? `${x.adapter.toUpperCase()}, runs now` : 'Paused to check'))),
          h('div', { class: 'muted small' }, x.url ? h('a', { href: x.url, target: '_blank', rel: 'noopener noreferrer' }, x.url) : null),
          x.about ? h('div', { class: 'muted small' }, x.about) : null)))
        : h('p', { class: 'muted' }, 'Nothing new to add from that answer.'),
      skipped.length ? h('details', {}, h('summary', {}, `Not added (${skipped.length})`),
        h('ul', {}, ...skipped.map((x) => h('li', { class: 'small' }, h('strong', {}, x.label), x.url ? ` (${x.url})` : '', `: ${x.reason}`)))) : null,
      plan.sources.length ? h('div', { class: 'row form-actions' }, addBtn, msg) : null,
    ].filter(Boolean));
  }
  const card = aiCard({
    title,
    blurb: 'Looks for news, government, events, schools, utilities and emergency feeds it doesn\'t have yet. Confirmed RSS and iCal feeds start running; the rest are added paused so you can check them.',
    prompt: () => (t ? feedsPrompt(t) : ''), notReady: 'Still loading the town. Try again in a second.',
    action: 'Preview', onAnswer: preview,
  });
  load();
  return card;
}

// ---------- health board ----------
let healthData = null;
async function healthPage(refresh = false) {
  healthData = await api('/health');
  if (!refresh || !$('#health-results')) {
    const all = healthData.towns.filter((t) => !filters.town || t.id === filters.town).flatMap((t) => t.sources);
    const towns = healthData.towns.map((t) => ({ id: t.id, name: `${t.name}${t.state ? `, ${t.state}` : ''}` }));
    if (filters.town && !towns.some((t) => t.id === filters.town)) filters.town = '';
    view.replaceChildren(
      h('div', { class: 'row spread' }, h('h2', {}, 'Feeds'), h('span', {}, filters.town ? h('a', { class: 'button small', href: `#add/${filters.town}` }, '+ Add an event') : null, ' ', filters.town ? h('a', { class: 'button small secondary', href: `#new-source/${filters.town}` }, 'Add a source') : null, ' ', h('span', { class: 'muted small', id: 'health-updated' }))),
      filterBar(filters, { towns: null, feeds: feedList(all, healthData.feeds || {}), feedNames: healthData.feeds || {} }, () => { saveFilters(); renderHealth(); }),
      h('div', { id: 'health-results' }),
      filters.town ? aiFeedsCard(filters.town) : '',
    );
  }
  $('#health-updated').textContent = `Updated ${new Date().toLocaleTimeString()}, refreshes every 30 s`;
  renderHealth();
}

function renderHealth() {
  const box = $('#health-results');
  if (!box || !healthData) return;
  const towns = healthData.towns
    .filter((t) => !filters.town || t.id === filters.town)
    .map((t) => ({ ...t, shown: t.sources.filter((s) => matches(s, filters, t.name)) }));
  const total = towns.reduce((n, t) => n + t.sources.length, 0);
  const shown = towns.flatMap((t) => t.shown);
  const count = (c) => shown.filter((s) => s.color === c).length;
  const filtered = isFiltered(filters, false);
  const visible = filtered ? towns.filter((t) => t.shown.length || (filters.town && !filters.feed && !filters.status && !filters.q)) : towns;
  box.replaceChildren(...[
    h('p', { class: 'summary' },
      ...['green', 'amber', 'red', 'paused'].map((c) => h('span', {}, dot(c), `${count(c)} ${COLOR_WORD[c].toLowerCase()}`)),
      filtered ? h('span', { class: 'muted' }, `Showing ${shown.length} of ${total} sources`) : null),
    h('p', { class: 'muted small' }, 'Red means a source has failed for over an hour. Amber means failing for under an hour, overdue, or waiting for its first run.'),
    ...visible.map((t) => roadsCard(t)),
    ...visible.map((t) => h('div', { class: 'card' },
      t.shown.length ? sourceTable(t, t.shown) : h('p', { class: 'muted' }, t.sources.length ? 'No sources match the filters.' : 'No sources yet. Add a source above.'))),
    visible.length ? null : h('div', { class: 'card' }, h('p', { class: 'muted' }, 'No sources match the filters.')),
  ].filter(Boolean));
}

// Short names for a source's kind (adapters.js kindOf) in the Feeds table.
const KIND_NAMES = { news: 'News', town: 'Town news', events: 'Events', alerts: 'Alerts', weather: 'Weather', roads: 'Roads', lifts: 'Snow' };

/** First guess at a new feed's kind from its name and address; the same rules as claude-town.js. */
function guessKind(label, url) {
  const text = `${label || ''} ${url || ''}`;
  if (/\b(alert|emergenc|sheriff|911|evacuat|warning|oem)/i.test(text) || /nixle|everbridge|codered/i.test(url || '')) return 'alerts';
  if (/(event|calendar|festival|concert|\.ics\b|tribe_events|\/events?\b)/i.test(text)) return 'events';
  if (/\b(city|town|county|village|government|council|utilit|transit|bus)\b/i.test(label || '')) return 'town';
  return 'news';
}

function sourceTable(town, rows, compact = false) {
  return h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Source'), h('th', { class: 'hide-sm' }, 'Type'), h('th', {}, 'Last success'), h('th', { class: 'hide-sm' }, 'Posts'), h('th', {}, 'Status'), h('th', {}, ''))),
    h('tbody', {}, ...rows.map((s) => h('tr', {},
      h('td', {}, dot(s.color)),
      h('td', {}, h('a', { href: `#source/${town.id}/${s.key}` }, s.label), ' ', h('span', { class: `pill kind kind-${s.kind}`, title: 'Kind: sets where its posts sort in the feed' }, KIND_NAMES[s.kind] || s.kind), h('div', { class: 'muted small' }, s.key)),
      h('td', { class: 'hide-sm small' }, s.adapterName, h('div', { class: 'muted' }, `every ${s.everyMin} min`)),
      h('td', { class: 'small' }, ago(s.lastOk)),
      h('td', { class: 'hide-sm small' }, s.items ?? ''),
      s.error ? h('td', { class: 'err' }, `${s.note}: ${s.error}`) : h('td', { class: 'small' }, s.note),
      h('td', { class: 'actions' },
        s.enabled ? h('button', { class: 'small secondary', onclick: (e) => act(e, '/source/run', { town: town.id, key: s.key }, 'Running') }, 'Retry') : null,
        h('button', { class: 'small secondary', onclick: (e) => act(e, '/source/toggle', { town: town.id, key: s.key, enabled: !s.enabled }) }, s.enabled ? 'Pause' : 'Resume'),
        compact ? null : h('a', { class: 'button small secondary', href: `#source/${town.id}/${s.key}` }, 'Edit')),
    )))));
}

async function act(e, path, body, busyText) {
  const btn = e.currentTarget;
  btn.disabled = true;
  if (busyText) btn.textContent = busyText;
  try {
    await api(path, body);
    setTimeout(route, busyText ? 4000 : 0); // a retry needs a moment to finish
  } catch (err) { alertBox(err.message); btn.disabled = false; }
}

function alertBox(msg) {
  const el = h('div', { class: 'card error', role: 'alert' }, msg);
  view.prepend(el);
  setTimeout(() => el.remove(), 8000);
}

// ---------- towns ----------
// Header message fields (text, style, last day), used by a town's Settings and the All towns page.
const NOTICE_LEVELS = [['info', 'Note (blue dot)'], ['warn', 'Heads up (amber dot)'], ['urgent', 'Alert (red)']];
function noticeFields(n, help) {
  return h('div', {},
    h('p', { class: 'muted small' }, help),
    field('Message', h('input', { name: 'noticeText', maxlength: 280, value: n?.text || '', placeholder: 'Blank for none. Like: Town Hall is closed Friday for the holiday.' })),
    h('div', { class: 'grid2' },
      field('Style', h('select', { name: 'noticeLevel' }, ...NOTICE_LEVELS.map(([v, l]) => h('option', { value: v, selected: (n?.level || 'info') === v }, l)))),
      field('Last day shown', h('input', { name: 'noticeUntil', type: 'date', value: n?.until || '' }), 'Optional. Blank keeps it up until you clear it.')));
}

function allTownsNotice(n) {
  const msg = h('span', { class: 'ok-msg small', role: 'status' });
  const f = h('form', {}, noticeFields(n, 'Shown on every town\'s pages, at the top beside the town picker, ahead of each town\'s own message.'),
    h('div', { class: 'row' }, h('button', { type: 'submit' }, 'Save message'), msg));
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    msg.textContent = '';
    try {
      const r = await api('/notice', { text: v.noticeText, level: v.noticeLevel, until: v.noticeUntil });
      msg.textContent = r.notice ? 'Saved. It shows on every town now.' : 'Cleared.';
    } catch (err) { msg.textContent = err.message; }
  });
  return h('div', { class: 'card' }, h('h2', {}, 'Message for every town'), f);
}

async function townsPage() {
  const [{ towns }, { towns: health }, { notice }] = await Promise.all([api('/towns'), api('/health'), api('/notice')]);
  const color = Object.fromEntries(health.map((t) => [t.id, t.color]));
  view.replaceChildren(
    h('div', { class: 'row spread' }, h('h1', {}, 'Towns'), h('a', { class: 'button', href: '#new-town' }, 'Add a town')),
    h('div', { class: 'card' }, h('ul', { class: 'towns-list' }, ...towns.map((t) => h('li', {},
      dot(color[t.id] || 'amber'),
      h('span', { class: 'grow' }, h('a', { href: `#town/${t.id}` }, h('strong', {}, `${t.name}${t.state ? `, ${t.state}` : ''}`)),
        h('div', { class: 'muted small' }, `${t.sources.length} sources · ${(t.hostnames || [])[0] || ''}`)),
      h('span', { class: `pill ${t.status}` }, t.status))))),
    allTownsNotice(notice),
  );
}

// ---------- admin settings ----------
// Settings for the whole admin and server, not one town: the admin password, signing
// out other devices, and a read-only look at the server's .env settings.
async function adminSettingsPage() {
  const { password: pw, groups, size } = await api('/server-settings');
  const day = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const status = () => (pw.source === 'admin'
    ? `Set here on ${day(pw.changedAt)}. It replaces ADMIN_PASSWORD in the server's .env.`
    : "Comes from ADMIN_PASSWORD in the server's .env.");
  const statusLine = h('p', { class: 'muted small' }, status());

  const msg = h('p', { class: 'ok-msg small', role: 'status' });
  const err = h('p', { class: 'error', role: 'alert' });
  const pwInput = (name, auto) => h('input', { type: 'password', name, autocomplete: auto, required: true });
  const f = h('form', { id: 'password-form' },
    field('Current password', pwInput('current', 'current-password')),
    h('div', { class: 'grid2' },
      field('New password', pwInput('next', 'new-password'), `At least ${pw.minLength} characters.`),
      field('New password again', pwInput('again', 'new-password'))),
    h('div', { class: 'row' }, h('button', { type: 'submit' }, 'Change password')),
    err, msg);
  f.next.minLength = pw.minLength;
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = ''; msg.textContent = '';
    if (f.next.value !== f.again.value) { err.textContent = "The two new passwords don't match."; return; }
    const btn = f.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      Object.assign(pw, await api('/password', { current: f.current.value, next: f.next.value }));
      f.reset();
      statusLine.textContent = status();
      useEnv.hidden = pw.source !== 'admin';
      msg.textContent = 'Password changed. Every other device is signed out; this one stays signed in.';
    } catch (x) { err.textContent = x.message; }
    btn.disabled = false;
  });

  // Back to the .env password (needs the current password, typed in the field above).
  const useEnv = h('div', { hidden: pw.source !== 'admin' },
    h('p', { class: 'muted small' }, "Or go back to the password in the server's .env file. Type your current password above first."),
    h('button', { type: 'button', class: 'secondary small', onclick: async () => {
      err.textContent = ''; msg.textContent = '';
      if (!f.current.value) { err.textContent = 'Type your current password first.'; f.current.focus(); return; }
      try {
        Object.assign(pw, await api('/password/use-env', { current: f.current.value }));
        f.reset();
        statusLine.textContent = status();
        useEnv.hidden = true;
        msg.textContent = "The admin uses the .env password again. Every other device is signed out.";
      } catch (x) { err.textContent = x.message; }
    } }, 'Use the .env password'));

  const othersMsg = h('span', { class: 'ok-msg small', role: 'status' });
  const others = h('div', { class: 'card' }, h('h2', {}, 'Signed-in devices'),
    h('p', { class: 'muted small' }, 'A sign-in lasts 14 days on each device. If you signed in on a computer or phone that is not yours, sign it out here.'),
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'secondary', onclick: async (e) => {
      e.target.disabled = true;
      try { await api('/sign-out-others', {}); othersMsg.textContent = 'Done. Only this device is signed in now.'; } catch (x) { othersMsg.textContent = x.message; }
      e.target.disabled = false;
    } }, 'Sign out every other device'), othersMsg));

  const value = (it) => {
    if (it.secret) return it.set ? h('span', {}, 'Set ', h('span', { class: 'muted' }, '(hidden)')) : h('span', { class: 'warn-text' }, 'Not set');
    if (!it.set) return h('span', { class: 'muted' }, 'Not set');
    return h('span', {}, it.name ? h('code', { class: 'setting-value' }, it.value) : it.value, it.isDefault ? h('span', { class: 'muted small' }, ' (default)') : null);
  };
  const groupCard = (g) => h('div', { class: 'card' }, h('h2', {}, g.title),
    h('dl', { class: 'settings-list' }, ...g.items.flatMap((it) => [
      h('dt', {}, it.label, it.name ? h('span', { class: 'muted small setting-name' }, it.name) : null),
      h('dd', {}, value(it), it.note ? h('span', { class: 'help' }, it.note) : null)])));

  view.replaceChildren(...[
    h('h1', {}, 'Admin settings'),
    h('p', { class: 'muted' }, 'For the whole admin and server. Each town has its own Settings tab for its name, logo and header message.'),
    ME.kind === 'person' ? myPasswordCard() : null,
    pw.canChange ? h('div', { class: 'card' }, h('h2', {}, 'Admin password'), statusLine, f, useEnv)
      : h('div', { class: 'card' }, h('h2', {}, 'Main admin password'), statusLine,
        h('p', { class: 'muted small' }, 'Only someone signed in with the main admin password can change it. It stays the way back in if email sign-ins ever fail.')),
    others,
    size ? siteSizeCard(size) : null,
    h('h2', { class: 'section-title' }, 'Server settings'),
    h('p', { class: 'muted small' }, "These come from the .env file on the server, so they only change there. Secret values are never shown. After you edit .env, run: ",
      h('code', {}, 'cd /opt/telluride-buzz && docker compose up -d --force-recreate')),
    ...groups.map(groupCard),
  ].filter(Boolean));
}

// Site size: how big the database, files and code are, and how full the server disk is.
const bytes = (n) => {
  if (n == null) return '';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
};
const num = (n) => Number(n || 0).toLocaleString();
function siteSizeCard(z) {
  const t = z.totals;
  const row = (label, value, note) => [h('dt', {}, label), h('dd', {}, value, note ? h('span', { class: 'help' }, note) : null)];
  const disk = z.disk;
  const usedPct = disk ? Math.round((disk.usedBytes / (disk.usedBytes + disk.freeBytes)) * 100) : 0; // same as df's Use%
  const fill = h('span');
  fill.style.width = `${Math.min(100, usedPct)}%`; // set through the DOM: the CSP blocks style attributes
  const diskValue = disk ? h('span', {},
    `${bytes(disk.freeBytes)} free of ${bytes(disk.totalBytes)} (${usedPct}% used)`,
    h('span', { class: `disk-meter${usedPct >= 90 ? ' full' : usedPct >= 80 ? ' high' : ''}`, role: 'img', 'aria-label': `${usedPct}% used` },
      fill)) : h('span', { class: 'muted' }, 'Not available');
  const filesNote0 = [z.files.backups.count ? `${z.files.backups.count} nightly backup${z.files.backups.count === 1 ? '' : 's'}` : 'no backups yet',
    z.files.samples.count ? `${bytes(z.files.samples.bytes)} of road-feed samples` : ''].filter(Boolean).join(', ');
  const filesNote = filesNote0.charAt(0).toUpperCase() + filesNote0.slice(1);
  const list = h('dl', { class: 'settings-list' },
    ...row('Database', z.demo ? 'In memory (demo)' : bytes(z.database.bytes + (z.database.walBytes || 0)),
      z.demo ? '' : `buzz.db ${bytes(z.database.bytes)}${z.database.walBytes ? ` + write log ${bytes(z.database.walBytes)}` : ''}.${z.database.freeBytes > 1024 * 1024 ? ` ${bytes(z.database.freeBytes)} of it is empty space from deleted rows.` : ''}`),
    ...row('In the database', `${num(t.towns)} towns (${num(t.townsLive)} live), ${num(t.sources)} sources (${num(t.sourcesOn)} on), ${num(t.resources)} resources, ${num(t.items)} feed items`,
      `${num(t.itemsActive)} feed items are showing now; older ones are cleared after 30 days. ${num(t.pushSubscribers)} push sign-ups.`),
    ...row('Backups and other files', z.demo ? 'None (demo)' : bytes(z.files.backups.bytes + z.files.samples.bytes + z.files.otherBytes), z.demo ? '' : `${filesNote}. Nobody uploads files, so nothing else grows here.`),
    ...(z.demo ? [] : row('Data folder in all', bytes(z.files.dataFolderBytes), '/opt/telluride-buzz/data on the server: the database, backups and keys.')),
    ...row('Site code and pages', bytes(z.app.bytes), `${num(z.app.files)} files, ${bytes(z.app.publicBytes)} of them pages, scripts and icons sent to browsers. Changes only on a deploy.`),
    ...row('Server disk', diskValue, 'The whole Hetzner disk, shared with the other sites on it.'));
  const towns = z.towns.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'size-table' },
    h('thead', {}, h('tr', {}, ...['Town', 'Sources', 'Resources', 'Feed items'].map((x) => h('th', {}, x)))),
    h('tbody', {}, ...z.towns.map((x) => h('tr', {},
      h('td', {}, x.name, x.status === 'live' ? null : h('span', { class: 'muted small' }, ' (draft)')),
      h('td', {}, `${num(x.sources)}`, x.sourcesOn < x.sources ? h('span', { class: 'muted small' }, ` (${num(x.sourcesOn)} on)`) : null),
      h('td', {}, num(x.resources)),
      h('td', {}, num(x.items), h('span', { class: 'muted small' }, ` (${num(x.itemsActive)} showing)`))))))) : null;
  return h('div', { class: 'card', id: 'site-size' }, h('h2', {}, 'Site size'), list,
    towns ? h('h3', { class: 'size-sub' }, 'By town') : null, towns);
}

const field = (label, input, help) => h('label', {}, label, help ? h('span', { class: 'help' }, help) : null, input);

async function townPage(id) {
  const { towns } = await api('/towns');
  const t = id ? towns.find((x) => x.id === id) : null;
  if (id && !t) throw new Error(`No town "${id}"`);
  const hd = id ? await api('/health') : null;
  if (hd) feedNamesCache = hd.feeds || {};
  const health = hd ? hd.towns.find((x) => x.id === id) : null;
  const b = t?.brand || {};
  let lookupRun = null; // Add a town only: the map lookup, rerun on Create town when the point is empty
  const f = h('form', { id: 'town-form' },
    h('div', { class: 'grid2' },
      field('Town name', h('input', { name: 'name', required: true, value: t?.name || '', placeholder: 'Town name' })),
      field('State', h('input', { name: 'state', required: true, value: t?.state || '', placeholder: 'CO', maxlength: 2, pattern: '[A-Za-z]{2}' })),
      field('Address name', h('input', { name: 'id', required: true, value: t?.id || '', placeholder: 'townname', pattern: '[a-z][a-z0-9\\-]{1,39}', readonly: !!t }),
        t ? 'Fixed once the town exists.' : 'Becomes [address name].thetown.buzz. Lowercase letters, numbers, dashes.'),
      field('Site name', h('input', { name: 'siteName', value: b.siteName || '', placeholder: '[Town] Buzz' }), 'Used in sentences and the browser tab.'),
      field('Latitude', h('input', { name: 'lat', required: true, inputmode: 'decimal', value: t?.location?.lat ?? '', placeholder: 'Filled by Look up' })),
      field('Longitude', h('input', { name: 'lon', required: true, inputmode: 'decimal', value: t?.location?.lon ?? '', placeholder: 'Filled by Look up' })),
      field('Time zone', h('input', { name: 'timezone', value: t?.timezone || 'America/Denver', list: 'zones' })),
      field('Logo', h('select', { name: 'logo' },
        ...[['thetown', 'thetown.buzz style (town name + "thetown" circle)'],
          ['rock', 'thetown.buzz style, red rock circle'],
          ['ridge', 'thetown.buzz style, mountain ridge in the circle'],
          ['rail', 'thetown.buzz style, railroad under the town name'],
          ['own', 'Own domain style (we own [town].buzz)']]
          .map(([v, label]) => h('option', { value: v, selected: (b.logo || 'thetown') === v }, label)))),
      field('Color theme', h('select', { name: 'theme' },
        ...[['lake', 'Blue Lake (alpine blue with gold)'], ['trailhead', 'Trailhead (forest green and amber)'],
          ['aspen', 'Aspen (burnt orange and gold)'], ['columbine', 'Columbine (purple with gold)']]
          .map(([v, label]) => h('option', { value: v, selected: (b.theme || 'lake') === v }, label))),
        'What visitors see first, and the logo color in the town picker. Visitors can still pick another in Preferences.'),
    ),
    h('datalist', { id: 'zones' }, ...['America/Denver', 'America/Phoenix', 'America/Boise', 'America/Los_Angeles', 'America/Chicago', 'America/New_York', 'America/Anchorage', 'Pacific/Honolulu'].map((z) => h('option', { value: z }))),
    field('Web addresses', h('textarea', { name: 'hostnames', rows: 2, placeholder: '[address name].thetown.buzz' }, (t?.hostnames || []).join('\n')),
      'One per line. Leave blank for [address name].thetown.buzz, which works right away (the *.thetown.buzz wildcard covers it). Only your own domains, like fortcollins.buzz, need DNS pointed at the server and a Caddy entry.'),
    h('div', { class: 'grid2' },
      field('Feedback email', h('input', { name: 'feedbackEmail', type: 'email', value: b.feedbackEmail || '', placeholder: 'telluridebuzz@gmail.com' })),
      field('Status', h('select', { name: 'status' },
        h('option', { value: 'draft', selected: t?.status !== 'live' }, 'Draft: works at its address, hidden from the town picker and thetown.buzz'),
        h('option', { value: 'live', selected: t?.status === 'live' }, 'Live: listed everywhere'))),
    ),
    field('"Not affiliated with" line', h('input', { name: 'notAffiliated', value: b.notAffiliated || '', placeholder: 'the town, the county, CDOT or the National Weather Service' }), 'About page. Leave blank for a general line.'),
    !t ? null : h('fieldset', { class: 'sponsor-box' }, h('legend', {}, 'Header message'),
      noticeFields(b.notice, 'This town only, shown at the top of every page beside the town picker. A message for every town is on the All towns page.'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'preview', checked: b.preview !== false }), ' Show the "Preview: early testing" note (replaced by the Daily Buzz sign-up pill once the daily email is on)')),
    h('button', { type: 'submit' }, t ? 'Save town' : 'Create town'),
    h('p', { class: 'error', id: 'town-error', role: 'alert' }),
  );
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('#town-error');
    errBox.textContent = '';
    if (!t && (!f.elements.lat.value.trim() || !f.elements.lon.value.trim())) {
      // No map point yet: look it up now. If it needs a pick, say so plainly and stop.
      if (!f.elements.name.value.trim() || !f.elements.state.value.trim()) {
        errBox.textContent = 'Type the town name and the 2-letter state (like CO), then press Create town.';
        return;
      }
      const m = await lookupRun({ onPick: () => { errBox.textContent = 'Got it. Press Create town again.'; } });
      if (!m) {
        const n = f.elements.name.value.trim();
        errBox.textContent = f.querySelector('.pick-box')
          ? `Pick which ${n} you mean in the box above (under Color theme), then press Create town again.`
          : `Couldn't find ${n} on the map. Check the name and state, or press "Edit the other fields" and type the latitude and longitude.`;
        return;
      }
    }
    if (!t && !f.elements.id.value.trim()) f.elements.id.value = f.elements.id.placeholder === 'townname' ? '' : f.elements.id.placeholder;
    if (!t && !f.elements.siteName.value.trim() && f.elements.name.value.trim()) f.elements.siteName.value = `${f.elements.name.value.trim()} Buzz`;
    const v = Object.fromEntries(new FormData(f));
    const town = {
      id: v.id, name: v.name, state: v.state, timezone: v.timezone, status: v.status,
      location: { lat: v.lat, lon: v.lon },
      hostnames: v.hostnames.split(/\s+/).filter(Boolean),
      brand: { siteName: v.siteName, logo: v.logo, theme: v.theme, feedbackEmail: v.feedbackEmail, notAffiliated: v.notAffiliated,
        ...(t ? { notice: { text: v.noticeText, level: v.noticeLevel, until: v.noticeUntil }, preview: v.preview === 'on' } : {}) },
    };
    if (t && t.hostnames?.join('\n') !== v.hostnames.trim()) town.url = '';
    try {
      const r = await api('/town', { create: !t, town });
      if (!t) { await townCreatedPage(r.town.id, r.roads); return; }
      location.hash = `town/${r.town.id}`;
      if (t) route();
    } catch (err) { $('#town-error').textContent = err.message; }
  });

  // Settings is only the town's own fields: its sources live on the Feeds tab and its
  // listings on the Resources tab. A draft town also gets the going-live checklist.
  const kids = t ? [] : [h('p', {}, h('a', { href: '#towns' }, '← All towns')), h('h1', {}, 'Add a town')];
  if (!t) {
    // Only Town name and State are typed by hand. The rest is filled by Look up on the
    // map, and stays greyed out until Edit the other fields.
    const others = [...f.elements].filter((el) => el.name && !['name', 'state'].includes(el.name) && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName));
    const lock = (on) => {
      for (const el of others) {
        if (el.tagName === 'SELECT') el.disabled = on; else el.readOnly = on;
        el.classList.toggle('locked', on);
        if (on) el.dataset.autofill = ''; else delete el.dataset.autofill;
      }
      editBtn.textContent = on ? 'Edit the other fields' : 'Lock them again';
    };
    const editBtn = h('button', { type: 'button', class: 'small secondary', onclick: () => lock(others[0].classList.contains('locked') ? false : true) });
    f.querySelector('.grid2').before(h('div', { class: 'row lock-note' },
      h('span', { class: 'muted small' }, 'Type the town name and state. Everything else is filled in for you by Look up on the map.'), editBtn));
    lock(true);
    // While the other fields are locked they hold real values that follow the typed town
    // name (not just grey hints), so Create town always has an address name and site name.
    const slugOf = (n) => n.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '').slice(0, 40);
    const hint = (e) => {
      const n = f.elements.name.value.trim();
      const slug = slugOf(n);
      if (f.elements.id.classList.contains('locked') && e?.type !== 'lookup-filled') {
        f.elements.id.value = slug;
        f.elements.siteName.value = n ? `${n} Buzz` : '';
      }
      f.elements.id.placeholder = slug || 'townname';
      f.elements.siteName.placeholder = n ? `${n} Buzz` : '[Town] Buzz';
      // Web addresses shows exactly what a blank box becomes: the address name, as filled or as hinted.
      f.elements.hostnames.placeholder = `${f.elements.id.value.trim() || slug || '[address name]'}.thetown.buzz`;
    };
    f.addEventListener('input', hint);
    f.addEventListener('lookup-filled', hint);
    // Disabled selects aren't sent with the form, so turn them back on just before saving.
    f.addEventListener('submit', () => { for (const el of others) if (el.tagName === 'SELECT') el.disabled = false; }, true);
    // The Look up button sits right under the Town name box; its result shows under the fields.
    const { button, out, run } = townLookup(f);
    lookupRun = run;
    f.elements.name.after(button);
    f.querySelector('.grid2').after(out);
    // A new name or state means the old map point is someone else's: clear it (while locked)
    // and look the town up again once both boxes are filled in.
    const changed = () => {
      if (f.elements.lat.classList.contains('locked')) { f.elements.lat.value = ''; f.elements.lon.value = ''; }
      if (f.elements.name.value.trim() && f.elements.state.value.trim().length === 2) run({ quiet: true });
    };
    f.elements.name.addEventListener('change', changed);
    f.elements.state.addEventListener('change', changed);
  }

  if (!t) kids.push(h('p', { class: 'muted' }, 'A new town starts as a draft with National Weather Service alerts and forecast (and roads in Colorado and New Mexico). After Create town, an AI prompt finds its local feeds and resources.'));
  if (t && t.status === 'draft') kids.push(h('div', { class: 'card' }, h('h2', {}, 'Going live'), goLiveSteps(t, health)));
  kids.push(h('div', { class: 'card' }, h('h2', {}, t ? 'Settings' : 'Town details'), f));
  if (t) {
    kids.push(h('div', { class: 'card' }, h('h2', {}, 'Backup and removal'),
      h('p', {}, h('a', { class: 'button secondary', href: `/api/admin/export?town=${encodeURIComponent(t.id)}` }, 'Download town as JSON'),
        ' ', h('span', { class: 'muted small' }, 'Same format as config/*.json, so it can be re-imported.')),
      !isAdmin() ? null : t.status === 'draft'
        ? h('p', {}, h('button', { class: 'danger', onclick: async () => {
          const typed = prompt(`This deletes ${t.name}, its sources and its posts. Type "${t.id}" to confirm.`);
          if (typed == null) return;
          try { await api('/town/delete', { town: t.id, confirm: typed }); location.hash = 'towns'; } catch (err) { alertBox(err.message); }
        } }, 'Delete town'))
        : h('p', { class: 'muted small' }, 'Switch the town to draft before deleting it.')));
  }
  view.replaceChildren(...kids);
}

let feedNamesCache = null;

function goLiveSteps(t, health) {
  const host = (t.hostnames || [])[0] || '';
  const has = (a) => t.sources.some((s) => s.adapter === a && s.enabled);
  const green = health ? health.sources.filter((s) => s.color === 'green').length : 0;
  const item = (done, ...text) => h('li', {}, done ? '✓ ' : '○ ', ...text);
  return h('ol', { class: 'steps' },
    item(true, 'Town created (draft).'),
    item(has('nws-forecast') && has('nws-alerts'), 'Weather: NWS alerts and forecast.'),
    ROAD_DOTS[t.state] ? item(has(ROAD_DOTS[t.state].adapter), `Roads: ${ROAD_DOTS[t.state].name} with the town's highways (Add ${ROAD_DOTS[t.state].name} roads on the Feeds tab picks them from the map point).`)
      : item(true, `Roads: no roads feed for ${t.state || 'this state'} yet, so the Roads tile is left off.`),
    item(has('snow-report'), 'Lifts & Snow: one snow report per nearby resort (skip if none).'),
    item(has('rss') || has('ical'), 'Town and news: town/county RSS, local paper, an events calendar.'),
    item(green > 0 && health.color !== 'red', `Health: ${green} of ${health?.sources.length || 0} sources green.`),
    host.endsWith('.thetown.buzz')
      ? item(true, 'Address: ', h('code', {}, host), ' works on its own (the *.thetown.buzz wildcard covers it).')
      : item(false, 'Address: ', h('code', {}, host), ' is your own domain: point its DNS at the server and add a Caddy entry.'),
    item(false, 'Check it at ', h('a', { href: t.url, target: '_blank', rel: 'noopener' }, t.url), ', then set Status to Live.'),
  );
}

// ---------- sources ----------
async function sourcePage(townId, key) {
  const [{ towns }, cat] = await Promise.all([api('/towns'), getAdapters()]);
  const t = towns.find((x) => x.id === townId);
  if (!t) throw new Error(`No town "${townId}"`);
  const s = key ? t.sources.find((x) => x.key === key) : null;
  if (key && !s) throw new Error(`No source "${key}" in ${t.name}`);
  const health = key ? (await api('/health')).towns.find((x) => x.id === townId)?.sources.find((x) => x.key === key) : null;

  const typeSel = h('select', { name: 'adapter', disabled: !!s },
    ...cat.map((a) => h('option', { value: a.type, selected: (s?.adapter || 'rss') === a.type,
      disabled: !s && a.single && t.sources.some((x) => x.adapter === a.type) }, a.name)));
  const typeHelp = h('p', { class: 'muted small' });
  const fieldsBox = h('div');
  const result = h('div');
  const err = h('p', { class: 'error', role: 'alert' });
  const every = h('input', { name: 'everyMin', type: 'number', min: 1, max: 1440, step: 1, value: s?.everyMin ?? '' });

  const renderFields = () => {
    const a = cat.find((x) => x.type === typeSel.value);
    typeHelp.textContent = a.description;
    every.placeholder = `${a.defaultEvery} (default)`;
    fieldsBox.replaceChildren(...a.fields.map((fd) => {
      const val = s?.adapter === a.type ? s.settings?.[fd.key] : undefined;
      let input;
      if (fd.type === 'select') {
        // A new feed's Kind starts from a guess and follows the name and address until changed by hand.
        const auto = !s && fd.key === 'category';
        input = h('select', { name: `s.${fd.key}`, ...(auto ? { 'data-auto': '1', onchange: (e) => { delete e.target.dataset.auto; } } : {}) },
          auto ? null : h('option', { value: '' }, ''),
          ...fd.options.map((o) => h('option', { value: o, selected: (val ?? (auto ? 'news' : '')) === o }, fd.labels?.[o] || o)));
      }
      else if (fd.type === 'checkbox') return h('label', { class: 'check' }, h('input', { type: 'checkbox', name: `s.${fd.key}`, checked: !!val }), fd.label, fd.help ? h('span', { class: 'help inline-help' }, fd.help) : null);
      else if (fd.editor === 'routes') return routeEditor(fd, Array.isArray(val) ? val : [], t, a);
      else if (fd.type === 'json') input = h('textarea', { name: `s.${fd.key}`, rows: 6, placeholder: fd.placeholder || '' }, val ? JSON.stringify(val, null, 2) : '');
      else if (fd.type === 'list' || fd.type === 'urls') input = h('textarea', { name: `s.${fd.key}`, rows: 3, placeholder: fd.placeholder || '' }, [].concat(val ?? []).join('\n'));
      else input = h('input', { name: `s.${fd.key}`, type: fd.type === 'number' ? 'number' : (fd.type === 'url' ? 'url' : 'text'), value: val ?? '', placeholder: fd.placeholder || '', required: !!fd.required });
      return field(`${fd.label}${fd.required ? '' : ' (optional)'}`, input, fd.help);
    }));
  };
  typeSel.addEventListener('change', renderFields);

  const f = h('form', {},
    field('Type', typeSel), typeHelp,
    h('div', { class: 'grid2' },
      field('Name shown on posts', h('input', { name: 'label', required: true, value: s?.label || '', placeholder: 'Town or agency name' })),
      field('Check every (minutes)', every)),
    fieldsBox,
    field('About page line (optional)', h('input', { name: 'about', value: s?.about || '', placeholder: 'City news and the community calendar' }), 'Leave blank for the type\'s description.'),
    h('div', { class: 'row form-actions' },
      h('button', { type: 'button', class: 'secondary', onclick: test }, 'Test'),
      h('button', { type: 'submit' }, s ? 'Save source' : 'Add source'),
      s ? h('button', { type: 'button', class: 'danger', onclick: remove }, 'Delete') : null),
    err, result,
  );
  renderFields();
  if (!s) f.addEventListener('input', (e) => {
    if (e.target.name !== 'label' && e.target.name !== 's.url') return;
    const kind = f.querySelector('select[name="s.category"][data-auto]');
    if (kind) kind.value = guessKind(f.querySelector('[name=label]').value, f.querySelector('[name="s.url"]')?.value);
  });

  function collect() {
    const fd = new FormData(f);
    const source = { key: s?.key, adapter: typeSel.value, label: fd.get('label'), about: fd.get('about'), everyMin: fd.get('everyMin'), enabled: s ? s.enabled : true, settings: {} };
    const a = cat.find((x) => x.type === typeSel.value);
    for (const x of a.fields) {
      const v = fd.get(`s.${x.key}`);
      source.settings[x.key] = x.type === 'checkbox' ? v === 'on' : v;
    }
    return source;
  }

  async function test(e) {
    const btn = e.currentTarget;
    err.textContent = '';
    btn.disabled = true; btn.textContent = 'Testing…';
    result.replaceChildren(h('p', { class: 'muted' }, 'Fetching and reading the source…'));
    try {
      const { result: r } = await api('/source/test', { town: t.id, source: collect() });
      const tiles = Object.entries(r.tiles || {});
      result.replaceChildren(h('div', { class: 'test-result' },
        h('p', {}, r.ok ? h('strong', { class: 'ok-msg' }, `Worked in ${(r.ms / 1000).toFixed(1)} s: ${r.count} post${r.count === 1 ? '' : 's'}${tiles.length ? `, ${tiles.map(([k]) => k).join(' and ')} tile` : ''}.`)
          : h('strong', { class: 'error' }, `Failed: ${r.error}`)),
        r.items.length ? h('ol', {}, ...r.items.map((i) => h('li', {},
          i.link ? h('a', { href: i.link, target: '_blank', rel: 'noopener noreferrer' }, i.title) : i.title,
          h('div', { class: 'muted small' }, [i.category, i.startsAt ? `starts ${new Date(i.startsAt).toLocaleString()}` : `posted ${new Date(i.publishedAt).toLocaleString()}`, i.severity >= 2 ? 'BANNER' : null].filter(Boolean).join(' · '))))) : null,
        r.tiles?.roads ? roadsPreview(r.tiles.roads) : null,
        ...tiles.map(([k, v]) => h('details', {}, h('summary', {}, k === 'roads' ? 'roads tile (raw data)' : `${k} tile`), h('pre', {}, JSON.stringify(v, null, 2)))),
      ));
    } catch (e2) { result.replaceChildren(); err.textContent = e2.message; }
    btn.disabled = false; btn.textContent = 'Test';
  }

  async function remove() {
    if (!confirm(`Delete "${s.label}" from ${t.name}? Its posts disappear from the feed.`)) return;
    try { await api('/source/delete', { town: t.id, key: s.key }); location.hash = `feeds?town=${encodeURIComponent(t.id)}`; } catch (e2) { err.textContent = e2.message; }
  }

  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    try {
      await api('/source', { create: !s, town: t.id, source: collect() });
      location.hash = `feeds?town=${encodeURIComponent(t.id)}`;
    } catch (e2) { err.textContent = e2.message; }
  });

  view.replaceChildren(...[
    h('p', {}, h('a', { href: `#feeds?town=${encodeURIComponent(t.id)}` }, '← Feeds')),
    h('div', { class: 'town-head' }, health ? dot(health.color) : null, h('h1', {}, s ? s.label : `Add a source to ${t.name}`)),
    health?.error ? h('p', { class: 'error' }, `${health.note}: ${health.error}`) : (health ? h('p', { class: 'muted' }, `${health.note}. Last success ${ago(health.lastOk)}.`) : null),
    s ? null : aiFillCard({ what: 'source', placeholder: 'https://www.example.gov/news',
      prompt: (u) => sourcePrompt(u, t, cat), apply: (j, u) => applySource(j, u, f, typeSel, cat) }),
    h('div', { class: 'card' }, f),
    s && towns.length > 1 ? otherTownCard(t, s, towns) : null,
  ].filter(Boolean));
}

// The highways on a roads source (CDOT, NMRoads; any state DOT adapter with nearbyRoutes):
// the current list, each with a note and Remove, and the highways the DOT
// lists near the town to add. A hidden textarea carries the JSON the form saves.
const ROUTE_RE = [[/^(?:I|INTERSTATE)[ -]?(\d{1,3})\b/, 'I'], [/^(?:US|U\.S\.)[ -]?(\d{1,3})\b/, 'US'], [/^(?:CO|SH|STATE HIGHWAY|[A-Z]{2})[ -]?(\d{1,3})\b/, null]];
function parseRoute(text, state) {
  const s = String(text || '').toUpperCase().replace(/\s+/g, ' ').trim();
  for (const [re, pre] of ROUTE_RE) {
    const m = s.match(re);
    if (m) return { label: `${pre || state || 'CO'}-${+m[1]}`, match: [String(+m[1])] };
  }
  return null;
}

function routeEditor(fd, initial, t, adapter) {
  let routes = initial.map((r) => ({ ...r }));
  const store = h('textarea', { name: `s.${fd.key}`, hidden: true });
  const list = h('ol', { class: 'route-list' });
  const nearBox = h('div', { class: 'route-near' });
  let near = null; // [{ label, match, km }] once loaded
  const sync = () => { store.value = routes.length ? JSON.stringify(routes) : ''; };
  const has = (label) => routes.some((r) => r.label === label);
  const render = () => {
    sync();
    list.replaceChildren(...(routes.length ? routes.map((r, i) => {
      const note = h('input', { type: 'text', value: r.note || '', placeholder: 'Note, e.g. Ridgway to Red Mountain Pass', 'aria-label': `Note for ${r.label}` });
      note.addEventListener('input', () => { if (note.value.trim()) r.note = note.value.trim(); else delete r.note; sync(); });
      const btn = (label, title, fn, disabled) => h('button', { type: 'button', class: 'secondary small', title, 'aria-label': `${title} ${r.label}`, disabled: !!disabled, onclick: fn }, label);
      return h('li', { class: 'route-row' },
        h('strong', { class: 'route-label' }, r.label),
        r.match.join() === r.label ? null : h('span', { class: 'muted small route-match', title: 'Route number as the DOT writes it' }, `#${r.match.join(', #')}`),
        note,
        btn('↑', 'Move up', () => { [routes[i - 1], routes[i]] = [routes[i], routes[i - 1]]; render(); }, i === 0),
        btn('Remove', 'Remove', () => { routes.splice(i, 1); render(); }));
    }) : [h('li', { class: 'muted' }, 'No highways yet. Add one from the list below.')]));
    renderNear();
  };
  const add = (r) => { if (!has(r.label)) routes.push({ label: r.label, match: ['nmroads', 'udot', 'mdchart'].includes(adapter.type) ? [r.label] : [...r.match] }); render(); };

  const hand = h('input', { type: 'text', placeholder: t.state === 'NM' ? 'US 491, US 64, NM 371…' : 'US 550, I-70, CO 145…', 'aria-label': 'Highway to add' });
  const handErr = h('span', { class: 'error small' });
  const addHand = () => {
    const r = parseRoute(hand.value, t.state);
    handErr.textContent = r ? '' : 'Type a highway like US 550 or CO 145.';
    if (r) { add(r); hand.value = ''; }
  };
  hand.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addHand(); } });

  function renderNear() {
    if (!adapter.nearbyRoutes) return;
    if (!near) return;
    if (!near.length) { nearBox.replaceChildren(h('p', { class: 'muted small' }, 'The roads feed lists no highways within 50 km of the map point.')); return; }
    nearBox.replaceChildren(h('ul', { class: 'route-near-list' }, ...near.map((r) => h('li', {},
      h('strong', {}, r.label), h('span', { class: 'muted small' }, r.km < 1 ? 'through town' : `${Math.round(r.km)} km away`),
      has(r.label) ? h('span', { class: 'muted small' }, 'Added')
        : h('button', { type: 'button', class: 'secondary small', onclick: () => add(r) }, 'Add')))));
  }
  async function loadNear() {
    nearBox.replaceChildren(h('p', { class: 'muted small' }, 'Asking the roads feed which highways are near the map point…'));
    try {
      near = (await api('/source/nearby-routes', { town: t.id, adapter: adapter.type })).routes;
      renderNear();
    } catch (e) {
      nearBox.replaceChildren(h('p', { class: 'muted small' }, `Couldn't list nearby highways: ${e.message}`),
        h('button', { type: 'button', class: 'secondary small', onclick: loadNear }, 'Try again'));
    }
  }
  render();
  if (adapter.nearbyRoutes) loadNear();

  return h('fieldset', { class: 'route-editor' },
    h('legend', {}, 'Highways on the Roads tile'),
    h('p', { class: 'help' }, `In the order the Roads tile shows them. Press Test below to see what ${({ nmroads: 'NMRoads', udot: 'UDOT', mdchart: 'CHART' })[adapter.type] || 'CDOT'} reports on them now.`),
    list, store,
    adapter.nearbyRoutes ? h('h3', { class: 'route-sub' }, `Highways near ${t.name}`) : null,
    nearBox,
    h('div', { class: 'row route-hand' }, hand, h('button', { type: 'button', class: 'secondary small', onclick: addHand }, 'Add highway'), handErr));
}

// The Test result's Roads tile, as people will read it.
function roadsPreview(tile) {
  const color = { ok: 'green', caution: 'amber', closed: 'red' };
  return h('div', { class: 'roads-preview' },
    h('h3', {}, 'Roads tile now'),
    tile.error ? h('p', { class: 'error' }, tile.error) : null,
    h('ul', {}, ...(tile.routes || []).map((r) => h('li', {},
      h('div', { class: 'route-status' }, dot(color[r.level] || 'grey'), h('strong', {}, r.label), h('span', {}, r.status), r.note ? h('span', { class: 'muted small' }, r.note) : null),
      (r.events?.length || r.conditions?.length) ? h('ul', { class: 'muted small' },
        ...(r.events || []).map((e) => h('li', {}, e.title)),
        ...(r.conditions || []).map((c) => h('li', {}, c))) : null))));
}

// Copy a source to another town (one feed serving several towns), or move it there
// with its posts and health history.
function otherTownCard(t, s, towns) {
  const sel = h('select', {}, ...towns.filter((x) => x.id !== t.id).map((x) => h('option', { value: x.id }, x.name)));
  const err = h('p', { class: 'error', role: 'alert' });
  const go = (mode) => async (e) => {
    const to = towns.find((x) => x.id === sel.value);
    if (mode === 'move' && !confirm(`Move "${s.label}" from ${t.name} to ${to.name}? Its posts move too and leave the ${t.name} feed.`)) return;
    const btn = e.currentTarget;
    err.textContent = '';
    btn.disabled = true;
    try {
      const r = await api('/source/move', { town: t.id, key: s.key, to: to.id, mode });
      location.hash = `source/${r.town}/${r.key}`;
    } catch (e2) { err.textContent = e2.message; btn.disabled = false; }
  };
  return h('div', { class: 'card' }, h('h2', {}, 'Use in another town'),
    h('p', { class: 'muted small' }, 'Copy adds the same feed to another town too, so both show it. Move takes it out of this town, with its posts and history.'),
    h('div', { class: 'row form-actions' }, field('Town', sel),
      h('button', { type: 'button', class: 'secondary', onclick: go('copy') }, 'Copy to town'),
      h('button', { type: 'button', class: 'secondary', onclick: go('move') }, 'Move to town')),
    err);
}

// ---------- ask an AI assistant ----------
// Every "copy a prompt, paste the answer" job in the admin uses this one card, so they
// all work the same way: 1. copy the prompt (or copy it and open an assistant),
// 2. paste the answer in the box right there, 3. press the button to preview or fill.
// Any assistant with web search works (ChatGPT, Claude, Gemini). No API key needed.
const AI_SITES = [['ChatGPT', 'https://chatgpt.com/'], ['Claude', 'https://claude.ai/new'], ['Gemini', 'https://gemini.google.com/app']];
const BAD_JSON = 'That doesn\'t look like the JSON answer. Paste the whole reply, or just its ```json block.';

/** The JSON in an assistant's reply: the ```json block, or the outermost { … }. */
function parseAiJson(text, allowArray = false) {
  text = String(text || '');
  const block = text.match(/```(?:json)?\s*\n([\s\S]*?)```/i);
  const body = block ? block[1] : (allowArray && text.trim().startsWith('[') ? text : text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  const j = JSON.parse(body);
  if (!j || typeof j !== 'object' || (Array.isArray(j) && !allowArray)) throw new Error('not an object');
  return j;
}
/** The CSV in an assistant's reply: the ```csv block if there is one, else all of it. */
const aiCsv = (text) => { const b = String(text).match(/```(?:csv)?\s*\n([\s\S]*?)```/i); return b ? b[1] : text; };

/**
 * title, blurb; controls: nodes above the steps (a category picker, a web address);
 * prompt(): the prompt, or '' when it isn't ready (notReady says why);
 * answer: 'JSON' or 'CSV' (for the words); action: step 3's button;
 * onAnswer(text, out, clear): preview or fill, drawing into out; throw to show an error.
 * collapsible: a closed <details> with summary as its one-line hint.
 * The returned element has .refresh() to redraw an open prompt after controls change.
 */
function aiCard({ title, blurb = '', controls = null, prompt, notReady = 'Fill in the box above first.', answer = 'JSON', action = 'Preview', onAnswer, collapsible = false, summary = '' }) {
  const status = h('p', { class: 'small ai-status', role: 'status' });
  const err = h('p', { class: 'error', role: 'alert' });
  const out = h('div', { class: 'ai-out' });
  const promptBox = h('textarea', { rows: 10, readonly: true, class: 'mono', 'aria-label': 'The prompt' });
  const peek = h('details', { class: 'ai-peek' }, h('summary', {}, 'See the prompt'), promptBox);
  const paste = h('textarea', { rows: 5, spellcheck: 'false', class: 'mono', placeholder: `Paste the assistant's whole reply here (or just its ${answer} block).`, 'aria-label': 'The assistant\'s answer' });
  const say = (text, bad = false) => { status.textContent = text; status.className = `small ai-status ${bad ? 'error' : 'ok-msg'}`; };
  const current = () => { const p = prompt() || ''; promptBox.value = p; return p; };
  peek.addEventListener('toggle', () => { if (peek.open && !current()) { peek.open = false; say(notReady, true); } });
  function copy(site) {
    say('');
    const p = current();
    if (!p) { say(notReady, true); return; }
    // Copy first, while this page still has focus, then open the assistant.
    const wrote = navigator.clipboard ? navigator.clipboard.writeText(p) : Promise.reject(new Error('no clipboard'));
    if (site) window.open(site[1], '_blank', 'noopener');
    wrote.then(() => say(site ? `Prompt copied. Paste it into ${site[0]}, then bring its reply back to step 2.` : 'Prompt copied. Paste it into your AI assistant.'),
      () => { peek.open = true; promptBox.select(); say('Couldn\'t copy automatically. Select the prompt below and copy it.', true); });
  }
  async function go(e) {
    const b = e.currentTarget;
    err.textContent = '';
    const text = paste.value.trim();
    if (!text) { err.textContent = 'Paste the answer in the box first.'; paste.focus(); return; }
    b.disabled = true;
    try { await onAnswer(text, out, () => { paste.value = ''; }); } catch (x) { err.textContent = x.message; } finally { b.disabled = false; }
  }
  const body = [
    blurb ? h('p', { class: 'muted small' }, blurb) : null,
    controls,
    h('ol', { class: 'ai-steps' },
      h('li', {}, h('strong', {}, 'Copy the prompt'),
        h('div', { class: 'row ai-copy' },
          h('button', { type: 'button', onclick: () => copy() }, 'Copy prompt'),
          h('span', { class: 'muted small' }, 'or copy and open'),
          ...AI_SITES.map((site) => h('button', { type: 'button', class: 'secondary small', onclick: () => copy(site) }, `${site[0]} ↗`))),
        status, peek),
      h('li', {}, h('strong', {}, 'Paste the answer'), h('span', { class: 'muted small' }, ' Any assistant works; turn on web search if it has a switch.'), paste),
      h('li', {}, h('button', { type: 'button', onclick: go }, action), err, out)),
  ].filter(Boolean);
  const card = collapsible
    ? h('details', { class: 'card ai-card' }, h('summary', {}, h('strong', {}, title), summary ? h('span', { class: 'muted small' }, ` ${summary}`) : null), ...body)
    : h('div', { class: 'card ai-card' }, h('h2', {}, title), ...body);
  card.refresh = () => { if (peek.open && !current()) peek.open = false; };
  return card;
}

/**
 * Add a source / Add a resource: "Fill with AI" from a web address. prompt(url) builds
 * the prompt; apply(json, url) fills the form and returns a summary line (or throws).
 * Nothing is saved until the form's own button is pressed.
 */
function aiFillCard({ what, placeholder, prompt, apply, start = '' }) {
  const url = h('input', { type: 'url', placeholder, value: start, 'aria-label': `Web address of the ${what}` });
  const clean = () => {
    let v = url.value.trim();
    if (v && !/^[a-z]+:\/\//i.test(v)) v = `https://${v}`;
    return v;
  };
  const card = aiCard({
    title: 'Fill with AI', collapsible: true, summary: `Give it the ${what}'s web address and an AI assistant works out the rest.`,
    controls: h('label', { class: 'ai-url' }, `Web address of the ${what}`, url),
    prompt: () => (clean() ? prompt(clean()) : ''), notReady: 'Type or paste the web address first.',
    action: 'Fill form',
    onAnswer: async (text, out) => {
      out.replaceChildren();
      let j;
      try { j = parseAiJson(text); } catch { throw new Error(BAD_JSON); }
      const said = apply(j, clean());
      out.replaceChildren(...[h('p', { class: 'ok-msg' }, said),
        j.notes ? h('p', { class: 'muted small' }, `The assistant's note: ${String(j.notes).slice(0, 600)}`) : null].filter(Boolean));
    },
  });
  url.addEventListener('input', card.refresh);
  if (start) card.open = true;
  return card;
}

/** Prompt for Add a source: every type the admin offers, with its settings. */
function sourcePrompt(url, t, cat) {
  const lines = cat.filter((a) => !a.fields.some((f) => f.editor === 'routes')).map((a) => {
    const fields = a.fields.map((f) => {
      const kind = f.type === 'select' ? `one of ${f.options.map((o) => `"${o}"`).join(', ')}`
        : f.type === 'checkbox' ? 'true or false'
          : f.type === 'urls' || f.type === 'list' ? 'array of strings'
            : f.type === 'number' ? 'number' : 'string';
      return `      - ${f.key} (${kind}${f.required ? ', required' : ''}): ${f.label}${f.help ? `. ${f.help}` : ''}${f.placeholder ? ` Example: ${f.placeholder}` : ''}`;
    });
    return `  - "${a.type}": ${a.name}. ${a.description} Default check interval ${a.defaultEvery} minutes.\n${fields.join('\n') || '      (no settings)'}`;
  });
  const have = t.sources.map((s) => `${s.label} (${s.adapter})`).join('; ') || 'none yet';
  return `I'm adding a source to the ${t.name}${t.state ? `, ${t.state}` : ''} page of thetown.buzz, a local real-time info site (town news, events, alerts, weather, roads, ski conditions). The site checks each source on a schedule and shows its posts in the town's live feed.

The source is this web address: ${url}

Open it (use web fetch or search) and work out how the site should read it. Look for an RSS/Atom feed (link rel="alternate", /feed, /rss, ?format=rss, CivicPlus RSS pages, WordPress /feed/ or /events/feed/), an iCal (.ics or webcal://) calendar, or, if there is no feed, whether its news or events page can be read as a "News page (no feed)".

The source types the site can use, with their settings:
${lines.join('\n')}

Kinds: "news" = newspapers and radio, "town" = town, county, school or utility news, "events" = calendars and event listings, "alerts" = official emergency notices only (urgent ones go to a banner).

${t.name} already has: ${have}. Say in notes if this one duplicates one of them.

Answer with ONLY one JSON code block (\`\`\`json ... \`\`\`) in exactly this shape:

{
  "type": "one of the type ids above, like rss",
  "label": "Name shown on posts: who publishes it, like Town of ${t.name} or the newspaper's name",
  "everyMin": 15,
  "about": "One short line for the site's About page saying what this source adds, like: Town news and the community calendar",
  "settings": { "the settings for that type, by key": "..." },
  "notes": "Anything to check by hand, which address you confirmed works, or why you chose this type"
}

Rules:
- Only use addresses you actually opened and confirmed. Prefer a real feed over a news page. For feed addresses, give the working feed first and fallbacks (www or not) after.
- everyMin: 15 for alerts, 30 for news and town feeds, 60 to 180 for calendars and slow sites.
- For a "News page (no feed)", linkPattern is the part of the address every post link shares (like /news/ or /article_), and say in notes how many post links it matched.
- Never guess. Leave a setting out if you can't confirm it.`;
}

/** Fill the Add a source form from the assistant's answer. */
function applySource(j, url, f, typeSel, cat) {
  const want = String(j.type || j.adapter || '').trim();
  const a = cat.find((x) => x.type === want);
  if (!a) throw new Error(`The assistant picked a type this site doesn't have ("${want || 'none'}"). Pick the type by hand, or ask again.`);
  const opt = [...typeSel.options].find((o) => o.value === a.type);
  if (opt?.disabled) throw new Error(`${a.name} is already set up for this town (one per town).`);
  if (!typeSel.disabled && typeSel.value !== a.type) { typeSel.value = a.type; typeSel.dispatchEvent(new Event('change')); }
  const set = (name, val) => { const el = f.elements[name]; if (el && val != null && val !== '') el.value = String(val); };
  set('label', j.label || j.name);
  if (Number.isFinite(+j.everyMin) && +j.everyMin > 0) set('everyMin', Math.round(+j.everyMin));
  set('about', j.about);
  const s = j.settings && typeof j.settings === 'object' ? j.settings : {};
  if (a.fields.some((x) => x.key === 'url') && s.url == null) s.url = url;
  let filled = 0;
  for (const fd of a.fields) {
    const v = s[fd.key];
    const el = f.elements[`s.${fd.key}`];
    if (v == null || !el) continue;
    if (fd.type === 'checkbox') el.checked = v === true || v === 'true';
    else if (fd.type === 'select') {
      if (!fd.options.includes(String(v))) continue;
      el.value = String(v);
      delete el.dataset.auto; // the assistant's kind wins over the name-based guess
    } else if (fd.type === 'urls' || fd.type === 'list') el.value = [].concat(v).map(String).join('\n');
    else if (fd.type === 'json') el.value = typeof v === 'string' ? v : JSON.stringify(v, null, 2);
    else el.value = String(v);
    filled++;
  }
  return `Filled in as ${a.name}${filled ? ` with ${filled} setting${filled === 1 ? '' : 's'}` : ''}. Press Test to check it reads posts, then Add source.`;
}

/** Prompt for Add a resource. */
function resourcePrompt(url, t, categories, category) {
  const cats = categories.map((c) => `"${c.id}" (${c.label}${c.group === 'business' ? ', a local business' : ''})`).join(', ');
  return `I'm adding an entry to the ${t.name}${t.state ? `, ${t.state}` : ''} page of thetown.buzz, a local info site. Its Resources and business pages list phone numbers, offices, services and local businesses with tap-to-call and map links.

The entry is for this web address: ${url}

Open it (and its contact or about page; use web search if the site is thin) and answer with ONLY one JSON code block (\`\`\`json ... \`\`\`) in exactly this shape:

{
  "name": "Name as the place writes it",
  "category": "one of: ${categories.map((c) => c.id).join(', ')}",
  "phone": "Main phone, like 970-728-3848",
  "phone2": "Optional second line (after-hours, reservations); explain it in note",
  "website": "Best https:// address for people (the home page unless a deeper page is more useful)",
  "address": "Street address with town, state and ZIP",
  "hours": "Short hours, like Daily 8 a.m. to 6 p.m.",
  "tags": "Short descriptor for a business, like Mexican · $$ or Outdoor gear and rentals. Empty for civic entries",
  "note": "One or two short sentences a local would want (like how to reach the ER, or seasonal closures)",
  "emergency": false,
  "notes": "Anything you couldn't confirm, for the person adding it"
}

Categories: ${cats}.${category ? ` The person started in "${category}"; keep it unless another fits clearly better.` : ''}

Rules:
- emergency is true only for an emergency line or an ER.
- Use what the official site says. Never guess: leave a value as an empty string if you can't confirm it.`;
}

/** Fill the Add a resource form from the assistant's answer. */
function applyResource(j, url, f, categories) {
  const set = (name, val) => { const el = f.elements[name]; if (el && val != null && String(val).trim() !== '') el.value = String(val).trim(); };
  if (!j.name && !j.phone && !j.website) throw new Error('The answer has no name, phone or website to fill in.');
  for (const k of ['name', 'phone', 'phone2', 'address', 'hours', 'tags', 'note']) set(k, j[k]);
  set('website', j.website || url);
  const cat = categories.find((c) => c.id === String(j.category || '').trim());
  const sel = f.elements.category;
  if (cat && sel.value !== cat.id) { sel.value = cat.id; sel.dispatchEvent(new Event('change')); }
  if (typeof j.emergency === 'boolean') f.elements.emergency.checked = j.emergency;
  return `Filled in${cat ? ` under ${cat.label}` : ''}. Check each field, tick "I checked this is right today" if it is, then press Add resource.`;
}

// Add a town: type the name and state, and the map point, address name, site name and
// time zone fill in (OpenStreetMap search, via our server). Look up runs on its own when
// Town name or State changes, and again on Create town if the point is still empty.
// When the state matches exactly one result it is picked; otherwise the choices show in a
// box that says to pick one. While the other fields are locked (the default), a lookup
// overwrites them; once unlocked, fields typed by hand are kept, except the map point.
function townLookup(form) {
  const out = h('div', { class: 'lookup-out', role: 'status', 'aria-live': 'polite' });
  const el = (n) => form.elements[n];
  const auto = () => el('id').classList.contains('locked');
  let seq = 0;
  const fill = (m, note = '') => {
    const put = (n, v) => { if (v && (auto() || !el(n).value.trim())) el(n).value = v; };
    el('name').value = m.name;
    if (m.state) el('state').value = m.state; // picking a match is explicit, so its state wins
    put('id', m.id);
    put('siteName', `${m.name} Buzz`);
    el('lat').value = m.lat;
    el('lon').value = m.lon;
    if (m.timezone && (auto() || !el('timezone').value.trim() || el('timezone').value === 'America/Denver')) el('timezone').value = m.timezone;
    form.dispatchEvent(new Event('lookup-filled'));
    out.replaceChildren(h('p', { class: 'ok-msg small' }, `${note}Filled from ${m.label}. `,
      h('a', { href: m.maps, target: '_blank', rel: 'noopener' }, 'Check the point on Google Maps ↗')));
    return m;
  };
  const label = (m) => `${m.name}${m.state ? `, ${m.state}` : ''}${m.county ? ` (${m.county})` : ''}`;
  const choices = (title, list, onPick) => {
    const box = h('div', { class: 'pick-box', role: 'group', 'aria-label': title },
      h('p', {}, h('strong', {}, title)),
      h('div', { class: 'row' }, ...list.map((m) => h('button', { type: 'button', class: 'small', title: m.label,
        onclick: () => { fill(m); onPick?.(m); } }, label(m)))));
    out.replaceChildren(box);
    box.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };
  /** Look the typed town up. Resolves to the match it filled in, or null when the admin has to pick (or none was found). */
  const run = async ({ quiet = false, onPick } = {}) => {
    const name = el('name').value.trim();
    const state = el('state').value.trim().toUpperCase();
    if (!name) { if (!quiet) { out.replaceChildren(h('p', { class: 'error' }, 'Type the town name first.')); el('name').focus(); } return null; }
    const mine = ++seq;
    btn.disabled = true; btn.textContent = 'Looking up…';
    try {
      const { matches } = await api(`/geocode?q=${encodeURIComponent(name)}&state=${encodeURIComponent(state)}`);
      if (mine !== seq) return null; // a newer lookup started while this one was out
      const inState = state ? matches.filter((m) => m.state === state) : matches;
      const places = inState.filter((m) => m.place);
      if (!matches.length) {
        out.replaceChildren(h('p', { class: 'error' }, `No town called "${name}" found${state ? ` in ${state}` : ''}. Check the spelling, or fill the point in by hand from `,
          h('a', { href: `https://www.google.com/maps/search/${encodeURIComponent(name)}`, target: '_blank', rel: 'noopener' }, 'Google Maps ↗'), '.'));
      } else if (inState.length === 1) return fill(inState[0]);
      else if (places.length === 1) return fill(places[0]);
      else if (!state && matches.length === 1) return fill(matches[0]);
      else if (state && !inState.length) {
        choices(`No "${name}" found in ${state}. Did you mean one of these?`, matches, onPick);
      } else {
        choices(`There's more than one ${name}${state ? ` in ${state}` : ''}. Click the one you mean:`, inState, onPick);
      }
    } catch (e) { if (mine === seq) out.replaceChildren(h('p', { class: 'error' }, `Look up failed: ${e.message}`)); }
    finally { if (mine === seq) { btn.disabled = false; btn.textContent = 'Look up on the map'; } }
    return null;
  };
  const btn = h('button', { type: 'button', class: 'secondary', onclick: () => run() }, 'Look up on the map');
  const maps = h('a', { class: 'small', href: 'https://www.google.com/maps', target: '_blank', rel: 'noopener',
    onclick: (e) => { const n = el('name').value.trim(); if (n) e.currentTarget.href = `https://www.google.com/maps/search/${encodeURIComponent(n)}`; } }, 'Open Google Maps ↗');
  return { button: h('span', { class: 'lookup' }, btn, maps), out, run };
}

// After Create town: what was added on its own, then the two AI prompts (feeds and
// resources) for the new town, the same cards as on its Feeds and Resources tabs.
async function townCreatedPage(townId, roads) {
  const d = await api('/all-resources');
  const town = d.towns.find((x) => x.id === townId) || { id: townId, name: townId };
  const q = `town=${encodeURIComponent(town.id)}`;
  window.scrollTo(0, 0);
  view.replaceChildren(
    h('p', {}, h('a', { href: '#towns' }, '← All towns')),
    h('h1', {}, `${town.name} is created (draft)`),
    h('div', { class: 'card' },
      h('h2', {}, 'Added for you'),
      h('ul', {},
        h('li', {}, 'National Weather Service alerts and forecast.'),
        roads ? h('li', {}, roads.routes ? `Roads from ${roads.dot || 'CDOT'}: ${roads.routes.join(', ')}.` : `No roads yet: ${roads.error} Use Add ${roads.dot || 'CDOT'} roads on Feeds to try again.`)
          : h('li', { class: 'muted' }, `No roads feed for ${town.state || 'this state'} yet, so the Roads tile is left off the site.`)),
      h('p', { class: 'muted small' }, 'Next, let an AI assistant find the rest: its local feeds, then its Essentials and business listings. You can also do this later; the same prompts are on the Feeds and Resources tabs.')),
    aiFeedsCard(town.id, { title: 'Step 1: Find feeds with AI', onAdded: () => {} }),
    aiResourcesCard(d, town.id, { title: 'Step 2: Add resources with AI', onImported: async () => { d.resources = (await api('/all-resources')).resources; } }),
    h('div', { class: 'card' }, h('h2', {}, 'Then'),
      h('p', { class: 'row' },
        h('a', { class: 'button', href: `#feeds?${q}` }, 'Go to Feeds'), ' ',
        h('a', { class: 'button secondary', href: `#all-resources?${q}` }, 'Resources'), ' ',
        h('a', { class: 'button secondary', href: `#town/${encodeURIComponent(town.id)}` }, 'Settings and going live'))),
  );
}

// ---------- resources ----------
const siteOf = (t) => (t.url || `https://${t.hostnames?.[0] || `${t.id}.thetown.buzz`}`).replace(/\/$/, '');
// Each town's /resources page: phone numbers, offices and links, kept by hand.
const DAY = 86400e3;
const sponsorLabel = (state) => ({ active: 'sponsored', scheduled: 'sponsor starts later', ended: 'sponsor ended' }[state] || '');
const sponsorPill = (r) => (r.sponsorState ? h('span', { class: `pill ${r.sponsorState === 'active' ? 'sponsor' : 'draft'}` }, sponsorLabel(r.sponsorState)) : null);
// Business logos (logos.js): the listing's own logo, or its first letter on a color
// the way the public site shows it.
const MARK_COLORS = ['#2f4a3a', '#a5432a', '#b0701c', '#3d5a80', '#6b4c7a', '#2b7a78', '#6e7330', '#8c3b55'];
function logoMark(r, size = 28) {
  const box = h('span', { class: 'res-mark' });
  // Set through CSSOM: the page's CSP blocks style="" attributes.
  Object.assign(box.style, { width: `${size}px`, height: `${size}px`, borderRadius: `${Math.round(size / 4)}px` });
  if (r.logo) box.append(h('img', { src: r.logo, alt: '', loading: 'lazy' }));
  else {
    let n = 0;
    for (const c of String(r.name || '')) n = (n * 31 + c.codePointAt(0)) >>> 0;
    const letter = (String(r.name || '').replace(/^(the|la|el|le)\s+/i, '').match(/[\p{L}\p{N}]/u)?.[0] || '•').toUpperCase();
    box.classList.add('letter');
    box.style.background = MARK_COLORS[n % 8];
    box.style.fontSize = `${Math.round(size * 0.43)}px`;
    box.append(letter);
  }
  return box;
}
const LOGO_STATUS = {
  ok: 'Found on their website.', manual: 'Uploaded here.', off: 'Turned off: shows the first letter.',
  none: 'No usable logo on their website.', blocked: 'Their website blocks our server.', error: "Couldn't reach their website.",
  shared: "Their site uses its web host's default icon, so it shows the first letter.",
};

/** The Logo card on a business listing's edit page. */
function logoCard(t, r, isBiz) {
  const box = h('div', { class: 'card logo-card' });
  const err = h('p', { class: 'error', role: 'alert' });
  const draw = () => {
    const status = r.logoStatus ? (r.logoNote || LOGO_STATUS[r.logoStatus] || '') : (r.website ? 'Not looked up yet. It happens within a few minutes of saving.' : 'Add a website and the logo is looked up from it.');
    const busy = (b) => { for (const x of box.querySelectorAll('button')) x.disabled = b; };
    const act = async (action, extra = {}) => {
      err.textContent = '';
      busy(true);
      try { ({ resource: r } = await api('/resource/logo', { town: t.id, id: r.id, action, ...extra })); draw(); } catch (e) { err.textContent = e.message; busy(false); }
    };
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml', hidden: true, onchange: () => {
      const f = file.files[0];
      if (!f) return;
      if (f.size > 150 * 1024) { err.textContent = `That file is ${Math.round(f.size / 1024)} KB. Use one under 150 KB (a square about 256 pixels is plenty).`; return; }
      const fr = new FileReader();
      fr.onload = () => act('upload', { image: fr.result });
      fr.readAsDataURL(f);
    } });
    const manual = r.logoStatus === 'manual' || r.logoStatus === 'off';
    box.replaceChildren(
      h('h2', {}, 'Logo'),
      h('div', { class: 'logo-row' }, logoMark(r, 56),
        h('div', {}, h('p', { class: 'muted small' }, status, r.logoChecked ? ` (${ago(r.logoChecked)})` : ''),
          h('div', { class: 'row' },
            r.website && !manual ? h('button', { type: 'button', class: 'small secondary', onclick: (e) => { e.target.textContent = 'Looking…'; act('refresh'); } }, 'Look again') : null,
            h('button', { type: 'button', class: 'small secondary', onclick: () => file.click() }, 'Upload a logo'),
            r.logoStatus !== 'off' ? h('button', { type: 'button', class: 'small secondary', onclick: () => act('off') }, 'Use the letter') : null,
            manual && r.website ? h('button', { type: 'button', class: 'small secondary', onclick: (e) => { e.target.textContent = 'Looking…'; act('auto'); } }, 'Back to automatic') : null),
          h('p', { class: 'muted small' }, 'Shown small and square next to the name on Food & drink, Shops and Lodging. Uploads: PNG, JPG, WebP or SVG, under 150 KB, at least 64 pixels.'))),
      file, err);
  };
  draw();
  box.hidden = !isBiz;
  return box;
}

async function resourcesPage(townId) {
  const d = await api(`/resources?town=${encodeURIComponent(townId)}`);
  const t = d.town;
  const stale = (r) => !r.checkedAt || Date.now() - r.checkedAt > d.staleDays * DAY;
  const byCat = (c) => d.resources.filter((r) => r.category === c);
  const err = h('p', { class: 'error', role: 'alert' });

  async function move(r, dir) {
    const list = byCat(r.category);
    const i = list.indexOf(r);
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    // Keep every other category's order; only this category's ids swap places.
    const ids = d.categories.flatMap((c) => (c.id === r.category ? list : byCat(c.id)).map((x) => x.id));
    try { await api('/resource/order', { town: t.id, ids }); route(); } catch (e) { err.textContent = e.message; }
  }

  const row = (r, i, list) => h('tr', { class: r.hidden ? 'muted' : null },
    h('td', {}, d.categories.find((c) => c.id === r.category)?.group === 'business' ? logoMark(r, 22) : null, h('a', { href: `#resource/${t.id}/${r.id}` }, r.name),
      r.emergency && r.category !== 'emergency' ? h('span', { class: 'pill live' }, 'emergency box') : null,
      r.hidden ? h('span', { class: 'pill draft' }, 'hidden') : null,
      sponsorPill(r),
      h('div', { class: 'muted small' }, [r.phone, r.website && r.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')].filter(Boolean).join(' · '))),
    h('td', { class: 'small hide-sm' }, stale(r) ? h('span', { class: 'err' }, r.checkedAt ? `Checked ${ago(r.checkedAt)}` : 'Never checked') : `Checked ${ago(r.checkedAt)}`),
    h('td', { class: 'actions' },
      h('button', { class: 'small secondary', title: 'Move up', 'aria-label': `Move ${r.name} up`, disabled: i === 0, onclick: () => move(r, -1) }, '↑'),
      h('button', { class: 'small secondary', title: 'Move down', 'aria-label': `Move ${r.name} down`, disabled: i === list.length - 1, onclick: () => move(r, 1) }, '↓'),
      h('button', { class: 'small secondary', onclick: async () => { try { await api('/resource/checked', { town: t.id, ids: [r.id] }); route(); } catch (e) { err.textContent = e.message; } } }, 'Still right')));

  const staleCount = d.resources.filter(stale).length;
  view.replaceChildren(
    h('p', {}, h('a', { href: `#town/${t.id}` }, `← ${t.name}`)),
    h('div', { class: 'row spread' }, h('h1', {}, `${t.name} resources`),
      h('a', { class: 'button secondary', href: `${siteOf(t)}/resources`, target: '_blank', rel: 'noopener' }, 'View page')),
    h('p', { class: 'muted' }, `${d.resources.length} entries. `,
      staleCount ? `${staleCount} not checked in the last ${d.staleDays} days. ` : 'All checked recently. ',
      'Entries in Emergency, or marked for the emergency box, show at the top of the page.'),
    err,
    ...d.categories.map((c) => {
      const list = byCat(c.id);
      return h('div', { class: 'card' },
        h('div', { class: 'row spread' }, h('h2', {}, c.label), h('a', { class: 'button small', href: `#new-resource/${t.id}/${c.id}` }, 'Add')),
        list.length ? h('div', { class: 'table-wrap' }, h('table', {}, h('tbody', {}, ...list.map(row)))) : h('p', { class: 'muted' }, 'Nothing here yet.'));
    }),
  );
}

async function resourcePage(townId, id, category = '') {
  const d = await api(`/resources?town=${encodeURIComponent(townId)}`);
  const t = d.town;
  const r = id ? d.resources.find((x) => String(x.id) === String(id)) : null;
  if (id && !r) throw new Error('That resource no longer exists.');
  // From "Add from a web address" on the Resources tab: its fields, or just the address for Fill with AI.
  let pre = null;
  if (!r) { try { pre = JSON.parse(sessionStorage.getItem(PREFILL_KEY) || 'null'); sessionStorage.removeItem(PREFILL_KEY); } catch { /* none */ } }
  if (pre && pre.town !== townId) pre = null;
  const v = r || { category: category || 'emergency', ...(pre?.resource || {}) };
  const err = h('p', { class: 'error', role: 'alert' });
  const input = (name, attrs = {}) => h('input', { name, value: v[name] || '', ...attrs });
  // Sponsorship: business categories only. Shows first in its category with a
  // "Sponsored" label between the two dates, then goes back to a normal listing.
  const isBiz = (cat) => d.categories.find((c) => c.id === cat)?.group === 'business';
  const plusDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
  const sponsorOn = h('input', { type: 'checkbox', name: 'sponsored', checked: !!v.sponsored });
  const sponsorFields = h('div', { class: 'grid2', hidden: !v.sponsored },
    field('Starts', input('sponsorFrom', { type: 'date', value: v.sponsorFrom || d.today })),
    field('Ends', input('sponsorUntil', { type: 'date', value: v.sponsorUntil || plusDays(d.today, 29) }), 'Last day shown as sponsored. After that it goes back to a normal listing.'),
    field('Tagline', input('sponsorTagline', { maxlength: 80, placeholder: 'Happy hour 3 to 5 daily' }), 'Optional. One short line under the name.'),
    field('Logo', input('sponsorLogo', { maxlength: 300, placeholder: 'https://example.com/logo.png' }), 'Optional. An https:// image address. Shown small.'));
  sponsorOn.addEventListener('change', () => { sponsorFields.hidden = !sponsorOn.checked; });
  const sponsorBox = h('fieldset', { class: 'sponsor-box' },
    h('legend', {}, 'Sponsored listing', v.sponsorState ? sponsorPill(v) : null),
    h('label', { class: 'check' }, sponsorOn, ' Sponsored: show first in its category with a "Sponsored" label'),
    sponsorFields);
  const f = h('form', {},
    h('div', { class: 'grid2' },
      field('Name', input('name', { required: true, maxlength: 120, placeholder: 'Telluride Regional Medical Center' })),
      field('Category', h('select', { name: 'category' }, ...d.categories.map((c) => h('option', { value: c.id, selected: v.category === c.id }, c.label)))),
      field('Phone', input('phone', { type: 'tel', maxlength: 40, placeholder: '970-728-3848' }), 'Tap-to-call on phones.'),
      field('Second phone', input('phone2', { type: 'tel', maxlength: 40, placeholder: 'After-hours line' }), 'Optional. Explain it in the note.'),
      field('Website', input('website', { maxlength: 300, placeholder: 'https://www.tellmed.org' })),
      field('Address', input('address', { maxlength: 200, placeholder: '500 W Pacific Ave, Telluride, CO 81435' }), 'Shows a Map button.'),
      field('Hours', input('hours', { maxlength: 200, placeholder: 'Daily 8 a.m. to 6 p.m.' })),
      field('Tags', input('tags', { maxlength: 80, placeholder: 'Mexican · $$' }), 'Short descriptor on the card. Mostly for businesses: cuisine, price, what they sell.'),
    ),
    field('Note', h('textarea', { name: 'note', rows: 2, maxlength: 400, placeholder: 'For the ER, call the main line and press 0.' }, v.note || '')),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'emergency', checked: !!v.emergency }), ' Also show in the Emergency box at the top'),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'hidden', checked: !!v.hidden }), ' Hide from the public page'),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'checked', checked: !r }), ' I checked this is right today'),
    sponsorBox,
    h('div', { class: 'row form-actions' },
      h('button', { type: 'submit' }, r ? 'Save' : 'Add resource'),
      r ? h('button', { type: 'button', class: 'danger', onclick: remove }, 'Delete') : null),
    err,
  );
  const catSelect = f.querySelector('select[name=category]');
  const syncSponsor = () => { sponsorBox.hidden = !isBiz(catSelect.value); };
  const logoBox = r ? logoCard(t, r, isBiz(v.category)) : null;
  catSelect.addEventListener('change', syncSponsor);
  if (logoBox) catSelect.addEventListener('change', () => { logoBox.hidden = !isBiz(catSelect.value); });
  syncSponsor();
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    const fd = new FormData(f);
    const resource = { id: r?.id, sort: r?.sort, emergency: fd.get('emergency') === 'on', hidden: fd.get('hidden') === 'on' };
    for (const k of ['name', 'category', 'phone', 'phone2', 'website', 'address', 'hours', 'note', 'tags', 'sponsorFrom', 'sponsorUntil', 'sponsorTagline', 'sponsorLogo']) resource[k] = fd.get(k);
    resource.sponsored = fd.get('sponsored') === 'on' && isBiz(resource.category);
    try {
      await api('/resource', { town: t.id, resource, checked: fd.get('checked') === 'on' });
      location.hash = `resources/${t.id}`;
    } catch (e2) { err.textContent = e2.message; }
  });
  async function remove() {
    if (!confirm(`Delete "${r.name}" from ${t.name}'s resources?`)) return;
    try { await api('/resource/delete', { town: t.id, id: r.id }); location.hash = `resources/${t.id}`; } catch (e2) { err.textContent = e2.message; }
  }
  view.replaceChildren(...[
    h('p', {}, h('a', { href: `#resources/${t.id}` }, `← ${t.name} resources`)),
    h('h1', {}, r ? r.name : `Add a resource to ${t.name}`),
    r ? h('p', { class: 'muted' }, r.checkedAt ? `Last checked ${ago(r.checkedAt)}.` : 'Never checked.') : null,
    r ? null : aiFillCard({ what: 'place', placeholder: 'https://www.example.com', start: pre?.ai ? pre.url : '',
      prompt: (u) => resourcePrompt(u, t, d.categories, catSelect.value), apply: (j, u) => applyResource(j, u, f, d.categories) }),
    h('div', { class: 'card' }, f),
    logoBox,
  ].filter(Boolean));
}

// Resources tab (and the page after Create town), "Update resources with AI": a research
// prompt for one town and category (or all), with the current entries as CSV. The
// answer is CSV in the import format, previewed before anything is saved.
function resourcesPrompt(d, townId, cat) {
  const catName = new Map(d.categories.map((c) => [c.id, c.label]));
  const isBizCat = (id) => d.categories.find((c) => c.id === id)?.group === 'business';
  const t = d.towns.find((x) => x.id === townId);
  const rows = d.resources.filter((r) => r.townId === townId && (!cat || r.category === cat));
  const cell = (v) => { const x = String(v ?? ''); return /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
  const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');
  const cols = ['id', 'town', 'category', 'name', 'phone', 'phone2', 'website', 'address', 'hours', 'note', 'tags', 'emergency', 'hidden', 'checked', 'source'];
  const csv = [cols.join(','), ...rows.map((r) => [r.id, r.townId, r.category, r.name, r.phone, r.phone2, r.website, r.address, r.hours, r.note, r.tags,
    r.emergency ? 'yes' : '', r.hidden ? 'yes' : '', day(r.checkedAt), ''].map(cell).join(','))].join('\n');
  const place = `${t.name}${t.state ? `, ${t.state}` : ''}`;
  const scope = cat ? `the "${catName.get(cat)}" category` : 'all categories';
  const today = new Date().toISOString().slice(0, 10);
  const biz = cat ? isBizCat(cat) : false;
  const civicCats = d.categories.filter((c) => c.group !== 'business').map((c) => c.id).join(', ');
  const bizCats = d.categories.filter((c) => c.group === 'business').map((c) => c.id).join(', ');
  const about = cat
    ? (biz
      ? `This category lists local businesses. Include established, currently open, locally relevant places in or right next to ${place}: the ones residents and visitors actually use. Keep it to the most useful 10 to 25. Skip chains unless they are the only option, and skip anything permanently closed.`
      : 'This category is essential civic information. Only include public agencies, utilities and essential services, not shops or restaurants.')
    : `Civic categories (${civicCats}) are essential public information: agencies, utilities and essential services only. Business categories (${bizCats}) list established, currently open local businesses residents and visitors actually use: the most useful 10 to 25 per category, no chains unless they are the only option, nothing permanently closed.`;
  return `You are helping maintain the local guide of ${siteOf(t).replace(/^https?:\/\//, '')}, a local information site for ${place}. Its Essentials tab lists emergency numbers, medical care, town and county offices, transit and parking, utilities, roads and travel, trails and outdoors, schools and the library. Its Food & drink, Shops (shops and local services) and Lodging tabs list local businesses.
${about}

Task: ${rows.length ? 'review and improve' : 'build'} the entries for ${scope} in ${place}.
1. ${rows.length ? '' : 'There are no entries yet, so skip this step. '}Check every current entry below against official, primary sources (the agency's, organization's or business's own website, a government site, or its Google Maps listing for hours and address). Fix wrong or outdated phone numbers, websites, addresses and hours.
2. Add important missing resources for ${scope}.
3. Use web search. Do not guess or fill in from memory. If you cannot confirm a value from an official source, leave that cell blank and say so in the source column.

Answer with ONLY one CSV code block (\`\`\`csv ... \`\`\`) in exactly this format, with the header row first:
${cols.join(',')}

Rules for the CSV:
- id: keep the id for existing entries. Leave it blank for new ones. Never invent an id.
- town: always "${townId}".
- category: one of ${d.categories.map((c) => c.id).join(', ')}.
- name: the official name, plainly written.
- phone, phone2: like 970-728-3848. Use phone2 only for a second line (after hours, outage line) and explain it in note.
- website: full https:// address of the official page.
- address: street, town, state and ZIP.
- hours: short and readable, like "Mon to Fri 8 a.m. to 5 p.m." or "24/7". Blank if unknown.
- note: one short sentence a resident would find useful. No marketing language.
- tags: a short descriptor, mostly for businesses: cuisine and price for food ("Mexican · $$"), what a shop sells ("Ski & bike rentals"), the kind of lodging ("Hotel · $$$"). Blank for civic entries.
- emergency: "yes" only for things someone needs in an emergency (911, dispatch, ER, poison control). Otherwise blank.
- hidden: keep the current value. Leave blank for new entries.
- checked: ${today} for entries you verified against an official source today. Otherwise keep the current value.
- source: the URL(s) you used for that row, or why a value is blank. This column is for review only and is ignored on import.
- Include every current entry, changed or not, so nothing is lost. To suggest removing one, keep it and write "suggest removing: <reason>" in source.
- Quote any cell that contains a comma.

Current entries (${rows.length}):
\`\`\`csv
${csv}
\`\`\``;
}

/** Town and category names for import previews. */
const resNames = (d) => ({
  townName: new Map(d.towns.map((t) => [t.id, `${t.name}${t.state ? `, ${t.state}` : ''}`])),
  catName: new Map(d.categories.map((c) => [c.id, c.label])),
});

/**
 * Preview a resources CSV for one town in box, with the Import button on the summary
 * line. onDone(result) runs after a successful import. Throws if the preview fails.
 */
async function importPreview({ csv, town, box, names, onDone = () => {} }) {
  const { townName, catName } = names;
  const problems = (list) => h('ul', {}, ...list.map((e) => h('li', { class: 'err' }, `Row ${e.line}${e.name ? ` (${e.name})` : ''}: ${e.error}`)));
  const r = await api('/resources/import', { csv, town, only: true, apply: false });
  const n = r.adds + r.updates;
  const msg = h('span', { class: 'small error', role: 'alert' });
  const go = n ? h('button', { type: 'button', onclick: async (e) => {
    const b = e.currentTarget;
    b.disabled = true; msg.textContent = '';
    try {
      const a = await api('/resources/import', { csv, town, only: true, apply: true });
      box.replaceChildren(...[
        h('p', { class: 'ok-msg' }, `Imported: ${a.adds} added, ${a.updates} updated.`, a.errors.length ? ` Skipped ${a.errors.length} row${a.errors.length === 1 ? '' : 's'} with problems (below): fix them in the CSV and import just those, or add them by hand.` : ''),
        a.errors.length ? problems(a.errors) : null].filter(Boolean));
      await onDone(a);
    } catch (x) { b.disabled = false; msg.textContent = x.message; }
  } }, `Import ${n} row${n === 1 ? '' : 's'}${r.errors.length ? `, skip ${r.errors.length}` : ''}`) : null;
  box.replaceChildren(...[
    h('div', { class: 'row import-summary' },
      h('p', {}, h('strong', {}, `${r.rows} row${r.rows === 1 ? '' : 's'}: ${r.adds} to add, ${r.updates} to update`), r.errors.length ? h('span', { class: 'err' }, `, ${r.errors.length} with problems (skipped)`) : null, '.'),
      go, msg),
    r.errors.length ? problems(r.errors) : null,
    r.preview.length ? h('details', {}, h('summary', {}, 'Show rows'), h('ul', { class: 'small' }, ...r.preview.map((x) => h('li', {}, `Row ${x.line}: ${x.action} "${x.name}" in ${townName.get(x.town) || x.town}, ${catName.get(x.category) || x.category}`)))) : null].filter(Boolean));
}

function aiResourcesCard(d, townId, { cat = '', title = 'Update resources with AI', onImported = () => {} } = {}) {
  const t = d.towns.find((x) => x.id === townId);
  const place = t ? `${t.name}${t.state ? `, ${t.state}` : ''}` : townId;
  const catSel = h('select', { name: 'ai-cat' }, h('option', { value: '' }, 'All categories'), ...d.categories.map((c) => h('option', { value: c.id, selected: c.id === cat }, c.label)));
  const card = aiCard({
    title,
    blurb: `${d.resources.some((r) => r.townId === townId) ? `The prompt includes ${place}'s current entries. The assistant checks them against official sources, fixes and adds entries` : `${place} has no entries yet, so the assistant builds the Essentials, Food & drink, Shops and Lodging lists from official sources`}, and answers in the import format. You see what changes before anything is saved.`,
    controls: h('div', { class: 'row ai-pick' }, h('label', { class: 'filter' }, 'Category', catSel)),
    prompt: () => resourcesPrompt(d, townId, catSel.value),
    answer: 'CSV', action: 'Preview changes',
    onAnswer: (text, out, clear) => importPreview({ csv: aiCsv(text), town: townId, box: out, names: resNames(d), onDone: async (r) => { clear(); await onImported(r); } }),
  });
  catSel.addEventListener('change', card.refresh);
  return card;
}

// ---------- all resources (every town) ----------
// One list across towns with filters and search, plus CSV export and import.
const RES_FILTER_KEYS = ['town', 'cat', 'status', 'q'];
const RES_STATUS = [['', 'Any status'], ['stale', 'Needs checking'], ['never', 'Never checked'], ['hidden', 'Hidden'], ['emergency', 'In the emergency box'], ['sponsored', 'Sponsored (any)'], ['sponsor-active', 'Sponsored now'], ['sponsor-ended', 'Sponsorship ended']];
let resFilters = { town: '', cat: '', status: '', q: '' };
function readResFilters(query) {
  const p = new URLSearchParams(query);
  const fromUrl = RES_FILTER_KEYS.some((k) => p.has(k));
  const saved = store.get('buzz-admin-res-filters') || {};
  for (const k of RES_FILTER_KEYS) resFilters[k] = String((fromUrl ? p.get(k) : saved[k]) || '');
}
function saveResFilters() {
  store.set('buzz-admin-res-filters', resFilters);
  const p = new URLSearchParams();
  for (const k of RES_FILTER_KEYS) if (resFilters[k]) p.set(k, resFilters[k]);
  const qs = p.toString();
  history.replaceState(null, '', `#all-resources${qs ? `?${qs}` : ''}`);
}

// Resources tab, "Add from a web address": paste a business's or office's web address,
// the server reads the page (its schema.org details, page tags and text; no AI), and the
// fields come back for a preview you can edit before pressing Add. Sites that block our
// server, or pages that say too little, hand over to Fill with AI on the Add page.
const PREFILL_KEY = 'resource-prefill';
function urlAddCard(d, townId, { cat = '', onAdded = () => {} } = {}) {
  const t = d.towns.find((x) => x.id === townId) || { id: townId, name: townId };
  const url = h('input', { type: 'url', placeholder: 'https://www.example.com', autocomplete: 'off', 'aria-label': 'Web address of the place' });
  const go = h('button', { type: 'submit' }, 'Look up');
  const out = h('div', { class: 'url-out' });
  const handOff = (resource, ai) => {
    try { sessionStorage.setItem(PREFILL_KEY, JSON.stringify({ town: townId, url: url.value.trim(), resource, ai })); } catch { /* private mode */ }
    location.hash = `new-resource/${townId}/${resource?.category || cat || 'services'}`;
  };
  const aiButton = (label = 'Fill with AI instead') => h('button', { type: 'button', class: 'secondary', onclick: () => handOff(null, true) }, label);

  async function lookUp(e) {
    e.preventDefault();
    const typed = url.value.trim();
    if (!typed) { out.replaceChildren(h('p', { class: 'error' }, 'Type or paste a web address first.')); url.focus(); return; }
    go.disabled = true; go.textContent = 'Reading the page…';
    out.replaceChildren(h('p', { class: 'muted small', role: 'status' }, 'Reading the page and its contact page. This takes a few seconds.'));
    try {
      const res = await api(`/resource-from-url?url=${encodeURIComponent(typed)}`);
      showPreview(res);
    } catch (x) {
      out.replaceChildren(h('div', { class: 'url-fail', role: 'alert' },
        h('p', { class: 'error' }, x.message),
        h('div', { class: 'row' }, aiButton(), h('button', { type: 'button', class: 'secondary', onclick: () => handOff({ website: /^https?:/i.test(typed) ? typed : `https://${typed}` }, false) }, 'Type it in by hand'))));
    } finally { go.disabled = false; go.textContent = 'Look up'; }
  }

  function showPreview(res) {
    const r = { category: cat || 'services', ...res.resource };
    const filled = ['name', 'phone', 'address', 'hours'].filter((k) => r[k]).length;
    const input = (name, attrs = {}) => h('input', { name, value: r[name] || '', ...attrs });
    const tag = (k) => (res.found[k] ? h('span', { class: 'found', title: `From ${res.found[k]}` }, '✓') : h('span', { class: 'found none', title: 'Not on the page' }, '–'));
    const lab = (label, k, el) => h('label', {}, h('span', {}, label, ' ', tag(k)), el);
    const form = h('form', { class: 'url-form' },
      h('div', { class: 'grid2' },
        lab('Name', 'name', input('name', { required: true, maxlength: 120 })),
        lab('Category', 'category', h('select', { name: 'category' }, ...d.categories.map((c) => h('option', { value: c.id, selected: r.category === c.id }, c.label)))),
        lab('Phone', 'phone', input('phone', { type: 'tel', maxlength: 40 })),
        lab('Website', 'website', input('website', { maxlength: 300 })),
        lab('Address', 'address', input('address', { maxlength: 200 })),
        lab('Hours', 'hours', input('hours', { maxlength: 200 })),
        lab('Tags', 'tags', input('tags', { maxlength: 80, placeholder: 'Mexican · $$' }))),
      lab('Note', 'note', h('textarea', { name: 'note', rows: 2, maxlength: 400 }, r.note || '')),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'checked' }), ' I checked this is right today'));
    const preview = h('div', { class: 'url-preview', 'aria-live': 'polite' });
    const val = (k) => (form.elements[k].value || '').trim();
    const host = (u) => u.replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '');
    // Roughly how the listing looks on the town's page.
    const draw = () => {
      const catLabel = d.categories.find((c) => c.id === val('category'))?.label || '';
      const btns = [val('phone') && h('span', { class: 'res-btn call' }, `📞 ${val('phone')}`), val('website') && h('span', { class: 'res-btn' }, host(val('website'))), val('address') && h('span', { class: 'res-btn' }, 'Map')].filter(Boolean);
      preview.replaceChildren(
        h('p', { class: 'muted small' }, `Preview on ${t.name}'s ${catLabel || 'page'}`),
        h('div', { class: 'res-card' },
          h('p', { class: 'res-name' }, val('name') || 'No name yet'),
          val('tags') ? h('p', { class: 'res-tags' }, val('tags')) : null,
          val('address') ? h('p', { class: 'res-line' }, val('address')) : null,
          val('hours') ? h('p', { class: 'res-line' }, `🕒 ${val('hours')}`) : null,
          val('note') ? h('p', { class: 'res-note' }, val('note')) : null,
          btns.length ? h('div', { class: 'res-btns' }, ...btns) : null));
    };
    form.addEventListener('input', draw);
    form.addEventListener('change', draw);
    draw();

    const dupOf = () => {
      const digits = val('phone').replace(/\D/g, '');
      const site = host(val('website'));
      return d.resources.find((x) => x.townId === townId && ((digits.length >= 10 && x.phone.replace(/\D/g, '') === digits) || (site && x.website && host(x.website) === site && x.name.toLowerCase() === val('name').toLowerCase())));
    };
    const dup = dupOf();
    const msg = h('p', { class: 'error', role: 'alert' });
    const add = h('button', { type: 'button', onclick: async () => {
      msg.textContent = '';
      if (!val('name')) { msg.textContent = 'Give it a name first.'; form.elements.name.focus(); return; }
      const resource = { emergency: !!r.emergency, hidden: false };
      for (const k of ['name', 'category', 'phone', 'website', 'address', 'hours', 'tags', 'note']) resource[k] = val(k);
      add.disabled = true;
      try {
        await api('/resource', { town: townId, resource, checked: form.elements.checked.checked });
        url.value = '';
        out.replaceChildren(h('p', { class: 'ok-msg' }, `Added ${resource.name} under ${d.categories.find((c) => c.id === resource.category)?.label}. `,
          h('span', { class: 'muted small' }, 'Paste another address to keep going.')));
        await onAdded();
      } catch (x) { msg.textContent = x.message; add.disabled = false; }
    } }, 'Add resource');
    const more = h('button', { type: 'button', class: 'secondary', onclick: () => {
      const resource = {};
      for (const k of ['name', 'category', 'phone', 'website', 'address', 'hours', 'tags', 'note']) resource[k] = val(k);
      handOff(resource, false);
    } }, 'Open the full form');
    out.replaceChildren(
      h('p', { class: filled >= 2 ? 'ok-msg small' : 'small' },
        filled >= 2 ? `Found ${filled} of name, phone, address and hours on the page.` : 'The page didn\'t say much. Fill in the rest, or let an AI assistant look it up.',
        res.missing.length ? h('span', { class: 'muted' }, ` Not found: ${res.missing.join(', ')}.`) : null),
      dup ? h('p', { class: 'warn-msg small' }, `Already listed? ${t.name} has `, h('a', { href: `#resource/${townId}/${dup.id}` }, dup.name), ' with the same phone or website.') : null,
      h('div', { class: 'url-result' }, form, preview),
      h('div', { class: 'row form-actions' }, add, more, filled >= 2 ? null : aiButton('Fill with AI'),
        h('button', { type: 'button', class: 'link', onclick: () => out.replaceChildren() }, 'Cancel')),
      msg);
  }

  return h('div', { class: 'card url-card' },
    h('h2', {}, 'Add from a web address'),
    h('p', { class: 'muted small' }, 'Paste a business or office web address. The page is read for its name, phone, address, hours and category, then you check the preview and add it.'),
    h('form', { class: 'row url-row', novalidate: true, onsubmit: lookUp }, url, go),
    out);
}

async function allResourcesPage() {
  const d = await api('/all-resources');
  const townName = new Map(d.towns.map((t) => [t.id, `${t.name}${t.state ? `, ${t.state}` : ''}`]));
  const catName = new Map(d.categories.map((c) => [c.id, c.label]));
  const stale = (r) => !r.checkedAt || Date.now() - r.checkedAt > d.staleDays * DAY;
  // One town at a time: the last one used, else the town with the most entries.
  const count = (id) => d.resources.filter((r) => r.townId === id).length;
  if (!townName.has(resFilters.town)) resFilters.town = [...d.towns].sort((a, b) => count(b.id) - count(a.id))[0]?.id || '';
  const f = resFilters;
  saveResFilters();
  const err = h('p', { class: 'error', role: 'alert' });
  const results = h('div');

  const sel = (key, label, options) => h('label', { class: 'filter' }, label,
    h('select', { name: key, onchange: (e) => { f[key] = e.target.value; saveResFilters(); render(); } },
      ...options.map(([v, text]) => h('option', { value: v, selected: f[key] === v }, text))));
  const q = h('input', { type: 'search', value: f.q, placeholder: 'Name, phone, address, note', autocomplete: 'off' });
  q.addEventListener('input', () => { f.q = q.value.trim(); saveResFilters(); render(); });
  const bar = h('div', { class: 'filters card', role: 'search' },
    sel('cat', 'Category', [['', 'All categories'], ...d.categories.map((c) => [c.id, c.label])]),
    sel('status', 'Status', RES_STATUS),
    h('label', { class: 'filter grow' }, 'Search', q),
    h('button', { type: 'button', class: 'small secondary', onclick: () => {
      Object.assign(f, { cat: '', status: '', q: '' });
      bar.querySelectorAll('select').forEach((x) => { x.value = ''; });
      q.value = ''; saveResFilters(); render();
    } }, 'Clear'));


  function matches(r) {
    if (f.town && r.townId !== f.town) return false;
    if (f.cat && r.category !== f.cat) return false;
    if (f.status === 'stale' && !stale(r)) return false;
    if (f.status === 'never' && r.checkedAt) return false;
    if (f.status === 'hidden' && !r.hidden) return false;
    if (f.status === 'emergency' && !(r.emergency || r.category === 'emergency')) return false;
    if (f.status === 'sponsored' && !r.sponsored) return false;
    if (f.status === 'sponsor-active' && r.sponsorState !== 'active') return false;
    if (f.status === 'sponsor-ended' && r.sponsorState !== 'ended') return false;
    if (f.q) {
      const hay = [r.name, r.phone, r.phone2, r.phone.replace(/\D/g, ''), r.website, r.address, r.hours, r.note, r.tags, townName.get(r.townId), catName.get(r.category)].join(' ').toLowerCase();
      if (!f.q.toLowerCase().split(/\s+/).every((w) => hay.includes(w))) return false;
    }
    return true;
  }

  function render() {
    const rows = d.resources.filter(matches);
    const staleN = rows.filter(stale).length;
    results.replaceChildren(
      h('p', { class: 'summary' }, `${rows.length} of ${count(f.town)} resources`, staleN ? h('span', { class: 'err' }, ` · ${staleN} need checking`) : null,
        rows.length && staleN ? h('button', { class: 'small secondary', onclick: async () => {
          const ids = rows.filter(stale).map((r) => r.id);
          const byTown = new Map();
          for (const r of rows.filter(stale)) byTown.set(r.townId, [...(byTown.get(r.townId) || []), r.id]);
          if (!confirm(`Mark ${ids.length} shown resource${ids.length === 1 ? '' : 's'} as checked today?`)) return;
          try { for (const [town, list] of byTown) await api('/resource/checked', { town, ids: list }); route(); } catch (e) { err.textContent = e.message; }
        } }, 'Mark shown as checked') : null),
      rows.length ? h('div', { class: 'card table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Resource'), f.town ? null : h('th', {}, 'Town'), h('th', { class: 'hide-sm' }, 'Category'), h('th', { class: 'hide-sm' }, 'Contact'), h('th', {}, 'Checked'))),
        h('tbody', {}, ...rows.map((r) => h('tr', { class: r.hidden ? 'muted' : null },
          h('td', {}, d.categories.find((c) => c.id === r.category)?.group === 'business' ? logoMark(r, 22) : null, h('a', { href: `#resource/${r.townId}/${r.id}` }, r.name),
            r.emergency && r.category !== 'emergency' ? h('span', { class: 'pill live' }, 'emergency box') : null,
            r.hidden ? h('span', { class: 'pill draft' }, 'hidden') : null,
            sponsorPill(r),
            r.sponsored ? h('div', { class: 'muted small' }, `Sponsored ${r.sponsorFrom} to ${r.sponsorUntil}`) : null,
            r.hours ? h('div', { class: 'muted small' }, `🕒 ${r.hours}`) : null),
          f.town ? null : h('td', { class: 'small' }, townName.get(r.townId) || r.townId),
          h('td', { class: 'small hide-sm' }, catName.get(r.category) || r.category),
          h('td', { class: 'small hide-sm' }, [r.phone, r.website && r.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')].filter(Boolean).join(' · ')),
          h('td', { class: 'small' }, stale(r) ? h('span', { class: 'err' }, r.checkedAt ? ago(r.checkedAt) : 'Never') : ago(r.checkedAt))))))) :
        h('div', { class: 'card' }, h('p', { class: 'muted' }, count(f.town) ? 'No resources match the filters.' : 'No resources yet. Add one, or use Update resources with AI below the filters.')),
    );
  }

  // CSV import: pick a file, preview what would change, then import.
  const importBox = h('div');
  const file = h('input', { type: 'file', accept: '.csv,text/csv' });
  const paste = h('textarea', { rows: 6, placeholder: 'Or paste CSV here. A ```csv code block is fine.', spellcheck: 'false', class: 'mono' });
  async function runImport() {
    err.textContent = '';
    const pasted = paste.value.trim();
    const fl = file.files[0];
    if (!pasted && !fl) { err.textContent = 'Choose a CSV file or paste CSV first.'; return; }
    if (!pasted && fl.size > 400 * 1024) { err.textContent = 'That file is too big (400 KB at most).'; return; }
    const csv = pasted ? aiCsv(pasted) : await fl.text();
    try {
      await importPreview({ csv, town: f.town, box: importBox, names: resNames(d), onDone: async () => { file.value = ''; paste.value = ''; await reload(); } });
    } catch (e) { err.textContent = e.message; }
  }
  async function reload() { d.resources = (await api('/all-resources')).resources; render(); }

  view.replaceChildren(
    h('div', { class: 'row spread' }, h('h2', {}, 'Resources'),
      h('span', {},
        h('a', { class: 'button', href: `#add/${f.town}/place` }, '+ Quick add'), ' ',
        h('a', { class: 'button secondary', href: `#new-resource/${f.town}/${f.cat || 'emergency'}` }, 'Add resource'), ' ',
        h('a', { class: 'button secondary', href: `/api/admin/resources/export?town=${encodeURIComponent(f.town)}` }, 'Export CSV'))),
    h('p', { class: 'muted' }, `What shows on ${townName.get(f.town)}'s Essentials, Food & drink, Shops and Lodging tabs. Entries not checked in ${d.staleDays} days show in red. `,
      h('a', { href: '/api/admin/resources/export', class: 'small' }, 'Export every town as one CSV')),
    urlAddCard(d, f.town, { cat: f.cat, onAdded: reload }),
    bar, err, aiResourcesCard(d, f.town, { cat: f.cat, onImported: reload }), results,
    h('div', { class: 'card' }, h('h2', {}, 'Import from a spreadsheet'),
      h('p', { class: 'muted small' }, `Export a CSV, edit it in Excel, Numbers or Google Sheets, then import it here. Rows with an id update that resource; rows without one are added. Rows go to ${townName.get(f.town)} (rows for another town are skipped).`, ' Category can be the id (medical) or the name (Medical). Nothing changes until you press Import; rows with problems are skipped.'),
      h('div', { class: 'row' }, file, h('button', { type: 'button', class: 'secondary', onclick: runImport }, 'Preview')),
      paste,
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'secondary', onclick: runImport }, 'Preview pasted CSV')),
      importBox),
  );
  render();
}

route();

// ---------- people ----------
// Admins and editors with their own sign-in. Adding someone emails them a one-time setup
// link (when sending is on) and shows it to copy too. A new link resets a forgotten password.
function myPasswordCard() {
  const msg = h('p', { class: 'ok-msg small', role: 'status' });
  const err = h('p', { class: 'error', role: 'alert' });
  const pwInput = (name, auto) => h('input', { type: 'password', name, autocomplete: auto, required: true });
  const f = h('form', {},
    h('input', { type: 'email', name: 'email', autocomplete: 'username', value: ME.email, hidden: true }),
    field('Current password', pwInput('current', 'current-password')),
    h('div', { class: 'grid2' },
      field('New password', pwInput('next', 'new-password'), 'At least 10 characters.'),
      field('New password again', pwInput('again', 'new-password'))),
    h('div', { class: 'row' }, h('button', { type: 'submit' }, 'Change my password')), err, msg);
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = ''; msg.textContent = '';
    if (f.next.value !== f.again.value) { err.textContent = "The two new passwords don't match."; return; }
    try {
      await api('/my-password', { current: f.current.value, next: f.next.value });
      f.reset();
      msg.textContent = 'Password changed. Your other devices are signed out; this one stays signed in.';
    } catch (x) { err.textContent = x.message; }
  });
  return h('div', { class: 'card' }, h('h2', {}, 'Your password'),
    h('p', { class: 'muted small' }, `You sign in as ${ME.email}. Forgot it? Ask an admin for a new setup link.`), f);
}

async function myAccountPage() {
  const towns = await adminTowns();
  view.replaceChildren(
    h('h1', {}, 'My account'),
    h('div', { class: 'card' }, h('h2', {}, ME.name),
      h('p', {}, `Editor for ${towns.map(townLabel).join(', ') || 'no towns yet'}.`),
      h('p', { class: 'muted small' }, 'You can change feeds, resources and settings for these towns. An admin can add more towns or change your access.')),
    myPasswordCard());
}

const ROLE_WORD = { admin: 'Admin', editor: 'Editor' };
const STATUS_WORD = { active: 'Signed up', invited: 'Setup link sent', 'link-expired': 'Link expired' };
function setupLinkBox(url, person, emailed = false) {
  const input = h('input', { type: 'text', readonly: true, value: url, class: 'grow', onfocus: (e) => e.target.select() });
  const copied = h('span', { class: 'ok-msg small', role: 'status' });
  const copyRow = h('div', { class: 'row' }, input, h('button', { type: 'button', class: emailed ? 'secondary' : '', onclick: async () => {
    try { await navigator.clipboard.writeText(url); copied.textContent = 'Copied.'; } catch { input.select(); copied.textContent = 'Select and copy it.'; }
  } }, 'Copy link'), copied);
  if (!emailed) {
    return h('div', { class: 'card setup-link' },
      h('h2', {}, `Setup link for ${person.name}`),
      h('p', { class: 'small' }, "We couldn't email it from here, so send it to them by text or email. It works once and lasts 7 days. It lets them pick a password, then they sign in with their email."),
      copyRow);
  }
  // Emailed: the email is the main thing; the raw link stays one tap away for spam trouble.
  const sending = h('span', { class: 'muted small', role: 'status' });
  return h('div', { class: 'card setup-link' },
    h('h2', {}, `✓ Setup email sent to ${person.name}`),
    h('p', { class: 'small' }, `We emailed ${person.email} a link to pick a password. It works once and lasts 7 days.`),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'secondary small', onclick: async (e) => {
        e.target.disabled = true; sending.textContent = 'Sending…';
        try { const r = await api('/people/link', { id: person.id }); peoplePage(setupLinkBox(r.setupUrl, person, r.emailed)); } catch (x) { sending.textContent = x.message; e.target.disabled = false; }
      } }, 'Send again'), sending),
    h('details', { class: 'setup-copy' }, h('summary', { class: 'small' }, "Didn't get it? Copy the link instead"),
      h('p', { class: 'muted small' }, 'Send it by text or another email. Sending again makes a new link, and the old one stops working.'), copyRow));
}

async function peoplePage(flash = null) {
  const { people, towns, me } = await api('/people');
  const townName = Object.fromEntries(towns.map((t) => [t.id, townLabel(t)]));
  const day = (t) => (t ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');

  function form(p = null) {
    const err = h('p', { class: 'error', role: 'alert' });
    const roleSel = h('select', { name: 'role' }, h('option', { value: 'editor' }, 'Editor: only the towns ticked below'),
      h('option', { value: 'admin' }, 'Admin: every town, People and Admin settings'));
    roleSel.value = p?.role || 'editor';
    const townBoxes = h('fieldset', { class: 'town-checks' }, h('legend', {}, 'Towns they can edit'),
      ...towns.map((t) => h('label', { class: 'check' },
        h('input', { type: 'checkbox', name: 'towns', value: t.id, checked: !!p?.towns.includes(t.id) }), ' ', townLabel(t))));
    const sync = () => { townBoxes.hidden = roleSel.value !== 'editor'; };
    roleSel.addEventListener('change', sync);
    sync();
    const f = h('form', {},
      h('div', { class: 'grid2' },
        field('Name', h('input', { name: 'name', required: true, maxlength: 80, value: p?.name || '' })),
        field('Email', h('input', { name: 'email', type: 'email', required: true, value: p?.email || '' }), 'They sign in with this.')),
      field('Role', roleSel), townBoxes,
      h('div', { class: 'row' }, h('button', { type: 'submit' }, p ? 'Save' : 'Add and email setup link'),
        h('button', { type: 'button', class: 'secondary', onclick: () => peoplePage() }, 'Cancel')), err);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      const person = { id: p?.id, name: f.elements.name.value, email: f.elements.email.value, role: roleSel.value,
        towns: [...f.querySelectorAll('input[name=towns]:checked')].map((x) => x.value) };
      try {
        const r = await api('/people', { person });
        peoplePage(r.setupUrl ? setupLinkBox(r.setupUrl, r.person, r.emailed) : h('p', { class: 'ok-msg' }, `Saved ${r.person.name}.`));
      } catch (x) { err.textContent = x.message; }
    });
    return h('div', { class: 'card' }, h('h2', {}, p ? `Edit ${p.name}` : 'Add a person'), f);
  }

  const row = (p) => h('li', {},
    h('span', { class: 'grow' }, h('strong', {}, p.name), p.id === me ? h('span', { class: 'muted small' }, ' (you)') : null,
      h('div', { class: 'muted small' }, p.email),
      h('div', { class: 'small' }, p.role === 'admin' ? 'Every town' : p.towns.map((id) => townName[id] || id).join(', ') || 'No towns'),
      h('div', { class: 'muted small' }, p.lastLogin ? `Last signed in ${ago(p.lastLogin)}` : `Added ${day(p.createdAt)}${p.createdBy ? ` by ${p.createdBy}` : ''}`)),
    h('span', { class: `pill ${p.role === 'admin' ? 'live' : 'kind'}` }, ROLE_WORD[p.role]),
    h('span', { class: `pill ${p.status === 'active' ? 'on' : 'off'}` }, STATUS_WORD[p.status]),
    h('span', { class: 'row' },
      h('button', { type: 'button', class: 'secondary small', onclick: () => { slot.replaceChildren(form(p)); slot.scrollIntoView({ behavior: 'smooth' }); } }, 'Edit'),
      h('button', { type: 'button', class: 'secondary small', title: 'For a first sign-in or a forgotten password', onclick: async () => {
        try { const r = await api('/people/link', { id: p.id }); peoplePage(setupLinkBox(r.setupUrl, p, r.emailed)); } catch (x) { alertBox(x.message); }
      } }, p.status === 'active' ? 'Reset password link' : 'New setup link'),
      p.id === me ? null : h('button', { type: 'button', class: 'danger small', onclick: async () => {
        if (!confirm(`Remove ${p.name}? They are signed out right away and can't sign in again.`)) return;
        try { await api('/people/delete', { id: p.id }); peoplePage(h('p', { class: 'ok-msg' }, `Removed ${p.name}.`)); } catch (x) { alertBox(x.message); }
      } }, 'Remove')));

  const slot = h('div', {});
  view.replaceChildren(
    h('div', { class: 'row spread' }, h('h1', {}, 'People'),
      h('button', { type: 'button', onclick: () => { slot.replaceChildren(form()); slot.querySelector('input')?.focus(); } }, 'Add a person')),
    h('p', { class: 'muted' }, 'People who sign in with their own email and password. Admins can do everything. Editors only see and change the towns you give them, and their changes go live right away. The main admin password keeps working too.'),
    ...(flash ? [flash] : []), slot,
    people.length ? h('div', { class: 'card' }, h('ul', { class: 'towns-list people-list' }, ...people.map(row)))
      : h('div', { class: 'card' }, h('p', { class: 'muted' }, 'Nobody yet. Add a person to get a setup link you can send them.')),
  );
}

// ---------- feedback inbox ----------
// Messages sent with the site's own form (/feedback on every town site and thetown.buzz).
const FB_KIND = { feedback: 'Feedback', problem: 'Problem', resource: 'Suggested place', town: 'Suggested town' };
function setFeedbackCount(n) {
  const el = document.getElementById('feedback-count');
  if (!el) return;
  el.hidden = !n;
  el.textContent = n ? String(n) : '';
}

async function feedbackPage(query = '') {
  const status = new URLSearchParams(query).get('status') || 'new';
  const { items, towns } = await api(`/feedback${status === 'all' ? '' : `?status=${status}`}`);
  const byId = Object.fromEntries(towns.map((t) => [t.id, t]));
  const townName = (id) => (id === 'hub' ? 'thetown.buzz' : byId[id] ? townLabel(byId[id]) : id);
  const siteOf = (id) => (id === 'hub' ? 'https://thetown.buzz' : (byId[id]?.url || '').replace(/\/$/, ''));
  const when = (t) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  const act = async (path, body) => {
    try { const r = await api(path, body); setFeedbackCount(r.feedbackNew); feedbackPage(query); } catch (x) { alertBox(x.message); }
  };
  const row = (f) => h('li', { class: `fb-item ${f.status}` },
    h('div', { class: 'row spread' },
      h('span', {}, h('span', { class: `pill ${f.kind === 'problem' ? 'off' : 'kind'}` }, FB_KIND[f.kind] || f.kind), ' ',
        h('strong', {}, townName(f.town))),
      h('span', { class: 'muted small' }, `${when(f.createdAt)} · ${ago(f.createdAt)}`)),
    h('p', { class: 'fb-msg' }, f.message),
    (f.name || f.email || f.page) ? h('p', { class: 'muted small' },
      f.name ? `From ${f.name}` : 'From someone',
      f.email ? [' · ', h('a', { href: `mailto:${f.email}?subject=${encodeURIComponent('Re: your feedback')}` }, f.email)] : ' · no email',
      f.page ? [' · on ', h('a', { href: siteOf(f.town) + f.page, target: '_blank', rel: 'noopener' }, f.page)] : null) : null,
    h('div', { class: 'row' },
      f.status === 'new'
        ? h('button', { type: 'button', class: 'small', onclick: () => act('/feedback/status', { id: f.id, status: 'done' }) }, 'Mark done')
        : h('button', { type: 'button', class: 'secondary small', onclick: () => act('/feedback/status', { id: f.id, status: 'new' }) }, 'Mark new'),
      h('button', { type: 'button', class: 'danger small', onclick: () => {
        if (confirm('Delete this message for good?')) act('/feedback/delete', { id: f.id });
      } }, 'Delete')));

  const tab = (k, label) => h('a', { href: `#feedback?status=${k}`, class: 'town-tab', 'aria-current': k === status ? 'page' : null }, label);
  view.replaceChildren(
    h('h1', {}, 'Feedback'),
    h('p', { class: 'muted' }, "Messages from the Feedback, Report a problem and Suggest buttons on the sites. They're kept on this server only. Mark one done when it's handled."),
    h('nav', { class: 'town-tabs' }, tab('new', 'New'), tab('done', 'Done'), tab('all', 'All')),
    items.length ? h('ul', { class: 'fb-list' }, ...items.map(row))
      : h('div', { class: 'card' }, h('p', { class: 'muted' }, status === 'new' ? 'Nothing new. You’re all caught up.' : 'No messages here yet.')));
}

// ---------- the Daily Buzz email ----------
// Per town: on/off, send time, subscriber counts, preview and a test send. Then the send
// log and the list of sign-ups. Sending itself is set up in the server's .env (Resend).
const SUB_STATUS = { active: 'Subscribed', pending: 'Waiting to confirm', unsubscribed: 'Unsubscribed', bounced: 'Bounced', complained: 'Marked as spam' };
async function emailPage(query = '') {
  const d = await api('/email');
  const byId = Object.fromEntries(d.towns.map((t) => [t.id, t]));
  const when = (t) => (t ? new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
  const filter = new URLSearchParams(query).get('show') || 'active';
  const refresh = () => emailPage(query);
  const save = async (town, change) => { try { await api('/email/town', { town, ...change }); refresh(); } catch (x) { alertBox(x.message); } };

  const testTo = h('input', { type: 'email', value: d.me || '', placeholder: 'you@example.com', 'aria-label': 'Send tests to' });
  const status = h('div', { class: 'card' },
    h('h2', {}, 'Sending'),
    h('p', {}, d.live ? h('span', { class: 'pill on' }, 'Resend on') : h('span', { class: 'pill off' }, 'Not sending yet'), ' ',
      d.live ? `Emails go out from ${d.from}, replies to ${d.replyTo}.` : 'RESEND_API_KEY is not in the server’s .env, so emails only go to the server log and the sign-up box stays hidden.'),
    d.postalAddress ? h('p', { class: 'muted small' }, `Mailing address in every email: ${d.postalAddress}`)
      : h('p', { class: 'error' }, 'EMAIL_POSTAL_ADDRESS is missing from .env. Daily emails will not go out without it (US law requires a mailing address in every newsletter). Tests still work.'),
    d.webhook ? null : h('p', { class: 'muted small' }, 'RESEND_WEBHOOK_SECRET is not set, so bounces and spam complaints are only handled by Resend itself (it stops delivering to them) and this list won’t show them.'),
    h('label', { class: 'row' }, 'Send tests to ', testTo));

  const hourLabel = (hm) => { const [hh, mm] = String(hm || '').split(':').map(Number); return Number.isFinite(hh) ? `${hh % 12 || 12}${mm ? `:${String(mm).padStart(2, '0')}` : ''} ${hh < 12 ? 'AM' : 'PM'}` : ''; };
  const townRow = (t) => {
    const c = t.counts || {};
    const split = Object.entries(t.byTime || {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, n]) => `${hourLabel(k)}: ${n}`).join(' · ');
    const time = h('input', { type: 'time', value: t.time, step: 300, 'aria-label': `Send time for ${t.name}`, onchange: (e) => save(t.id, { time: e.target.value }) });
    return h('tr', {},
      h('td', {}, h('strong', {}, townLabel(t)), t.status === 'draft' ? h('span', { class: 'pill draft' }, 'Draft') : null,
        h('div', { class: 'muted small' }, t.status === 'draft' ? 'Drafts never send or show the sign-up box.' : t.open ? 'Sign-up box is on the site.' : !t.on ? 'Off: no sign-up box, nothing sent.' : 'Sign-up box appears once Resend is set up.')),
      h('td', {}, h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: t.on, onchange: (e) => save(t.id, { on: e.target.checked }) }), t.on ? 'On' : 'Off')),
      h('td', {}, time, h('div', { class: 'muted small' }, t.tz.replace('America/', '').replace('_', ' '))),
      h('td', {}, String(c.active || 0), split ? h('div', { class: 'muted small' }, split) : null, c.pending ? h('div', { class: 'muted small' }, `${c.pending} waiting to confirm`) : null),
      h('td', { class: 'small' }, t.lastSent ? `${when(t.lastSent)}` : 'Not yet'),
      h('td', {}, h('div', { class: 'row' },
        h('a', { class: 'button secondary small', href: `/api/admin/email/preview?town=${encodeURIComponent(t.id)}`, target: '_blank', rel: 'noopener' }, 'Preview'),
        h('button', { type: 'button', class: 'small', onclick: async (e) => {
          const b = e.target;
          b.disabled = true; b.textContent = 'Sending…';
          try {
            const r = await api('/email/test', { town: t.id, to: testTo.value.trim() });
            const to = testTo.value.trim();
            await refresh();
            alertBox(r.live ? `Sent "${r.subject}" to ${to}.` : `Built "${r.subject}". Resend isn't set up yet, so it only went to the server log.`);
          } catch (x) { alertBox(x.message); b.disabled = false; b.textContent = 'Send test'; }
        } }, 'Send test'))));
  };
  const townsCard = h('div', { class: 'card' },
    h('h2', {}, 'Towns'),
    h('p', { class: 'muted small' }, 'Each subscriber picks when their email arrives: 5, 6, 7 or 8 AM in the town’s own time zone (new sign-ups start on 7 AM). Default time is for people who signed up before they could pick, and for the Facebook post. Subscribers shows how many get it at each time.'),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ...['Town', 'Email', 'Default time', 'Subscribers', 'Last sent', ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, ...d.towns.filter((t) => t.status !== 'draft').concat(d.towns.filter((t) => t.status === 'draft')).map(townRow)))));

  // Facebook: the same Buzz as a short post on each town's Page (src/facebook.js).
  const fb = Object.fromEntries((d.facebook || []).map((f) => [f.id, f]));
  const fbSave = async (town, on) => { try { await api('/email/facebook/town', { town, on }); refresh(); } catch (x) { alertBox(x.message); } };
  const fbOut = h('pre', { class: 'fb-preview', hidden: true });
  const fbRow = (t) => {
    const f = fb[t.id] || {};
    const busy = (b, label, fn) => async () => { b.disabled = true; const was = b.textContent; b.textContent = label; try { await fn(); } catch (x) { alertBox(x.message); } b.disabled = false; b.textContent = was; };
    const previewBtn = h('button', { type: 'button', class: 'secondary small' }, 'Preview');
    previewBtn.onclick = busy(previewBtn, 'Building…', async () => {
      const r = await api(`/email/facebook/preview?town=${encodeURIComponent(t.id)}`);
      fbOut.hidden = false;
      fbOut.textContent = r.message || 'Nothing to post yet.';
      fbOut.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    const checkBtn = h('button', { type: 'button', class: 'secondary small', disabled: !f.connected }, 'Check Page');
    checkBtn.onclick = busy(checkBtn, 'Checking…', async () => {
      const r = await api('/email/facebook/check', { town: t.id });
      alertBox(`Connected to the Facebook Page "${r.name}"${r.link ? ` (${r.link})` : ''}.`);
    });
    const postBtn = h('button', { type: 'button', class: 'small', disabled: !f.connected }, 'Post now');
    postBtn.onclick = async () => {
      if (!confirm(`Post today's ${t.name} Daily Buzz to its Facebook Page now? Everyone who follows the Page can see it.`)) return;
      await busy(postBtn, 'Posting…', async () => { await api('/email/facebook/post', { town: t.id }); await refresh(); alertBox(`Posted to ${t.name}'s Facebook Page.`); })();
    };
    return h('tr', {},
      h('td', {}, h('strong', {}, townLabel(t)), t.status === 'draft' ? h('span', { class: 'pill draft' }, 'Draft') : null),
      h('td', {}, f.connected ? h('span', { class: 'pill on' }, 'Connected') : h('span', { class: 'muted small' }, `Add ${f.env?.id || ''} and ${f.env?.token || ''} to .env`)),
      h('td', {}, h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: !!f.on, disabled: !f.connected, onchange: (e) => fbSave(t.id, e.target.checked) }), f.on ? `Daily at ${t.time}` : 'Off')),
      h('td', { class: 'small' }, f.lastPosted ? when(f.lastPosted) : 'Not yet'),
      h('td', {}, h('div', { class: 'row' }, previewBtn, checkBtn, postBtn)));
  };
  const fbTowns = d.towns.filter((t) => fb[t.id]?.connected || t.status !== 'draft');
  const facebookCard = h('div', { class: 'card' },
    h('h2', {}, 'Facebook Pages'),
    h('p', { class: 'muted small' }, 'Posts a short version of the Daily Buzz to a town’s Facebook Page once a day, at the town’s email send time, with links to the site. Connect a Page in .env (steps in deploy/FACEBOOK.md), check it, then turn daily posts on. Drafts never post on their own.'),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ...['Town', 'Page', 'Daily post', 'Last posted', ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, ...fbTowns.map(fbRow)))),
    fbOut);

  const sends = h('div', { class: 'card' }, h('h2', {}, 'Recent sends'),
    d.sends.length ? h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ...['When', 'Town', 'Kind', 'Subject', 'Sent', 'Problems'].map((x) => h('th', {}, x)))),
      h('tbody', {}, ...d.sends.map((s) => h('tr', {},
        h('td', { class: 'small' }, when(s.at)), h('td', {}, byId[s.town]?.name || s.town), h('td', {}, s.kind === 'test' ? 'Test' : s.kind === 'facebook' ? 'Facebook' : 'Daily'),
        h('td', { class: 'small' }, s.subject || '—', s.time ? h('div', { class: 'muted' }, `${hourLabel(s.time)} batch`) : null), h('td', {}, String(s.sent)),
        h('td', { class: s.error ? 'error small' : 'small' }, s.failed ? `${s.failed} failed. ` : '', s.error || '')))))) : h('p', { class: 'muted' }, 'Nothing sent yet.'));

  const shown = d.subscribers.filter((s) => filter === 'all' || (filter === 'ended' ? !['active', 'pending'].includes(s.status) : s.status === filter));
  const tab = (k, label) => h('a', { href: `#email?show=${k}`, class: 'town-tab', 'aria-current': k === filter ? 'page' : null }, label);
  const subs = h('div', { class: 'card' }, h('h2', {}, 'Sign-ups'),
    h('nav', { class: 'town-tabs' }, tab('active', 'Subscribed'), tab('pending', 'Waiting to confirm'), tab('ended', 'Ended'), tab('all', 'All')),
    shown.length ? h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ...['Email', 'Town', 'Status', 'Time', 'Since', 'Last email', ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, ...shown.map((s) => h('tr', {},
        h('td', {}, s.email), h('td', {}, byId[s.town]?.name || s.town), h('td', {}, SUB_STATUS[s.status] || s.status),
        h('td', { class: 'small' }, hourLabel(s.time), s.picked ? null : h('div', { class: 'muted' }, 'default')),
        h('td', { class: 'small' }, when(s.confirmedAt || s.createdAt)), h('td', { class: 'small' }, s.lastSent ? when(s.lastSent) : '—'),
        h('td', {}, h('button', { type: 'button', class: 'danger small', onclick: async () => {
          if (!confirm(`Delete ${s.email} from the list for good? They won't get emails, and can sign up again.`)) return;
          try { await api('/email/remove', { id: s.id }); refresh(); } catch (x) { alertBox(x.message); }
        } }, 'Delete')))))))
      : h('p', { class: 'muted' }, 'No one here yet.'));

  view.replaceChildren(
    h('h1', {}, 'Daily Buzz email'),
    h('p', { class: 'muted' }, 'A morning email per town with alerts, weather, roads, snow, today’s events and top stories. People sign up on the town’s site and confirm by email.'),
    status, townsCard, facebookCard, sends, subs);
}

// ---------- Quick add ----------
// Paste a social post, flyer text or email; the server fills an event (or a place /
// business) in, you check the fields and the preview, then add it. For admins and
// editors. Events are "One event (added by hand)" sources; places are resources.
const QUICK_EVENT_FIELDS = ['title', 'date', 'time', 'place', 'details', 'link', 'postedBy'];
const QUICK_RES_FIELDS = ['name', 'category', 'phone', 'phone2', 'website', 'address', 'hours', 'tags', 'note'];

function quickPrompt(kind, text, t, categories) {
  const where = townLabel(t);
  const today = new Date().toLocaleDateString('en-CA');
  return kind === 'event'
    ? `Below is a post about an event in ${where}. Today is ${today}. Pull out the event and answer with ONLY one JSON code block (\`\`\`json ... \`\`\`) in exactly this shape:

{
  "title": "Short event name as people say it, no emoji or date",
  "date": "YYYY-MM-DD (a date with no year is the next one on or after today)",
  "time": "Start or range like 6 pm or 6-8 pm; dusk if it says dusk or sunset; empty for all day",
  "place": "Venue and/or street address",
  "details": "One or two short plain sentences: what happens and anything people need (free parking, tickets, discounts)",
  "link": "A web address from the post for tickets or more info, else empty",
  "postedBy": "Who posted or organizes it, if the post says",
  "notes": "Anything unclear"
}

Use only what the post says: leave a value empty rather than guess.

The post:
"""
${text}
"""`
    : `Below is text about a place or local business in ${where}, for a local info site's listings (tap-to-call and map links). Answer with ONLY one JSON code block (\`\`\`json ... \`\`\`) in exactly this shape:

{
  "name": "Name as the place writes it",
  "category": "one of: ${categories.map((c) => c.id).join(', ')}",
  "phone": "Main phone", "phone2": "Optional second line",
  "website": "https:// address", "address": "Street address with town, state and ZIP",
  "hours": "Short hours, like Daily 8 a.m. to 6 p.m.",
  "tags": "For a business: short descriptor like Mexican · $$",
  "note": "One or two short sentences a local would want",
  "notes": "Anything unclear"
}

Use only what the text says: leave a value empty rather than guess.

The text:
"""
${text}
"""`;
}

/** "Wed, Dec 9 · 4:50 pm" for the event preview. */
function quickWhen(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return 'No date yet';
  const d = new Date(`${date}T12:00:00`);
  const day = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  return `${day} · ${String(time || '').trim() || 'All day'}`;
}

async function quickAddPage(townId, kind = 'event') {
  const t = (await adminTowns()).find((x) => x.id === townId);
  if (!t) throw new Error('Pick a town first.');
  const res = kind === 'resource' ? await api(`/resources?town=${encodeURIComponent(townId)}`) : null;
  const categories = res?.categories || [];
  const err = h('p', { class: 'error', role: 'alert' });
  const status = h('p', { class: 'small', role: 'status' });
  const done = h('div');
  const paste = h('textarea', { class: 'paste', rows: 8, placeholder: kind === 'event'
    ? 'Paste a Facebook or Instagram post, a flyer\'s text or an email about the event.'
    : 'Paste a business\'s details: its name, phone, address, hours, web address (from its site, Google Maps or a post).', 'aria-label': 'Pasted text' });
  const input = (name, attrs = {}) => h('input', { name, ...attrs });
  const f = kind === 'event'
    ? h('form', { class: 'quick-form' },
      field('Title', input('title', { required: true, maxlength: 120, placeholder: 'Noel Night' }), 'Shown as the post\'s headline.'),
      h('div', { class: 'grid2' },
        field('Date', input('date', { type: 'date', required: true })),
        field('Time', input('time', { maxlength: 40, placeholder: '6-8 pm' }), 'Start, or start and end. Empty = all day.'),
        field('Place', input('place', { maxlength: 120, placeholder: 'Sheridan Opera House, 110 N Oak St' })),
        field('Shown as from', input('postedBy', { maxlength: 80, placeholder: 'Community events' }), 'Who posted it. Optional.')),
      field('Details', h('textarea', { name: 'details', class: 'paste', rows: 3, maxlength: 400, placeholder: 'One or two lines under the title.' })),
      field('Link', input('link', { type: 'url', maxlength: 300, placeholder: 'https://… (tickets or more info)' }), 'Optional.'))
    : h('form', { class: 'quick-form' },
      h('div', { class: 'grid2' },
        field('Name', input('name', { required: true, maxlength: 120 })),
        field('Category', h('select', { name: 'category' }, ...categories.map((c) => h('option', { value: c.id }, c.label)))),
        field('Phone', input('phone', { type: 'tel', maxlength: 40 })),
        field('Second phone', input('phone2', { type: 'tel', maxlength: 40 }), 'Optional.'),
        field('Website', input('website', { maxlength: 300 })),
        field('Address', input('address', { maxlength: 200 })),
        field('Hours', input('hours', { maxlength: 200 })),
        field('Tags', input('tags', { maxlength: 80, placeholder: 'Mexican · $$' }), 'For a business: cuisine, price, what they sell.')),
      field('Note', h('textarea', { name: 'note', class: 'paste', rows: 2, maxlength: 400 })),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'checked', checked: true }), ' I checked this is right today'));
  if (kind === 'resource') f.elements.category.value = 'food';
  const preview = h('div', { class: 'quick-preview', 'aria-live': 'polite' });
  function drawPreview() {
    const v = Object.fromEntries(new FormData(f));
    preview.replaceChildren(...(kind === 'event'
      ? [h('p', { class: 'quick-kicker' }, `Event · ${quickWhen(v.date, v.time)}`),
        h('p', { class: 'quick-title' }, v.title || 'Event title'),
        h('p', { class: 'quick-sum' }, [v.place, v.details].map((x) => String(x || '').trim()).filter(Boolean).join(' · ') || 'Place and details show here.'),
        h('p', { class: 'muted small' }, v.postedBy || 'Community events')]
      : [h('p', { class: 'quick-kicker' }, categories.find((c) => c.id === v.category)?.label || ''),
        h('p', { class: 'quick-title' }, v.name || 'Name'),
        v.tags ? h('p', { class: 'muted small' }, v.tags) : null,
        h('p', { class: 'quick-sum' }, [v.phone, v.address, v.hours].filter(Boolean).join(' · ') || 'Phone, address and hours show here.'),
        v.note ? h('p', { class: 'small' }, v.note) : null].filter(Boolean)));
  }
  f.addEventListener('input', drawPreview);
  f.addEventListener('change', drawPreview);
  function fill(fields) {
    for (const k of kind === 'event' ? QUICK_EVENT_FIELDS : QUICK_RES_FIELDS) {
      const el = f.elements[k];
      const val = String(fields?.[k] ?? '').trim();
      if (!el || !val) continue;
      if (el.tagName === 'SELECT' && ![...el.options].some((o) => o.value === val)) continue;
      el.value = val;
    }
    drawPreview();
  }
  async function read(e) {
    const b = e.currentTarget;
    err.textContent = ''; status.textContent = '';
    if (!paste.value.trim()) { err.textContent = 'Paste the post or text first.'; paste.focus(); return; }
    b.disabled = true; b.textContent = AI_ON ? 'Reading with AI…' : 'Reading…';
    try {
      const r = await api('/quick-parse', { town: t.id, kind, text: paste.value, category: kind === 'resource' ? f.elements.category.value : '' });
      f.reset();
      fill(r.fields);
      const missing = (kind === 'event' ? ['title', 'date'] : ['name']).filter((k) => !f.elements[k].value);
      status.className = `small ${missing.length ? 'error' : 'ok-msg'}`;
      status.textContent = `${r.by === 'ai' ? 'Filled in by AI' : 'Filled in'}. ${missing.length ? `Couldn't find the ${missing.join(' or ')}: type it below.` : 'Check each field and the preview, then add it.'}${r.notes ? ` Note: ${r.notes}` : ''}${r.aiError ? ' (The AI didn\'t answer, so the basic reader filled this in.)' : ''}`;
      (missing.length ? f.elements[missing[0]] : f.querySelector('button[type=submit]'))?.focus();
    } catch (x) { err.textContent = x.message; } finally { b.disabled = false; b.textContent = 'Fill in'; }
  }
  const saveErr = h('p', { class: 'error', role: 'alert' });
  f.append(h('div', { class: 'row form-actions' }, h('button', { type: 'submit' }, kind === 'event' ? 'Add to the feed' : 'Add listing'),
    h('a', { href: kind === 'event' ? `#new-source/${encodeURIComponent(t.id)}` : `#new-resource/${encodeURIComponent(t.id)}/food`, class: 'small' }, 'Full form'), saveErr));
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    saveErr.textContent = '';
    const v = Object.fromEntries(new FormData(f));
    const btn = f.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      let msg, edit;
      if (kind === 'event') {
        const settings = {};
        for (const k of ['date', 'time', 'place', 'details', 'link', 'postedBy']) settings[k] = String(v[k] || '').trim();
        const r = await api('/source', { create: true, town: t.id, source: { adapter: 'event', label: String(v.title).trim(), settings } });
        await api('/source/run', { town: t.id, key: r.source.key }).catch(() => {});
        msg = `Added "${r.source.label}" (${quickWhen(settings.date, settings.time)}). It's on the feed now and drops off after it ends.`;
        edit = `#source/${encodeURIComponent(t.id)}/${encodeURIComponent(r.source.key)}`;
      } else {
        const resource = {};
        for (const k of QUICK_RES_FIELDS) resource[k] = String(v[k] || '').trim();
        const r = await api('/resource', { town: t.id, resource, checked: v.checked === 'on' });
        msg = `Added "${r.resource.name}" to ${categories.find((c) => c.id === r.resource.category)?.label || 'listings'}.`;
        edit = `#resource/${encodeURIComponent(t.id)}/${r.resource.id}`;
      }
      f.reset(); paste.value = ''; status.textContent = ''; drawPreview();
      done.replaceChildren(h('div', { class: 'card quick-done', role: 'status' }, h('p', { class: 'ok-msg' }, h('strong', {}, msg)),
        h('div', { class: 'row' }, h('a', { href: townUrlOf(t), target: '_blank', rel: 'noopener' }, 'View site ↗'), h('a', { href: edit }, 'Edit it'),
          h('span', { class: 'muted small' }, 'Or paste the next one below.'))));
      window.scrollTo(0, 0);
      paste.focus();
    } catch (x) { saveErr.textContent = x.message; } finally { btn.disabled = false; }
  });

  // No AI key on the server: an assistant can still read the paste (copy prompt, paste answer).
  const assistant = AI_ON ? null : aiCard({
    title: 'Or let an AI assistant read it', collapsible: true, summary: 'Copy a prompt with your paste, bring the answer back.',
    prompt: () => (paste.value.trim() ? quickPrompt(kind, paste.value.trim(), t, categories) : ''), notReady: 'Paste the post in the box above first.',
    action: 'Fill in',
    onAnswer: async (text, out) => {
      let j;
      try { j = parseAiJson(text); } catch { throw new Error(BAD_JSON); }
      f.reset(); fill(j);
      out.replaceChildren(h('p', { class: 'ok-msg' }, 'Filled in below. Check it, then add it.'));
    },
  });

  const kindTab = (k, label) => h('a', { href: `#add/${encodeURIComponent(t.id)}${k === 'resource' ? '/place' : ''}`, class: 'seg-opt', 'aria-current': kind === k ? 'page' : null }, label);
  view.replaceChildren(...[
    h('div', { class: 'row spread' }, h('h1', {}, `Quick add to ${t.name}`),
      h('nav', { class: 'seg', 'aria-label': 'What to add' }, kindTab('event', 'Event'), kindTab('resource', 'Place or business'))),
    done,
    h('div', { class: 'card' },
      h('label', {}, kind === 'event' ? 'Paste the post' : 'Paste the details',
        h('span', { class: 'help' }, kind === 'event' ? 'Copy the whole post (Facebook: … menu > Copy text, or select it) and paste it here.' : 'Anything with the name, phone, address and hours.'), paste),
      h('div', { class: 'row form-actions' }, h('button', { type: 'button', onclick: read }, 'Fill in'),
        h('span', { class: 'muted small' }, AI_ON ? 'Read by AI.' : kind === 'event' ? 'Picks out the date, time, place and links.' : 'Picks out the name, phone, address, hours and website.')),
      err, status),
    assistant,
    h('div', { class: 'quick-grid' }, h('div', { class: 'card' }, f), h('div', { class: 'card quick-side' }, h('h2', {}, 'Preview'), preview)),
  ].filter(Boolean));
  drawPreview();
  paste.focus();
}

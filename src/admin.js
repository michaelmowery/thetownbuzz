// Admin API: add and edit towns and sources, test a source before saving, and the
// source health board. Lives at /admin on any town's address.
//
// Sign-in is one password. ADMIN_PASSWORD in the server's .env turns the admin on
// (with none, every admin route answers 404) and is the password until it is changed
// on the Admin settings page. A changed password is stored scrypt-hashed in the meta
// table and wins over .env, until someone edits ADMIN_PASSWORD in .env: then .env
// wins again (the way back in after a forgotten password). The session cookie is
// signed with a key made from the password (plus a "sign out everywhere" epoch), so
// it survives deploys and changing the password signs everyone else out.
// CSRF: the cookie is SameSite=Strict and every change is a JSON POST.
//
// People (src/people.js) can also sign in with their own email and password, as an
// admin (everything) or an editor (only their towns). Every admin route says whether
// an editor may use it (EDITOR_ROUTES); anything not listed there is admins only.
import crypto from 'node:crypto';
import { createPeople, normalizePerson, publicPerson, setupMessage, MIN_PERSON_PASSWORD } from './people.js';
import { adapterCatalog, itemSourcesOf, nearbyRoutes, testSource } from './adapters.js';
import { exportTown, loadTowns, normalizeSource, normalizeTown, starterSources } from './towns.js';
import { sourceHealth, townColor, FEED_NAMES } from './health.js';
import { geocodeTown } from './geocode.js';
import { resourceFromUrl } from './page-info.js';
import { planClaudeSources } from './claude-town.js';
import { suggestCdotSource } from './cdot-routes.js';
import { suggestNmroadsSource } from './sources/nmroads.js';
import { suggestUdotSource } from './sources/udot.js';
import { suggestChartSource } from './sources/mdchart.js';
import { ALL_TOWNS_KEY, normalizeNotice } from './notice.js';
import { normalizeResource, planCsvImport, resourcesToCsv, RESOURCE_CATEGORIES, STALE_DAYS, sponsorState, townDay } from './resources.js';
import { townUrl } from './brand.js';
import { findLogo, readUpload, hostOf } from './logos.js';
import { quickParse } from './quick-add.js';

const COOKIE = 'buzz_admin';
const SESSION_DAYS = 14;
const PASSWORD_KEY = 'admin_password';      // { salt, hash, envCheck, at } once changed in the admin
const EPOCH_KEY = 'admin_session_epoch';    // changes when someone signs out every other device
const PEOPLE_SECRET_KEY = 'admin_people_secret'; // signs people's session cookies

// What an editor may do. 'any': no town involved (the answer is cut to their towns where
// it lists towns). 'town': only for one of their towns (?town= on a GET, body.town on a
// POST, or body.town.id for saving a town). Every other route is admins only.
const EDITOR_ROUTES = {
  'GET /me': 'any', 'GET /adapters': 'any', 'GET /resource-from-url': 'any', 'GET /notice': 'any',
  'GET /towns': 'any', 'GET /health': 'any', 'GET /all-resources': 'any',
  'GET /resources': 'town', 'GET /resources/export': 'town', 'GET /export': 'town',
  'POST /my-password': 'any',
  'POST /town': 'town', 'POST /source': 'town', 'POST /source/cdot-auto': 'town', 'POST /source/from-claude': 'town',
  'POST /source/nearby-routes': 'town', 'POST /source/test': 'town', 'POST /source/toggle': 'town', 'POST /source/delete': 'town',
  'POST /source/move': 'town', 'POST /source/run': 'town',
  'POST /resource': 'town', 'POST /resources/import': 'town', 'POST /resource/delete': 'town', 'POST /resource/order': 'town',
  'POST /resource/checked': 'town', 'POST /resource/logo': 'town', 'POST /quick-parse': 'town',
  'GET /feedback': 'any', 'POST /feedback/status': 'any', 'POST /feedback/delete': 'any', // their towns' messages only (checked below)
};
export const editorRoutes = () => ({ ...EDITOR_ROUTES });
export const MIN_PASSWORD = 10;
const scrypt = (pw, salt) => crypto.scryptSync(String(pw), Buffer.from(salt, 'base64'), 32);
const sameBytes = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

export function createAdmin({ db, password = process.env.ADMIN_PASSWORD, onChange = () => {}, onResources = () => {}, runNow = () => false, serverInfo = () => ({}), siteSize = () => null, sendEmail = null, env = process.env, deps = {}, log = console } = {}) {
  const enabled = typeof password === 'string' && password.length >= MIN_PASSWORD;
  if (password && !enabled) log.warn?.(`ADMIN_PASSWORD is shorter than ${MIN_PASSWORD} characters, so the admin is off`);

  // The password set in the admin, if any. It is dropped when .env's ADMIN_PASSWORD has
  // changed since it was set, so editing .env always gets you back in.
  const readStored = () => { try { return JSON.parse(db.getMeta(PASSWORD_KEY) || 'null'); } catch { return null; } };
  let stored = enabled ? readStored() : null;
  if (stored && !sameBytes(scrypt(password, stored.salt), Buffer.from(stored.envCheck || '', 'base64'))) {
    db.deleteMeta(PASSWORD_KEY);
    stored = null;
    log.info?.('admin: ADMIN_PASSWORD in .env changed, so it replaces the password set in the admin');
  }
  let key = null;
  function rekey() {
    if (!enabled) return;
    const epoch = db.getMeta(EPOCH_KEY) || '';
    // With no stored password and no epoch this is the original key, so sessions survive this deploy.
    key = crypto.createHash('sha256').update(`buzz-admin:${stored ? `stored:${stored.hash}` : password}${epoch ? `:${epoch}` : ''}`).digest();
  }
  rekey();
  function checkPassword(given) {
    if (stored) return sameBytes(scrypt(given, stored.salt), Buffer.from(stored.hash, 'base64'));
    return sameBytes(crypto.createHash('sha256').update(String(given)).digest(), crypto.createHash('sha256').update(password).digest());
  }

  const people = createPeople(db);
  // People's cookies are signed with their own key (a random secret kept in meta, plus
  // the "sign out everywhere" epoch), so changing the main password doesn't sign them out.
  let peopleKey = null;
  function rekeyPeople() {
    if (!enabled) return;
    let secret = db.getMeta(PEOPLE_SECRET_KEY);
    if (!secret) { secret = crypto.randomBytes(32).toString('base64url'); db.setMeta(PEOPLE_SECRET_KEY, secret); }
    peopleKey = crypto.createHash('sha256').update(`buzz-people:${secret}:${db.getMeta(EPOCH_KEY) || ''}`).digest();
  }
  rekeyPeople();

  const sign = (exp) => crypto.createHmac('sha256', key).update(String(exp)).digest('base64url');
  const signPerson = (id, exp, stamp) => crypto.createHmac('sha256', peopleKey).update(`p${id}.${exp}.${stamp}`).digest('base64url');
  // Owner (main password): "<exp>.<mac>". A person: "p<id>.<exp>.<mac>", where the mac
  // covers their stamp, so a new password or removing them ends their sessions.
  const token = (person = null) => {
    const exp = Date.now() + SESSION_DAYS * 86400e3;
    return person ? `p${person.id}.${exp}.${signPerson(person.id, exp, person.stamp)}` : `${exp}.${sign(exp)}`;
  };
  const OWNER = Object.freeze({ kind: 'owner', role: 'admin', name: 'Main admin password', email: '', towns: [] });
  /** Who is signed in: OWNER, a person { kind: 'person', id, role, name, email, towns }, or null. */
  function signedIn(req) {
    if (!enabled) return null;
    const m = String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
    if (!m) return null;
    const parts = m[1].split('.');
    const same = (a, b) => { const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
    if (parts.length === 2) {
      const [exp, mac] = parts;
      if (!exp || !mac || Number(exp) < Date.now()) return null;
      return same(sign(exp), mac) ? OWNER : null;
    }
    if (parts.length !== 3 || !/^p\d+$/.test(parts[0])) return null;
    const [pid, exp, mac] = parts;
    if (!mac || Number(exp) < Date.now()) return null;
    const p = people.get(pid.slice(1));
    if (!p || !p.hasPassword || !same(signPerson(p.id, exp, p.stamp), mac)) return null;
    return { kind: 'person', id: p.id, role: p.role, name: p.name, email: p.email, towns: p.role === 'editor' ? p.towns : [] };
  }
  const isAdmin = (who) => who?.role === 'admin';
  /** Can this person work on this town? Admins: every town. Editors: their own. */
  const canTown = (who, id) => isAdmin(who) || (typeof id === 'string' && who?.towns.includes(id));

  // Login throttle: 8 wrong passwords per address per 15 minutes, 50 overall.
  const fails = new Map();
  let globalFails = { n: 0, at: Date.now() };
  const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
  function throttled(ip) {
    const now = Date.now();
    if (now - globalFails.at > 15 * 60e3) globalFails = { n: 0, at: now };
    const f = fails.get(ip);
    if (f && now - f.at > 15 * 60e3) fails.delete(ip);
    return (fails.get(ip)?.n || 0) >= 8 || globalFails.n >= 50;
  }
  function failed(ip) {
    const f = fails.get(ip) || { n: 0, at: Date.now() };
    f.n++;
    fails.set(ip, f);
    globalFails.n++;
    if (fails.size > 5000) fails.clear();
  }

  const towns = () => loadTowns(db);
  const findTown = (id) => towns().find((t) => t.id === id);
  // Each entry's sponsorship state ("active", "scheduled", "ended" or "") for today in its town.
  const withSponsorState = (list) => {
    const days = new Map(towns().map((t) => [t.id, townDay(t)]));
    return list.map((r) => ({ ...r, sponsorState: sponsorState(r, days.get(r.townId) || townDay(null)) }));
  };
  const changed = (what) => { log.info?.(`admin: ${what}`); onChange(); };
  // The state DOT roads source for a town's state, if there is one: CDOT (Colorado), NMRoads (New Mexico).
  const roadsFor = (state) => ({
    CO: { adapter: 'cdot', name: 'CDOT', suggest: deps.suggestCdot || suggestCdotSource },
    NM: { adapter: 'nmroads', name: 'NMRoads', suggest: deps.suggestNmroads || suggestNmroadsSource },
    UT: { adapter: 'udot', name: 'UDOT', suggest: deps.suggestUdot || suggestUdotSource },
    MD: { adapter: 'mdchart', name: 'CHART', suggest: deps.suggestChart || suggestChartSource },
  })[String(state || '').toUpperCase()] || null;
  // Add the state's roads source with the highways near the town's map point: { routes } or { error }.
  async function addCdotRoads(town) {
    const dot = roadsFor(town.state);
    if (!dot) return { error: `No roads feed for ${town.state || 'this state'} yet.` };
    try {
      const { source: input, error } = await dot.suggest(town, deps);
      if (error) return { error };
      const have = findTown(town.id)?.sources || [];
      const { source, error: bad2 } = normalizeSource(input, town, have);
      if (bad2) return { error: bad2 };
      db.saveSource(town.id, source);
      return { routes: source.settings.routes.map((r) => r.label) };
    } catch (e) {
      log.warn?.(`admin: ${dot.name} roads for ${town.id} failed: ${e.message}`);
      return { error: e.message };
    }
  }
  // Write a planned CSV import (planCsvImport): new rows go to the end of their town's list.
  function applyImport(plan) {
    db.raw.exec('BEGIN');
    try {
      const ends = new Map();
      for (const { town, resource } of plan.adds) {
        if (!ends.has(town)) ends.set(town, Math.max(0, ...db.listResources(town).map((r) => r.sort)));
        ends.set(town, ends.get(town) + 10);
        db.saveResource(town, { ...resource, sort: ends.get(town) });
      }
      for (const { town, resource } of plan.updates) db.saveResource(town, resource);
      db.raw.exec('COMMIT');
    } catch (e) { db.raw.exec('ROLLBACK'); throw e; }
    log.info?.(`admin: imported resources (${plan.adds.length} added, ${plan.updates.length} updated)`);
    for (const t of new Set([...plan.adds, ...plan.updates].map((x) => x.town))) onResources(t);
  }

  function healthBoard() {
    const status = db.sourceStatus();
    return towns().map((t) => {
      const rows = sourceHealth(t, status.filter((s) => s.town_id === t.id));
      return { id: t.id, name: t.name, state: t.state || '', status: t.status, url: t.url, color: townColor(rows), sources: rows };
    });
  }

  const ok = (body = {}) => ({ status: 200, body: { ok: true, ...body } });
  const bad = (error, status = 400) => ({ status, body: { ok: false, error } });

  /** Handle /api/admin/*. Returns { status, body, headers? } or null when not an admin route. */
  async function handle(req, url, readBody) {
    if (!url.pathname.startsWith('/api/admin/')) return null;
    if (!enabled) return { status: 404, body: { ok: false, error: 'Not found' } };
    const route = `${req.method} ${url.pathname.slice('/api/admin'.length)}`;
    const secure = req.headers['x-forwarded-proto'] === 'https' || !/^(localhost|[\w-]+\.localhost|127\.0\.0\.1)(:\d+)?$/.test(String(req.headers.host || ''));
    const signInCookie = (person = null) => ({ 'Set-Cookie': `${COOKIE}=${token(person)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}` });
    // Email the setup link when real sending is on; the page always shows it to copy too.
    const emailSetup = async (id, link, by) => {
      if (!sendEmail?.live) return false;
      const p = people.get(id);
      try { await sendEmail.sendOne(setupMessage(p, link, by)); log.info?.(`admin: setup link emailed to ${p.email}`); return true; } catch (e) { log.warn?.(`admin: setup email to ${p.email} failed: ${e.message}`); return false; }
    };
    const setupUrl = (tok) => `${secure ? 'https' : 'http'}://${String(req.headers.host || '')}/admin#setup=${tok}`;

    if (req.method === 'POST') {
      if (!String(req.headers['content-type'] || '').startsWith('application/json')) return bad('Use application/json', 415);
      const origin = req.headers.origin;
      if (origin && origin.replace(/^https?:\/\//, '') !== String(req.headers.host || '')) return bad('Cross-site request refused', 403);
    }

    if (route === 'POST /login') {
      const ip = ipOf(req);
      if (throttled(ip)) return bad('Too many tries. Wait 15 minutes.', 429);
      const body = await readBody();
      const given = String(body.password || '').slice(0, 200);
      const email = String(body.email || '').trim();
      if (email) {
        // A person's own sign-in. Same answer for an unknown email and a wrong password.
        const p = people.byEmail(email);
        if (!people.checkPassword(p, given)) { failed(ip); return bad('Wrong email or password', 401); }
        fails.delete(ip);
        people.touchLogin(p.id);
        log.info?.(`admin: ${p.name} <${p.email}> signed in`);
        return { ...ok(), headers: signInCookie(p) };
      }
      if (!checkPassword(given)) { failed(ip); return bad('Wrong password', 401); }
      fails.delete(ip);
      return { ...ok(), headers: signInCookie() };
    }
    // A setup link (#setup=<token>): GET shows whose it is, POST sets their password and signs them in.
    if (route === 'GET /setup' || route === 'POST /setup') {
      const ip = ipOf(req);
      if (throttled(ip)) return bad('Too many tries. Wait 15 minutes.', 429);
      const body = req.method === 'POST' ? await readBody() : {};
      const p = people.bySetupToken(req.method === 'POST' ? body.token : url.searchParams.get('token'));
      if (!p) { failed(ip); return bad('This setup link has expired or was already used. Ask for a new one.', 404); }
      if (req.method === 'GET') return ok({ person: { name: p.name, email: p.email, role: p.role }, minLength: MIN_PERSON_PASSWORD });
      const next = String(body.password || '');
      if (next.length < MIN_PERSON_PASSWORD) return bad(`Use at least ${MIN_PERSON_PASSWORD} characters.`);
      if (next.length > 200) return bad('Use 200 characters or fewer.');
      const done = people.setPassword(p.id, next);
      people.touchLogin(p.id);
      log.info?.(`admin: ${p.name} <${p.email}> set their password with a setup link`);
      return { ...ok({ email: p.email }), headers: signInCookie(done) };
    }
    if (route === 'POST /logout') {
      return { ...ok(), headers: { 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}` } };
    }
    const who = signedIn(req);
    if (!who) return bad('Sign in first', 401);
    // Editors: only the routes listed in EDITOR_ROUTES, and only for their towns.
    const editorRule = isAdmin(who) ? null : EDITOR_ROUTES[route];
    if (!isAdmin(who) && !editorRule) return bad('Only admins can do that.', 403);
    if (editorRule === 'town' && req.method === 'GET' && !canTown(who, url.searchParams.get('town'))) return bad("That town isn't one of yours.", 403);
    const mine = (list, idOf = (x) => x.id) => (isAdmin(who) ? list : list.filter((x) => canTown(who, idOf(x))));

    switch (route) {
      case 'GET /me':
        return ok({ me: { kind: who.kind, role: who.role, name: who.name, email: who.email, towns: who.towns }, ai: !!String(env.ANTHROPIC_API_KEY || '').trim(),
          feedbackNew: mine(db.listFeedback({ status: 'new' }), (f) => f.town).length });
      case 'GET /feedback': {
        // Messages from the site's feedback form. Editors see their towns' only; thetown.buzz's ('hub') are admins'.
        const status = ['new', 'done'].includes(url.searchParams.get('status')) ? url.searchParams.get('status') : null;
        return ok({ items: mine(db.listFeedback({ status }), (f) => f.town),
          towns: mine(towns()).map((t) => ({ id: t.id, name: t.name, state: t.state || '', url: t.url || (t.hostnames?.[0] ? `https://${t.hostnames[0]}` : '') })) });
      }
      case 'GET /people':
        return ok({ people: people.list().map((p) => publicPerson(p)), towns: towns().map((t) => ({ id: t.id, name: t.name, state: t.state || '' })),
          me: who.kind === 'person' ? who.id : null });
      case 'GET /server-settings':
        return ok({
          password: { source: stored ? 'admin' : 'env', changedAt: stored?.at || null, minLength: MIN_PASSWORD, canChange: who.kind === 'owner' },
          groups: serverSettings(env, serverInfo()),
          size: (() => { try { return siteSize(); } catch (e) { log.warn?.(`site size failed: ${e.message}`); return null; } })(),
        });
      case 'GET /geocode': {
        // Add a town: look the name up on the map (OpenStreetMap) to fill the form.
        const name = (url.searchParams.get('q') || '').slice(0, 80);
        if (!name.trim()) return bad('Type a town name first.');
        try {
          return ok({ matches: await (deps.geocode || geocodeTown)(name, (url.searchParams.get('state') || '').slice(0, 2), { log }) });
        } catch (e) {
          log.warn?.(`admin: geocode failed: ${e.message}`);
          return bad(`The map lookup didn't answer (${e.message}). Try again, or use Edit the other fields and fill the point in by hand.`, 502);
        }
      }
      case 'GET /resource-from-url': {
        // Resources tab: paste a web address, the server reads the page's business
        // details (schema.org, OpenGraph, page text) to fill a resource for preview.
        const raw = (url.searchParams.get('url') || '').slice(0, 500);
        try {
          return ok(await (deps.resourceFromUrl || resourceFromUrl)(raw, deps.pageFetch || {}));
        } catch (e) {
          log.warn?.(`admin: resource lookup failed: ${e.message}`);
          return { status: e.blocked || (e.status >= 400 && e.status < 600) ? 502 : 400, body: { ok: false, error: e.message, blocked: !!e.blocked } };
        }
      }
      case 'GET /notice': {
        let notice = null;
        try { notice = JSON.parse(db.getMeta(ALL_TOWNS_KEY) || 'null'); } catch { /* none */ }
        return ok({ notice });
      }
      case 'GET /adapters':
        return ok({ adapters: adapterCatalog() });
      case 'GET /towns':
        return ok({ towns: mine(towns()) });
      case 'GET /health':
        return ok({ towns: mine(healthBoard()), feeds: FEED_NAMES, now: Date.now() });
      case 'GET /resources': {
        const t = findTown(url.searchParams.get('town'));
        if (!t) return bad('No such town', 404);
        return ok({ town: { id: t.id, name: t.name, state: t.state || '', url: townUrl(t) }, categories: RESOURCE_CATEGORIES, staleDays: STALE_DAYS,
          today: townDay(t), resources: withSponsorState(db.listResources(t.id)) });
      }
      case 'GET /all-resources':
        return ok({
          towns: mine(towns()).map((t) => ({ id: t.id, name: t.name, state: t.state || '', status: t.status, url: townUrl(t) })),
          categories: RESOURCE_CATEGORIES, staleDays: STALE_DAYS, resources: withSponsorState(mine(db.listResources(null), (r) => r.townId)),
        });
      case 'GET /resources/export': {
        const id = url.searchParams.get('town') || ''; // editors always name one of their towns (checked above)
        if (id && !findTown(id)) return bad('No such town', 404);
        const day = new Date().toISOString().slice(0, 10);
        return { status: 200, body: resourcesToCsv(db.listResources(id || null)), type: 'text/csv; charset=utf-8',
          headers: { 'Content-Disposition': `attachment; filename="resources-${id || 'all-towns'}-${day}.csv"` } };
      }
      case 'GET /export': {
        const t = findTown(url.searchParams.get('town'));
        if (!t) return bad('No such town', 404);
        return { status: 200, body: exportTown(t, t.sources), headers: { 'Content-Disposition': `attachment; filename="${t.id}.json"` } };
      }
    }

    if (req.method !== 'POST') return bad('Not found', 404);
    const body = await readBody();
    if (editorRule === 'town') {
      const id = route === 'POST /town' ? body.town?.id : body.town;
      if (route === 'POST /town' && body.create) return bad('Only admins can add towns.', 403);
      if (!canTown(who, id)) return bad("That town isn't one of yours.", 403);
      if (route === 'POST /source/move' && !canTown(who, body.to)) return bad("You can only move or copy sources to your own towns.", 403);
      if (route === 'POST /resources/import') body.only = true; // rows for other towns are skipped
    }
    if (who.kind === 'person') log.info?.(`admin: ${who.name} <${who.email}>: ${route}`);

    // Your own password, for people (the main admin password has its own page section).
    if (route === 'POST /my-password') {
      if (who.kind !== 'person') return bad('Change the main admin password in its own section.');
      const ip = ipOf(req);
      if (throttled(ip)) return bad('Too many tries. Wait 15 minutes.', 429);
      const p = people.get(who.id);
      if (!people.checkPassword(p, String(body.current || ''))) { failed(ip); return bad('Your current password is wrong.', 401); }
      const next = String(body.next || '');
      if (next.length < MIN_PERSON_PASSWORD) return bad(`Use at least ${MIN_PERSON_PASSWORD} characters.`);
      if (next.length > 200) return bad('Use 200 characters or fewer.');
      if (people.checkPassword(p, next)) return bad('That is the password you have now. Pick a new one.');
      return { ...ok(), headers: signInCookie(people.setPassword(p.id, next)) };
    }

    // People: add, edit, new setup link, remove (admins only).
    if (route === 'POST /people') {
      const all = people.list();
      const { person, error } = normalizePerson(body.person, { townIds: towns().map((t) => t.id), existing: all });
      if (error) return bad(error);
      if (person.id && !all.some((p) => p.id === person.id)) return bad('No such person', 404);
      if (person.id && who.kind === 'person' && person.id === who.id && person.role !== 'admin') return bad("You can't take away your own admin role. Ask another admin.");
      const saved = people.save(person, who.name);
      log.info?.(`admin: ${who.name} ${person.id ? 'updated' : 'added'} ${saved.role} ${saved.email}`);
      const setup = person.id ? null : setupUrl(people.newSetupToken(saved.id));
      const emailed = setup ? await emailSetup(saved.id, setup, who.name) : false;
      return ok({ person: publicPerson(people.get(saved.id)), setupUrl: setup, emailed });
    }
    if (route === 'POST /people/link') {
      const p = people.get(body.id);
      if (!p) return bad('No such person', 404);
      const link = setupUrl(people.newSetupToken(p.id));
      log.info?.(`admin: ${who.name} made a new setup link for ${p.email}`);
      const emailed = await emailSetup(p.id, link, who.name);
      return ok({ person: publicPerson(people.get(p.id)), setupUrl: link, emailed });
    }
    if (route === 'POST /people/delete') {
      const p = people.get(body.id);
      if (!p) return bad('No such person', 404);
      if (who.kind === 'person' && p.id === who.id) return bad("You can't remove yourself. Ask another admin.");
      people.remove(p.id);
      log.info?.(`admin: ${who.name} removed ${p.email}`);
      return ok();
    }

    // Feedback inbox: mark a message done (or new again), or delete it.
    if (route === 'POST /feedback/status' || route === 'POST /feedback/delete') {
      const f = db.getFeedback(body.id);
      if (!f || !canTown(who, f.town)) return bad('That message is gone.', 404);
      if (route === 'POST /feedback/delete') db.deleteFeedback(f.id);
      else db.setFeedbackStatus(f.id, body.status === 'new' ? 'new' : 'done');
      return ok({ feedbackNew: mine(db.listFeedback({ status: 'new' }), (x) => x.town).length });
    }

    // Admin settings: the password and signing out other devices. Each answers with a
    // fresh cookie for this browser, since the old ones stop working.
    if (route === 'POST /password' || route === 'POST /password/use-env') {
      if (who.kind !== 'owner') return bad('Sign in with the main admin password to change it.', 403);
      const ip = ipOf(req);
      if (throttled(ip)) return bad('Too many tries. Wait 15 minutes.', 429);
      if (!checkPassword(String(body.current || ''))) { failed(ip); return bad('Your current password is wrong.', 401); }
      if (route === 'POST /password/use-env') {
        if (!stored) return bad('The admin already uses the .env password.');
        db.deleteMeta(PASSWORD_KEY);
        stored = null;
        log.info?.('admin: password set back to ADMIN_PASSWORD from .env; other sessions signed out');
      } else {
        const next = String(body.next || '');
        if (next.length < MIN_PASSWORD) return bad(`Use at least ${MIN_PASSWORD} characters.`);
        if (next.length > 200) return bad('Use 200 characters or fewer.');
        if (checkPassword(next)) return bad('That is the password you have now. Pick a new one.');
        const salt = crypto.randomBytes(16).toString('base64');
        stored = { salt, hash: scrypt(next, salt).toString('base64'), envCheck: scrypt(password, salt).toString('base64'), at: Date.now() };
        db.setMeta(PASSWORD_KEY, JSON.stringify(stored));
        log.info?.('admin: password changed in the admin; other sessions signed out');
      }
      rekey();
      return { ...ok({ source: stored ? 'admin' : 'env', changedAt: stored?.at || null }), headers: signInCookie() };
    }
    if (route === 'POST /sign-out-others') {
      db.setMeta(EPOCH_KEY, crypto.randomBytes(9).toString('base64url'));
      rekey();
      rekeyPeople();
      log.info?.('admin: signed out every other device');
      return { ...ok(), headers: signInCookie(who.kind === 'person' ? people.get(who.id) : null) };
    }

    const all = towns();

    switch (route) {
      case 'POST /quick-parse': {
        // Quick add: read a pasted post into event or resource fields. Saves nothing.
        const t = all.find((x) => x.id === body.town);
        if (!t) return bad('No such town', 404);
        if (!['event', 'resource'].includes(body.kind)) return bad('Pick Event or Place first.');
        try {
          return ok(await (deps.quickParse || quickParse)({ kind: body.kind, text: body.text, category: body.category, town: t, env, fetchImpl: deps.aiFetch || fetch, log }));
        } catch (e) { return bad(e.message); }
      }
      case 'POST /town': {
        const existing = all.find((t) => t.id === body.town?.id);
        if (body.create && existing) return bad(`There is already a town at "${existing.id}".`);
        if (!body.create && !existing) return bad('No such town', 404);
        // Keep fields the form doesn't show (e.g. default, brand.aboutSources).
        const merged = existing ? { ...existing, ...body.town, brand: { ...existing.brand, ...body.town.brand } } : body.town;
        const { town, error } = normalizeTown(merged, all);
        if (error) return bad(error);
        // The state shows after the name in the town picker and on thetown.buzz.
        if (!/^[A-Z]{2}$/.test(town.state || '')) return bad('Add the two-letter state (like CO).');
        db.saveTown(town, town.status);
        if (body.create) for (const s of starterSources(town)) db.saveSource(town.id, s);
        // A Colorado or New Mexico town gets roads right away, with the highways near its map point.
        let roads = null;
        if (body.create && roadsFor(town.state)) roads = { ...(await addCdotRoads(town)), dot: roadsFor(town.state).name };
        // Add a town with Claude: its suggested sources and starter resources come along.
        let fromClaude = null;
        if (body.create && body.fromClaude && typeof body.fromClaude === 'object') {
          const have = findTown(town.id).sources;
          const { sources, skipped } = planClaudeSources(body.fromClaude.suggestedSources, town, have);
          for (const s of sources) db.saveSource(town.id, s);
          fromClaude = { sources: sources.map((s) => ({ key: s.key, label: s.label, adapter: s.adapter, enabled: s.enabled, url: s.settings.url, about: s.about })), skipped, resources: null };
          const csv = typeof body.fromClaude.resourcesCsv === 'string' ? body.fromClaude.resourcesCsv : '';
          if (csv.trim()) {
            const plan = planCsvImport(csv, { towns: towns(), existing: db.listResources(null), forceTown: town.id });
            fromClaude.resources = plan.error ? { added: 0, errors: [{ line: 0, error: plan.error }] } : { added: plan.adds.length, errors: plan.errors.slice(0, 50) };
            if (!plan.error && (plan.adds.length || plan.updates.length)) applyImport(plan);
          }
        }
        changed(`${body.create ? 'added' : 'saved'} town ${town.id} (${town.status})`);
        return ok({ town: findTown(town.id), fromClaude, roads });
      }
      case 'POST /notice': {
        // The header message for every town (a town's own is in its Settings).
        const { notice, error } = normalizeNotice(body);
        if (error) return bad(error);
        db.setMeta(ALL_TOWNS_KEY, JSON.stringify(notice));
        changed(notice ? 'set the message for every town' : 'cleared the message for every town');
        return ok({ notice });
      }
      case 'POST /town/delete': {
        const t = all.find((x) => x.id === body.town);
        if (!t) return bad('No such town', 404);
        if (t.status === 'live') return bad('Switch the town to draft before deleting it.');
        if (body.confirm !== t.id) return bad(`Type "${t.id}" to confirm.`);
        db.deleteTown(t.id);
        changed(`deleted town ${t.id}`);
        return ok();
      }
      case 'POST /source': {
        const t = all.find((x) => x.id === body.town);
        if (!t) return bad('No such town', 404);
        if (body.create && body.source?.key && t.sources.some((s) => s.key === body.source.key)) return bad('That source key is taken.');
        if (!body.create && !body.source?.key) return bad('No such source', 404);
        const { source, error } = normalizeSource(body.source, t, t.sources);
        if (error) return bad(error);
        if (!body.create && !t.sources.some((s) => s.key === source.key)) return bad('No such source', 404);
        db.saveSource(t.id, source);
        changed(`${body.create ? 'added' : 'saved'} source ${t.id}/${source.key}`);
        return ok({ source });
      }
      case 'POST /source/cdot-auto': {
        const t = all.find((x) => x.id === body.town);
        if (!t) return bad('No such town', 404);
        const dot = roadsFor(t.state);
        if (!dot) return bad(`Roads feeds are for Colorado (CDOT), New Mexico (NMRoads) and Utah (UDOT) towns. ${t.name} is in ${t.state || 'no state'}.`);
        if (t.sources.some((x) => x.adapter === dot.adapter)) return bad(`${t.name} already has ${dot.name} roads. Edit that source to change its highways.`);
        const roads = await addCdotRoads(t);
        if (roads.error) return bad(`Couldn't add roads: ${roads.error}`);
        changed(`added ${dot.name} roads to ${t.id}`);
        return ok({ roads: { ...roads, dot: dot.name } });
      }
      // Feeds tab, "Find feeds with AI": preview the suggestions (no pick), then
      // add the ones ticked (pick: positions in suggestedSources). Duplicates are skipped.
      case 'POST /source/from-claude': {
        const t = all.find((x) => x.id === body.town);
        if (!t) return bad('No such town', 404);
        const suggested = Array.isArray(body.suggestedSources) ? body.suggestedSources.slice(0, 40) : [];
        if (!suggested.length) return bad('No suggested sources in that answer.');
        if (!Array.isArray(body.pick)) {
          const { sources, picks, skipped } = planClaudeSources(suggested, t, t.sources);
          return ok({ sources: sources.map((s, i) => ({ index: picks[i], key: s.key, label: s.label, adapter: s.adapter, url: s.settings?.url, enabled: s.enabled, about: s.about })), skipped });
        }
        const pick = new Set(body.pick.map(Number));
        const { sources } = planClaudeSources(suggested.map((x, i) => (pick.has(i) ? x : null)), t, t.sources);
        for (const s of sources) db.saveSource(t.id, s);
        if (sources.length) changed(`added ${sources.length} AI-suggested sources to ${t.id}`);
        return ok({ added: sources.map((s) => ({ key: s.key, label: s.label, enabled: s.enabled })) });
      }
      case 'POST /source/nearby-routes': {
        const t = all.find((x) => x.id === body.town);
        if (!t) return bad('No such town', 404);
        const r = await (deps.nearbyRoutes || nearbyRoutes)(String(body.adapter || ''), t, deps);
        if (r.error) return bad(r.error);
        return ok({ routes: r.routes });
      }
      case 'POST /source/test': {
        const t = all.find((x) => x.id === body.town);
        if (!t) return bad('No such town', 404);
        const others = t.sources.filter((s) => s.key !== body.source?.key);
        const { source, error } = normalizeSource({ ...body.source, key: body.source?.key || undefined }, t, others);
        if (error) return bad(error);
        // Test as if saved, so a new resort shows beside the town's others on the tile.
        const view = { ...t, sources: [...others, source] };
        return ok({ result: await testSource(view, source, deps) });
      }
      case 'POST /source/toggle': {
        const t = all.find((x) => x.id === body.town);
        const s = t?.sources.find((x) => x.key === body.key);
        if (!s) return bad('No such source', 404);
        db.setSourceEnabled(t.id, s.key, !!body.enabled);
        changed(`${body.enabled ? 'resumed' : 'paused'} ${t.id}/${s.key}`);
        return ok();
      }
      case 'POST /source/delete': {
        const t = all.find((x) => x.id === body.town);
        const s = t?.sources.find((x) => x.key === body.key);
        if (!s) return bad('No such source', 404);
        db.deleteSource(t.id, s.key, itemSourcesOf(s));
        changed(`deleted source ${t.id}/${s.key}`);
        return ok();
      }
      case 'POST /source/move': {
        // Move or copy a source to another town, so one feed can serve several towns.
        const t = all.find((x) => x.id === body.town);
        const s = t?.sources.find((x) => x.key === body.key);
        if (!s) return bad('No such source', 404);
        const to = all.find((x) => x.id === body.to);
        if (!to || to.id === t.id) return bad('Pick another town.');
        const copy = body.mode === 'copy';
        const taken = to.sources.some((x) => x.key === s.key);
        if (!copy && taken) return bad(`${to.name} already has a source called "${s.key}". Copy it instead, or delete that one first.`);
        const { source, error } = normalizeSource({ ...s, key: taken ? '' : s.key, sort: undefined }, to, to.sources);
        if (error) return bad(`Can't add it to ${to.name}: ${error}`);
        for (const [k, v] of Object.entries(s.settings || {})) if (!(k in source.settings)) source.settings[k] = v; // e.g. a CDOT disclaimer
        if (copy) db.saveSource(to.id, source);
        else db.moveSource(t.id, to.id, s.key, itemSourcesOf(s), source.sort);
        changed(`${copy ? 'copied' : 'moved'} source ${t.id}/${s.key} to ${to.id}/${source.key}`);
        return ok({ town: to.id, key: source.key });
      }
      case 'POST /source/run': {
        const t = all.find((x) => x.id === body.town);
        const s = t?.sources.find((x) => x.key === body.key);
        if (!s) return bad('No such source', 404);
        if (!runNow(t.id, s.key)) return bad('That source is paused or not running.');
        return ok();
      }
      case 'POST /resource': {
        const t = all.find((x) => x.id === body.town);
        if (!t) return bad('No such town', 404);
        const { resource, error } = normalizeResource(body.resource);
        if (error) return bad(error);
        if (resource.id && !db.listResources(t.id).some((r) => r.id === resource.id)) return bad('No such resource', 404);
        if (!resource.id && !body.resource?.sort) {
          // New entries go to the end of their category.
          resource.sort = Math.max(0, ...db.listResources(t.id).map((r) => r.sort)) + 10;
        }
        if (body.checked) resource.checkedAt = Date.now();
        const id = db.saveResource(t.id, resource);
        log.info?.(`admin: ${resource.id ? 'saved' : 'added'} resource ${t.id}/${id}`);
        onResources(t.id);
        return ok({ resource: db.listResources(t.id).find((r) => r.id === id) });
      }
      case 'POST /resources/import': {
        // Preview first (nothing written), then the same call with apply: true.
        const plan = planCsvImport(body.csv || '', { towns: all, existing: db.listResources(null), defaultTown: body.town || '', onlyTown: body.only ? body.town || '' : '' });
        if (plan.error) return bad(plan.error);
        const summary = { rows: plan.rows, adds: plan.adds.length, updates: plan.updates.length, errors: plan.errors,
          preview: [...plan.adds.map((x) => ({ ...x, action: 'add' })), ...plan.updates.map((x) => ({ ...x, action: 'update' }))]
            .sort((a, b) => a.line - b.line).slice(0, 200).map((x) => ({ line: x.line, action: x.action, town: x.town, name: x.resource.name, category: x.resource.category })) };
        if (!body.apply) return ok(summary);
        // Rows with problems are skipped; the good rows go in (summary.errors lists the skipped ones).
        if (!plan.adds.length && !plan.updates.length) return bad('Nothing to import: every row has a problem.');
        applyImport(plan);
        return ok(summary);
      }
      case 'POST /resource/delete': {
        const t = all.find((x) => x.id === body.town);
        if (!t || !db.deleteResource(t.id, Number(body.id))) return bad('No such resource', 404);
        log.info?.(`admin: deleted resource ${t.id}/${body.id}`);
        onResources(t.id);
        return ok();
      }
      case 'POST /resource/order': {
        const t = all.find((x) => x.id === body.town);
        if (!t) return bad('No such town', 404);
        const have = new Set(db.listResources(t.id).map((r) => r.id));
        const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter((id) => have.has(id));
        db.sortResources(t.id, ids);
        onResources(t.id);
        return ok();
      }
      case 'POST /resource/logo': {
        // A listing's logo: look it up again now, upload one, turn it off (letter only),
        // or go back to the automatic one.
        const t = all.find((x) => x.id === body.town);
        const r = t && db.listResources(t.id).find((x) => x.id === Number(body.id));
        if (!r) return bad('No such resource', 404);
        if (body.action === 'refresh' || body.action === 'auto') {
          if (!r.website) return bad('Add a website first. The logo comes from it.');
          const found = await (deps.findLogo || findLogo)(r.website, deps.pageFetch || {});
          db.saveLogo(r.id, { ...found, website: r.website, status: found.ok ? 'ok' : found.status, host: hostOf(r.website) });
        } else if (body.action === 'upload') {
          const up = readUpload(body.image);
          if (up.error) return bad(up.error);
          db.saveLogo(r.id, { ...up, status: 'manual', website: r.website, host: 'upload', src: 'upload', note: 'Uploaded in the admin.' });
        } else if (body.action === 'off') {
          db.saveLogo(r.id, { status: 'off', website: r.website, note: 'Turned off in the admin. Shows the first letter.' });
        } else return bad('Unknown logo action');
        log.info?.(`admin: logo ${body.action} for resource ${t.id}/${r.id}`);
        onResources(t.id);
        return ok({ resource: db.listResources(t.id).find((x) => x.id === r.id) });
      }
      case 'POST /resource/checked': {
        const t = all.find((x) => x.id === body.town);
        if (!t) return bad('No such town', 404);
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : db.listResources(t.id).map((r) => r.id);
        db.markResourcesChecked(t.id, ids);
        onResources(t.id);
        return ok();
      }
      default:
        return bad('Not found', 404);
    }
  }

  return { enabled, handle, signedIn, healthBoard };
}

// ---------- admin settings ----------
// What the Admin settings page shows about the server. Everything here comes from the
// server's .env (or a default) and changes there, so the page only reads it. Secrets
// say only whether they are set.
const SET = (v) => String(v ?? '').trim() !== '';
/** One line for the off-site backup status the host script writes (null = not set up). */
export function offsiteText(st, now = Date.now()) {
  if (!st || !st.at) return 'Not set up';
  const when = new Date(st.at);
  if (Number.isNaN(when.getTime())) return 'Not set up';
  const day = when.toLocaleString('en-US', { timeZone: 'America/Denver', dateStyle: 'medium', timeStyle: 'short' }) + ' Mountain';
  if (!st.ok) return `FAILED ${day}`;
  const stale = now - when.getTime() > 36 * 3600e3;
  return `${day}${stale ? ' (over a day old, check the server)' : ''}`;
}
export function serverSettings(env = {}, info = {}) {
  const shown = (label, name, fallback, note) => {
    const v = String(env[name] ?? '').trim();
    return { label, name, value: v || fallback || '', isDefault: !v && !!fallback, set: !!v || !!fallback, note: note || '' };
  };
  const secret = (label, name, note) => ({ label, name, secret: true, set: SET(env[name]), note: note || '' });
  const fact = (label, value, note) => ({ label, value: String(value ?? ''), set: value !== '' && value != null, note: note || '' });
  const optional = (label, name, note) => (SET(env[name]) ? [shown(label, name, '', note)] : []);
  return [
    { title: 'Feeds', items: [
      secret('CDOT road data key', 'CDOT_API_KEY', 'Colorado roads (CDOT) need it. Without it the Roads tile shows "No current data".'),
      secret('UDOT road data key', 'UDOT_API_KEY', 'Utah roads (UDOT) need it. Free at udottraffic.utah.gov/developers.'),
      secret('National Park Service key', 'NPS_API_KEY', 'Park alerts (NPS sources) need it. Free at developer.nps.gov.'),
      shown('Contact sent to feeds', 'USER_AGENT', 'TellurideBuzz/0.1 (+https://telluride.buzz; telluridebuzz@gmail.com)', 'The weather service (NWS) asks for a way to reach us.'),
      ...optional('CDOT address override', 'CDOT_BASE'),
      ...optional('NMRoads address override', 'NMROADS_URL'),
      ...optional('Meander feed address', 'MEANDER_API'),
    ] },
    { title: 'AI (Quick add)', items: [
      secret('Anthropic API key', 'ANTHROPIC_API_KEY', 'Optional. Quick add reads pasted posts with Claude when it is set (about a cent a post). Without it Quick add still fills fields with its own rules. console.anthropic.com > API Keys.'),
      ...optional('Model', 'ANTHROPIC_MODEL'),
    ] },
    { title: 'Analytics (Umami)', items: [
      fact('Analytics', info.analytics ? 'On' : 'Off', info.analytics ? '' : 'Turns on when the Website ID below is set.'),
      shown('Umami Website ID', 'UMAMI_WEBSITE_ID', '', 'From Umami: Settings > Websites. One website covers every town.'),
      shown('Umami address (inside the server)', 'UMAMI_URL', 'http://umami:3000'),
      shown('Umami dashboard', 'UMAMI_DASHBOARD_URL', 'https://analytics.meander.me', 'Where the Analytics link at the top goes.'),
    ] },
    { title: 'Daily Buzz email (Resend)', items: [
      secret('Resend API key', 'RESEND_API_KEY', 'Turns sending on. Resend > API Keys: Sending access, limited to daily.thetown.buzz. Without it emails only go to the log.'),
      shown('From address', 'EMAIL_FROM', 'buzz@daily.thetown.buzz', 'Must be on a domain verified in Resend. Each town\u2019s name is shown as the sender.'),
      shown('Replies go to', 'EMAIL_REPLY_TO', 'feedback@thetown.buzz'),
      shown('Mailing address', 'EMAIL_POSTAL_ADDRESS', '', 'Printed in every daily email (US law). Daily emails don\u2019t go out without it.'),
      secret('Webhook signing secret', 'RESEND_WEBHOOK_SECRET', 'From Resend > Webhooks (starts with whsec_). Lets Resend tell us about bounces and spam complaints.'),
      shown('Sending limit per day', 'EMAIL_DAILY_LIMIT', '100', 'Your Resend plan’s daily limit. Confirm emails always leave room for the dailies.'),
      shown('Confirm emails per day', 'EMAIL_CONFIRM_DAILY_MAX', '30', 'Most sign-up confirm emails sent in one day, so bots can’t use up the sending limit.'),
      shown('Bot check site key (Cloudflare Turnstile)', 'TURNSTILE_SITE_KEY', '', 'Optional. With the secret key below, sign-ups get an invisible bot check.'),
      secret('Bot check secret key', 'TURNSTILE_SECRET_KEY', 'Optional. From Cloudflare > Turnstile.'),
    ] },
    { title: 'Facebook Pages', items: [
      fact('Pages connected', info.facebookPages ?? '', 'Per town: FACEBOOK_PAGE_ID_<TOWN> and FACEBOOK_PAGE_TOKEN_<TOWN> (e.g. FACEBOOK_PAGE_ID_TELLURIDE). Steps in deploy/FACEBOOK.md.'),
      ...optional('Graph API version', 'FACEBOOK_GRAPH_VERSION'),
    ] },
    { title: 'Visitor sign-in', items: [
      fact('Sign-in', info.accountsOpen ? 'On' : 'Off', info.accountsOpen ? 'Visitors can sign in from Settings (the gear) with a code emailed through Resend.' : 'Turns on once RESEND_API_KEY is set.'),
      fact('Visitor accounts', info.visitorAccounts ?? ''),
    ] },
    { title: 'Push alerts', items: [
      fact('Push alerts', info.push ? 'On' : 'Off'),
      fact('Phones and browsers signed up', info.pushSubscribers ?? ''),
      shown('Push contact', 'VAPID_SUBJECT', 'https://telluride.buzz', 'Sent to the push services with each alert.'),
    ] },
    { title: 'Server', items: [
      fact('Version', info.build?.label || '', info.build?.build ? '' : 'Build number, commit and deploy time appear once the server deploy script writes config/build.json.'),
      ...(info.build?.deployedAt ? [fact('Deployed', new Date(info.build.deployedAt).toLocaleString('en-US', { timeZone: 'America/Denver', dateStyle: 'medium', timeStyle: 'short' }) + ' Mountain')] : []),
      fact('Demo mode', info.demo ? 'On (sample data, no feeds polled)' : 'Off'),
      fact('Last nightly backup', info.lastBackup || 'None yet', 'Copy on this server (7 days kept).'),
      fact('Last off-site backup', offsiteText(info.offsite), 'Encrypted copy of the whole server\u2019s data in a Hetzner Storage Box (Helsinki). See deploy/BACKUPS.md.'),
      fact('Running for', info.uptimeSec == null ? '' : `${Math.floor(info.uptimeSec / 3600)} h ${Math.floor((info.uptimeSec % 3600) / 60)} min`),
      fact('Memory in use', info.rssMb == null ? '' : `${info.rssMb} MB`),
      fact('Node.js', info.node || ''),
    ] },
  ];
}

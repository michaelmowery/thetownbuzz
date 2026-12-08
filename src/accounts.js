// Visitor accounts: optional, passwordless sign-in so a person's hearts, pinned towns,
// colors and home-screen choices follow them to every phone and computer.
//
// - Sign-in: the visitor types their email; we send one email (through Resend) with a
//   link and a 6-digit code. Either one works once, for 15 minutes. Opening the link
//   shows a page with a button; the POST signs in, so mail scanners that open links
//   can't use them up. The answer is always "check your email", whether or not the
//   address has an account, so the form can't be used to find out who has one.
// - Abuse limits: per-IP (5 per 10 minutes), per-address (one email a minute, 5 an
//   hour), and 200 sign-in emails an hour in total. Hidden honeypot field + fill time,
//   like the Daily Buzz sign-up. A code gets 5 tries, then it's dead.
// - Sessions are stored on the server (sha256 of the cookie's token), so signing out,
//   "sign out everywhere" and deleting the account take effect at once. 60 days, renewed
//   as the person keeps using the site. The cookie is on .thetown.buzz, so one sign-in
//   covers every *.thetown.buzz town; a custom domain (telluride.buzz) has its own.
// - Settings are stored as one row per key (see KEY_RE) with the time it last changed.
//   The device sends what changed; the newest change wins. The first sign-in on a device
//   merges: lists (hearts, pins, compare picks) are combined, single values (theme,
//   hidden tiles) keep the account's value when it has one.
import crypto from 'node:crypto';
import { createLimiter } from './feedback.js';
import { EMAIL_RE } from './newsletter.js';
import { townUrl } from './brand.js';

export const COOKIE = 'buzz_acct';
export const SESSION_DAYS = 60;
const TOKEN_MIN = 15;
const CODE_TRIES = 5;
const EMAIL_GAP_MS = 60e3;
const EMAILS_PER_ADDRESS_HOUR = 5;
const EMAILS_PER_HOUR = 200;
const MIN_FILL_MS = 1500;
const MAX_KEYS = 400;
const MAX_LIST = 300;
const SECRET_KEY = 'accounts_secret';

export const KEY_RE = /^(pins|(hearts|theme|hide|compare):[a-z0-9-]{1,40})$/;
const ID_RE = /^[\w-]{1,40}$/;
export const THEMES = new Set(['', 'lake', 'trailhead', 'aspen', 'columbine']);
const LIST_KEYS = new Set(['pins', 'hearts', 'compare']);
const kindOf = (key) => key.split(':')[0];

/** A setting's value, cleaned. Returns undefined when it isn't acceptable. */
export function cleanValue(key, v) {
  if (!KEY_RE.test(key)) return undefined;
  const kind = kindOf(key);
  if (kind === 'theme') return typeof v === 'string' && THEMES.has(v) ? v : undefined;
  if (kind === 'compare' && v === null) return null; // "towns near me" (the default)
  if (!Array.isArray(v) || v.length > MAX_LIST) return undefined;
  const list = [...new Set(v.map(String))];
  return list.every((x) => ID_RE.test(x)) ? list : undefined;
}

/** "iPhone · Safari" from a User-Agent, for the list of signed-in devices. */
export function deviceLabel(ua = '') {
  ua = String(ua);
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox' : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [os, br].filter(Boolean).join(' · ') || 'A browser';
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('base64url');

/** The sign-in email. */
export function signInMessage(town, link, code) {
  const site = town.brand?.siteName || `${town.name} Buzz`;
  const subject = `${code} is your ${site} sign-in code`;
  const text = `Sign in to ${site}\n\nYour code: ${code}\n\nOr open this link on the device you're signing in on:\n${link}\n\nThe code and link work once, for ${TOKEN_MIN} minutes. If you didn't ask to sign in, you can ignore this email; nothing changes.\n`;
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f1ea;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1d2a33">
<div style="max-width:480px;margin:0 auto;background:#fff;border-radius:12px;padding:28px">
<h1 style="font-size:20px;margin:0 0 12px">Sign in to ${esc(site)}</h1>
<p style="margin:0 0 8px">Your code:</p>
<p style="font-size:32px;letter-spacing:6px;font-weight:700;margin:0 0 20px">${esc(code)}</p>
<p style="margin:0 0 20px"><a href="${esc(link)}" style="display:inline-block;background:#1f4e6e;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600">Sign in</a></p>
<p style="font-size:13px;color:#5b6770;margin:0">The code and button work once, for ${TOKEN_MIN} minutes. If you didn't ask to sign in, you can ignore this email; nothing changes.</p>
</div></body></html>`;
  return { subject, text, html };
}

export function createAccounts({ db, sender, log = console, now: clock = () => Date.now(), allowLogOnly = false }) {
  const raw = db.raw;
  let secret = db.getMeta(SECRET_KEY);
  if (!secret) { secret = crypto.randomBytes(32).toString('base64url'); db.setMeta(SECRET_KEY, secret); }
  const codeHash = (id, code) => crypto.createHmac('sha256', secret).update(`${id}:${code}`).digest('base64url');
  const same = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  const ipLimit = createLimiter();
  const verifyLimit = createLimiter({ max: 20 });
  let hour = { at: 0, n: 0 };

  /** Accounts need real email (or demo mode / tests). */
  const open = () => !!sender.live || allowLogOnly;

  /** Start a sign-in: email a link and a code. Always the same answer for any address. */
  async function start(town, body = {}, ip = '') {
    if (!open()) return { ok: false, status: 404, error: 'Sign-in is not open yet.' };
    if (!ipLimit(ip, clock())) return { ok: false, status: 429, error: "You've tried a few times already. Please wait a few minutes." };
    if (body.website) return { ok: true };
    const opened = Number(body.openedAt);
    const n = clock();
    if (opened && n - opened < MIN_FILL_MS) return { ok: true };
    const email = String(body.email || '').trim().toLowerCase();
    if (!email || email.length > 200 || !EMAIL_RE.test(email)) return { ok: false, status: 400, error: "That email address doesn't look right." };
    const recent = raw.prepare('SELECT created_at FROM login_tokens WHERE email = ? AND created_at > ? ORDER BY created_at DESC').all(email, n - 3600e3);
    if (recent.length && n - recent[0].created_at < EMAIL_GAP_MS) return { ok: true }; // just sent one
    if (recent.length >= EMAILS_PER_ADDRESS_HOUR) return { ok: true };
    if (n - hour.at > 3600e3) hour = { at: n, n: 0 };
    if (++hour.n > EMAILS_PER_HOUR) return { ok: false, status: 429, error: 'Too many sign-ins right now. Please try again in an hour.' };
    const linkSecret = crypto.randomBytes(24).toString('base64url');
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    const id = Number(raw.prepare('INSERT INTO login_tokens (email, link_hash, code_hash, town_id, created_at, expires) VALUES (?, ?, ?, ?, ?, ?)')
      .run(email, sha(linkSecret), '', town.id, n, n + TOKEN_MIN * 60e3).lastInsertRowid);
    raw.prepare('UPDATE login_tokens SET code_hash = ? WHERE id = ?').run(codeHash(id, code), id);
    const link = `${townUrl(town).replace(/\/$/, '')}/account/signin?t=${id}.${linkSecret}`;
    try {
      await sender.sendOne({ to: email, ...signInMessage(town, link, code), tag: 'signin', metadata: { town: town.id } });
    } catch (e) {
      log.warn?.(`accounts: sign-in email failed: ${e.message}`);
      raw.prepare('DELETE FROM login_tokens WHERE id = ?').run(id);
      return { ok: false, status: 502, error: "We couldn't send the email just now. Please try again in a few minutes." };
    }
    log.info?.(`accounts: sign-in email sent (${town.id})`);
    return { ok: true };
  }

  const live = (r) => r && !r.used_at && r.expires > clock() && r.attempts < CODE_TRIES;
  function linkRow(token) {
    const m = String(token || '').match(/^(\d+)\.([\w-]{20,64})$/);
    if (!m) return null;
    const r = raw.prepare('SELECT * FROM login_tokens WHERE id = ?').get(Number(m[1]));
    return r && same(r.link_hash, sha(m[2])) ? r : null;
  }
  /** Is this link still good? (The page shown before the button.) */
  const peekLink = (token) => { const r = linkRow(token); return r ? { email: r.email, ok: live(r) } : null; };

  function signIn(email, label) {
    const n = clock();
    raw.prepare('INSERT INTO users (email, created_at) VALUES (?, ?) ON CONFLICT(email) DO NOTHING').run(email, n);
    const user = raw.prepare('SELECT * FROM users WHERE email = ?').get(email);
    raw.prepare('UPDATE users SET last_login = ? WHERE id = ?').run(n, user.id);
    return newSession(user, label);
  }
  function newSession(user, label) {
    const n = clock();
    const token = crypto.randomBytes(32).toString('base64url');
    raw.prepare('INSERT INTO user_sessions (user_id, token_hash, label, created_at, last_seen, expires) VALUES (?, ?, ?, ?, ?, ?)')
      .run(user.id, sha(token), String(label || '').slice(0, 60), n, n, n + SESSION_DAYS * 86400e3);
    log.info?.(`accounts: signed in (user ${user.id})`);
    return { token, user: { id: user.id, email: user.email } };
  }

  // Sign-in hop: a town on its own domain (telluride.buzz) can't read the .thetown.buzz
  // cookie, so after signing in the browser passes through the other domains once, each
  // setting its own cookie for the same account. A hop token is one-time, lasts 2 minutes
  // and lives only in memory (a restart mid-hop just means signing in there again).
  const hops = new Map(); // sha(token) -> { userId, expires }
  function hopToken(userId) {
    const n = clock();
    for (const [k, v] of hops) if (v.expires <= n) hops.delete(k);
    const token = crypto.randomBytes(24).toString('base64url');
    hops.set(sha(token), { userId, expires: n + 120e3 });
    return token;
  }
  /** Use a hop token: a new session for its account on this domain, or null. */
  function useHop(token, label) {
    const k = sha(token || '');
    const h = hops.get(k);
    hops.delete(k);
    if (!h || h.expires <= clock()) return null;
    const user = raw.prepare('SELECT id, email FROM users WHERE id = ?').get(h.userId);
    return user ? newSession(user, label) : null;
  }

  /** Finish with the link's token, or with email + code. Returns { token, user } or { error }. */
  function verify({ token, email, code }, { ip = '', label = '' } = {}) {
    if (!verifyLimit(ip, clock())) return { error: 'Too many tries. Please wait a few minutes.', status: 429 };
    let r;
    if (token) {
      r = linkRow(token);
      if (!live(r)) return { error: 'That sign-in link has expired or was already used. Ask for a new one.' };
    } else {
      const e = String(email || '').trim().toLowerCase();
      const c = String(code || '').replace(/\D/g, '');
      if (!e || c.length !== 6) return { error: 'Enter the 6-digit code from the email.' };
      r = raw.prepare('SELECT * FROM login_tokens WHERE email = ? AND used_at IS NULL AND expires > ? ORDER BY created_at DESC LIMIT 1').get(e, clock());
      if (!live(r)) return { error: 'That code has expired. Ask for a new one.' };
      if (!same(r.code_hash, codeHash(r.id, c))) {
        raw.prepare('UPDATE login_tokens SET attempts = attempts + 1 WHERE id = ?').run(r.id);
        return { error: r.attempts + 1 >= CODE_TRIES ? 'Too many wrong codes. Ask for a new email.' : "That code isn't right. Check the newest email." };
      }
    }
    raw.prepare('UPDATE login_tokens SET used_at = ? WHERE id = ?').run(clock(), r.id);
    return signIn(r.email, label);
  }

  /** The signed-in session for a cookie header, or null. Renews a session in use once a day. */
  function session(cookieHeader) {
    const m = String(cookieHeader || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{20,64})`));
    if (!m) return null;
    const n = clock();
    const s = raw.prepare('SELECT s.*, u.email FROM user_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?').get(sha(m[1]));
    if (!s || s.expires <= n) return null;
    let renewed = false;
    if (n - s.last_seen > 86400e3) {
      raw.prepare('UPDATE user_sessions SET last_seen = ?, expires = ? WHERE id = ?').run(n, n + SESSION_DAYS * 86400e3, s.id);
      renewed = true;
    }
    return { id: s.id, userId: s.user_id, email: s.email, token: m[1], renewed };
  }

  function prefs(userId) {
    const out = {};
    for (const r of raw.prepare('SELECT key, value, updated_at FROM user_prefs WHERE user_id = ?').all(userId)) {
      try { out[r.key] = { v: JSON.parse(r.value), at: r.updated_at }; } catch { /* skip a bad row */ }
    }
    return out;
  }

  /**
   * Save settings from a device. mode 'set': these values are the newest. mode 'merge'
   * (first sign-in on a device): lists are combined with what the account has, single
   * values only fill gaps. Returns the account's settings afterwards.
   */
  function savePrefs(userId, incoming = {}, mode = 'set') {
    const have = prefs(userId);
    const n = clock();
    const put = raw.prepare('INSERT INTO user_prefs (user_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at');
    let count = Object.keys(have).length;
    for (const [key, raw0] of Object.entries(incoming || {}).slice(0, MAX_KEYS)) {
      const v = cleanValue(key, raw0);
      if (v === undefined) continue;
      const old = have[key];
      if (!old && ++count > MAX_KEYS) continue;
      let next = v;
      if (mode === 'merge' && old) {
        if (LIST_KEYS.has(kindOf(key)) && Array.isArray(old.v) && Array.isArray(v)) next = [...new Set([...old.v, ...v])].slice(0, MAX_LIST);
        else continue; // the account's own value stays
      }
      if (old && JSON.stringify(old.v) === JSON.stringify(next)) continue;
      put.run(userId, key, JSON.stringify(next), n);
    }
    return prefs(userId);
  }

  function devices(userId, currentId) {
    // One sign-in makes a session per town domain (sign-in hops); list those as one device.
    const out = [];
    for (const d of raw.prepare('SELECT id, label, created_at, last_seen FROM user_sessions WHERE user_id = ? AND expires > ? ORDER BY created_at')
      .all(userId, clock())) {
      const twin = out.find((o) => o.label === d.label && Math.abs(o.since - d.created_at) < 5 * 60e3);
      if (twin) { twin.lastSeen = Math.max(twin.lastSeen, d.last_seen); twin.current ||= d.id === currentId; continue; }
      out.push({ label: d.label, since: d.created_at, lastSeen: d.last_seen, current: d.id === currentId });
    }
    return out.sort((a, b) => b.lastSeen - a.lastSeen);
  }

  /** Everything we hold about a person, for "Download my data". */
  function exportData(userId) {
    const u = raw.prepare('SELECT email, created_at, last_login FROM users WHERE id = ?').get(userId);
    if (!u) return null;
    const iso = (t) => (t ? new Date(t).toISOString() : null);
    const settings = Object.fromEntries(Object.entries(prefs(userId)).map(([k, x]) => [k, { value: x.v, changed: iso(x.at) }]));
    const daily = raw.prepare('SELECT town_id, status, created_at, confirmed_at FROM email_subs WHERE email = ?').all(u.email)
      .map((r) => ({ town: r.town_id, status: r.status, signedUp: iso(r.created_at), confirmed: iso(r.confirmed_at) }));
    return {
      exported: iso(clock()),
      account: { email: u.email, created: iso(u.created_at), lastSignIn: iso(u.last_login) },
      settings,
      devices: devices(userId, -1).map((d) => ({ device: d.label, signedIn: iso(d.since), lastSeen: iso(d.lastSeen) })),
      dailyBuzzEmail: daily,
    };
  }

  const signOut = (sessionId) => raw.prepare('DELETE FROM user_sessions WHERE id = ?').run(sessionId);
  const signOutAll = (userId) => raw.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);

  /** Delete the account and everything tied to it, now. (Daily Buzz sign-ups are separate.) */
  function deleteAccount(userId) {
    const u = raw.prepare('SELECT email FROM users WHERE id = ?').get(userId);
    if (!u) return false;
    raw.prepare('DELETE FROM user_prefs WHERE user_id = ?').run(userId);
    raw.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
    raw.prepare('DELETE FROM login_tokens WHERE email = ?').run(u.email);
    raw.prepare('DELETE FROM users WHERE id = ?').run(userId);
    log.info?.(`accounts: account ${userId} deleted`);
    return true;
  }

  /** Housekeeping: old sign-in tokens and expired sessions. */
  function prune() {
    const n = clock();
    raw.prepare('DELETE FROM login_tokens WHERE created_at < ?').run(n - 86400e3);
    raw.prepare('DELETE FROM user_sessions WHERE expires < ?').run(n);
  }

  const count = () => raw.prepare('SELECT COUNT(*) AS n FROM users').get().n;

  return { open, start, peekLink, verify, session, hopToken, useHop, prefs, savePrefs, devices, exportData, signOut, signOutAll, deleteAccount, prune, count };
}

// People who sign in to the admin with their own email and password.
//
// Roles: "admin" (every town, plus People, Admin settings and the every-town message)
// and "editor" (only the towns they are given). The main admin password keeps working
// beside them as the owner's way in, and is the way back in if a person is locked out.
//
// No email is sent: an admin adds a person and gets a one-time setup link to send them
// (text, email, anything). The link sets their password. A new link resets a forgotten
// password. Links last 7 days and work once. Passwords are stored scrypt-hashed.
import crypto from 'node:crypto';

export const ROLES = ['admin', 'editor'];
export const SETUP_DAYS = 7;
export const MIN_PERSON_PASSWORD = 10;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('base64url');
const scrypt = (pw, salt) => crypto.scryptSync(String(pw), Buffer.from(salt, 'base64'), 32);
const sameBytes = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);
const newStamp = () => crypto.randomBytes(9).toString('base64url');

const fromRow = (r) => r && ({
  id: r.id, email: r.email, name: r.name, role: r.role,
  towns: (() => { try { return JSON.parse(r.towns || '[]'); } catch { return []; } })(),
  hasPassword: !!r.pw_hash, stamp: r.stamp, setupExpires: r.setup_expires || null,
  createdAt: r.created_at, createdBy: r.created_by || '', lastLogin: r.last_login || null,
  _salt: r.pw_salt, _hash: r.pw_hash, _setup: r.setup_hash,
});
/** What the admin page may see about a person (no hashes, no stamp). */
export const publicPerson = (p, now = Date.now()) => p && ({
  id: p.id, email: p.email, name: p.name, role: p.role, towns: p.role === 'editor' ? p.towns : [],
  status: p.hasPassword ? 'active' : (p.setupExpires && p.setupExpires > now ? 'invited' : 'link-expired'),
  setupPending: !!(p._setup && p.setupExpires > now), setupExpires: p.setupExpires,
  createdAt: p.createdAt, createdBy: p.createdBy, lastLogin: p.lastLogin,
});

/** Check and tidy a person from the People form: { person } or { error }. */
export function normalizePerson(input, { townIds, existing = [] }) {
  const email = String(input?.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) return { error: 'Type a real email address.' };
  if (existing.some((p) => p.email === email && p.id !== input.id)) return { error: `${email} already has an account.` };
  const name = String(input?.name || '').trim().slice(0, 80);
  if (!name) return { error: 'Add their name, so you can tell people apart.' };
  const role = String(input?.role || '');
  if (!ROLES.includes(role)) return { error: 'Pick Admin or Editor.' };
  const known = new Set(townIds);
  const towns = role === 'editor' ? [...new Set([].concat(input?.towns || []).map(String))].filter((t) => known.has(t)) : [];
  if (role === 'editor' && !towns.length) return { error: 'Pick at least one town this editor can work on.' };
  return { person: { id: input?.id ? Number(input.id) : null, email, name, role, towns } };
}

export function createPeople(db) {
  const raw = db.raw;
  const q = {
    all: raw.prepare('SELECT * FROM admin_users ORDER BY name COLLATE NOCASE, email'),
    byId: raw.prepare('SELECT * FROM admin_users WHERE id = ?'),
    byEmail: raw.prepare('SELECT * FROM admin_users WHERE email = ?'),
    bySetup: raw.prepare('SELECT * FROM admin_users WHERE setup_hash = ?'),
  };
  const get = (id) => fromRow(q.byId.get(Number(id)));

  return {
    list: () => q.all.all().map(fromRow),
    get,
    byEmail: (email) => fromRow(q.byEmail.get(String(email || '').trim().toLowerCase())),
    count: () => raw.prepare('SELECT COUNT(*) AS n FROM admin_users').get().n,

    /** Add or update a person (already normalized). Returns the person. */
    save(p, by = '') {
      if (p.id) {
        raw.prepare('UPDATE admin_users SET email = ?, name = ?, role = ?, towns = ? WHERE id = ?')
          .run(p.email, p.name, p.role, JSON.stringify(p.towns), p.id);
        return get(p.id);
      }
      const r = raw.prepare('INSERT INTO admin_users (email, name, role, towns, stamp, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(p.email, p.name, p.role, JSON.stringify(p.towns), newStamp(), Date.now(), by);
      return get(Number(r.lastInsertRowid));
    },
    remove: (id) => raw.prepare('DELETE FROM admin_users WHERE id = ?').run(Number(id)).changes > 0,

    /** A fresh one-time setup token for a person (replaces any earlier link). */
    newSetupToken(id, now = Date.now()) {
      const token = crypto.randomBytes(24).toString('base64url');
      raw.prepare('UPDATE admin_users SET setup_hash = ?, setup_expires = ? WHERE id = ?').run(sha(token), now + SETUP_DAYS * 86400e3, Number(id));
      return token;
    },
    /** The person a setup token belongs to, if it is still good. */
    bySetupToken(token, now = Date.now()) {
      if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
      const p = fromRow(q.bySetup.get(sha(token)));
      return p && p.setupExpires > now ? p : null;
    },
    /** Set a password (from a setup link or "change my password"). Signs out their other sessions. */
    setPassword(id, password) {
      const salt = crypto.randomBytes(16).toString('base64');
      raw.prepare('UPDATE admin_users SET pw_salt = ?, pw_hash = ?, stamp = ?, setup_hash = NULL, setup_expires = NULL WHERE id = ?')
        .run(salt, scrypt(password, salt).toString('base64'), newStamp(), Number(id));
      return get(id);
    },
    checkPassword(p, password) {
      if (!p?._hash || !p._salt) {
        scrypt(password, crypto.randomBytes(16).toString('base64')); // same time either way
        return false;
      }
      return sameBytes(scrypt(password, p._salt), Buffer.from(p._hash, 'base64'));
    },
    touchLogin: (id) => raw.prepare('UPDATE admin_users SET last_login = ? WHERE id = ?').run(Date.now(), Number(id)),
  };
}

const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** The email with a person's setup link (first sign-in, or a password reset). */
export function setupMessage(person, url, by = '') {
  const role = person.role === 'admin' ? 'an admin' : 'an editor';
  const reset = !!person.hasPassword;
  const subject = reset ? 'Reset your Buzz admin password' : `You're ${role} on The Town Buzz`;
  const lead = reset ? 'Here is a link to pick a new password for the Buzz admin.'
    : `${by && by !== 'Main admin password' ? `${by} added you` : 'You were added'} as ${role} on The Town Buzz admin.`;
  const after = `It works once and lasts ${SETUP_DAYS} days. Then you sign in at admin.thetown.buzz with ${person.email} and your password.`;
  const text = `Hi ${person.name},\n\n${lead}\n\nPick your password here:\n${url}\n\n${after}\n\nIf you weren't expecting this, you can ignore it.\n`;
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f1ea;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1d2a33">
<div style="max-width:480px;margin:0 auto;background:#fff;border-radius:12px;padding:28px">
<p style="margin:0 0 12px">Hi ${escHtml(person.name)},</p>
<p style="margin:0 0 20px">${escHtml(lead)}</p>
<p style="margin:0 0 20px"><a href="${escHtml(url)}" style="display:inline-block;background:#2f4a3a;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600">${reset ? 'Pick a new password' : 'Pick your password'}</a></p>
<p style="font-size:13px;color:#5b6770;margin:0 0 8px">${escHtml(after)}</p>
<p style="font-size:13px;color:#5b6770;margin:0">If you weren't expecting this, you can ignore it.</p>
</div></body></html>`;
  return { to: person.email, subject, text, html, tag: 'admin-setup' };
}

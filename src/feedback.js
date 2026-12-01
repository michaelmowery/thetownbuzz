// Our own feedback form: /feedback on every town site and thetown.buzz posts to
// /api/feedback, which saves it in buzz.db; admins read it in the admin's Feedback inbox.
// No third party sees it. Spam guards: a hidden field people never fill, a minimum time
// on the page, and a per-address limit.
import { KIND } from './forms.js';

export const MAX_MESSAGE = 4000;
const PER_WINDOW = 5;            // submissions per address...
const WINDOW_MS = 10 * 60_000;   // ...per 10 minutes
const MIN_FILL_MS = 2500;        // faster than this is a bot
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Check a submission. Returns { ok: true, entry } or { ok: false, error, silent? }. */
export function checkFeedback(body = {}, now = Date.now()) {
  // Bots: pretend it worked so they don't try again with a better guess.
  if (body.website) return { ok: false, silent: true, error: 'spam' };
  const opened = Number(body.openedAt);
  if (opened && now - opened < MIN_FILL_MS) return { ok: false, silent: true, error: 'too fast' };
  const kind = Object.hasOwn(KIND, body.kind) ? body.kind : 'feedback';
  const message = String(body.message || '').trim();
  if (message.length < 3) return { ok: false, error: 'Please write a few words first.' };
  if (message.length > MAX_MESSAGE) return { ok: false, error: `Please keep it under ${MAX_MESSAGE} characters.` };
  const email = String(body.email || '').trim().slice(0, 200);
  if (email && !EMAIL.test(email)) return { ok: false, error: "That email address doesn't look right. Leave it empty if you'd rather not say." };
  const name = String(body.name || '').trim().slice(0, 100);
  const page = String(body.page || '').slice(0, 300);
  return { ok: true, entry: { kind, message, email, name, page } };
}

/** A small in-memory limiter by address. */
export function createLimiter({ max = PER_WINDOW, windowMs = WINDOW_MS } = {}) {
  const hits = new Map();
  return (key, now = Date.now()) => {
    const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (list.length >= max) { hits.set(key, list); return false; }
    list.push(now);
    hits.set(key, list);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
    return true;
  };
}

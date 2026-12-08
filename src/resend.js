// Sending email through Resend's HTTP API (no SDK, just fetch), plus checking the
// signature on Resend's webhooks (they are signed the Svix way).
//
// RESEND_API_KEY in the server's .env turns sending on. Without it (or in demo mode)
// a "log sender" stands in: it writes one line per email to the log and keeps the last
// few in memory, so everything else (sign-up, the admin, the scheduler) still runs.
import crypto from 'node:crypto';

const API = 'https://api.resend.com';
export const BATCH_MAX = 100; // Resend's limit per /emails/batch call
const TAG = (s) => String(s ?? '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 256);

/** A Resend email from our plain shape. */
export function toResend(m, { from, replyTo }) {
  const msg = { from: m.from || from, to: [m.to], subject: m.subject, html: m.html, text: m.text };
  if (replyTo) msg.reply_to = replyTo;
  if (m.headers) msg.headers = { ...m.headers };
  const tags = [];
  if (m.tag) tags.push({ name: 'kind', value: TAG(m.tag) });
  for (const [k, v] of Object.entries(m.metadata || {})) tags.push({ name: TAG(k), value: TAG(v) });
  if (tags.length) msg.tags = tags;
  return msg;
}

export function createResend({ apiKey, from, replyTo = '', fetchImpl = fetch, log = console, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  async function call(path, body, idempotencyKey) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30e3);
    try {
      const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`, 'User-Agent': 'thetown.buzz' };
      if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey.slice(0, 256);
      const res = await fetchImpl(`${API}${path}`, { method: 'POST', signal: ctrl.signal, headers, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(`Resend ${res.status}: ${data.message || data.name || 'no answer'}`), { status: res.status });
      return data;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('Resend did not answer in 30 seconds');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    live: true,
    from,
    /** One email (a confirm link). Throws on failure. */
    async sendOne(m) {
      const r = await call('/emails', toResend(m, { from, replyTo }));
      return r.id;
    },
    /**
     * Many emails, 100 per call. Returns one result per message, in order: { ok: true }
     * or { ok: false, error }. A rejected call fails all of its part (Resend checks the
     * whole batch). `key` makes a retry of the same send safe (Resend keeps it 24 hours).
     */
    async sendBatch(messages, { key = '' } = {}) {
      const out = [];
      for (let i = 0; i < messages.length; i += BATCH_MAX) {
        const part = messages.slice(i, i + BATCH_MAX);
        if (i) await wait(250); // well under Resend's 10 requests a second
        try {
          await call('/emails/batch', part.map((m) => toResend(m, { from, replyTo })), key ? `${key}:${i}` : '');
          part.forEach(() => out.push({ ok: true }));
        } catch (e) {
          log.warn?.(`resend batch failed: ${e.message}`);
          part.forEach(() => out.push({ ok: false, error: e.message }));
        }
      }
      return out;
    },
  };
}

/**
 * Check a Resend webhook. Resend signs with Svix: HMAC-SHA256 of "<id>.<timestamp>.<raw body>"
 * with the secret after "whsec_" (base64), sent as "v1,<base64>" (several, space-separated).
 * Timestamps more than 5 minutes off are refused.
 */
export function verifyWebhook(secret, headers, rawBody, now = Date.now()) {
  const id = headers['svix-id'];
  const ts = headers['svix-timestamp'];
  const sigs = String(headers['svix-signature'] || '');
  if (!secret || !id || !ts || !sigs) return false;
  if (!/^\d+$/.test(String(ts)) || Math.abs(now / 1000 - Number(ts)) > 300) return false;
  let key;
  try { key = Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64'); } catch { return false; }
  if (!key.length) return false;
  const want = crypto.createHmac('sha256', key).update(`${id}.${ts}.${rawBody}`).digest();
  return sigs.split(' ').some((s) => {
    const [v, b64] = s.split(',');
    if (v !== 'v1' || !b64) return false;
    const got = Buffer.from(b64, 'base64');
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  });
}

/** Stand-in when there is no Resend key: logs each email and keeps the last 50. */
export function createLogSender({ from = 'daily@news.mountmtechnologies.com', log = console } = {}) {
  const sent = [];
  const keep = (m, kind) => {
    sent.push({ ...m, kind, at: Date.now() });
    if (sent.length > 50) sent.shift();
    log.info?.(`email (not sent, no Resend key): ${kind} to ${m.to}: ${m.subject}`);
  };
  return {
    live: false,
    from,
    sent,
    async sendOne(m) { keep(m, 'one'); return 'log'; },
    async sendBatch(messages) { messages.forEach((m) => keep(m, 'batch')); return messages.map(() => ({ ok: true })); },
  };
}

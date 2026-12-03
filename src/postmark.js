// Sending email through Postmark's HTTP API (no SDK, just fetch).
//
// Two message streams: confirm links go out on the transactional stream ("outbound"),
// the Daily Buzz on the broadcast stream ("broadcast"), so a newsletter complaint can
// never hurt the delivery of sign-in or confirm emails.
//
// POSTMARK_SERVER_TOKEN in the server's .env turns sending on. Without it (or in demo
// mode) a "log sender" stands in: it writes one line per email to the log and keeps the
// last few in memory, so everything else (sign-up, the admin, the scheduler) still runs.

const API = 'https://api.postmarkapp.com';
export const BATCH_MAX = 500; // Postmark's limit per /email/batch call

/** A Postmark message from our plain shape. */
export function toPostmark(m, { from, replyTo, stream }) {
  const msg = {
    From: m.from || from,
    To: m.to,
    Subject: m.subject,
    HtmlBody: m.html,
    TextBody: m.text,
    MessageStream: m.stream || stream,
    TrackOpens: false,
    TrackLinks: 'None',
  };
  if (replyTo) msg.ReplyTo = replyTo;
  if (m.tag) msg.Tag = m.tag;
  if (m.metadata) msg.Metadata = m.metadata;
  if (m.headers) msg.Headers = Object.entries(m.headers).map(([Name, Value]) => ({ Name, Value }));
  return msg;
}

export function createPostmark({ token, from, replyTo = '', broadcastStream = 'broadcast', transactionalStream = 'outbound', fetchImpl = fetch, log = console } = {}) {
  async function call(path, body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30e3);
    try {
      const res = await fetchImpl(`${API}${path}`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Postmark-Server-Token': token },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Postmark ${res.status}: ${data.Message || 'no answer'}`);
      return data;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('Postmark did not answer in 30 seconds');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    live: true,
    from,
    /** One transactional email (a confirm link). Throws on failure. */
    async sendOne(m) {
      const r = await call('/email', toPostmark(m, { from, replyTo, stream: transactionalStream }));
      if (r.ErrorCode) throw new Error(`Postmark ${r.ErrorCode}: ${r.Message}`);
      return r.MessageID;
    },
    /**
     * Broadcast emails in batches of 500. Returns one result per message, in order:
     * { ok: true } or { ok: false, code, error } (code 406 = Postmark has this address
     * suppressed after a bounce, complaint or unsubscribe).
     */
    async sendBatch(messages) {
      const out = [];
      for (let i = 0; i < messages.length; i += BATCH_MAX) {
        const part = messages.slice(i, i + BATCH_MAX);
        try {
          const r = await call('/email/batch', part.map((m) => toPostmark(m, { from, replyTo, stream: broadcastStream })));
          part.forEach((_, j) => {
            const x = r[j] || {};
            out.push(x.ErrorCode ? { ok: false, code: x.ErrorCode, error: x.Message || 'failed' } : { ok: true });
          });
        } catch (e) {
          log.warn?.(`postmark batch failed: ${e.message}`);
          part.forEach(() => out.push({ ok: false, code: 0, error: e.message }));
        }
      }
      return out;
    },
  };
}

/** Stand-in when there is no Postmark token: logs each email and keeps the last 50. */
export function createLogSender({ from = 'daily@thetown.buzz', log = console } = {}) {
  const sent = [];
  const keep = (m, kind) => {
    sent.push({ ...m, kind, at: Date.now() });
    if (sent.length > 50) sent.shift();
    log.info?.(`email (not sent, no Postmark token): ${kind} to ${m.to}: ${m.subject}`);
  };
  return {
    live: false,
    from,
    sent,
    async sendOne(m) { keep(m, 'transactional'); return 'log'; },
    async sendBatch(messages) { messages.forEach((m) => keep(m, 'broadcast')); return messages.map(() => ({ ok: true })); },
  };
}

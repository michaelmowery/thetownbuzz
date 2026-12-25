// Markup for the Daily Buzz sign-up box (home page footer and /daily) and the pages
// behind the confirm and unsubscribe links. Served inside public/email.html.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const siteOf = (town) => town.brand?.siteName || `${town.name} Buzz`;
import { PICK_DEFAULT, SEND_TIMES, timeLabel } from './newsletter.js';

/** The delivery-time dropdown (5, 6, 7 or 8 AM, town time). */
function timeSelect(id, selected = PICK_DEFAULT) {
  return `<label class="daily-time" for="${id}">Arrives at <select id="${id}" name="time">${SEND_TIMES.map((t) =>
    `<option value="${t}"${t === selected ? ' selected' : ''}>${timeLabel(t)}</option>`).join('')}</select></label>`;
}

/** The sign-up form. public/daily.js sends it to /api/email/subscribe. */
export function signupForm(town, { compact = false, turnstile = '' } = {}) {
  return `<form class="daily-form${compact ? ' compact' : ''}" novalidate>
  ${compact ? `<p class="daily-title"><strong>Get the Daily Buzz</strong> <span class="muted">· ${esc(town.name)} every morning by email: alerts, weather, roads, snow, events and top stories.</span></p>` : ''}
  <div class="daily-row">
    <label class="sr-only" for="daily-email${compact ? '-c' : ''}">Email address</label>
    <input id="daily-email${compact ? '-c' : ''}" name="email" type="email" inputmode="email" autocomplete="email" maxlength="200" placeholder="you@example.com" required>
    <button type="submit" class="push-btn">Sign up</button>
  </div>
  ${timeSelect(`daily-time${compact ? '-c' : ''}`)}
  <div class="fb-hp" aria-hidden="true"><label>Leave this empty <input name="website" type="text" tabindex="-1" autocomplete="off"></label></div>
  ${turnstile ? `<div class="cf-turnstile" data-sitekey="${esc(turnstile)}" data-appearance="interaction-only" data-size="flexible"></div><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>` : ''}
  <p class="error daily-error" role="alert"></p>
  <p class="daily-done" role="status" hidden><strong>Check your inbox.</strong> We sent a link to confirm. Nothing else comes until you click it.</p>
  <p class="muted daily-note">Free. One email a day, unsubscribe any time. <a href="/privacy">Privacy</a></p>
</form>`;
}

export function signupPage(town, open, turnstile = '') {
  const site = siteOf(town);
  return {
    title: 'The Daily Buzz',
    body: open
      ? `<p class="lede">${esc(site)} in your inbox every morning: alerts, today's weather, roads, snow, what's on today and the top local stories, each linked to its source.</p>
${signupForm(town, { turnstile })}`
      : `<p class="lede">The Daily Buzz email isn't open for ${esc(town.name)} yet. Check back soon.</p><p><a href="/">Back to ${esc(site)}</a></p>`,
  };
}

const bad = (town) => ({ title: 'That link has expired', status: 404,
  body: `<p class="lede">That link doesn't work any more. Confirm links last 7 days, and a new sign-up replaces the old link.</p><p><a href="/daily">Sign up again</a> · <a href="/">Back to ${esc(siteOf(town))}</a></p>` });

/** Before the button: say what will happen. `info` is newsletter.peek(), or null. */
export function confirmAsk(town, info, token) {
  if (!info) return bad(town);
  if (info.status === 'active') return { title: "You're already in", body: `<p class="lede">${esc(info.email)} already gets the Daily Buzz for ${esc(info.town?.name || town.name)}.</p><p><a href="/">Back to ${esc(siteOf(town))}</a></p>` };
  if (info.status !== 'pending') return bad(town);
  return { title: 'Confirm your email', body: `<p class="lede">Send the Daily Buzz for ${esc(info.town?.name || town.name)} to <strong>${esc(info.email)}</strong>?</p>
<form method="post" action="/email/confirm?t=${encodeURIComponent(token)}"><button type="submit" class="push-btn">Yes, sign me up</button></form>` };
}
export function confirmDone(town, info) {
  if (!info || !['active'].includes(info.status)) return bad(town);
  return { title: "You're in", body: `<p class="lede">The Daily Buzz for ${esc(info.town?.name || town.name)} will arrive at ${esc(info.email)} each morning at ${esc(timeLabel(info.time))} (${esc(info.town?.name || town.name)} time). Every email has links to change the time or unsubscribe.</p><p><a href="/">Back to ${esc(siteOf(town))}</a></p>` };
}

export function unsubAsk(town, info, token) {
  if (token === 'test') return { title: 'Test email', body: '<p class="lede">This was a test email from the admin, so there is nothing to unsubscribe from.</p>' };
  if (!info) return bad(town);
  if (info.status !== 'active' && info.status !== 'pending') return unsubDone(town, info);
  return { title: 'Unsubscribe', body: `<p class="lede">Stop sending the Daily Buzz for ${esc(info.town?.name || town.name)} to <strong>${esc(info.email)}</strong>?</p>
<form method="post" action="/email/unsubscribe?t=${encodeURIComponent(token)}"><button type="submit" class="push-btn">Unsubscribe</button></form>` };
}
export function unsubDone(town, info) {
  if (!info) return bad(town);
  return { title: "You're unsubscribed", body: `<p class="lede">${esc(info.email)} won't get the Daily Buzz for ${esc(info.town?.name || town.name)} any more.</p><p>Changed your mind? <a href="/daily">Sign up again</a> · <a href="/">Back to ${esc(siteOf(town))}</a></p>` };
}

/** "Change time" link from the email: the four times as buttons (GET shows, POST saves). */
export function timeAsk(town, info, token) {
  if (token === 'test') return { title: 'Test email', body: '<p class="lede">This was a test email from the admin, so there is no delivery time to change.</p>' };
  if (!info) return bad(town);
  const name = info.town?.name || town.name;
  if (info.status !== 'active' && info.status !== 'pending') return { title: 'Not subscribed', body: `<p class="lede">${esc(info.email)} doesn't get the Daily Buzz for ${esc(name)} right now.</p><p><a href="/daily">Sign up again</a> · <a href="/">Back to ${esc(siteOf(town))}</a></p>` };
  return { title: 'Change delivery time', body: `<p class="lede">When should the Daily Buzz for ${esc(name)} reach <strong>${esc(info.email)}</strong>? Times are ${esc(name)} time.</p>
${info.error ? `<p class="error">${esc(info.error)}</p>` : ''}
<form method="post" action="/email/time?t=${encodeURIComponent(token)}" class="time-pick">${SEND_TIMES.map((t) =>
    `<button type="submit" name="time" value="${t}" class="${t === info.time ? 'push-btn' : 'res-btn'}"${t === info.time ? ' aria-current="true"' : ''}>${timeLabel(t)}</button>`).join(' ')}</form>
<p class="muted">Now: ${esc(timeLabel(info.time))}. The email goes out once a day.</p>` };
}
export function timeDone(town, info, token) {
  if (!info) return bad(town);
  if (info.error) return timeAsk(town, info, token);
  if (info.status !== 'active' && info.status !== 'pending') return timeAsk(town, info, token);
  const name = info.town?.name || town.name;
  return { title: 'Time changed', body: `<p class="lede">The Daily Buzz for ${esc(name)} will now reach ${esc(info.email)} at <strong>${esc(timeLabel(info.time))}</strong> (${esc(name)} time). If today's email already came, the new time starts tomorrow.</p>
<p><a href="/email/time?t=${encodeURIComponent(token)}">Pick another time</a> · <a href="/">Back to ${esc(siteOf(town))}</a></p>` };
}

// The feedback form (/feedback): picks the topic from ?kind=, sends JSON to /api/feedback.
(() => {
  const form = document.getElementById('fb-form');
  if (!form) return;
  const opened = Date.now();
  const kind = form.elements.kind;
  const hint = document.getElementById('fb-hint');
  const err = document.getElementById('fb-error');
  const send = document.getElementById('fb-send');
  const HINTS = {
    feedback: 'Anything you like, or would change.',
    problem: 'What did you see, and roughly when? Which tile, post or page?',
    resource: 'The name of the place, and its website or address if you have it.',
    town: 'Which town and state, and what you would want to see for it.',
  };
  const want = new URLSearchParams(location.search).get('kind');
  if (want && HINTS[want]) kind.value = want;
  const setHint = () => { hint.textContent = HINTS[kind.value] || ''; };
  kind.addEventListener('change', setHint);
  setHint();
  // The page they came from, on this site only (helps with "this tile is wrong").
  let page = '';
  try { const r = new URL(document.referrer); if (r.host === location.host) page = r.pathname + r.hash; } catch { /* none */ }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    const msg = form.elements.message.value.trim();
    if (msg.length < 3) { err.textContent = 'Please write a few words first.'; form.elements.message.focus(); return; }
    send.disabled = true;
    send.textContent = 'Sending…';
    try {
      const res = await fetch('/api/feedback', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: kind.value, message: msg, name: form.elements.name.value, email: form.elements.email.value,
          website: form.elements.website.value, page, openedAt: opened }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "That didn't go through. Please try again in a minute.");
      form.hidden = true;
      document.getElementById('fb-done').hidden = false;
      window.umami?.track?.('feedback-sent', { kind: kind.value });
    } catch (x) {
      err.textContent = x.message;
      send.disabled = false;
      send.textContent = 'Send';
    }
  });
})();

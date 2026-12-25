// The Daily Buzz sign-up box (home page and /daily): sends JSON to /api/email/subscribe.
(() => {
  const opened = Date.now();
  document.querySelectorAll('form.daily-form').forEach((form) => {
    const err = form.querySelector('.daily-error');
    const btn = form.querySelector('button[type=submit]');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      const email = form.elements.email.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { err.textContent = "That email address doesn't look right."; form.elements.email.focus(); return; }
      btn.disabled = true;
      btn.textContent = 'Sending…';
      try {
        const res = await fetch('/api/email/subscribe', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, time: form.elements.time?.value || '', website: form.elements.website.value, openedAt: opened, turnstile: form.querySelector('[name="cf-turnstile-response"]')?.value || '' }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) throw new Error(data.error || "That didn't go through. Please try again in a minute.");
        form.querySelector('.daily-row').hidden = true;
        form.querySelector('.daily-note').hidden = true;
        if (form.querySelector('.daily-time')) form.querySelector('.daily-time').hidden = true;
        form.querySelector('.daily-done').hidden = false;
        window.umami?.track?.('daily-signup');
      } catch (x) {
        err.textContent = x.message;
        window.turnstile?.reset?.();
        btn.disabled = false;
        btn.textContent = 'Sign up';
      }
    });
  });
})();

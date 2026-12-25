// Visitor sign-in and settings sync (server side: src/accounts.js).
//
// Everything still lives on the device first (hearts, pins, colors, hidden tiles,
// compare picks), exactly as for a guest. When the person is signed in, this keeps the
// device and the account in step:
// - The first time an account is used on this device, the device's settings are merged
//   into the account (lists combined, the account's single values kept), then the
//   account's settings are copied down.
// - After that, a change here is sent up within a second, and a change made on another
//   device is copied down when this page loads or comes back to the front.
// Settings (app.js) shows the sign-in form through window.BUZZ_ACCOUNT.
(() => {
  const root = document.documentElement;
  const town = root.dataset.town || '';
  if (!town) return;
  const STATE_KEY = 'buzz-sync';
  const ls = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* storage blocked */ } },
  };
  const parse = (s, d) => { try { const v = JSON.parse(s); return v ?? d; } catch { return d; } };
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const KEYS = ['pins', `hearts:${town}`, `theme:${town}`, `hide:${town}`, `compare:${town}`];
  const kind = (k) => k.split(':')[0];
  const themeKey = () => window.BUZZ_THEME?.key || `buzz-theme:${town}`;

  // What this device has now, per setting.
  const read = {
    pins: () => (window.BUZZ_PINS ? window.BUZZ_PINS.list() : []),
    hearts: () => { const v = parse(ls.get('buzz-hearts'), []); return Array.isArray(v) ? v.map(String) : []; },
    theme: () => ls.get(themeKey()) || '',
    hide: () => { const v = parse(ls.get('buzz-hide'), []); return Array.isArray(v) ? v : []; },
    compare: () => { const v = parse(ls.get('buzz-compare'), null); return Array.isArray(v) ? v : null; },
  };
  // Put the account's value on this device.
  const write = {
    pins: (v) => window.BUZZ_PINS?.replace?.(v),
    hearts: (v) => { ls.set('buzz-hearts', JSON.stringify(v)); window.dispatchEvent(new Event('buzz-hearts')); },
    theme: (v) => {
      const def = window.BUZZ_THEME?.townDefault || 'lake';
      ls.set(themeKey(), v && v !== def ? v : null);
      const t = window.BUZZ_THEMES?.[v] ? v : def;
      root.dataset.palette = t;
      const m = document.querySelector('meta[name="theme-color"]');
      if (m && window.BUZZ_THEMES?.[t]) m.content = window.BUZZ_THEMES[t];
    },
    hide: (v) => { ls.set('buzz-hide', JSON.stringify(v)); root.dataset.hide = v.join(' '); },
    compare: (v) => ls.set('buzz-compare', v ? JSON.stringify(v) : null),
  };
  const current = (k) => read[kind(k)]();

  const loadState = () => { const s = parse(ls.get(STATE_KEY), {}); return { uid: s.uid || '', seen: s.seen || {} }; };
  const saveState = (s) => ls.set(STATE_KEY, JSON.stringify(s));

  const acct = { open: false, signedIn: false, email: '', devices: [], loaded: false, step: 'email', pendingEmail: '' };
  let srv = {};
  let applying = false;
  let loadedAt = 0;
  const emit = () => window.dispatchEvent(new Event('buzz-account'));

  async function api(path, body) {
    const res = await fetch(path, body === undefined ? { cache: 'no-store', credentials: 'same-origin' }
      : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw Object.assign(new Error(data.error || "That didn't go through. Please try again in a minute."), { status: res.status });
    return data;
  }

  function applyFromServer(keys, st) {
    let changed = false;
    applying = true;
    try {
      for (const k of keys) {
        const s = srv[k];
        if (!s) continue;
        if (!same(current(k), s.v)) { write[kind(k)](s.v); changed = true; }
        st.seen[k] = s.at;
      }
    } finally { applying = false; }
    if (changed) window.dispatchEvent(new Event('buzz-synced'));
  }

  async function load() {
    loadedAt = Date.now();
    let d;
    try { d = await api('/api/account'); } catch { acct.loaded = true; emit(); return; }
    Object.assign(acct, { open: !!d.open, signedIn: !!d.signedIn, email: d.email || '', devices: d.devices || [], loaded: true, dailyOpen: !!d.dailyOpen, daily: d.daily || null, dailyTime: d.dailyTime || null, admin: d.admin || null });
    if (!d.signedIn) {
      if (loadState().uid) saveState({ uid: '', seen: {} }); // signed out elsewhere: next sign-in merges again
      emit();
      return;
    }
    srv = d.prefs || {};
    let st = loadState();
    try {
      if (st.uid !== acct.email) {
        // First time this account is used on this device: merge what the device has.
        const mine = Object.fromEntries(KEYS.map((k) => [k, current(k)]));
        srv = (await api('/api/account/prefs', { mode: 'merge', prefs: mine })).prefs || srv;
        st = { uid: acct.email, seen: {} };
        applyFromServer(KEYS, st);
      } else {
        const up = {};
        const down = [];
        for (const k of KEYS) {
          const s = srv[k];
          if (s && s.at > (st.seen[k] || 0)) down.push(k);
          else if (!s || !same(current(k), s.v)) up[k] = current(k);
        }
        applyFromServer(down, st);
        if (Object.keys(up).length) await push(up, st);
      }
    } catch { /* offline or a hiccup: try again next time */ }
    saveState(st);
    emit();
    // Carry this sign-in to the town sites on other domains (telluride.buzz and the
    // *.thetown.buzz towns): a quick pass through each, ending back on this page.
    if (d.hop) location.replace(`/account/sync?back=${encodeURIComponent(location.href)}`);
  }

  async function push(values, st = loadState()) {
    srv = (await api('/api/account/prefs', { mode: 'set', prefs: values })).prefs || srv;
    for (const k of Object.keys(values)) if (srv[k]) st.seen[k] = srv[k].at;
    saveState(st);
  }

  // A setting changed on this device: send what differs from the account, a moment later.
  let timer = null;
  function changed() {
    if (applying || !acct.signedIn) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const up = {};
      for (const k of KEYS) if (!srv[k] || !same(current(k), srv[k].v)) up[k] = current(k);
      if (Object.keys(up).length) push(up).catch(() => { /* sent on the next load */ });
    }, 700);
  }
  ['buzz-hearts', 'buzz-pins', 'buzz-prefs'].forEach((e) => window.addEventListener(e, changed));
  // Back to this tab: pick up changes made on another device.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && acct.signedIn && Date.now() - loadedAt > 30e3) load();
  });

  const signedOut = () => {
    saveState({ uid: '', seen: {} });
    srv = {};
    Object.assign(acct, { signedIn: false, email: '', devices: [], daily: null, admin: null, step: 'email', pendingEmail: '' });
    emit();
  };

  window.BUZZ_ACCOUNT = {
    state: () => acct,
    async start(email, extra = {}) {
      await api('/api/account/start', { email, ...extra });
      Object.assign(acct, { step: 'code', pendingEmail: email });
      emit();
    },
    async verify(code) {
      await api('/api/account/verify', { email: acct.pendingEmail, code });
      acct.step = 'email';
      await load();
      window.umami?.track?.('account-signin');
    },
    /** The Daily Buzz for this town, on or off (signed in only). */
    async setDaily(on, time = null) {
      const r = await api('/api/account/daily', { on, ...(time ? { time } : {}) });
      acct.daily = r.daily;
      acct.dailyTime = r.dailyTime || acct.dailyTime;
      emit();
      if (on) window.umami?.track?.('daily-signup', { via: 'settings' });
    },
    back() { Object.assign(acct, { step: 'email' }); emit(); },
    async signOut(everywhere = false) {
      const r = await api('/api/account/signout', { everywhere, back: location.href });
      signedOut();
      if (r.hop) location.assign(r.hop); // sign out on the other town domains too
    },
    async remove() { await api('/api/account/delete', { confirm: true }); signedOut(); },
    reload: load,
  };

  load();
})();

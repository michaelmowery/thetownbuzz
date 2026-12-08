// Town picker: tapping the header logo opens a list of towns, each in its own
// logo. Without JavaScript the logo is a plain link home.
(() => {
  const brand = document.getElementById('brand');
  const menu = document.getElementById('town-menu');
  if (!brand || !menu) return;
  const set = (open) => {
    menu.hidden = !open;
    brand.setAttribute('aria-expanded', String(open));
    if (!open) return;
    // With a mouse, typing goes straight into the search; on a phone, don't pop the keyboard.
    const search = menu.querySelector('[data-town-search]');
    if (search && !search.hidden && matchMedia('(pointer: fine)').matches) search.focus({ preventScroll: true });
    else menu.querySelector('a:not([aria-current])')?.focus({ preventScroll: true });
  };
  brand.addEventListener('click', (e) => { e.preventDefault(); set(menu.hidden); });
  document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target) && !brand.contains(e.target)) set(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { set(false); brand.focus(); } });
})();

// Resources page: a jump link (#medical) opens that collapsed section.
(() => {
  const open = () => {
    const el = location.hash.length > 1 && document.getElementById(location.hash.slice(1));
    if (el && el.tagName === 'DETAILS') el.open = true;
  };
  window.addEventListener('hashchange', open);
  document.addEventListener('DOMContentLoaded', open);
})();

// Favorite hearts: a heart on each listing saves it on this device (localStorage, so
// each town site keeps its own), and hearted listings move to the top of their list.
// Signed-in visitors' hearts sync to their account (account.js).
(() => {
  const KEY = 'buzz-hearts';
  const read = () => {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(v) ? v.map(String).filter((id) => /^[\w-]{1,40}$/.test(id)) : [];
    } catch { return []; }
  };
  let ids = new Set(read());
  const set = (id, on) => {
    ids = new Set(read());
    if (on) ids.add(String(id)); else ids.delete(String(id));
    try { localStorage.setItem(KEY, JSON.stringify([...ids])); } catch { /* storage blocked: this visit only */ }
    window.dispatchEvent(new Event('buzz-hearts'));
  };
  window.BUZZ_HEARTS = { list: () => [...ids], has: (id) => ids.has(String(id)), set };

  // Each list remembers its own order, so an un-hearted listing goes back to its place.
  const lists = [...document.querySelectorAll('.res-list')].filter((ul) => ul.querySelector('li[data-res]'));
  lists.forEach((ul) => [...ul.children].forEach((li, i) => { li.heartOrder = i; }));
  function arrange() {
    for (const ul of lists) {
      const rows = [...ul.children];
      const on = (li) => (li.dataset.res && ids.has(li.dataset.res) ? 0 : 1);
      rows.sort((a, b) => on(a) - on(b) || a.heartOrder - b.heartOrder).forEach((li) => ul.appendChild(li));
      for (const li of rows) {
        const btn = li.querySelector('[data-heart]');
        if (!btn) continue;
        const hearted = ids.has(btn.dataset.heart);
        const name = (li.querySelector('.res-name')?.textContent || '').trim();
        btn.hidden = false;
        btn.setAttribute('aria-pressed', String(hearted));
        btn.setAttribute('aria-label', `${hearted ? 'Remove' : 'Save'} ${name} ${hearted ? 'from' : 'to'} favorites`);
        btn.title = hearted ? 'Remove from favorites' : 'Save to favorites';
        li.classList.toggle('res-hearted', hearted);
      }
    }
  }
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-heart]');
    if (!btn) return;
    e.preventDefault();
    set(btn.dataset.heart, btn.getAttribute('aria-pressed') !== 'true');
    btn.focus({ preventScroll: true });
  });
  window.addEventListener('buzz-hearts', () => { ids = new Set(read()); arrange(); });
  // Another tab of the same town changed them.
  window.addEventListener('storage', (e) => { if (e.key === KEY) window.dispatchEvent(new Event('buzz-hearts')); });
  arrange();
})();

// Resources: search box and category sub-tabs (All, Emergency, Medical, ...).
// A sub-tab shows only that section, opened; search shows only matching entries,
// with their sections opened. Both work together. Favorites shows only hearted entries,
// and its pill appears once something on this tab is hearted.
(() => {
  for (const tools of document.querySelectorAll('.res-tools')) {
    const root = tools.parentElement;
    const input = tools.querySelector('.res-search');
    const subs = [...tools.querySelectorAll('.res-sub')];
    const sections = [...root.querySelectorAll('details.res-cat')];
    const empty = root.querySelector('.res-empty');
    let cat = '';
    sections.forEach((d) => { if (d.open) d.setAttribute('data-start-open', ''); });
    input.hidden = false;
    const nav = tools.querySelector('.res-subtabs');
    const few = nav?.hasAttribute('data-few');
    const fav = subs.find((a) => a.dataset.cat === 'favorites');
    const hearted = (li) => !!(li.dataset.res && window.BUZZ_HEARTS?.has(li.dataset.res));
    const anyHearted = () => sections.some((d) => [...d.querySelectorAll('li[data-res]')].some(hearted));
    // Show the pills that apply: Favorites only with hearts here; with one section, only All + Favorites.
    function showPills() {
      const favs = anyHearted();
      subs.forEach((a) => { a.hidden = a === fav ? !favs : (few && !favs); });
      if (nav) nav.hidden = few && !favs;
      return favs;
    }
    showPills();

    function apply() {
      const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      let any = false;
      for (const d of sections) {
        let hits = 0;
        for (const li of d.querySelectorAll('li.res')) {
          const text = li.textContent.toLowerCase().replace(/\s+/g, ' ');
          const ok = words.every((w) => text.includes(w) || text.replace(/\D/g, '').includes(w.replace(/\D/g, '') || '\0'));
          const shown = ok && (cat !== 'favorites' || hearted(li));
          li.hidden = !shown;
          if (shown) hits++;
        }
        const show = (!cat || cat === 'favorites' || d.id === cat) && hits > 0;
        d.hidden = !show;
        if (show && (cat || words.length)) d.open = true;
        any ||= show;
      }
      empty.hidden = any;
    }
    function pick(c) {
      cat = c;
      subs.forEach((a) => a.setAttribute('aria-current', String(a.dataset.cat === cat)));
      if (!cat && !input.value.trim()) sections.forEach((d) => { d.open = d.hasAttribute('data-start-open'); });
      apply();
    }
    subs.forEach((a) => a.addEventListener('click', (e) => {
      e.preventDefault();
      pick(cat === a.dataset.cat ? '' : a.dataset.cat);
    }));
    // A heart added or removed: update the Favorites pill, and leave Favorites when it's empty.
    window.addEventListener('buzz-hearts', () => {
      if (!showPills() && cat === 'favorites') pick(''); else apply();
    });
    input.addEventListener('input', apply);
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { input.value = ''; apply(); } });
    // A shared link to a section (#medical) selects that sub-tab.
    const fromHash = () => { const id = location.hash.slice(1); if (subs.some((a) => a.dataset.cat === id && id && !a.hidden)) pick(id); };
    window.addEventListener('hashchange', fromHash);
    fromHash();
  }
})();

// Header messages: one open at a time, and a tap elsewhere (or Escape) closes it.
(() => {
  const notes = () => document.querySelectorAll('.note[open]');
  document.addEventListener('toggle', (e) => {
    if (e.target.matches?.('.note') && e.target.open) notes().forEach((n) => { if (n !== e.target) n.open = false; });
  }, true);
  document.addEventListener('click', (e) => { if (!e.target.closest('.note')) notes().forEach((n) => { n.open = false; }); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') notes().forEach((n) => { n.open = false; }); });
})();

// Town search (header picker and thetown.buzz): filters [data-q] towns as you type,
// hides a state heading with no towns left, and says when nothing matches.
(() => {
  for (const input of document.querySelectorAll('[data-town-search]')) {
    const root = input.parentElement;
    input.hidden = false;
    input.addEventListener('input', () => {
      const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      let any = false;
      for (const el of root.querySelectorAll('[data-q]')) {
        const ok = words.every((w) => el.dataset.q.includes(w));
        el.hidden = !ok;
        any ||= ok;
      }
      for (const g of root.querySelectorAll('[data-group]')) g.hidden = !g.querySelector('[data-q]:not([hidden])');
      const none = root.querySelector('[data-none]');
      if (none) none.hidden = any;
    });
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const first = root.querySelector('[data-q]:not([hidden]) a');
      if (first) { e.preventDefault(); first.click(); }
    });
  }
})();

// Pinned towns: a star on each town (header picker and thetown.buzz) pins it, and
// pinned towns move to a "Pinned" group on top. Pins live in one small cookie on
// thetown.buzz, so every town site and the hub see the same pins on this device.
// Settings (app.js) edits them through window.BUZZ_PINS.
(() => {
  const NAME = 'buzz-pins';
  const read = () => {
    const m = document.cookie.match(/(?:^|;\s*)buzz-pins=([^;]*)/);
    let v = '';
    try { v = m ? decodeURIComponent(m[1]) : ''; } catch { /* bad cookie: no pins */ }
    return [...new Set(v.split('.').filter((id) => /^[a-z0-9-]+$/.test(id)))];
  };
  const write = (ids) => {
    const host = location.hostname;
    // Shared by every *.thetown.buzz site; local test addresses keep it to themselves.
    const domain = /(^|\.)thetown\.buzz$/.test(host) ? '; Domain=thetown.buzz' : '';
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    const age = ids.length ? 400 * 86400 : 0;
    try { document.cookie = `${NAME}=${ids.join('.')}; Path=/; Max-Age=${age}; SameSite=Lax${domain}${secure}`; } catch { /* cookies blocked */ }
    window.dispatchEvent(new Event('buzz-pins'));
  };
  const set = (id, on) => {
    const ids = read().filter((x) => x !== id);
    if (on) ids.push(id);
    write(ids);
  };
  // replace: the whole list at once (account sync, account.js).
  window.BUZZ_PINS = { list: read, has: (id) => read().includes(id), set, replace: (ids) => write([...new Set(ids)].filter((id) => /^[a-z0-9-]+$/.test(id))) };

  // Each town remembers where it started, so unpinning puts it back in its state.
  const items = [...document.querySelectorAll('[data-pin-town]')];
  items.forEach((li, i) => { li.pinHome = li.parentElement; li.pinOrder = i; });
  const nameOf = (li) => (li.querySelector('strong')?.textContent || '').trim();
  function arrange() {
    const pins = new Set(read());
    for (const group of document.querySelectorAll('[data-pinned]')) {
      const root = group.parentElement;
      const list = group.querySelector('ul');
      const mine = items.filter((li) => root.contains(li));
      for (const li of mine) {
        const on = pins.has(li.dataset.pinTown);
        const btn = li.querySelector('[data-pin]');
        if (btn) {
          btn.setAttribute('aria-pressed', String(on));
          const name = nameOf(li).replace(/,.*/, '');
          btn.setAttribute('aria-label', `${on ? 'Unpin' : 'Pin'} ${name}`);
          btn.title = on ? `Unpin ${name}` : `Pin ${name} to the top`;
        }
        if (!on && li.parentElement === list) {
          const next = [...li.pinHome.children].find((x) => x.pinOrder > li.pinOrder);
          li.pinHome.insertBefore(li, next || null);
        }
      }
      mine.filter((li) => pins.has(li.dataset.pinTown)).sort((a, b) => nameOf(a).localeCompare(nameOf(b)))
        .forEach((li) => list.appendChild(li));
      for (const g of root.querySelectorAll('[data-group]')) g.hidden = !g.querySelector('[data-q]:not([hidden])');
    }
  }
  items.forEach((li) => { const b = li.querySelector('[data-pin]'); if (b) b.hidden = false; });
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pin]');
    if (!btn) return;
    e.preventDefault();
    set(btn.dataset.pin, btn.getAttribute('aria-pressed') !== 'true');
    btn.focus({ preventScroll: true });
  });
  window.addEventListener('buzz-pins', arrange);
  // Coming back from another town site (back button): its pins may have changed.
  window.addEventListener('pageshow', (e) => { if (e.persisted) arrange(); });
  arrange();
})();

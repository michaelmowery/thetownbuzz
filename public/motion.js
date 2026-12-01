// Small "live" animations for the town page (the Buzzy set picked in the Motion Lab, 2026-12-01).
// Everything here is decoration: if it fails or the visitor asks for reduced motion,
// the page works and looks the same, just still. The CSS lives in styles.css under
// "motion", wrapped in prefers-reduced-motion: no-preference.
// CSP: no inline style attributes, so sizes are set through element.style (CSSOM).

const $ = (s, el = document) => el.querySelector(s);
const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
export const still = () => reduce.matches;

/** Restart a one-shot CSS animation class, and take it off again when it's done. */
function replay(el, cls, ms) {
  if (!el || still()) return;
  el.classList.remove(cls);
  void el.offsetWidth; // let the browser see the class come off before it goes back on
  el.classList.add(cls);
  clearTimeout(el[`_t_${cls}`]);
  if (ms) el[`_t_${cls}`] = setTimeout(() => el.classList.remove(cls), ms);
}

/** A thin bar sweeps under the header each time fresh data arrives. */
export function sweep() {
  let bar = $('#syncbar');
  if (!bar) {
    const top = $('header.top');
    if (!top) return;
    bar = document.createElement('div');
    bar.id = 'syncbar';
    bar.className = 'syncbar';
    bar.setAttribute('aria-hidden', 'true');
    top.appendChild(bar);
  }
  replay(bar, 'go', 1300);
}

/** The live dot pops and the logo's radio waves ripple outward (new posts or alerts). */
export function ping() {
  replay($('#status'), 'hit', 800);
  replay($('header.top .logo'), 'cast', 5200);
}

// A small bee loops around the logo once per visit, on the first load.
const BEE = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
  <g class="wing"><ellipse cx="10" cy="7" rx="3.6" ry="4.6" fill="#fff" fill-opacity=".85" stroke="#1d1a12" stroke-width=".6"/></g>
  <g class="wing"><ellipse cx="13.6" cy="7" rx="3.6" ry="4.6" fill="#fff" fill-opacity=".85" stroke="#1d1a12" stroke-width=".6"/></g>
  <ellipse cx="11.5" cy="14" rx="7" ry="4.6" fill="#f2b632" stroke="#1d1a12" stroke-width=".8"/>
  <rect x="9" y="9.6" width="1.9" height="8.8" fill="#1d1a12"/><rect x="12.6" y="9.4" width="1.9" height="9.2" fill="#1d1a12"/>
  <circle cx="19.2" cy="13.6" r="2.7" fill="#1d1a12"/><path d="M4.6 14 2.2 14.6 4.6 15.2Z" fill="#1d1a12"/></svg>`;
export function bee() {
  if (still() || !CSS.supports?.('offset-path', 'path("M0 0 L1 1")')) return;
  try { if (sessionStorage.getItem('buzz-bee')) return; sessionStorage.setItem('buzz-bee', '1'); } catch { /* storage blocked: fly anyway */ }
  const wrap = $('header.top .brand-wrap');
  if (!wrap) return;
  const b = document.createElement('div');
  b.className = 'bee';
  b.setAttribute('aria-hidden', 'true');
  b.innerHTML = BEE;
  wrap.appendChild(b);
  replay(b, 'fly', 3000);
  setTimeout(() => b.remove(), 3100);
}

// ---------- tile numbers count up ----------
/** The big numbers on the tiles before a refresh: "weather:0" -> 28. */
export function readNumbers() {
  const out = new Map();
  document.querySelectorAll('.tile[data-tile]').forEach((t) => {
    t.querySelectorAll('.big, .stat b').forEach((el, i) => {
      const n = leadNum(el);
      if (n) out.set(`${t.dataset.tile}:${i}`, +n[0]);
    });
  });
  return out;
}
function leadNum(el) {
  const node = el.firstChild;
  return node && node.nodeType === 3 ? /^-?\d+/.exec(node.nodeValue) : null;
}
/** After a refresh, numbers that changed count from the old value to the new one. */
export function countUp(before) {
  if (still() || !before?.size) return;
  document.querySelectorAll('.tile[data-tile]').forEach((t) => {
    t.querySelectorAll('.big, .stat b').forEach((el, i) => {
      const from = before.get(`${t.dataset.tile}:${i}`);
      const m = leadNum(el);
      if (from == null || !m || +m[0] === from || Math.abs(+m[0] - from) > 500) return;
      const to = +m[0];
      const node = el.firstChild;
      const rest = node.nodeValue.slice(m[0].length);
      const t0 = performance.now();
      const step = (now) => {
        if (node.parentNode !== el) return; // re-rendered meanwhile
        const p = Math.min(1, (now - t0) / 900);
        node.nodeValue = `${Math.round(from + (to - from) * (1 - (1 - p) ** 3))}${rest}`;
        if (p < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
      if (to > from) replay(el, 'went-up', 1800);
    });
  });
}

/** A soft shine crosses the tiles whose content just changed, one after another. */
export function sheen(names) {
  names.forEach((name, i) => setTimeout(() => replay($(`.tile[data-tile="${name}"]`), 'sheen', 1100), i * 90));
}

/** The first time data fills the tiles, they rise in one after another. */
export function tilesIn() {
  if (still()) return;
  replay($('.tiles'), 'loaded', 1400);
}

// ---------- "N new posts" button when the visitor has scrolled past the top of the feed ----------
let pillCount = 0;
export function newPostsButton(n) {
  const wrap = $('.feed-wrap');
  const feed = $('#feed');
  if (!wrap || !feed || !n || wrap.getBoundingClientRect().top >= 0) return;
  pillCount += n;
  let btn = $('#new-posts');
  const label = `${pillCount} new post${pillCount > 1 ? 's' : ''} ↑`;
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'new-posts';
    btn.className = 'new-posts';
    btn.addEventListener('click', () => {
      wrap.scrollIntoView({ behavior: still() ? 'auto' : 'smooth', block: 'start' });
      clearNewPosts();
    });
    feed.before(btn);
    btn.textContent = label;
    replay(btn, 'drop', 700);
  } else {
    btn.textContent = label;
    replay(btn, 'bump', 450);
  }
}
function clearNewPosts() {
  pillCount = 0;
  $('#new-posts')?.remove();
}
window.addEventListener('scroll', () => {
  if (pillCount && $('.feed-wrap')?.getBoundingClientRect().top >= 0) clearNewPosts();
}, { passive: true });

// ---------- sliding underline under the tabs ----------
export function placeTabInk() {
  const tabs = $('.feed-wrap .tabs');
  if (!tabs) return;
  let ink = $('.tab-ink', tabs);
  if (!ink) {
    ink = document.createElement('span');
    ink.className = 'tab-ink';
    ink.setAttribute('aria-hidden', 'true');
    tabs.appendChild(ink);
    tabs.classList.add('has-ink');
  }
  const sel = $('[role=tab][aria-selected="true"]', tabs);
  if (!sel || !sel.offsetWidth) return;
  ink.style.width = `${sel.offsetWidth}px`;
  ink.style.transform = `translateX(${sel.offsetLeft}px)`;
}
window.addEventListener('resize', placeTabInk);
document.fonts?.ready.then(placeTabInk);

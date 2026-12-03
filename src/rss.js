// Minimal RSS 2.0 / Atom parser. No dependencies; tolerant of the CivicPlus and
// WordPress feeds the pilot uses. Not a general XML parser.

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  // Typographic marks WordPress writes as named entities: '5&rdquo; 24 hours' must read
  // as 5 inches (Silverton Mountain's snow report), and titles keep their quotes and dashes.
  rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201d', ldquo: '\u201c', ndash: '\u2013', mdash: '\u2014',
  hellip: '\u2026', prime: '\u2032', Prime: '\u2033', deg: '\u00b0', middot: '\u00b7',
};

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? m;
  });
}

function unwrap(s) {
  if (s == null) return null;
  const cdata = s.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  return cdata ? cdata[1] : decodeEntities(s);
}

/** Strip HTML to plain text for summaries. */
export function htmlToText(html) {
  if (!html) return '';
  return decodeEntities(
    html
      .replace(/<!\[CDATA\[|\]\]>/g, '')
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

function tag(block, name) {
  // name may include a namespace prefix, e.g. "calendarEvent:EventDates"
  const re = new RegExp(`<${name.replace(/[:.]/g, '\\$&')}(?:\\s[^>]*)?>([\\s\\S]*?)</${name.replace(/[:.]/g, '\\$&')}>`, 'i');
  const m = block.match(re);
  return m ? unwrap(m[1]).trim() : null;
}

function attr(block, name, attrName) {
  const re = new RegExp(`<${name}\\b[^>]*\\b${attrName}=["']([^"']+)["'][^>]*>`, 'i');
  const m = block.match(re);
  return m ? decodeEntities(m[1]) : null;
}

export function parseFeed(xml) {
  const items = [];
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml);
  const blocks = xml.match(isAtom ? /<entry[\s>][\s\S]*?<\/entry>/gi : /<item[\s>][\s\S]*?<\/item>/gi) || [];
  for (const b of blocks) {
    const title = htmlToText(tag(b, 'title') || '');
    const link = isAtom
      ? attr(b, 'link', 'href')
      : tag(b, 'link') || attr(b, 'link', 'href') || tag(b, 'guid');
    const guid = tag(b, isAtom ? 'id' : 'guid') || link || title;
    const date = tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date');
    const descHtml = tag(b, 'content:encoded') || tag(b, 'description') || tag(b, 'summary') || tag(b, 'content') || '';
    items.push({
      guid,
      title,
      link: link ? link.trim() : null,
      publishedAt: parseDate(date),
      summary: htmlToText(descHtml),
      // CivicPlus calendar feeds carry event times in their own namespace.
      eventDates: tag(b, 'calendarEvent:EventDates'),
      eventTimes: tag(b, 'calendarEvent:EventTimes'),
      eventLocation: tag(b, 'calendarEvent:Location'),
      image: feedImage(b, link),
      categories: (b.match(/<category[^>]*>([\s\S]*?)<\/category>/gi) || []).map((c) => htmlToText(unwrap(c.replace(/<\/?category[^>]*>/gi, '')))),
    });
  }
  return items;
}

/**
 * The story's picture, if the feed gives one: media:content / media:thumbnail (Media RSS),
 * an image enclosure, an Atom enclosure link, or the first real <img> in the post body.
 */
export function feedImage(block, base) {
  const tags = block.match(/<(?:media:content|media:thumbnail|enclosure|link)\b[^>]*>/gi) || [];
  const cands = [];
  for (const t of tags) {
    const url = t.match(/\b(?:url|href)=["']([^"']+)["']/i)?.[1];
    if (!url) continue;
    const type = t.match(/\btype=["']([^"']+)["']/i)?.[1] || '';
    const medium = t.match(/\bmedium=["']([^"']+)["']/i)?.[1] || '';
    const name = t.match(/^<([\w:]+)/)[1].toLowerCase();
    if (name === 'link' && !/\brel=["']enclosure["']/i.test(t)) continue;
    if ((name === 'enclosure' || name === 'link') && !/^image\//i.test(type)) continue;
    if (name === 'media:content' && medium && medium !== 'image') continue;
    if (name === 'media:content' && !medium && type && !/^image\//i.test(type)) continue;
    const width = Number(t.match(/\bwidth=["']?(\d+)/i)?.[1]) || 0;
    // Prefer full images over thumbnails, and the widest of several sizes.
    cands.push({ url: decodeEntities(url), rank: (name === 'media:thumbnail' ? 0 : 1) * 1e5 + width });
  }
  cands.sort((a, b) => b.rank - a.rank);
  for (const c of cands) { const u = cleanImageUrl(c.url, base); if (u) return u; }
  // WordPress and most CMSs put the featured image at the top of the post body.
  const body = unwrap(block.match(/<content:encoded[^>]*>([\s\S]*?)<\/content:encoded>/i)?.[1] ?? '') + ' ' + unwrap(block.match(/<description[^>]*>([\s\S]*?)<\/description>/i)?.[1] ?? '');
  return firstImg(body, base);
}

/** The first <img> in some HTML that looks like a picture, not an icon or tracking pixel. */
export function firstImg(html, base) {
  for (const m of String(html || '').matchAll(/<img\b[^>]*>/gi)) {
    const t = m[0];
    const w = Number(t.match(/\bwidth=["']?(\d+)/i)?.[1]) || 0;
    const h = Number(t.match(/\bheight=["']?(\d+)/i)?.[1]) || 0;
    if ((w && w < 80) || (h && h < 60)) continue;
    // Lazy-loading themes keep the real picture in data-src and a placeholder in src.
    const src = t.match(/\sdata-(?:lazy-)?src=["']([^"']+)["']/i)?.[1]
      || t.match(/\s(?:data-)?srcset=["']([^"'\s]+)/i)?.[1]
      || t.match(/\ssrc=["']([^"']+)["']/i)?.[1];
    const u = src && cleanImageUrl(decodeEntities(src), base);
    if (u) return u;
  }
  return null;
}

const NOT_A_PHOTO = /(feeds\.feedburner|\/smilies\/|\/emoji\/|gravatar\.com|pixel|spacer|blank\.gif|placeholder|lazy[-_]?load|1x1|transparent\.|\/share[-_]?buttons?|\/icons?\/|logo|favicon|\.svg(\?|$)|doubleclick|stats\.wp\.com)/i;

/**
 * An image address safe to show: absolute https (http is upgraded, since the site is
 * https-only), not a data: URL, not an obvious icon, logo or tracking pixel.
 */
export function cleanImageUrl(src, base) {
  if (!src) return null;
  let u;
  try { u = new URL(String(src).trim(), base || undefined); } catch { return null; }
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  if (NOT_A_PHOTO.test(u.pathname + u.search) || NOT_A_PHOTO.test(u.hostname)) return null;
  const href = u.href;
  return href.length <= 1000 ? href : null;
}

export function parseDate(s) {
  if (!s) return null;
  const t = Date.parse(s.trim());
  return Number.isFinite(t) ? t : null;
}

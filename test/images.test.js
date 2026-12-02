import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { parseFeed, cleanImageUrl } from '../src/rss.js';
import { feedToItems } from '../src/sources/feeds.js';
import { pageToPosts } from '../src/sources/webpage.js';
import { pagePreviewImage, fillImages } from '../src/images.js';

const town = { id: 't', timezone: 'America/Denver' };
const rss = (item) => `<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>
<item><title>Story one headline</title><link>https://news.example.com/story-1</link><guid>s1</guid><pubDate>${new Date().toUTCString()}</pubDate>${item}</item></channel></rss>`;

test('feed images: media:content, widest first, over a thumbnail', () => {
  const [e] = parseFeed(rss(`<media:thumbnail url="https://cdn.example.com/a-150.jpg" width="150"/>
    <media:content url="https://cdn.example.com/a-600.jpg" medium="image" width="600"/>
    <media:content url="https://cdn.example.com/a-1200.jpg" medium="image" width="1200"/>`));
  assert.equal(e.image, 'https://cdn.example.com/a-1200.jpg');
});

test('feed images: image enclosure, not an audio one; http becomes https', () => {
  assert.equal(parseFeed(rss('<enclosure url="https://cdn.example.com/show.mp3" type="audio/mpeg" length="1"/>'))[0].image, null);
  assert.equal(parseFeed(rss('<enclosure url="http://cdn.example.com/p.jpg" type="image/jpeg" length="1"/>'))[0].image, 'https://cdn.example.com/p.jpg');
});

test('feed images: first real <img> in the post body, skipping pixels and smilies', () => {
  const body = `<content:encoded><![CDATA[<p><img src="https://s.w.org/images/core/emoji/14/72x72/1f600.png" width="72"/>
    <img src="https://pixel.wp.com/g.gif" width="1" height="1"/>
    <img width="1024" height="683" src="/wp-content/uploads/2026/12/plow.jpg" class="wp-post-image"/> Snow plows out.</p>]]></content:encoded>`;
  const [e] = parseFeed(rss(body));
  assert.equal(e.image, 'https://news.example.com/wp-content/uploads/2026/12/plow.jpg');
  const [item] = feedToItems(rss(body), { id: 'x', label: 'X News', category: 'news' }, town);
  assert.equal(item.image, e.image);
});

test('feed images: none when the feed has no picture', () => {
  assert.equal(parseFeed(rss('<description>Just text.</description>'))[0].image, null);
});

test('cleanImageUrl rejects data:, javascript:, logos and over-long addresses', () => {
  assert.equal(cleanImageUrl('data:image/png;base64,AAAA'), null);
  assert.equal(cleanImageUrl('javascript:alert(1)'), null);
  assert.equal(cleanImageUrl('https://x.org/site-logo.png'), null);
  assert.equal(cleanImageUrl(`https://x.org/${'a'.repeat(1200)}.jpg`), null);
  assert.equal(cleanImageUrl('//cdn.x.org/p.jpg', 'https://x.org/'), 'https://cdn.x.org/p.jpg');
});

test('web page posts: a card link carries its picture', () => {
  const html = `<div class="news">
    <a href="/news/council-approves-budget"><img src="/img/placeholder.gif" data-src="/media/budget.jpg" width="400"><h3>Council approves the 2027 budget</h3></a>
    <a href="/news/plow-schedule"><h3>New plow schedule for winter streets</h3></a></div>`;
  const posts = pageToPosts(html, { url: 'https://town.example.gov/news', linkPattern: '/news/' });
  assert.equal(posts[0].image, 'https://town.example.gov/media/budget.jpg');
  assert.equal(posts[1].image, null);
});

test('web page posts: a separate thumbnail link to the same post counts', () => {
  const html = `<a href="/news/trail-closure"><img src="/media/trail.jpg"></a><a href="/news/trail-closure">Bear Creek trail closes for repairs</a>`;
  const [p] = pageToPosts(html, { url: 'https://town.example.gov/news', linkPattern: '/news/' });
  assert.equal(p.title, 'Bear Creek trail closes for repairs');
  assert.equal(p.image, 'https://town.example.gov/media/trail.jpg');
});

test('article preview image: og:image, else twitter:image', () => {
  assert.equal(pagePreviewImage('<head><meta content="/i/lead.jpg" property="og:image"><meta name="twitter:image" content="https://x.org/t.jpg"></head>', 'https://x.org/a/1'), 'https://x.org/i/lead.jpg');
  assert.equal(pagePreviewImage('<head><meta name="twitter:image" content="https://x.org/t.jpg"></head>', 'https://x.org/a/1'), 'https://x.org/t.jpg');
  assert.equal(pagePreviewImage('<head><title>No picture</title></head>', 'https://x.org/a/1'), null);
});

test('image lookups: fill once per link, keep the picture when the feed stops sending one', async () => {
  const db = openDb(':memory:');
  const now = Date.now();
  db.syncItems('t', 'feed-a', [
    { extId: '1', sourceLabel: 'A', category: 'news', title: 'With a picture page', link: 'https://x.org/1', publishedAt: now },
    { extId: '2', sourceLabel: 'A', category: 'news', title: 'Page without a picture', link: 'https://x.org/2', publishedAt: now - 1000 },
    { extId: '3', sourceLabel: 'A', category: 'news', title: 'Feed sent one', link: 'https://x.org/3', publishedAt: now - 2000, image: 'https://x.org/feed.jpg' },
    { extId: '4', sourceLabel: 'A', category: 'roads', title: 'Road item', link: 'https://x.org/4', publishedAt: now },
  ]);
  const asked = [];
  const get = async (url) => { asked.push(url); return url.endsWith('/1') ? '<meta property="og:image" content="https://x.org/og.jpg">' : '<p>none</p>'; };
  const r = await fillImages(db, { get, log: {} });
  assert.deepEqual(asked.sort(), ['https://x.org/1', 'https://x.org/2']);
  assert.deepEqual(r, { looked: 2, found: 1 });
  const byTitle = Object.fromEntries(db.feed('t').map((p) => [p.title, p.image]));
  assert.equal(byTitle['With a picture page'], 'https://x.org/og.jpg');
  assert.equal(byTitle['Page without a picture'], null);
  assert.equal(byTitle['Feed sent one'], 'https://x.org/feed.jpg');
  // A second pass has nothing left to look up.
  assert.deepEqual(await fillImages(db, { get, log: {} }), { looked: 0, found: 0 });
  // The feed re-lists item 3 without its picture: the saved one stays.
  db.syncItems('t', 'feed-a', [{ extId: '3', sourceLabel: 'A', category: 'news', title: 'Feed sent one', link: 'https://x.org/3', publishedAt: now - 2000 }], { deactivateMissing: false });
  assert.equal(db.feed('t').find((p) => p.title === 'Feed sent one').image, 'https://x.org/feed.jpg');
});

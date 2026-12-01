import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { feedbackUrl, formLinks } from '../src/forms.js';
import { renderTemplate } from '../src/brand.js';
import { renderHub } from '../src/hub.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const page = (f) => fs.readFileSync(path.join(root, 'public', f), 'utf8');
const town = { id: 'fortcollins', name: 'Fort Collins', state: 'CO', hostnames: ['fortcollins.thetown.buzz'], brand: {}, sources: [] };

test('form links go to our own /feedback page', () => {
  assert.equal(feedbackUrl(), '/feedback');
  assert.equal(feedbackUrl({ kind: 'resource' }), '/feedback?kind=resource');
  assert.deepEqual(formLinks(), { suggestUrl: '/feedback?kind=resource', suggestTownUrl: '/feedback?kind=town', feedbackUrl: '/feedback', supportUrl: '/feedback?kind=problem' });
});

test('town pages link the form on the same tab, no third-party forms', () => {
  for (const f of ['index.html', 'guide.html', 'resources.html', 'about.html']) {
    const out = renderTemplate(page(f), '.html', town, [town]);
    assert.ok(out.includes('href="/feedback?kind=problem"'), f);
    assert.ok(!/clickup/i.test(out), f);
    assert.ok(!/\{\{\w+\}\}/.test(out), f);
    for (const a of out.match(/<a [^>]*href="\/feedback[^>]*>/g)) assert.ok(!a.includes('_blank'), f);
  }
  const idx = renderTemplate(page('index.html'), '.html', town, [town]);
  assert.match(idx, /Don't see your town\? <strong>Suggest a town<\/strong>/);
  assert.equal((idx.match(/Suggest a resource/g) || []).length, 4); // Food, Shops, Lodging, Essentials
});

test('hub links Suggest a town to the form', () => {
  const out = renderHub(page('hub.html'), [town], () => []);
  assert.ok(out.includes('href="/feedback?kind=town"'));
  assert.ok(!/\{\{\w+\}\}/.test(out));
});

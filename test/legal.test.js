import test from 'node:test';
import assert from 'node:assert/strict';
import { LEGAL, LEGAL_PAGES, legalFor, legalLinks, legalNav } from '../src/legal.js';
import { renderTemplate } from '../src/brand.js';

test('three policy pages at fixed paths', () => {
  assert.deepEqual(LEGAL_PAGES.map((p) => p.path), ['/privacy', '/terms', '/acceptable-use']);
  assert.equal(legalFor('/terms').title, 'Terms of Use');
  assert.equal(legalFor('/nope'), null);
});

test('each page names the operator and contact, and links the others', () => {
  for (const p of LEGAL_PAGES) assert.ok(p.body.includes(LEGAL.contactEmail), p.path);
  assert.ok(legalFor('/terms').body.includes(LEGAL.operator));
  assert.ok(legalFor('/privacy').body.includes(LEGAL.operator));
  assert.match(legalNav('/privacy'), /href="\/privacy" aria-current="page"/);
  assert.match(legalLinks(), /href="\/privacy".*href="\/terms".*href="\/acceptable-use"/);
});

test('footers get the policy links unescaped', () => {
  const town = { id: 't', name: 'Testville', hostnames: ['testville.thetown.buzz'], brand: {} };
  const html = renderTemplate('<p>{{legalLinks}}</p>', '.html', town);
  assert.match(html, /<a href="\/privacy">Privacy<\/a>/);
});

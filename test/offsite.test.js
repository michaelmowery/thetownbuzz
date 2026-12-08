import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offsiteText, serverSettings } from '../src/admin.js';

const NOW = Date.parse('2026-12-08T12:00:00Z');

test('off-site backup status line', () => {
  assert.equal(offsiteText(null, NOW), 'Not set up');
  assert.equal(offsiteText({ at: 'junk' }, NOW), 'Not set up');
  assert.equal(offsiteText({ ok: true, at: '2026-12-08T10:15:00Z' }, NOW), 'Dec 8, 2026, 3:15 AM Mountain');
  assert.match(offsiteText({ ok: true, at: '2026-12-06T10:15:00Z' }, NOW), /over a day old/);
  assert.match(offsiteText({ ok: false, at: '2026-12-08T10:15:00Z' }, NOW), /^FAILED Dec 8/);
});

test('admin Settings has the off-site line', () => {
  const items = serverSettings({}, {}).find((g) => g.title === 'Server').items;
  assert.equal(items.find((i) => i.label === 'Last off-site backup').value, 'Not set up');
});

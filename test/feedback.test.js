import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFeedback, createLimiter } from '../src/feedback.js';
import { openDb } from '../src/db.js';

test('checks a submission', () => {
  const r = checkFeedback({ kind: 'problem', message: '  Roads tile is stale ', email: 'a@b.co', page: '/x', openedAt: 0 });
  assert.deepEqual(r, { ok: true, entry: { kind: 'problem', message: 'Roads tile is stale', email: 'a@b.co', name: '', page: '/x' } });
  assert.equal(checkFeedback({ kind: 'weird', message: 'hello' }).entry.kind, 'feedback');
  assert.equal(checkFeedback({ message: 'x' }).ok, false);
  assert.equal(checkFeedback({ message: 'hello', email: 'nope' }).ok, false);
  assert.equal(checkFeedback({ message: 'y'.repeat(4001) }).ok, false);
});

test('bots get a quiet no', () => {
  assert.deepEqual(checkFeedback({ message: 'buy now', website: 'spam.example' }), { ok: false, silent: true, error: 'spam' });
  const now = 1_000_000;
  assert.equal(checkFeedback({ message: 'hello there', openedAt: now - 500 }, now).silent, true);
  assert.equal(checkFeedback({ message: 'hello there', openedAt: now - 5000 }, now).ok, true);
});

test('limits each address', () => {
  const allow = createLimiter({ max: 2, windowMs: 1000 });
  assert.equal(allow('1.2.3.4', 0), true);
  assert.equal(allow('1.2.3.4', 10), true);
  assert.equal(allow('1.2.3.4', 20), false);
  assert.equal(allow('5.6.7.8', 20), true);
  assert.equal(allow('1.2.3.4', 1500), true);
});

test('saved, listed, marked done and deleted', () => {
  const db = openDb(':memory:');
  const id = db.addFeedback({ town: 'telluride', kind: 'resource', message: 'Add the bakery' });
  db.addFeedback({ town: 'hub', kind: 'town', message: 'Add Salida' });
  assert.equal(db.countNewFeedback(), 2);
  assert.equal(db.listFeedback({ status: 'new' })[1].message, 'Add the bakery');
  db.setFeedbackStatus(id, 'done');
  assert.equal(db.listFeedback({ status: 'done' }).length, 1);
  assert.equal(db.getFeedback(id).town, 'telluride');
  db.deleteFeedback(id);
  assert.equal(db.listFeedback().length, 1);
});

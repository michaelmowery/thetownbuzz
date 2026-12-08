// Quick add: reading a pasted post into event or resource fields (rules and AI).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventFromText, resourceFromText, findDate, findTime, quickParse } from '../src/quick-add.js';

const town = { id: 'telluride', name: 'Telluride', state: 'CO', timezone: 'America/Denver', location: { lat: 37.9375, lon: -107.8123 } };
const now = Date.parse('2026-12-08T16:00:00Z');
const NOEL = `Mark your calendars! Noel Night 2026🎄✨

Join us Wednesday evening, December 9, as the ceremonial Ski Tree lights up at dusk and Telluride welcomes the holiday season.

🎿Ski Tree lighting at dusk
🚗Free parking all day throughout the town of Telluride
🛍️Holiday discounts from participating local merchants, many throughout the day

Come downtown, kick off the season with your neighbors. See you there!`;

test('quick add: a town Facebook post becomes an event', () => {
  const e = eventFromText(NOEL, { town, now });
  assert.equal(e.title, 'Noel Night');
  assert.equal(e.date, '2026-12-09');
  assert.equal(e.time, '4:50 pm'); // "dusk" = sunset in Telluride that day
  assert.equal(e.place, 'Downtown Telluride');
  assert.match(e.details, /Free parking all day/);
  assert.match(e.details, /Holiday discounts/);
  assert.doesNotMatch(e.details, /See you there|Mark your/);
});

test('quick add: dates and times in the usual shapes', () => {
  const today = '2026-12-08';
  assert.equal(findDate('Sat, Jan 3', today), '2027-01-03'); // next one after today
  assert.equal(findDate('on 12/20', today), '2026-12-20');
  assert.equal(findDate('March 14, 2027', today), '2027-03-14');
  assert.equal(findDate('the 5th of February', today), '2027-02-05');
  assert.equal(findDate('tomorrow night', today), '2026-12-09');
  assert.equal(findDate('this Saturday', today), '2026-12-12');
  assert.equal(findDate('no date here', today), '');
  assert.equal(findTime('Doors 7:30 PM'), '7:30 pm');
  assert.equal(findTime('from 6 to 8 p.m.'), '6-8 pm');
  assert.equal(findTime('starts at 18:00'), '18:00');
  assert.equal(findTime('at noon'), '12 pm');
  const e = eventFromText('Live music tonight at the Sheridan Opera House 7:30-10 pm! Tickets https://example.com/tix', { town, now });
  assert.deepEqual([e.title, e.date, e.time, e.place, e.link], ['Live music tonight at the Sheridan Opera House', '2026-12-08', '7:30-10 pm', 'Sheridan Opera House', 'https://example.com/tix']);
});

test('quick add: a business listing from pasted details', () => {
  const r = resourceFromText('Brown Dog Pizza\nDetroit-style pizza and great happy hour\n110 E Colorado Ave, Telluride, CO 81435\n(970) 728-8046\nOpen daily 11 am - 10 pm\nwww.browndogpizza.net');
  assert.deepEqual(r, {
    name: 'Brown Dog Pizza', category: 'food', phone: '(970) 728-8046', phone2: '', website: 'https://www.browndogpizza.net',
    address: '110 E Colorado Ave, Telluride, CO 81435', hours: 'Open daily 11 am - 10 pm', tags: '', note: 'Detroit-style pizza and great happy hour.',
  });
});

test('quick add: uses Claude when a key is set, the rules when not or on errors', async () => {
  const noKey = await quickParse({ kind: 'event', text: NOEL, town, now, env: {} });
  assert.equal(noKey.by, 'rules');
  let sent = null;
  const fakeFetch = async (url, opts) => {
    sent = { url, headers: opts.headers, body: JSON.parse(opts.body) };
    return { ok: true, status: 200, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ title: 'Noel Night', date: '2026-12-09', time: 'dusk', place: 'Downtown Telluride', details: 'Ski Tree lighting, free parking, merchant discounts.', link: '', postedBy: 'Town of Telluride', notes: '' }) }] }) };
  };
  const ai = await quickParse({ kind: 'event', text: NOEL, town, now, env: { ANTHROPIC_API_KEY: 'k' }, fetchImpl: fakeFetch });
  assert.equal(ai.by, 'ai');
  assert.equal(sent.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(sent.headers['x-api-key'], 'k');
  assert.equal(sent.body.output_config.format.type, 'json_schema');
  assert.match(sent.body.messages[0].content, /Today is 2026-12-08/);
  assert.deepEqual([ai.fields.title, ai.fields.time, ai.fields.postedBy], ['Noel Night', '4:50 pm', 'Town of Telluride']);
  assert.match(ai.fields.details, /^Starts at dusk \(about 4:50 pm\)\. Ski Tree/);

  const broken = async () => ({ ok: false, status: 500, json: async () => ({ error: { message: 'overloaded' } }) });
  const fell = await quickParse({ kind: 'event', text: NOEL, town, now, env: { ANTHROPIC_API_KEY: 'k' }, fetchImpl: broken, log: { warn() {} } });
  assert.equal(fell.by, 'rules');
  assert.equal(fell.aiError, 'overloaded');
  assert.equal(fell.fields.date, '2026-12-09');
  await assert.rejects(quickParse({ kind: 'event', text: '  ', town, env: {} }), /Paste/);
});

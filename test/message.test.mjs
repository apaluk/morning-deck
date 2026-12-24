// The morning message to Microsoft Teams: scripts/sync/message.js builds the card from the rows of the brief.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAll, exampleConfig } from './harness.mjs';

const FILE = 'scripts/sync/message.js';
const config = (message = {}) => ({ ...exampleConfig, message: { enabled: true, time: '08:00', skipDates: [], dashboardUrl: 'http://localhost:3000', ...message } });
const row = (o) => ({ icon: '!', title: 'SD-1 breached its SLA', sub: 'Login fails · mine', url: 'https://jira.example/SD-1', tone: 'bad', total: 3, verdict: 'bad', ...o });
const rows = [row(), row({ icon: '✕', title: 'Build failed: Fix crash', sub: 'Android · Unit tests', url: '#', tone: 'bad' }), row({ icon: '✓', title: 'Merge “Offline maps”', sub: null, url: null, tone: 'good' })];
const MONDAY = '2026-12-07T08:00:00';
// at the message time: the node Message webhook did not run
const atTime = (input, message, now = MONDAY) => runAll(FILE, { input, config: config(message), now }).output;
// "Send a test message" on the setup page: the node Message webhook ran
const sendNow = (input, message, now = MONDAY) => runAll(FILE, { input, nodes: { 'Message webhook': [{}] }, config: config(message), now }).output;
const card = (out) => out[0].message.attachments[0].content;
const texts = (out) => JSON.stringify(card(out));

test('the card: the count, the health and one block for each item, with a link when there is one', () => {
  const out = atTime(rows);
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].test, out[0].items, out[0].total], [false, 3, 3]);
  assert.equal(out[0].message.type, 'message');
  assert.equal(out[0].message.attachments[0].contentType, 'application/vnd.microsoft.card.adaptive');
  const c = card(out);
  assert.deepEqual([c.type, c.version], ['AdaptiveCard', '1.4']);
  assert.equal(c.body[0].text, 'Good morning. 3 things need you.');
  assert.deepEqual([c.body[1].text, c.body[1].color], ['Overall health: Needs attention', 'Attention']);
  const blocks = c.body.filter((b) => b.type === 'Container');
  assert.equal(blocks.length, 3);
  assert.deepEqual(blocks[0].items.map((t) => t.text), ['! SD-1 breached its SLA', 'Login fails · mine']);
  assert.deepEqual(blocks[0].selectAction, { type: 'Action.OpenUrl', url: 'https://jira.example/SD-1' });
  assert.equal(blocks[1].selectAction, undefined, 'an address that is not a web address is no link');
  assert.deepEqual([blocks[2].items.length, blocks[2].items[0].color], [1, 'Good'], 'an item without a second line');
  assert.deepEqual(c.actions, [{ type: 'Action.OpenUrl', title: 'Open the board', url: 'http://localhost:3000' }]);
  assert.ok(!texts(out).includes('This is a test'));
});

test('the brief shows the most urgent items only: the card says how many more there are', () => {
  const out = atTime(rows.map((r) => ({ ...r, total: 12, verdict: 'warn' })));
  assert.equal(card(out).body[0].text, 'Good morning. 12 things need you.');
  assert.match(texts(out), /\+9 more, less urgent/);
  assert.match(texts(out), /Overall health: Watch/);
});

test('no message at the message time: an empty brief, and a day of skipDates', () => {
  // the Postgres node gives one empty item when the query has no rows
  assert.deepEqual(atTime([{}]), []);
  assert.deepEqual(atTime([]), []);
  assert.deepEqual(atTime(rows, { skipDates: ['2026-12-07'] }), []);
  assert.equal(atTime(rows, { skipDates: ['2026-12-08'] }).length, 1, 'another day');
});

test('"Send a test message" always sends, also with an empty brief and on a day without a message', () => {
  const empty = sendNow([{}], { skipDates: ['2026-12-07'] });
  assert.equal(empty.length, 1);
  assert.equal(empty[0].test, true);
  assert.equal(card(empty).body[0].text, 'Good morning. Nothing needs you.');
  assert.match(texts(empty), /This is a test from the Morning Deck setup page/);
  assert.equal(card(sendNow(rows, {}, '2026-12-07T15:00:00')).body[0].text, 'Good afternoon. 3 things need you.');
});

test('a failed brief query is an error, not an empty message', () => {
  assert.throws(() => atTime([{ error: { message: 'relation "board_prs" does not exist' } }]), /The notification query failed: relation/);
});

test('without a dashboard address the card has no button', () => {
  assert.equal(card(atTime(rows, { dashboardUrl: undefined })).actions, undefined);
});

test('a quiet day: no message when no item is red or amber, but "Send a test message" still sends', () => {
  const calm = [row({ icon: '✓', title: 'Merge “Offline maps”', tone: 'good', verdict: 'good', total: 1, attention: 0 })];
  assert.deepEqual(atTime(calm), []);
  assert.equal(atTime([row({ attention: 1 })]).length, 1);
  assert.equal(sendNow(calm).length, 1);
});

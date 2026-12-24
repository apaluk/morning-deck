// When the jobs of a user are due (scripts/sync/schedule.mjs), with fixed times.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueKinds, messageCron, syncCron, validZone } from '../scripts/sync/schedule.mjs';
import { nextRun } from '../board/next-sync.js';

const at = (iso) => new Date(iso);
const due = (config, from, to, userId = 'local') => dueKinds({ userId, config, from: at(from), to: at(to), env: { TZ: 'UTC' } });

test('the default hourly sync has a minute from the user id; another expression stays; manual has no sync', () => {
  const cron = syncCron('local');
  assert.match(cron, /^\d{1,2} \* \* \* \*$/);
  assert.equal(syncCron('local'), cron, 'the same each time');
  assert.ok(new Set(['local', 'demo2', 'demo3', 'demo4', 'demo5'].map((u) => syncCron(u))).size > 1, 'the users do not all start at once');
  assert.equal(syncCron('local', '*/15 * * * *'), '*/15 * * * *');
  assert.equal(syncCron('local', 'manual'), null);
});

test('the sync is due in the minute of the user', () => {
  const minute = Number(syncCron('local').split(' ')[0]);
  const t = (m) => new Date(Date.UTC(2026, 0, 5, 9, m)).toISOString();
  assert.deepEqual(due({}, t(minute - 1), t(minute)), ['sync']);
  assert.deepEqual(due({}, t(minute), t(minute + 1)), [], 'once only');
});

test('the schedule and the message time are in the time zone of the user', () => {
  const config = { timezone: 'Europe/Prague', n8n: { schedule: '30 8 * * *' }, message: { enabled: true, time: '08:00' } };
  // Monday 5 January 2026: Prague is UTC+1, Tokyo is UTC+9
  assert.deepEqual(due(config, '2026-01-05T06:59:00Z', '2026-01-05T07:00:00Z'), ['message']);
  assert.deepEqual(due(config, '2026-01-05T07:29:00Z', '2026-01-05T07:30:00Z'), ['sync']);
  assert.deepEqual(due({ ...config, timezone: 'Asia/Tokyo' }, '2026-01-04T22:59:00Z', '2026-01-04T23:00:00Z'), ['message']);
  assert.deepEqual(due({ ...config, timezone: 'Asia/Tokyo' }, '2026-01-05T06:59:00Z', '2026-01-05T07:00:00Z'), []);
  // no message at the weekend
  assert.deepEqual(due(config, '2026-01-10T06:59:00Z', '2026-01-10T07:00:00Z'), []);
  assert.deepEqual(due({ ...config, message: { enabled: false } }, '2026-01-05T06:59:00Z', '2026-01-05T07:00:00Z'), []);
});

test('a wrong zone falls back; a wrong time or expression is never due', () => {
  assert.equal(validZone('Nowhere/City', 'UTC'), 'UTC');
  assert.equal(messageCron('8'), null);
  assert.deepEqual(due({ n8n: { schedule: 'every day' } }, '2026-01-05T00:00:00Z', '2026-01-06T00:00:00Z'), []);
});

test('the next sync of the board menu is in the time zone of the settings', () => {
  assert.equal(nextRun('30 8 * * *', at('2026-01-05T00:00:00Z'), 'Asia/Tokyo').toISOString(), '2026-01-05T23:30:00.000Z');
});

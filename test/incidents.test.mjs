import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAll, exampleConfig } from './harness.mjs';

const SLA = exampleConfig.incidents.slaField;
const issue = (key, status, assignee, remainingMs, extra = {}) => ({
  key,
  fields: {
    summary: `Ticket ${key}`, status: { name: status, statusCategory: { key: 'indeterminate' } },
    issuetype: { name: 'Incident' }, priority: { name: 'Minor' },
    assignee: assignee ? { accountId: assignee, displayName: assignee.toUpperCase() } : null,
    [SLA]: remainingMs === null ? null : { ongoingCycle: { remainingTime: { millis: remainingMs, friendly: `${remainingMs}ms` }, breached: remainingMs < 0, paused: false, breachTime: { iso8601: '2026-01-02T00:00:00+0100' } } },
    ...extra,
  },
});

const QUEUE = exampleConfig.incidents.queues[0];
// the snapshot has one entry for each queue; these tests use one queue
const run = (issues, { me = 'me', queue = { name: 'My Team Open' } } = {}) => runAll('integrations/incidents/incidents-snapshot.js', {
  input: [{ issues, isLast: true }],
  nodes: {
    'Incidents config': [QUEUE],
    'Get incident queue': [queue],
    'Get Jira user': [{ accountId: me }],
  },
});

test('splits mine, unassigned and others; sorts by time to resolution', () => {
  const { output, staticData } = run([
    issue('A-1', 'In Progress', 'me', 5000),
    issue('A-2', 'Waiting for Reporter', 'me', 1000),
    issue('A-3', 'New', null, 9000),
    issue('A-4', 'New', null, -60000),
    issue('A-5', 'In Progress', 'bob', 100),
    issue('A-6', 'In Progress', 'me', null),
  ]);
  const d = output[0].queues[0];
  assert.deepEqual(d.mine.map((i) => i.key), ['A-2', 'A-1', 'A-6'], 'no SLA goes last');
  assert.deepEqual(d.unassigned.map((i) => i.key), ['A-4', 'A-3'], 'breached first');
  assert.equal(d.mineInProgress, 2);
  assert.equal(d.othersCount, 1);
  assert.deepEqual(d.othersByPerson, { BOB: 1 });
  assert.equal(d.unassigned[0].sla.breached, true);
  assert.equal(d.mine[0].url, exampleConfig.incidents.jiraUrl + '/browse/A-2');
  assert.equal(d.queueUrl, `${exampleConfig.incidents.jiraUrl}/jira/servicedesk/projects/${QUEUE.serviceDesk}/queues/custom/${QUEUE.queueId}`);
  assert.deepEqual(staticData, {});
});

test('request errors are listed, not thrown', () => {
  const { output } = run([], { queue: { error: { message: 'Unauthorized' } } });
  assert.deepEqual(output[0].queues[0].errors, ['Unauthorized']);
});

test('two queues: one entry for each, in the order of the config', () => {
  const { output } = runAll('integrations/incidents/incidents-snapshot.js', {
    input: [{ issues: [issue('A-1', 'New', null, 100)], isLast: true }, { issues: [issue('B-1', 'In Progress', 'me', 50), issue('B-2', 'New', null, 10)], isLast: true }],
    nodes: {
      'Incidents config': [{ serviceDesk: 'SD', queueId: 1 }, { serviceDesk: 'OPS', queueId: 7 }],
      'Get incident queue': [{ name: 'Team A' }, { name: 'Team B' }],
      'Get Jira user': [{ accountId: 'me' }, { accountId: 'me' }],
    },
  });
  assert.deepEqual(output[0].queues.map((q) => [q.serviceDesk, q.queueId, q.queue, q.total, q.mine.length, q.unassigned.length]), [['SD', 1, 'Team A', 1, 0, 1], ['OPS', 7, 'Team B', 2, 1, 1]]);
});

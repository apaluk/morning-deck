import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAll, exampleConfig } from './harness.mjs';

const S = exampleConfig.sprint;
const CATEGORY = { 'To Do': 'new', Done: 'done' };
const ACTIVE = { id: 7, name: 'Sprint 7', state: 'active', startDate: '2026-01-01T00:00:00.000Z', endDate: '2026-01-14T00:00:00.000Z' };
const issue = (key, status, sp, components = [], extra = {}) => ({
  key,
  fields: {
    summary: `Ticket ${key}`, status: { name: status, statusCategory: { key: CATEGORY[status] ?? 'indeterminate' } },
    issuetype: { name: 'Task' }, assignee: null, components: components.map((name) => ({ name })), labels: [],
    [S.storyPointsField]: sp, [S.sprintField]: [ACTIVE],
    ...extra,
  },
});
const BOARD = S.boards[0];
const SPRINT_NODE = { 'Sprint config': [{ request: {}, board: BOARD }] };
// the snapshot has one entry for each board; these tests use one board
const run = (issues, config = exampleConfig, extra = {}, nodes = {}) => runAll('integrations/sprint/sprint-snapshot.js', { input: [{ issues, isLast: true, ...extra }], config, nodes: { ...SPRINT_NODE, ...nodes } }).output[0].boards[0];

test('config node: the search asks for the JQL and the fields of the config', () => {
  const { output } = runAll('integrations/sprint/sprint-config.js');
  assert.equal(output[0].request.jql, BOARD.jql);
  assert.deepEqual(output[0].board, BOARD);
  assert.ok(output[0].request.fields.includes(S.storyPointsField) && output[0].request.fields.includes(S.sprintField));
  assert.equal(output[0].request.maxResults, 100);
  // one item for each board
  const two = { ...exampleConfig, sprint: { ...S, boards: [BOARD, { project: 'TWO', components: [], jql: 'project = TWO' }] } };
  assert.deepEqual(runAll('integrations/sprint/sprint-config.js', { config: two }).output.map((o) => o.request.jql), [BOARD.jql, 'project = TWO']);
});

test('stages come from the status: the config first, then the category, then the name', () => {
  const d = run([
    issue('A-1', 'To Do', 1), issue('A-2', 'In Progress', 1), issue('A-3', 'In Review', 1),
    issue('A-4', 'In Test', 1), issue('A-5', 'Done', 1),
    issue('A-6', 'Acceptance', 1), issue('A-7', 'Code review', 1), issue('A-8', 'Blocked', 1),
  ]);
  assert.deepEqual(d.issues.map((i) => i.stage), ['open', 'progress', 'review', 'test', 'done', 'test', 'review', 'progress']);
  const custom = run([issue('A-1', 'Ready', 1), issue('A-2', 'Rozpracované', 1)], { ...exampleConfig, sprint: { ...S, statuses: { open: ['ready'], progress: ['Rozpracované'] } } });
  assert.deepEqual(custom.issues.map((i) => i.stage), ['open', 'progress']);
});

test('platforms come from the components, the labels and the summary prefix', () => {
  const d = run([
    issue('A-1', 'To Do', 1, ['Team-Android']),
    issue('A-2', 'To Do', 1, ['The-iOS-app']),
    issue('A-3', 'To Do', 1, ['BFF-Backend']),
    issue('A-4', 'To Do', 1, ['Android', 'iOS']),
    issue('A-5', 'To Do', 1, [], { summary: 'iOS - from the prefix' }),
    issue('A-6', 'To Do', 1, ['Studios', 'Radios'], { summary: 'No platform' }),
    issue('A-7', 'To Do', 1, [], { labels: ['bff'], summary: 'From a label' }),
  ]);
  assert.deepEqual(d.issues.map((i) => i.platforms), [['android'], ['ios'], ['bff'], ['android', 'ios'], ['ios'], [], ['bff']]);
  const custom = run([issue('A-1', 'To Do', 1, ['Mobile Core'])], { ...exampleConfig, sprint: { ...S, platforms: { android: ['mobile core'] } } });
  assert.deepEqual(custom.issues[0].platforms, ['android']);
});

test('story points: planned, done and in progress, for all and for each platform', () => {
  const d = run([
    issue('A-1', 'To Do', 2, ['Android']),
    issue('A-2', 'In Progress', 3, ['Android']),
    issue('A-3', 'In Review', 0.5, ['iOS']),
    issue('A-4', 'In Test', 5, ['iOS', 'Android']),
    issue('A-5', 'Done', 8, ['BFF']),
    issue('A-6', 'Done', 1, ['iOS']),
    issue('A-7', 'To Do', null, ['BFF']),
    issue('A-8', 'To Do', 1, []),
  ]);
  assert.deepEqual(d.summary.all.sp, { planned: 20.5, open: 3, inProgress: 8.5, done: 9 });
  assert.deepEqual(d.summary.all.byStage.open, { count: 3, sp: 3 });
  assert.equal(d.summary.all.count, 8);
  assert.equal(d.summary.all.unestimated, 1);
  assert.deepEqual(d.summary.android.sp, { planned: 10, open: 2, inProgress: 8, done: 0 });
  assert.deepEqual(d.summary.ios.sp, { planned: 6.5, open: 0, inProgress: 5.5, done: 1 });
  assert.deepEqual(d.summary.bff.sp, { planned: 8, open: 0, inProgress: 0, done: 8 });
  assert.equal(d.summary.bff.unestimated, 1, 'the ticket without SP');
  assert.equal(d.summary.ios.count, 3, 'a ticket of 2 platforms counts in both, once in all');
});

test('the sprint is the active one with most tickets; the link and the ticket URLs', () => {
  const closed = { id: 6, name: 'Sprint 6', state: 'closed', endDate: '2025-12-31T00:00:00.000Z' };
  const future = { id: 8, name: 'Sprint 8', state: 'future' };
  const d = run([
    issue('A-1', 'Done', 1, ['iOS'], { [S.sprintField]: [closed, ACTIVE] }),
    issue('A-2', 'To Do', 1, ['iOS'], { [S.sprintField]: [future] }),
    issue('A-3', 'To Do', 1, ['iOS']),
  ]);
  assert.deepEqual(d.sprint, { name: 'Sprint 7', startDate: ACTIVE.startDate, endDate: ACTIVE.endDate });
  assert.equal(d.issues[0].url, `${S.jiraUrl}/browse/A-1`);
  assert.equal(d.url, `${S.jiraUrl}/issues/?jql=${encodeURIComponent(BOARD.jql)}`);
  assert.equal(run([]).sprint, null);
});

test('no tickets, truncation and request errors are reported, not thrown', () => {
  const empty = run([]);
  assert.equal(empty.total, 0);
  assert.equal(empty.summary.all.sp.planned, 0);
  assert.deepEqual(empty.errors, []);
  assert.equal(run([issue('A-1', 'To Do', 1)], exampleConfig, { isLast: false }).truncated, true);
  const { output } = runAll('integrations/sprint/sprint-snapshot.js', { input: [{ error: { message: 'Unauthorized' } }], nodes: SPRINT_NODE });
  assert.deepEqual(output[0].boards[0].errors, ['Unauthorized']);
  // a response without an issue list is an error too, not an empty sprint
  for (const [body, message] of [[{}, 'Jira did not return a list of issues.'], [{ errorMessages: ['The JQL is invalid.'], errors: {} }, 'The JQL is invalid.'], [{ message: 'Gateway Timeout' }, 'Gateway Timeout']]) {
    const r = runAll('integrations/sprint/sprint-snapshot.js', { input: [body], nodes: SPRINT_NODE }).output[0].boards[0];
    assert.deepEqual([r.total, r.errors], [0, [message]], JSON.stringify(body));
  }
  assert.deepEqual(output[0].boards[0].issues, []);
});

test('two boards: one entry for each, in the order of the config', () => {
  const other = { project: 'TWO', components: [], jql: 'project = TWO' };
  const { output } = runAll('integrations/sprint/sprint-snapshot.js', {
    input: [{ issues: [issue('A-1', 'To Do', 1)], isLast: true }, { issues: [issue('B-1', 'Done', 2), issue('B-2', 'Done', 3)], isLast: true }],
    nodes: { 'Sprint config': [{ request: {}, board: BOARD }, { request: {}, board: other }] },
  });
  assert.deepEqual(output[0].boards.map((b) => [b.project, b.jql, b.total]), [['PROJ', BOARD.jql, 1], ['TWO', 'project = TWO', 2]]);
});

test('mine: the tickets assigned to the owner of the credential, on all platforms', () => {
  const me = { accountId: 'me-1' };
  const by = (accountId) => ({ assignee: { accountId, displayName: `User ${accountId}` } });
  const d = run([
    issue('A-1', 'To Do', 2, ['Android'], by('me-1')),
    issue('A-2', 'Done', 3, ['iOS'], by('me-1')),
    issue('A-3', 'In Progress', 5, ['iOS'], by('other')),
    issue('A-4', 'To Do', 1, []),
  ], exampleConfig, {}, { 'Get sprint user': [me] });
  assert.deepEqual(d.issues.map((i) => i.mine), [true, true, false, false]);
  assert.equal(d.summary.mine.count, 2);
  assert.deepEqual(d.summary.mine.sp, { planned: 5, open: 2, inProgress: 0, done: 3 });
  // without the user (the node failed or is missing), Mine is empty and the error is reported
  assert.equal(run([issue('A-1', 'To Do', 2, [], by('me-1'))]).summary.mine.count, 0);
  const failed = run([issue('A-1', 'To Do', 2, [], by('me-1'))], exampleConfig, {}, { 'Get sprint user': [{ error: { message: 'Forbidden' } }] });
  assert.deepEqual([failed.summary.mine.count, failed.errors], [0, ['Forbidden']]);
});

test('a board with a JQL and no project keeps its JQL; a project builds the JQL; a custom JQL wins', async () => {
  const { withJql } = await import('../integrations/sprint/setup.mjs');
  assert.equal(withJql({ jql: 'project = X ORDER BY Rank' }).jql, 'project = X ORDER BY Rank');
  assert.equal(withJql({ project: 'ABC' }).jql, 'project = ABC AND sprint in openSprints() ORDER BY Rank');
  assert.equal(withJql({ project: 'ABC', customJql: ' my jql ', jql: 'old' }).jql, 'my jql');
});

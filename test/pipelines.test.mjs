import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAll, runEach, exampleConfig } from './harness.mjs';

const config = {
  ...exampleConfig,
  pipelines: {
    failWarn: 0.1, failBad: 0.25,
    definitions: [
      { label: 'Android CI', org: 'org-a', project: 'Proj One', definitionId: 1 },
      { label: 'iOS CI', org: 'org-a', project: 'Proj One', definitionId: 2 },
      { label: 'Backend', org: 'org-b', project: 'Proj Two', definitionId: 7 },
      { label: 'Skipped', org: '', project: 'Proj Two', definitionId: 8 },
    ],
  },
};
const NOW = Date.parse('2026-03-01T12:00:00Z');

test('config: one item per organization and project, with the IDs and minTime 90 days back', () => {
  const { output } = runAll('integrations/pipelines/pipelines-config.js', { config, now: NOW });
  assert.deepEqual(output.map((o) => [o.org, o.project, o.ids]), [['org-a', 'Proj One', '1,2'], ['org-b', 'Proj Two', '7']]);
  assert.deepEqual(output[0].definitions, [{ id: 1, label: 'Android CI' }, { id: 2, label: 'iOS CI' }]);
  assert.equal(output[0].minTime, new Date(NOW - 90 * 86400000).toISOString());
});

const build = (id, definition, result, finish, extra = {}) => ({
  id, buildNumber: `n${id}`, result, status: 'completed', sourceBranch: 'refs/heads/develop', reason: 'batchedCI',
  definition: { id: definition, name: `def-${definition}` }, requestedFor: { displayName: 'Alex Demo' },
  startTime: '2026-02-28T10:00:00Z', finishTime: finish, ...extra,
});
const projects = () => runAll('integrations/pipelines/pipelines-config.js', { config, now: NOW }).output;
const snapshot = (answers) => runAll('integrations/pipelines/pipelines-snapshot.js', { config, input: answers, nodes: { 'Pipelines config': projects() }, now: NOW }).output[0];

test('snapshot: results, partial = succeeded, canceled listed, URLs, newest first', () => {
  const d = snapshot([
    { count: 5, value: [
      build(11, 1, 'succeeded', '2026-02-28T11:00:00Z'),
      build(12, 1, 'partiallySucceeded', '2026-02-28T13:00:00Z'),
      build(13, 2, 'failed', '2026-02-28T12:00:00Z', { sourceBranch: 'refs/heads/feature/x' }),
      build(14, 1, 'canceled', '2026-02-28T14:00:00Z'),
      build(15, 99, 'failed', '2026-02-28T15:00:00Z'),
    ] },
    { value: [build(21, 7, 'succeeded', '2026-02-28T09:00:00Z')] },
  ]);
  assert.deepEqual(d.runs.map((r) => [r.id, r.result]), [[14, 'canceled'], [12, 'partial'], [13, 'failed'], [11, 'succeeded'], [21, 'succeeded']], 'newest first, unknown definition dropped');
  assert.equal(d.runs[2].branch, 'feature/x');
  assert.equal(d.runs[2].pipeline, 'iOS CI');
  assert.equal(d.runs[2].by, 'Alex Demo');
  assert.equal(d.runs[2].url, 'https://dev.azure.com/org-a/Proj%20One/_build/results?buildId=13');
  assert.deepEqual(d.pipelines.map((p) => [p.id, p.label, p.name, p.url]), [
    [1, 'Android CI', 'def-1', 'https://dev.azure.com/org-a/Proj%20One/_build?definitionId=1'],
    [2, 'iOS CI', 'def-2', 'https://dev.azure.com/org-a/Proj%20One/_build?definitionId=2'],
    [7, 'Backend', 'def-7', 'https://dev.azure.com/org-b/Proj%20Two/_build?definitionId=7'],
  ]);
  assert.deepEqual(d.projects, [{ org: 'org-a', project: 'Proj One', url: 'https://dev.azure.com/org-a/Proj%20One/_build' }, { org: 'org-b', project: 'Proj Two', url: 'https://dev.azure.com/org-b/Proj%20Two/_build' }]);
  assert.deepEqual([d.failWarn, d.failBad, d.truncated, d.errors], [undefined, undefined, false, []], 'the failure limits are settings of the widgets, not of the snapshot');
});

test('snapshot: a failed request is listed as an error and the other project still works', () => {
  const d = snapshot([{ error: { message: 'Unauthorized' } }, { value: [build(21, 7, 'failed', '2026-02-28T09:00:00Z')] }]);
  assert.deepEqual(d.errors, ['org-a/Proj One: Unauthorized']);
  assert.deepEqual(d.runs.map((r) => r.id), [21]);
  assert.deepEqual(d.pipelines.map((p) => p.id), [7], 'no pipelines of the failed project');
});

test('snapshot: 5000 runs in a project mean truncated', () => {
  const many = Array.from({ length: 5000 }, (_, i) => build(i + 1, 1, 'succeeded', '2026-02-28T11:00:00Z'));
  assert.equal(snapshot([{ value: many }, { value: [] }]).truncated, true);
  assert.equal(snapshot([{ value: many.slice(1) }, { value: [] }]).truncated, false);
});

test('snapshot: the commit SHA and CI message from the build, with a link for an Azure DevOps Git repo', () => {
  const d = snapshot([{ value: [
    build(11, 1, 'succeeded', '2026-02-28T11:00:00Z', { sourceVersion: 'abc1234def', repository: { type: 'TfsGit', name: 'my app' }, triggerInfo: { 'ci.message': 'Fix login\n\nlong body' } }),
    build(12, 1, 'failed', '2026-02-28T10:00:00Z', { sourceVersion: 'fff0000', repository: { type: 'GitHub', name: 'x/y' } }),
    build(13, 1, 'failed', '2026-02-28T09:00:00Z'),
  ] }, { value: [] }]);
  assert.deepEqual(d.runs[0].commit, { sha: 'abc1234def', message: 'Fix login', author: null, url: 'https://dev.azure.com/org-a/Proj%20One/_git/my%20app/commit/abc1234def' });
  assert.deepEqual(d.runs[1].commit, { sha: 'fff0000', message: null, author: null, url: null });
  assert.equal(d.runs[2].commit, null);
  assert.deepEqual([d.runs[0].org, d.runs[0].project], ['org-a', 'Proj One']);
});

test('run details: the 25 newest runs and the 25 newest failed runs, each once', () => {
  const runs = Array.from({ length: 80 }, (_, i) => ({ id: i, org: 'o', project: 'p', url: `u${i}`, result: i % 2 ? 'failed' : 'succeeded' }));
  const { output } = runAll('integrations/pipelines/run-details.js', { input: [{ runs }] });
  assert.equal(output.length, 25 + 13, '12 of the 25 failed are already in the newest 25');
  assert.deepEqual(output[0], { id: 0, org: 'o', project: 'p', url: 'u0', failed: false });
  assert.equal(output.filter((o) => o.failed).length, 25);
  assert.deepEqual(runAll('integrations/pipelines/run-details.js', { input: [{ runs: [] }] }).output, []);
});

test('run commit and failed step: the newest commit and where the run broke', () => {
  const run = { id: 7, org: 'o', project: 'p', url: 'u7', failed: true };
  const withCommit = runEach('integrations/pipelines/run-commit.js', {
    json: { count: 2, value: [{ id: 'abc123', message: 'Fix the map\nmore', author: { displayName: 'Sam Lee' }, displayUri: 'https://x/commit/abc123' }] },
    items: { 'Pick run details': run },
  });
  assert.deepEqual(withCommit.commit, { sha: 'abc123', message: 'Fix the map', author: 'Sam Lee', url: 'https://x/commit/abc123' });
  assert.equal(runEach('integrations/pipelines/run-commit.js', { json: { error: { message: '404' } }, items: { 'Pick run details': run } }).commit, null);
  const step = runEach('integrations/pipelines/run-failed-step.js', {
    json: { records: [
      { id: 'j', type: 'Job', name: 'Build', result: 'failed' },
      { id: 't', parentId: 'j', type: 'Task', name: 'Gradle', result: 'failed', issues: [{ type: 'warning', message: 'w' }, { type: 'error', message: 'Compile error' }] },
    ] },
    items: { 'Has failed run?': withCommit },
  });
  assert.deepEqual([step.failedStep, step.failedMessage, step.commit.sha], ['Build › Gradle', 'Compile error', 'abc123']);
});

test('add run details: merges the commit and the failed step into the snapshot runs', () => {
  const snap = { generatedAt: 'g', runs: [
    { id: 1, url: 'u1', result: 'failed', commit: { sha: 'aaa', message: 'CI msg', author: null, url: 'l' } },
    { id: 2, url: 'u2', result: 'succeeded', commit: null },
    { id: 3, url: 'u3', result: 'succeeded', commit: { sha: 'ccc', message: null, author: null, url: null } },
  ] };
  const { output } = runAll('integrations/pipelines/add-run-details.js', {
    input: [
      { url: 'u1', failed: true, commit: { sha: 'aaa', message: 'Real msg', author: 'Kim', url: null }, failedStep: 'Build › Gradle', failedMessage: 'boom' },
      { url: 'u2', failed: false, commit: { sha: 'bbb', message: 'M2', author: 'Alex', url: 'l2' } },
      {},
    ],
    nodes: { 'Pipelines snapshot': [snap] },
  });
  const [r1, r2, r3] = output[0].runs;
  assert.deepEqual(r1.commit, { sha: 'aaa', message: 'Real msg', author: 'Kim', url: 'l' }, 'a null value keeps the build value');
  assert.deepEqual([r1.failedStep, r1.failedMessage], ['Build › Gradle', 'boom']);
  assert.deepEqual(r2.commit, { sha: 'bbb', message: 'M2', author: 'Alex', url: 'l2' });
  assert.equal(r2.failedStep, undefined);
  assert.deepEqual(r3, snap.runs[2]);
  assert.equal(output[0].generatedAt, 'g');
});

test('setup page: the credential and a pipeline link', async () => {
  const hooks = await import('../integrations/pipelines/setup.mjs');
  assert.deepEqual(hooks.credentialData({ pat: 'x' }), { user: 'pat', password: 'x' });
  assert.deepEqual(hooks.fromLink('https://dev.azure.com/acme/My%20App/_build?definitionId=42').row, { key: 'definitions', values: { org: 'acme', project: 'My App', definitionId: 42 } });
  assert.deepEqual(hooks.fromLink('https://acme.visualstudio.com/App/_build').row, { key: 'definitions', values: { org: 'acme', project: 'App' } });
  assert.equal(hooks.fromLink('https://example.com/'), null);
  await assert.rejects(hooks.lookup({ values: { definitions: [] }, input: {}, http: null }), /organization and project first/);
  const http = async () => ({ value: [{ id: 2, name: 'iOS CI' }, { id: 1, name: 'Android CI' }] });
  const res = await hooks.lookup({ values: { definitions: [{ org: 'acme', project: 'App' }] }, input: { pat: 'x' }, http });
  assert.deepEqual(res.items, [{ org: 'acme', project: 'App', definitionId: 1, label: 'Android CI' }, { org: 'acme', project: 'App', definitionId: 2, label: 'iOS CI' }]);
  await assert.rejects(hooks.lookup({ values: { definitions: [{ org: 'acme', project: 'App' }] }, input: {}, http, saved: false }), /Personal Access Token first/);
});

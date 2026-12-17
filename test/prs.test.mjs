import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAll, runEach, exampleConfig } from './harness.mjs';

const reviewer = (name, vote, extra = {}) => ({ name, vote, isRequired: false, isGroup: false, isMe: false, ...extra });
const pr = (over = {}) => ({
  repoLabel: 'Android', prId: 1, title: 'PR', isMine: true, isDraft: false, hasConflicts: false,
  createdAt: '2026-01-01T00:00:00Z', lastPushAt: '2026-01-02T00:00:00Z',
  reviewers: [], comments: { total: 0, unresolved: 0 }, build: { state: 'succeeded', definitionIds: [7] },
  ...over,
});
const repoCfg = exampleConfig.prs.repos.map((r) => ({ ...r, me: exampleConfig.prs.me }));
const snapshot = (prs, listed = repoCfg.map(() => ({ value: [] }))) => runAll('integrations/prs/save-snapshot.js', { input: prs, nodes: { Config: repoCfg, 'List active PRs': listed } });
const mine = (prs) => snapshot(prs).output[0].repos[0].mine;

test('prs-config: one item per repo with a repo name, login in lower case', () => {
  const config = { ...exampleConfig, prs: { ...exampleConfig.prs, me: 'Me@Example.com', repos: [...exampleConfig.prs.repos, { label: 'X', org: 'o', project: 'p', repo: '' }] } };
  const { output } = runAll('integrations/prs/prs-config.js', { config });
  assert.equal(output.length, 2);
  assert.equal(output[0].me, 'me@example.com');
  assert.equal(output[0].lead, undefined);
});

test('ready to merge: needs 2 approvals, no draft, no failing build', () => {
  const two = [reviewer('A B', 10), reviewer('C D', 5)];
  assert.equal(mine([pr({ reviewers: two })])[0].ready, true);
  assert.equal(mine([pr({ reviewers: [reviewer('A B', 10)] })])[0].ready, false, 'one approval');
  assert.equal(mine([pr({ reviewers: two, build: { state: 'failed' } })])[0].ready, false, 'failing build');
  assert.equal(mine([pr({ reviewers: two, isDraft: true })])[0].ready, false, 'draft');
  assert.equal(mine([pr({ reviewers: two, build: { state: 'none' } })])[0].ready, true, 'no build is not failing');
  assert.equal(mine([pr({ reviewers: [reviewer('Group', 10, { isGroup: true }), reviewer('A B', 10)] })])[0].ready, false, 'groups do not count');
});

test('with problems: open comments, failed build or conflicts, never drafts', () => {
  assert.equal(mine([pr({ comments: { total: 2, unresolved: 1 } })])[0].problem, true);
  assert.equal(mine([pr({ build: { state: 'failed' } })])[0].problem, true);
  assert.equal(mine([pr({ hasConflicts: true })])[0].problem, true);
  assert.equal(mine([pr({ comments: { total: 2, unresolved: 2 }, isDraft: true })])[0].problem, false);
  assert.equal(mine([pr()])[0].problem, false);
});

test('to review: only PRs where I am a reviewer without approval; needsMe for every non-draft', () => {
  const me = (vote) => reviewer('Me', vote, { isMe: true });
  const others = (reviewers, over = {}) => pr({ isMine: false, reviewers, ...over });
  const { output } = snapshot([
    others([me(0)], { prId: 1, createdAt: '2026-01-05T00:00:00Z' }),
    others([me(10)], { prId: 2 }),                                          // I approved: not listed
    others([reviewer('Someone', 10)], { prId: 3 }),                         // not my review: not listed
    others([me(0), reviewer('Some Lead', 10)], { prId: 4, createdAt: '2026-01-03T00:00:00Z' }),
    others([me(0), reviewer('Some Lead', 10), reviewer('Other Person', 5)], { prId: 5, createdAt: '2026-01-04T00:00:00Z' }),
    others([me(-5)], { prId: 6, isDraft: true, createdAt: '2026-01-02T00:00:00Z' }),
  ]);
  const review = output[0].repos[0].review;
  assert.deepEqual(review.map((p) => p.prId), [6, 4, 5, 1], 'oldest opened first');
  const needs = Object.fromEntries(review.map((p) => [p.prId, p.needsMe]));
  assert.deepEqual(needs, { 1: true, 4: true, 5: true, 6: false });
});

test('mine is sorted by last push, newest first; nothing is saved in static data', () => {
  const { output, staticData } = snapshot([
    pr({ prId: 1, lastPushAt: '2026-01-01T00:00:00Z' }),
    pr({ prId: 2, lastPushAt: '2026-01-03T00:00:00Z' }),
  ]);
  assert.deepEqual(output[0].repos[0].mine.map((p) => p.prId), [2, 1]);
  assert.deepEqual(staticData, {});
  assert.equal(output[0].repos[0].buildDefinitionId, 7, 'most common pipeline');
});

const build = (id, defId, status, result, queueTime) => ({
  id, definition: { id: defId }, status, result, queueTime, _links: { web: { href: `https://ci/${id}` } },
});
const buildStatus = (builds, policies = [], lastPushAt = '2026-01-01T00:00:00Z') => runEach('integrations/prs/build-status.js', {
  json: { value: policies },
  items: { 'Last push': pr({ lastPushAt }), 'Get builds': { value: builds } },
}).build;

test('build status: latest run per pipeline; running wins over failed; failed wins over ok', () => {
  assert.equal(buildStatus([]).state, 'none');
  const failed = buildStatus([build(1, 7, 'completed', 'succeeded', '2026-01-02T00:00:00Z'), build(2, 7, 'completed', 'failed', '2026-01-03T00:00:00Z')]);
  assert.equal(failed.state, 'failed');
  assert.equal(failed.failedBuildId, 2);
  assert.equal(buildStatus([build(1, 7, 'completed', 'failed', '2026-01-02T00:00:00Z'), build(2, 8, 'inProgress', undefined, '2026-01-02T00:00:00Z')]).state, 'running');
  assert.equal(buildStatus([build(1, 7, 'completed', 'succeeded', '2026-01-02T00:00:00Z')]).state, 'succeeded');
});

test('build status: expired from the build policy or from a push after the build', () => {
  const policy = { evaluationId: '11111111-2222-3333-4444-555555555555', status: 'queued',
    configuration: { type: { id: '0609b952-1397-4640-95ec-e00a01b2c241' }, isBlocking: true },
    context: { buildDefinitionId: 7, isExpired: true } };
  const b = buildStatus([build(1, 7, 'completed', 'succeeded', '2026-01-02T00:00:00Z')], [policy]);
  assert.equal(b.state, 'expired');
  assert.deepEqual(b.expired, [{ evaluationId: policy.evaluationId, definitionId: 7 }]);
  const pushedLater = buildStatus([build(1, 7, 'completed', 'succeeded', '2026-01-02T00:00:00Z')], [], '2026-01-05T00:00:00Z');
  assert.equal(pushedLater.state, 'expired');
});

test('failed step: the failed task with its job name', () => {
  const out = runEach('integrations/prs/failed-step.js', {
    json: { records: [
      { id: 'j', type: 'Job', name: 'Lint', result: 'failed' },
      { id: 't', parentId: 'j', type: 'Task', name: 'Run lint', result: 'failed', issues: [{ type: 'error', message: 'boom' }] },
    ] },
    items: { 'Has failed build?': pr({ build: { state: 'failed' } }) },
  });
  assert.equal(out.build.failedStep, 'Lint › Run lint');
  assert.equal(out.build.failedMessage, 'boom');
});

test('prepare action: builds the DevOps call and rejects bad input', () => {
  const act = (body) => runAll('integrations/prs/prepare-action.js', { input: [{ body }] }).output[0];
  assert.deepEqual(act({ action: 'rerun', org: 'o', project: 'P', buildId: '42' }),
    { method: 'PATCH', url: 'https://dev.azure.com/o/P/_apis/build/builds/42?retry=true&api-version=7.1', body: {} });
  assert.match(act({ action: 'rebuild', org: 'o', project: 'P', evaluationId: '11111111-2222-3333-4444-555555555555' }).url, /policy\/evaluations\/1111/);
  assert.deepEqual(act({ action: 'rebuild', org: 'o', project: 'P', definitionId: '7', prId: '3' }).body,
    { definition: { id: 7 }, sourceBranch: 'refs/pull/3/merge' });
  assert.throws(() => act({ action: 'rerun', org: 'o/../x', project: 'P', buildId: '1' }));
  assert.throws(() => act({ action: 'delete', org: 'o', project: 'P' }));
});

test('a failed PR list shows as an error on that repo only', () => {
  const listed = [{ error: { message: 'Authorization failed' } }, { value: [] }];
  const { output } = snapshot([pr({ repoLabel: exampleConfig.prs.repos[1].label })], listed);
  assert.equal(output[0].repos[0].error, 'Authorization failed');
  assert.equal(output[0].repos[1].error, undefined);
  assert.equal(output[0].repos[1].mine.length, 1);
  const html = snapshot([], [{ error: { message: '404 - "<!DOCTYPE html><html>…</html>"' } }, { value: [] }]);
  assert.equal(html.output[0].repos[0].error, '404', 'an HTML body is cut off');
});

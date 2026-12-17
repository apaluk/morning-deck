import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAll, exampleConfig } from './harness.mjs';

const config = (over = {}) => ({
  ...exampleConfig,
  connections: { github: ['octo-org', 'acme'] },
  github: {
    apiUrl: 'https://api.github.com',
    repos: [{ owner: 'octo-org', repo: 'demo-repo', label: 'demo' }, { owner: 'acme', repo: 'tools' }, { owner: 'octo-org', repo: 'other' }, { owner: 'lost', repo: 'x' }],
    workflows: [{ owner: 'acme', repo: 'tools', workflow: 'ci.yml', branch: 'main', label: 'CI' }],
  },
  ...over,
});
const requests = (over) => runAll('integrations/github/github-config.js', { config: config(over) }).output;

test('GitHub config: one GraphQL request for each owner and one run request for each workflow, sorted by connection', () => {
  const out = requests();
  assert.deepEqual(out.map((r) => [r.connection, r.meta.kind, r.method]), [[0, 'prs', 'POST'], [1, 'prs', 'POST'], [1, 'runs', 'GET']]);
  assert.equal(out[0].url, 'https://api.github.com/graphql');
  assert.deepEqual(out[0].meta.repos.map((r) => r.repo), ['demo-repo', 'other'], 'the repositories of one owner are in one request');
  assert.match(out[0].body.query, /r0: repository\(owner: "octo-org", name: "demo-repo"\)/);
  assert.match(out[0].body.query, /viewer \{ login \}/);
  assert.match(out[2].url, /\/repos\/acme\/tools\/actions\/workflows\/ci\.yml\/runs\?per_page=30&status=completed&exclude_pull_requests=true&branch=main$/);
  assert.deepEqual(out[0].errors, ['lost: no GitHub connection for this owner. Add one in the Setup panel.'], 'an owner without a connection is an error, not a request');
  assert.deepEqual(out.slice(1).map((r) => r.errors), [[], []]);
  assert.ok(!JSON.stringify(out).includes('token'), 'no token in the requests');
});

test('GitHub config: a GitHub Enterprise address; nothing to ask gives one cheap request, so the snapshot is still saved', () => {
  assert.match(requests({ github: { apiUrl: 'https://git.example.test/api/v3/', repos: [{ owner: 'acme', repo: 'tools' }] } }).find((r) => r.meta.kind === 'prs').url, /^https:\/\/git\.example\.test\/api\/v3\/graphql$/);
  const none = requests({ github: { repos: [], workflows: [] } });
  assert.deepEqual(none.map((r) => [r.connection, r.meta.kind]), [[0, 'none'], [1, 'none']], 'one cheap request for each connection');
});

const call = (over = {}) => ({ ...requests()[0], ...over });
const viewerPr = (over) => ({
  number: 1, title: 'T', url: 'https://github.com/octo-org/demo-repo/pull/1', isDraft: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z',
  mergeable: 'MERGEABLE', reviewDecision: null, author: { login: 'mona', __typename: 'User' }, reviewRequests: { nodes: [] }, latestReviews: { nodes: [] },
  reviewThreads: { nodes: [] }, timelineItems: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: null } }] }, ...over,
});
const snapshot = (answers, calls = requests()) => runAll('integrations/github/github-snapshot.js', { input: answers, nodes: { 'GitHub config': calls }, config: config() }).output[0];

test('GitHub snapshot: groups, reviewers, the first failed check and the errors of a repository', () => {
  const answers = [
    { data: { viewer: { login: 'octocat' }, r0: { url: 'u', pullRequests: { nodes: [
      viewerPr({ number: 1, author: { login: 'octocat', __typename: 'User' }, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE', contexts: { nodes: [{ __typename: 'CheckRun', name: 'lint', conclusion: 'SUCCESS' }, { __typename: 'CheckRun', name: 'build', conclusion: 'FAILURE', detailsUrl: 'https://x/1' }] } } } }] },
        reviewThreads: { nodes: [{ isResolved: false }, { isResolved: true }] }, latestReviews: { nodes: [{ state: 'APPROVED', author: { login: 'hubot' } }, { state: 'PENDING', author: { login: 'me' } }] }, reviewRequests: { nodes: [{ requestedReviewer: { __typename: 'User', login: 'mona' } }] } }),
      viewerPr({ number: 2, reviewRequests: { nodes: [{ requestedReviewer: { __typename: 'User', login: 'octocat' } }] }, timelineItems: { nodes: [{ createdAt: '2026-01-03T00:00:00Z', requestedReviewer: { login: 'octocat' } }] } }),
      viewerPr({ number: 3, author: { login: 'dependabot[bot]', __typename: 'Bot' } }),
      viewerPr({ number: 4, isDraft: true, reviewRequests: { nodes: [{ requestedReviewer: { __typename: 'User', login: 'octocat' } }] } }),
    ] } }, r1: null }, errors: [{ path: ['r1'], message: 'Could not resolve to a Repository' }] },
    { data: { viewer: { login: 'acme-bot' }, r0: { url: 'v', pullRequests: { nodes: [] } } } },
    { workflow_runs: [
      { id: 7, run_number: 12, display_title: 'Fix', event: 'push', actor: { login: 'mona' }, head_branch: 'main', head_sha: 'abc1234def', head_commit: { message: 'Fix\n\nlong' }, html_url: 'https://github.com/acme/tools/actions/runs/7', conclusion: 'failure', run_started_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:05:00Z' },
      { id: 6, run_number: 11, display_title: 'Ok', conclusion: 'success', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:01:00Z' },
      { id: 5, run_number: 10, conclusion: 'cancelled', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:01:00Z' },
    ] },
  ];
  const out = snapshot(answers);
  const [demo, other] = out.repos;
  assert.deepEqual(demo.prs.map((p) => [p.number, p.group]), [[1, 'mine'], [2, 'review'], [3, 'bots'], [4, 'other']], 'a draft review request is not in "review"');
  assert.deepEqual([demo.prs[0].build, demo.prs[0].failedCheck, demo.prs[0].unresolved], ['failed', { name: 'build', url: 'https://x/1' }, 1]);
  assert.deepEqual(demo.prs[0].reviews, [{ name: 'hubot', state: 'APPROVED' }], 'a pending review is not a vote');
  assert.equal(demo.prs[1].requestedAt, '2026-01-03T00:00:00Z', 'the time of the review request of the viewer');
  assert.equal(demo.viewer, 'octocat');
  assert.equal(other.error, 'Could not resolve to a Repository');
  assert.deepEqual(other.prs, []);
  assert.deepEqual(out.workflows.map((w) => [w.workflow, w.branch, w.label]), [['ci.yml', 'main', 'CI']]);
  assert.deepEqual(out.runs.map((r) => [r.id, r.result, r.message]), [[7, 'failed', 'Fix'], [6, 'succeeded', ''], [5, 'canceled', '']]);
  assert.deepEqual(out.errors, ['lost: no GitHub connection for this owner. Add one in the Setup panel.', 'octo-org/other: Could not resolve to a Repository']);
});

test('GitHub snapshot: an HTTP error of a connection marks its repositories and workflows, the others stay', () => {
  const out = snapshot([{ error: { message: '401 - Bad credentials' } }, { data: { viewer: { login: 'a' }, r0: { pullRequests: { nodes: [] } } } }, { message: 'Not Found' }]);
  assert.deepEqual(out.repos.map((r) => [r.repo, r.error]), [['demo-repo', '401 - Bad credentials'], ['other', '401 - Bad credentials'], ['tools', undefined]]);
  assert.deepEqual(out.workflows.map((w) => w.error), ['Not Found']);
  assert.equal(out.runs.length, 0);
});

test('GitHub snapshot: not one answer for each request saves no data and says so', () => {
  const out = snapshot([{ data: {} }]);
  assert.deepEqual([out.repos.length, out.runs.length], [0, 0]);
  assert.match(out.errors.at(-1), /1 answers for 3 requests/);
});

// ---- The Setup panel functions (integrations/github/setup.mjs) ----
const hooks = await import('../integrations/github/setup.mjs');
const repo = (owner, name) => ({ name, full_name: `${owner}/${name}`, owner: { login: owner }, default_branch: 'main' });
/** A fake http: the answers by address part; `deny` is a part that fails (a missing permission). */
const fakeHttp = (answers, deny = []) => async (url, _auth, opts = {}) => {
  if (deny.some((d) => url.includes(d))) throw new Error('403 Resource not accessible by personal access token');
  const hit = Object.entries(answers).find(([part]) => url.includes(part));
  if (!hit) throw new Error(`no answer for ${url}`);
  return opts.all ? [].concat(hit[1]) : [].concat(hit[1])[0];
};

test('GitHub setup: the credential data has the address and the token, trimmed', () => {
  assert.deepEqual(hooks.credentialData({ token: ' github_pat_x ' }, { apiUrl: 'https://git.example.test/api/v3/' }), { server: 'https://git.example.test/api/v3', user: '', accessToken: 'github_pat_x' });
  assert.equal(hooks.credentialData({ token: 't' }, {}).server, 'https://api.github.com');
});

test('GitHub setup: lookup lists the repositories of the owner and names a missing permission', async () => {
  const user = [repo('octo-org', 'a'), repo('octo-org', 'b'), repo('someone', 'c')];
  const http = fakeHttp({ '/user/repos': user, '/pulls': [], '/actions/workflows': { workflows: [] }, '/status': { state: 'success' } }, ['/actions/workflows']);
  const out = await hooks.lookup({ kind: 'gh-prs', values: {}, http, saved: true, owner: 'octo-org' });
  assert.deepEqual(out.items, [{ owner: 'octo-org', repo: 'a', label: 'a' }, { owner: 'octo-org', repo: 'b', label: 'b' }], 'only the repositories of the owner');
  assert.match(out.message, /2 repositories found/);
  assert.match(out.message, /cannot read: Actions \(tested on octo-org\/a\)/);
  assert.doesNotMatch(out.message, /Pull requests|Commit statuses/);
  await assert.rejects(hooks.lookup({ kind: 'gh-prs', values: {}, http, saved: false }), /Add the connection first/);
  await assert.rejects(hooks.lookup({ kind: 'gh-prs', values: {}, http: fakeHttp({ '/user/repos': [repo('x', 'y')] }), saved: true, owner: 'octo-org' }), /can read no repository/);
});

test('GitHub setup: lookup for Actions lists the workflow files with the default branch of the repository', async () => {
  const http = fakeHttp({ '/user/repos': [repo('octo-org', 'a')], '/pulls': [], '/status': {}, '/actions/workflows': { workflows: [{ name: 'CI', path: '.github/workflows/ci.yml' }] } });
  const out = await hooks.lookup({ kind: 'gh-actions', values: {}, http, saved: true, owner: 'octo-org' });
  assert.deepEqual(out.items, [{ owner: 'octo-org', repo: 'a', workflow: 'ci.yml', branch: 'main', label: 'CI' }]);
});

test('GitHub setup: addresses of a repository, a pull request and a workflow; other hosts are not for this integration', () => {
  assert.deepEqual(hooks.fromLink('https://github.com/octo-org/demo-repo/pull/12').row, { key: 'repos', values: { owner: 'octo-org', repo: 'demo-repo', label: 'demo-repo' } });
  assert.deepEqual(hooks.fromLink('https://github.com/octo-org/demo-repo/actions/workflows/ci.yml').row, { key: 'workflows', values: { owner: 'octo-org', repo: 'demo-repo', workflow: 'ci.yml' } });
  assert.equal(hooks.fromLink('https://example.com/octo-org/demo-repo'), null);
});

test('GitHub config: each connection gets a request (no empty Merge input), and owners match without case', () => {
  const out = requests({ connections: { github: ['Octo-Org', 'acme', 'idle'] }, github: { repos: [{ owner: 'octo-org', repo: 'demo-repo' }], workflows: [] } });
  assert.deepEqual(out.map((r) => [r.connection, r.meta.kind]), [[0, 'prs'], [1, 'none'], [2, 'none']]);
  assert.deepEqual(out[0].errors, []);
});

test('GitHub snapshot: an error of the whole GraphQL query is shown as it is, not as "Not found"', () => {
  const calls = requests({ connections: { github: ['octo-org'] }, github: { repos: [{ owner: 'octo-org', repo: 'demo-repo' }], workflows: [] } });
  const out = runAll('integrations/github/github-snapshot.js', { input: [{ errors: [{ message: 'A query attribute must be specified and must be a string.' }] }], nodes: { 'GitHub config': calls }, config: config() }).output[0];
  assert.deepEqual(out.errors, ['octo-org/demo-repo: A query attribute must be specified and must be a string.']);
});

test('Call GitHub always sends the body: n8n drops the body settings when "Send body" is an expression', async () => {
  const { readFileSync } = await import('node:fs');
  const node = JSON.parse(readFileSync(new URL('../integrations/github/workflow.json', import.meta.url))).nodes.find((n) => n.name === 'Call GitHub');
  assert.equal(node.parameters.sendBody, true);
});

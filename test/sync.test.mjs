// integrations/<name>/sync.mjs against a fake web service: the requests of the n8n workflow, and the snapshot that the
// Code nodes make of the answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createContext } from '../scripts/sync/context.mjs';
import { createRequester } from '../scripts/sync/request.mjs';
import { exampleConfig } from './harness.mjs';
import { fakeService } from './fake-http.mjs';
import { sync as incidents } from '../integrations/incidents/sync.mjs';
import { sync as sprint } from '../integrations/sprint/sync.mjs';
import { sync as crashlytics } from '../integrations/crashlytics/sync.mjs';
import { sync as honeycomb } from '../integrations/honeycomb/sync.mjs';
import { sync as googleplay } from '../integrations/googleplay/sync.mjs';
import { sync as github } from '../integrations/github/sync.mjs';
import { sync as prs, action } from '../integrations/prs/sync.mjs';
import { sync as pipelines } from '../integrations/pipelines/sync.mjs';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const google = { type: 'googleApi', data: { email: 'sa@demo.iam.example.com', privateKey, scopes: 'demo-scope' } };
const CREDENTIALS = {
  azureDevOps: { type: 'httpBasicAuth', data: { user: 'pat', password: 'demo-pat' } },
  jira: { type: 'jiraSoftwareCloudApi', data: { email: 'demo@demo.example', apiToken: 'demo-token' } },
  google, googlePlay: google,
  honeycomb: { type: 'httpHeaderAuth', data: { name: 'Authorization', value: 'Bearer demo:key' } },
  github: { type: 'githubApi', data: { accessToken: 'demo-token' } },
};

async function context(config, handle, now) {
  const service = await fakeService((r) => (r.url === 'https://oauth2.googleapis.com/token' ? { access_token: 'access', expires_in: 3600 } : handle(r)));
  const used = [];
  const ctx = createContext({
    config, now,
    requester: createRequester({ fetchImpl: service.fetchImpl, sleep: async () => {} }),
    credentialFor: (key, connection) => { used.push([key, connection]); return CREDENTIALS[key] ?? null; },
  });
  return { ctx, used, requests: () => service.requests.filter((r) => !r.url.includes('oauth2')) };
}

test('incidents: the queues, the user and the search of each queue', async () => {
  const config = { ...exampleConfig, incidents: { ...exampleConfig.incidents, queues: [{ serviceDesk: 'SD', queueId: 1 }] } };
  const { ctx, requests } = await context(config, ({ url }) => {
    if (url.includes('/queue/1')) return { name: 'My Team Open', jql: 'project = SD' };
    if (url.endsWith('/myself')) return { accountId: 'me' };
    return { issues: [{ key: 'A-1', fields: { summary: 'Ticket', status: { name: 'New' }, issuetype: { name: 'Incident' }, assignee: { accountId: 'me', displayName: 'Me' } } }], isLast: true };
  });
  const snapshot = await incidents(ctx);
  assert.equal(snapshot.queues[0].queue, 'My Team Open');
  assert.deepEqual(snapshot.queues[0].mine.map((i) => i.key), ['A-1']);
  const search = requests().find((r) => r.method === 'POST');
  assert.equal(search.body.jql, 'project = SD');
  assert.ok(search.body.fields.includes(config.incidents.slaField));
  assert.equal(await incidents((await context({ ...config, incidents: { ...config.incidents, queues: [] } }, () => ({}))).ctx), null, 'nothing to sync');
});

test('sprint: one search for each board; a bad token is an error of the board, not a failed sync', async () => {
  const { ctx, requests } = await context(exampleConfig, ({ url }) => (url.endsWith('/myself') ? { accountId: 'me' } : { status: 401, body: { errorMessages: ['Client must be authenticated'] } }));
  const snapshot = await sprint(ctx);
  assert.equal(requests().filter((r) => r.method === 'POST').length, exampleConfig.sprint.boards.length);
  assert.match(snapshot.boards[0].errors[0], /^401 - /);
});

test('crashlytics: the reports of each app, then the issues of the newest version', async () => {
  const { ctx, requests } = await context(exampleConfig, ({ url }) => {
    if (url.includes('/reports/releaseVersions')) return { groups: [{ version: { displayName: '2.0.0 (200)' } }] };
    return { groups: [] };
  });
  const snapshot = await crashlytics(ctx);
  assert.ok(requests().every((r) => r.headers['x-goog-user-project'] && r.headers.authorization === 'Bearer access'));
  assert.ok(requests().some((r) => r.url.includes('filter.version.display_names=2.0.0%20(200)')));
  assert.equal(snapshot.apps.length, exampleConfig.crashlytics.apps.length);
});

test('honeycomb: the session, then the calls with its id', async () => {
  const config = { ...exampleConfig, honeycomb: { mcpUrl: 'https://mcp.demo.example/mcp', environment: 'prod', slos: { tags: [], nameContains: [] }, queries: [] } };
  const table = '# SLOs\n\n| id | name | status |\n| --- | --- | --- |\n| s1 | Shop | Triggered |\n';
  const { ctx, requests } = await context(config, ({ body }) => {
    if (body.method === 'initialize') return { headers: { 'mcp-session-id': 'abc' }, body: { jsonrpc: '2.0', id: 'init', result: { protocolVersion: '2025-06-18' } } };
    if (body.method === 'notifications/initialized') return { body: '' };
    return { body: `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: table }] } })}\n\n` };
  });
  const snapshot = await honeycomb(ctx);
  assert.deepEqual(snapshot.slos.map((s) => [s.id, s.state]), [['s1', 'triggered']]);
  assert.deepEqual(requests().map((r) => r.body.method), ['initialize', 'notifications/initialized', 'tools/call']);
  assert.equal(requests()[2].headers['mcp-session-id'], 'abc');
  assert.equal(requests()[2].headers.authorization, 'Bearer demo:key');
});

test('google play: an edit for each app, its tracks, then the edit is deleted', async () => {
  const config = { ...exampleConfig, googleplay: { apps: [{ label: 'Demo', packageName: 'com.example.app' }] } };
  const { ctx, requests } = await context(config, ({ method, url }) => {
    if (method === 'POST') return { id: 'edit-1' };
    if (url.endsWith('/tracks')) return { tracks: [{ track: 'production', releases: [{ name: '1.0', versionCodes: ['1'], status: 'inProgress', userFraction: 0.2 }] }] };
    return { status: 204, body: '' };
  });
  const snapshot = await googleplay(ctx);
  assert.deepEqual(requests().map((r) => r.method), ['POST', 'GET', 'DELETE']);
  assert.equal(snapshot.apps[0].tracks[0].releases[0].rolloutPct, 20);
});

test('github: each request has the token of its owner', async () => {
  const config = { ...exampleConfig, connections: { github: ['octo-org', 'acme'] }, github: { apiUrl: 'https://api.github.com', repos: [{ owner: 'octo-org', repo: 'demo-repo' }], workflows: [{ owner: 'acme', repo: 'tools', workflow: 'ci.yml' }] } };
  const { ctx, used, requests } = await context(config, ({ method }) => (method === 'POST' ? { data: { viewer: { login: 'mona' }, r0: { url: 'https://github.com/octo-org/demo-repo', pullRequests: { nodes: [] } } } } : { workflow_runs: [] }));
  const snapshot = await github(ctx);
  assert.deepEqual(used.map(([, connection]) => connection), [0, 1]);
  assert.equal(requests().find((r) => r.method === 'GET').body, '', 'no body on a GET');
  assert.equal(requests()[0].headers['x-github-api-version'], '2022-11-28');
  assert.deepEqual(snapshot.errors, []);
  assert.equal(snapshot.repos[0].repo, 'demo-repo');
});

const REPOS = [{ label: 'Android', org: 'org-a', project: 'Proj', repo: 'app' }];

test('prs: the threads, pushes, builds and policies of each PR, and the failed step of my failed build', async () => {
  const config = { ...exampleConfig, prs: { ...exampleConfig.prs, me: 'me@demo.example', repos: REPOS } };
  const { ctx, requests } = await context(config, ({ method, url }) => {
    if (method === 'PATCH') return { id: 5 };
    if (url.includes('/pullrequests?')) return { value: [{ pullRequestId: 7, title: 'T', createdBy: { uniqueName: 'me@demo.example', displayName: 'Me' }, repository: { id: 'r1', project: { id: 'p1' } }, creationDate: '2026-01-01T00:00:00Z' }] };
    if (url.includes('/threads')) return { value: [{ status: 'active', comments: [{ commentType: 'text' }] }] };
    if (url.includes('/iterations')) return { value: [{ createdDate: '2026-01-02T00:00:00Z' }] };
    if (url.includes('/timeline')) return { records: [{ id: 't', type: 'Task', name: 'Unit tests', result: 'failed' }] };
    if (url.includes('/build/builds?')) return { value: [{ id: 9, definition: { id: 3 }, status: 'completed', result: 'failed', queueTime: '2026-01-03T00:00:00Z', _links: { web: { href: 'https://ci.demo.example/9' } } }] };
    return { value: [] };
  });
  const snapshot = await prs(ctx);
  const [mine] = snapshot.repos[0].mine;
  assert.deepEqual([mine.prId, mine.comments.unresolved, mine.build.state, mine.build.failedStep], [7, 1, 'failed', 'Unit tests']);
  assert.equal(snapshot.repos[0].error, undefined);
  assert.equal(requests().length, 6, 'list, threads, iterations, builds, policies, timeline');
  await action(ctx, { action: 'rerun', org: 'org-a', project: 'Proj', buildId: '9' });
  assert.equal(requests().at(-1).method, 'PATCH');
  assert.equal(requests().at(-1).url, 'https://dev.azure.com/org-a/Proj/_apis/build/builds/9?retry=true&api-version=7.1');
  await assert.rejects(action(ctx, { action: 'delete', org: 'org-a', project: 'Proj' }), /unknown action/);
});

test('pipelines: the runs, the commit of each picked run and the failed step', async () => {
  const config = { ...exampleConfig, pipelines: { definitions: [{ label: 'CI', org: 'org-a', project: 'Proj', definitionId: 1 }] } };
  const run = (id, result) => ({ id, result, definition: { id: 1, name: 'ci' }, finishTime: `2026-02-2${id}T10:00:00Z`, sourceVersion: `sha${id}` });
  const { ctx } = await context(config, ({ url }) => {
    if (url.includes('/changes')) return { value: [{ id: 'sha', message: 'Fix it\nmore', author: { displayName: 'Alex Demo' } }] };
    if (url.includes('/timeline')) return { records: [{ id: 't', type: 'Task', name: 'Lint', result: 'failed', issues: [{ type: 'error', message: 'boom' }] }] };
    return { value: [run(1, 'succeeded'), run(2, 'failed')] };
  }, '2026-03-01T12:00:00Z');
  const snapshot = await pipelines(ctx);
  assert.deepEqual(snapshot.runs.map((r) => [r.id, r.commit.message, r.failedStep, r.failedMessage]), [[2, 'Fix it', 'Lint', 'boom'], [1, 'Fix it', undefined, undefined]]);
});

test('no saved token: the sync gives the reason as an error of the panel', async () => {
  const ctx = createContext({ config: exampleConfig, requester: createRequester({ fetchImpl: async () => { throw new Error('no network'); } }), credentialFor: () => null });
  const snapshot = await sprint(ctx);
  assert.match(snapshot.boards[0].errors.join(), /No saved token/);
});

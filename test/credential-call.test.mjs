// callWithCredential (scripts/n8n.mjs): n8n makes an API call with a stored credential through a temporary workflow.
// And the sprint setup, which uses it to find the field IDs without reading the token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callWithCredential, authOf } from '../scripts/n8n.mjs';
import sprintSetup, { buildJql, normalize, credentialData, lookup, fromLink } from '../integrations/sprint/setup.mjs';
import { exampleConfig } from './harness.mjs';

function fakeApi({ deleteFailures = 0 } = {}) {
  const calls = [];
  let failures = deleteFailures;
  const api = async (method, path, body) => {
    calls.push([method, path.replace(/[0-9a-f-]{36}|wf1/, ':id'), body]);
    if (method === 'POST' && path === '/workflows') return { id: 'wf1' };
    if (method === 'DELETE' && failures-- > 0) throw new Error('busy');
    return null;
  };
  return { api, calls };
}
const withFetch = async (answers, fn) => {
  const real = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    const a = answers.length > 1 ? answers.shift() : answers[0];
    return { status: a.status, text: async () => (typeof a.body === 'string' ? a.body : JSON.stringify(a.body)) };
  };
  try { return await fn(urls); } finally { globalThis.fetch = real; }
};

test('callWithCredential: builds a probe workflow with the credential, waits for the webhook, returns the items and deletes it', async () => {
  const { api, calls } = fakeApi();
  const items = await withFetch([{ status: 404, body: '' }, { status: 200, body: { ok: true, items: [{ id: 'customfield_1', name: 'Story Points' }] } }], async (urls) => {
    const out = await callWithCredential(api, 'http://n8n.test', { type: 'jiraSoftwareCloudApi', ref: { id: 'c1', name: 'jira' }, url: 'https://x.atlassian.net/rest/api/3/field' });
    assert.equal(urls.length, 2, 'it asks again after the 404');
    assert.match(urls[0], /^http:\/\/n8n\.test\/webhook\/md-probe-[0-9a-f]{16}$/);
    return out;
  });
  assert.deepEqual(items, [{ id: 'customfield_1', name: 'Story Points' }]);
  const wf = calls[0][2];
  const request = wf.nodes.find((n) => n.name === 'Probe request');
  assert.deepEqual(request.credentials, { jiraSoftwareCloudApi: { id: 'c1', name: 'jira' } });
  assert.equal(request.parameters.url, 'https://x.atlassian.net/rest/api/3/field');
  assert.equal(request.onError, 'continueRegularOutput');
  assert.deepEqual(calls.map((c) => c[0] + ' ' + c[1]), ['POST /workflows', 'POST /workflows/:id/activate', 'POST /workflows/:id/deactivate', 'DELETE /workflows/:id']);
});

test('callWithCredential: an API error is thrown with its message, and the workflow is still deleted (also after a busy delete)', async () => {
  const { api, calls } = fakeApi({ deleteFailures: 2 });
  await withFetch([{ status: 200, body: { ok: false, error: 'Authorization failed: Client must be authenticated' } }], async () => {
    await assert.rejects(callWithCredential(api, 'http://n8n.test', { type: 't', ref: { id: 'c', name: 'n' }, url: 'u' }), /Authorization failed/);
  });
  assert.equal(calls.filter((c) => c[0] === 'DELETE').length, 3, 'two busy deletes are retried');
});

test('callWithCredential: no webhook in time is an error', async () => {
  const { api, calls } = fakeApi();
  await withFetch([{ status: 404, body: '' }], async () => {
    await assert.rejects(callWithCredential(api, 'http://n8n.test', { type: 't', ref: { id: 'c', name: 'n' }, url: 'u', wait: 50 }), /did not register/);
  });
  assert.equal(calls.at(-1)[0], 'DELETE');
});

// ---- The sprint setup ------------------------------------------------------------------------------------------
const FIELDS = [
  { id: 'customfield_20001', name: 'Story Points' },
  { id: 'customfield_20002', name: 'Sprint', schema: { custom: 'com.pyxis.greenhopper.jira:gh-sprint' } },
  { id: 'summary', name: 'Summary' },
];
function ctxFor({ answers, via, existing = true, yesAnswer = false, choices = [] }) {
  const said = [];
  const asked = [];
  const ctx = {
    say: (m) => said.push(m),
    ask: async (q, def, o) => { for (;;) { const a = answers.length ? answers.shift() : def ?? ''; const bad = o?.check?.(a); asked.push(q); if (!bad) return a; } },
    secret: async () => 'TOKEN',
    yes: async () => yesAnswer,
    choose: async (q, items) => choices.shift() ?? 0,
    http: async (url) => (url.endsWith('/myself') ? { displayName: 'T' } : FIELDS),
    credential: async ({ collect }) => (existing ? { ref: { id: 'c1', name: 'jira' }, data: null } : { ref: { id: 'n1', name: 'Jira' }, data: await collect() }),
    ...(via ? { viaCredential: via } : {}),
  };
  return { ctx, said, asked };
}
const run = (s, previous = null) => sprintSetup(s.ctx, { previous, defaults: exampleConfig.sprint, credentials: {} });

test('sprint setup: an existing credential is read through n8n (no token asked), project key and components make the JQL', async () => {
  const seen = [];
  const s = ctxFor({ answers: ['https://example.atlassian.net', 'ABC', 'Android-App, BFF Backend', ''], via: async (call) => { seen.push(call); return FIELDS; } });
  const r = await run(s);
  assert.equal(seen[0].url, 'https://example.atlassian.net/rest/api/3/field');
  assert.deepEqual(seen[0].ref, { id: 'c1', name: 'jira' });
  assert.deepEqual([r.config.storyPointsField, r.config.sprintField], ['customfield_20001', 'customfield_20002']);
  assert.equal(r.config.boards[0].project, 'ABC');
  assert.deepEqual(r.config.boards[0].components, ['Android-App', 'BFF Backend']);
  assert.equal(r.config.boards[0].jql, 'project = ABC AND sprint in openSprints() AND component in (Android-App, "BFF Backend") ORDER BY Rank');
  assert.ok(!s.asked.includes('Your Atlassian email'), 'no token is asked');
});

test('sprint setup: a lowercase project key is refused; no components means the whole project', async () => {
  const s = ctxFor({ answers: ['https://example.atlassian.net', 'abc', 'ABC', '', ''], via: async () => FIELDS });
  const r = await run(s);
  assert.equal(s.asked.filter((q) => q.startsWith('Jira project key')).length, 2);
  assert.equal(r.config.boards[0].jql, 'project = ABC AND sprint in openSprints() ORDER BY Rank');
});

test('sprint setup: a new credential uses its token directly; two story point fields give a choice', async () => {
  const two = [...FIELDS, { id: 'customfield_20009', name: 'Story point estimate' }];
  const s = ctxFor({ answers: ['https://example.atlassian.net', 'me@example.com', 'ABC', '', ''], existing: false, choices: [1] });
  s.ctx.http = async (url) => (url.endsWith('/myself') ? { displayName: 'T' } : two);
  const r = await run(s);
  assert.equal(r.config.storyPointsField, 'customfield_20009');
  assert.deepEqual(r.credentials.jira, { id: 'n1', name: 'Jira' });
});

test('sprint setup: when n8n cannot read the fields, the IDs are typed (no placeholder default)', async () => {
  const s = ctxFor({ answers: ['https://example.atlassian.net', 'customfield_12345', 'customfield_12346', 'ABC', '', ''], via: async () => { throw new Error('Authorization failed'); } });
  const r = await run(s);
  assert.ok(s.said.some((m) => /n8n could not read the fields.*Authorization failed/.test(m)));
  assert.deepEqual([r.config.storyPointsField, r.config.sprintField], ['customfield_12345', 'customfield_12346']);
});

// ---- The functions of the setup page (integrations/sprint/setup.mjs, panel.json → setup) ---------------------------------
test('sprint: the JQL is built from the project and the components; an own JQL wins; the site loses its slash', () => {
  assert.equal(buildJql({ project: 'ABC' }), 'project = ABC AND sprint in openSprints() ORDER BY Rank');
  assert.equal(buildJql({ project: 'ABC', components: ['Android-App', 'BFF Backend'] }), 'project = ABC AND sprint in openSprints() AND component in (Android-App, "BFF Backend") ORDER BY Rank');
  const built = normalize({ jiraUrl: 'https://x.atlassian.net/', boards: [{ project: 'ABC', components: ['A'], customJql: '  ' }] });
  assert.deepEqual(built, { jiraUrl: 'https://x.atlassian.net', boards: [{ project: 'ABC', components: ['A'], jql: 'project = ABC AND sprint in openSprints() AND component in (A) ORDER BY Rank' }] });
  assert.equal(normalize({ jiraUrl: 'https://x.atlassian.net', boards: [{ project: 'ABC', customJql: 'project = ABC AND labels = x' }] }).boards[0].jql, 'project = ABC AND labels = x');
  // a changed project changes the built JQL (it is not kept from the earlier save)
  assert.match(normalize({ ...built, boards: [{ ...built.boards[0], project: 'XYZ' }] }).boards[0].jql, /^project = XYZ /);
  assert.deepEqual(credentialData({ email: 'me@example.com', apiToken: 't' }, { jiraUrl: 'https://x.atlassian.net' }), { email: 'me@example.com', apiToken: 't', domain: 'https://x.atlassian.net' });
});

test('sprint: lookup checks the token, finds the fields and lists the components; fromLink reads the project', async () => {
  const http = async (url) => {
    if (url.endsWith('/myself')) return { displayName: 'Test User' };
    if (url.endsWith('/field')) return [...FIELDS, { id: 'customfield_20009', name: 'Story point estimate' }];
    if (url.endsWith('/components')) return [{ name: 'Android-App' }, { name: 'BFF Backend' }];
    throw new Error('HTTP 404');
  };
  const r = await lookup({ values: { jiraUrl: 'https://x.atlassian.net', boards: [{ project: 'ABC' }] }, input: { email: 'me@example.com', apiToken: 't' }, http });
  assert.match(r.message, /The token works \(Test User\)\. Components of ABC: Android-App, BFF Backend\./);
  assert.deepEqual(r.values, { sprintField: 'customfield_20002' }, 'two story point fields: no automatic choice');
  assert.deepEqual(r.options.storyPointsField.map((o) => o.value), ['customfield_20001', 'customfield_20009']);
  assert.deepEqual(r.options['boards.components'].map((o) => o.value), ['Android-App', 'BFF Backend']);
  await assert.rejects(lookup({ values: { jiraUrl: 'not a url' }, input: {}, http }), /Jira site URL first/);
  await assert.rejects(lookup({ values: { jiraUrl: 'https://x.atlassian.net' }, input: {}, http }), /email and the API token/);
  await assert.rejects(lookup({ values: { jiraUrl: 'https://x.atlassian.net' }, input: { email: 'a', apiToken: 'b' }, http: async () => { throw new Error('HTTP 401'); } }), /does not accept the email and token \(HTTP 401\)/);
  const linked = fromLink('https://x.atlassian.net/jira/software/c/projects/ABC/boards/12');
  assert.deepEqual([linked.values, linked.row], [{ jiraUrl: 'https://x.atlassian.net' }, { key: 'boards', values: { project: 'ABC' } }]);
  assert.deepEqual(fromLink('https://x.atlassian.net/jira/your-work').values, { jiraUrl: 'https://x.atlassian.net' });
  assert.equal(fromLink('http://x.atlassian.net/projects/ABC'), null);
});

test('authOf: a generic credential type uses the generic auth mode of the HTTP node', () => {
  assert.deepEqual(authOf('httpBasicAuth'), { authentication: 'genericCredentialType', genericAuthType: 'httpBasicAuth' });
  assert.deepEqual(authOf('httpHeaderAuth'), { authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth' });
  assert.deepEqual(authOf('jiraSoftwareCloudApi'), { authentication: 'predefinedCredentialType', nodeCredentialType: 'jiraSoftwareCloudApi' });
});

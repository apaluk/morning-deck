// callWithCredential (scripts/n8n.mjs): n8n makes an API call with a stored credential through a temporary workflow.
// And the sprint setup, which uses it to find the field IDs without reading the token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callWithCredential } from '../scripts/n8n.mjs';
import sprintSetup from '../panels/sprint/setup.mjs';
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
  assert.equal(r.config.project, 'ABC');
  assert.deepEqual(r.config.components, ['Android-App', 'BFF Backend']);
  assert.equal(r.config.jql, 'project = ABC AND sprint in openSprints() AND component in (Android-App, "BFF Backend") ORDER BY Rank');
  assert.ok(!s.asked.includes('Your Atlassian email'), 'no token is asked');
});

test('sprint setup: a lowercase project key is refused; no components means the whole project', async () => {
  const s = ctxFor({ answers: ['https://example.atlassian.net', 'abc', 'ABC', '', ''], via: async () => FIELDS });
  const r = await run(s);
  assert.equal(s.asked.filter((q) => q.startsWith('Jira project key')).length, 2);
  assert.equal(r.config.jql, 'project = ABC AND sprint in openSprints() ORDER BY Rank');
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

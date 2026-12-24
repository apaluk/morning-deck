// The questions of `npm run setup:cli` with a saved connection (scripts/credential-step.mjs), and the sprint setup, which asks
// the sync service to call Jira with a saved token to find the field IDs without reading the token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { credentialStep } from '../scripts/credential-step.mjs';
import { createFakeEngine } from './fake-engine.mjs';
import sprintSetup, { buildJql, normalize, credentialData, lookup, fromLink } from '../integrations/sprint/setup.mjs';
import { exampleConfig } from './harness.mjs';

test('setup:cli: a saved connection is used without a token; a new token goes to the sync service', async () => {
  const engine = createFakeEngine({ credentials: [{ id: 'j1', key: 'jira', type: 'jiraSoftwareCloudApi', name: 'Jira' }, { id: 'o1', userId: 'other', key: 'jira', type: 'jiraSoftwareCloudApi', name: 'Other' }] });
  const said = [];
  const choices = [0, 1];
  const prompt = { choose: async (_q, items) => { said.push(items); return choices.shift(); }, ask: async (_q, def) => def, say: (m) => said.push(m) };
  const saved = await engine.listCredentials('local');
  const step = credentialStep({ engine, user: 'local', key: 'jira', saved, prompt });
  let collected = 0;
  const collect = async () => { collected++; return { email: 'me@example.com', apiToken: 'TOKEN' }; };
  assert.deepEqual(await step({ type: 'jiraSoftwareCloudApi', defaultName: 'Jira', current: { id: 'j1', name: 'Jira' }, collect }), { ref: { id: 'j1', name: 'Jira' }, data: null });
  assert.equal(collected, 0, 'no token is asked');
  assert.deepEqual(said[0], ['Use the saved connection "Jira"', 'Type a new token'], 'only the connections of this user');
  const fresh = await step({ type: 'jiraSoftwareCloudApi', defaultName: 'Jira 2', current: null, collect });
  assert.equal(fresh.ref.name, 'Jira 2');
  assert.deepEqual(engine.created, [{ name: 'Jira 2', type: 'jiraSoftwareCloudApi', data: { email: 'me@example.com', apiToken: 'TOKEN' } }]);
  assert.equal(saved.length, 2, 'the new connection is in the list for the next question');
  // another type: no choice, a new connection with its owner
  const gh = await step({ type: 'githubApi', defaultName: 'GitHub · octo', collect: async () => ({ accessToken: 'T' }), owner: 'octo' });
  assert.equal(engine.rows.find((r) => r.id === gh.ref.id).owner, 'octo');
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

test('sprint setup: a saved connection is read through the sync service (no token asked), project key and components make the JQL', async () => {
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

test('sprint setup: when the sync service cannot read the fields, the IDs are typed (no placeholder default)', async () => {
  const s = ctxFor({ answers: ['https://example.atlassian.net', 'customfield_12345', 'customfield_12346', 'ABC', '', ''], via: async () => { throw new Error('Authorization failed'); } });
  const r = await run(s);
  assert.ok(s.said.some((m) => /could not read the fields.*Authorization failed/.test(m)));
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

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync, existsSync } from 'node:fs';
import { buildWorkflow } from '../scripts/build.mjs';
import { exampleConfig, runAll } from './harness.mjs';
import { KINDS } from '../scripts/widgets.mjs';

test('the workflow has no placeholders left and every Code node compiles', () => {
  const wf = buildWorkflow(exampleConfig);
  const text = JSON.stringify(wf);
  for (const marker of ['%%', '__CONFIG__', '__SCHEMA__', '@file:']) assert.ok(!text.includes(marker), `${marker} left in the workflow`);
  assert.equal(wf.name, exampleConfig.n8n.workflowName);
  for (const node of wf.nodes.filter((n) => n.parameters?.jsCode)) {
    assert.doesNotThrow(() => new vm.Script(`(function(){\n${node.parameters.jsCode}\n})`), node.name);
  }
});

test('webhook paths, schedule and credentials come from the config', () => {
  const wf = buildWorkflow(exampleConfig);
  const paths = wf.nodes.filter((n) => n.type === 'n8n-nodes-base.webhook').map((n) => n.parameters.path).sort();
  const p = exampleConfig.n8n.webhookPath;
  assert.deepEqual(paths, [`${p}/action`, `${p}/refresh`]);
  assert.equal(wf.nodes.find((n) => n.type === 'n8n-nodes-base.scheduleTrigger').parameters.rule.interval[0].expression, exampleConfig.n8n.schedule);
  const creds = new Set(wf.nodes.flatMap((n) => Object.values(n.credentials ?? {}).map((c) => c.name)));
  // the morning message is off in the example, so its credential (teams) is not in the workflow
  const { teams, ...used } = exampleConfig.credentials;
  assert.deepEqual([...creds].sort(), Object.values(used).flat().map((c) => c.name ?? c).sort(), 'includes the postgres credential');
  for (const n of wf.nodes) for (const c of Object.values(n.credentials ?? {})) assert.equal(c.id, undefined, 'no credential ids');
});

test('credential names are not injected into Code nodes', () => {
  const config = { ...exampleConfig, credentials: { azureDevOps: 'SECRET-NAME-1', google: 'SECRET-NAME-2', jira: 'SECRET-NAME-3', postgres: 'SECRET-NAME-4', honeycomb: 'SECRET-NAME-5', googlePlay: 'SECRET-NAME-6', github: [{ owner: 'octo-org', name: 'SECRET-NAME-7' }] } };
  const code = buildWorkflow(config).nodes.filter((n) => n.parameters?.jsCode).map((n) => n.parameters.jsCode).join('\n');
  assert.ok(!code.includes('SECRET-NAME'));
});

test('a credential given as { name, id } binds to that n8n credential', () => {
  const config = { ...exampleConfig, credentials: { ...exampleConfig.credentials, jira: { name: 'Jira', id: 'abc123' } } };
  const jira = buildWorkflow(config).nodes.filter((n) => n.credentials?.jiraSoftwareCloudApi).map((n) => n.credentials.jiraSoftwareCloudApi);
  assert.ok(jira.length > 0);
  for (const c of jira) assert.deepEqual(c, { id: 'abc123', name: 'Jira' });
});

// The example config with only the widgets of these integrations (the build derives page.panels and the sections)
const onlyPanels = (panels) => {
  const config = structuredClone(exampleConfig);
  config.page.widgets = config.page.widgets.filter((w) => panels.includes(KINDS[w.kind]?.integration));
  for (const key of ['prs', 'crashlytics', 'incidents', 'googleplay', 'honeycomb', 'sprint', 'pipelines', 'github']) if (!panels.includes(key)) delete config[key];
  return config;
};
const next = (wf, name) => wf.connections[name]?.main[0].map((c) => c.node) ?? [];
const PLAY_NODES = ['Play config', 'Open Play edit', 'Get Play tracks', 'Close Play edit', 'Play snapshot', 'Store Play'];

test('all panels: triggers → PRs → Crashlytics → Incidents → Google Play → Honeycomb → Sprint → Pipelines → GitHub → Load snapshots → Collect snapshots', () => {
  const wf = buildWorkflow(exampleConfig);
  assert.deepEqual(next(wf, 'Every hour'), ['Config']);
  assert.deepEqual(next(wf, 'Refresh webhook'), ['Config']);
  assert.deepEqual(next(wf, 'Save snapshot'), ['Store PRs']);
  assert.deepEqual(next(wf, 'Store PRs'), ['Crashlytics config']);
  assert.deepEqual(next(wf, 'Crashlytics snapshot'), ['Store Crashlytics']);
  assert.deepEqual(next(wf, 'Store Crashlytics'), ['Incidents config']);
  assert.deepEqual(next(wf, 'Incidents snapshot'), ['Store incidents']);
  assert.deepEqual(next(wf, 'Store incidents'), ['Play config']);
  assert.deepEqual(next(wf, 'Play config'), ['Open Play edit']);
  assert.deepEqual(next(wf, 'Open Play edit'), ['Get Play tracks']);
  assert.deepEqual(next(wf, 'Get Play tracks'), ['Close Play edit']);
  assert.deepEqual(next(wf, 'Close Play edit'), ['Play snapshot']);
  assert.deepEqual(next(wf, 'Play snapshot'), ['Store Play']);
  assert.deepEqual(next(wf, 'Store Play'), ['Honeycomb session']);
  assert.deepEqual(next(wf, 'Honeycomb session'), ['Honeycomb calls']);
  assert.deepEqual(next(wf, 'Honeycomb calls'), ['Call Honeycomb']);
  assert.deepEqual(next(wf, 'Call Honeycomb'), ['Honeycomb snapshot']);
  assert.deepEqual(next(wf, 'Honeycomb snapshot'), ['Store honeycomb']);
  assert.deepEqual(next(wf, 'Store honeycomb'), ['Sprint config']);
  assert.deepEqual(next(wf, 'Sprint config'), ['Get sprint user']);
  assert.deepEqual(next(wf, 'Get sprint user'), ['Search sprint issues']);
  assert.deepEqual(next(wf, 'Search sprint issues'), ['Sprint snapshot']);
  assert.deepEqual(next(wf, 'Sprint snapshot'), ['Store sprint']);
  assert.deepEqual(next(wf, 'Store sprint'), ['Pipelines config']);
  assert.deepEqual(next(wf, 'Pipelines config'), ['Get pipeline runs']);
  assert.deepEqual(next(wf, 'Get pipeline runs'), ['Pipelines snapshot']);
  assert.deepEqual(next(wf, 'Pipelines snapshot'), ['Pick run details']);
  assert.deepEqual(next(wf, 'Pick run details'), ['Get run commit']);
  assert.deepEqual(next(wf, 'Run commit'), ['Has failed run?']);
  assert.deepEqual(wf.connections['Has failed run?'].main.map((o) => o.map((c) => `${c.node}:${c.index}`)), [['Get run timeline:0'], ['All runs:1']]);
  assert.deepEqual(next(wf, 'Run failed step'), ['All runs']);
  assert.deepEqual(next(wf, 'Add run details'), ['Store pipelines']);
  assert.deepEqual(next(wf, 'Store pipelines'), ['GitHub config']);
  assert.deepEqual(next(wf, 'GitHub config'), ['Call GitHub']);
  assert.deepEqual(next(wf, 'Call GitHub'), ['GitHub snapshot']);
  assert.deepEqual(next(wf, 'GitHub snapshot'), ['Store GitHub']);
  assert.deepEqual(next(wf, 'Store GitHub'), ['Load snapshots']);
  assert.deepEqual(next(wf, 'Load snapshots'), ['Collect snapshots']);
});

test('the workflow does not serve an HTML page: the board shows the data', () => {
  const wf = buildWorkflow(exampleConfig);
  assert.ok(!wf.nodes.some((n) => n.type === 'n8n-nodes-base.respondToWebhook'));
  for (const n of wf.nodes.filter((n) => n.type === 'n8n-nodes-base.webhook')) assert.equal(n.parameters.httpMethod, 'POST', n.name);
});

test('without googleplay: Store incidents → Load snapshots', () => {
  const wf = buildWorkflow(onlyPanels(['prs', 'crashlytics', 'incidents']));
  assert.deepEqual(next(wf, 'Store Crashlytics'), ['Incidents config']);
  assert.deepEqual(next(wf, 'Store incidents'), ['Load snapshots']);
});

test('the Play nodes use the googlePlay credential and the androidpublisher API', () => {
  const wf = buildWorkflow(exampleConfig);
  const base = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/';
  const byName = Object.fromEntries(wf.nodes.map((n) => [n.name, n]));
  for (const name of PLAY_NODES) assert.ok(byName[name], `${name} exists`);
  // GET is the n8n default, so Get Play tracks has no method parameter
  const methods = { 'Open Play edit': 'POST', 'Get Play tracks': undefined, 'Close Play edit': 'DELETE' };
  for (const [name, method] of Object.entries(methods)) {
    const n = byName[name];
    assert.equal(n.type, 'n8n-nodes-base.httpRequest', name);
    assert.deepEqual(n.credentials, { googleApi: { name: exampleConfig.credentials.googlePlay } }, `${name} uses the googlePlay credential`);
    assert.equal(n.parameters.authentication, 'predefinedCredentialType');
    assert.equal(n.parameters.nodeCredentialType, 'googleApi');
    assert.ok(n.parameters.url.replace(/^=/, '').startsWith(base), `${name} calls the androidpublisher API`);
    assert.equal(n.parameters.method, method, `${name} method`);
    assert.equal(n.onError, 'continueRegularOutput', `${name} does not stop the workflow`);
  }
  assert.ok(byName['Get Play tracks'].parameters.url.includes("$('Play config').item.json.packageName"));
  assert.ok(byName['Get Play tracks'].parameters.url.endsWith('/edits/{{ $json.id }}/tracks'));
  assert.equal(byName['Close Play edit'].alwaysOutputData, true, 'Close Play edit returns an empty body');
  assert.equal(byName['Play config'].parameters.jsCode.includes('const CONFIG ='), true);
  assert.ok(byName['Play snapshot'].parameters.jsCode.includes("$('Get Play tracks').all()"));
  assert.ok(byName['Store Play'].parameters.query.includes("VALUES ($2::text, 'play',"));
  assert.ok(wf.nodeGroups.some((g) => g.name === 'Google Play' && JSON.stringify(g.nodeNames) === JSON.stringify(PLAY_NODES)));
  // the Crashlytics nodes keep their own credential
  for (const n of wf.nodes.filter((n) => n.credentials?.googleApi && !PLAY_NODES.includes(n.name))) {
    assert.deepEqual(n.credentials.googleApi, { name: exampleConfig.credentials.google }, n.name);
  }
});

test('a panel that is not in page.panels has no Play nodes', () => {
  const config = onlyPanels(['prs', 'crashlytics', 'incidents']);
  assert.equal(config.googleplay, undefined, 'onlyPanels removes the googleplay config');
  const wf = buildWorkflow(config);
  const names = new Set(wf.nodes.map((n) => n.name));
  for (const n of PLAY_NODES) assert.ok(!names.has(n), `${n} is removed`);
  assert.ok(!(wf.nodeGroups ?? []).some((g) => g.name === 'Google Play'));
  const only = buildWorkflow(onlyPanels(['googleplay']));
  assert.deepEqual(next(only, 'Every hour'), ['Play config']);
  assert.deepEqual(next(only, 'Store Play'), ['Load snapshots']);
  const types = new Set(only.nodes.flatMap((n) => Object.keys(n.credentials ?? {})));
  assert.deepEqual([...types].sort(), ['googleApi', 'postgres']);
  const creds = new Set(only.nodes.flatMap((n) => Object.values(n.credentials ?? {}).map((c) => c.name)));
  assert.deepEqual([...creds].sort(), [exampleConfig.credentials.googlePlay, exampleConfig.credentials.postgres].sort());
});

test('the example config enables googleplay, a board-only panel with no page files', () => {
  assert.ok(exampleConfig.page.panels.includes('googleplay'), 'the example config enables googleplay');
  const panel = JSON.parse(readFileSync(new URL('../integrations/googleplay/panel.json', import.meta.url), 'utf8'));
  assert.equal(panel.cardId, undefined, 'no card on a page');
  for (const file of ['card.html', 'panel.css', 'panel.js']) assert.ok(!existsSync(new URL(`../integrations/googleplay/${file}`, import.meta.url)), file);
});

test('a panel that is not in page.panels has no nodes, credentials or config', () => {
  const wf = buildWorkflow(onlyPanels(['incidents']));
  const names = new Set(wf.nodes.map((n) => n.name));
  assert.ok(!names.has('Config') && !names.has('Action webhook') && !names.has('Crashlytics config') && !names.has('Honeycomb session') && !names.has('Sprint config'));
  assert.deepEqual(next(wf, 'Every hour'), ['Incidents config']);
  assert.deepEqual(next(wf, 'Store incidents'), ['Load snapshots']);
  assert.ok(!names.has('Store PRs') && !names.has('Store Crashlytics') && !names.has('Store sprint'));
  assert.ok(!names.has('Pipelines config') && !names.has('Store pipelines'));
  for (const [src, outs] of Object.entries(wf.connections)) {
    assert.ok(names.has(src), `connection from removed node ${src}`);
    for (const c of outs.main.flat()) assert.ok(names.has(c.node), `connection to removed node ${c.node}`);
  }
  for (const g of wf.nodeGroups ?? []) for (const n of g.nodeNames) assert.ok(names.has(n), `group keeps removed node ${n}`);
  const types = new Set(wf.nodes.flatMap((n) => Object.keys(n.credentials ?? {})));
  assert.deepEqual([...types].sort(), ['jiraSoftwareCloudApi', 'postgres']);
});

test('no panels: the triggers go straight to Collect snapshots', () => {
  const wf = buildWorkflow(onlyPanels([]));
  assert.deepEqual(next(wf, 'Every hour'), ['Load snapshots']);
  assert.deepEqual(next(wf, 'Load snapshots'), ['Collect snapshots']);
});

test('a widget of an unknown kind adds no nodes', () => {
  const config = onlyPanels(['prs']);
  config.page.widgets.push({ id: 'wx', kind: 'nope', settings: {} });
  const names = new Set(buildWorkflow(config).nodes.map((n) => n.name));
  assert.ok(names.has('Store PRs') && !names.has('Store incidents'));
});

test('the panels of the workflow follow the widgets: a second widget of a kind adds no nodes, the last one removes them', () => {
  const two = structuredClone(exampleConfig);
  two.page.widgets.push({ id: 'wpipes2', kind: 'pipelines', settings: { definitions: [], limits: {} } });
  const names = (c) => buildWorkflow(c).nodes.map((n) => n.name).sort();
  assert.deepEqual(names(two), names(exampleConfig));
  const none = structuredClone(exampleConfig);
  none.page.widgets = none.page.widgets.filter((w) => w.kind !== 'pipelines');
  assert.ok(!names(none).includes('Store pipelines') && names(exampleConfig).includes('Store pipelines'));
});

test('collect: merges the saved panel rows; newest generatedAt wins', () => {
  const input = [
    { panel: 'prs', data: { generatedAt: '2026-01-01T00:00:00Z', repos: [1] }, generated_at: '2026-01-01T00:00:00Z' },
    { panel: 'incidents', data: { generatedAt: '2026-01-02T00:00:00Z' }, generated_at: '2026-01-02T00:00:00Z' },
  ];
  const { output } = runAll('workflow/collect.js', { input });
  assert.deepEqual(output[0], { generatedAt: '2026-01-02T00:00:00Z', repos: [1], crash: null, incidents: input[1].data, honeycomb: null, sprint: null, pipelines: null });
  const withPipelines = runAll('workflow/collect.js', { input: [{ panel: 'pipelines', data: { generatedAt: '2026-01-03T00:00:00Z', runs: [] } }] });
  assert.deepEqual(withPipelines.output[0].pipelines, { generatedAt: '2026-01-03T00:00:00Z', runs: [] });
  assert.equal(withPipelines.output[0].generatedAt, '2026-01-03T00:00:00Z');
  const crashOnly = runAll('workflow/collect.js', { input: [{ panel: 'crash', data: { generatedAt: 't' } }] });
  assert.deepEqual(crashOnly.output[0].repos, [], 'no PR panel');
  assert.deepEqual(crashOnly.staticData, {}, 'static data is not used');
});

test('collect: a failed load (error item without panel) gives empty data', () => {
  const { output } = runAll('workflow/collect.js', { input: [{ error: { message: 'connection refused' } }] });
  assert.deepEqual({ ...output[0], generatedAt: undefined }, { generatedAt: undefined, repos: [], crash: null, incidents: null, honeycomb: null, sprint: null, pipelines: null });
});

test('Postgres queries: no DDL, no parameter for Load, the data and the user for Store, no data in SQL text', () => {
  const wf = buildWorkflow(exampleConfig);
  assert.ok(!JSON.stringify(wf).includes('__SCHEMA__'));
  const pg = wf.nodes.filter((n) => n.type === 'n8n-nodes-base.postgres');
  assert.deepEqual(pg.map((n) => n.name).sort(), ['Load snapshots', 'Store Crashlytics', 'Store GitHub', 'Store PRs', 'Store Play', 'Store honeycomb', 'Store incidents', 'Store pipelines', 'Store sprint']);
  for (const n of pg) {
    const q = n.parameters.query;
    assert.ok(!/\b(CREATE|ALTER|DROP)\s+(TABLE|INDEX|VIEW|ROLE)\b/i.test(q), `${n.name} has no DDL: db/migrations/ makes the tables`);
    assert.ok(!q.includes('{{'), `${n.name} has no expression in the SQL`);
    assert.equal(n.onError, 'continueRegularOutput');
    assert.equal(n.alwaysOutputData, true);
    if (n.name.startsWith('Store')) {
      assert.ok(/\$1/.test(q), `${n.name} uses $1`);
      assert.ok(/\$2/.test(q), `${n.name} uses $2 (the user id)`);
      assert.ok(!/\$[3-9]/.test(q), `${n.name} uses only $1 and $2`);
      assert.equal(n.parameters.options.queryReplacement, "={{ [JSON.stringify($json), 'local'] }}");
    }
  }
});

test('deploy sends the node groups by node ID', async () => {
  const { nodeGroupsById } = await import('../scripts/n8n.mjs');
  const wf = buildWorkflow(exampleConfig);
  const groups = nodeGroupsById(wf);
  const ids = new Set(wf.nodes.map((n) => n.id));
  assert.equal(groups.length, wf.nodeGroups.length);
  for (const g of groups) {
    assert.equal(g.nodeNames, undefined);
    assert.ok(g.description.length <= 155, `${g.name}: n8n allows 155 characters in a description`);
    assert.ok(g.nodeIds.length > 0 && g.nodeIds.every((id) => ids.has(id)), g.name);
  }
});

test('the morning message: its nodes are in the workflow only when it is on', async () => {
  const { MESSAGE_NODES, messageCron } = await import('../scripts/build.mjs');
  const off = buildWorkflow(exampleConfig);
  assert.ok(!off.nodes.some((n) => MESSAGE_NODES.includes(n.name)));
  assert.ok(!off.nodeGroups.some((g) => g.name === 'Morning message to Teams'));
  assert.ok(!MESSAGE_NODES.some((n) => n in off.connections));

  const config = { ...exampleConfig, credentials: { ...exampleConfig.credentials, teams: { name: 'Teams webhook', id: 't1' } }, message: { ...exampleConfig.message, enabled: true, time: '07:45' } };
  const on = buildWorkflow(config);
  const node = (name) => on.nodes.find((n) => n.name === name);
  assert.deepEqual(MESSAGE_NODES.filter((n) => !node(n)), []);
  assert.equal(node('Message time').parameters.rule.interval[0].expression, '45 7 * * 1-5', 'Monday to Friday at the time of the config');
  assert.equal(node('Message webhook').parameters.path, `${exampleConfig.n8n.webhookPath}/message`);
  // the same query as the brief of the dashboard, without variables
  const sql = node('Message items').parameters.query;
  assert.match(sql, /^WITH w AS \(/);
  assert.match(sql, /FROM picked ORDER BY sev, ord, title LIMIT \d+$/);
  assert.ok(!sql.includes('${'), 'no variable is left');
  assert.match(sql, /interval '7d'/);
  // the widgets of the board are the parameter $1: [{ id, kind, settings }] as a JSON text
  assert.equal(node('Message items').parameters.options.queryReplacement.startsWith('={{ ['), true);
  const list = node('Message items').parameters.options.queryReplacement;
  const text = list.replaceAll('\\u007b', '{').replaceAll('\\u007d', '}').replaceAll('\\"', '"');
  assert.ok(text.includes('"kind":"prs"') && text.includes('"id":"crash-all"'), 'every widget of the config is in the list');
  assert.ok(!/[{}]\}/.test(list.slice(3, -3)), 'no }} inside: n8n would end the expression there');
  // the address without its secret part is in the node; the secret is the n8n credential
  assert.equal(node('Send to Teams').parameters.url, exampleConfig.message.webhookUrl);
  assert.deepEqual(node('Send to Teams').credentials, { httpQueryAuth: { id: 't1', name: 'Teams webhook' } });
  assert.deepEqual(on.connections['Message time'].main[0][0].node, 'Message items');
  assert.deepEqual(on.connections['Message webhook'].main[0][0].node, 'Message items');
  // the fetch of the panels is the same with and without the message
  assert.deepEqual(on.connections['Every hour'], off.connections['Every hour']);
  assert.throws(() => buildWorkflow({ ...config, message: { ...config.message, time: '8 o clock' } }), /message\.time must be a time like 08:00/);
  assert.throws(() => buildWorkflow({ ...config, credentials: exampleConfig.credentials && { ...exampleConfig.credentials, teams: undefined } }), /credentials\.teams/);
  assert.equal(messageCron('23:05'), '5 23 * * 1-5');
});

test('no node group has a trigger node: n8n refuses such a workflow', () => {
  const config = { ...exampleConfig, credentials: { ...exampleConfig.credentials, teams: { name: 'Teams webhook', id: 't1' } }, message: { ...exampleConfig.message, enabled: true } };
  const wf = buildWorkflow(config);
  const triggers = new Set(wf.nodes.filter((n) => /trigger|webhook$/i.test(n.type)).map((n) => n.name));
  assert.ok(triggers.has('Message time') && triggers.has('Message webhook'));
  for (const g of wf.nodeGroups) for (const n of g.nodeNames) assert.ok(!triggers.has(n), `group "${g.name}" has the trigger ${n}`);
});

test('sync before the message: the message triggers ask for the age of the data, fetch, and then send', async () => {
  const { SYNC_NODES } = await import('../scripts/build.mjs');
  const base = { ...exampleConfig, credentials: { ...exampleConfig.credentials, teams: { name: 'Teams webhook', id: 't1' } } };
  const plain = buildWorkflow({ ...base, message: { ...exampleConfig.message, enabled: true } });
  assert.ok(!plain.nodes.some((n) => SYNC_NODES.includes(n.name)));
  assert.ok(!('Collect snapshots' in plain.connections), 'Collect snapshots stays the last node');
  // the switch does nothing when the message is off
  assert.ok(!buildWorkflow({ ...base, message: { ...exampleConfig.message, enabled: false, syncFirst: true } }).nodes.some((n) => SYNC_NODES.includes(n.name)));

  const wf = buildWorkflow({ ...base, message: { ...exampleConfig.message, enabled: true, syncFirst: true, skipSyncMinutes: 30 } });
  const out = (name) => wf.connections[name].main.map((l) => l.map((c) => c.node));
  assert.deepEqual(SYNC_NODES.filter((n) => !wf.nodes.some((x) => x.name === n)), []);
  assert.deepEqual(out('Message time'), [['Message freshness']]);
  assert.deepEqual(out('Message webhook'), [['Message freshness']]);
  assert.match(wf.nodes.find((n) => n.name === 'Message freshness').parameters.query, /interval '30 minutes'/);
  // old data: the fetch starts at the first panel, as for the schedule. Fresh data: the message at once.
  assert.deepEqual(out('Sync first?'), [out('Every hour')[0], ['Message items']]);
  // after the fetch: a run of the schedule or the Refresh webhook ends here (first output), a message run goes on
  assert.deepEqual(out('Collect snapshots'), [['Fetch only?']]);
  assert.deepEqual(out('Fetch only?'), [[], ['Message items']]);
  // 0 or nothing: always fetch
  assert.match(buildWorkflow({ ...base, message: { ...exampleConfig.message, enabled: true, syncFirst: true } }).nodes.find((n) => n.name === 'Message freshness').parameters.query, /interval '0 minutes'/);
  assert.throws(() => buildWorkflow({ ...base, message: { ...exampleConfig.message, enabled: true, syncFirst: true, skipSyncMinutes: 'soon' } }), /skipSyncMinutes/);
});

test('n8n.schedule "manual": no schedule trigger, the Refresh webhook still starts the fetch', () => {
  const wf = buildWorkflow({ ...exampleConfig, n8n: { ...exampleConfig.n8n, schedule: 'manual' } });
  assert.ok(!wf.nodes.some((n) => n.name === 'Every hour'));
  assert.ok(!('Every hour' in wf.connections));
  assert.equal(wf.connections['Refresh webhook'].main[0][0].node, buildWorkflow(exampleConfig).connections['Every hour'].main[0][0].node);
});

test('each node group has one entry and one exit: n8n refuses other groups', () => {
  const teams = { ...exampleConfig.credentials, teams: { name: 'Teams webhook', id: 't1' } };
  const variants = [exampleConfig,
    { ...exampleConfig, credentials: teams, message: { ...exampleConfig.message, enabled: true } },
    { ...exampleConfig, credentials: teams, message: { ...exampleConfig.message, enabled: true, syncFirst: true } },
    { ...exampleConfig, n8n: { ...exampleConfig.n8n, schedule: 'manual' } }];
  for (const config of variants) {
    const wf = buildWorkflow(config);
    const edges = Object.entries(wf.connections).flatMap(([src, outs]) => outs.main.flat().map((c) => [src, c.node]));
    for (const g of wf.nodeGroups) {
      const inside = new Set(g.nodeNames);
      const entries = new Set(edges.filter(([a, b]) => !inside.has(a) && inside.has(b)).map(([, b]) => b));
      const exits = new Set(edges.filter(([a, b]) => inside.has(a) && !inside.has(b)).map(([a]) => a));
      assert.ok(entries.size <= 1, `group "${g.name}" has the entries ${[...entries].join(', ')}`);
      assert.ok(exits.size <= 1, `group "${g.name}" has the exits ${[...exits].join(', ')}`);
    }
  }
});

// ---- More than one connection (docs/adding-an-integration.md): Call GitHub is copied for each connection ----
const withGithub = (list) => ({ ...structuredClone(exampleConfig), credentials: { ...exampleConfig.credentials, github: list } });
const conn = (owner, id) => ({ owner, name: `GitHub · ${owner}`, ...(id ? { id } : {}) });
const node = (wf, name) => wf.nodes.find((n) => n.name === name);

test('connections: with no connection the build says so; with one, Call GitHub stays as it is (no Switch, no Merge)', () => {
  assert.throws(() => buildWorkflow(withGithub([])), /config value missing: credentials\.github/);
  const wf = buildWorkflow(withGithub([conn('octo-org', 'g1')]));
  assert.deepEqual(node(wf, 'Call GitHub').credentials.githubApi, { id: 'g1', name: 'GitHub · octo-org' });
  assert.ok(!wf.nodes.some((n) => /Call GitHub · /.test(n.name)));
  assert.deepEqual(next(wf, 'GitHub config'), ['Call GitHub']);
  assert.deepEqual(next(wf, 'Call GitHub'), ['GitHub snapshot']);
  // a single value (a name) from before the list works for one connection
  assert.deepEqual(node(buildWorkflow(withGithub('GitHub')), 'Call GitHub').credentials.githubApi, { name: 'GitHub' });
});

test('connections: 3 connections give a Switch, 3 copies with their own credential and a Merge, wired in order', () => {
  const wf = buildWorkflow(withGithub([conn('octo-org', 'g1'), conn('acme', 'g2'), conn('third', 'g3')]));
  assert.ok(!node(wf, 'Call GitHub'), 'the original node is replaced');
  const sw = node(wf, 'Call GitHub · connection');
  assert.equal(sw.type, 'n8n-nodes-base.switch');
  assert.deepEqual(sw.parameters, { mode: 'expression', numberOutputs: 3, output: '={{ $json.connection }}' });
  const copies = ['octo-org', 'acme', 'third'].map((o) => node(wf, `Call GitHub · ${o}`));
  assert.deepEqual(copies.map((c) => c.credentials.githubApi.id), ['g1', 'g2', 'g3']);
  assert.deepEqual(copies.map((c) => c.parameters.url), Array(3).fill('={{ $json.url }}'), 'the copies are the same node');
  const merge = node(wf, 'Call GitHub · all');
  assert.deepEqual([merge.type, merge.parameters], ['n8n-nodes-base.merge', { numberInputs: 3 }]);
  assert.deepEqual(next(wf, 'GitHub config'), ['Call GitHub · connection']);
  assert.deepEqual(wf.connections['Call GitHub · connection'].main.map((o) => o.map((c) => c.node)), copies.map((c) => [c.name]), 'output i goes to the copy of connection i');
  copies.forEach((c, i) => assert.deepEqual(wf.connections[c.name].main[0], [{ node: 'Call GitHub · all', type: 'main', index: i }]));
  assert.deepEqual(next(wf, 'Call GitHub · all'), ['GitHub snapshot']);
  assert.equal(new Set(wf.nodes.map((n) => n.id)).size, wf.nodes.length, 'every node id is unique');
  const group = wf.nodeGroups.find((g) => g.name === 'GitHub');
  for (const name of ['Call GitHub · connection', 'Call GitHub · all', ...copies.map((c) => c.name)]) assert.ok(group.nodeNames.includes(name), `the group has ${name}`);
  assert.ok(!group.nodeNames.includes('Call GitHub'));
  assert.equal(JSON.stringify(buildWorkflow(withGithub([conn('octo-org', 'g1'), conn('acme', 'g2'), conn('third', 'g3')]))), JSON.stringify(wf), 'the same config gives the same workflow');
});

test('connections: the Code nodes get the owners of the connections, never the credentials', () => {
  const wf = buildWorkflow(withGithub([conn('octo-org', 'SECRET-ID-1'), conn('acme', 'SECRET-ID-2')]));
  const code = node(wf, 'GitHub config').parameters.jsCode;
  assert.match(code, /"connections": \{\s*"github": \[\s*"octo-org",\s*"acme"\s*\]/);
  assert.ok(!code.includes('SECRET-ID') && !code.includes('GitHub · octo-org'));
});

test('connections: a panel that is off needs no connections', () => {
  const config = onlyPanels(['prs']);
  delete config.credentials.github;
  assert.ok(!buildWorkflow(config).nodes.some((n) => /GitHub/.test(n.name)));
});

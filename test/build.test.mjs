import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { buildWorkflow, buildPage, pageParts } from '../scripts/build.mjs';
import { exampleConfig, runAll } from './harness.mjs';

test('the workflow has no placeholders left and every Code node compiles', () => {
  const wf = buildWorkflow(exampleConfig);
  const text = JSON.stringify(wf);
  for (const marker of ['%%', '__CONFIG__', '__TEMPLATE__', '__SCHEMA__', '@file:']) assert.ok(!text.includes(marker), `${marker} left in the workflow`);
  assert.equal(wf.name, exampleConfig.n8n.workflowName);
  for (const node of wf.nodes.filter((n) => n.parameters?.jsCode)) {
    assert.doesNotThrow(() => new vm.Script(`(function(){\n${node.parameters.jsCode}\n})`), node.name);
  }
});

test('webhook paths, schedule and credentials come from the config', () => {
  const wf = buildWorkflow(exampleConfig);
  const paths = wf.nodes.filter((n) => n.type === 'n8n-nodes-base.webhook').map((n) => n.parameters.path).sort();
  const p = exampleConfig.n8n.webhookPath;
  assert.deepEqual(paths, [p, `${p}/action`, `${p}/refresh`]);
  assert.equal(wf.nodes.find((n) => n.type === 'n8n-nodes-base.scheduleTrigger').parameters.rule.interval[0].expression, exampleConfig.n8n.schedule);
  const creds = new Set(wf.nodes.flatMap((n) => Object.values(n.credentials ?? {}).map((c) => c.name)));
  assert.deepEqual([...creds].sort(), Object.values(exampleConfig.credentials).sort(), 'includes the postgres credential');
  for (const n of wf.nodes) for (const c of Object.values(n.credentials ?? {})) assert.equal(c.id, undefined, 'no credential ids');
});

test('credential names are not injected into Code nodes', () => {
  const config = { ...exampleConfig, credentials: { azureDevOps: 'SECRET-NAME-1', google: 'SECRET-NAME-2', jira: 'SECRET-NAME-3', postgres: 'SECRET-NAME-4', googlePlay: 'SECRET-NAME-5' } };
  const code = buildWorkflow(config).nodes.filter((n) => n.parameters?.jsCode).map((n) => n.parameters.jsCode).join('\n');
  assert.ok(!code.includes('SECRET-NAME'));
});

test('the page contains only the configured panels, in order', () => {
  const page = buildPage({ ...exampleConfig, page: { ...exampleConfig.page, panels: ['incidents', 'prs'] } });
  assert.ok(page.indexOf('id="incidents"') < page.indexOf('id="prs"'));
  assert.ok(!page.includes('id="crash"'));
  assert.ok(page.includes('/*__DATA__*/null'), 'data placeholder stays for render-page.js');
  assert.ok(page.includes(`<title>${exampleConfig.page.title}</title>`));
});

test('a panel with no page files builds, and adds nothing to the page', () => {
  // `_nopage` stands for a Grafana-only panel: a folder with panel.json but no card.html, panel.css or panel.js.
  const files = {
    'panels/incidents/panel.css': 'INC-CSS', 'panels/incidents/card.html': 'INC-CARD', 'panels/incidents/panel.js': 'INC-JS',
    'panels/partial/card.html': 'PART-CARD',
  };
  const readOptional = (p) => files[p] ?? null;
  assert.deepEqual(pageParts(['incidents', '_nopage', 'partial'], readOptional), {
    css: ['INC-CSS'], cards: ['INC-CARD', 'PART-CARD'], js: ['INC-JS'],
  });
  assert.deepEqual(pageParts(['_nopage'], readOptional), { css: [], cards: [], js: [] });
  // the default reader skips missing files instead of throwing
  assert.deepEqual(pageParts(['_does_not_exist_']), { css: [], cards: [], js: [] });
  assert.ok(pageParts(['incidents']).cards[0].includes('id="incidents"'));
});

test('a credential given as { name, id } binds to that n8n credential', () => {
  const config = { ...exampleConfig, credentials: { ...exampleConfig.credentials, jira: { name: 'Jira', id: 'abc123' } } };
  const jira = buildWorkflow(config).nodes.filter((n) => n.credentials?.jiraSoftwareCloudApi).map((n) => n.credentials.jiraSoftwareCloudApi);
  assert.ok(jira.length > 0);
  for (const c of jira) assert.deepEqual(c, { id: 'abc123', name: 'Jira' });
});

const onlyPanels = (panels) => {
  const config = { ...exampleConfig, page: { ...exampleConfig.page, panels } };
  for (const key of ['prs', 'crashlytics', 'incidents', 'googleplay']) if (!panels.includes(key)) delete config[key];
  return config;
};
const next = (wf, name) => wf.connections[name]?.main[0].map((c) => c.node) ?? [];
const PLAY_NODES = ['Play config', 'Open Play edit', 'Get Play tracks', 'Close Play edit', 'Play snapshot', 'Store Play'];

test('all panels: triggers → PRs → Crashlytics → Incidents → Google Play → Load snapshots → Collect snapshots', () => {
  const wf = buildWorkflow(exampleConfig);
  assert.deepEqual(next(wf, 'Every hour'), ['Config']);
  assert.deepEqual(next(wf, 'Refresh webhook'), ['Config']);
  assert.deepEqual(next(wf, 'Save snapshot'), ['Store PRs']);
  assert.deepEqual(next(wf, 'Store PRs'), ['Crashlytics config']);
  assert.deepEqual(next(wf, 'Crashlytics snapshot'), ['Store Crashlytics']);
  assert.deepEqual(next(wf, 'Store Crashlytics'), ['Get incident queue']);
  assert.deepEqual(next(wf, 'Incidents snapshot'), ['Store incidents']);
  assert.deepEqual(next(wf, 'Store incidents'), ['Play config']);
  assert.deepEqual(next(wf, 'Play config'), ['Open Play edit']);
  assert.deepEqual(next(wf, 'Open Play edit'), ['Get Play tracks']);
  assert.deepEqual(next(wf, 'Get Play tracks'), ['Close Play edit']);
  assert.deepEqual(next(wf, 'Close Play edit'), ['Play snapshot']);
  assert.deepEqual(next(wf, 'Play snapshot'), ['Store Play']);
  assert.deepEqual(next(wf, 'Store Play'), ['Load snapshots']);
  assert.deepEqual(next(wf, 'Load snapshots'), ['Collect snapshots']);
  assert.deepEqual(next(wf, 'Dashboard page'), ['Load page data']);
  assert.deepEqual(next(wf, 'Load page data'), ['Render page']);
});

test('without googleplay: Store incidents → Load snapshots', () => {
  const wf = buildWorkflow(onlyPanels(['prs', 'crashlytics', 'incidents']));
  assert.deepEqual(next(wf, 'Store Crashlytics'), ['Get incident queue']);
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
  assert.ok(byName['Store Play'].parameters.query.includes("VALUES ('play',"));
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

test('the page has no Play card', () => {
  const page = buildPage(exampleConfig);
  assert.ok(exampleConfig.page.panels.includes('googleplay'), 'the example config enables googleplay');
  assert.ok(!page.includes('id="googleplay"'));
  assert.ok(page.includes('id="incidents"'));
});

test('a panel that is not in page.panels has no nodes, credentials or config', () => {
  const wf = buildWorkflow(onlyPanels(['incidents']));
  const names = new Set(wf.nodes.map((n) => n.name));
  assert.ok(!names.has('Config') && !names.has('Action webhook') && !names.has('Crashlytics config'));
  assert.deepEqual(next(wf, 'Every hour'), ['Get incident queue']);
  assert.deepEqual(next(wf, 'Store incidents'), ['Load snapshots']);
  assert.ok(!names.has('Store PRs') && !names.has('Store Crashlytics'));
  for (const [src, outs] of Object.entries(wf.connections)) {
    assert.ok(names.has(src), `connection from removed node ${src}`);
    for (const c of outs.main.flat()) assert.ok(names.has(c.node), `connection to removed node ${c.node}`);
  }
  for (const g of wf.nodeGroups ?? []) for (const n of g.nodeNames) assert.ok(names.has(n), `group keeps removed node ${n}`);
  const types = new Set(wf.nodes.flatMap((n) => Object.keys(n.credentials ?? {})));
  assert.deepEqual([...types].sort(), ['jiraSoftwareCloudApi', 'postgres']);
  assert.ok(!buildPage(onlyPanels(['incidents'])).includes('id="prs"'));
});

test('no panels: the triggers go straight to Collect snapshots', () => {
  const wf = buildWorkflow(onlyPanels([]));
  assert.deepEqual(next(wf, 'Every hour'), ['Load snapshots']);
  assert.deepEqual(next(wf, 'Load snapshots'), ['Collect snapshots']);
});

test('an unknown panel name fails the build', () => {
  assert.throws(() => buildWorkflow(onlyPanels(['nope'])), /unknown panel "nope"/);
});

test('collect: merges the saved panel rows; newest generatedAt wins', () => {
  const input = [
    { panel: 'prs', data: { generatedAt: '2026-01-01T00:00:00Z', repos: [1] }, generated_at: '2026-01-01T00:00:00Z' },
    { panel: 'incidents', data: { generatedAt: '2026-01-02T00:00:00Z' }, generated_at: '2026-01-02T00:00:00Z' },
  ];
  const { output } = runAll('page/collect.js', { input });
  assert.deepEqual(output[0], { generatedAt: '2026-01-02T00:00:00Z', repos: [1], crash: null, incidents: input[1].data });
  const crashOnly = runAll('page/collect.js', { input: [{ panel: 'crash', data: { generatedAt: 't' } }] });
  assert.deepEqual(crashOnly.output[0].repos, [], 'no PR panel');
  assert.deepEqual(crashOnly.staticData, {}, 'static data is not used');
});

test('collect: a failed load (error item without panel) gives empty data', () => {
  const { output } = runAll('page/collect.js', { input: [{ error: { message: 'connection refused' } }] });
  assert.deepEqual({ ...output[0], generatedAt: undefined }, { generatedAt: undefined, repos: [], crash: null, incidents: null });
});

test('render page: injects the saved rows; a failed load gives null data', () => {
  const code = buildWorkflow(exampleConfig).nodes.find((n) => n.name === 'Render page').parameters.jsCode;
  const render = (input) => {
    const items = input.map((json) => ({ json }));
    const out = vm.runInNewContext(`(function(){\n${code}\n})()`, { $input: { all: () => items }, $getWorkflowStaticData: () => ({}) });
    return /let DATA = (.*?);\n/.exec(out[0].json.html)[1];
  };
  const rows = [{ panel: 'prs', data: { generatedAt: '2026-01-01T00:00:00Z', repos: [] } }, { panel: 'crash', data: { generatedAt: '2026-01-03T00:00:00Z', apps: [] } }];
  const data = JSON.parse(render(rows));
  assert.equal(data.generatedAt, '2026-01-03T00:00:00Z');
  assert.deepEqual(data.crash, rows[1].data);
  assert.equal(render([{ error: { message: 'down' } }]), 'null');
  assert.equal(render([]), 'null');
});

test('Postgres queries: schema first, one parameter, no data in SQL text', () => {
  const wf = buildWorkflow(exampleConfig);
  const schema = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8').trim();
  assert.ok(!JSON.stringify(wf).includes('__SCHEMA__'));
  const pg = wf.nodes.filter((n) => n.type === 'n8n-nodes-base.postgres');
  assert.deepEqual(pg.map((n) => n.name).sort(), ['Load page data', 'Load snapshots', 'Store Crashlytics', 'Store PRs', 'Store Play', 'Store incidents']);
  for (const n of pg) {
    const q = n.parameters.query;
    assert.ok(q.startsWith(schema), `${n.name} starts with the schema`);
    assert.ok(!q.includes('{{'), `${n.name} has no expression in the SQL`);
    assert.equal(n.onError, 'continueRegularOutput');
    assert.equal(n.alwaysOutputData, true);
    if (n.name.startsWith('Store')) {
      assert.ok(/\$1/.test(q.slice(schema.length)), `${n.name} uses $1`);
      assert.ok(!/\$[2-9]/.test(q), `${n.name} uses only $1`);
      assert.equal(n.parameters.options.queryReplacement, '={{ [JSON.stringify($json)] }}');
    }
  }
});

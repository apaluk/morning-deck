// The widget model: the kinds, the migration of a config from before the widgets, the union of the selections.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_TAB, INTEGRATIONS, KINDS, catalog, defaultSettings, limitsOf, migrate, newTabId, newWidgetId, prepare, seedWidgets, tabNameProblem, tabsOf, unionConfig, widgetProblems, widgetsOf } from '../scripts/widgets.mjs';
import { enabledPanels, publicConfig } from '../scripts/sync/runner.mjs';
import { ROOT, exampleConfig } from './harness.mjs';

const legacy = () => JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', 'legacy-config.json'), 'utf8'));

test('the kinds come from panel.json: each kind has an integration, a name and the limits of its widget', () => {
  assert.deepEqual(Object.keys(KINDS).sort(), ['crash', 'gh-actions', 'gh-prs', 'hc-queries', 'hc-slos', 'incidents', 'pipelines', 'play', 'prs', 'sprint']);
  for (const k of Object.values(KINDS)) {
    assert.ok(INTEGRATIONS[k.integration], `${k.kind}: the integration exists`);
    assert.ok(k.name && k.description && k.tool && k.badge?.text, `${k.kind}: the picker texts`);
    for (const l of k.limits) assert.ok(l.label && l.help && typeof l.default === 'number', `${k.kind}.${l.key}`);
  }
  assert.deepEqual(Object.keys(defaultSettings('pipelines').limits), ['failWarn', 'failBad']);
  assert.deepEqual(defaultSettings('crash'), { scope: 'all', apps: [], limits: { crashFreeMin: 90, anrMax: 1, days: 7 } });
  assert.deepEqual(defaultSettings('hc-slos'), { limits: {} });
});

test('migration: a config with page.panels becomes one widget for each card that is on, in the order of the old board', () => {
  const m = migrate(legacy());
  assert.deepEqual(m.page.widgets.map((w) => [w.id, w.kind]), [
    ['crash-all', 'crash'], ['crash-release', 'crash'], ['prs', 'prs'], ['pipelines', 'pipelines'], ['incidents', 'incidents'],
    ['play', 'play'], ['sprint', 'sprint'], ['hc-slos', 'hc-slos'], ['hc-queries', 'hc-queries'],
  ]);
  // the saved layout keys of the old board (prs, crash-all, crash-release, pipelines, …) are the ids of the widgets
  const keys = ['prs', 'crash-all', 'crash-release', 'pipelines', 'incidents', 'play', 'sprint', 'hc-slos', 'hc-queries'];
  assert.deepEqual(keys.filter((k) => !m.page.widgets.some((w) => w.id === k)), [], 'every old layout key is a widget id');
  const by = (id) => m.page.widgets.find((w) => w.id === id);
  assert.equal(by('crash-all').settings.scope, 'all');
  assert.equal(by('crash-release').settings.scope, 'release');
  assert.equal(by('prs').settings.repos.length, 2);
  assert.equal(by('hc-queries').settings.queries.length, 1);
  assert.deepEqual(by('hc-slos').settings, { limits: {} });
});

test('migration: the limits of today go into each widget, and leave the integration config', () => {
  const old = legacy();
  Object.assign(old.pipelines, { failWarn: 0.2, failBad: 0.4 });
  Object.assign(old.crashlytics, { days: 30, crashFreeMin: 95, anrMax: 0.5 });
  old.googleplay.stalledDays = 6;
  const m = migrate(old);
  const by = (id) => m.page.widgets.find((w) => w.id === id);
  assert.deepEqual(by('pipelines').settings.limits, { failWarn: 0.2, failBad: 0.4 });
  for (const id of ['crash-all', 'crash-release']) assert.deepEqual(by(id).settings.limits, { crashFreeMin: 95, anrMax: 0.5, days: 30 }, 'each crash widget gets the limits');
  assert.deepEqual(by('play').settings.limits, { stalledDays: 6 });
  assert.deepEqual([m.pipelines.failWarn, m.pipelines.failBad, m.googleplay.stalledDays, m.crashlytics.crashFreeMin, m.crashlytics.anrMax], [undefined, undefined, undefined, undefined, undefined]);
  // the union writes days again: the longest days of the Crashlytics widgets
  assert.equal(prepare(old).crashlytics.days, 30);
});

test('migration: a single queue and a single board become lists; only the cards that were on become widgets', () => {
  const m = migrate(legacy());
  assert.deepEqual(m.incidents.queues, [{ serviceDesk: 'SD', queueId: 1 }]);
  assert.equal(m.incidents.serviceDesk, undefined);
  assert.deepEqual(m.sprint.boards.map((b) => [b.project, b.jql]), [['PROJ', 'project = PROJ AND sprint in openSprints() ORDER BY Rank']]);
  assert.equal(m.sprint.project, undefined);
  const few = legacy();
  few.page.panels = ['prs', 'pipelines'];
  assert.deepEqual(migrate(few).page.widgets.map((w) => w.id), ['prs', 'pipelines']);
  assert.deepEqual(prepare(few).page.panels, ['prs', 'pipelines']);
  assert.deepEqual(migrate({ page: { panels: [] } }).page.widgets, []);
});

test('migration: a config with widgets stays as it is, and the input is never changed', () => {
  const old = legacy();
  const before = JSON.stringify(old);
  const m = migrate(old);
  assert.equal(JSON.stringify(old), before, 'the input is the same');
  assert.equal(migrate(m), m, 'a migrated config is returned as it is');
  assert.deepEqual(prepare(m), prepare(prepare(m)), 'prepare is idempotent');
  assert.deepEqual(widgetsOf(old), m.page.widgets);
  assert.deepEqual(widgetsOf(null), []);
});

test('config.example.json is the migration of the old example, and prepare() changes nothing in it', () => {
  // GitHub is newer than the widgets: the old example has none
  const withoutGithub = prepare(exampleConfig);
  delete withoutGithub.github;
  delete withoutGithub.credentials.github;
  withoutGithub.page.widgets = withoutGithub.page.widgets.filter((w) => !w.kind.startsWith('gh-'));
  withoutGithub.page.panels = withoutGithub.page.panels.filter((p) => p !== 'github');
  assert.deepEqual(prepare(legacy()), withoutGithub, 'old and new example: the same');
  assert.deepEqual(prepare(exampleConfig), exampleConfig, 'the example is in the form that the setup service saves');
  for (const w of exampleConfig.page.widgets) assert.deepEqual(widgetProblems(w), [], w.id);
});

test('the union: the lists of an integration are the selections of its widgets, each thing one time; panels follow the widgets', () => {
  const config = prepare(exampleConfig);
  const a = { org: 'o', project: 'p', definitionId: 1, label: 'A' };
  const b = { org: 'o', project: 'p', definitionId: 2, label: 'B' };
  const c = { org: 'o', project: 'p', definitionId: 3, label: 'C' };
  config.page.widgets = [
    { id: 'w1', kind: 'pipelines', settings: { definitions: [a, b], limits: { failWarn: 0.1, failBad: 0.2 } } },
    { id: 'w2', kind: 'pipelines', settings: { definitions: [b, c], limits: { failWarn: 0.3, failBad: 0.5 } } },
    { id: 'w3', kind: 'crash', settings: { scope: 'release', apps: [], limits: { crashFreeMin: 90, anrMax: 1, days: 30 } } },
    { id: 'w4', kind: 'crash', settings: { scope: 'all', apps: [], limits: { crashFreeMin: 90, anrMax: 1, days: 90 } } },
  ];
  const u = unionConfig(config);
  assert.deepEqual(u.pipelines.definitions.map((d) => d.definitionId), [1, 2, 3], 'pipeline 2 is in 2 widgets and fetched one time');
  assert.equal(u.crashlytics.days, 90, 'Crashlytics fetches the longest days');
  assert.deepEqual(u.page.panels, ['crashlytics', 'pipelines'], 'an integration without a widget is off');
  assert.equal(config.pipelines.definitions.length, 1, 'the input is unchanged');
  // the limits stay in the widgets: not in the integration config
  assert.equal(u.pipelines.failWarn, undefined);
  assert.deepEqual(u.page.widgets[1].settings.limits, { failWarn: 0.3, failBad: 0.5 });
});

test('deleting the last widget of a kind turns its integration off: the sync skips it', () => {
  const names = (config) => enabledPanels(prepare(config));
  assert.ok(names(exampleConfig).includes('pipelines'));
  const without = structuredClone(exampleConfig);
  without.page.widgets = without.page.widgets.filter((w) => w.kind !== 'pipelines');
  assert.ok(!names(without).includes('pipelines'), 'no Pipelines sync');
  assert.ok(names(without).includes('prs'), 'the other integrations stay');
  // another widget of the same integration keeps it on (Honeycomb has 2 kinds)
  const oneHc = structuredClone(exampleConfig);
  oneHc.page.widgets = oneHc.page.widgets.filter((w) => w.id !== 'hc-slos');
  assert.ok(names(oneHc).includes('honeycomb'));
});

test('ids: a new widget gets a short random key; seedWidgets adds the first widgets of an integration', () => {
  const ids = new Set(Array.from({ length: 50 }, newWidgetId));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, /^w[0-9a-f]{8}$/);
  const seeded = seedWidgets({ page: { widgets: [] }, crashlytics: structuredClone(exampleConfig.crashlytics) }, 'crashlytics');
  assert.deepEqual(seeded.page.widgets.map((w) => [w.id, w.settings.scope, w.settings.apps.length]), [['crash-all', 'all', 1], ['crash-release', 'release', 1]]);
  assert.equal(seedWidgets(seeded, 'crashlytics').page.widgets.length, 2, 'nothing to add the second time');
});

test('the catalog counts the widgets of each kind', () => {
  const list = catalog(exampleConfig.page.widgets);
  assert.equal(list.find((k) => k.kind === 'crash').onBoard, 2);
  assert.equal(list.find((k) => k.kind === 'pipelines').onBoard, 1);
  assert.deepEqual(catalog([]).map((k) => k.onBoard), Array(10).fill(0));
});

test('check: the problems of a widget are texts for the user', () => {
  const ok = structuredClone(exampleConfig.page.widgets.find((w) => w.id === 'pipelines'));
  assert.deepEqual(widgetProblems(ok), []);
  assert.deepEqual(widgetProblems({ kind: 'nope' }), ['Unknown widget kind "nope".']);
  assert.match(widgetProblems({ ...ok, settings: { ...ok.settings, definitions: [] } })[0], /^Choose at least one of the pipelines\./);
  assert.match(widgetProblems({ ...ok, settings: { ...ok.settings, limits: { failWarn: 5, failBad: 0.2 } } })[0], /Failure rate: amber from: type a number from 0 to 100/);
  assert.match(widgetProblems({ ...ok, title: 'x'.repeat(81) })[0], /Title/);
  const inc = structuredClone(exampleConfig.page.widgets.find((w) => w.kind === 'incidents'));
  inc.settings.queues.push({ serviceDesk: 'X', queueId: 2 });
  assert.match(widgetProblems(inc)[0], /Choose one of the queue/, 'Incidents and Sprint show one queue or board');
  const rows = structuredClone(ok);
  delete rows.settings.definitions[0].definitionId;
  assert.match(widgetProblems(rows)[0], /Pipeline ID: an answer is necessary/);
  assert.equal(limitsOf('pipelines', { limits: { failWarn: 0.3, failBad: 0.1 } }).failBad, 0.3, 'the alert is never below the warning');
});

test('tabs: a config without tabs gets one tab and every widget is in it; a widget of an unknown tab goes to the first tab', () => {
  for (const old of [legacy(), { page: { widgets: [{ id: 'a', kind: 'prs', settings: {} }] } }]) {
    const m = migrate(old);
    assert.deepEqual(m.page.tabs, [DEFAULT_TAB]);
    assert.ok(m.page.widgets.every((w) => w.tab === 'main'));
    assert.equal(old.page.tabs, undefined, 'the input is unchanged');
  }
  const config = { page: { tabs: [{ id: 't1', name: 'One' }, { id: 't2', name: 'Two' }], widgets: [{ id: 'a', kind: 'prs', tab: 't2' }, { id: 'b', kind: 'prs', tab: 'gone' }, { id: 'c', kind: 'prs' }] } };
  assert.deepEqual(migrate(config).page.widgets.map((w) => [w.id, w.tab]), [['a', 't2'], ['b', 't1'], ['c', 't1']]);
  assert.equal(migrate(exampleConfig), exampleConfig, 'a config that is in order is returned as it is');
  assert.deepEqual(widgetsOf(config).map((w) => w.tab), ['t2', 't1', 't1']);
  assert.deepEqual(tabsOf(null), [DEFAULT_TAB]);
  assert.deepEqual(tabsOf(config).map((t) => t.id), ['t1', 't2']);
  assert.deepEqual(prepare(config).page.tabs, config.page.tabs, 'the union keeps the tabs');
});

test('tabs: the name is trimmed, 1 to 40 characters and unique without regard to case; ids are t and 8 hex digits', () => {
  const tabs = [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }];
  assert.equal(tabNameProblem('  Gamma ', tabs), null);
  assert.match(tabNameProblem('   ', tabs), /type a name/);
  assert.match(tabNameProblem(undefined, tabs), /type a name/);
  assert.match(tabNameProblem('x'.repeat(41), tabs), /up to 40/);
  assert.equal(tabNameProblem('x'.repeat(40), tabs), null);
  assert.match(tabNameProblem(' alpha ', tabs), /another tab/);
  assert.equal(tabNameProblem('ALPHA', tabs, 'a'), null, 'a tab may keep its own name, also with another case');
  assert.match(tabNameProblem('beta', tabs, 'a'), /another tab/);
  const ids = new Set(Array.from({ length: 50 }, newTabId));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, /^t[0-9a-f]{8}$/);
});

test('tabs: the sync does not know them', () => {
  const two = structuredClone(exampleConfig);
  two.page.tabs.push({ id: 't2', name: 'Other' });
  two.page.widgets[0].tab = 't2';
  const synced = (config) => JSON.stringify(publicConfig(prepare(config)));
  assert.equal(synced(two), synced(exampleConfig), 'the same config of the sync with 1 or 2 tabs');
  assert.ok(!synced(two).includes('"tabs"'));
});

test('migrate: the section n8n of a config from before the sync service becomes `schedule`', () => {
  const old = { ...structuredClone(exampleConfig), n8n: { workflowName: 'Morning Deck', webhookPath: 'morning-deck', schedule: '*/15 * * * *' } };
  delete old.schedule;
  old.credentials.postgres = 'Morning Deck DB';
  const out = migrate(old);
  assert.equal(out.schedule, '*/15 * * * *');
  assert.equal(out.n8n, undefined);
  assert.equal(out.credentials.postgres, undefined);
  assert.equal(old.n8n.schedule, '*/15 * * * *', 'the input is unchanged');
});

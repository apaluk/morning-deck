// The widget model: the kinds, the migration of a config from before the widgets, the union of the selections.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { INTEGRATIONS, KINDS, catalog, defaultSettings, limitsOf, migrate, newWidgetId, prepare, seedWidgets, unionConfig, widgetProblems, widgetsOf } from '../scripts/widgets.mjs';
import { buildWorkflow } from '../scripts/build.mjs';
import { ROOT, exampleConfig } from './harness.mjs';

const legacy = () => JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', 'legacy-config.json'), 'utf8'));

test('the kinds come from panel.json: each kind has an integration, a name and the limits of its widget', () => {
  assert.deepEqual(Object.keys(KINDS).sort(), ['crash', 'hc-queries', 'hc-slos', 'incidents', 'pipelines', 'play', 'prs', 'sprint']);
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
  assert.deepEqual(prepare(legacy()), prepare(exampleConfig), 'old and new example: the same');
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

test('deleting the last widget of a kind turns its integration off: its nodes leave the workflow', () => {
  const names = (config) => buildWorkflow(config).nodes.map((n) => n.name);
  assert.ok(names(exampleConfig).includes('Get pipeline runs'));
  const without = structuredClone(exampleConfig);
  without.page.widgets = without.page.widgets.filter((w) => w.kind !== 'pipelines');
  assert.deepEqual(prepare(without).page.panels.includes('pipelines'), false);
  assert.ok(!names(without).includes('Get pipeline runs'), 'no Pipelines nodes');
  assert.ok(names(without).includes('Config'), 'the other integrations stay');
  // another widget of the same integration keeps it on (Honeycomb has 2 kinds)
  const oneHc = structuredClone(exampleConfig);
  oneHc.page.widgets = oneHc.page.widgets.filter((w) => w.id !== 'hc-slos');
  assert.ok(names(oneHc).includes('Honeycomb calls'));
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
  assert.deepEqual(catalog([]).map((k) => k.onBoard), Array(8).fill(0));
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

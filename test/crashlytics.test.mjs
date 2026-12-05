import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAll, exampleConfig } from './harness.mjs';

const NOW = Date.UTC(2026, 0, 8);

test('crash config: summary, ANR and version requests per app, with the time window', () => {
  const { output } = runAll('panels/crashlytics/crash-config.js', { now: NOW });
  assert.deepEqual(output.map((r) => r.key), ['summary', 'anr', 'versions', 'versionsAnr']);
  const app = exampleConfig.crashlytics.apps[0];
  assert.ok(output[0].url.startsWith(`https://firebasecrashlytics.googleapis.com/v1alpha/projects/${app.projectNumber}/apps/${app.appId}/reports/appSummary?`));
  assert.match(output[0].url, /filter\.interval\.start_time=2026-01-01T00%3A00%3A00\.000Z/);
  assert.match(output[0].url, /filter\.issue\.error_types=FATAL/);
});

test('latest release issues: top and new crashes filtered to the newest version', () => {
  const reqs = runAll('panels/crashlytics/crash-config.js', { now: NOW }).output;
  const responses = reqs.map((r) => (r.key === 'versions' ? { groups: [{ version: { displayName: '2.0.0 (200)' } }, { version: { displayName: '1.9.0 (190)' } }] } : { groups: [] }));
  const { output } = runAll('panels/crashlytics/latest-issues.js', { input: responses, nodes: { 'Crashlytics config': reqs } });
  assert.deepEqual(output.map((r) => r.key), ['top', 'new', 'topAll']);
  assert.doesNotMatch(output[2].url, /filter\.version/, 'topAll is for all versions');
  assert.equal(output[0].issuesVersion, '2.0.0 (200)');
  assert.match(output[0].url, /reports\/topIssues\?.*filter\.version\.display_names=2\.0\.0%20\(200\)/);
  assert.match(output[1].url, /filter\.issue\.signals=SIGNAL_FRESH/);
});

test('crash snapshot: rates, latest release and issue lists', () => {
  const reqs = runAll('panels/crashlytics/crash-config.js', { now: NOW }).output;
  const metric = (m) => ({ groups: [{ metrics: [m] }] });
  const first = {
    summary: metric({ crashFreeUsersPercentage: 98.5, crashFreeSessionsPercentage: 99.7, totalUsersCount: '1000', totalSessionsCount: '5000' }),
    anr: metric({ impactedUsersCount: '15', totalUsersCount: '1000' }),
    versions: { groups: [
      { version: { displayName: '2.0.0 (200)', displayVersion: '2.0.0', buildVersion: '200' }, metrics: [{ crashFreeUsersPercentage: 99.9, crashFreeSessionsPercentage: 99.95, totalUsersCount: '200' }] },
    ] },
    versionsAnr: { groups: [{ version: { displayName: '2.0.0 (200)' }, metrics: [{ impactedUsersCount: '1' }] }] },
  };
  const latest = runAll('panels/crashlytics/latest-issues.js', { input: reqs.map((r) => first[r.key]), nodes: { 'Crashlytics config': reqs } }).output;
  const issue = { issue: { id: 'abc', title: 'Crash in Foo', subtitle: 'NullPointerException', uri: 'https://console/abc' }, metrics: [{ impactedUsersCount: '3', eventsCount: '4' }] };
  const { output, staticData } = runAll('panels/crashlytics/crash-snapshot.js', {
    input: [{ groups: [issue] }, { groups: [] }],
    nodes: {
      'Crashlytics config': reqs, 'Latest release issues': latest,
      'Get Crashlytics report': reqs.map((r) => first[r.key]),
    },
  });
  const a = output[0].apps[0];
  assert.equal(a.crashFreeUsers, 98.5);
  assert.equal(a.crashRate, 1.5);
  assert.equal(a.anrRate, 1.5);
  assert.deepEqual(a.latest, { version: '2.0.0', build: '200', users: 200, crashFreeUsers: 99.9, crashFreeSessions: 99.95, anrUsers: 1, anrRate: 0.5 });
  assert.equal(a.issuesVersion, '2.0.0 (200)');
  assert.deepEqual(a.top, [{ id: 'abc', title: 'Crash in Foo', subtitle: 'NullPointerException', users: 3, events: 4, url: 'https://console/abc' }]);
  assert.deepEqual(a.fresh, []);
  assert.deepEqual(staticData, {});
  assert.equal(a.appId, exampleConfig.crashlytics.apps[0].appId);
});

test('crash snapshot: request errors are listed, not thrown', () => {
  const reqs = runAll('panels/crashlytics/crash-config.js', { now: NOW }).output;
  const failing = reqs.map(() => ({ error: { message: 'Credentials not found' } }));
  const latest = runAll('panels/crashlytics/latest-issues.js', { input: failing, nodes: { 'Crashlytics config': reqs } }).output;
  const { output } = runAll('panels/crashlytics/crash-snapshot.js', {
    input: latest.map(() => ({ error: { message: 'Credentials not found' } })),
    nodes: { 'Crashlytics config': reqs, 'Latest release issues': latest, 'Get Crashlytics report': failing },
  });
  const a = output[0].apps[0];
  assert.equal(a.errors.length, 6);
  assert.equal(a.crashFreeUsers, undefined);
  assert.equal(a.latest, null);
});

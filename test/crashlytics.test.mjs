import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAll, exampleConfig } from './harness.mjs';

const NOW = Date.UTC(2026, 0, 8);

const DAY = 86400000;
const KEYS = ['summary', 'anr', 'versions', 'versionsAnr', 'historyHour', 'historyDay', 'historyHourAnr', 'historyDayAnr', 'total24h', 'total30d', 'total24hAnr', 'total30dAnr'];
const RELEASE_KEYS = ['releaseHour', 'releaseDay', 'releaseHourAnr', 'releaseDayAnr', 'releaseTotal24h', 'releaseTotal30d', 'releaseTotal24hAnr', 'releaseTotal30dAnr'];

test('crash config: summary, ANR, version and history requests per app, with the time windows', () => {
  const { output } = runAll('integrations/crashlytics/crash-config.js', { now: NOW });
  assert.deepEqual(output.map((r) => r.key), KEYS);
  const app = exampleConfig.crashlytics.apps[0];
  assert.ok(output[0].url.startsWith(`https://firebasecrashlytics.googleapis.com/v1alpha/projects/${app.projectNumber}/apps/${app.appId}/reports/appSummary?`));
  assert.match(output[0].url, /filter\.interval\.start_time=2026-01-01T00%3A00%3A00\.000Z/);
  assert.match(output[0].url, /filter\.issue\.error_types=FATAL/);
  assert.doesNotMatch(output[0].url, /granularity/);
  // history: hourly for 7 days, daily for 90 days (the API limit), FATAL and ANR
  const url = (key) => output.find((r) => r.key === key).url;
  const start = (days) => encodeURIComponent(new Date(NOW - days * DAY).toISOString());
  for (const key of ['historyHour', 'historyHourAnr']) {
    assert.match(url(key), /reports\/appSummary\?/);
    assert.ok(url(key).includes(`filter.interval.start_time=${start(7)}`), key);
    assert.match(url(key), /granularity=TIME_GRANULARITY_HOUR/);
  }
  for (const key of ['historyDay', 'historyDayAnr']) {
    assert.ok(url(key).includes(`filter.interval.start_time=${start(90)}`), key);
    assert.match(url(key), /granularity=TIME_GRANULARITY_DAY/);
  }
  assert.match(url('historyHour'), /filter\.issue\.error_types=FATAL/);
  assert.match(url('historyDayAnr'), /filter\.issue\.error_types=ANR/);
  // totals of 24 h and 30 d for the card numbers: no granularity (one summary)
  for (const [key, days] of [['total24h', 1], ['total30d', 30], ['total24hAnr', 1], ['total30dAnr', 30]]) {
    assert.ok(url(key).includes(`filter.interval.start_time=${start(days)}`), key);
    assert.doesNotMatch(url(key), /granularity/, key);
  }
  assert.match(url('total30dAnr'), /filter\.issue\.error_types=ANR/);
});

test('crash config: no ANR requests for an app without ANR tracking', () => {
  const config = structuredClone(exampleConfig);
  config.crashlytics.apps[0].anr = false;
  const { output } = runAll('integrations/crashlytics/crash-config.js', { now: NOW, config });
  assert.deepEqual(output.map((r) => r.key), ['summary', 'versions', 'historyHour', 'historyDay', 'total24h', 'total30d']);
});

test('latest release issues: top and new crashes and the history, filtered to the newest version', () => {
  const reqs = runAll('integrations/crashlytics/crash-config.js', { now: NOW }).output;
  const responses = reqs.map((r) => (r.key === 'versions' ? { groups: [{ version: { displayName: '2.0.0 (200)' } }, { version: { displayName: '1.9.0 (190)' } }] } : { groups: [] }));
  const { output } = runAll('integrations/crashlytics/latest-issues.js', { input: responses, nodes: { 'Crashlytics config': reqs } });
  assert.deepEqual(output.map((r) => r.key), ['top', 'new', 'topAll', ...RELEASE_KEYS]);
  assert.doesNotMatch(output[2].url, /filter\.version/, 'topAll is for all versions');
  assert.equal(output[0].issuesVersion, '2.0.0 (200)');
  assert.match(output[0].url, /reports\/topIssues\?.*filter\.version\.display_names=2\.0\.0%20\(200\)/);
  assert.match(output[1].url, /filter\.issue\.signals=SIGNAL_FRESH/);
  // the release history: the same windows and granularity as the history of all versions, plus the version filter
  const url = (key) => output.find((r) => r.key === key).url;
  for (const [key, from] of [['releaseHour', 'historyHour'], ['releaseDay', 'historyDay'], ['releaseHourAnr', 'historyHourAnr'], ['releaseDayAnr', 'historyDayAnr'],
    ['releaseTotal24h', 'total24h'], ['releaseTotal30d', 'total30d'], ['releaseTotal24hAnr', 'total24hAnr'], ['releaseTotal30dAnr', 'total30dAnr']]) {
    assert.equal(url(key), reqs.find((r) => r.key === from).url + '&filter.version.display_names=2.0.0%20(200)', key);
  }
  assert.match(url('releaseDay'), /reports\/appSummary\?.*granularity=TIME_GRANULARITY_DAY/);
});

test('latest release issues: no release history without a known version', () => {
  const reqs = runAll('integrations/crashlytics/crash-config.js', { now: NOW }).output;
  const { output } = runAll('integrations/crashlytics/latest-issues.js', { input: reqs.map(() => ({ groups: [] })), nodes: { 'Crashlytics config': reqs } });
  assert.deepEqual(output.map((r) => r.key), ['top', 'new']);
});

// ---- Snapshot ---------------------------------------------------------------------------------------------------
const EMPTY = { groups: [] };
const issue = { issue: { id: 'abc', title: 'Crash in Foo', subtitle: 'NullPointerException', uri: 'https://console/abc' }, metrics: [{ impactedUsersCount: '3', eventsCount: '4' }] };
const metric = (m) => ({ groups: [{ metrics: [m] }] });
const BASE = {
  summary: metric({ crashFreeUsersPercentage: 98.5, crashFreeSessionsPercentage: 99.7, totalUsersCount: '1000', totalSessionsCount: '5000' }),
  anr: metric({ impactedUsersCount: '15', totalUsersCount: '1000' }),
  versions: { groups: [
    { version: { displayName: '2.0.0 (200)', displayVersion: '2.0.0', buildVersion: '200' }, metrics: [{ crashFreeUsersPercentage: 99.9, crashFreeSessionsPercentage: 99.95, totalUsersCount: '200' }] },
  ] },
  versionsAnr: { groups: [{ version: { displayName: '2.0.0 (200)' }, metrics: [{ impactedUsersCount: '1' }] }] },
  top: { groups: [issue] },
  new: EMPTY,
};
// The first fixture shape: every entry of groups[0].metrics[] has `startTime`
const HOUR = 3600000;
const at = (t) => new Date(NOW - t).toISOString();
const entry = (t, cf, users, sessions) => ({ startTime: at(t), crashFreeUsersPercentage: cf, crashFreeSessionsPercentage: 99.9, totalUsersCount: String(users), totalSessionsCount: String(sessions) });
const anrEntry = (t, impacted, total) => ({ startTime: at(t), impactedUsersCount: String(impacted), totalUsersCount: String(total) });
const series = (metrics) => ({ groups: [{ metrics }] });

// Runs config → latest issues → snapshot with the responses of BASE and `extra` (by key); returns the first app
function snapshot(extra = {}) {
  const responses = { ...BASE, ...extra };
  const reqs = runAll('integrations/crashlytics/crash-config.js', { now: NOW }).output;
  const answer = (r) => responses[r.key] ?? EMPTY;
  const latest = runAll('integrations/crashlytics/latest-issues.js', { input: reqs.map(answer), nodes: { 'Crashlytics config': reqs } }).output;
  const { output, staticData } = runAll('integrations/crashlytics/crash-snapshot.js', {
    input: latest.map(answer),
    nodes: { 'Crashlytics config': reqs, 'Latest release issues': latest, 'Get Crashlytics report': reqs.map(answer) },
  });
  assert.deepEqual(staticData, {});
  return output[0].apps[0];
}

test('crash snapshot: rates, latest release and issue lists', () => {
  const a = snapshot();
  assert.equal(a.crashFreeUsers, 98.5);
  assert.equal(a.crashRate, 1.5);
  assert.equal(a.anrRate, 1.5);
  const { history, totals, ...release } = a.latest;
  assert.deepEqual(totals, {});
  assert.deepEqual(release, { version: '2.0.0', build: '200', users: 200, crashFreeUsers: 99.9, crashFreeSessions: 99.95, anrUsers: 1, anrRate: 0.5 });
  assert.deepEqual(history, { hour: [], day: [], young: true });
  assert.deepEqual(a.history, { hour: [], day: [] });
  assert.equal(a.issuesVersion, '2.0.0 (200)');
  assert.deepEqual(a.top, [{ id: 'abc', title: 'Crash in Foo', subtitle: 'NullPointerException', users: 3, events: 4, url: 'https://console/abc' }]);
  assert.deepEqual(a.fresh, []);
  assert.equal(a.errors.length, 0);
  assert.equal(a.h, undefined, 'the working data is not saved');
  assert.equal(a.appId, exampleConfig.crashlytics.apps[0].appId);
});

test('crash snapshot: hourly and daily history for all versions and the release, ANR joined by time', () => {
  const a = snapshot({
    // all versions, hourly: the first point has no users (leading, dropped); the last has no ANR entry; entries come unsorted
    historyHour: series([entry(0, 98, 130, 900), entry(3 * HOUR, 0, 0, 0), entry(2 * HOUR, 99, 100, 700), entry(HOUR, 98.5, 120, 800)]),
    historyHourAnr: series([anrEntry(2 * HOUR, 2, 100), anrEntry(HOUR, 3, 120)]),
    historyDay: series([entry(2 * DAY, 99.1, 500, 4000), entry(DAY, 99.2, 510, 4100)]),
    historyDayAnr: series([anrEntry(DAY, 51, 510)]),
    // the release: 3 daily points, so it is young
    releaseHour: series([entry(2 * HOUR, 99.9, 50, 300), entry(HOUR, 99.8, 60, 330)]),
    releaseDay: series([entry(2 * DAY, 99.9, 40, 250), entry(DAY, 99.9, 50, 300), entry(0, 99.8, 60, 330)]),
    releaseHourAnr: series([anrEntry(HOUR, 1, 60)]),
  });
  assert.deepEqual(a.history.hour, [
    { t: at(2 * HOUR), crashFreeUsers: 99, crashFreeSessions: 99.9, users: 100, sessions: 700, anrRate: 2 },
    { t: at(HOUR), crashFreeUsers: 98.5, crashFreeSessions: 99.9, users: 120, sessions: 800, anrRate: 2.5 },
    { t: at(0), crashFreeUsers: 98, crashFreeSessions: 99.9, users: 130, sessions: 900, anrRate: null },
  ]);
  assert.deepEqual(a.history.day.map((p) => [p.t, p.users, p.anrRate]), [[at(2 * DAY), 500, null], [at(DAY), 510, 10]]);
  assert.equal(a.latest.history.young, true, 'fewer than 7 daily points');
  assert.deepEqual(a.latest.history.hour.map((p) => [p.users, p.anrRate]), [[50, null], [60, 1.67]]);
  assert.equal(a.latest.history.day.length, 3);
  assert.equal(a.errors.length, 0);
});

test('crash snapshot: a release with 7 daily points is not young', () => {
  const days = Array.from({ length: 7 }, (_, i) => entry(i * DAY, 99.5, 100 + i, 800));
  assert.equal(snapshot({ releaseDay: series(days) }).latest.history.young, false);
});

test('crash snapshot: the summary entry of the whole interval is skipped (the live API sends it first)', () => {
  // As the live API: the first entry spans the whole request window, then one entry per step; empty steps have no users
  const step = (t, len, ...rest) => ({ ...entry(t, ...rest), endTime: new Date(NOW - t + len).toISOString() });
  const empty = (t, len) => ({ startTime: at(t), endTime: new Date(NOW - t + len).toISOString(), impactedUsersCount: '0' });
  const a = snapshot({
    releaseHour: series([step(7 * DAY, 7 * DAY, 99.6, 1200, 3000), empty(2 * HOUR, HOUR), step(HOUR, HOUR, 99.9, 50, 300), step(0, HOUR, 100, 70, 90)]),
    releaseDay: series([step(90 * DAY, 90 * DAY, 99.6, 1200, 3000), empty(2 * DAY, DAY), step(DAY, DAY, 99.5, 600, 1200), step(0, DAY, 99.8, 800, 1500)]),
    historyDay: series([{ crashFreeUsersPercentage: 90, totalUsersCount: '5' }, step(0, 25 * HOUR, 99, 100, 700)]),
  });
  assert.deepEqual(a.latest.history.hour.map((p) => [p.t, p.users]), [[at(HOUR), 50], [at(0), 70]]);
  assert.deepEqual(a.latest.history.day.map((p) => [p.t, p.users]), [[at(DAY), 600], [at(0), 800]]);
  assert.equal(a.latest.history.young, true, 'the summary entry does not count as a day');
  assert.deepEqual(a.history.day.map((p) => p.users), [100], 'no start time: skipped; a 25-hour day (daylight saving) stays');
});

test('crash snapshot: totals of each range for the card numbers (24h and 30d requests, 7d and 90d history summaries)', () => {
  const window = (days, cf, users, sessions) => ({ startTime: at(days * DAY), endTime: at(0), crashFreeUsersPercentage: cf, crashFreeSessionsPercentage: 99.5, totalUsersCount: String(users), totalSessionsCount: String(sessions) });
  const anrWindow = (days, impacted, total) => ({ startTime: at(days * DAY), endTime: at(0), impactedUsersCount: String(impacted), totalUsersCount: String(total) });
  const a = snapshot({
    total24h: metric({ crashFreeUsersPercentage: 99.8, crashFreeSessionsPercentage: 99.9, totalUsersCount: '300', totalSessionsCount: '900' }),
    total24hAnr: metric({ impactedUsersCount: '3', totalUsersCount: '300' }),
    total30d: metric({ crashFreeUsersPercentage: 99.1, crashFreeSessionsPercentage: 99.4, totalUsersCount: '4000', totalSessionsCount: '30000' }),
    // the summary entry comes first, then the steps; the 7-day total has no ANR response (the request failed)
    historyHour: series([window(7, 99.3, 1500, 9000), entry(0, 98, 130, 900)]),
    historyDay: series([window(90, 99, 9000, 80000), entry(0, 99.2, 510, 4100)]),
    historyDayAnr: series([anrWindow(90, 90, 9000)]),
    releaseDay: series([window(90, 99.7, 800, 2000), entry(0, 99.8, 60, 330)]),
    releaseTotal30d: metric({ crashFreeUsersPercentage: 99.6, totalUsersCount: '700' }),
  });
  assert.deepEqual(a.totals, {
    '24h': { crashFreeUsers: 99.8, crashFreeSessions: 99.9, users: 300, sessions: 900, anrRate: 1 },
    '7d': { crashFreeUsers: 99.3, crashFreeSessions: 99.5, users: 1500, sessions: 9000, anrRate: null },
    '30d': { crashFreeUsers: 99.1, crashFreeSessions: 99.4, users: 4000, sessions: 30000, anrRate: null },
    '90d': { crashFreeUsers: 99, crashFreeSessions: 99.5, users: 9000, sessions: 80000, anrRate: 1 },
  });
  assert.deepEqual(Object.keys(a.latest.totals).sort(), ['30d', '90d']);
  assert.equal(a.latest.totals['90d'].users, 800, 'distinct users of the window, not a sum of the days');
  assert.deepEqual(a.history.day.map((p) => p.users), [510], 'the summary is not a point');
});

test('crash snapshot: a failed history request goes to the errors, the rest stays', () => {
  const a = snapshot({
    historyHour: series([entry(0, 98, 130, 900)]),
    historyDay: { error: { message: 'Quota exceeded' } },
    releaseHour: { error: { message: 'Not found' } },
  });
  assert.deepEqual(a.errors, ['historyDay: Quota exceeded', 'releaseHour: Not found']);
  assert.equal(a.history.hour.length, 1);
  assert.deepEqual(a.history.day, []);
  assert.deepEqual(a.latest.history, { hour: [], day: [], young: true });
  assert.equal(a.crashFreeUsers, 98.5);
});

test('crash snapshot: request errors are listed, not thrown', () => {
  const reqs = runAll('integrations/crashlytics/crash-config.js', { now: NOW }).output;
  const failing = reqs.map(() => ({ error: { message: 'Credentials not found' } }));
  const latest = runAll('integrations/crashlytics/latest-issues.js', { input: failing, nodes: { 'Crashlytics config': reqs } }).output;
  const { output } = runAll('integrations/crashlytics/crash-snapshot.js', {
    input: latest.map(() => ({ error: { message: 'Credentials not found' } })),
    nodes: { 'Crashlytics config': reqs, 'Latest release issues': latest, 'Get Crashlytics report': failing },
  });
  const a = output[0].apps[0];
  assert.equal(a.errors.length, 14, '12 requests of the config and top and new');
  assert.ok(a.errors.includes('historyDayAnr: Credentials not found'));
  assert.equal(a.crashFreeUsers, undefined);
  assert.deepEqual(a.history, { hour: [], day: [] });
  assert.deepEqual(a.totals, {});
  assert.equal(a.latest, null);
});

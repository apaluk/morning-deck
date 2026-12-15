import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAll, exampleConfig } from './harness.mjs';

const CONFIG_JS = 'panels/googleplay/play-config.js';
const SNAPSHOT_JS = 'panels/googleplay/play-snapshot.js';

const app = (label, packageName, console) => ({ label, packageName, console });
const release = (status, extra = {}) => ({ name: '1.2.3', versionCodes: ['123'], status, ...extra });
// `opens` are the Open Play edit items; by default every edit opened.
const snapshot = (apps, tracks, opens = apps.map((_, i) => ({ id: `edit-${i}` }))) => runAll(SNAPSHOT_JS, {
  nodes: { 'Play config': apps, 'Open Play edit': opens, 'Get Play tracks': tracks },
}).output;

test('config: one item per app with packageName, label and console', () => {
  const config = {
    ...exampleConfig,
    googleplay: {
      apps: [
        app('Android PROD', 'com.example.app', 'https://play.google.com/console/example'),
        app('Android BETA', 'com.example.app.beta'),
      ],
    },
  };
  const { output } = runAll(CONFIG_JS, { config });
  // stalledDays: a rollout at the same percent for this many days is stalled (default 3)
  assert.deepEqual(output, [
    { label: 'Android PROD', packageName: 'com.example.app', console: 'https://play.google.com/console/example', stalledDays: 3 },
    { label: 'Android BETA', packageName: 'com.example.app.beta', console: null, stalledDays: 3 },
  ]);
  const custom = runAll(CONFIG_JS, { config: { ...config, googleplay: { ...config.googleplay, stalledDays: 5 } } }).output;
  assert.deepEqual(custom.map((a) => a.stalledDays), [5, 5]);
});

test('snapshot: each app has stalledDays from Play config (3 when missing)', () => {
  const [s] = snapshot([{ ...app('A', 'com.example.app'), stalledDays: 5 }, app('B', 'com.example.app.beta')], [{ tracks: [] }, { error: { message: 'x' } }]);
  assert.deepEqual(s.apps.map((a) => [a.label, a.stalledDays]), [['A', 5], ['B', 3]]);
});

test('snapshot: maps statuses and rollout percent', () => {
  const [s] = snapshot([app('A', 'com.example.app', 'https://example.com/console')], [{
    kind: 'androidpublisher#tracksListResponse',
    tracks: [
      { track: 'production', releases: [release('inProgress', { userFraction: 0.2 })] },
      { track: 'beta', releases: [release('halted', { userFraction: 0.5 })] },
      { track: 'alpha', releases: [release('completed')] },
      { track: 'internal', releases: [release('draft')] },
    ],
  }]);
  assert.equal(typeof s.generatedAt, 'string');
  assert.deepEqual(s.errors, []);
  assert.equal(s.apps.length, 1);
  const a = s.apps[0];
  assert.equal(a.label, 'A');
  assert.equal(a.packageName, 'com.example.app');
  assert.equal(a.consoleUrl, 'https://example.com/console');
  assert.deepEqual(a.errors, []);
  assert.deepEqual(a.tracks.map((t) => [t.track, t.releases[0].status, t.releases[0].rolloutPct]), [
    ['production', 'inProgress', 20],
    ['beta', 'halted', 50],
    ['alpha', 'completed', 100],
    ['internal', 'draft', null],
  ]);
  assert.deepEqual(a.tracks[0].releases[0], { name: '1.2.3', versionCodes: [123], status: 'inProgress', rolloutPct: 20 });
});

test('snapshot: keeps two releases of one track in API order', () => {
  const [s] = snapshot([app('A', 'com.example.app')], [{
    tracks: [{
      track: 'production',
      releases: [
        { name: '1.3.0', versionCodes: ['130', '131'], status: 'inProgress', userFraction: 0.1 },
        { name: '1.2.0', versionCodes: ['120'], status: 'completed' },
      ],
    }],
  }]);
  assert.deepEqual(s.apps[0].tracks, [{
    track: 'production',
    releases: [
      { name: '1.3.0', versionCodes: [130, 131], status: 'inProgress', rolloutPct: 10 },
      { name: '1.2.0', versionCodes: [120], status: 'completed', rolloutPct: 100 },
    ],
  }]);
  assert.equal(s.apps[0].consoleUrl, null);
});

test('snapshot: a release with no name or fraction has null name and null rolloutPct', () => {
  const [s] = snapshot([app('A', 'com.example.app')], [{
    tracks: [{ track: 'internal', releases: [{ versionCodes: ['200'], status: 'draft' }] }],
  }]);
  assert.deepEqual(s.apps[0].tracks[0].releases[0], { name: null, versionCodes: [200], status: 'draft', rolloutPct: null });
  // an in-progress release without userFraction must not give NaN
  const [t] = snapshot([app('A', 'com.example.app')], [{
    tracks: [{ track: 'internal', releases: [{ versionCodes: ['201'], status: 'inProgress' }] }],
  }]);
  assert.equal(t.apps[0].tracks[0].releases[0].rolloutPct, null);
});

test('snapshot: a failed app has errors and no tracks, the other app is fine', () => {
  const [s] = snapshot(
    [app('Bad', 'com.example.bad'), app('Good', 'com.example.app')],
    [
      { error: { message: 'The caller does not have permission' } },
      { tracks: [{ track: 'production', releases: [release('completed')] }] },
    ],
  );
  assert.deepEqual(s.apps.map((a) => a.label), ['Bad', 'Good']);
  assert.deepEqual(s.apps[0].errors, ['The caller does not have permission']);
  assert.deepEqual(s.apps[0].tracks, []);
  assert.deepEqual(s.apps[1].errors, []);
  assert.equal(s.apps[1].tracks.length, 1);
  assert.equal(s.apps[1].tracks[0].releases[0].rolloutPct, 100);
});

test('snapshot: a failed Open Play edit gives the open error, not the error of the tracks call', () => {
  const [s] = snapshot(
    [app('Bad', 'com.example.bad'), app('Good', 'com.example.app')],
    [
      { error: { message: 'Requested entity was not found.' } },
      { tracks: [{ track: 'production', releases: [release('completed')] }] },
    ],
    [{ error: { message: 'The caller does not have permission' } }, { id: 'edit-1' }],
  );
  assert.deepEqual(s.apps[0].errors, ['The caller does not have permission']);
  assert.deepEqual(s.apps[0].tracks, []);
  assert.deepEqual(s.apps[1].errors, []);
  assert.equal(s.apps[1].tracks.length, 1);
  // an error without a message is turned into a string
  const [t] = snapshot([app('A', 'com.example.app')], [{ error: { message: 'x' } }], [{ error: 'HTTP 403' }]);
  assert.deepEqual(t.apps[0].errors, ['HTTP 403']);
});

test('snapshot: an app with no tracks key has an empty tracks list', () => {
  const [s] = snapshot([app('A', 'com.example.app')], [{ kind: 'androidpublisher#tracksListResponse' }]);
  assert.deepEqual(s.apps[0].tracks, []);
  assert.deepEqual(s.apps[0].errors, []);
});

test('snapshot: an n8n HTTP error gives the message and the reason from description, cut to 200 characters', () => {
  const [s] = snapshot(
    [app('A', 'com.example.app'), app('B', 'com.example.app.beta')],
    [
      { error: { message: 'x' } },
      { error: { message: 'Bad request - please check your parameters', description: 'Track not found.' } },
    ],
    [
      { error: { message: 'Forbidden - perhaps check your credentials?', description: 'The caller does not have permission' } },
      { id: 'edit-1' },
    ],
  );
  assert.deepEqual(s.apps[0].errors, ['Forbidden - perhaps check your credentials?: The caller does not have permission']);
  assert.deepEqual(s.apps[1].errors, ['Bad request - please check your parameters: Track not found.']);
  const [t] = snapshot([app('A', 'com.example.app')], [{ error: { message: 'x' } }],
    [{ error: { message: 'Forbidden', description: 'y'.repeat(500) } }]);
  assert.ok(t.apps[0].errors[0].length <= 200, 'the error text is cut');
  assert.ok(t.apps[0].errors[0].startsWith('Forbidden: yyy'));
});

test('snapshot: the rollout percent has one decimal, so a small rollout is not 0%', () => {
  const pct = (userFraction) => snapshot([app('A', 'com.example.app')], [{
    tracks: [{ track: 'production', releases: [release('inProgress', { userFraction })] }],
  }])[0].apps[0].tracks[0].releases[0].rolloutPct;
  assert.equal(pct(0.2), 20);
  assert.equal(pct(0.001), 0.1);
  assert.equal(pct(0.005), 0.5);
  assert.equal(pct(0.0123), 1.2);
});

test('the Play API calls retry: a short 503 from Google does not empty the rollout card', async () => {
  const { readFileSync } = await import('node:fs');
  const nodes = JSON.parse(readFileSync(new URL('../workflow/template.json', import.meta.url), 'utf8')).nodes;
  for (const name of ['Open Play edit', 'Get Play tracks', 'Close Play edit']) {
    const n = nodes.find((x) => x.name === name);
    assert.deepEqual([n.retryOnFail, n.maxTries, n.waitBetweenTries, n.onError], [true, 3, 5000, 'continueRegularOutput'], name);
  }
});

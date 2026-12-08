import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { playApiProblem } from '../panels/googleplay/setup.mjs';

test('playApiProblem: 401 says the key is wrong', () => {
  assert.match(playApiProblem(401), /key/i);
});

test('playApiProblem: 403 says there is no access yet and the invite can take hours', () => {
  const hint = playApiProblem(403);
  assert.match(hint, /access/i);
  assert.match(hint, /invite/i);
  assert.match(hint, /hours/i);
});

test('playApiProblem: 404 says the package name is wrong or the app is in another account', () => {
  const hint = playApiProblem(404);
  assert.match(hint, /package name/i);
  assert.match(hint, /developer account/i);
});

test('playApiProblem: any other status gives the status number', () => {
  assert.match(playApiProblem(500), /500/);
  assert.match(playApiProblem(429), /429/);
});

test('playApiProblem: every hint is one line', () => {
  for (const s of [401, 403, 404, 500]) assert.doesNotMatch(playApiProblem(s), /\n/);
});

// A fake wizard context: ask() answers from a list, the credential step always runs collect() and returns no key data
// (so the setup makes no network call).
async function runSetup(answers) {
  const said = [];
  const queue = [...answers];
  let saidBeforeCredential = null;
  const ctx = {
    say: (t) => said.push(t),
    ask: async () => queue.shift(),
    yes: async () => true,
    credential: async ({ collect }) => {
      saidBeforeCredential = [...said];
      await collect();
      return { ref: { name: 'Google Play viewer', id: '1' }, data: null };
    },
  };
  const { default: setup } = await import('../panels/googleplay/setup.mjs');
  const result = await setup(ctx, { previous: { apps: [{ label: 'A', packageName: 'com.example.app' }] }, defaults: {}, credentials: {} });
  return { said, saidBeforeCredential, result };
}

test('setup: before the credential question it says to create a new one, because the Crashlytics credential has another scope', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'play-setup-'));
  const key = join(dir, 'key.json');
  writeFileSync(key, JSON.stringify({ client_email: 'viewer@example.iam.gserviceaccount.com', private_key: 'not-a-real-key' }));
  try {
    const { saidBeforeCredential } = await runSetup([key]);
    assert.ok(saidBeforeCredential.some((t) => /Create a new credential/.test(t) && /Crashlytics/.test(t) && /scope/.test(t)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('setup: a key file that is not JSON gives a fixed text, not the parser message', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'play-setup-'));
  const bad = join(dir, 'bad.json');
  const good = join(dir, 'key.json');
  writeFileSync(bad, '{ not json');
  writeFileSync(good, JSON.stringify({ client_email: 'viewer@example.iam.gserviceaccount.com', private_key: 'not-a-real-key' }));
  try {
    const { said, result } = await runSetup([bad, good]);
    assert.ok(said.includes('  Cannot use this file: not a valid JSON key file'), said.join('\n'));
    assert.ok(!said.some((t) => /Unexpected token|JSON at position|Expected property name/.test(t)));
    assert.deepEqual(result.config.apps, [{ label: 'A', packageName: 'com.example.app' }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

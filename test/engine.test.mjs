// Only scripts/engine.mjs calls the sync service: another engine then needs a change in one place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './harness.mjs';

const files = (dir) => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(join(dir, d.name)) : [join(dir, d.name)]))
  .filter((f) => /\.(mjs|js)$/.test(f));

test('only engine.mjs (the client) and the worker (the server) know the API of the sync service', () => {
  const found = ['scripts', 'board', 'integrations'].flatMap(files)
    .filter((f) => /X-Sync-Token|x-sync-token|SYNC_INTERNAL_URL/.test(readFileSync(join(ROOT, f), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n')));
  assert.deepEqual(found.sort(), ['scripts/engine.mjs', 'scripts/sync/worker.mjs']);
});

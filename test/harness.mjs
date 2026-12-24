// The harness of the Code node tests: the globals of the sync (scripts/sync/code.mjs), with the example config.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, runAll as runAllCode, runEach as runEachCode } from '../scripts/sync/code.mjs';

export { ROOT };
export const exampleConfig = JSON.parse(readFileSync(join(ROOT, 'config.example.json'), 'utf8'));

export const runAll = (file, { config = exampleConfig, ...options } = {}) => runAllCode(file, { config, ...options });
export const runEach = (file, { config = exampleConfig, ...options } = {}) => runEachCode(file, { config, ...options });

/** The store.sql of each integration by its name: $1 is the snapshot (JSON text), $2 the user id. */
export const storeQueries = () => Object.fromEntries(readdirSync(join(ROOT, 'integrations'))
  .filter((name) => existsSync(join(ROOT, 'integrations', name, 'store.sql')))
  .map((name) => [name, readFileSync(join(ROOT, 'integrations', name, 'store.sql'), 'utf8')]));

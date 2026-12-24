// The harness of the Code node tests: the fake n8n globals of the sync (scripts/sync/code.mjs), with the example config.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, runAll as runAllCode, runEach as runEachCode } from '../scripts/sync/code.mjs';

export { ROOT };
export const exampleConfig = JSON.parse(readFileSync(join(ROOT, 'config.example.json'), 'utf8'));

export const runAll = (file, { config = exampleConfig, ...options } = {}) => runAllCode(file, { config, ...options });
export const runEach = (file, { config = exampleConfig, ...options } = {}) => runEachCode(file, { config, ...options });

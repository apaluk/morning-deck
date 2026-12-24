// The folder of Morning Deck and its .env file (git-ignored: the passwords and tokens of the services).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ENV_FILE = join(ROOT, '.env');

/** Reads KEY=value lines. Comments and blank lines are skipped; quotes around a value are removed. */
export function readDotEnv(file = ENV_FILE) {
  if (!existsSync(file)) return {};
  return Object.fromEntries(readFileSync(file, 'utf8').split('\n')
    .map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^(['"])(.*)\1$/, '$2')]; }));
}

/** Sets keys in the .env file. Keeps the other lines and comments; adds missing keys at the end. */
export function writeDotEnv(values, file = ENV_FILE) {
  const lines = existsSync(file) ? readFileSync(file, 'utf8').replace(/\n$/, '').split('\n') : [];
  const left = { ...values };
  const out = lines.map((line) => {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (!m || !(m[1] in left)) return line;
    const v = left[m[1]];
    delete left[m[1]];
    return `${m[1]}=${v}`;
  });
  for (const [k, v] of Object.entries(left)) out.push(`${k}=${v}`);
  writeFileSync(file, out.join('\n') + '\n', { mode: 0o600 });
}

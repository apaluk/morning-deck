// Runs db/migrate.sh inside a throwaway Postgres container (the same script as the db-init service).
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT } from './harness.mjs';

const docker = (args, input) => spawnSync('docker', args, { encoding: 'utf8', input, timeout: 120000 });

/** Copies db/ into the container and runs the migrations as the owner. `folder`: another migrations folder (from the repository folder). */
export function migrate(container, { folder } = {}) {
  const copy = (from, to) => {
    const r = docker(['cp', join(ROOT, from, '.'), `${container}:${to}`]);
    if (r.status !== 0) throw new Error(r.stderr);
  };
  copy('db', '/tmp/db');
  if (folder) copy(folder, '/tmp/other-migrations');
  const r = docker(['exec', '-e', 'PGUSER=morning_deck', '-e', 'PGDATABASE=morning_deck', '-e', 'PGOPTIONS=-c client_min_messages=warning',
    container, 'sh', '/tmp/db/migrate.sh', ...(folder ? ['/tmp/other-migrations'] : [])]);
  if (r.status !== 0) throw new Error(r.stderr || r.stdout);
  return r;
}

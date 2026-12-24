#!/usr/bin/env node
// Brings the changes of this checkout to the live stack: only the parts that the changed files need.
//
//   npm run redeploy               the changes since the branch left main, committed or not
//   npm run redeploy -- --dry      show the plan only
//   npm run redeploy -- --all      rebuild everything
//   npm run redeploy -- --base X   the changes since the git ref X
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './n8n.mjs';

// What each part needs. A setup or n8n change also rebuilds the board: they share files (panel.json, widgets.mjs). The sync
// service uses the board image and runs the code of the integrations. The n8n workflow is no longer deployed: the sync service
// does its work (plan step 3.7 removes n8n).
export const STEPS = {
  board: ['docker', 'compose', 'up', '-d', '--build', 'db-init', 'board'],
  setup: ['docker', 'compose', 'up', '-d', '--force-recreate', 'setup'],
  sync: ['docker', 'compose', 'up', '-d', '--build', 'sync'],
};

const IGNORED = [/^docs\//, /^test\//, /^\.claude\//, /\.md$/, /^\.gitignore$/, /^\.worktreeinclude$/, /^config\.example\.json$/, /^\.env\.example$/,
  /^scripts\/(redeploy|check-staged)\.mjs$/];
const BOARD = [/^board\//, /^db\/board(-end)?\.sql$/, /^scripts\/(board[^/]*|auth)\.mjs$/, /^scripts\/store\.mjs$/, /^scripts\/cards\.mjs$/, /^scripts\/card-kit\.mjs$/,
  /^integrations\/[^/]+\/(card|brief)\.mjs$/, /^integrations\/[^/]+\/[^/]+\.(hbs|css)$/, /^integrations\/[^/]+\/view\.sql$/];
const SETUP = [/^scripts\/setup-ui\.mjs$/, /^scripts\/store\.mjs$/, /^scripts\/widgets\.mjs$/, /^scripts\/build\.mjs$/, /^integrations\/[^/]+\/setup\.mjs$/];
const SYNC = [/^scripts\/sync\//, /^scripts\/(secrets|engine)\.mjs$/, /^scripts\/(widgets|cards|card-kit|build)\.mjs$/, /^workflow\/message\.js$/,
  /^integrations\/[^/]+\/(sync|brief)\.mjs$/, /^integrations\/[^/]+\/panel\.json$/, /^integrations\/[^/]+\/store\.sql$/];
const ENGINE = [/^scripts\/engine\.mjs$/, /^scripts\/sync\/schedule\.mjs$/];
const N8N = [/^workflow\//, /^integrations\/[^/]+\/(workflow|panel)\.json$/, /^integrations\/[^/]+\/store\.sql$/];
// The image and the shared files of all services: rebuild all of them.
const ALL = [/^docker-compose\.yml$/, /Dockerfile$/, /^package(-lock)?\.json$/, /^db\/migrat(ions\/|e\.sh$)/];

/** The `@file:` paths of all integrations: these .js files are Code nodes, the other .js files are widget scripts. */
export function codeNodeFiles(root = ROOT) {
  const dir = join(root, 'integrations');
  const files = new Set();
  for (const name of readdirSync(dir)) {
    const wf = join(dir, name, 'workflow.json');
    if (!existsSync(wf)) continue;
    for (const m of readFileSync(wf, 'utf8').matchAll(/@file:([^"\s]+)/g)) files.add(m[1]);
  }
  return files;
}

/** The steps (keys of STEPS, in order) for a list of changed paths. */
export function plan(files, codeNodes = codeNodeFiles()) {
  const need = new Set();
  const hit = (list, f) => list.some((re) => re.test(f));
  for (const f of files) {
    if (hit(IGNORED, f)) continue;
    if (hit(ALL, f)) { need.add('board').add('setup').add('sync').add('n8n'); continue; }
    if (hit(SYNC, f) || codeNodes.has(f)) need.add('sync');
    if (hit(ENGINE, f)) { need.add('setup').add('board'); continue; }
    if (hit(N8N, f) || codeNodes.has(f)) { need.add('n8n').add('board'); continue; }
    if (hit(SETUP, f)) { need.add('setup').add('board'); continue; }
    if (/^scripts\/(sync\/|secrets\.mjs$)|^integrations\/[^/]+\/sync\.mjs$/.test(f)) continue;
    if (hit(BOARD, f) || /^integrations\/[^/]+\/[^/]+\.js$/.test(f)) { need.add('board'); continue; }
    // an unknown script or file: one of the services can import it
    if (/^(scripts|integrations|db)\//.test(f)) need.add('board').add('setup').add('sync');
  }
  return Object.keys(STEPS).filter((s) => need.has(s));
}

function git(...args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : null;
}

function changedFiles(base) {
  const ref = base ?? ['origin/main', 'main'].find((r) => git('rev-parse', '--verify', '-q', r));
  const since = ref && git('merge-base', 'HEAD', ref)?.[0];
  if (!since) throw new Error('No base to compare with. Use --base <ref> or --all.');
  return [...new Set([...git('diff', '--name-only', since), ...git('ls-files', '--others', '--exclude-standard')])];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dry = args.includes('--dry');
  const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : undefined;
  let steps;
  try {
    steps = args.includes('--all') ? Object.keys(STEPS) : plan(changedFiles(base));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  if (!steps.length) {
    console.log('Nothing to deploy: no changed file is part of the live stack.');
    process.exit(0);
  }
  for (const s of steps) {
    console.log(`${dry ? 'Would run' : 'Running'}: ${STEPS[s].join(' ')}`);
    if (dry) continue;
    const r = spawnSync(STEPS[s][0], STEPS[s].slice(1), { cwd: ROOT, stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status ?? 1);
  }
  if (!dry) console.log('Done. Now check the changed widget on the live board.');
}

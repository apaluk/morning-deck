#!/usr/bin/env node
// Brings the changes of this checkout to the live stack: only the parts that the changed files need.
//
//   npm run redeploy               the changes since the branch left main, committed or not
//   npm run redeploy -- --dry      show the plan only
//   npm run redeploy -- --all      rebuild everything
//   npm run redeploy -- --base X   the changes since the git ref X
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './n8n.mjs';

// What each part needs. A setup or n8n change also rebuilds the board: they share files (panel.json, widgets.mjs).
export const STEPS = {
  board: ['docker', 'compose', 'up', '-d', '--build', 'db-init', 'board'],
  setup: ['docker', 'compose', 'up', '-d', '--force-recreate', 'setup'],
  n8n: ['npm', 'run', 'deploy'],
};

const IGNORED = [/^docs\//, /^test\//, /^\.claude\//, /\.md$/, /^\.gitignore$/, /^\.worktreeinclude$/, /^config\.example\.json$/, /^\.env\.example$/,
  /^scripts\/(redeploy|check-staged)\.mjs$/];
const BOARD = [/^board\//, /^db\/board(-end)?\.sql$/, /^scripts\/board[^/]*\.mjs$/, /^scripts\/cards\.mjs$/, /^scripts\/card-kit\.mjs$/,
  /^integrations\/[^/]+\/(card|brief)\.mjs$/, /^integrations\/[^/]+\/[^/]+\.(hbs|css)$/, /^integrations\/[^/]+\/view\.sql$/];
const SETUP = [/^scripts\/setup-ui\.mjs$/, /^scripts\/widgets\.mjs$/, /^scripts\/build\.mjs$/, /^integrations\/[^/]+\/setup\.mjs$/];
const N8N = [/^workflow\//, /^integrations\/[^/]+\/(workflow|panel)\.json$/, /^integrations\/[^/]+\/store\.sql$/];
// The image and the shared files of all services: rebuild all of them.
const ALL = [/^docker-compose\.yml$/, /Dockerfile$/, /^package(-lock)?\.json$/, /^db\/schema\.sql$/];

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
    if (hit(ALL, f)) { need.add('board').add('setup').add('n8n'); continue; }
    if (hit(N8N, f) || codeNodes.has(f)) { need.add('n8n').add('board'); continue; }
    if (hit(SETUP, f)) { need.add('setup').add('board'); continue; }
    if (hit(BOARD, f) || /^integrations\/[^/]+\/[^/]+\.js$/.test(f)) { need.add('board'); continue; }
    // an unknown script or file: one of the services can import it
    if (/^(scripts|integrations|db)\//.test(f)) need.add('board').add('setup');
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

// A worktree has its own copy of config.json, and the copy can be old: a deploy with it removes widgets from the live
// stack. The main checkout keeps the working copy (CLAUDE.local.md), so take it from there. The content is not printed.
function syncConfig(dry) {
  const main = git('worktree', 'list', '--porcelain')?.[0]?.replace(/^worktree /, '');
  if (!main || main === ROOT) return;
  const [ours, theirs] = [join(ROOT, 'config.json'), join(main, 'config.json')];
  if (!existsSync(theirs)) return;
  if (existsSync(ours) && readFileSync(ours).equals(readFileSync(theirs))) return;
  console.log(`${dry ? 'Would copy' : 'Copying'} config.json from the main checkout (${main}): the worktree copy is different.`);
  if (!dry) copyFileSync(theirs, ours);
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
  syncConfig(dry);
  for (const s of steps) {
    console.log(`${dry ? 'Would run' : 'Running'}: ${STEPS[s].join(' ')}`);
    if (dry) continue;
    const r = spawnSync(STEPS[s][0], STEPS[s].slice(1), { cwd: ROOT, stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status ?? 1);
  }
  if (!dry) console.log('Done. Now check the changed widget on the live board.');
}

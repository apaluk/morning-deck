#!/usr/bin/env node
// Checks a commit before it is made: no private files, no personal values, no keys, and `npm test` passes.
//
//   node scripts/check-staged.mjs          check the staged changes
//   node scripts/check-staged.mjs --hook   the Claude Code PreToolUse hook (.claude/settings.json): reads the Bash
//                                          command on stdin and checks only `git commit`. Exit code 2 blocks it.
//
// The personal values come from config.json. The messages name only the key of a value, never the value, so the
// agent that reads them does not see the personal data.
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './n8n.mjs';

export const PRIVATE_FILES = [/^\.env$/, /^config\.json(\.bak)?$/, /^dist\//, /^CLAUDE\.local\.md$/, /^crashlytics\.json$/, /^\.claude\/settings\.local\.json$/];

const SECRETS = [
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['a JWT or n8n API key', /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/],
  ['a GitHub token', /\b(ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}/],
  ['an AWS key', /\bAKIA[0-9A-Z]{16}\b/],
  ['a Slack token', /\bxox[abprs]-[\w-]{10,}/],
  ['a Google API key', /\bAIza[\w-]{35}\b/],
];
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const EMAIL_OK = /@(([\w-]+\.)*(example|test|invalid|localhost)(\.[\w-]+)*|users\.noreply\.github\.com|anthropic\.com)$/i;
// Short values and values of the example config are not personal.
const MIN_LENGTH = 4;

function strings(value, path = [], out = []) {
  if (typeof value === 'string') out.push([path.join('.'), value]);
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) strings(v, [...path, k], out);
  return out;
}

/** The personal values of a config: [keyPath, value] for each string that the example config does not have. */
export function personalValues(config, example) {
  const exampleText = JSON.stringify(example).toLowerCase();
  const seen = new Set();
  const out = [];
  for (const [key, raw] of strings(config)) {
    // a URL holds its personal parts (org, project) in the host and the path
    const parts = /^https?:\/\//.test(raw) ? raw.split(/[/?#=&.:]+/) : [raw];
    for (const v of parts.map((p) => p.trim())) {
      const low = v.toLowerCase();
      if (v.length < MIN_LENGTH || exampleText.includes(low) || /^(true|false|null|https?)$/.test(low) || seen.has(low)) continue;
      if (/^[\d\s*/,-]+$/.test(v) && v.replace(/\D/g, '').length < 6) continue; // cron, small numbers
      seen.add(low);
      out.push([key, v]);
    }
  }
  return out;
}

/** Problems in a list of staged files and the added lines of their diff ({ file, line, text }). */
export function findProblems(files, added, personal = []) {
  const problems = [];
  for (const f of files) if (PRIVATE_FILES.some((re) => re.test(f))) problems.push(`${f}: a private file is staged`);
  for (const { file, line, text } of added) {
    const at = `${file}:${line}`;
    for (const [what, re] of SECRETS) if (re.test(text)) problems.push(`${at}: ${what}`);
    for (const m of text.match(EMAIL) ?? []) if (!EMAIL_OK.test(m)) problems.push(`${at}: an email address`);
    const low = text.toLowerCase();
    for (const [key, v] of personal) if (low.includes(v.toLowerCase())) problems.push(`${at}: the value of config.json key "${key}"`);
  }
  return problems;
}

/** The added lines of a unified diff with no context (`git diff -U0`). */
export function addedLines(diff) {
  const out = [];
  let file = null;
  let line = 0;
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ')) file = l.slice(4).replace(/^b\//, '');
    else if (l.startsWith('@@')) line = Number(/\+(\d+)/.exec(l)?.[1] ?? 0);
    else if (l.startsWith('+') && file) out.push({ file, line: line++, text: l.slice(1) });
  }
  return out;
}

function git(args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.trim()}`);
  return r.stdout;
}

function readJson(file) {
  const p = join(ROOT, file);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : {};
}

/** Checks the staged changes; with `all`, also the changes that `git commit -a` stages. Returns the problems. */
export function check({ all = false, test = true } = {}) {
  const range = all ? ['HEAD'] : ['--cached'];
  const files = git(['diff', '--name-only', ...range]).split('\n').filter(Boolean);
  const diff = git(['diff', '-U0', '--no-color', '--no-ext-diff', ...range]);
  // a value that the last commit already has is a common word (a panel name, a URL part), not a new leak
  const personal = personalValues(readJson('config.json'), readJson('config.example.json'))
    .filter(([, v]) => spawnSync('git', ['grep', '-q', '-i', '-F', '-e', v, 'HEAD', '--', '.'], { cwd: ROOT }).status !== 0);
  const problems = findProblems(files, addedLines(diff), personal);
  if (test && !problems.length) {
    const r = spawnSync('npm', ['test'], { cwd: ROOT, encoding: 'utf8' });
    if (r.status !== 0) problems.push(`npm test fails:\n${(r.stdout + r.stderr).split('\n').filter((l) => /not ok|fail|Error/.test(l)).slice(0, 20).join('\n')}`);
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let all = process.argv.includes('-a');
  if (process.argv.includes('--hook')) {
    const command = JSON.parse(readFileSync(0, 'utf8') || '{}').tool_input?.command ?? '';
    if (!/\bgit\s+(-C\s+\S+\s+)?commit\b/.test(command)) process.exit(0);
    all = /\bcommit\b[^;&|]*\s(-a\b|--all\b|-[a-zA-Z]*a[a-zA-Z]*\b)/.test(command);
  }
  let problems;
  try {
    problems = check({ all });
  } catch (e) {
    problems = [e.message];
  }
  if (!problems.length) process.exit(0);
  console.error(`The commit is blocked (scripts/check-staged.mjs):\n- ${problems.join('\n- ')}\n`
    + 'Remove the value or unstage the file. If a match is wrong, tell the user: they can commit in their own terminal.');
  process.exit(2);
}

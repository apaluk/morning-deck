// The AI harness scripts: the live redeploy plan and the commit check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { plan } from '../scripts/redeploy.mjs';
import { personalValues, findProblems, addedLines } from '../scripts/check-staged.mjs';
import { ROOT, exampleConfig } from './harness.mjs';

const code = new Set(['integrations/incidents/incidents-snapshot.js']);

test('redeploy: each changed file needs its part of the live stack', () => {
  assert.deepEqual(plan(['docs/ui.md', 'test/board.test.mjs', 'CLAUDE.md'], code), []);
  assert.deepEqual(plan(['integrations/incidents/card.mjs', 'board/ui/ui.css', 'db/board.sql'], code), ['board']);
  assert.deepEqual(plan(['integrations/incidents/inc-actions.js'], code), ['board'], 'a widget script');
  assert.deepEqual(plan(['scripts/setup-ui.mjs'], code), ['board', 'setup']);
  assert.deepEqual(plan(['integrations/incidents/incidents-snapshot.js'], code), ['board', 'sync'], 'a Code node');
  assert.deepEqual(plan(['integrations/incidents/store.sql'], code), ['board', 'sync']);
  assert.deepEqual(plan(['docker-compose.yml'], code), ['board', 'setup', 'sync']);
  assert.deepEqual(plan(['scripts/new-helper.mjs'], code), ['board', 'setup', 'sync'], 'an unknown script');
  assert.deepEqual(plan(['db/migrations/004-x.sql'], code), ['board', 'setup', 'sync'], 'a migration: db-init first, then the Store queries');
  assert.deepEqual(plan(['db/migrate.sh'], code), ['board', 'setup', 'sync']);
  assert.deepEqual(plan(['scripts/auth.mjs', 'board/login.html', 'board/not-invited.html'], code), ['board'], 'the sign-in is in the board only');
  assert.deepEqual(plan(['scripts/store.mjs'], code), ['board', 'setup'], 'the store is used by the board and the setup service');
  assert.deepEqual(plan(['scripts/sync/worker.mjs'], code), ['sync']);
  assert.deepEqual(plan(['scripts/secrets.mjs', 'integrations/prs/sync.mjs'], code), ['sync']);
  assert.deepEqual(plan(['scripts/engine.mjs'], code), ['board', 'setup', 'sync']);
});

test('redeploy: the Code node files are the @file: paths of the workflow.json files', async () => {
  const { codeNodeFiles } = await import('../scripts/redeploy.mjs');
  const files = codeNodeFiles();
  assert.ok(files.has('integrations/incidents/incidents-snapshot.js'));
  assert.ok(!files.has('integrations/incidents/inc-actions.js'));
});

test('check: private files, keys and real emails are problems; demo data is not', () => {
  const added = [
    // made from parts, so that the commit check does not find them in this file
    { file: 'a.js', line: 1, text: `const k = '${'ghp'}_${'abcdefghijklmnopqrstuvwxyz0123'}';` },
    { file: 'a.js', line: 2, text: `mail: ${['jane.doe', 'realcompany.com'].join('@')}` },
    { file: 'a.js', line: 3, text: 'mail: demo@demo.example, sa@x.iam.example.com, bot@users.noreply.github.com' },
    { file: 'a.js', line: 4, text: 'team: Contoso Mobile' },
  ];
  const problems = findProblems(['.env', 'config.json', 'dist/x.json', 'src/ok.js'], added, [['jira.org', 'contoso']]);
  assert.deepEqual(problems, [
    '.env: a private file is staged',
    'config.json: a private file is staged',
    'dist/x.json: a private file is staged',
    'a.js:1: a GitHub token',
    'a.js:2: an email address',
    'a.js:4: the value of config.json key "jira.org"',
  ]);
  assert.ok(!problems.join('\n').includes('contoso'), 'the message names the key, not the value');
});

test('check: personal values skip short values, example values and cron; URLs give their parts', () => {
  const config = { ...exampleConfig, n8n: { ...exampleConfig.n8n, schedule: '*/15 * * * *' },
    azure: { org: 'contoso', url: 'https://dev.azure.com/contoso-mobile/project' }, x: 'ab' };
  const values = personalValues(config, exampleConfig).map(([, v]) => v);
  assert.ok(values.includes('contoso'));
  assert.ok(values.includes('contoso-mobile'));
  assert.ok(!values.includes('ab'));
  assert.ok(!values.includes('*/15 * * * *'));
  assert.ok(!values.includes(exampleConfig.n8n.workflowName));
});

test('check: addedLines reads the file and the line of each added line', () => {
  const diff = ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1,0 +5,2 @@', '+one', '+two', '@@ -9 +12 @@', '-old', '+three'].join('\n');
  assert.deepEqual(addedLines(diff), [
    { file: 'x', line: 5, text: 'one' }, { file: 'x', line: 6, text: 'two' }, { file: 'x', line: 12, text: 'three' },
  ]);
});

test('check: the hook ignores a command that is not git commit', () => {
  const r = spawnSync('node', [join(ROOT, 'scripts/check-staged.mjs'), '--hook'], { input: JSON.stringify({ tool_input: { command: 'git log --grep commit' } }) });
  assert.equal(r.status, 0);
});

test('the project settings run the commit check before Bash and deny the private files', () => {
  const settings = JSON.parse(readFileSync(join(ROOT, '.claude/settings.json'), 'utf8'));
  const hook = settings.hooks.PreToolUse.find((h) => h.matcher === 'Bash').hooks[0];
  assert.match(hook.command, /scripts\/check-staged\.mjs" --hook$/);
  for (const f of ['.env', 'config.json']) assert.ok(settings.permissions.deny.includes(`Read(**/${f})`), f);
});

test('the project skills name their folder, and each path and link in them exists', async () => {
  const { readdirSync, existsSync } = await import('node:fs');
  const dir = join(ROOT, '.claude/skills');
  for (const name of readdirSync(dir)) {
    const text = readFileSync(join(dir, name, 'SKILL.md'), 'utf8');
    assert.match(text, new RegExp(`^---\\nname: ${name}\\ndescription: .+\\n---`), `${name}: frontmatter`);
    for (const [, link] of text.matchAll(/\]\(([^)#]+)\)/g)) assert.ok(existsSync(join(dir, name, link)), `${name}: link ${link}`);
    const paths = [...text.matchAll(/`((?:integrations|test|docs|scripts|workflow|board|db)\/[^`\s<*]+)`/g)].map((m) => m[1]);
    for (const p of paths) assert.ok(existsSync(join(ROOT, p)), `${name}: ${p}`);
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { dockerState, installPlan, startPlan, dockerHelp, ensureDocker, nodeProblem, portFree, missingSecrets } from '../scripts/preflight.mjs';

/** A fake `run`: answers from a table keyed by "cmd arg1 arg2", and records every call. */
function fakeRunner(table) {
  const calls = [];
  const runner = (cmd, args = []) => {
    const key = [cmd, ...args].join(' ');
    calls.push(key);
    const r = typeof table === 'function' ? table(key) : table[key];
    return { ok: false, missing: false, out: '', ...r };
  };
  return { runner, calls };
}

const ready = { 'docker --version': { ok: true }, 'docker info': { ok: true }, 'docker compose version': { ok: true } };

test('dockerState tells each state apart', () => {
  assert.equal(dockerState(fakeRunner({ 'docker --version': { missing: true } }).runner), 'missing');
  assert.equal(dockerState(fakeRunner({ 'docker --version': { ok: true }, 'docker info': { out: 'Cannot connect to the Docker daemon' } }).runner), 'stopped');
  assert.equal(dockerState(fakeRunner({ 'docker --version': { ok: true }, 'docker info': { out: 'permission denied while trying to connect' } }).runner), 'no-permission');
  assert.equal(dockerState(fakeRunner({ 'docker --version': { ok: true }, 'docker info': { ok: true } }).runner), 'no-compose');
  assert.equal(dockerState(fakeRunner(ready).runner), 'ready');
});

test('installPlan uses Homebrew on macOS and winget on Windows, and nothing on Linux', () => {
  assert.deepEqual(installPlan('darwin', () => true).args, ['install', '--cask', 'docker-desktop']);
  assert.equal(installPlan('darwin', () => false), null);
  assert.equal(installPlan('win32', (c) => c === 'winget').cmd, 'winget');
  assert.equal(installPlan('linux', () => true), null);
});

test('startPlan opens Docker Desktop, or uses its systemd unit on Linux', () => {
  assert.deepEqual(startPlan('darwin'), { cmd: 'open', args: ['-a', 'Docker'] });
  assert.ok(startPlan('win32', undefined, { ProgramFiles: 'C:\\PF' }).args.at(-1).includes('Docker Desktop.exe'));
  assert.equal(startPlan('linux', fakeRunner({}).runner), null);
  assert.equal(startPlan('linux', fakeRunner({ 'systemctl --user cat docker-desktop': { ok: true } }).runner).cmd, 'systemctl');
});

test('every Docker problem has steps for each platform', () => {
  for (const state of ['missing', 'stopped', 'no-permission', 'no-compose']) {
    for (const platform of ['darwin', 'win32', 'linux']) assert.ok(dockerHelp(state, platform).length > 0, `${state} ${platform}`);
  }
});

test('nodeProblem accepts Node 20 and explains how to update an older one', () => {
  assert.equal(nodeProblem('20.0.0'), '');
  assert.match(nodeProblem('18.19.0', 'darwin'), /brew install node/);
});

function io(answers = []) {
  const out = [];
  const asked = [];
  return {
    out,
    asked,
    say: (s) => out.push(s),
    yes: async (q) => { asked.push(q); return answers.length ? answers.shift() : true; },
    ask: async (q) => { asked.push(q); return ''; },
  };
}

test('ensureDocker installs Docker Desktop with Homebrew, starts it and waits for it', async () => {
  let installed = false;
  let started = false;
  let polls = 0;
  const { runner, calls } = fakeRunner((key) => {
    if (key === 'brew --version') return { ok: true };
    if (key === 'docker --version') return installed ? { ok: true } : { missing: true };
    if (key === 'brew install --cask docker-desktop') { installed = true; return { ok: true }; }
    if (key === 'open -a Docker') { started = true; return { ok: true }; }
    if (key === 'docker info') return { ok: started && ++polls > 2 };
    if (key === 'docker compose version') return { ok: true };
    return {};
  });
  const ui = io();
  await ensureDocker({ ...ui, runner, platform: 'darwin', wait: async () => {} });
  assert.ok(calls.includes('brew install --cask docker-desktop'));
  assert.ok(calls.includes('open -a Docker'));
  assert.equal(ui.out.at(-1), 'Docker is ready.');
});

test('ensureDocker shows the steps and waits for the user when it cannot install', async () => {
  let manual = false;
  const { runner, calls } = fakeRunner((key) => {
    if (key.startsWith('docker')) return manual ? { ok: true } : { missing: key === 'docker --version' };
    return {};
  });
  const ui = io();
  ui.ask = async (q) => { ui.asked.push(q); manual = true; return ''; };
  await ensureDocker({ ...ui, runner, platform: 'linux', wait: async () => {} });
  assert.ok(ui.out.some((l) => l.includes('docs.docker.com/engine/install')));
  assert.ok(ui.asked.some((q) => q.startsWith('Press Enter')));
  assert.ok(!calls.some((c) => c.includes('install')));
});

test('ensureDocker stops with the steps when the user has no Docker permission', async () => {
  const { runner } = fakeRunner({ 'docker --version': { ok: true }, 'docker info': { out: 'permission denied' } });
  const ui = io();
  await assert.rejects(ensureDocker({ ...ui, runner, platform: 'linux', wait: async () => {} }), /permission/);
  assert.ok(ui.out.some((l) => l.includes('usermod -aG docker')));
});

test('ensureDocker stops when the user types q', async () => {
  const { runner } = fakeRunner({ 'docker --version': { missing: true } });
  const ui = io([false]);
  ui.ask = async () => 'q';
  await assert.rejects(ensureDocker({ ...ui, runner, platform: 'linux', wait: async () => {} }), /Setup stopped/);
});

test('portFree sees a port that is in use', async () => {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  assert.equal(await portFree(port), false);
  await new Promise((r) => srv.close(r));
  assert.equal(await portFree(port), true);
});

test('secrets: the missing tokens and keys of the services are made; a saved one stays', () => {
  const made = missingSecrets({ SETUP_TOKEN: 'saved' });
  assert.deepEqual(Object.keys(made), ['SYNC_TOKEN', 'CREDENTIAL_KEY', 'BOARD_SYNC_PASSWORD']);
  assert.match(made.CREDENTIAL_KEY, /^[0-9a-f]{64}$/);
  assert.deepEqual(missingSecrets({ ...made, SETUP_TOKEN: 'saved' }), {});
});

// Checks the tools that the setup wizard needs, and installs or starts what is missing.
// Used by setup.mjs. All commands go through `run`, so the tests can give fake results.
import { spawnSync, spawn } from 'node:child_process';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

export const DOCKER_DESKTOP_URL = 'https://www.docker.com/products/docker-desktop/';
export const DOCKER_ENGINE_URL = 'https://docs.docker.com/engine/install/';
export const NODE_URL = 'https://nodejs.org';

/**
 * The secrets of the services that .env does not have yet: SETUP_TOKEN (board to setup), SYNC_TOKEN (to the sync service),
 * CREDENTIAL_KEY (the tokens of the users, scripts/secrets.mjs) and BOARD_SYNC_PASSWORD (the database role board_sync).
 */
export function missingSecrets(env) {
  const bytes = { SETUP_TOKEN: 24, SYNC_TOKEN: 32, CREDENTIAL_KEY: 32, BOARD_SYNC_PASSWORD: 24 };
  return Object.fromEntries(Object.entries(bytes).filter(([key]) => !env[key]).map(([key, n]) => [key, randomBytes(n).toString('hex')]));
}

/** Runs a command and never throws. `missing` is true when the command is not installed. */
export function run(cmd, args = [], opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30000, ...opts });
  return { ok: r.status === 0, missing: r.error?.code === 'ENOENT', out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

export const has = (cmd, runner = run) => !runner(cmd, ['--version']).missing;

/** Opens a URL in the default browser. Does nothing if there is no browser (for example over SSH). */
export function openUrl(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
      : ['xdg-open', [url]];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  } catch { /* no browser */ }
}

/** Node.js version problem, or '' when this Node.js is new enough. */
export function nodeProblem(version = process.versions.node, platform = process.platform) {
  if (Number(version.split('.')[0]) >= 20) return '';
  const how = platform === 'darwin' ? 'With Homebrew: `brew install node`.'
    : platform === 'win32' ? 'With winget: `winget install OpenJS.NodeJS.LTS`.'
      : 'Use the package manager of your system, or nvm.';
  return `Node.js 20 or newer is necessary. This is ${version}. Install the LTS version from ${NODE_URL}. ${how}`;
}

/**
 * The Docker state: 'missing' (no docker command), 'no-permission' (Linux: user is not in the docker group),
 * 'stopped' (the Docker engine does not run), 'no-compose' (no `docker compose`) or 'ready'.
 */
export function dockerState(runner = run) {
  if (runner('docker', ['--version']).missing) return 'missing';
  const info = runner('docker', ['info']);
  if (!info.ok) return /permission denied/i.test(info.out) ? 'no-permission' : 'stopped';
  if (!runner('docker', ['compose', 'version']).ok) return 'no-compose';
  return 'ready';
}

/** A command that installs Docker Desktop, or null when the user must install it by hand. */
export function installPlan(platform, hasCmd) {
  if (platform === 'darwin' && hasCmd('brew')) {
    return { label: 'Homebrew', cmd: 'brew', args: ['install', '--cask', 'docker-desktop'] };
  }
  if (platform === 'win32' && hasCmd('winget')) {
    return { label: 'winget', cmd: 'winget', args: ['install', '--exact', '--id', 'Docker.DockerDesktop'] };
  }
  return null;
}

/** A command that starts the Docker engine, or null when the user must start it by hand. */
export function startPlan(platform, runner = run, env = process.env) {
  if (platform === 'darwin') return { cmd: 'open', args: ['-a', 'Docker'] };
  if (platform === 'win32') {
    const exe = join(env.ProgramFiles || 'C:\\Program Files', 'Docker', 'Docker', 'Docker Desktop.exe');
    return { cmd: 'cmd', args: ['/c', 'start', '', exe] };
  }
  if (runner('systemctl', ['--user', 'cat', 'docker-desktop']).ok) return { cmd: 'systemctl', args: ['--user', 'start', 'docker-desktop'] };
  return null;
}

/** What the user must do by hand for a Docker state. */
export function dockerHelp(state, platform) {
  const desktop = platform === 'darwin' || platform === 'win32';
  switch (state) {
    case 'missing':
      return desktop
        ? [
          `1. Download Docker Desktop from ${DOCKER_DESKTOP_URL} and install it.`,
          '2. Start Docker Desktop. On the first start, accept the terms. You do not need a Docker account.',
          '3. Wait until Docker Desktop shows "Engine running".',
        ]
        : [
          `1. Install Docker Engine and the compose plugin. Follow ${DOCKER_ENGINE_URL} for your distribution.`,
          '2. Start it: `sudo systemctl enable --now docker`.',
          '3. Let your user run Docker: `sudo usermod -aG docker $USER`. Then sign out and sign in again.',
        ];
    case 'stopped':
      return desktop
        ? [
          '1. Start Docker Desktop from the Applications folder (macOS) or the Start menu (Windows).',
          '2. If it asks, accept the terms and give your password. You do not need a Docker account.',
          '3. Wait until Docker Desktop shows "Engine running".',
        ]
        : ['1. Start Docker: `sudo systemctl start docker` (or start Docker Desktop if you use it).'];
    case 'no-permission':
      return [
        '1. Let your user run Docker: `sudo usermod -aG docker $USER`.',
        '2. Sign out and sign in again (or restart the computer). Then run `npm run setup` again.',
      ];
    case 'no-compose':
      return desktop
        ? ['1. Update Docker Desktop to the latest version. It includes `docker compose`.']
        : [`1. Install the Docker compose plugin (package \`docker-compose-plugin\`). See ${DOCKER_ENGINE_URL}.`];
    default:
      return [];
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Makes sure that Docker is installed and runs. Installs Docker Desktop with Homebrew (macOS) or winget (Windows)
 * and starts it, after the user agrees. Otherwise it shows the steps and waits until the user did them.
 */
export async function ensureDocker({ say, yes, ask, runner = run, platform = process.platform, wait = sleep, startTimeout = 180000 }) {
  const tried = new Set();
  const pause = async () => {
    const a = await ask('Press Enter when this is done (type q to stop)', '', { required: false });
    if (a.toLowerCase() === 'q') throw new Error('Setup stopped. Run `npm run setup` again when Docker is ready.');
  };
  const help = (state) => dockerHelp(state, platform).forEach((l) => say(`  ${l}`));

  for (;;) {
    const state = dockerState(runner);
    if (state === 'ready') {
      say('Docker is ready.');
      return;
    }

    if (state === 'missing') {
      say('Docker is not installed. n8n runs in a Docker container.');
      const plan = !tried.has('install') && installPlan(platform, (c) => has(c, runner));
      if (plan && (await yes(`Install Docker Desktop now with ${plan.label}? It is a download of about 1 GB.`, true))) {
        tried.add('install');
        say(`Running: ${plan.cmd} ${plan.args.join(' ')}`);
        if (runner(plan.cmd, plan.args, { stdio: 'inherit', timeout: 0 }).ok) continue;
        say('The installation did not finish. Install Docker by hand:');
      } else {
        say('Install Docker by hand:');
      }
      help(state);
      if (platform !== 'linux') openUrl(DOCKER_DESKTOP_URL);
      await pause();
      continue;
    }

    if (state === 'stopped') {
      say('Docker is installed, but it does not run.');
      const plan = !tried.has('start') && startPlan(platform, runner);
      if (plan) {
        tried.add('start');
        say('Starting Docker. On the first start, Docker Desktop opens a window: accept the terms there.');
        say('You do not need a Docker account. Skip the sign-in.');
        runner(plan.cmd, plan.args);
        say('Waiting for the Docker engine…');
        let ready = false;
        for (let t = 0; t < startTimeout && !ready; t += 3000) {
          await wait(3000);
          ready = dockerState(runner) !== 'stopped';
        }
        if (ready) continue;
        say('Docker did not start in time. Do these steps:');
      } else {
        say('Start Docker:');
      }
      help(state);
      await pause();
      continue;
    }

    if (state === 'no-permission') {
      say('Docker runs, but your user has no permission to use it.');
      help(state);
      throw new Error('Setup stopped: Docker permission is necessary.');
    }

    // no-compose
    say('Docker runs, but the `docker compose` command is missing.');
    help(state);
    await pause();
  }
}

/** True when nothing listens on the port on this computer. */
export function portFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, host, () => srv.close(() => resolve(true)));
  });
}

/**
 * True when the n8n at `url` has no owner account yet, false when it has one, null when we cannot tell.
 * Uses the settings that the n8n editor loads before sign-in.
 */
export async function needsOwner(url) {
  try {
    const res = await fetch(`${url}/rest/settings`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const flag = (await res.json())?.data?.userManagement?.showSetupOnFirstLoad;
    return typeof flag === 'boolean' ? flag : null;
  } catch {
    return null;
  }
}

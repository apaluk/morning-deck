#!/usr/bin/env node
// Setup: prepares Morning Deck on this computer.
//
//   npm run setup       Docker, the passwords and keys in .env, then the board starts and opens in the browser. The widgets,
//                       their connections and the board settings are set on the board itself (Edit board, the gear).
//   npm run setup:cli   the same first steps, then all integrations as questions in the terminal (--cli)
//
// The questions of --cli run in the container of the setup service (--questions): only there can they reach the sync
// service, which keeps the tokens. Like the Setup panel, they save the config in Postgres and each token through
// scripts/engine.mjs. This script does not save a token anywhere.
// You can run it again at any time: earlier answers are the defaults.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { PANELS } from './panels.mjs';
import { KINDS, migrate, prepare, seedWidgets, widgetsOf } from './widgets.mjs';
import { ROOT, writeDotEnv, readDotEnv } from './env.mjs';
import { createPrompt } from './prompt.mjs';
import { basicGet as http } from './http.mjs';
import { ensureDocker, missingSecrets, nodeProblem, openUrl, portFree, run } from './preflight.mjs';
import { boardUrl } from './board.mjs';
import { credentialStep } from './credential-step.mjs';

const CONFIG_FILE = join(ROOT, 'config.json');
let p = null;
let ask, secret, yes, say = (s = '') => console.log(s);
const usePrompt = () => { p = createPrompt(); ({ ask, secret, yes, say } = p); };
const title = (s) => say(`\n== ${s} ${'='.repeat(Math.max(0, 70 - s.length))}`);
const compose = (args, opts = {}) => run('docker', ['compose', ...args], { cwd: ROOT, ...opts });

try {
  const problem = nodeProblem();
  if (problem) throw new Error(problem);
  if (process.argv.includes('--questions')) {
    usePrompt();
    await questions();
  } else {
    usePrompt();
    say('Morning Deck setup. Press Enter to keep the value in [brackets].');
    await bootstrap();
    p.close();
    p = null;
    say = (s = '') => console.log(s);
    if (process.argv.includes('--cli')) cliInContainer();
    else openBoard();
  }
} catch (e) {
  say(`\n${e.message}`);
  process.exitCode = 1;
} finally {
  p?.close();
}

/** Docker, the passwords and keys in .env, the packages, then the services: Postgres, the tables, the board, setup and sync. */
async function bootstrap() {
  title('1. Docker');
  await ensureDocker({ say, yes, ask });
  title('2. Passwords and keys');
  ensurePasswords();
  ensureSecrets();
  await boardPort();
  title('3. Services');
  servicesStep();
}

/**
 * The passwords of Postgres and of the database roles of the board (board_ro, board_rw) are in .env (git-ignored).
 * docker-compose.yml needs them. Generates the missing ones, and sets TZ (the default time zone of the schedule).
 * An .env from before the rename has GRAFANA_DB_PASSWORD: it counts as BOARD_DB_PASSWORD (docker-compose.yml reads both).
 */
function ensurePasswords() {
  const env = readDotEnv();
  // Postgres takes the password only when it creates its data volume. The volume is the same in every checkout
  // (the fixed project name of docker-compose.yml), so a new password here would lock everything out of a database
  // that another folder made.
  if (!env.POSTGRES_PASSWORD && run('docker', ['volume', 'inspect', 'morning-deck_pg_data']).ok) {
    throw new Error('This computer already has a Morning Deck database (the Docker volume morning-deck_pg_data), but this folder has no\n'
      + 'POSTGRES_PASSWORD in .env. The password is in the .env of the folder where you ran the setup first.\n'
      + 'Run `npm run setup` in that folder, or copy its .env into this folder. See "Troubleshooting" in docs/setup.md.');
  }
  const missing = {
    POSTGRES_PASSWORD: randomBytes(24).toString('hex'),
    BOARD_DB_PASSWORD: randomBytes(24).toString('hex'),
    BOARD_RW_PASSWORD: randomBytes(24).toString('hex'),
  };
  for (const key of Object.keys(missing)) if (env[key]) delete missing[key];
  if (env.GRAFANA_DB_PASSWORD) delete missing.BOARD_DB_PASSWORD;
  if (!env.TZ) missing.TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  if (Object.keys(missing).length) {
    writeDotEnv(missing);
    say(`Saved ${Object.keys(missing).join(', ')} in .env (git-ignored).`);
  } else {
    say('The passwords in .env are there.');
  }
}

/** The tokens and keys of the services in .env (scripts/preflight.mjs → missingSecrets). A saved one is not changed. */
function ensureSecrets() {
  const missing = missingSecrets(readDotEnv());
  if (!Object.keys(missing).length) return;
  writeDotEnv(missing);
  say(`Generated ${Object.keys(missing).join(', ')}. They are saved in .env (git-ignored).`);
}

/** The port of the board on this computer (BOARD_PORT). Another program can hold the default port 3000. */
async function boardPort() {
  if (compose(['ps', '--status', 'running', '-q', 'board']).out.trim()) return;
  let port = Number(readDotEnv().BOARD_PORT || 3000);
  if (await portFree(port)) return;
  while (!(await portFree(port))) {
    say(`Another program uses port ${port}. The board needs a free port.`);
    port = Number(await ask('Port for the board', String(port + 1), {
      check: (v) => (/^\d+$/.test(v) && +v > 0 && +v < 65536 ? '' : 'Type a port number, for example 3001.'),
    }));
  }
  writeDotEnv({ BOARD_PORT: port });
}

/**
 * npm install (the packages of the tests, of `npm run board` and of the setup service, which runs from this folder), then the
 * Docker services. `db-init` runs before the board: the tables, the views and the roles. The setup service starts again,
 * so it runs the code of this folder as it is now.
 */
function servicesStep() {
  say('Installing the packages (npm install).');
  if (!run('npm', ['install', '--no-audit', '--no-fund'], { cwd: ROOT, stdio: 'inherit', timeout: 0, shell: process.platform === 'win32' }).ok) {
    throw new Error('`npm install` failed. Read the message above. Then run `npm run setup` again.');
  }
  // Linux: the setup container writes config.json as this user
  const uid = process.getuid?.();
  if (process.platform === 'linux' && uid !== undefined && uid !== 1000 && !readDotEnv().SETUP_UID) writeDotEnv({ SETUP_UID: uid, SETUP_GID: process.getgid() });
  say('Starting the services. The first start downloads the images and builds the board. This can take a few minutes.');
  // --remove-orphans: an install from before has the containers `grafana` and `n8n`
  if (!compose(['up', '-d', '--build', '--remove-orphans', 'board', 'sync'], { stdio: 'inherit', timeout: 0 }).ok
    || !compose(['up', '-d', '--force-recreate', 'setup'], { stdio: 'inherit', timeout: 0 }).ok) {
    throw new Error('The services did not start. Read the message above. Then try `docker compose up -d --build --remove-orphans`.');
  }
  say(`The board runs at ${boardUrl(readDotEnv())}.`);
}

function openBoard() {
  const dashboard = boardUrl(readDotEnv());
  say(`\nThe board: ${dashboard}\nAdd the widgets there: select "Edit board", then "Add widget". The gear is for the board settings.`);
  openUrl(dashboard);
}

/** The questions run in a new container of the setup service: it has the database and the sync service. */
function cliInContainer() {
  const args = ['run', '--rm', '--no-deps', ...(process.stdin.isTTY ? [] : ['-T']), 'setup', 'node', 'scripts/setup.mjs', '--questions'];
  const r = compose(args, { stdio: 'inherit', timeout: 0 });
  if (!r.ok) throw new Error('The setup questions stopped. Read the message above. Then run `npm run setup:cli` again.');
  openBoard();
}

/** In the setup container: the integrations as questions. The config goes to Postgres, each token to the sync service. */
async function questions() {
  const [{ connectStore, LOCAL_USER }, { createEngine }] = await Promise.all([import('./store.mjs'), import('./engine.mjs')]);
  const { sql, storeFor } = await connectStore(process.env, { mirrorFile: CONFIG_FILE });
  try {
    const store = storeFor(LOCAL_USER);
    const engine = createEngine();
    const user = LOCAL_USER;
    const previous = await store.getConfig();
    const example = JSON.parse(readFileSync(join(ROOT, 'config.example.json'), 'utf8'));
    const saved = await engine.listCredentials(user);

    title('Integrations');
    const names = Object.keys(PANELS).filter((name) => existsSync(join(ROOT, 'integrations', name, 'setup.mjs')));
    const enabled = [];
    const had = previous ? widgetsOf(previous) : [];
    for (const name of names) {
      const def = previous ? had.some((w) => KINDS[w.kind]?.integration === name) : true;
      if (await yes(`Show the integration "${PANELS[name].title}"?`, def)) enabled.push(name);
    }

    let config = migrate(structuredClone(previous ?? { schedule: example.schedule, credentials: {}, page: { ...example.page, widgets: [] } }));
    // The widgets of an integration that is off go away. The first widgets of an integration that is on come after its questions.
    config.page = { ...config.page, widgets: (config.page.widgets ?? []).filter((w) => enabled.includes(KINDS[w.kind]?.integration)) };
    config.credentials ??= {};

    for (const name of enabled) {
      title(PANELS[name].title);
      const key = PANELS[name].setup?.credential?.key ?? Object.keys(PANELS[name].credentials ?? {})[0];
      const ctx = {
        ...p, http, title,
        credential: credentialStep({ engine, user, key, saved, prompt: p }),
        viaCredential: ({ ref, url }) => engine.callWithCredential(user, { id: ref.id, url }),
      };
      const mod = await import(pathToFileURL(join(ROOT, 'integrations', name, 'setup.mjs')).href);
      const result = await mod.default(ctx, { previous: previous?.[name] ?? null, defaults: example[name], credentials: config.credentials });
      config[name] = result.config;
      Object.assign(config.credentials, result.credentials);
    }

    // The lists of an integration come from its widgets (see scripts/widgets.mjs)
    for (const name of enabled) config = seedWidgets(config, name);
    await store.saveConfig(prepare(config));
    say('\nSaved the config. The earlier version stays in the history of the database.');

    title('First sync');
    say('Fetching the data for the first time. This can take a minute.');
    const out = await engine.refresh(user).catch((e) => ({ ok: false, error: e.message }));
    say(out.ok ? 'Done.' : `The sync reported a problem: ${out.error}`);
  } finally {
    await sql.end();
  }
}

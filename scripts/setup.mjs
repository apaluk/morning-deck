#!/usr/bin/env node
// Setup: prepares Morning Deck on this computer.
//
//   npm run setup       the first steps in the terminal (only when they are necessary), then the setup page in the
//                       browser (scripts/setup-ui.mjs): panels on and off, their settings, and the deploy.
//                       The page stays on (Docker service `setup`).
//   npm run setup:cli   all steps as questions in the terminal (--cli)
//
// The steps of the terminal wizard:
// 1. Finds n8n, or starts it with Docker (docker-compose.yml). Installs and starts Docker if necessary
//    (scripts/preflight.mjs), and finds a free port.
// 2. Guides the user through the n8n owner account and the API key, and saves the key in .env (git-ignored).
// 3. Starts Postgres next to n8n (docker-compose.yml) and creates its n8n credential. The password is in .env.
//    Starts Grafana, which shows the dashboard of this data (docker-compose.yml).
// 4. Asks which panels to show. Each panel asks its own questions (panels/<name>/setup.mjs) and creates its
//    n8n credential. Tokens and keys go straight into n8n; this script does not save them anywhere.
// 5. Writes config.json, creates or updates the workflow in n8n and publishes it.
// You can run it again at any time: earlier answers are the defaults.
import { readFileSync, writeFileSync, existsSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { buildWorkflow, PANELS } from './build.mjs';
import { ROOT, n8nEnv, n8nApi, writeDotEnv, readDotEnv, listCredentials, createCredential, deployWorkflow, callWithCredential } from './n8n.mjs';
import { createPrompt } from './prompt.mjs';
import { basicGet as http } from './http.mjs';
import { ensureDocker, needsOwner, nodeProblem, openUrl, portFree, run } from './preflight.mjs';
import { writeLiveDashboard } from './grafana.mjs';

const CONFIG_FILE = join(ROOT, 'config.json');
// The terminal questions start only when they are necessary: readline would keep the setup page from stopping.
let p = null;
let ask, secret, yes, say = (s = '') => console.log(s);
const usePrompt = () => { p = createPrompt(); ({ ask, secret, yes, say } = p); };
const title = (s) => say(`\n== ${s} ${'='.repeat(Math.max(0, 70 - s.length))}`);

try {
  const problem = nodeProblem();
  if (problem) throw new Error(problem);
  if (process.argv.includes('--cli')) {
    usePrompt();
    await main();
  } else {
    await page();
  }
} catch (e) {
  say(`\n${e.message}`);
  process.exitCode = 1;
} finally {
  p?.close();
}

/** The setup page. Before it, the terminal steps for n8n, the API key and the database, when one of them is missing. */
async function page() {
  const env = n8nEnv();
  const config = existsSync(CONFIG_FILE) ? JSON.parse(readFileSync(CONFIG_FILE, 'utf8')) : null;
  const ready = config?.credentials?.postgres && env.apiKey && (await healthy(env.url)) && (await keyWorks(env.url, env.apiKey));
  if (!ready) {
    usePrompt();
    say('Morning Deck setup. The first steps are here in the terminal: n8n, its API key and the database.');
    say('After them, the setup page opens in the browser for the panels. Press Enter to keep the value in [brackets].');
    const { previous, example, dbCredential } = await bootstrap();
    const next = previous ? structuredClone(previous) : { n8n: example.n8n, credentials: {}, page: { ...example.page, panels: [] } };
    next.credentials = { ...next.credentials, postgres: dbCredential };
    if (previous) copyFileSync(CONFIG_FILE, CONFIG_FILE + '.bak');
    writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2) + '\n');
    p.close();
    p = null;
    say = (s = '') => console.log(s);
  }
  await openSetupPage();
}

/**
 * Opens the setup page. With Docker it is the service `setup` of docker-compose.yml: it stays on, and the Setup
 * button of the dashboard opens it too. The service starts again here, so it runs the code of this folder as it is
 * now. Without Docker (an n8n of your own), the page runs in this terminal until you close it.
 */
async function openSetupPage() {
  const env = readDotEnv();
  const url = `http://localhost:${env.SETUP_PORT || '5680'}`;
  if (run('docker', ['compose', 'version']).ok && env.POSTGRES_PASSWORD) {
    // Linux: the container writes .env and config.json as this user
    const uid = process.getuid?.();
    if (process.platform === 'linux' && uid !== undefined && uid !== 1000 && !env.SETUP_UID) writeDotEnv({ SETUP_UID: uid, SETUP_GID: process.getgid() });
    say('Starting the setup page (the Docker service `setup`). The first start downloads its image.');
    if (run('docker', ['compose', 'up', '-d', '--force-recreate', 'setup'], { cwd: ROOT, stdio: 'inherit', timeout: 0 }).ok) {
      for (let i = 0; i < 60; i++) {
        const ping = await fetch(`${url}/api/ping`, { signal: AbortSignal.timeout(20000) }).then((r) => (r.ok ? r.json() : null), () => null);
        if (ping) {
          // After an update from a version that loaded the dashboard from a file: Grafana drops that dashboard at a start
          if (ping.restart) {
            say('Restarting Grafana one time, so that the dashboard can be changed in Grafana.');
            run('docker', ['compose', 'restart', 'grafana'], { cwd: ROOT, stdio: 'inherit', timeout: 0 });
          }
          say(`The setup page: ${url}\nIt stays on. The Setup button of the dashboard opens it too.`);
          openUrl(url);
          return;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      say(`The setup page does not answer at ${url}. Read \`docker compose logs setup\`. If the port is in use, set SETUP_PORT in .env.`);
    }
    say('The setup page now runs in this terminal instead.');
  }
  const { startSetupUi } = await import('./setup-ui.mjs');
  await startSetupUi();
}

/** Steps 1 to 3: n8n, the API key, the database and Grafana. */
async function bootstrap() {
  const env = n8nEnv();
  const previous = existsSync(CONFIG_FILE) ? JSON.parse(readFileSync(CONFIG_FILE, 'utf8')) : null;
  const example = JSON.parse(readFileSync(join(ROOT, 'config.example.json'), 'utf8'));

  // 1. n8n
  title('1. n8n');
  let url = (await ask('n8n URL', env.url)).replace(/\/$/, '');
  if (await healthy(url)) say(`n8n runs at ${url}.`);
  else url = await startN8n(url);
  writeDotEnv({ N8N_URL: url });

  // 2. API key
  title('2. n8n API key');
  const apiKey = await apiKeyFor(url, env.apiKey);
  writeDotEnv({ N8N_API_KEY: apiKey });
  const api = n8nApi({ url, apiKey });
  const credentials = await listCredentials(api);

  // 3. Database
  title('3. Database');
  const previousCredentials = previous?.credentials ?? {};
  const dbCredential = await databaseStep(url, api, credentials, previousCredentials.postgres ?? example.credentials.postgres);
  await grafanaStep();
  return { env, previous, example, url, api, credentials, dbCredential };
}

async function main() {
  say('Morning Deck setup. Press Enter to keep the value in [brackets].');
  const { env, previous, example, url, api, credentials, dbCredential } = await bootstrap();

  // 4. Panels
  title('4. Panels');
  const names = Object.keys(PANELS);
  const enabled = [];
  for (const name of names) {
    const def = previous ? (previous.page?.panels ?? []).includes(name) : true;
    if (await yes(`Show the panel "${PANELS[name].title}"?`, def)) enabled.push(name);
  }

  const config = previous
    ? structuredClone(previous)
    : { n8n: example.n8n, credentials: {}, page: example.page };
  config.page = { panels: enabled };
  config.credentials ??= {};
  config.credentials.postgres = dbCredential;

  const ctx = { ...p, url, credential: credentialStep(api, credentials), http, title, viaCredential: (call) => callWithCredential(api, url, call) };
  for (const name of enabled) {
    title(PANELS[name].title);
    const mod = await import(pathToFileURL(join(ROOT, 'panels', name, 'setup.mjs')).href);
    const result = await mod.default(ctx, {
      previous: previous?.[name] ?? null,
      defaults: example[name],
      credentials: config.credentials,
    });
    config[name] = result.config;
    Object.assign(config.credentials, result.credentials);
  }

  // 4. Config and workflow
  title('5. Workflow');
  if (previous) copyFileSync(CONFIG_FILE, CONFIG_FILE + '.bak');
  writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2) + '\n');
  writeLiveDashboard(config);
  say(`Saved config.json${previous ? ' (the earlier version is config.json.bak)' : ''}.`);

  let workflowId = env.workflowId;
  if (workflowId) {
    const current = await api('GET', `/workflows/${workflowId}`).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
    if (!current) workflowId = '';
    else if (!(await yes(`Replace the workflow "${current.name}" (${workflowId}) with the new build?`, true))) workflowId = '';
  }
  const wf = buildWorkflow(config);
  workflowId = await deployWorkflow(api, wf, workflowId);
  writeDotEnv({ N8N_WORKFLOW_ID: workflowId });
  say(`Published "${wf.name}": ${url}/workflow/${workflowId}`);

  // 5. First fetch
  title('6. First fetch');
  const refresh = `${url}/webhook/${config.n8n.webhookPath}/refresh`;
  say('Fetching the data for the first time. This can take a minute.');
  try {
    // n8n registers the webhooks a moment after the publish. Until then, the refresh webhook answers 404.
    let res;
    for (let i = 0; i < 15; i++) {
      res = await fetch(refresh, { method: 'POST', signal: AbortSignal.timeout(180000) });
      if (res.status !== 404) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    say(res.ok ? 'Done.' : `The refresh returned HTTP ${res.status}. Open the workflow in n8n and look at the last execution.`);
  } catch (e) {
    say(`The refresh did not finish (${e.message}). The workflow fetches the data again at the next scheduled run.`);
  }
  const grafana = `http://localhost:${readDotEnv().GRAFANA_PORT || '3000'}`;
  say(`\nYour dashboard: ${grafana}\n${grafanaLogin()}`);
  say('To change a setting later, run `npm run setup` (the setup page), or edit config.json and run `npm run deploy`.');
  if (await yes('Open the dashboard in the browser now?', true)) openUrl(grafana);
}

async function healthy(url) {
  try {
    const res = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Starts n8n in Docker on this computer. Returns the n8n URL (the port can change). */
async function startN8n(url) {
  say(`n8n does not answer at ${url}.`);
  const u = new URL(url);
  if (!['localhost', '127.0.0.1'].includes(u.hostname) || u.pathname !== '/') {
    throw new Error('Start the n8n at that URL first, then run `npm run setup` again.\n'
      + 'To run n8n on this computer instead, press Enter at the "n8n URL" question.');
  }
  if (!(await yes('Run n8n on this computer in Docker?', true))) throw new Error('Start n8n first, then run `npm run setup` again.');
  await ensureDocker({ say, yes, ask });

  const compose = (...args) => run('docker', ['compose', ...args], { cwd: ROOT });
  const running = () => compose('ps', '--status', 'running', '-q').out.trim() !== '';
  let port = Number(u.port || 80);
  while (!running() && !(await portFree(port))) {
    say(`Another program uses port ${port}. n8n needs a free port.`);
    port = Number(await ask('Port for n8n', String(port + 1), {
      check: (v) => (/^\d+$/.test(v) && +v > 0 && +v < 65536 ? '' : 'Type a port number, for example 5679.'),
    }));
  }
  url = `${u.protocol}//${u.hostname}:${port}`;

  ensurePasswords();
  const tz = readDotEnv().TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  writeDotEnv({ TZ: tz, N8N_PORT: port });
  say(`Time zone for the schedule: ${tz} (TZ in .env).`);
  say('Starting n8n. The first time, Docker downloads the n8n image. This can take a few minutes.');
  if (!run('docker', ['compose', 'up', '-d', 'postgres', 'n8n'], { cwd: ROOT, stdio: 'inherit', timeout: 0 }).ok) {
    throw new Error('`docker compose up -d postgres n8n` failed. Read the message above. Then run `npm run setup` again.');
  }
  say('Waiting for n8n to start…');
  for (let i = 0; i < 90; i++) {
    if (await healthy(url)) {
      say(`n8n runs at ${url}.`);
      return url;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  say(compose('logs', '--tail', '20', 'n8n').out);
  throw new Error('n8n did not start in 3 minutes. The last lines of its log are above. Run `docker compose logs n8n` for all of it.');
}

/**
 * The passwords of Postgres and Grafana are in .env (git-ignored). docker-compose.yml needs them.
 * Generates the missing ones. Returns the Postgres password.
 */
/** The Grafana login as text for the terminal. The password is the one of .env (the first start of Grafana). */
function grafanaLogin() {
  const password = readDotEnv().GRAFANA_ADMIN_PASSWORD;
  return password
    ? `  User: admin\n  Password: ${password}\n  (Grafana asks once and keeps you logged in. If you changed the password in Grafana, use your own.)`
    : '  User: admin. The password is GRAFANA_ADMIN_PASSWORD in .env.';
}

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
    GRAFANA_DB_PASSWORD: randomBytes(24).toString('hex'),
    GRAFANA_ADMIN_PASSWORD: randomBytes(12).toString('hex'),
  };
  for (const key of Object.keys(missing)) if (env[key]) delete missing[key];
  if (Object.keys(missing).length) {
    writeDotEnv(missing);
    say(`Generated ${Object.keys(missing).join(', ')}. They are saved in .env (git-ignored).`);
  }
  return readDotEnv().POSTGRES_PASSWORD;
}

/**
 * Starts Postgres with the n8n of docker-compose.yml and uses an n8n credential for it.
 * Returns the credential reference ({ name, id }). The n8n of this compose project reaches Postgres at host `postgres`.
 */
async function databaseStep(url, api, credentials, current) {
  const password = ensurePasswords();
  const compose = (...args) => run('docker', ['compose', ...args], { cwd: ROOT });
  const managed = compose('ps', '-q', 'n8n').out.trim() !== '';
  let host = 'postgres';
  let port = 5432;
  if (managed) {
    say('Starting Postgres next to n8n. n8n restarts only if its settings changed.');
    if (!run('docker', ['compose', 'up', '-d', 'postgres', 'n8n'], { cwd: ROOT, stdio: 'inherit', timeout: 0 }).ok) {
      throw new Error('`docker compose up -d postgres n8n` failed. Read the message above. Then run `npm run setup` again.');
    }
    for (let i = 0; i < 30 && !compose('exec', '-T', 'postgres', 'pg_isready', '-U', 'morning_deck').ok; i++) {
      await new Promise((r) => setTimeout(r, 2000));
    }
    for (let i = 0; i < 90 && !(await healthy(url)); i++) await new Promise((r) => setTimeout(r, 2000));
  } else {
    say('This n8n does not run from docker-compose.yml here. Use a Postgres that this n8n can reach.');
    host = await ask('Postgres host', 'postgres');
    port = Number(await ask('Postgres port', '5432'));
  }
  const { ref } = await credentialStep(api, credentials)({
    type: 'postgres',
    defaultName: 'Morning Deck DB',
    current,
    collect: async () => ({ host, port, database: 'morning_deck', user: 'morning_deck', password, ssl: 'disable' }),
  });
  return ref;
}

/**
 * Grafana shows the database in a dashboard (grafana/). It needs the Postgres of docker-compose.yml.
 * Starts it. Its passwords are in .env (ensurePasswords).
 */
async function grafanaStep() {
  const compose = (...args) => run('docker', ['compose', ...args], { cwd: ROOT });
  if (!compose('ps', '-q', 'postgres').out.trim()) {
    say('Grafana needs the Postgres of docker-compose.yml. It does not run here, so the setup does not start Grafana.');
    say('Point a Grafana of your own at your database: see db/grafana.sql and grafana/.');
    return;
  }
  ensurePasswords();
  say('Starting Grafana. The first start downloads the image and can take some minutes.');
  writeLiveDashboard();
  // `setup`: the always-on setup page. It also puts the dashboard into Grafana (scripts/grafana-sync.mjs).
  if (!run('docker', ['compose', 'up', '-d', '--build', 'grafana', 'setup'], { cwd: ROOT, stdio: 'inherit', timeout: 0 }).ok) {
    throw new Error('`docker compose up -d --build grafana setup` failed. Read the message above. Then run `npm run setup` again.');
  }
  const port = readDotEnv().GRAFANA_PORT || '3000';
  say(`Grafana runs at http://localhost:${port}.\n${grafanaLogin()}`);
}

async function keyWorks(url, key) {
  try {
    await n8nApi({ url, apiKey: key })('GET', '/workflows?limit=1');
    return true;
  } catch {
    return false;
  }
}

async function apiKeyFor(url, current) {
  const works = (key) => keyWorks(url, key);
  if (current && (await works(current))) {
    say('The API key in .env works.');
    return current;
  }
  if (current) say('n8n does not accept the API key in .env. It was deleted or it expired. Create a new key.');

  // A new n8n has no owner account. The API key page needs one.
  while (await needsOwner(url)) {
    say('This n8n is new. Create the owner account (the n8n administrator):');
    say(`  1. Open ${url}/setup. The browser opens it now.`);
    say('  2. Type your email, name and a password. Keep the password: n8n asks for it when you sign in.');
    say('     The account stays on this computer. n8n does not send an email.');
    say('  3. n8n can ask some questions and offer a free license key. You can skip them.');
    openUrl(`${url}/setup`);
    await waitForUser();
  }

  say('Create an n8n API key. The wizard uses it to create the credentials and the workflow:');
  say(`  1. Open ${url}/settings/api. The browser opens it now. If n8n asks, sign in.`);
  say('  2. Select "Create an API key". Type a label, for example "Morning Deck".');
  say('  3. Set "Expiration" to "No expiration". A key that expires stops `npm run deploy` later.');
  say('  4. Select "Save" and copy the key. n8n shows the key only one time.');
  openUrl(`${url}/settings/api`);
  for (;;) {
    const key = await secret('Paste the API key');
    if (await works(key)) {
      say('  The key works. It is saved in .env (git-ignored).');
      return key;
    }
    say('  n8n does not accept this key. Copy all of it again. It is a long text that starts with "ey".');
  }
}

async function waitForUser() {
  const a = await ask('Press Enter when this is done (type q to stop)', '', { required: false });
  if (a.toLowerCase() === 'q') throw new Error('Setup stopped. Run `npm run setup` again to continue.');
}

/** ctx.credential(): use an n8n credential of this type, or create one with the panel's collect(). */
function credentialStep(api, all) {
  return async ({ type, defaultName, current, collect }) => {
    const existing = all.filter((c) => c.type === type);
    if (existing.length) {
      const items = [...existing.map((c) => `Use the n8n credential "${c.name}"`), 'Create a new credential'];
      const known = existing.findIndex((c) => c.id === current?.id || (!current?.id && c.name === (current?.name ?? current)));
      const i = await p.choose('Credential', items, { def: String((known >= 0 ? known : existing.length) + 1) });
      if (i < existing.length) return { ref: { name: existing[i].name, id: existing[i].id }, data: null };
    }
    const data = await collect();
    const name = await ask('Name of the new n8n credential', defaultName);
    const ref = await createCredential(api, { name, type, data });
    all.push({ ...ref, type });
    say(`  Created the n8n credential "${ref.name}".`);
    return { ref, data };
  };
}

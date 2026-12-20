// Row security of the board views (db/board-end.sql), in a throwaway Postgres with the demo data of user `local`.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import postgres from 'postgres';
import { buildWorkflow } from '../scripts/build.mjs';
import { exampleConfig } from './harness.mjs';
import { available, startDemoDb, RO_PASSWORD } from './board-db.mjs';

let db;
after(() => db?.stop?.());

test('row security: every board view is security_invoker; a user sees only its rows; no user id gives no rows', { skip: !available && 'Docker is not available' }, async (t) => {
  db = await startDemoDb();
  if (!db.port) return t.skip(db.why);
  const ro = postgres({ host: '127.0.0.1', port: db.port, user: 'board_ro', password: RO_PASSWORD, database: 'morning_deck', onnotice: () => {} });
  after(() => ro.end());
  // as the user (null: no user id at all)
  const as = (user, fn) => ro.begin(async (tx) => {
    if (user !== null) await tx.unsafe("SELECT set_config('app.user_id', $1, true)", [user]);
    return fn(tx);
  });

  const views = (await as('local', (tx) => tx.unsafe("SELECT relname FROM pg_class WHERE relkind = 'v' AND relnamespace = 'public'::regnamespace AND relname LIKE 'board\\_%' ORDER BY 1"))).map((r) => r.relname);
  assert.ok(views.length >= 10, 'the board views exist');
  const plain = await as('local', (tx) => tx.unsafe(`SELECT relname FROM pg_class WHERE relkind = 'v' AND relnamespace = 'public'::regnamespace AND relname LIKE 'board\\_%'
    AND NOT ('security_invoker=on' = ANY (COALESCE(reloptions, '{}')))`));
  assert.deepEqual(plain.map((r) => r.relname), [], 'every board_* view is security_invoker');

  const counts = (user) => as(user, async (tx) => Object.fromEntries(await Promise.all(views.map(async (v) => [v, Number((await tx.unsafe(`SELECT count(*) AS n FROM ${v}`))[0].n)]))));
  const owner = Object.fromEntries(views.map((v) => [v, Number(db.sql(`SELECT count(*) FROM ${v}`))]));
  const local = await counts('local');
  assert.deepEqual(local, owner, 'local sees the same rows as the owner sees (all rows are local)');
  assert.ok(Object.values(local).some((n) => n > 0));

  // a second user with its own PR snapshot: it sees that and nothing of `local`
  db.sql("INSERT INTO app_user (id, issuer, subject) VALUES ('u2', 'test', 'u2')");
  const store = Object.fromEntries(buildWorkflow(exampleConfig).nodes.filter((n) => n.type === 'n8n-nodes-base.postgres').map((n) => [n.name, n.parameters.query]));
  const prs = { generatedAt: new Date().toISOString(), repos: [{ org: 'o', project: 'p', repo: 'r', errors: [], mine: [], review: [] }] };
  db.sql(store['Store PRs'].replaceAll('$2', "'u2'").replaceAll('$1', `'${JSON.stringify(prs)}'`));
  const two = await counts('u2');
  for (const v of views) assert.ok(two[v] <= local[v], `${v}: u2 does not see more than local`);
  assert.equal(await as('u2', async (tx) => Number((await tx.unsafe("SELECT count(*) AS n FROM panel_state WHERE user_id = 'local'"))[0].n)), 0, 'u2 sees no snapshot row of local');
  assert.equal(await as('u2', async (tx) => Number((await tx.unsafe('SELECT count(*) AS n FROM panel_state'))[0].n)), 1);
  assert.equal(await as('local', async (tx) => Number((await tx.unsafe('SELECT count(*) AS n FROM panel_state'))[0].n)), 8);
  const nothing = await counts('nobody');
  const bare = await counts(null);
  assert.deepEqual(bare, nothing, 'no user id is the same as a user without data');
  for (const v of ['board_prs', 'board_incidents', 'board_pipeline_runs', 'board_play_releases', 'board_play_log', 'board_crash_issues']) {
    if (v in nothing) assert.equal(nothing[v], 0, `${v}: no rows for a user without data`);
  }

  // outside the views: no user id, no rows; the tables of the logs too
  for (const table of ['panel_state', 'play_release_log', 'play_rollout_log']) {
    assert.equal(await as(null, async (tx) => Number((await tx.unsafe(`SELECT count(*) AS n FROM ${table}`))[0].n)), 0, `${table}: no user id, no rows`);
  }
  assert.ok(await as('local', async (tx) => Number((await tx.unsafe('SELECT count(*) AS n FROM play_release_log'))[0].n)) > 0);
  // board_ro cannot see the settings tables
  await assert.rejects(as('local', (tx) => tx.unsafe('SELECT * FROM user_config')), /permission denied/);
});

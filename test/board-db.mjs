// A throwaway Postgres container with the schema, the views, the role board_ro and the demo data (test/fixtures), for the
// tests of the board. Needs Docker: `available` tells. The port of the container is published on 127.0.0.1 only.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { buildWorkflow } from '../scripts/build.mjs';
import { boardSql } from '../scripts/db-views.mjs';
import { ROOT, exampleConfig } from './harness.mjs';
import { migrate } from './migrate.mjs';

const HOUR = 3600000;
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
// Moves the history of a demo app in time so that its last hourly point is the current hour and its last daily point is today.
function retime(app, clock) {
  const hourEnd = Math.floor(clock / HOUR) * HOUR;
  const dayEnd = Math.floor(clock / DAY) * DAY;
  const shift = (points, end, step) => points.map((p, i) => ({ ...p, t: iso(end - (points.length - 1 - i) * step) }));
  const { history, latest } = app;
  return { ...app, history: { hour: shift(history.hour, hourEnd, HOUR), day: shift(history.day, dayEnd, DAY) }, latest: { ...latest, history: { ...latest.history, hour: shift(latest.history.hour, hourEnd, HOUR), day: shift(latest.history.day, dayEnd, DAY) } } };
}

const docker = (args, input) => spawnSync('docker', args, { encoding: 'utf8', input, timeout: 120000 });
export const available = docker(['info']).status === 0;
export const RO_PASSWORD = 'ro-test';
export const SYNC_PASSWORD = 'sync-test';

/** Starts the container and loads the demo data. Returns { port, psql(user, text), query(text), stop() }, or null (and why) if it cannot start. */
export async function startDemoDb() {
  const name = `morning-deck-board-test-${randomBytes(4).toString('hex')}`;
  const run = docker(['run', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD=test', '-e', 'POSTGRES_USER=morning_deck', '-e', 'POSTGRES_DB=morning_deck', 'postgres:16-alpine']);
  if (run.status !== 0) return { why: `cannot start postgres:16-alpine: ${run.stderr.trim()}` };
  const stop = () => docker(['rm', '-f', '-v', name]);
  const psql = (user, text, vars = []) => docker(['exec', '-i', '-e', `PGPASSWORD=${RO_PASSWORD}`, '-e', 'PGOPTIONS=-c app.user_id=local', name, 'psql', '-h', '127.0.0.1', '-U', user, '-d', 'morning_deck', '-v', 'ON_ERROR_STOP=1', ...vars, '-q', '-t', '-A', '-F', '|'], text);
  const sql = (text, user = 'morning_deck', vars) => {
    const r = psql(user, text, vars);
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  let ready = 0;
  for (let i = 0; i < 60 && ready < 2; i++) {
    ready = psql('morning_deck', 'select 1').status === 0 ? ready + 1 : 0;
    if (ready < 2) await new Promise((r) => setTimeout(r, 1000));
  }
  if (ready < 2) { stop(); return { why: 'postgres did not start' }; }
  migrate(name);
  sql(boardSql(), 'morning_deck', ['-v', `board_password=${RO_PASSWORD}`, '-v', 'board_rw_password=rw-test', '-v', `board_sync_password=${SYNC_PASSWORD}`]);

  const demo = JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', 'demo-data.json'), 'utf8'));
  const store = Object.fromEntries(buildWorkflow(exampleConfig).nodes.filter((n) => n.type === 'n8n-nodes-base.postgres').map((n) => [n.name, n.parameters.query]));
  const withData = (query, data) => query.replaceAll('$2', "'local'").replaceAll('$1', `'${JSON.stringify(data).replaceAll("'", "''")}'`);
  const now = new Date().toISOString();
  const { crash, incidents, honeycomb, sprint, play, pipelines, github, ...prs } = demo;
  sql(withData(store['Store PRs'], { ...prs, generatedAt: now }));
  sql(withData(store['Store incidents'], { ...incidents, generatedAt: now }));
  sql(withData(store['Store honeycomb'], { ...honeycomb, generatedAt: now }));
  // the demo sprint has fixed dates: move them so that the sprint ends in 1 day (the brief shows it in its last 2 days)
  const sprintShift = Date.now() + 86400000 - Date.parse(sprint.boards[0].sprint.endDate);
  const resprint = (s) => ({ ...s, startDate: iso(Date.parse(s.startDate) + sprintShift), endDate: iso(Date.parse(s.endDate) + sprintShift) });
  sql(withData(store['Store sprint'], { ...sprint, generatedAt: now, boards: sprint.boards.map((b) => ({ ...b, sprint: resprint(b.sprint) })) }));
  // the demo runs are from the past: move them so that the newest run finished 2 hours ago
  const shift = Date.now() - Date.parse('2026-11-22T10:00:00Z');
  const move = (t) => (t ? iso(Date.parse(t) + shift) : t);
  sql(withData(store['Store pipelines'], { ...pipelines, generatedAt: now, runs: pipelines.runs.map((r) => ({ ...r, startedAt: move(r.startedAt), finishedAt: move(r.finishedAt) })) }));
  // the demo GitHub data is from the same past: the same move
  const moveAll = (v) => (Array.isArray(v) ? v.map(moveAll) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, ['createdAt', 'updatedAt', 'requestedAt', 'startedAt', 'finishedAt'].includes(k) ? move(x) : moveAll(x)])) : v);
  sql(withData(store['Store GitHub'], { ...moveAll(github), generatedAt: now }));
  sql(withData(store['Store Crashlytics'], { ...crash, generatedAt: now, apps: crash.apps.map((a) => retime(a, Date.now())) }));
  sql(withData(store['Store Play'], { ...play, generatedAt: now }));

  const mapped = docker(['port', name, '5432/tcp']).stdout.trim().split('\n')[0];
  const port = Number(mapped.slice(mapped.lastIndexOf(':') + 1));
  return { port, psql, sql, stop };
}

/**
 * The widgets of the demo board: every widget selects everything that the demo data has (so the cards show the demo
 * rows). packages: more Google Play packages that a test stores.
 */
export function demoWidgets(packages = []) {
  const demo = JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', 'demo-data.json'), 'utf8'));
  const appId = demo.crash.apps[0].appId;
  const crash = (scope) => ({ scope, apps: [{ appId }, { appId: 'ios-app' }], limits: { crashFreeMin: 90, anrMax: 1, days: 7 } });
  return [
    { id: 'crash-all', kind: 'crash', settings: crash('all') },
    { id: 'crash-release', kind: 'crash', settings: crash('release') },
    { id: 'prs', kind: 'prs', settings: { repos: demo.repos.map((r) => ({ org: r.org, project: r.project, label: r.label })) } },
    { id: 'pipelines', kind: 'pipelines', settings: { definitions: demo.pipelines.pipelines.map((p) => ({ org: p.org, project: p.project, definitionId: p.id, label: p.label })), limits: { failWarn: 0.1, failBad: 0.25 } } },
    { id: 'incidents', kind: 'incidents', settings: { queues: [{ serviceDesk: 'SD', queueId: 1 }] } },
    { id: 'play', kind: 'play', settings: { apps: [...demo.play.apps.map((a) => a.packageName), ...packages].map((packageName) => ({ packageName })), limits: { stalledDays: 3 } } },
    { id: 'sprint', kind: 'sprint', settings: { boards: [{ jql: demo.sprint.boards[0].jql }] } },
    { id: 'hc-slos', kind: 'hc-slos', settings: {} },
    { id: 'gh-prs', kind: 'gh-prs', settings: { repos: demo.github.repos.map((r) => ({ owner: r.owner, repo: r.repo })), limits: { reviewWaitHours: 24 } } },
    { id: 'gh-actions', kind: 'gh-actions', settings: { workflows: demo.github.workflows.map((w) => ({ owner: w.owner, repo: w.repo, workflow: w.workflow, branch: w.branch })), limits: { failWarn: 0.1, failBad: 0.25 } } },
    { id: 'hc-queries', kind: 'hc-queries', settings: { queries: demo.honeycomb.queries.map((q) => ({ label: q.label })) } },
  ];
}

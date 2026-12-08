#!/usr/bin/env node
// Builds the Grafana dashboard grafana/dashboards/morning-deck.json.
//
//   npm run grafana
//
// Edit this file, not the JSON: test/grafana.test.mjs checks that the JSON is up to date.
// Layout (one 1440 x 900 screen): the brief (what needs you now), then the rows Crashlytics, Pull requests with
// Pipelines and Incidents, and Honeycomb. All panels are cards (Business Text panels): their
// templates, styles (light and dark) and helpers are in grafana/cards. The queries read only the views of
// db/grafana.sql.
// The range chooser (grafana/cards/range.hbs) sets the hidden variable `range`. The Crashlytics graphs show that
// range: hourly points up to 7 days, daily points for 30 and 90 days (see rangeSeries).
// Crashlytics thresholds: from config.json through the snapshot (see cfMin and anrMax below).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './n8n.mjs';

export const DASHBOARD_FILE = join(ROOT, 'grafana', 'dashboards', 'morning-deck.json');
const DS = { type: 'grafana-postgresql-datasource', uid: 'morning-deck-pg' };
// The title of the Pipelines card: "Pipelines · Android CI · iOS CI", or "Pipelines" without pipelines.
const PIPELINES_TITLE = "SELECT 'Pipelines' || COALESCE(' · ' || string_agg(pipeline, ' · ' ORDER BY pipeline), '') AS title FROM grafana_pipelines";
// The thresholds come from config.json (crashlytics.crashFreeMin and anrMax), through the snapshot: the columns
// crash_free_min and anr_max of grafana_crash_apps. They color the numbers, draw the red line of the graphs and make the
// alerts of the brief. These defaults (as config.example.json) are used only when the snapshot has no value.
const CRASH_FREE_MIN = 90;
const ANR_MAX = 1;
const cfMin = (alias) => `COALESCE(${alias}.crash_free_min, ${CRASH_FREE_MIN})`;
const anrMax = (alias) => `COALESCE(${alias}.anr_max, ${ANR_MAX})`;
const BRIEF_MAX = 8;
// The range chooser: [value, name]. The value goes into `interval '${range}'` in SQL. 90 days is the limit of the
// Crashlytics API.
const RANGES = [['24h', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days']];
const RANGE_DEFAULT = '7d';
// The name of the chosen range in SQL, for example 'last 7 days'
const rangeName = `CASE '\${range}' ${RANGES.map(([v, t]) => `WHEN '${v}' THEN '${t.toLowerCase()}'`).join(' ')} END`;
const ACTION_URL = 'http://localhost:5678/webhook/morning-deck/action';
// Target branches that the PR table does not show
const DEFAULT_BRANCHES = ['develop', 'main', 'master'];

const target = (rawSql, format = 'table', refId = 'A') => ({ refId, datasource: DS, editorMode: 'code', format, rawQuery: true, rawSql: rawSql.trim() });
let nextId = 1;
const panel = (type, title, [x, y, w, h], rest) => ({ id: nextId++, type, title, gridPos: { x, y, w, h }, datasource: DS, ...rest });

// ---- Business Text cards (grafana/cards) --------------------------------------------------------------------
const CARDS = join(ROOT, 'grafana', 'cards');
const readCard = (file) => readFileSync(join(CARDS, file), 'utf8');
// Templates go through Markdown: no indentation, no blank lines, or Markdown makes code blocks and paragraphs.
const squash = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean).join('');
const BT = 'marcusolsson-dynamictext-panel';

// A template can use __PANEL__: the id of its own panel (for the link that opens the panel view).
function card(pos, sql, file, { title = '', empty = 'Nothing here.', emptyFile, transparent = false, afterRender = '' } = {}) {
  const p = panel(BT, title, pos, {
    transparent,
    targets: [target(sql)],
    fieldConfig: { defaults: {}, overrides: [] },
    options: {
      renderMode: 'allRows',
      content: squash(readCard(file)),
      defaultContent: emptyFile ? squash(readCard(emptyFile)) : `<div class="mdk {{mode}} muted" style="padding:8px">${empty}</div>`,
      helpers: readCard('helpers.js'),
      styles: readCard('cards.css'),
      afterRender, externalStyles: [], contentPartials: [], editors: [],
      editor: { format: 'auto', language: 'html' }, wrap: false, status: '',
    },
  });
  p.options.content = p.options.content.replaceAll('__PANEL__', String(p.id));
  return p;
}

const tone = (col, good) => `CASE WHEN ${col} IS NULL THEN 'none' WHEN ${good} THEN 'good' ELSE 'bad' END`;
// The step of the Crashlytics graphs: hourly up to 7 days; daily above. `young` is a boolean SQL expression: a release
// with fewer than 7 daily points uses the hourly points in every range, so its graph is full.
const shortRange = "interval '${range}' <= interval '7 days'";
const stepOf = (young) => `CASE WHEN ${shortRange}${young ? ` OR ${young}` : ''} THEN 'hour' ELSE 'day' END`;
const daysAgo = (col) => `CASE WHEN now() - ${col} < interval '1 day' THEN 'today' WHEN now() - ${col} < interval '2 days' THEN '1 day' ELSE extract(day FROM now() - ${col})::int || ' days' END`;

export function buildDashboard() {
  nextId = 1;
  const panels = [];

  // Grid: the brief is a column on the left (x 0-5). Crashlytics, pull requests and incidents are on the right (x 6-23).
  // Grafana rows are always as wide as the grid, so the right side has panel titles, not rows.
  const L = 6;
  const H = 19; // the height of the screen

  // ---- The brief: always visible, on the left --------------------------------------------------------------
  panels.push(card([0, 0, L, H], `
WITH latest AS (
  SELECT app, crash_free_users, anr_rate, version AS latest_version, release_anr_rate AS latest_anr_rate,
         ${cfMin('a')} AS cf_min, ${anrMax('a')} AS anr_max FROM grafana_crash_apps a
), review AS (
  SELECT count(*) AS n, (array_agg(title ORDER BY created_at))[1] AS oldest, min(created_at) AS since
  FROM grafana_prs WHERE list = 'review' AND needs_me AND NOT is_draft
), pipes AS (
  SELECT p.pipeline, p.url, p.fail_warn, p.fail_bad,
         count(*) FILTER (WHERE r.result = 'failed') AS failed, count(*) FILTER (WHERE r.result = 'succeeded') AS ok
  FROM grafana_pipelines p
  LEFT JOIN grafana_pipeline_runs r ON r.pipeline_id = p.pipeline_id AND r.pipeline = p.pipeline AND r.finished_at > now() - interval '\${range}'
  GROUP BY p.pipeline, p.pipeline_id, p.url, p.fail_warn, p.fail_bad
), items AS (
  SELECT 1 AS sev, '!' AS icon, key || ' breached its SLA' AS title, title || ' · ' || bucket AS sub, url, 'bad' AS tone, COALESCE(sla_remaining_ms, 0) AS ord
  FROM grafana_incidents WHERE sla_state = 'breached'
  UNION ALL
  SELECT 1, '✕', 'Build failed: ' || title, repo || ' · ' || COALESCE(failed_step, 'see the build'), COALESCE(build_url, url), 'bad', 0
  FROM grafana_prs WHERE list = 'mine' AND build_state = 'failed' AND NOT is_draft
  UNION ALL
  SELECT 1, '?', 'No fresh data: ' || panel, COALESCE(source, '') || ' · ' || left(message, 90), NULL, 'bad', 0 FROM grafana_errors
  UNION ALL
  SELECT 1, '?', 'No data yet', 'The n8n workflow has not saved any data. Run it once.', NULL, 'bad', 0
  WHERE NOT EXISTS (SELECT 1 FROM grafana_updates)
  UNION ALL
  SELECT 2, '◷', 'Old data: ' || panel, 'The last n8n run was ' || ${daysAgo('generated_at').replace("'today'", "extract(hour FROM now() - generated_at)::int || ' hours'")} || ' ago', NULL, 'warn', 0
  FROM grafana_updates WHERE generated_at < now() - interval '2 hours'
  UNION ALL
  SELECT 1, '▲', 'SLO burn alert: ' || name, COALESCE('Budget left: ' || round(budget_remaining, 1) || '% · ', '') || COALESCE(burn_alerts, 'Honeycomb'), url, 'bad', 0
  FROM grafana_honeycomb_slos WHERE state = 'triggered'
  UNION ALL
  SELECT 1, '↯', 'Crash-free users at ' || round(crash_free_users, 2) || '%', app || ' · below ' || cf_min || '%', NULL, 'bad', 0
  FROM latest WHERE crash_free_users <= cf_min
  UNION ALL
  SELECT 2, '◷', key || ' is due in ' || sla_remaining, title || ' · ' || bucket, url, 'warn', sla_remaining_ms
  FROM grafana_incidents WHERE sla_state = 'due soon'
  UNION ALL
  SELECT 2, '↯', 'ANR rate is ' || round(anr_rate, 2) || '%, above ' || anr_max || '%',
         app || COALESCE(' · release ' || regexp_replace(latest_version, '-[0-9a-f]{6,}$', '') || ' at ' || round(latest_anr_rate, 2) || '%', ''), NULL, 'warn', 0
  FROM latest WHERE anr_rate > anr_max
  UNION ALL
  SELECT CASE WHEN failed::numeric / (ok + failed) >= fail_bad THEN 1 ELSE 2 END, '✕',
         pipeline || ': ' || round(failed * 100.0 / (ok + failed)) || '% of runs failed',
         failed || ' of ' || (ok + failed) || ' runs · ' || ${rangeName}, url,
         CASE WHEN failed::numeric / (ok + failed) >= fail_bad THEN 'bad' ELSE 'warn' END, -round(failed * 1000.0 / (ok + failed))
  FROM pipes WHERE failed >= 1 AND failed::numeric / (ok + failed) >= fail_warn
  UNION ALL
  SELECT 3, '✓', 'Merge “' || title || '”', repo || ' · ' || approvals || ' approvals', url, 'good', 0
  FROM grafana_prs WHERE list = 'mine' AND ready
  UNION ALL
  SELECT 3, '◉', CASE WHEN n = 1 THEN '1 pull request waits for your review' ELSE n || ' pull requests wait for your review' END,
         'Oldest: ' || oldest || ' · ' || ${daysAgo('since')}, NULL, 'warn', 0
  FROM review WHERE n > 0
  UNION ALL
  SELECT 4, '+', CASE WHEN count(*) = 1 THEN '1 unassigned incident' ELSE count(*) || ' unassigned incidents' END,
         'Nobody owns them yet', NULL, 'info', 0
  FROM grafana_incidents WHERE bucket = 'unassigned' HAVING count(*) > 0
)
SELECT icon, title, sub, url, tone, count(*) OVER () AS total FROM items ORDER BY sev, ord, title LIMIT ${BRIEF_MAX}`, 'brief.hbs', { emptyFile: 'brief-empty.hbs', transparent: true, afterRender: readCard('refresh.js') }));

  let y = 0;

  // ---- The range chooser: a segmented control above the Crashlytics cards -----------------------------------
  // It reads the current value of the hidden variable `range` and sets it again on a click (grafana/cards/range.js).
  panels.push(card([L, y, 24 - L, 2], "SELECT '${range}' AS range", 'range.hbs', { transparent: true, afterRender: readCard('range.js') }));
  y += 2;

  // ---- Crashlytics: all versions and the latest release, side by side ---------------------------------------
  // Each card has 4 numbers and 2 small graphs (grafana/cards/charts.js draws them; Grafana graphs zoom and cannot
  // be inside a card). *Top crashes* opens the panel view, where the card also shows the top crashes.
  const issuesJson = (kind) => `(SELECT COALESCE(json_agg(json_build_object('title', i.title, 'sub', i.subtitle, 'url', i.url, 'users', i.users, 'events', i.events) ORDER BY i.rank), '[]')
         FROM grafana_crash_issues i WHERE i.app = a.app AND i.kind = '${kind}')`;
  // The points of the chosen range ('all' = all versions, 'release' = the latest release). It does not use $__timeFilter:
  // the range chooser sets the variable, and the time range of the dashboard stays hidden.
  const young = "h.young";
  const rangeSeries = (scope, col) => `(SELECT COALESCE(json_agg(json_build_array(round(extract(epoch FROM h.t) * 1000), h.${col}) ORDER BY h.t), '[]')
         FROM grafana_crash_history h WHERE h.app = a.app AND h.scope = '${scope}' AND h.${col} IS NOT NULL
           AND h.t > now() - interval '\${range}' AND h.granularity = ${stepOf(scope === 'release' ? young : '')})`;
  // The subtitle of the graphs, for example "last 30 days, daily"
  const rangeText = (scope) => `CASE '\${range}' ${RANGES.map(([v, t]) => `WHEN '${v}' THEN '${t.toLowerCase()}'`).join(' ')} END || ', ' || CASE WHEN ${scope === 'release'
    ? `${shortRange} OR EXISTS (SELECT 1 FROM grafana_crash_history y WHERE y.app = a.app AND y.scope = 'release' AND y.young)` : shortRange} THEN 'hourly' ELSE 'daily' END`;
  // The card numbers: the totals of the chosen range (distinct users in the whole range, not a sum of the points)
  const totalsJoin = (scope) => `LEFT JOIN grafana_crash_totals t ON t.app = a.app AND t.scope = '${scope}' AND t.range = '\${range}'`;
  const charts = readCard('charts.js');
  // The red line of the graphs: the same thresholds as the colors
  const limits = `${cfMin('a')} AS users_limit, ${anrMax('a')} AS anr_limit`;
  const half = (24 - L) / 2;
  panels.push(
    card([L, y, half, 7], `
SELECT a.app, (SELECT count(*) FROM grafana_crash_apps) > 1 AS many,
       t.crash_free_users AS users, t.crash_free_sessions AS sessions, t.anr_rate AS anr, t.users AS people, ${rangeName} AS numbers_range,
       ${tone('t.crash_free_users', `t.crash_free_users > ${cfMin('a')}`)} AS users_tone,
       ${tone('t.crash_free_sessions', `t.crash_free_sessions > ${cfMin('a')}`)} AS sessions_tone,
       ${tone('t.anr_rate', `t.anr_rate <= ${anrMax('a')}`)} AS anr_tone,
       ${rangeSeries('all', 'crash_free_users')} AS users_series, ${rangeSeries('all', 'anr_rate')} AS anr_series, ${limits}, ${rangeText('all')} AS range_text,
       ${issuesJson('all')} AS crashes
FROM grafana_crash_apps a ${totalsJoin('all')} ORDER BY a.app`, 'crash-card.hbs', { title: 'Crashlytics · all versions', empty: 'No Crashlytics data yet.', afterRender: charts }),
    card([L + half, y, half, 7], `
SELECT a.app, (SELECT count(*) FROM grafana_crash_apps) > 1 AS many,
       regexp_replace(a.version, '-[0-9a-f]{6,}$', '') AS version,
       t.crash_free_users AS users, t.crash_free_sessions AS sessions, t.anr_rate AS anr, t.users AS people, ${rangeName} AS numbers_range,
       ${tone('t.crash_free_users', `t.crash_free_users > ${cfMin('a')}`)} AS users_tone,
       ${tone('t.crash_free_sessions', `t.crash_free_sessions > ${cfMin('a')}`)} AS sessions_tone,
       ${tone('t.anr_rate', `t.anr_rate <= ${anrMax('a')}`)} AS anr_tone,
       ${rangeSeries('release', 'crash_free_users')} AS users_series, ${rangeSeries('release', 'anr_rate')} AS anr_series, ${limits}, ${rangeText('release')} AS range_text,
       ${issuesJson('top')} AS crashes, ${issuesJson('new')} AS fresh
FROM grafana_crash_apps a ${totalsJoin('release')} WHERE a.version IS NOT NULL ORDER BY a.app`, 'crash-card.hbs', { title: 'Crashlytics · latest release', empty: 'No release data yet.', afterRender: charts }),
  );
  y += 7;

  // ---- Pull requests, pipelines and incidents, side by side ------------------------------------------------
  // The PR card shows 3 counts; a click opens the panel view with a table per repo (only repos with PRs for me).
  // The PR card and the Pipelines card share the left half.
  const pipeW = Math.ceil(half / 2);
  const prW = half - pipeW;
  panels.push(card([L, y, prW, 5], `
SELECT repo, list, title, url, author, is_draft, has_conflicts,
       CASE WHEN target_branch = ANY (ARRAY[${DEFAULT_BRANCHES.map((b) => `'${b}'`).join(', ')}]) THEN NULL ELSE NULLIF(target_branch, '') END AS target,
       build_state, failed_step, build_url, unresolved_comments, comments, reviewer_votes, action, ready, problem,
       (list = 'review' AND needs_me AND NOT is_draft) AS to_review,
       round(extract(epoch FROM last_push_at) * 1000) AS push_ms, round(extract(epoch FROM created_at) * 1000) AS created_ms,
       round(extract(epoch FROM generated_at) * 1000) AS updated_ms
FROM grafana_prs
ORDER BY repo, list, CASE WHEN list = 'review' THEN created_at END NULLS LAST, last_push_at DESC NULLS LAST`, 'prs.hbs', { title: 'Pull requests', empty: 'No open pull requests for you.', afterRender: readCard('pr-actions.js') }));
  // Pipelines: right of the PR card, in the half of the PR card (pipeW of half). A ring shows the newest runs, with
  // the failure rate of the chosen range; a click opens the panel view with the run list and the filter chips
  // (grafana/cards/pipeline-filter.js draws the ring and runs the chips).
  panels.push(card([L + prW, y, pipeW, 5], `
SELECT p.pipeline, p.url, p.project_url, p.org, p.project, p.fail_warn, p.fail_bad, ${rangeName} AS range_text,
       r.run_id, r.number, r.result, r.partial, r.branch, r.requested_by, r.duration_s, r.url AS run_url,
       left(r.commit_sha, 7) AS commit_short, r.commit_message, r.commit_author, r.commit_url, r.failed_step, r.failed_message,
       (SELECT count(*) FROM grafana_pipelines) > 1 AS many,
       round(extract(epoch FROM r.finished_at) * 1000) AS finished_ms, round(extract(epoch FROM p.generated_at) * 1000) AS updated_ms
FROM grafana_pipelines p
LEFT JOIN grafana_pipeline_runs r ON r.pipeline_id = p.pipeline_id AND r.pipeline = p.pipeline AND r.finished_at > now() - interval '\${range}'
ORDER BY r.finished_at DESC NULLS LAST, p.pipeline`, 'pipelines.hbs', { title: '${pipelines_title}', empty: 'No pipelines selected yet.', afterRender: readCard('pipeline-filter.js') }));
  panels.push(card([L + half, y, half, 5], `
SELECT i.key, i.title, i.url,
       CASE i.sla_state WHEN 'due soon' THEN 'soon' ELSE i.sla_state END AS state,
       CASE WHEN i.sla_state = 'breached' THEN replace(COALESCE(i.sla_remaining, ''), '-', '') || ' over'
            WHEN i.sla_state = 'paused' THEN COALESCE(i.sla_remaining, '–') || ' · paused'
            WHEN i.sla_state = 'none' THEN 'no SLA' ELSE i.sla_remaining END AS time_left,
       q.queue,
       (SELECT count(*) FROM grafana_incidents WHERE bucket = 'unassigned') AS unassigned,
       (SELECT count(*) FROM grafana_incidents WHERE bucket = 'mine' AND lower(status) = 'in progress') AS mine_ip,
       q.others
FROM grafana_incidents i CROSS JOIN grafana_incident_queue q
ORDER BY CASE i.sla_state WHEN 'breached' THEN 0 WHEN 'due soon' THEN 1 WHEN 'ok' THEN 2 WHEN 'paused' THEN 3 ELSE 4 END, i.sla_remaining_ms NULLS LAST`, 'sla.hbs', { title: 'Incidents', empty: 'No open incidents for you, and none unassigned.' }));
  y += 5;

  // ---- Honeycomb: SLOs and queries, side by side -------------------------------------------------------------
  // The SLO card shows the 4 worst SLOs (the snapshot sorts them); the query card shows the total and the top 3 groups
  // (an address without its host, so the path is readable; the full value is in the tooltip).
  const hcEmpty = 'No Honeycomb data. Turn the panel on with <code>npm run setup</code>.';
  panels.push(card([L, y, half, 5], `
SELECT name, url, target, compliance, environment,
       CASE WHEN state = 'triggered' THEN 'bad' WHEN budget_remaining < 0 THEN 'warn' WHEN state = 'ok' THEN 'good' ELSE 'none' END AS tone,
       CASE WHEN budget_remaining IS NULL THEN CASE state WHEN 'noEvents' THEN 'no events' WHEN 'noAlerts' THEN 'no alerts' ELSE '–' END
            WHEN budget_remaining < 0 THEN 'budget ' || round(budget_remaining, 1) || '%'
            ELSE round(budget_remaining, 1) || '% left' END AS budget,
       COALESCE(burn_alerts, '') AS burn_alerts,
       count(*) OVER () AS total,
       count(*) FILTER (WHERE state = 'triggered') OVER () AS triggered,
       count(*) FILTER (WHERE budget_remaining < 0) OVER () AS over
FROM grafana_honeycomb_slos ORDER BY rank`, 'hc-slos.hbs', { title: 'Honeycomb · SLOs', empty: hcEmpty }));
  panels.push(card([L + half, y, half, 5], `
SELECT q.label, q.url, q.time_window, q.total, q.error,
       CASE WHEN q.total > 0 THEN 'warn' ELSE 'good' END AS tone,
       (SELECT COALESCE(json_agg(json_build_object('key', r.key, 'short', COALESCE(NULLIF(regexp_replace(r.key, '^https?://[^/]+', ''), ''), r.key), 'value', r.value) ORDER BY r.rank), '[]')
          FROM grafana_honeycomb_rows r WHERE r.query_rank = q.rank AND r.rank <= 3) AS top
FROM grafana_honeycomb_queries q ORDER BY q.rank`, 'hc-queries.hbs', { title: 'Honeycomb · queries', empty: hcEmpty }));
  y += 5;

  return {
    uid: 'morning-deck',
    title: 'Morning Deck',
    description: 'Pull requests, Crashlytics, incidents, Honeycomb and pipelines from the Morning Deck database.',
    tags: ['morning-deck'],
    editable: false,
    graphTooltip: 1,
    refresh: '5m',
    time: { from: 'now-24h', to: 'now' },
    // No control bar (time range, zoom, refresh): the brief has its own refresh button. The board still refreshes every 5 minutes.
    timepicker: { hidden: true, refresh_intervals: ['1m', '5m', '15m', '1h'] },
    timezone: 'browser',
    schemaVersion: 39,
    version: 1,
    annotations: { list: [] },
    // action_url: the n8n webhook for the build buttons (Rerun, Rebuild, Run build). The default fits N8N_URL and
    // webhookPath of .env.example and config.example.json. Change it here if your n8n has another address or path.
    // range: the Crashlytics graphs (hidden: the range chooser card sets it, and a link with var-range=7d works too)
    // pipelines_title: the title of the Pipelines card with the names of the selected pipelines (read at each load)
    templating: {
      list: [
        { name: 'action_url', type: 'constant', hide: 2, query: ACTION_URL, current: { text: ACTION_URL, value: ACTION_URL } },
        {
          name: 'range', label: 'Range', type: 'custom', hide: 2, multi: false, includeAll: false,
          query: RANGES.map(([v, t]) => `${t} : ${v}`).join(', '),
          current: { selected: true, text: RANGES.find(([v]) => v === RANGE_DEFAULT)[1], value: RANGE_DEFAULT },
          options: RANGES.map(([v, t]) => ({ selected: v === RANGE_DEFAULT, text: t, value: v })),
        },
        {
          name: 'pipelines_title', type: 'query', hide: 2, skipUrlSync: true, datasource: DS, refresh: 1, multi: false, includeAll: false,
          query: PIPELINES_TITLE, definition: PIPELINES_TITLE, current: { text: 'Pipelines', value: 'Pipelines' }, options: [],
        },
      ],
    },
    links: [],
    panels,
  };
}

export const dashboardJson = () => JSON.stringify(buildDashboard(), null, 2) + '\n';

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(DASHBOARD_FILE, dashboardJson());
  console.log(`Wrote ${DASHBOARD_FILE}`);
}

#!/usr/bin/env node
// Builds the Grafana dashboard grafana/dashboards/morning-deck.json (all panels, in git) and grafana/live/morning-deck.json
// (only the panels of config.json that are on: the board Grafana shows).
//
//   npm run grafana
//
// Edit this file, not the JSON: test/grafana.test.mjs checks that the JSON is up to date.
// Layout (one 1440 x 900 screen): the brief (what needs you now), then the rows Crashlytics, Pull requests with
// Pipelines and Incidents, Google Play (the rollout card) and Sprint side by side,
// Honeycomb and Sprint. All panels are cards
// (Business Text panels): their templates, styles (light and dark) and helpers are in grafana/cards. The queries read
// only the views of db/grafana.sql.
// The range chooser (grafana/cards/range.hbs) sets the hidden variable `range`. The Crashlytics graphs show that
// range: hourly points up to 7 days, daily points for 30 and 90 days (see rangeSeries).
// Crashlytics thresholds: from config.json through the snapshot (see cfMin and anrMax below).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './n8n.mjs';

export const DASHBOARD_FILE = join(ROOT, 'grafana', 'dashboards', 'morning-deck.json');
const DS = { type: 'grafana-postgresql-datasource', uid: 'morning-deck-pg' };
// The title of the Pipelines card: "Pipelines · Android CI · iOS CI" (helper pipeStats, names), or "Pipelines".
const PIPELINES_TITLE = 'Pipelines{{#if names}} · {{names}}{{/if}}';
// The thresholds come from config.json (crashlytics.crashFreeMin and anrMax), through the snapshot: the columns
// crash_free_min and anr_max of grafana_crash_apps. They color the numbers, draw the red line of the graphs and make the
// alerts of the brief. These defaults (as config.example.json) are used only when the snapshot has no value.
const CRASH_FREE_MIN = 90;
const ANR_MAX = 1;
const cfMin = (alias) => `COALESCE(${alias}.crash_free_min, ${CRASH_FREE_MIN})`;
const anrMax = (alias) => `COALESCE(${alias}.anr_max, ${ANR_MAX})`;
const BRIEF_MAX = 8;
// The cards with a panel view that a brief item can open (column `view` of briefSql). brief.hbs has __VIEWS__: the
// buildDashboard puts a JSON map from these keys to the panel ids there, only for the cards that are on the board.
const BRIEF_VIEWS = ['prs', 'pipelines', 'incidents', 'crash-all', 'crash-release'];
const BRIEF_VIEWS_MARK = '__VIEWS__';
// The limits of the brief items. Days: a PR of mine without a push for STALE_DAYS days is stale; a draft is old after
// DRAFT_DAYS days; the sprint item shows from SPRINT_END_DAYS days before the end. A new crash needs NEW_CRASH_USERS
// users to show, and is red from NEW_CRASH_BAD users. Crash-free users within CF_NEAR points above the minimum is "near",
// for an app with at least CF_NEAR_USERS users.
const STALE_DAYS = 5;
const DRAFT_DAYS = 14;
const NEW_CRASH_USERS = 10;
const NEW_CRASH_BAD = 100;
const CF_NEAR = 0.1;
const CF_NEAR_USERS = 1000;
const SPRINT_END_DAYS = 2;
// The range chooser: [value, name]. The value goes into `interval '${range}'` in SQL. 90 days is the limit of the
// Crashlytics API.
const RANGES = [['24h', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days']];
const RANGE_DEFAULT = '7d';
// The name of the chosen range in SQL, for example 'last 7 days'
const rangeName = `CASE '\${range}' ${RANGES.map(([v, t]) => `WHEN '${v}' THEN '${t.toLowerCase()}'`).join(' ')} END`;
// The Google Play Release Rollout card and the Sprint card share one line, half each. The Sprint card (the panel
// title, the filter chips, 5 stage tiles, the bar and 2 lines of numbers) needs 6 rows without a scrollbar.
const PLAY_SPRINT_H = 6;
// The filter of the sprint card: [value, name]. The chips (grafana/cards/sprint.hbs) set the hidden variable `platform`.
// 'mine': the tickets assigned to the owner of the Jira credential, on all platforms.
const PLATFORMS = [['all', 'All'], ['android', 'Android'], ['ios', 'iOS'], ['bff', 'BFF'], ['mine', 'Mine']];
const PLATFORM_DEFAULT = 'all';
const ACTION_URL = 'http://localhost:5678/webhook/morning-deck/action';
// The always-on setup page (the service `setup` of docker-compose.yml). The setup service puts its real address here.
const SETUP_URL = 'http://localhost:5680';
// Target branches that the PR table does not show
const DEFAULT_BRANCHES = ['develop', 'main', 'master'];

const target = (rawSql, format = 'table', refId = 'A') => ({ refId, datasource: DS, editorMode: 'code', format, rawQuery: true, rawSql: rawSql.trim() });
let nextId = 1;
const panel = (type, title, [x, y, w, h], rest) => ({ id: nextId++, type, title, gridPos: { x, y, w, h }, datasource: DS, ...rest });

// ---- Business Text cards (grafana/cards) --------------------------------------------------------------------
const CARDS = join(ROOT, 'grafana', 'cards');

// The icons of the brief items: Lucide SVG files (ISC license, grafana/cards/icons/LICENSE), from
// https://github.com/lucide-icons/lucide/tree/main/icons. The column ico of the brief query names the file.
// Grafana sanitizes the HTML of a card and removes every <svg>, so brief-icons.js (afterRender of the brief) draws the
// icons. The build turns each shape into a path (circle, ellipse, line and rect too; one path for each shape, because
// a path that starts with m has relative points after it), and cards.css gives the stroke (.ico svg).
const num = (el, name) => Number(new RegExp(`\\s${name}="([-\\d.]+)"`).exec(el)?.[1] ?? 0);
const shapePath = (el) => {
  const tag = /^<(\w+)/.exec(el)[1];
  const n = (a) => num(el, a);
  if (tag === 'path') return /\sd="([^"]*)"/.exec(el)[1].trim();
  if (tag === 'line') return `M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}`;
  if (tag === 'circle' || tag === 'ellipse') {
    const [rx, ry] = tag === 'circle' ? [n('r'), n('r')] : [n('rx'), n('ry')];
    return `M${n('cx') - rx} ${n('cy')}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0`;
  }
  if (tag === 'rect') {
    const [x, y, w, h] = [n('x'), n('y'), n('width'), n('height')];
    const r = Math.min(n('rx'), w / 2, h / 2);
    return `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`;
  }
  throw new Error(`brief icon: unknown SVG element <${tag}>`);
};
export const briefIcons = () => {
  const dir = join(CARDS, 'icons');
  return Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith('.svg')).sort().map((f) => {
    const body = readFileSync(join(dir, f), 'utf8').replace(/^[^]*?<svg[^>]*>|<\/svg>[^]*$/g, '');
    return [f.slice(0, -4), (body.match(/<\w+[^>]*>/g) ?? []).map(shapePath)];
  }));
};
// LF only: with git core.autocrlf the files are CRLF on Windows, and the JSON must not depend on the platform.
const readCard = (file) => readFileSync(join(CARDS, file), 'utf8').replace(/\r\n/g, '\n');
// Templates go through Markdown: no indentation, no blank lines, or Markdown makes code blocks and paragraphs.
const squash = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean).join('');
const BT = 'marcusolsson-dynamictext-panel';
// The kind of a card: the class after `mdk` in its template (prs, cc, sla…)
const kindOf = (file) => /class="mdk (\w+)/.exec(readCard(file))?.[1] ?? '';

// The cards have no Grafana title. Each card has its own title bar (class ttl-bar, the same on every card): the title
// on the left and the links on the right. A template can use __PANEL__: the id of its own panel (for the link that
// opens the panel view), and __TITLE__: the title (it can have Handlebars, for example a version). The empty card
// (no rows) shows emptyTitle, a title without Handlebars.
// key: for the layout of the user (scripts/grafana-sync.mjs). Do not change the key of a card: the place that a user
// gave it is saved under that key.
// source: the panel of config.page.panels that fills the card (a list: any of them); the brief has none and always shows.
// `name` keeps the plain title for the tests (not in the JSON).
const titleBar = (title) => (title ? `<div class="ttl-bar"><span class="ttl one">${title}</span></div>` : '');
function card(key, pos, sql, file, { title = '', emptyTitle = title, empty = 'Nothing here.', emptyFile, transparent = false, afterRender = '', source } = {}) {
  const p = panel(BT, '', pos, {
    mdk: { key },
    transparent,
    targets: [target(sql)],
    fieldConfig: { defaults: {}, overrides: [] },
    options: {
      renderMode: 'allRows',
      // the empty card keeps the class of its card (layout.js finds the PR card by it), with `empty`: no card styles
      content: squash(readCard(file)),
      defaultContent: emptyFile ? squash(readCard(emptyFile)) : `<div class="mdk blank empty ${kindOf(file)} {{mode}}">${titleBar(emptyTitle)}<div class="muted">${empty}</div></div>`,
      helpers: readCard('helpers.js'),
      styles: readCard('cards.css'),
      // layout.js first: the phone and tablet layout (heights that fit the cards, two columns on a tablet)
      afterRender: readCard('layout.js') + (afterRender ? '\n' + afterRender : ''), externalStyles: [], contentPartials: [], editors: [],
      editor: { format: 'auto', language: 'html' }, wrap: false, status: '',
    },
  });
  p.options.content = p.options.content.replaceAll('__PANEL__', String(p.id)).replaceAll('__TITLE__', title);
  p.options.defaultContent = p.options.defaultContent.replaceAll('__TITLE__', emptyTitle);
  if (source) Object.defineProperty(p, 'source', { value: [source].flat(), enumerable: false });
  Object.defineProperty(p, 'name', { value: emptyTitle, enumerable: false });
  return p;
}

const tone = (col, good) => `CASE WHEN ${col} IS NULL THEN 'none' WHEN ${good} THEN 'good' ELSE 'bad' END`;
// The step of the Crashlytics graphs: hourly for 24 hours; daily for 7 days and more. `young` is a boolean SQL
// expression: a release with fewer than 7 daily points uses the hourly points in the ranges above 7 days, so its graph
// is full. In the 7-day range the daily points of a young release already cover its whole life.
const shortRange = "interval '${range}' < interval '7 days'";
const longRange = "interval '${range}' > interval '7 days'";
const stepOf = (young) => `CASE WHEN ${shortRange}${young ? ` OR (${longRange} AND ${young})` : ''} THEN 'hour' ELSE 'day' END`;
// Whole days since a time, and '1 day' / '4 days' for a number of days
const wholeDays = (col) => `floor(extract(epoch FROM now() - ${col}) / 86400)::int`;
const dayCount = (n) => `${n} || CASE WHEN ${n} = 1 THEN ' day' ELSE ' days' END`;
const daysAgo = (col) => `CASE WHEN now() - ${col} < interval '1 day' THEN 'today' WHEN now() - ${col} < interval '2 days' THEN '1 day' ELSE extract(day FROM now() - ${col})::int || ' days' END`;

/**
 * The query of the brief: what needs you now, most urgent first. The brief card of the dashboard runs it, and the
 * morning message of the n8n workflow runs the same query (messageSql), so the two always say the same.
 * It has the Grafana variable ${range} (the window of the pipeline runs).
 * view: the key of the card whose panel view shows the item (prs, pipelines, incidents, crash-all, crash-release), or
 * NULL. The brief opens that panel view from the title; url (the console) has the ↗ button. See BRIEF_VIEWS.
 */
export const briefSql = () => `
WITH latest AS (
  SELECT app, users, crash_free_users, anr_rate, version AS latest_version, release_anr_rate AS latest_anr_rate,
         ${cfMin('a')} AS cf_min, ${anrMax('a')} AS anr_max FROM grafana_crash_apps a
), review AS (
  SELECT count(*) AS n, (array_agg(title ORDER BY created_at))[1] AS oldest, min(created_at) AS since
  FROM grafana_prs WHERE list = 'review' AND needs_me AND NOT is_draft
), pipes AS (
  SELECT p.pipeline, p.url, p.fail_warn, p.fail_bad,
         count(*) FILTER (WHERE r.result = 'failed') AS failed, count(*) FILTER (WHERE r.result = 'succeeded') AS ok,
         count(r.result) AS runs
  FROM grafana_pipelines p
  LEFT JOIN grafana_pipeline_runs r ON r.pipeline_id = p.pipeline_id AND r.pipeline = p.pipeline AND r.finished_at > now() - interval '\${range}'
  GROUP BY p.pipeline, p.pipeline_id, p.url, p.fail_warn, p.fail_bad
), comments AS (
  SELECT count(*) AS n, (array_agg(title ORDER BY unresolved_comments DESC, last_push_at))[1] AS top, max(unresolved_comments) AS most
  FROM grafana_prs WHERE list = 'mine' AND NOT is_draft AND unresolved_comments > 0
), changes AS (
  SELECT count(*) AS n, (array_agg(title ORDER BY last_push_at))[1] AS oldest
  FROM grafana_prs WHERE list = 'mine' AND NOT is_draft AND changes_requested
), stale AS (
  SELECT count(*) AS n, (array_agg(title ORDER BY last_push_at))[1] AS oldest
  FROM grafana_prs WHERE list = 'mine' AND NOT is_draft AND approvals = 0 AND NOT changes_requested
    AND last_push_at < now() - interval '${STALE_DAYS} days'
), drafts AS (
  SELECT count(*) AS n, (array_agg(title ORDER BY created_at))[1] AS oldest, min(created_at) AS since
  FROM grafana_prs WHERE list = 'mine' AND is_draft AND created_at < now() - interval '${DRAFT_DAYS} days'
), items AS (
  SELECT 1 AS sev, '!' AS icon, 'siren' AS ico, key || ' breached its SLA' AS title, title || ' · ' || bucket AS sub, url, 'bad' AS tone, COALESCE(sla_remaining_ms, 0) AS ord, 'incidents' AS view
  FROM grafana_incidents WHERE sla_state = 'breached'
  UNION ALL
  SELECT 1, '✕', 'package-x', 'Build failed: ' || title, repo || ' · ' || COALESCE(failed_step, 'see the build'), COALESCE(build_url, url), 'bad', 0, 'prs'
  FROM grafana_prs WHERE list = 'mine' AND build_state = 'failed' AND NOT is_draft
  UNION ALL
  SELECT 1, '⚠', 'git-merge-conflict', 'Merge conflict: ' || title, concat_ws(' · ', repo, target_branch), url, 'bad', 0, 'prs'
  FROM grafana_prs WHERE list = 'mine' AND has_conflicts AND NOT is_draft
  UNION ALL
  SELECT CASE WHEN users >= ${NEW_CRASH_BAD} THEN 1 ELSE 2 END, '↯', 'bug',
         'New crash' || COALESCE(' in ' || regexp_replace(regexp_replace(version, ' \\(.*\\)$', ''), '-[0-9a-f]{6,}$', ''), '') || ': ' || title,
         app || ' · ' || users || CASE WHEN users = 1 THEN ' user' ELSE ' users' END, url,
         CASE WHEN users >= ${NEW_CRASH_BAD} THEN 'bad' ELSE 'warn' END, -users, 'crash-release'
  FROM grafana_crash_issues WHERE kind = 'new' AND users >= ${NEW_CRASH_USERS}
  UNION ALL
  SELECT 1, '?', 'refresh-cw-off', 'No fresh data: ' || panel, CASE WHEN count(*) > 1 THEN count(*) || ' errors · ' ELSE '' END || min(COALESCE(source, '') || ' · ' || left(message, 90)), NULL, 'bad', 0, CASE panel WHEN 'Pull requests' THEN 'prs' WHEN 'Pipelines' THEN 'pipelines' WHEN 'Incidents' THEN 'incidents' WHEN 'Crashlytics' THEN 'crash-all' END
  FROM grafana_errors GROUP BY panel
  UNION ALL
  SELECT 1, '?', 'database', 'No data yet', 'The n8n workflow has not saved any data. Run it once.', NULL, 'bad', 0, NULL
  WHERE NOT EXISTS (SELECT 1 FROM grafana_updates)
  UNION ALL
  SELECT 2, '◷', 'clock-fading', 'Old data: ' || panel, 'The last n8n run was ' || ${daysAgo('generated_at').replace("'today'", "extract(hour FROM now() - generated_at)::int || ' hours'")} || ' ago', NULL, 'warn', 0, CASE panel WHEN 'Pull requests' THEN 'prs' WHEN 'Pipelines' THEN 'pipelines' WHEN 'Incidents' THEN 'incidents' WHEN 'Crashlytics' THEN 'crash-all' END
  FROM grafana_updates WHERE generated_at < now() - interval '2 hours'
  UNION ALL
  SELECT 1, '▲', 'flame', 'SLO burn alert: ' || name, COALESCE('Budget left: ' || round(budget_remaining, 1) || '% · ', '') || COALESCE(burn_alerts, 'Honeycomb'), url, 'bad', 0, NULL
  FROM grafana_honeycomb_slos WHERE state = 'triggered'
  UNION ALL
  SELECT 1, '↯', 'shield-x', 'Crash-free users at ' || round(crash_free_users, 2) || '%', app || ' · below ' || cf_min || '%', NULL, 'bad', 0, 'crash-all'
  FROM latest WHERE crash_free_users <= cf_min
  UNION ALL
  SELECT 3, '↯', 'shield-half', 'Crash-free users at ' || round(crash_free_users, 2) || '%, near ' || cf_min || '%',
         app || ' · ' || users || ' users', NULL, 'warn', 0, 'crash-all'
  FROM latest WHERE crash_free_users > cf_min AND crash_free_users <= cf_min + ${CF_NEAR} AND users >= ${CF_NEAR_USERS}
  UNION ALL
  SELECT 2, '▽', 'battery-low', 'SLO out of budget: ' || name, concat_ws(' · ', 'Budget left: ' || round(budget_remaining, 1) || '%', 'Honeycomb'), url, 'warn', 0, NULL
  FROM grafana_honeycomb_slos WHERE budget_remaining <= 0 AND state <> 'triggered'
  UNION ALL
  SELECT 2, '∅', 'circle-dashed', pipeline || ': no runs', 'No finished run in the ' || ${rangeName}, url, 'warn', 0, 'pipelines'
  FROM pipes WHERE runs = 0
  UNION ALL
  SELECT 2, '◷', 'alarm-clock', key || ' is due in ' || sla_remaining, title || ' · ' || bucket, url, 'warn', sla_remaining_ms, 'incidents'
  FROM grafana_incidents WHERE sla_state = 'due soon'
  UNION ALL
  SELECT 2, '↯', 'snail', 'ANR rate is ' || round(anr_rate, 2) || '%, above ' || anr_max || '%',
         app || COALESCE(' · release ' || regexp_replace(latest_version, '-[0-9a-f]{6,}$', '') || ' at ' || round(latest_anr_rate, 2) || '%', ''), NULL, 'warn', 0, 'crash-all'
  FROM latest WHERE anr_rate > anr_max
  UNION ALL
  SELECT CASE WHEN failed::numeric / (ok + failed) >= fail_bad THEN 1 ELSE 2 END, '✕', 'circle-x',
         pipeline || ': ' || round(failed * 100.0 / (ok + failed)) || '% of runs failed',
         failed || ' of ' || (ok + failed) || ' runs · ' || ${rangeName}, url,
         CASE WHEN failed::numeric / (ok + failed) >= fail_bad THEN 'bad' ELSE 'warn' END, -round(failed * 1000.0 / (ok + failed)), 'pipelines'
  FROM pipes WHERE failed >= 1 AND failed::numeric / (ok + failed) >= fail_warn
  UNION ALL
  SELECT 1, '‖', 'circle-pause', 'Rollout halted: ' || concat_ws(' ', app, track, version_name),
         concat_ws(' · ', rollout_pct || '%', CASE WHEN NOT status_baseline AND now() - status_since >= interval '1 day' THEN 'halted for ' || ${dayCount(wholeDays('status_since'))} END, 'Google Play'), console_url, 'bad', 0, NULL
  FROM grafana_play_releases WHERE status = 'halted'
  UNION ALL
  SELECT 2, '⧗', 'hourglass', 'Rollout stalled: ' || concat_ws(' ', app, rollout_version) || COALESCE(' at ' || rollout_pct || '%', ''),
         concat_ws(' · ', CASE WHEN rollout_baseline THEN 'At least ' ELSE '' END || ${dayCount('rollout_days')} || COALESCE(' at ' || rollout_pct || '%', ''), 'Google Play'), console_url, 'warn', 0, NULL
  FROM grafana_play_process WHERE stalled
  UNION ALL
  SELECT 4, '↗', 'rocket', 'Rolling out ' || COALESCE(version_name || ' ', '') || 'at ' || rollout_pct || '%', concat_ws(' · ', app, 'production'), console_url, 'info', 0, NULL
  FROM grafana_play_releases r WHERE status = 'inProgress' AND track = 'production' AND rollout_pct < 100
    AND NOT EXISTS (SELECT 1 FROM grafana_play_process p WHERE p.stalled AND p.package_name = r.package_name AND p.rollout_version_code = r.version_code)
  UNION ALL
  SELECT 3, '✓', 'git-merge', 'Merge “' || title || '”', repo || ' · ' || approvals || ' approvals', url, 'good', 0, 'prs'
  FROM grafana_prs WHERE list = 'mine' AND ready
  UNION ALL
  -- Severities of the PR items: a failed build (1) blocks the merge. Changes asked by a reviewer, unresolved comments
  -- and a review request older than 2 days (2) wait for me. A newer review request and a PR ready to merge (3) can wait.
  SELECT 2, '↺', 'pencil-line', CASE WHEN n = 1 THEN '1 pull request waits for your changes' ELSE n || ' pull requests wait for your changes' END,
         'A reviewer asked for changes · oldest: ' || oldest, NULL, 'warn', 0, 'prs'
  FROM changes WHERE n > 0
  UNION ALL
  SELECT 2, '✎', 'message-square-more', CASE WHEN n = 1 THEN '1 pull request has unresolved comments' ELSE n || ' pull requests have unresolved comments' END,
         top || ' · ' || most || ' open', NULL, 'warn', 0, 'prs'
  FROM comments WHERE n > 0
  UNION ALL
  SELECT CASE WHEN since < now() - interval '2 days' THEN 2 ELSE 3 END, '◉', 'eye',
         CASE WHEN n = 1 THEN '1 pull request waits for your review' ELSE n || ' pull requests wait for your review' END,
         'Oldest: ' || oldest || ' · ' || ${daysAgo('since')}, NULL, 'warn', 0, 'prs'
  FROM review WHERE n > 0
  UNION ALL
  SELECT 3, '+', 'user-x', CASE WHEN count(*) = 1 THEN '1 unassigned incident' ELSE count(*) || ' unassigned incidents' END,
         'Nobody owns them yet', NULL, 'info', 0, 'incidents'
  FROM grafana_incidents WHERE bucket = 'unassigned' HAVING count(*) > 0
  UNION ALL
  SELECT 3, '◷', 'clock', CASE WHEN n = 1 THEN '1 pull request has had no push for ${STALE_DAYS} days' ELSE n || ' pull requests have had no push for ${STALE_DAYS} days' END,
         'Oldest: ' || oldest, NULL, 'warn', 0, 'prs'
  FROM stale WHERE n > 0
  UNION ALL
  SELECT 4, '⚑', 'flag', 'Sprint ends in ' || CASE WHEN end_at - now() < interval '1 day'
           THEN ceil(extract(epoch FROM end_at - now()) / 3600)::int || CASE WHEN end_at - now() <= interval '1 hour' THEN ' hour' ELSE ' hours' END
           ELSE ceil(extract(epoch FROM end_at - now()) / 86400)::int || ' days' END
         || ': ' || (sp_planned - sp_done)::float8 || ' SP not done',
         sprint || ' · ' || (tickets - done_tickets) || CASE WHEN tickets - done_tickets = 1 THEN ' ticket' ELSE ' tickets' END || ' not done', sprint_url, 'info', 0, NULL
  FROM grafana_sprint_summary WHERE platform = 'all' AND end_at > now() AND end_at <= now() + interval '${SPRINT_END_DAYS} days' AND tickets > done_tickets
  UNION ALL
  SELECT 4, '✎', 'git-pull-request-draft', CASE WHEN n = 1 THEN '1 draft older than ${DRAFT_DAYS} days' ELSE n || ' drafts older than ${DRAFT_DAYS} days' END,
         oldest || ' · ' || ${dayCount(wholeDays('since'))} || ' old', NULL, 'info', 0, 'prs'
  FROM drafts WHERE n > 0
)
SELECT icon, title, sub, url, tone, count(*) OVER () AS total, CASE WHEN bool_or(tone = 'bad') OVER () THEN 'bad' WHEN bool_or(tone = 'warn') OVER () THEN 'warn' ELSE 'good' END AS verdict, view, ico,
  (SELECT round(extract(epoch FROM max(generated_at)) * 1000) FROM grafana_updates) AS upd_ms,
  (SELECT panel FROM grafana_updates ORDER BY generated_at LIMIT 1) AS old_panel,
  (SELECT round(extract(epoch FROM min(generated_at)) * 1000) FROM grafana_updates) AS old_ms
FROM items ORDER BY sev, ord, title LIMIT ${BRIEF_MAX}`;
/** The brief query for n8n: without Grafana variables. The range is the default of the range chooser. */
export const messageSql = () => briefSql().trim().replaceAll('${range}', RANGE_DEFAULT);

// enabled: the panels that are on (config.page.panels). Without it, all panels (the reference board in git).
export function buildDashboard({ enabled } = {}) {
  nextId = 1;
  const panels = [];

  // Grid: the brief is a column on the left (x 0-5). Crashlytics, pull requests and incidents are on the right (x 6-23).
  // Grafana rows are always as wide as the grid, so the right side has panel titles, not rows.
  const L = 6;
  // The height of the screen (the brief and the right column): the chooser 1, Crashlytics 7, pull requests and
  // incidents 5, Google Play and Sprint 6, Honeycomb 5.
  const H = 1 + 7 + 5 + PLAY_SPRINT_H + 5;

  // ---- The brief: always visible, on the left --------------------------------------------------------------
  // The columns total and verdict are the same on every row. They are window functions, so they see ALL items before
  // the LIMIT: total ('+N more' under the items) and verdict ('bad' when any item is bad, else 'warn' when any is warn,
  // else 'good'; good and info items do not count). The card shows no verdict; the Teams message uses it.
  // Google Play: a halted release (red, 'halted for N days' when the rollout log knows it), a stalled production rollout
  // (amber, from grafana_play_process; it replaces the 'Rolling out' item of the same release) and a production rollout.
  panels.push(card('brief', [0, 0, L, H], briefSql(), 'brief.hbs', { emptyFile: 'brief-empty.hbs', transparent: true, afterRender: readCard('brief-icons.js').replace('__BRIEF_ICONS__', () => JSON.stringify(briefIcons())) + '\n' + readCard('refresh.js') }));

  let y = 0;

  // ---- The range chooser: a segmented control above the Crashlytics cards -----------------------------------
  // It reads the current value of the hidden variable `range` and sets it again on a click (grafana/cards/range.js).
  // 1 grid row (28 px inside): the bar is 27 px high, and the card has no padding (cards.css).
  panels.push(card('range', [L, y, 24 - L, 1], "SELECT '${range}' AS range", 'range.hbs', { source: ['crashlytics', 'pipelines'], transparent: true, afterRender: readCard('range.js') }));
  y += 1;

  // ---- Crashlytics: all versions and the latest release, side by side ---------------------------------------
  // Each card has 4 numbers and 2 small graphs (grafana/cards/charts.js draws them; Grafana graphs zoom and cannot
  // be inside a card). The link at the bottom opens the issues of the app in the Firebase console, for the chosen range.
  // The release card filters them to the latest release ("3.4.0 (340)": the version and the build number).
  // A console link without an app (only the project) opens as it is.
  const consoleTime = `CASE '\${range}' WHEN '24h' THEN 'last-twenty-four-hours' WHEN '7d' THEN 'last-seven-days' WHEN '30d' THEN 'last-thirty-days' ELSE 'last-ninety-days' END`;
  const consoleLink = (release) => `CASE WHEN a.console_url LIKE '%/crashlytics/app/%'
         THEN regexp_replace(a.console_url, '(/crashlytics/app/[^/?#]+).*$', '\\1') || '/issues?state=open&time=' || ${consoleTime} || '&types=crash'${release
    ? ` || '&versions=' || replace(replace(a.version || COALESCE(' (' || a.build || ')', ''), '+', '%2B'), ' ', '%20')` : ''}
         ELSE NULLIF(a.console_url, '') END AS link`;
  // The points of the chosen range ('all' = all versions, 'release' = the latest release). It does not use $__timeFilter:
  // the range chooser sets the variable, and the time range of the dashboard stays hidden.
  const young = "h.young";
  const rangeSeries = (scope, col) => `(SELECT COALESCE(json_agg(json_build_array(round(extract(epoch FROM h.t) * 1000), h.${col}) ORDER BY h.t), '[]')
         FROM grafana_crash_history h WHERE h.app = a.app AND h.scope = '${scope}' AND h.${col} IS NOT NULL
           AND h.t > now() - interval '\${range}' AND h.granularity = ${stepOf(scope === 'release' ? young : '')})`;
  // The step of the graphs in their caption: 'hourly' or 'daily' (the range is on the range chooser)
  const rangeText = (scope) => `CASE WHEN ${scope === 'release'
    ? `${shortRange} OR (${longRange} AND EXISTS (SELECT 1 FROM grafana_crash_history y WHERE y.app = a.app AND y.scope = 'release' AND y.young))` : shortRange} THEN 'hourly' ELSE 'daily' END`;
  // The card numbers: the totals of the chosen range (distinct users in the whole range, not a sum of the points)
  const totalsJoin = (scope) => `LEFT JOIN grafana_crash_totals t ON t.app = a.app AND t.scope = '${scope}' AND t.range = '\${range}'`;
  const charts = readCard('charts.js');
  // The red line of the graphs: the same thresholds as the colors
  const limits = `${cfMin('a')} AS users_limit, ${anrMax('a')} AS anr_limit`;
  const half = (24 - L) / 2;
  panels.push(
    card('crash-all', [L, y, half, 7], `
SELECT a.app, (SELECT count(*) FROM grafana_crash_apps) > 1 AS many,
       t.crash_free_users AS users, t.crash_free_sessions AS sessions, t.anr_rate AS anr, t.users AS people,
       ${tone('t.crash_free_users', `t.crash_free_users > ${cfMin('a')}`)} AS users_tone,
       ${tone('t.crash_free_sessions', `t.crash_free_sessions > ${cfMin('a')}`)} AS sessions_tone,
       ${tone('t.anr_rate', `t.anr_rate <= ${anrMax('a')}`)} AS anr_tone,
       ${rangeSeries('all', 'crash_free_users')} AS users_series, ${rangeSeries('all', 'anr_rate')} AS anr_series, ${limits}, ${rangeText('all')} AS range_text,
       ${consoleLink(false)}
FROM grafana_crash_apps a ${totalsJoin('all')} ORDER BY a.app`, 'crash-card.hbs', { source: 'crashlytics', title: 'Crashlytics · All versions', empty: 'No Crashlytics data yet.', afterRender: charts }),
    card('crash-release', [L + half, y, half, 7], `
SELECT a.app, (SELECT count(*) FROM grafana_crash_apps) > 1 AS many,
       regexp_replace(a.version, '-[0-9a-f]{6,}$', '') AS version,
       t.crash_free_users AS users, t.crash_free_sessions AS sessions, t.anr_rate AS anr, t.users AS people,
       ${tone('t.crash_free_users', `t.crash_free_users > ${cfMin('a')}`)} AS users_tone,
       ${tone('t.crash_free_sessions', `t.crash_free_sessions > ${cfMin('a')}`)} AS sessions_tone,
       ${tone('t.anr_rate', `t.anr_rate <= ${anrMax('a')}`)} AS anr_tone,
       ${rangeSeries('release', 'crash_free_users')} AS users_series, ${rangeSeries('release', 'anr_rate')} AS anr_series, ${limits}, ${rangeText('release')} AS range_text,
       ${consoleLink(true)}
FROM grafana_crash_apps a ${totalsJoin('release')} WHERE a.version IS NOT NULL ORDER BY a.app`, 'crash-card.hbs', { source: 'crashlytics', title: 'Crashlytics · Release {{version}}', emptyTitle: 'Crashlytics · Latest release', empty: 'No release data yet.', afterRender: charts }),
  );
  y += 7;

  // ---- Pull requests, pipelines and incidents, side by side ------------------------------------------------
  // The PR card (grafana/cards/helpers.js, prCard) shows my PRs and their problems, and the reviews I owe. A click on a
  // count opens the panel view with a table per repo (only repos with PRs for me), filtered to that count. In the panel
  // view the counts are chips that filter (prKinds). The PR card and the Pipelines card have the same width; the half
  // is an odd number of columns, so the 2 cards take one column more than the half, and the incidents card one less.
  const prW = Math.ceil(half / 2);
  const pipeW = prW;
  const incX = L + prW + pipeW;
  panels.push(card('prs', [L, y, prW, 5], `
SELECT repo, list, title, url, author, is_draft, has_conflicts,
       CASE WHEN target_branch = ANY (ARRAY[${DEFAULT_BRANCHES.map((b) => `'${b}'`).join(', ')}]) THEN NULL ELSE NULLIF(target_branch, '') END AS target,
       build_state, failed_step, build_url, unresolved_comments, comments, reviewer_votes, action, ready, problem, changes_requested,
       (list = 'review' AND needs_me AND NOT is_draft) AS to_review,
       round(extract(epoch FROM last_push_at) * 1000) AS push_ms, round(extract(epoch FROM created_at) * 1000) AS created_ms,
       round(extract(epoch FROM generated_at) * 1000) AS updated_ms
FROM grafana_prs
ORDER BY repo_pos, list, CASE WHEN list = 'review' THEN created_at END NULLS LAST, last_push_at DESC NULLS LAST`, 'prs.hbs', { source: 'prs', title: 'Pull requests', empty: 'No open pull requests for you.', afterRender: readCard('pr-actions.js') }));
  // Pipelines: right of the PR card, as wide as the PR card. A ring shows the newest runs, with
  // the failure rate of the chosen range; a click opens the panel view with the run list and the filter chips
  // (grafana/cards/pipeline-filter.js draws the ring and runs the chips).
  panels.push(card('pipelines', [L + prW, y, pipeW, 5], `
SELECT p.pipeline, p.url, p.project_url, p.org, p.project, p.fail_warn, p.fail_bad, ${rangeName} AS range_text,
       r.run_id, r.number, r.result, r.partial, r.branch, r.requested_by, r.duration_s, r.url AS run_url,
       left(r.commit_sha, 7) AS commit_short, r.commit_message, r.commit_author, r.commit_url, r.failed_step, r.failed_message,
       (SELECT count(*) FROM grafana_pipelines) > 1 AS many,
       round(extract(epoch FROM r.finished_at) * 1000) AS finished_ms, round(extract(epoch FROM p.generated_at) * 1000) AS updated_ms
FROM grafana_pipelines p
LEFT JOIN grafana_pipeline_runs r ON r.pipeline_id = p.pipeline_id AND r.pipeline = p.pipeline AND r.finished_at > now() - interval '\${range}'
ORDER BY r.finished_at DESC NULLS LAST, p.pipeline`, 'pipelines.hbs', { source: 'pipelines', title: PIPELINES_TITLE, emptyTitle: 'Pipelines', empty: 'No pipelines selected yet.', afterRender: readCard('pipeline-filter.js') }));
  // Incidents: my count with a bar by status and the time limit rows (breached, due in less than 24 h), and a tile
  // with the unassigned incidents and the total of all teams (grafana/cards/helpers.js, incCard). A click on the card
  // opens the panel view with my incidents and the unassigned ones (incLists). The queue is the base of the query, so
  // the card shows the total of all teams also when no incident is mine or unassigned (one row without a key).
  panels.push(card('incidents', [incX, y, 24 - incX, 5], `
SELECT i.bucket, i.key, i.title, i.url, i.status, i.status_category, i.priority,
       CASE i.sla_state WHEN 'due soon' THEN 'soon' ELSE i.sla_state END AS state,
       CASE WHEN i.sla_state = 'breached' THEN replace(COALESCE(i.sla_remaining, ''), '-', '') || ' over'
            WHEN i.sla_state = 'paused' THEN COALESCE(i.sla_remaining, '–') || ' · paused'
            WHEN i.sla_state = 'none' THEN 'no SLA' ELSE i.sla_remaining END AS time_left,
       q.queue, q.queue_url, q.total, q.others, q.truncated,
       round(extract(epoch FROM q.generated_at) * 1000) AS updated_ms
FROM grafana_incident_queue q LEFT JOIN grafana_incidents i ON true
ORDER BY CASE i.sla_state WHEN 'breached' THEN 0 WHEN 'due soon' THEN 1 WHEN 'ok' THEN 2 WHEN 'paused' THEN 3 ELSE 4 END, i.sla_remaining_ms NULLS LAST`, 'sla.hbs', { source: 'incidents', title: 'Incidents', emptyFile: 'sla-empty.hbs', afterRender: readCard('inc-actions.js') }));
  y += 5;

  // ---- Google Play: Release Rollout (left half) and Sprint (right half), under pull requests and incidents -----
  // The rollout card reads one query: one row per track release, with the time n8n first saw it (seen_ms, from the
  // release log) and baseline (seen at the first run: its date is unknown). The helper playApps
  // (grafana/cards/helpers.js) builds the stepper, the pill and the caption of each app. The card has no Grafana
  // title: the title bar has the Play icon, the title and the console link.
  // The card shows the release in rollout on production (inProgress or halted, newer than the stable one), else the
  // stable one.
  // Tracks: internal, alpha/closed, beta/open, production, then the others. The releases of one track keep the
  // order in which the view returns them (n). SQL does not guarantee that order: it relies on the view returning
  // the releases in snapshot (API) order in practice, which test/grafana.test.mjs pins.
  // The errors of the Play panel are rows too (status 'error', the text in message, no track): they sort after the
  // tracks of their app. An error of the whole panel has no app and shows under 'Google Play'.
  const playSql = `
SELECT app, track, version_name, version_codes, version_code, status, rollout_pct, console_url, seen_ms, baseline, message
FROM (SELECT app, track, version_name, version_codes, version_code, status, rollout_pct, console_url,
             round(extract(epoch FROM first_seen) * 1000) AS seen_ms, baseline, NULL AS message, 0 AS kind, row_number() OVER () AS n
      FROM grafana_play_releases
      UNION ALL
      SELECT COALESCE(source, 'Google Play'), NULL, NULL, NULL, NULL, 'error', NULL, NULL, NULL, NULL, message, 1, row_number() OVER ()
      FROM grafana_errors WHERE panel = 'Google Play') r
ORDER BY app, CASE track WHEN 'internal' THEN 0 WHEN 'alpha' THEN 1 WHEN 'closed' THEN 1 WHEN 'beta' THEN 2 WHEN 'open' THEN 2 WHEN 'production' THEN 3 ELSE 4 END, track, kind, n`;
  panels.push(card('play', [L, y, half, PLAY_SPRINT_H], playSql, 'play-card.hbs', { source: 'googleplay', title: 'Release Rollout – Google Play', emptyFile: 'play-empty.hbs', afterRender: readCard('play-logo.js') }));

  // ---- Sprint: the tickets of the current sprint by stage, and the story points. The chips set the variable `platform`
  // (a platform, or 'mine').
  panels.push(card('sprint', [L + half, y, half, PLAY_SPRINT_H], `
SELECT s.platform, s.tickets, s.unestimated, s.sprint, s.sprint_url,
       s.sp_planned, s.sp_done, s.sp_in_progress, s.sp_open,
       s.open_tickets, s.open_sp, s.progress_tickets, s.progress_sp, s.review_tickets, s.review_sp, s.test_tickets, s.test_sp, s.done_tickets, s.done_sp,
       CASE WHEN s.end_at IS NULL THEN NULL ELSE to_char(s.end_at AT TIME ZONE 'UTC', 'FMDD Mon') END AS end_text,
       CASE WHEN s.end_at IS NULL THEN NULL ELSE GREATEST(0, ceil(extract(epoch FROM s.end_at - now()) / 86400))::int END AS days_left,
       CASE WHEN s.sp_planned > 0 THEN round(100 * s.sp_done / s.sp_planned) END AS done_pct,
       CASE WHEN s.sp_planned > 0 THEN round(100 * s.sp_in_progress / s.sp_planned) END AS progress_pct,
       CASE WHEN s.truncated THEN 'yes' END AS truncated,
       ${PLATFORMS.map(([v]) => `(SELECT tickets FROM grafana_sprint_summary WHERE platform = '${v}') AS ${v}_tickets`).join(', ')},
       round(extract(epoch FROM s.generated_at) * 1000) AS updated_ms
FROM grafana_sprint_summary s WHERE s.platform = '\${platform}'`, 'sprint.hbs', { source: 'sprint', title: 'Sprint · {{sprint}}', emptyTitle: 'Sprint', empty: 'No sprint data yet.', afterRender: readCard('sprint.js') }));
  y += PLAY_SPRINT_H;

  // ---- Honeycomb: SLOs and queries, side by side -------------------------------------------------------------
  // The SLO card shows the 4 worst SLOs (the snapshot sorts them); the query card shows the total and the top 3 groups
  // (an address without its host, so the path is readable; the full value is in the tooltip).
  const hcEmpty = 'No Honeycomb data. Turn the panel on with <code>npm run setup</code>.';
  panels.push(card('hc-slos', [L, y, half, 5], `
SELECT name, url, target, compliance, environment,
       CASE WHEN state = 'triggered' THEN 'bad' WHEN budget_remaining < 0 THEN 'warn' WHEN state = 'ok' THEN 'good' ELSE 'none' END AS tone,
       CASE WHEN budget_remaining IS NULL THEN CASE state WHEN 'noEvents' THEN 'no events' WHEN 'noAlerts' THEN 'no alerts' ELSE '–' END
            WHEN budget_remaining < 0 THEN 'budget ' || round(budget_remaining, 1) || '%'
            ELSE round(budget_remaining, 1) || '% left' END AS budget,
       COALESCE(burn_alerts, '') AS burn_alerts,
       count(*) OVER () AS total,
       count(*) FILTER (WHERE state = 'triggered') OVER () AS triggered,
       count(*) FILTER (WHERE budget_remaining < 0) OVER () AS over
FROM grafana_honeycomb_slos ORDER BY rank`, 'hc-slos.hbs', { source: 'honeycomb', title: 'Honeycomb · SLOs', empty: hcEmpty }));
  panels.push(card('hc-queries', [L + half, y, half, 5], `
SELECT q.label, q.url, q.time_window, q.total, q.error,
       CASE WHEN q.total > 0 THEN 'warn' ELSE 'good' END AS tone,
       (SELECT COALESCE(json_agg(json_build_object('key', r.key, 'short', COALESCE(NULLIF(regexp_replace(r.key, '^https?://[^/]+', ''), ''), r.key), 'value', r.value) ORDER BY r.rank), '[]')
          FROM grafana_honeycomb_rows r WHERE r.query_rank = q.rank AND r.rank <= 3) AS top
FROM grafana_honeycomb_queries q ORDER BY q.rank`, 'hc-queries.hbs', { source: 'honeycomb', title: 'Honeycomb · queries', empty: hcEmpty }));
  y += 5;
  if (enabled) pack(panels, enabled, L);
  // The brief opens the panel view of a card (column `view` of briefSql): the ids of the cards that are on the board.
  const views = Object.fromEntries(panels.filter((p) => p.mdk && BRIEF_VIEWS.includes(p.mdk.key)).map((p) => [p.mdk.key, p.id]));
  for (const p of panels.filter((x) => x.mdk?.key === 'brief')) {
    p.options.content = p.options.content.replaceAll(BRIEF_VIEWS_MARK, JSON.stringify(views));
  }

  return {
    uid: 'morning-deck',
    title: 'Morning Deck',
    description: 'Pull requests, pipelines, Crashlytics, incidents, Google Play, Honeycomb and the sprint from the Morning Deck database.',
    tags: ['morning-deck'],
    // The user moves, resizes and removes cards in Grafana (Edit, then Save). scripts/grafana-sync.mjs keeps that layout.
    editable: true,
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
    // setup_url: the Setup button of the brief (grafana/cards/refresh.js)
    // range: the Crashlytics graphs (hidden: the range chooser card sets it, and a link with var-range=7d works too)
    // platform: the filter of the sprint card (hidden: the chips of the card set it, var-platform=ios works too)
    templating: {
      list: [
        {
          name: 'platform', label: 'Platform', type: 'custom', hide: 2, multi: false, includeAll: false,
          query: PLATFORMS.map(([v, t]) => `${t} : ${v}`).join(', '),
          current: { selected: true, text: PLATFORMS.find(([v]) => v === PLATFORM_DEFAULT)[1], value: PLATFORM_DEFAULT },
          options: PLATFORMS.map(([v, t]) => ({ selected: v === PLATFORM_DEFAULT, text: t, value: v })),
        },
        { name: 'action_url', type: 'constant', hide: 2, query: ACTION_URL, current: { text: ACTION_URL, value: ACTION_URL } },
        { name: 'setup_url', type: 'constant', hide: 2, skipUrlSync: true, query: SETUP_URL, current: { text: SETUP_URL, value: SETUP_URL } },
        {
          name: 'range', label: 'Range', type: 'custom', hide: 2, multi: false, includeAll: false,
          query: RANGES.map(([v, t]) => `${t} : ${v}`).join(', '),
          current: { selected: true, text: RANGES.find(([v]) => v === RANGE_DEFAULT)[1], value: RANGE_DEFAULT },
          options: RANGES.map(([v, t]) => ({ selected: v === RANGE_DEFAULT, text: t, value: v })),
        },
      ],
    },
    links: [],
    panels,
  };
}

export const dashboardJson = (opts) => JSON.stringify(buildDashboard(opts), null, 2) + '\n';

// Leaves out the cards of the panels that are off and closes the gaps: in each line of the right side, the cards
// that stay share its width (in the ratio of their widths); empty lines go away and the lines below move up. The brief
// is as high as the right side. The panel ids do not change (the panel views link to them).
export function pack(panels, enabled, L) {
  const on = new Set(enabled);
  const keep = panels.filter((p) => !p.source || p.source.some((s) => on.has(s)));
  panels.splice(0, panels.length, ...keep);
  const right = keep.filter((p) => p.gridPos.x >= L);
  const lines = [...new Set(right.map((p) => p.gridPos.y))].sort((a, b) => a - b);
  const width = 24 - L;
  let y = 0;
  for (const line of lines) {
    const row = right.filter((p) => p.gridPos.y === line).sort((a, b) => a.gridPos.x - b.gridPos.x);
    const sum = row.reduce((n, p) => n + p.gridPos.w, 0);
    const h = Math.max(...row.map((p) => p.gridPos.h));
    let x = L;
    row.forEach((p, i) => {
      const w = i === row.length - 1 ? L + width - x : Math.round((p.gridPos.w * width) / sum);
      p.gridPos = { x, y, w, h };
      x += w;
    });
    y += h;
  }
  // the caption of the range chooser names only the cards that are on
  const only = ['crashlytics', 'pipelines'].filter((s) => on.has(s));
  for (const p of keep) {
    if (only.length === 1 && p.options?.content?.includes('mdk rng')) {
      p.options.content = p.options.content.replace('for Crashlytics and pipelines', only[0] === 'crashlytics' ? 'for Crashlytics' : 'for the pipelines');
    }
  }
  const brief = keep.find((p) => p.gridPos.x === 0);
  if (brief) brief.gridPos = { ...brief.gridPos, y: 0, w: right.length ? L : 24, h: Math.max(y, 8) };
  return panels;
}

// The board that Grafana shows (docker-compose.yml mounts grafana/live): only the panels of config.json that are on.
// Without config.json, all panels. Git does not track it: it holds no data, but it follows your settings.
export const LIVE_FILE = join(ROOT, 'grafana', 'live', 'morning-deck.json');
export function writeLiveDashboard(config = readConfigFile()) {
  mkdirSync(dirname(LIVE_FILE), { recursive: true });
  writeFileSync(LIVE_FILE, dashboardJson(config?.page?.panels ? { enabled: config.page.panels } : {}));
  return LIVE_FILE;
}
const readConfigFile = () => {
  const file = join(ROOT, 'config.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(DASHBOARD_FILE, dashboardJson());
  console.log(`Wrote ${DASHBOARD_FILE}`);
  console.log(`Wrote ${writeLiveDashboard()} (the panels of config.json)`);
}

// The cards of the board: the SQL, the template, the script and the place of each card. scripts/board-server.mjs serves them
// (through scripts/board.mjs), and scripts/build.mjs uses briefSql for the morning message of n8n (messageSql).
//
// The board has one card for each widget of config.json → page.widgets (scripts/widgets.mjs), and the brief (what needs
// you now) on the left. The widgets flow into rows right of the brief. The templates, styles (light and dark) and helpers
// are in board/cards. The queries read only the views of db/board.sql. A widget query gets the settings of its widget as $1.
// The range chooser (board/cards/range.hbs) sets the variable `range`. The Crashlytics graphs show that
// range: hourly points up to 7 days, daily points for 30 and 90 days (see rangeSeries).
// The alert limits are settings of each widget (settings.limits), see lim() below.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './n8n.mjs';
import { INTEGRATIONS, KINDS, seedWidgets } from './widgets.mjs';

// The title of the Pipelines card: "Pipelines · Android CI · iOS CI" (helper pipeStats, names), or "Pipelines".
const PIPELINES_TITLE = 'Pipelines{{#if names}} · {{names}}{{/if}}';
// The defaults of the alert limits (the same as in panel.json), used when the settings of a widget have no value.
const CRASH_FREE_MIN = 90;
const ANR_MAX = 1;
const STALLED_DAYS = 3;
const BRIEF_MAX = 8;
// brief.hbs has __VIEWS__: buildBoard puts a JSON list of the ids of the widgets that have a detail view there.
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
export const RANGES = [['24h', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days']];
export const RANGE_DEFAULT = '7d';
// The name of the chosen range in SQL, for example 'last 7 days'
const rangeName = `CASE '\${range}' ${RANGES.map(([v, t]) => `WHEN '${v}' THEN '${t.toLowerCase()}'`).join(' ')} END`;
// The Google Play Release Rollout card and the Sprint card share one line, half each. The Sprint card (the panel
// title, the filter chips, 5 stage tiles, the bar and 2 lines of numbers) needs 6 rows without a scrollbar.
const PLAY_SPRINT_H = 6;
// The filter of the sprint card: [value, name]. The chips (board/cards/sprint.hbs) set the variable `platform`.
// 'mine': the tickets assigned to the owner of the Jira credential, on all platforms.
export const PLATFORMS = [['all', 'All'], ['android', 'Android'], ['ios', 'iOS'], ['bff', 'BFF'], ['mine', 'Mine']];
export const PLATFORM_DEFAULT = 'all';
export const ACTION_URL = 'http://localhost:5678/webhook/morning-deck/action';
// Target branches that the PR table does not show
const DEFAULT_BRANCHES = ['develop', 'main', 'master'];

// ---- The cards (board/cards) --------------------------------------------------------------------
const CARDS = join(ROOT, 'board', 'cards');

// The icons of the brief items: Lucide SVG files (ISC license, board/cards/icons/LICENSE), from
// https://github.com/lucide-icons/lucide/tree/main/icons. The column ico of the brief query names the file.
// brief-icons.js (the script of the brief) draws the icons from the paths that this module gives it. The build turns each shape into a path (circle, ellipse, line and rect too; one path for each shape, because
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
// LF only: with git core.autocrlf the files are CRLF on Windows, and the cards must not depend on the platform.
const readCard = (file) => readFileSync(join(CARDS, file), 'utf8').replace(/\r\n/g, '\n');
// A template is one line: no indentation and no line breaks. The test pins that.
const squash = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean).join('');
// The kind of a card: the class after `mdk` in its template (prs, cc, sla…)
const kindOf = (file) => /class="mdk (\w+)/.exec(readCard(file))?.[1] ?? '';

// Each card has its own title bar (class ui-title-bar of Board UI, the same on every card): the title on the left and the links on the
// right. A template can use __PANEL__: the id of its own card as a text (for the link that opens the detail view,
// ?viewPanel=panel-<id>), and __TITLE__: the title (it can have Handlebars, for example a version). The empty card (no
// rows) shows emptyTitle, a title without Handlebars.
// key: for the layout of the user (board/layout-merge.js): the id of the widget. It never changes: the place that a user
// gave a card is saved under it.
// name: the plain title, for the page and the tests.
// script: the script of the card (the page runs it after each render), without the helpers.
const titleBar = (title) => (title ? `<div class="ui-title-bar"><span class="ui-title one">${title}</span></div>` : '');
function card(key, [x, y, w, h], sql, file, { title = '', emptyTitle = title, empty = 'Nothing here.', emptyFile, transparent = false, afterRender = '', name } = {}) {
  return {
    key,
    id: key,
    name: name || emptyTitle || (key === 'brief' ? 'Notification panel' : key),
    pos: { x, y, w, h },
    transparent,
    sql: sql.trim(),
    template: squash(readCard(file)).replaceAll('__PANEL__', JSON.stringify(key)).replaceAll('__TITLE__', title),
    // the empty card keeps the class of its card, with `empty`: no card styles
    emptyTemplate: (emptyFile ? squash(readCard(emptyFile)) : `<div class="mdk blank empty ${kindOf(file)} {{mode}}">${titleBar(emptyTitle)}<div class="muted">${empty}</div></div>`).replaceAll('__TITLE__', emptyTitle),
    script: afterRender,
  };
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


// ---- The settings of a widget in SQL ------------------------------------------------------------------------------
// The query of a widget gets the settings of the widget as the parameter $1 (a JSON text): the selection (a list of
// items) and the alert limits. No data of the user goes into the SQL text. The query of the brief gets the list of all
// widgets: [{ id, kind, settings }].
const SETTINGS = '$1::jsonb';
/** An alert limit of a widget as a number. s: the SQL expression of the settings. */
const lim = (key, dflt, s = SETTINGS) => `COALESCE((${s}->'limits'->>'${key}')::float8, ${dflt})`;
/** True when the row is in the selection of the widget: the list `list` has an item with these values. */
const pick = (s, list, pairs) => `EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(${s}->'${list}', '[]'::jsonb)) m WHERE ${pairs.map(([k, col]) => `m->>'${k}' IS NOT DISTINCT FROM ${col}::text`).join(' AND ')})`;
const count = (s, list) => `jsonb_array_length(COALESCE(${s}->'${list}', '[]'::jsonb))`;
// The panel names of board_errors and board_updates → the widget kinds that show them
const panelKinds = (col) => `CASE ${col} WHEN 'Pull requests' THEN ARRAY['prs'] WHEN 'Pipelines' THEN ARRAY['pipelines'] WHEN 'Incidents' THEN ARRAY['incidents'] WHEN 'Crashlytics' THEN ARRAY['crash'] WHEN 'Google Play' THEN ARRAY['play'] WHEN 'Sprint' THEN ARRAY['sprint'] WHEN 'Honeycomb' THEN ARRAY['hc-slos', 'hc-queries'] ELSE ARRAY[]::text[] END`;
// The Crashlytics `days` limit → the range of board_crash_totals (the nearest range that is not shorter)
const daysRange = (s) => `CASE WHEN ${lim('days', 7, s)} <= 1 THEN '24h' WHEN ${lim('days', 7, s)} <= 7 THEN '7d' WHEN ${lim('days', 7, s)} <= 30 THEN '30d' ELSE '90d' END`;
// The widget kinds that have a detail view (viewPanel): the brief links to it
const BRIEF_KINDS = ['prs', 'pipelines', 'incidents', 'crash'];

/**
 * The query of the brief: what needs you now, most urgent first. The brief card of the board runs it, and the morning
 * message of the n8n workflow runs the same query (messageSql), so the two always say the same.
 * It has the variable ${range} (the window of the pipeline runs) and the parameter $1: the list of the widgets
 * [{ id, kind, settings }]. Each item comes from the widgets of its kind, with the alert limits of each widget. An item
 * that two widgets show is one item: the worst severity wins, and the first widget opens it.
 * widget: the id of the widget that opens the item (its detail view, when its kind has one), or NULL.
 * The brief opens that detail view from the title; url (the console) has the ↗ button.
 */
export const briefSql = () => `
WITH w AS (
  SELECT x->>'id' AS id, x->>'kind' AS kind, COALESCE(x->'settings', '{}'::jsonb) AS s, n AS pos
  FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS t(x, n)
), latest AS (
  SELECT w.id AS widget, w.pos, a.app, a.app_id, COALESCE(t.users, a.users) AS users,
         COALESCE(t.crash_free_users, a.crash_free_users) AS crash_free_users, COALESCE(t.anr_rate, a.anr_rate) AS anr_rate,
         a.version AS latest_version, a.release_anr_rate AS latest_anr_rate,
         ${lim('crashFreeMin', CRASH_FREE_MIN, 'w.s')} AS cf_min, ${lim('anrMax', ANR_MAX, 'w.s')} AS anr_max
  FROM w JOIN board_crash_apps a ON w.kind = 'crash' AND ${pick('w.s', 'apps', [['appId', 'a.app_id']])}
  LEFT JOIN board_crash_totals t ON t.app_id = a.app_id AND t.scope = 'all' AND t.range = ${daysRange('w.s')}
), prs AS (
  SELECT p.*, w.id AS widget, w.pos FROM board_prs p
  JOIN w ON w.kind = 'prs' AND ${pick('w.s', 'repos', [['org', 'p.org'], ['project', 'p.project'], ['label', 'p.repo']])}
), review AS (
  SELECT widget, pos, count(*) AS n, (array_agg(title ORDER BY created_at))[1] AS oldest, min(created_at) AS since
  FROM prs WHERE list = 'review' AND needs_me AND NOT is_draft GROUP BY widget, pos
), pipes AS (
  SELECT w.id AS widget, w.pos, p.pipeline, p.pipeline_id, p.org, p.project, p.url,
         ${lim('failWarn', 0.1, 'w.s')} AS fail_warn, ${lim('failBad', 0.25, 'w.s')} AS fail_bad,
         count(*) FILTER (WHERE r.result = 'failed') AS failed, count(*) FILTER (WHERE r.result = 'succeeded') AS ok,
         count(r.result) AS runs
  FROM board_pipelines p
  JOIN w ON w.kind = 'pipelines' AND ${pick('w.s', 'definitions', [['org', 'p.org'], ['project', 'p.project'], ['definitionId', 'p.pipeline_id']])}
  LEFT JOIN board_pipeline_runs r ON r.pipeline_id = p.pipeline_id AND r.pipeline = p.pipeline AND r.finished_at > now() - interval '\${range}'
  GROUP BY w.id, w.pos, w.s, p.pipeline, p.pipeline_id, p.org, p.project, p.url
), comments AS (
  SELECT widget, pos, count(*) AS n, (array_agg(title ORDER BY unresolved_comments DESC, last_push_at))[1] AS top, max(unresolved_comments) AS most
  FROM prs WHERE list = 'mine' AND NOT is_draft AND unresolved_comments > 0 GROUP BY widget, pos
), changes AS (
  SELECT widget, pos, count(*) AS n, (array_agg(title ORDER BY last_push_at))[1] AS oldest
  FROM prs WHERE list = 'mine' AND NOT is_draft AND changes_requested GROUP BY widget, pos
), stale AS (
  SELECT widget, pos, count(*) AS n, (array_agg(title ORDER BY last_push_at))[1] AS oldest
  FROM prs WHERE list = 'mine' AND NOT is_draft AND approvals = 0 AND NOT changes_requested
    AND last_push_at < now() - interval '${STALE_DAYS} days' GROUP BY widget, pos
), drafts AS (
  SELECT widget, pos, count(*) AS n, (array_agg(title ORDER BY created_at))[1] AS oldest, min(created_at) AS since
  FROM prs WHERE list = 'mine' AND is_draft AND created_at < now() - interval '${DRAFT_DAYS} days' GROUP BY widget, pos
), inc AS (
  SELECT i.*, w.id AS widget, w.pos FROM board_incidents i
  JOIN w ON w.kind = 'incidents' AND ${pick('w.s', 'queues', [['serviceDesk', 'i.service_desk'], ['queueId', 'i.queue_id']])}
), play AS (
  SELECT r.*, w.id AS widget, w.pos, ${lim('stalledDays', STALLED_DAYS, 'w.s')} AS stalled_days FROM board_play_releases r
  JOIN w ON w.kind = 'play' AND ${pick('w.s', 'apps', [['packageName', 'r.package_name']])}
), stalled AS (
  SELECT p.*, w.id AS widget, w.pos FROM board_play_process p
  JOIN w ON w.kind = 'play' AND ${pick('w.s', 'apps', [['packageName', 'p.package_name']])}
  WHERE p.rollout_status = 'inProgress' AND p.rollout_days >= ${lim('stalledDays', STALLED_DAYS, 'w.s')}
), items AS (
  -- columns: sev, icon, ico, title, sub, url, tone, ord, widget, ikey (what the item is about), pref (which widget opens it first), pos
  SELECT 1 AS sev, '!' AS icon, 'siren' AS ico, key || ' breached its SLA' AS title, title || ' · ' || bucket AS sub, url, 'bad' AS tone, COALESCE(sla_remaining_ms, 0) AS ord,
         widget, 'sla:' || key AS ikey, 0 AS pref, pos
  FROM inc WHERE sla_state = 'breached'
  UNION ALL
  SELECT 1, '✕', 'package-x', 'Build failed: ' || title, repo || ' · ' || COALESCE(failed_step, 'see the build'), COALESCE(build_url, url), 'bad', 0,
         widget, 'pr-build:' || concat_ws('/', org, project, pr_id), 0, pos
  FROM prs WHERE list = 'mine' AND build_state = 'failed' AND NOT is_draft
  UNION ALL
  SELECT 1, '⚠', 'git-merge-conflict', 'Merge conflict: ' || title, concat_ws(' · ', repo, target_branch), url, 'bad', 0,
         widget, 'pr-conflict:' || concat_ws('/', org, project, pr_id), 0, pos
  FROM prs WHERE list = 'mine' AND has_conflicts AND NOT is_draft
  UNION ALL
  SELECT CASE WHEN i.users >= ${NEW_CRASH_BAD} THEN 1 ELSE 2 END, '↯', 'bug',
         'New crash' || COALESCE(' in ' || regexp_replace(regexp_replace(i.version, ' \\(.*\\)$', ''), '-[0-9a-f]{6,}$', ''), '') || ': ' || i.title,
         i.app || ' · ' || i.users || CASE WHEN i.users = 1 THEN ' user' ELSE ' users' END, i.url,
         CASE WHEN i.users >= ${NEW_CRASH_BAD} THEN 'bad' ELSE 'warn' END, -i.users,
         w.id, 'crash-new:' || i.app_id || ':' || i.title, CASE WHEN w.s->>'scope' = 'release' THEN 0 ELSE 1 END, w.pos
  FROM board_crash_issues i JOIN w ON w.kind = 'crash' AND ${pick('w.s', 'apps', [['appId', 'i.app_id']])}
  WHERE i.kind = 'new' AND i.users >= ${NEW_CRASH_USERS}
  UNION ALL
  SELECT 1, '?', 'refresh-cw-off', 'No fresh data: ' || e.panel, CASE WHEN count(*) > 1 THEN count(*) || ' errors · ' ELSE '' END || min(COALESCE(e.source, '') || ' · ' || left(e.message, 90)), NULL, 'bad', 0,
         w.id, 'err:' || e.panel, 0, w.pos
  FROM board_errors e JOIN w ON w.kind = ANY (${panelKinds('e.panel')}) GROUP BY e.panel, w.id, w.pos
  UNION ALL
  SELECT 1, '?', 'database', 'No data yet', 'The n8n workflow has not saved any data. Run it once.', NULL, 'bad', 0, NULL, 'nodata', 0, NULL
  WHERE NOT EXISTS (SELECT 1 FROM board_updates) AND EXISTS (SELECT 1 FROM w)
  UNION ALL
  SELECT 2, '◷', 'clock-fading', 'Old data: ' || u.panel, 'The last n8n run was ' || ${daysAgo('u.generated_at').replace("'today'", "extract(hour FROM now() - u.generated_at)::int || ' hours'")} || ' ago', NULL, 'warn', 0,
         w.id, 'old:' || u.panel, 0, w.pos
  FROM board_updates u JOIN w ON w.kind = ANY (${panelKinds('u.panel')}) WHERE u.generated_at < now() - interval '2 hours'
  UNION ALL
  SELECT 1, '▲', 'flame', 'SLO burn alert: ' || s.name, COALESCE('Budget left: ' || round(s.budget_remaining, 1) || '% · ', '') || COALESCE(s.burn_alerts, 'Honeycomb'), s.url, 'bad', 0,
         w.id, 'slo:' || s.name, 0, w.pos
  FROM board_honeycomb_slos s JOIN w ON w.kind = 'hc-slos' WHERE s.state = 'triggered'
  UNION ALL
  SELECT 1, '↯', 'shield-x', 'Crash-free users at ' || round(crash_free_users, 2) || '%', app || ' · below ' || cf_min || '%', NULL, 'bad', 0,
         widget, 'cf:' || app_id, 0, pos
  FROM latest WHERE crash_free_users <= cf_min
  UNION ALL
  SELECT 3, '↯', 'shield-half', 'Crash-free users at ' || round(crash_free_users, 2) || '%, near ' || cf_min || '%',
         app || ' · ' || users || ' users', NULL, 'warn', 0, widget, 'cf:' || app_id, 0, pos
  FROM latest WHERE crash_free_users > cf_min AND crash_free_users <= cf_min + ${CF_NEAR} AND users >= ${CF_NEAR_USERS}
  UNION ALL
  SELECT 2, '▽', 'battery-low', 'SLO out of budget: ' || s.name, concat_ws(' · ', 'Budget left: ' || round(s.budget_remaining, 1) || '%', 'Honeycomb'), s.url, 'warn', 0,
         w.id, 'slo:' || s.name, 0, w.pos
  FROM board_honeycomb_slos s JOIN w ON w.kind = 'hc-slos' WHERE s.budget_remaining <= 0 AND s.state <> 'triggered'
  UNION ALL
  SELECT 2, '∅', 'circle-dashed', pipeline || ': no runs', 'No finished run in the ' || ${rangeName}, url, 'warn', 0,
         widget, 'pipe-none:' || concat_ws('/', org, project, pipeline_id), 0, pos
  FROM pipes WHERE runs = 0
  UNION ALL
  SELECT 2, '◷', 'alarm-clock', key || ' is due in ' || sla_remaining, title || ' · ' || bucket, url, 'warn', sla_remaining_ms,
         widget, 'sla:' || key, 0, pos
  FROM inc WHERE sla_state = 'due soon'
  UNION ALL
  SELECT 2, '↯', 'snail', 'ANR rate is ' || round(anr_rate, 2) || '%, above ' || anr_max || '%',
         app || COALESCE(' · release ' || regexp_replace(latest_version, '-[0-9a-f]{6,}$', '') || ' at ' || round(latest_anr_rate, 2) || '%', ''), NULL, 'warn', 0,
         widget, 'anr:' || app_id, 0, pos
  FROM latest WHERE anr_rate > anr_max
  UNION ALL
  SELECT CASE WHEN failed::numeric / (ok + failed) >= fail_bad THEN 1 ELSE 2 END, '✕', 'circle-x',
         pipeline || ': ' || round(failed * 100.0 / (ok + failed)) || '% of runs failed',
         failed || ' of ' || (ok + failed) || ' runs · ' || ${rangeName}, url,
         CASE WHEN failed::numeric / (ok + failed) >= fail_bad THEN 'bad' ELSE 'warn' END, -round(failed * 1000.0 / (ok + failed)),
         widget, 'pipe-fail:' || concat_ws('/', org, project, pipeline_id), 0, pos
  FROM pipes WHERE failed >= 1 AND failed::numeric / (ok + failed) >= fail_warn
  UNION ALL
  SELECT 1, '‖', 'circle-pause', 'Rollout halted: ' || concat_ws(' ', app, track, version_name),
         concat_ws(' · ', rollout_pct || '%', CASE WHEN NOT status_baseline AND now() - status_since >= interval '1 day' THEN 'halted for ' || ${dayCount(wholeDays('status_since'))} END, 'Google Play'), console_url, 'bad', 0,
         widget, 'play-halt:' || concat_ws('/', package_name, track, version_code), 0, pos
  FROM play WHERE status = 'halted'
  UNION ALL
  SELECT 2, '⧗', 'hourglass', 'Rollout stalled: ' || concat_ws(' ', app, rollout_version) || COALESCE(' at ' || rollout_pct || '%', ''),
         concat_ws(' · ', CASE WHEN rollout_baseline THEN 'At least ' ELSE '' END || ${dayCount('rollout_days')} || COALESCE(' at ' || rollout_pct || '%', ''), 'Google Play'), console_url, 'warn', 0,
         widget, 'play-stall:' || package_name, 0, pos
  FROM stalled
  UNION ALL
  SELECT 4, '↗', 'rocket', 'Rolling out ' || COALESCE(version_name || ' ', '') || 'at ' || rollout_pct || '%', concat_ws(' · ', app, 'production'), console_url, 'info', 0,
         widget, 'play-roll:' || package_name, 0, pos
  FROM play r WHERE status = 'inProgress' AND track = 'production' AND rollout_pct < 100
    AND NOT EXISTS (SELECT 1 FROM stalled p WHERE p.widget = r.widget AND p.package_name = r.package_name AND p.rollout_version_code = r.version_code)
  UNION ALL
  SELECT 3, '✓', 'git-merge', 'Merge “' || title || '”', repo || ' · ' || approvals || ' approvals', url, 'good', 0,
         widget, 'pr-ready:' || concat_ws('/', org, project, pr_id), 0, pos
  FROM prs WHERE list = 'mine' AND ready
  UNION ALL
  -- Severities of the PR items: a failed build (1) blocks the merge. Changes asked by a reviewer, unresolved comments
  -- and a review request older than 2 days (2) wait for me. A newer review request and a PR ready to merge (3) can wait.
  SELECT 2, '↺', 'pencil-line', CASE WHEN n = 1 THEN '1 pull request waits for your changes' ELSE n || ' pull requests wait for your changes' END,
         'A reviewer asked for changes · oldest: ' || oldest, NULL, 'warn', 0, widget, 'pr-changes', 0, pos
  FROM changes WHERE n > 0
  UNION ALL
  SELECT 2, '✎', 'message-square-more', CASE WHEN n = 1 THEN '1 pull request has unresolved comments' ELSE n || ' pull requests have unresolved comments' END,
         top || ' · ' || most || ' open', NULL, 'warn', 0, widget, 'pr-comments', 0, pos
  FROM comments WHERE n > 0
  UNION ALL
  SELECT CASE WHEN since < now() - interval '2 days' THEN 2 ELSE 3 END, '◉', 'eye',
         CASE WHEN n = 1 THEN '1 pull request waits for your review' ELSE n || ' pull requests wait for your review' END,
         'Oldest: ' || oldest || ' · ' || ${daysAgo('since')}, NULL, 'warn', 0, widget, 'pr-review', 0, pos
  FROM review WHERE n > 0
  UNION ALL
  SELECT 3, '+', 'user-x', CASE WHEN count(*) = 1 THEN '1 unassigned incident' ELSE count(*) || ' unassigned incidents' END,
         'Nobody owns them yet', NULL, 'info', 0, widget, 'inc-unassigned:' || concat_ws('/', service_desk, queue_id), 0, pos
  FROM inc WHERE bucket = 'unassigned' GROUP BY widget, pos, service_desk, queue_id HAVING count(*) > 0
  UNION ALL
  SELECT 3, '◷', 'clock', CASE WHEN n = 1 THEN '1 pull request has had no push for ${STALE_DAYS} days' ELSE n || ' pull requests have had no push for ${STALE_DAYS} days' END,
         'Oldest: ' || oldest, NULL, 'warn', 0, widget, 'pr-stale', 0, pos
  FROM stale WHERE n > 0
  UNION ALL
  SELECT 4, '⚑', 'flag', 'Sprint ends in ' || CASE WHEN s.end_at - now() < interval '1 day'
           THEN ceil(extract(epoch FROM s.end_at - now()) / 3600)::int || CASE WHEN s.end_at - now() <= interval '1 hour' THEN ' hour' ELSE ' hours' END
           ELSE ceil(extract(epoch FROM s.end_at - now()) / 86400)::int || ' days' END
         || ': ' || (s.sp_planned - s.sp_done)::float8 || ' SP not done',
         s.sprint || ' · ' || (s.tickets - s.done_tickets) || CASE WHEN s.tickets - s.done_tickets = 1 THEN ' ticket' ELSE ' tickets' END || ' not done', s.sprint_url, 'info', 0,
         w.id, 'sprint:' || s.jql, 0, w.pos
  FROM board_sprint_summary s JOIN w ON w.kind = 'sprint' AND ${pick('w.s', 'boards', [['jql', 's.jql']])}
  WHERE s.platform = 'all' AND s.end_at > now() AND s.end_at <= now() + interval '${SPRINT_END_DAYS} days' AND s.tickets > s.done_tickets
  UNION ALL
  SELECT 4, '✎', 'git-pull-request-draft', CASE WHEN n = 1 THEN '1 draft older than ${DRAFT_DAYS} days' ELSE n || ' drafts older than ${DRAFT_DAYS} days' END,
         oldest || ' · ' || ${dayCount(wholeDays('since'))} || ' old', NULL, 'info', 0, widget, 'pr-drafts', 0, pos
  FROM drafts WHERE n > 0
), picked AS (
  -- One item for each thing: the worst severity, then the widget that comes first
  SELECT DISTINCT ON (ikey) * FROM items ORDER BY ikey, sev, pref, pos NULLS LAST
)
SELECT icon, title, sub, url, tone, count(*) OVER () AS total, CASE WHEN bool_or(tone = 'bad') OVER () THEN 'bad' WHEN bool_or(tone = 'warn') OVER () THEN 'warn' ELSE 'good' END AS verdict, widget, ico,
  (SELECT round(extract(epoch FROM max(generated_at)) * 1000) FROM board_updates) AS upd_ms,
  (SELECT panel FROM board_updates ORDER BY generated_at LIMIT 1) AS old_panel,
  (SELECT round(extract(epoch FROM min(generated_at)) * 1000) FROM board_updates) AS old_ms
FROM picked ORDER BY sev, ord, title LIMIT ${BRIEF_MAX}`;
/** The brief query for n8n: without variables. The range is the default of the range chooser. $1 is the widget list. */
export const messageSql = () => briefSql().trim().replaceAll('${range}', RANGE_DEFAULT);

// ---- The widgets ---------------------------------------------------------------------------------------------------
// The base size of a widget kind in the grid, [columns, rows]. The widgets flow into rows of 18 columns (right of the
// brief) in the order of the list; a row shares its width in the ratio of the base widths.
export const BASE = { crash: [9, 7], prs: [5, 5], pipelines: [5, 5], incidents: [8, 5], play: [9, 6], sprint: [9, 6], 'hc-slos': [9, 5], 'hc-queries': [9, 5] };

// The title of a widget as safe template text: the text of the user is not HTML and not Handlebars
const literal = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\{/g, '&#123;').replace(/\}/g, '&#125;');

// The Crashlytics numbers and graphs (the range chooser sets `range`; hourly points up to 7 days, daily for more)
const consoleTime = `CASE '\${range}' WHEN '24h' THEN 'last-twenty-four-hours' WHEN '7d' THEN 'last-seven-days' WHEN '30d' THEN 'last-thirty-days' ELSE 'last-ninety-days' END`;
const consoleLink = (release) => `CASE WHEN a.console_url LIKE '%/crashlytics/app/%'
         THEN regexp_replace(a.console_url, '(/crashlytics/app/[^/?#]+).*$', '\\1') || '/issues?state=open&time=' || ${consoleTime} || '&types=crash'${release
    ? ` || '&versions=' || replace(replace(a.version || COALESCE(' (' || a.build || ')', ''), '+', '%2B'), ' ', '%20')` : ''}
         ELSE NULLIF(a.console_url, '') END AS link`;
const rangeSeries = (scope, col) => `(SELECT COALESCE(json_agg(json_build_array(round(extract(epoch FROM h.t) * 1000), h.${col}) ORDER BY h.t), '[]')
         FROM board_crash_history h WHERE h.app_id = a.app_id AND h.scope = '${scope}' AND h.${col} IS NOT NULL
           AND h.t > now() - interval '\${range}' AND h.granularity = ${stepOf(scope === 'release' ? 'h.young' : '')})`;
const rangeText = (scope) => `CASE WHEN ${scope === 'release'
  ? `${shortRange} OR (${longRange} AND EXISTS (SELECT 1 FROM board_crash_history y WHERE y.app_id = a.app_id AND y.scope = 'release' AND y.young))` : shortRange} THEN 'hourly' ELSE 'daily' END`;
const totalsJoin = (scope) => `LEFT JOIN board_crash_totals t ON t.app_id = a.app_id AND t.scope = '${scope}' AND t.range = '\${range}'`;
const HC_EMPTY = 'No Honeycomb data. Add the data with the widget settings.';

const crashSql = (scope) => {
  const release = scope === 'release';
  const cf = lim('crashFreeMin', CRASH_FREE_MIN);
  const anr = lim('anrMax', ANR_MAX);
  return `
SELECT a.app, ${count(SETTINGS, 'apps')} > 1 AS many,${release ? `
       regexp_replace(a.version, '-[0-9a-f]{6,}$', '') AS version,` : ''}
       t.crash_free_users AS users, t.crash_free_sessions AS sessions, t.anr_rate AS anr, t.users AS people,
       ${tone('t.crash_free_users', `t.crash_free_users > ${cf}`)} AS users_tone,
       ${tone('t.crash_free_sessions', `t.crash_free_sessions > ${cf}`)} AS sessions_tone,
       ${tone('t.anr_rate', `t.anr_rate <= ${anr}`)} AS anr_tone,
       ${rangeSeries(scope, 'crash_free_users')} AS users_series, ${rangeSeries(scope, 'anr_rate')} AS anr_series,
       ${cf} AS users_limit, ${anr} AS anr_limit, ${rangeText(scope)} AS range_text,
       ${consoleLink(release)}
FROM board_crash_apps a ${totalsJoin(scope)}
WHERE ${pick(SETTINGS, 'apps', [['appId', 'a.app_id']])}${release ? ' AND a.version IS NOT NULL' : ''} ORDER BY a.app`;
};

/** The definition of a widget kind: the query, the template and the texts. widget: { settings }. */
const KIND_CARDS = {
  crash: (w) => {
    const release = w.settings?.scope === 'release';
    return {
      sql: crashSql(release ? 'release' : 'all'), file: 'crash-card.hbs',
      opts: release
        ? { title: 'Crashlytics · Release {{version}}', emptyTitle: 'Crashlytics · Latest release', empty: 'No release data yet.', afterRender: readCard('charts.js') }
        : { title: 'Crashlytics · All versions', empty: 'No Crashlytics data yet.', afterRender: readCard('charts.js') },
    };
  },
  prs: () => ({
    sql: `
SELECT repo, list, title, url, author, is_draft, has_conflicts,
       CASE WHEN target_branch = ANY (ARRAY[${DEFAULT_BRANCHES.map((b) => `'${b}'`).join(', ')}]) THEN NULL ELSE NULLIF(target_branch, '') END AS target,
       build_state, failed_step, build_url, unresolved_comments, comments, reviewer_votes, action, ready, problem, changes_requested,
       (list = 'review' AND needs_me AND NOT is_draft) AS to_review,
       round(extract(epoch FROM last_push_at) * 1000) AS push_ms, round(extract(epoch FROM created_at) * 1000) AS created_ms,
       round(extract(epoch FROM generated_at) * 1000) AS updated_ms
FROM board_prs
WHERE ${pick(SETTINGS, 'repos', [['org', 'board_prs.org'], ['project', 'board_prs.project'], ['label', 'board_prs.repo']])}
ORDER BY repo_pos, list, CASE WHEN list = 'review' THEN created_at END NULLS LAST, last_push_at DESC NULLS LAST`,
    file: 'prs.hbs', opts: { title: 'Pull requests', empty: 'No open pull requests for you.', afterRender: readCard('pr-actions.js') },
  }),
  pipelines: () => ({
    sql: `
SELECT p.pipeline, p.url, p.project_url, p.org, p.project, ${lim('failWarn', 0.1)} AS fail_warn, ${lim('failBad', 0.25)} AS fail_bad, ${rangeName} AS range_text,
       r.run_id, r.number, r.result, r.partial, r.branch, r.requested_by, r.duration_s, r.url AS run_url,
       left(r.commit_sha, 7) AS commit_short, r.commit_message, r.commit_author, r.commit_url, r.failed_step, r.failed_message,
       ${count(SETTINGS, 'definitions')} > 1 AS many,
       round(extract(epoch FROM r.finished_at) * 1000) AS finished_ms, round(extract(epoch FROM p.generated_at) * 1000) AS updated_ms
FROM board_pipelines p
LEFT JOIN board_pipeline_runs r ON r.pipeline_id = p.pipeline_id AND r.pipeline = p.pipeline AND r.finished_at > now() - interval '\${range}'
WHERE ${pick(SETTINGS, 'definitions', [['org', 'p.org'], ['project', 'p.project'], ['definitionId', 'p.pipeline_id']])}
ORDER BY r.finished_at DESC NULLS LAST, p.pipeline`,
    file: 'pipelines.hbs', opts: { title: PIPELINES_TITLE, emptyTitle: 'Pipelines', empty: 'No pipelines selected yet.', afterRender: readCard('pipeline-filter.js') },
  }),
  incidents: () => ({
    sql: `
SELECT i.bucket, i.key, i.title, i.url, i.status, i.status_category, i.priority,
       CASE i.sla_state WHEN 'due soon' THEN 'soon' ELSE i.sla_state END AS state,
       CASE WHEN i.sla_state = 'breached' THEN replace(COALESCE(i.sla_remaining, ''), '-', '') || ' over'
            WHEN i.sla_state = 'paused' THEN COALESCE(i.sla_remaining, '–') || ' · paused'
            WHEN i.sla_state = 'none' THEN 'no SLA' ELSE i.sla_remaining END AS time_left,
       q.queue, q.queue_url, q.total, q.others, q.truncated,
       round(extract(epoch FROM q.generated_at) * 1000) AS updated_ms
FROM board_incident_queue q
LEFT JOIN board_incidents i ON i.service_desk IS NOT DISTINCT FROM q.service_desk AND i.queue_id IS NOT DISTINCT FROM q.queue_id
WHERE ${pick(SETTINGS, 'queues', [['serviceDesk', 'q.service_desk'], ['queueId', 'q.queue_id']])}
ORDER BY CASE i.sla_state WHEN 'breached' THEN 0 WHEN 'due soon' THEN 1 WHEN 'ok' THEN 2 WHEN 'paused' THEN 3 ELSE 4 END, i.sla_remaining_ms NULLS LAST`,
    file: 'sla.hbs', opts: { title: 'Incidents', emptyFile: 'sla-empty.hbs', afterRender: readCard('inc-actions.js') },
  }),
  // The rollout card reads one query: one row per track release, with the time n8n first saw it (seen_ms) and baseline.
  // Tracks: internal, alpha/closed, beta/open, production, then the others. The releases of one track keep the order of
  // the view (snapshot order, which test/cards.test.mjs pins). The errors of the Play integration are rows too.
  play: () => ({
    sql: `
SELECT app, track, version_name, version_codes, version_code, status, rollout_pct, console_url, seen_ms, baseline, message
FROM (SELECT app, track, version_name, version_codes, version_code, status, rollout_pct, console_url,
             round(extract(epoch FROM first_seen) * 1000) AS seen_ms, baseline, NULL AS message, 0 AS kind, row_number() OVER () AS n
      FROM board_play_releases
      WHERE ${pick(SETTINGS, 'apps', [['packageName', 'board_play_releases.package_name']])}
      UNION ALL
      SELECT COALESCE(source, 'Google Play'), NULL, NULL, NULL, NULL, 'error', NULL, NULL, NULL, NULL, message, 1, row_number() OVER ()
      FROM board_errors WHERE panel = 'Google Play') r
ORDER BY app, CASE track WHEN 'internal' THEN 0 WHEN 'alpha' THEN 1 WHEN 'closed' THEN 1 WHEN 'beta' THEN 2 WHEN 'open' THEN 2 WHEN 'production' THEN 3 ELSE 4 END, track, kind, n`,
    file: 'play-card.hbs', opts: { title: 'Release Rollout – Google Play', emptyFile: 'play-empty.hbs', afterRender: readCard('play-logo.js') },
  }),
  sprint: () => ({
    sql: `
SELECT s.platform, s.tickets, s.unestimated, s.sprint, s.sprint_url,
       s.sp_planned, s.sp_done, s.sp_in_progress, s.sp_open,
       s.open_tickets, s.open_sp, s.progress_tickets, s.progress_sp, s.review_tickets, s.review_sp, s.test_tickets, s.test_sp, s.done_tickets, s.done_sp,
       CASE WHEN s.end_at IS NULL THEN NULL ELSE to_char(s.end_at AT TIME ZONE 'UTC', 'FMDD Mon') END AS end_text,
       CASE WHEN s.end_at IS NULL THEN NULL ELSE GREATEST(0, ceil(extract(epoch FROM s.end_at - now()) / 86400))::int END AS days_left,
       CASE WHEN s.sp_planned > 0 THEN round(100 * s.sp_done / s.sp_planned) END AS done_pct,
       CASE WHEN s.sp_planned > 0 THEN round(100 * s.sp_in_progress / s.sp_planned) END AS progress_pct,
       CASE WHEN s.truncated THEN 'yes' END AS truncated,
       ${PLATFORMS.map(([v]) => `(SELECT tickets FROM board_sprint_summary WHERE platform = '${v}' AND jql = s.jql) AS ${v}_tickets`).join(', ')},
       round(extract(epoch FROM s.generated_at) * 1000) AS updated_ms
FROM board_sprint_summary s
WHERE s.platform = '\${platform}' AND ${pick(SETTINGS, 'boards', [['jql', 's.jql']])}`,
    file: 'sprint.hbs', opts: { title: 'Sprint · {{sprint}}', emptyTitle: 'Sprint', empty: 'No sprint data yet.', afterRender: readCard('sprint.js') },
  }),
  // The SLO widget shows the 4 worst SLOs (the snapshot sorts them); the query widget shows the total and the top 3
  // groups (an address without its host, so the path is readable; the full value is in the tooltip).
  'hc-slos': () => ({
    sql: `
SELECT name, url, target, compliance, environment,
       CASE WHEN state = 'triggered' THEN 'bad' WHEN budget_remaining < 0 THEN 'warn' WHEN state = 'ok' THEN 'good' ELSE 'none' END AS tone,
       CASE WHEN budget_remaining IS NULL THEN CASE state WHEN 'noEvents' THEN 'no events' WHEN 'noAlerts' THEN 'no alerts' ELSE '–' END
            WHEN budget_remaining < 0 THEN 'budget ' || round(budget_remaining, 1) || '%'
            ELSE round(budget_remaining, 1) || '% left' END AS budget,
       COALESCE(burn_alerts, '') AS burn_alerts,
       count(*) OVER () AS total,
       count(*) FILTER (WHERE state = 'triggered') OVER () AS triggered,
       count(*) FILTER (WHERE budget_remaining < 0) OVER () AS over
FROM board_honeycomb_slos ORDER BY rank`,
    file: 'hc-slos.hbs', opts: { title: 'Honeycomb · SLOs', empty: HC_EMPTY },
  }),
  'hc-queries': () => ({
    sql: `
SELECT q.label, q.url, q.time_window, q.total, q.error,
       CASE WHEN q.total > 0 THEN 'warn' ELSE 'good' END AS tone,
       (SELECT COALESCE(json_agg(json_build_object('key', r.key, 'short', COALESCE(NULLIF(regexp_replace(r.key, '^https?://[^/]+', ''), ''), r.key), 'value', r.value) ORDER BY r.rank), '[]')
          FROM board_honeycomb_rows r WHERE r.query_rank = q.rank AND r.rank <= 3) AS top
FROM board_honeycomb_queries q
WHERE ${pick(SETTINGS, 'queries', [['label', 'q.label']])} ORDER BY q.rank`,
    file: 'hc-queries.hbs', opts: { title: 'Honeycomb · queries', empty: HC_EMPTY },
  }),
};

/** The widgets that have a card (a kind that this module knows). */
const known = (widgets) => (widgets ?? []).filter((w) => w && typeof w.id === 'string' && KIND_CARDS[w.kind]);

/**
 * One card for one widget. The place is set by the caller (pos).
 * Returns the same shape as a card of buildBoard. Used by buildBoard and by the preview of the setup panel.
 */
export function widgetCard(widget, pos = { x: 0, y: 0, w: 9, h: 6 }) {
  const def = KIND_CARDS[widget.kind](widget);
  const own = widget.title ? literal(widget.title) : '';
  const c = card(widget.id, [pos.x, pos.y, pos.w, pos.h], def.sql, def.file, {
    ...def.opts,
    ...(own ? { title: own, emptyTitle: own } : {}),
    name: widget.title || def.opts.emptyTitle || def.opts.title,
  });
  return { ...c, kind: widget.kind, title: widget.title ?? '', settings: widget.settings ?? {} };
}

/**
 * The cards of the board.
 * - widgets: the widgets of the board ([{ id, kind, title?, settings }], config.json → page.widgets). Without it: one
 *   widget of each kind (the default board).
 * - enabled: only the widgets of these integrations (compatibility; config.page.panels).
 * Returns { cards, widgets, vars }. widgets: [{ id, kind, settings }], the parameter $1 of the brief. Each card: { key, id, name, kind, settings, pos: {x, y, w, h} | null, header, transparent,
 * sql, template, emptyTemplate, script }. key and id are the id of the widget (the brief has 'brief', the range chooser
 * 'range'). pos is null for the card of the header (the range chooser). The id is also the id of the detail view
 * (?viewPanel=panel-<id>). The brief has the SQL parameter $1 = the list of all widgets; a widget card has its
 * settings (card.settings).
 */
export function buildBoard({ widgets, enabled } = {}) {
  const base = widgets ?? defaultWidgets();
  const list = known(base).filter((w) => !enabled || enabled.includes(KINDS[w.kind]?.integration));
  const L = 6;

  // The widgets flow into rows: a row has the widgets that fit in 18 columns; it shares its width in the ratio of the
  // base widths, and its height is the highest base height.
  const width = 24 - L;
  const rows = [];
  for (const w of list) {
    const [bw] = BASE[w.kind];
    const row = rows.at(-1);
    if (row && row.sum + bw <= width) { row.items.push(w); row.sum += bw; } else rows.push({ items: [w], sum: bw });
  }
  const places = new Map();
  let y = 0;
  for (const row of rows) {
    const h = Math.max(...row.items.map((w) => BASE[w.kind][1]));
    let x = L;
    row.items.forEach((w, i) => {
      const cw = i === row.items.length - 1 ? 24 - x : Math.round((BASE[w.kind][0] * width) / row.sum);
      places.set(w.id, { x, y, w: cw, h });
      x += cw;
    });
    y += h;
  }

  // ---- The brief: always visible, on the left ---------------------------------------------------------------
  // The columns total and verdict are the same on every row. They are window functions, so they see ALL items before
  // the LIMIT: total ('+N more' under the items) and verdict ('bad' when any item is bad, else 'warn' when any is warn,
  // else 'good'; good and info items do not count). The card shows no verdict; the Teams message uses it.
  const brief = card('brief', [0, 0, rows.length ? L : 24, Math.max(y, 8)], briefSql(), 'brief.hbs', { emptyFile: 'brief-empty.hbs', transparent: true, afterRender: readCard('brief-icons.js').replace('__BRIEF_ICONS__', () => JSON.stringify(briefIcons())) + '\n' + readCard('refresh.js') });
  const cards = [brief];

  // ---- The range chooser: a segmented control in the header, for the Crashlytics and pipeline widgets ----------
  // It reads the current value of the variable `range` and sets it again on a click (board/cards/range.js).
  const rangeKinds = ['crash', 'pipelines'].filter((k) => list.some((w) => w.kind === k));
  if (rangeKinds.length) {
    const c = card('range', [L, 0, 24 - L, 1], "SELECT '${range}' AS range", 'range.hbs', { transparent: true, afterRender: readCard('range.js') });
    if (rangeKinds.length === 1) {
      c.template = c.template.replace('for Crashlytics and pipelines', rangeKinds[0] === 'crash' ? 'for Crashlytics' : 'for the pipelines');
    }
    cards.push(c);
  }

  for (const w of list) cards.push(widgetCard(w, places.get(w.id)));

  // The brief opens the detail view of a widget (column `widget` of briefSql): the ids of the widgets that have one.
  const views = list.filter((w) => BRIEF_KINDS.includes(w.kind)).map((w) => w.id);
  brief.template = brief.template.replaceAll(BRIEF_VIEWS_MARK, JSON.stringify(views));

  // widgets: the parameter $1 of the brief
  return {
    cards: cards.map((p) => ({ ...p, header: p.key === 'range', pos: p.key === 'range' ? null : { ...p.pos } })),
    widgets: list.map((w) => ({ id: w.id, kind: w.kind, settings: w.settings ?? {} })),
    vars: VARS,
  };
}

/** The default board: one widget of each kind (the ids of the old cards: they keep the saved places). */
export function defaultWidgets() {
  let config = { page: {} };
  for (const name of Object.keys(INTEGRATIONS)) config = seedWidgets(config, name);
  const order = ['crash-all', 'crash-release', 'prs', 'pipelines', 'incidents', 'play', 'sprint', 'hc-slos', 'hc-queries'];
  return config.page.widgets.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

/** The variables a query can have, with their values. Only these values go into SQL (an allow-list). */
export const VARS = {
  range: { values: RANGES.map(([v]) => v), default: RANGE_DEFAULT },
  platform: { values: PLATFORMS.map(([v]) => v), default: PLATFORM_DEFAULT },
};

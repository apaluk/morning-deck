#!/usr/bin/env node
// Builds the Grafana dashboard grafana/dashboards/morning-deck.json.
//
//   npm run grafana
//
// Edit this file, not the JSON: test/grafana.test.mjs checks that the JSON is up to date.
// Layout (one 1440 x 900 screen): the brief (what needs you now), then the rows Crashlytics, Pull requests and
// Incidents, and Google Play (the rollout card, the Latest Release tile and the Release process strip). The brief starts
// with a health banner (a verdict over all its items). Collapsed rows under the screen hold the detail tables. The cards are Business Text
// panels: their templates, styles (light and dark) and helpers are in grafana/cards. The queries read only the views
// of db/grafana.sql.
// The range chooser (grafana/cards/range.hbs) sets the hidden variable `range`. The Crashlytics graphs show that
// range: hourly points up to 7 days, daily points for 30 and 90 days (see rangeSeries).
// Crashlytics thresholds: from config.json through the snapshot (see cfMin and anrMax below).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './n8n.mjs';

export const DASHBOARD_FILE = join(ROOT, 'grafana', 'dashboards', 'morning-deck.json');
const DS = { type: 'grafana-postgresql-datasource', uid: 'morning-deck-pg' };
// The thresholds come from config.json (crashlytics.crashFreeMin and anrMax), through the snapshot: the columns
// crash_free_min and anr_max of grafana_crash_apps. They color the numbers, draw the red line of the graphs and make the
// alerts of the brief. These defaults (as config.example.json) are used only when the snapshot has no value.
const CRASH_FREE_MIN = 90;
const ANR_MAX = 1;
const cfMin = (alias) => `COALESCE(${alias}.crash_free_min, ${CRASH_FREE_MIN})`;
const anrMax = (alias) => `COALESCE(${alias}.anr_max, ${ANR_MAX})`;
const BRIEF_MAX = 8;
// The range chooser: [value, name]. The value goes into `interval '${range}'` in SQL and into the relative time
// (`timeFrom`) of a panel, which Grafana reads as 24h, 7d, 30d, 90d. 90 days is the limit of the Crashlytics API.
const RANGES = [['24h', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days']];
const RANGE_DEFAULT = '7d';
// Target branches that the PR table does not show (as defaultBranches in config.example.json)
const ACTION_URL = 'http://localhost:5678/webhook/morning-deck/action';
const DEFAULT_BRANCHES = ['develop', 'main', 'master']; // the most items the brief column shows

const steps = (...s) => ({ mode: 'absolute', steps: s.map(([color, value]) => ({ color, value })) });
const grey = '#5c6370';
const target = (rawSql, format = 'table', refId = 'A') => ({ refId, datasource: DS, editorMode: 'code', format, rawQuery: true, rawSql: rawSql.trim() });
const prop = (id, value) => ({ id, value });
const byName = (name, ...properties) => ({ matcher: { id: 'byName', options: name }, properties });
const hidden = (...names) => names.map((n) => byName(n, prop('custom.hidden', true), prop('custom.hideFrom', { viz: true, legend: true, tooltip: true })));
const link = (title, field) => prop('links', [{ title, url: `\${__data.fields["${field}"]}`, targetBlank: true }]);
const width = (w) => prop('custom.width', w);
const cell = (type, extra = {}) => prop('custom.cellOptions', { type, ...extra });
const mapping = (values) => prop('mappings', [{
  type: 'value',
  options: Object.fromEntries(Object.entries(values).map(([k, [text, color]], index) => [k, { text, color, index }])),
}]);

let nextId = 1;
const panel = (type, title, [x, y, w, h], rest) => ({ id: nextId++, type, title, gridPos: { x, y, w, h }, datasource: DS, ...rest });

/** A big number. colorMode 'background' fills the tile; graph 'area' adds a sparkline. */
function stat(title, pos, sql, { thresholds, unit = 'none', decimals, format = 'table', colorMode = 'background', graph = 'none', values = false, fields = '', description, overrides = [], links, textMode = 'auto', label } = {}) {
  return panel('stat', title, pos, {
    description,
    targets: [target(sql, format)],
    fieldConfig: {
      defaults: { unit, decimals, color: { mode: 'thresholds' }, thresholds: thresholds ?? steps([grey, null]), ...(links ? { links } : {}), ...(label ? { displayName: label } : {}) },
      overrides,
    },
    options: {
      reduceOptions: { calcs: ['lastNotNull'], fields, values },
      colorMode, graphMode: graph, justifyMode: 'center', textMode, wideLayout: true,
      orientation: 'auto', showPercentChange: false, text: {},
    },
  });
}

function table(title, pos, sql, { overrides = [], sortBy, description } = {}) {
  return panel('table', title, pos, {
    description,
    targets: [target(sql)],
    fieldConfig: {
      defaults: { custom: { align: 'auto', cellOptions: { type: 'auto' }, inspect: false, filterable: false }, color: { mode: 'thresholds' }, thresholds: steps([grey, null]) },
      overrides,
    },
    options: { showHeader: true, cellHeight: 'sm', footer: { show: false, reducer: ['sum'], fields: '' }, ...(sortBy ? { sortBy } : {}) },
  });
}

// No points. Straight lines: a smooth line can go above 100 % between two points.
function timeseries(title, pos, sql, { timeFrom, unit = 'percent', decimals = 2, min, max, softMin, softMax, color, thresholds, thresholdsStyle = 'off', overrides = [], description, legendCalcs = ['lastNotNull', 'min', 'max'], legend = 'table', showLegend = true, drawStyle = 'line', fill = 18 } = {}) {
  return panel('timeseries', title, pos, {
    description,
    ...(timeFrom ? { timeFrom } : {}),
    targets: [target(sql, 'time_series')],
    fieldConfig: {
      defaults: {
        unit, decimals, min, max,
        color: color ? { mode: 'fixed', fixedColor: color } : { mode: 'palette-classic' },
        thresholds: thresholds ?? steps(['green', null]),
        custom: {
          drawStyle, lineInterpolation: 'linear', lineWidth: 2, fillOpacity: fill, gradientMode: 'opacity',
          showPoints: 'never', pointSize: 5, axisSoftMin: softMin, axisSoftMax: softMax, spanNulls: true, barAlignment: 0, axisBorderShow: false,
          axisPlacement: 'auto', axisCenteredZero: false, scaleDistribution: { type: 'linear' },
          stacking: { mode: 'none', group: 'A' }, thresholdsStyle: { mode: thresholdsStyle },
          hideFrom: { viz: false, legend: false, tooltip: false },
        },
      },
      overrides,
    },
    options: {
      legend: { displayMode: legend, placement: 'bottom', showLegend, calcs: legendCalcs },
      tooltip: { mode: 'multi', sort: 'desc' },
    },
  });
}

function bars(title, pos, sql, { overrides = [], description, horizontal = false, stacking = 'normal' } = {}) {
  return panel('barchart', title, pos, {
    description,
    targets: [target(sql)],
    fieldConfig: {
      defaults: { decimals: 0, color: { mode: 'palette-classic' }, custom: { fillOpacity: 75, lineWidth: 0, gradientMode: 'hue', axisBorderShow: false, hideFrom: { viz: false, legend: false, tooltip: false } } },
      overrides,
    },
    options: {
      orientation: horizontal ? 'horizontal' : 'auto', stacking, showValue: 'auto', barWidth: 0.6, groupWidth: 0.7,
      xTickLabelRotation: 0, barRadius: 0.1, fullHighlight: false,
      legend: { displayMode: 'list', placement: 'bottom', showLegend: true, calcs: [] },
      tooltip: { mode: 'multi', sort: 'none' },
    },
  });
}

const row = (title, y, collapsed, panels) => ({ id: nextId++, type: 'row', title, collapsed, gridPos: { x: 0, y, w: 24, h: 1 }, panels: collapsed ? panels : [] });

// ---- Shared column styles -----------------------------------------------------------------------------------
const BUILD = { succeeded: ['✓ OK', 'green'], failed: ['✗ Failed', 'red'], running: ['● Running', 'blue'], expired: ['⟳ Expired', 'orange'], canceled: ['Canceled', grey], partial: ['Partial', 'orange'], none: ['No build', grey] };
const SLA = { breached: ['Breached', 'red'], 'due soon': ['Due in < 24 h', 'orange'], paused: ['⏸ Paused', grey], ok: ['On track', 'green'], none: ['No SLA', grey] };
const PR_STATE = { 'Ready to merge': ['Ready to merge', 'green'], 'Needs work': ['Needs work', 'red'], 'In review': ['In review', 'blue'], Draft: ['Draft', grey], 'Needs my review': ['Needs my review', 'orange'], Reviewed: ['Reviewed', 'green'] };
const badge = (name, values, w) => byName(name, mapping(values), cell('color-background', { mode: 'basic' }), prop('custom.align', 'center'), ...(w ? [width(w)] : []));
const ago = (name, w = 130) => byName(name, prop('unit', 'dateTimeFromNow'), width(w));

// ---- Business Text cards (grafana/cards) --------------------------------------------------------------------
const CARDS = join(ROOT, 'grafana', 'cards');
// LF only: with git core.autocrlf the files are CRLF on Windows, and the JSON must not depend on the platform.
const readCard = (file) => readFileSync(join(CARDS, file), 'utf8').replace(/\r\n/g, '\n');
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
// Whole days since a time, and '1 day' / '4 days' for a number of days
const wholeDays = (col) => `floor(extract(epoch FROM now() - ${col}) / 86400)::int`;
const dayCount = (n) => `${n} || CASE WHEN ${n} = 1 THEN ' day' ELSE ' days' END`;
const daysAgo = (col) => `CASE WHEN now() - ${col} < interval '1 day' THEN 'today' WHEN now() - ${col} < interval '2 days' THEN '1 day' ELSE extract(day FROM now() - ${col})::int || ' days' END`;

export function buildDashboard() {
  nextId = 1;
  const panels = [];

  // Grid: the brief is a column on the left (x 0-5). Crashlytics, pull requests and incidents are on the right (x 6-23).
  // Grafana rows are always as wide as the grid, so the right side has panel titles, not rows.
  const L = 6;
  const H = 22; // the height of the screen part (the brief and the right column); the collapsed rows start under it

  // ---- The brief: always visible, on the left --------------------------------------------------------------
  // The health banner on top (helper `health`) reads 3 columns that are the same on every row. They are window
  // functions, so they see ALL items before the LIMIT: verdict ('bad' when any item is bad, else 'warn' when any is
  // warn, else 'good'; good and info items do not count), reason (the title of the most urgent bad or warn item) and
  // attention (how many items are bad or warn).
  // Google Play: a halted release (red, 'halted for N days' when the rollout log knows it), a stalled production rollout
  // (amber, from grafana_play_process; it replaces the 'Rolling out' item of the same release) and a production rollout.
  panels.push(card([0, 0, L, H], `
WITH latest AS (
  SELECT app, crash_free_users, anr_rate, version AS latest_version, release_anr_rate AS latest_anr_rate,
         ${cfMin('a')} AS cf_min, ${anrMax('a')} AS anr_max FROM grafana_crash_apps a
), review AS (
  SELECT count(*) AS n, (array_agg(title ORDER BY created_at))[1] AS oldest, min(created_at) AS since
  FROM grafana_prs WHERE list = 'review' AND needs_me AND NOT is_draft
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
  SELECT 1, '⏸', 'Rollout halted: ' || concat_ws(' ', app, track, version_name),
         concat_ws(' · ', rollout_pct || '%', CASE WHEN NOT status_baseline AND now() - status_since >= interval '1 day' THEN 'halted for ' || ${dayCount(wholeDays('status_since'))} END, 'Google Play'), console_url, 'bad', 0
  FROM grafana_play_releases WHERE status = 'halted'
  UNION ALL
  SELECT 2, '⏳', 'Rollout stalled: ' || concat_ws(' ', app, rollout_version) || COALESCE(' at ' || rollout_pct || '%', ''),
         concat_ws(' · ', CASE WHEN rollout_baseline THEN 'At least ' ELSE '' END || ${dayCount('rollout_days')} || COALESCE(' at ' || rollout_pct || '%', ''), 'Google Play'), console_url, 'warn', 0
  FROM grafana_play_process WHERE stalled
  UNION ALL
  SELECT 2, '↗', 'Rolling out ' || COALESCE(version_name || ' ', '') || 'at ' || rollout_pct || '%', concat_ws(' · ', app, 'production'), console_url, 'warn', 0
  FROM grafana_play_releases r WHERE status = 'inProgress' AND track = 'production' AND rollout_pct < 100
    AND NOT EXISTS (SELECT 1 FROM grafana_play_process p WHERE p.stalled AND p.package_name = r.package_name AND p.rollout_version_code = r.version_code)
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
SELECT icon, title, sub, url, tone, count(*) OVER () AS total, CASE WHEN bool_or(tone = 'bad') OVER () THEN 'bad' WHEN bool_or(tone = 'warn') OVER () THEN 'warn' ELSE 'good' END AS verdict, CASE WHEN bool_or(tone IN ('bad', 'warn')) OVER () THEN first_value(title) OVER (ORDER BY CASE tone WHEN 'bad' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END, sev, ord, title) END AS reason, count(*) FILTER (WHERE tone IN ('bad', 'warn')) OVER () AS attention FROM items ORDER BY sev, ord, title LIMIT ${BRIEF_MAX}`, 'brief.hbs', { emptyFile: 'brief-empty.hbs', transparent: true, afterRender: readCard('refresh.js') }));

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
  const rangeName = `CASE '\${range}' ${RANGES.map(([v, t]) => `WHEN '${v}' THEN '${t.toLowerCase()}'`).join(' ')} END`;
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

  // ---- Pull requests and incidents, side by side ----------------------------------------------------------
  // The PR card shows 3 counts; a click opens the panel view with a table per repo (only repos with PRs for me).
  panels.push(card([L, y, half, 5], `
SELECT repo, list, title, url, author, is_draft, has_conflicts,
       CASE WHEN target_branch = ANY (ARRAY[${DEFAULT_BRANCHES.map((b) => `'${b}'`).join(', ')}]) THEN NULL ELSE NULLIF(target_branch, '') END AS target,
       build_state, failed_step, build_url, unresolved_comments, comments, reviewer_votes, action, ready, problem,
       (list = 'review' AND needs_me AND NOT is_draft) AS to_review,
       round(extract(epoch FROM last_push_at) * 1000) AS push_ms, round(extract(epoch FROM created_at) * 1000) AS created_ms,
       round(extract(epoch FROM generated_at) * 1000) AS updated_ms
FROM grafana_prs
ORDER BY repo, list, CASE WHEN list = 'review' THEN created_at END NULLS LAST, last_push_at DESC NULLS LAST`, 'prs.hbs', { title: 'Pull requests', empty: 'No open pull requests for you.', afterRender: readCard('pr-actions.js') }));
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

  // ---- Google Play: Release Rollout and the Latest Release tile, under pull requests and incidents -----------
  // Both cards read the same query: one row per track release, with the time n8n first saw it (seen_ms, from the
  // release log) and baseline (seen at the first run: its date is unknown). The helper playApps
  // (grafana/cards/helpers.js) builds the stepper, the pill, the caption and the tile text of each app. The cards
  // have no Grafana title: the titles, the icons and the console link are in the cards, as in the mock-up.
  // Rollout card: the release in rollout on production (inProgress or halted, newer than the stable one), else the
  // stable one. Latest Release tile: the stable production release (completed, 100%).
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
  const rolloutW = 12;
  panels.push(
    card([L, y, rolloutW, 5], playSql, 'play-card.hbs', { emptyFile: 'play-empty.hbs' }),
    card([L + rolloutW, y, 24 - L - rolloutW, 5], playSql, 'play-latest.hbs', { emptyFile: 'play-latest-empty.hbs' }),
  );
  y += 5;

  // ---- Google Play: the Release process strip, under the rollout card and the tile ------------------------------
  // One row per app from grafana_play_process (the release and rollout logs). The helper playProcess
  // (grafana/cards/helpers.js) makes the texts of the 3 cells: lead time, days since the last production release and
  // the rollout state (amber when stalled, red when halted, grey when there is none).
  panels.push(card([L, y, 24 - L, 3], `
SELECT app, console_url,
       round(extract(epoch FROM lead_time_last) * 1000) AS lead_ms, round(extract(epoch FROM lead_time_median5) * 1000) AS median_ms, lead_time_n AS lead_n,
       last_release_version AS release_version, round(extract(epoch FROM last_release_at) * 1000) AS release_ms,
       last_release_baseline AS release_baseline, days_since_release AS release_days,
       rollout_version, rollout_pct, rollout_status, rollout_days, rollout_baseline, stalled, stalled_days_limit
FROM grafana_play_process ORDER BY app`, 'play-process.hbs', { emptyFile: 'play-process-empty.hbs' }));
  y += 3;

  y = Math.max(y, H); // the right side can be shorter than the brief: room for more panels

  // ---- Details: collapsed, under the screen ------------------------------------------------------------------
  panels.push(row('Pull request details', y, true, [
    table('Mine', [0, y + 1, 24, 7], `
SELECT repo AS "Repo", title AS "Pull request", url,
       CASE WHEN is_draft THEN 'Draft' WHEN ready THEN 'Ready to merge' WHEN problem THEN 'Needs work' ELSE 'In review' END AS "State",
       NULLIF(concat_ws(' · ', CASE WHEN has_conflicts THEN '⚠ conflicts' END,
                 CASE WHEN build_state = 'failed' THEN 'build: ' || COALESCE(failed_step, 'failed') END,
                 CASE WHEN unresolved_comments > 0 THEN unresolved_comments || ' open comments' END,
                 CASE WHEN target_branch NOT IN ('develop', 'main', 'master') THEN '→ ' || target_branch END), '') AS "Notes",
       COALESCE(reviewers, '–') AS "Reviewers", approvals AS "Approvals", build_state AS "Build", build_url,
       unresolved_comments AS "Open comments", last_push_at AS "Last push"
FROM grafana_prs WHERE list = 'mine' ORDER BY last_push_at DESC NULLS LAST`, {
      overrides: [
        ...hidden('url', 'build_url'),
        byName('Pull request', link('Open the pull request', 'url'), width(360)),
        byName('Repo', width(90)),
        badge('State', PR_STATE, 130),
        badge('Build', BUILD, 110), byName('Build', link('Open the build', 'build_url')),
        byName('Approvals', prop('thresholds', steps([grey, null], ['orange', 1], ['green', 2])), cell('color-text'), width(90), prop('custom.align', 'center')),
        byName('Open comments', prop('thresholds', steps(['green', null], ['red', 1])), cell('color-text'), width(120), prop('custom.align', 'center')),
        byName('Notes', prop('color', { mode: 'fixed', fixedColor: 'orange' }), cell('color-text')),
        ago('Last push'),
      ],
    }),
    table('To review', [0, y + 8, 24, 7], `
SELECT repo AS "Repo", title AS "Pull request", url, author AS "Author",
       CASE WHEN is_draft THEN 'Draft' WHEN needs_me THEN 'Needs my review' ELSE 'Reviewed' END AS "State",
       COALESCE(reviewers, '–') AS "Reviewers", build_state AS "Build", build_url,
       unresolved_comments AS "Open comments", created_at AS "Opened", last_push_at AS "Last push"
FROM grafana_prs WHERE list = 'review' ORDER BY created_at NULLS LAST`, {
      overrides: [
        ...hidden('url', 'build_url'),
        byName('Pull request', link('Open the pull request', 'url'), width(360)),
        byName('Repo', width(90)), byName('Author', width(150)),
        badge('State', PR_STATE, 140),
        badge('Build', BUILD, 110), byName('Build', link('Open the build', 'build_url')),
        byName('Open comments', prop('thresholds', steps([grey, null], ['orange', 1])), cell('color-text'), width(120), prop('custom.align', 'center')),
        ago('Opened'), ago('Last push'),
      ],
    }),
  ]));
  y += 1;

  const issues = (title, kind, x) => table(title, [x, y + 1, 12, 7], `
SELECT app AS "App", title AS "Crash", url, subtitle AS "Details", users AS "Users", events AS "Crashes"
FROM grafana_crash_issues WHERE kind = '${kind}' ORDER BY app, rank`, {
    overrides: [
      ...hidden('url'),
      byName('Crash', link('Open in Crashlytics', 'url'), width(260)),
      byName('App', width(120)),
      byName('Users', cell('gauge', { mode: 'gradient', valueDisplayMode: 'text' }), prop('color', { mode: 'continuous-YlRd' }), width(110)),
      byName('Crashes', cell('gauge', { mode: 'gradient', valueDisplayMode: 'text' }), prop('color', { mode: 'continuous-YlRd' }), width(110)),
    ],
  });
  panels.push(row('Crash details', y, true, [
    issues('Top crashes · latest release', 'top', 0),
    issues('New crashes · latest release', 'new', 12),
    // timeFrom: the x axis follows the range chooser (Grafana puts the variable into the relative time of the panel)
    timeseries('Users and sessions', [0, y + 8, 24, 7], `
SELECT t AS time, app || ' · users' AS metric, users AS value FROM grafana_crash_history
WHERE scope = 'all' AND t > now() - interval '\${range}' AND granularity = ${stepOf('')}
UNION ALL
SELECT t, app || ' · sessions', sessions FROM grafana_crash_history
WHERE scope = 'all' AND t > now() - interval '\${range}' AND granularity = ${stepOf('')}
ORDER BY 1`, {
      timeFrom: '${range}',
      unit: 'short', decimals: 0, legendCalcs: ['lastNotNull'], description: 'All versions, in the range of the range chooser (hourly up to 7 days, else daily). Users and sessions of each point are the counts of the Crashlytics window of that step. Sessions use the right axis.',
      overrides: [
        { matcher: { id: 'byRegexp', options: '.*users$' }, properties: [prop('color', { mode: 'fixed', fixedColor: 'yellow' })] },
        { matcher: { id: 'byRegexp', options: '.*sessions$' }, properties: [prop('color', { mode: 'fixed', fixedColor: 'blue' }), prop('custom.axisPlacement', 'right')] },
      ],
    }),
  ]));
  y += 1;

  const incidentTable = (title, bucket, ty) => table(title, [0, ty, 24, 6], `
SELECT key AS "Key", url, title AS "Incident", status AS "Status", priority AS "Priority",
       sla_state AS "SLA", COALESCE(sla_remaining, '–') AS "Time left", sla_breach_at AS "Due"
FROM grafana_incidents WHERE bucket = '${bucket}' ORDER BY sla_remaining_ms NULLS LAST`, {
    overrides: [
      ...hidden('url'),
      byName('Key', link('Open in Jira', 'url'), width(100)),
      byName('Status', width(170)), byName('Priority', width(100)),
      badge('SLA', SLA, 140),
      byName('Time left', width(110), prop('custom.align', 'right')),
      ago('Due', 120),
    ],
  });
  panels.push(row('Incident details', y, true, [
    incidentTable('Mine', 'mine', y + 1),
    incidentTable('Unassigned', 'unassigned', y + 7),
    bars('Assigned to other people', [0, y + 13, 12, 7], 'SELECT person AS "Person", incidents AS "Incidents" FROM grafana_incident_others ORDER BY incidents DESC, person', {
      horizontal: true, stacking: 'none', overrides: [byName('Incidents', prop('color', { mode: 'fixed', fixedColor: 'purple' }))],
    }),
    stat('In the queue', [12, y + 13, 12, 7], 'SELECT queue, queue_url, total FROM grafana_incident_queue', {
      values: true, fields: 'total', colorMode: 'value', thresholds: steps(['text', null]),
      links: [{ title: 'Open the queue', url: '${__data.fields["queue_url"]}', targetBlank: true }],
      description: 'All open incidents of the queue. Click to open the queue in Jira.',
    }),
  ]));
  y += 1;

  // The Google Play release log: when n8n first saw each release. A release seen at the first run (baseline) was
  // already out: its real date is unknown, so the note says so.
  panels.push(row('Google Play details', y, true, [
    table('Release log', [0, y + 1, 24, 8], `
SELECT app AS "App", track AS "Track", version_name AS "Version", version_code::text AS "Version code", first_seen AS "First seen",
       CASE WHEN baseline THEN 'Already out at the first run: the release date is unknown' ELSE '' END AS "Note"
FROM grafana_play_log ORDER BY first_seen DESC, app, track, version_code DESC`, {
      description: 'When n8n first saw each Google Play release (the Play API has no release date). Accurate to the hourly run.',
      overrides: [
        byName('App', width(160)), byName('Track', width(120)), byName('Version', width(120)),
        byName('Version code', width(120), prop('custom.align', 'left')),
        byName('First seen', prop('unit', 'dateTimeAsLocal'), width(190)),
        byName('Note', prop('color', { mode: 'fixed', fixedColor: grey }), cell('color-text')),
      ],
    }),
  ]));
  y += 1;

  panels.push(row('Data health', y, true, [
    table('Errors of the last run', [0, y + 1, 16, 6], 'SELECT panel AS "Panel", source AS "Source", message AS "Error", generated_at AS "Run" FROM grafana_errors ORDER BY panel, source', {
      overrides: [byName('Panel', width(130)), byName('Source', width(140)), ago('Run'), byName('Error', prop('color', { mode: 'fixed', fixedColor: 'red' }), cell('color-text'))],
    }),
    table('Last runs', [16, y + 1, 8, 6], 'SELECT panel AS "Panel", generated_at AS "Last run", generated_at AS "Time" FROM grafana_updates ORDER BY panel', {
      overrides: [ago('Last run'), byName('Time', prop('unit', 'dateTimeAsLocal'))],
    }),
  ]));

  return {
    uid: 'morning-deck',
    title: 'Morning Deck',
    description: 'Pull requests, Crashlytics, incidents and Google Play from the Morning Deck database.',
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
    templating: {
      list: [
        { name: 'action_url', type: 'constant', hide: 2, query: ACTION_URL, current: { text: ACTION_URL, value: ACTION_URL } },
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

export const dashboardJson = () => JSON.stringify(buildDashboard(), null, 2) + '\n';

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(DASHBOARD_FILE, dashboardJson());
  console.log(`Wrote ${DASHBOARD_FILE}`);
}

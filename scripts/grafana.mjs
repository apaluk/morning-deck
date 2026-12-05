#!/usr/bin/env node
// Builds the Grafana dashboard grafana/dashboards/morning-deck.json.
//
//   npm run grafana
//
// Edit this file, not the JSON: test/grafana.test.mjs checks that the JSON is up to date.
// Layout (one 1440 x 900 screen): the brief (what needs you now), then the rows Crashlytics, Pull requests and
// Incidents. Collapsed rows under the screen hold the detail tables. The cards are Business Text panels: their
// templates, styles (light and dark) and helpers are in grafana/cards. The queries read only the views of
// db/grafana.sql and the crash_metrics table.
// Threshold defaults match config.example.json: crash-free above 90 % is green, ANR above 1 % is red.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './n8n.mjs';

export const DASHBOARD_FILE = join(ROOT, 'grafana', 'dashboards', 'morning-deck.json');
const DS = { type: 'grafana-postgresql-datasource', uid: 'morning-deck-pg' };
const CRASH_FREE_MIN = 90;
const ANR_MAX = 1;
// The bad-behaviour lines in the Crashlytics graphs (red, dashed)
const CRASH_FREE_BAD = 98.91;
const ANR_BAD = 0.47;
const BRIEF_MAX = 8;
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
function timeseries(title, pos, sql, { unit = 'percent', decimals = 2, min, max, softMin, softMax, color, thresholds, thresholdsStyle = 'off', overrides = [], description, legendCalcs = ['lastNotNull', 'min', 'max'], legend = 'table', showLegend = true, drawStyle = 'line', fill = 18 } = {}) {
  return panel('timeseries', title, pos, {
    description,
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
const manyApps = '(SELECT count(DISTINCT app_id) FROM crash_metrics) > 1';
const daysAgo = (col) => `CASE WHEN now() - ${col} < interval '1 day' THEN 'today' WHEN now() - ${col} < interval '2 days' THEN '1 day' ELSE extract(day FROM now() - ${col})::int || ' days' END`;

export function buildDashboard() {
  nextId = 1;
  const panels = [];

  // Grid: the brief is a column on the left (x 0-5). Crashlytics, pull requests and incidents are on the right (x 6-23).
  // Grafana rows are always as wide as the grid, so the right side has panel titles, not rows.
  const L = 6;
  const H = 19; // the height of the screen part; the collapsed rows start under it

  // ---- The brief: always visible, on the left --------------------------------------------------------------
  panels.push(card([0, 0, L, H], `
WITH latest AS (
  SELECT DISTINCT ON (app_id) COALESCE(label, app_id) AS app, crash_free_users, anr_rate, latest_version, latest_anr_rate
  FROM crash_metrics ORDER BY app_id, recorded_at DESC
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
  SELECT 1, '↯', 'Crash-free users at ' || round(crash_free_users, 2) || '%', app || ' · below ${CRASH_FREE_MIN}%', NULL, 'bad', 0
  FROM latest WHERE crash_free_users <= ${CRASH_FREE_MIN}
  UNION ALL
  SELECT 2, '◷', key || ' is due in ' || sla_remaining, title || ' · ' || bucket, url, 'warn', sla_remaining_ms
  FROM grafana_incidents WHERE sla_state = 'due soon'
  UNION ALL
  SELECT 2, '↯', 'ANR rate is ' || round(anr_rate, 2) || '%, above ${ANR_MAX}%',
         app || COALESCE(' · release ' || regexp_replace(latest_version, '-[0-9a-f]{6,}$', '') || ' at ' || round(latest_anr_rate, 2) || '%', ''), NULL, 'warn', 0
  FROM latest WHERE anr_rate > ${ANR_MAX}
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

  // ---- Crashlytics: all versions and the latest release, side by side ---------------------------------------
  // Each card has 4 numbers and 2 small graphs (grafana/cards/charts.js draws them; Grafana graphs zoom and cannot
  // be inside a card). *Top crashes* opens the panel view, where the card also shows the top crashes.
  const issuesJson = (kind) => `(SELECT COALESCE(json_agg(json_build_object('title', i.title, 'sub', i.subtitle, 'url', i.url, 'users', i.users, 'events', i.events) ORDER BY i.rank), '[]')
         FROM grafana_crash_issues i WHERE i.app = a.app AND i.kind = '${kind}')`;
  const series = (col) => `(SELECT COALESCE(json_agg(json_build_array(round(extract(epoch FROM m.recorded_at) * 1000), m.${col}) ORDER BY m.recorded_at), '[]')
         FROM crash_metrics m WHERE COALESCE(m.label, m.app_id) = a.app AND m.${col} IS NOT NULL AND $__timeFilter(m.recorded_at))`;
  const charts = readCard('charts.js');
  const limits = `${CRASH_FREE_BAD} AS users_limit, ${ANR_BAD} AS anr_limit`;
  const half = (24 - L) / 2;
  panels.push(
    card([L, y, half, 7], `
SELECT a.app, (SELECT count(*) FROM grafana_crash_apps) > 1 AS many,
       a.crash_free_users AS users, a.crash_free_sessions AS sessions, a.anr_rate AS anr, a.users AS people,
       ${tone('a.crash_free_users', `a.crash_free_users > ${CRASH_FREE_MIN}`)} AS users_tone,
       ${tone('a.crash_free_sessions', `a.crash_free_sessions > ${CRASH_FREE_MIN}`)} AS sessions_tone,
       ${tone('a.anr_rate', `a.anr_rate <= ${ANR_MAX}`)} AS anr_tone,
       ${series('crash_free_users')} AS users_series, ${series('anr_rate')} AS anr_series, ${limits},
       ${issuesJson('all')} AS crashes
FROM grafana_crash_apps a ORDER BY a.app`, 'crash-card.hbs', { title: 'Crashlytics · all versions', empty: 'No Crashlytics data yet.', afterRender: charts }),
    card([L + half, y, half, 7], `
SELECT a.app, (SELECT count(*) FROM grafana_crash_apps) > 1 AS many,
       regexp_replace(a.version, '-[0-9a-f]{6,}$', '') AS version,
       a.release_crash_free_users AS users, a.release_crash_free_sessions AS sessions, a.release_anr_rate AS anr, a.release_users AS people,
       ${tone('a.release_crash_free_users', `a.release_crash_free_users > ${CRASH_FREE_MIN}`)} AS users_tone,
       ${tone('a.release_crash_free_sessions', `a.release_crash_free_sessions > ${CRASH_FREE_MIN}`)} AS sessions_tone,
       ${tone('a.release_anr_rate', `a.release_anr_rate <= ${ANR_MAX}`)} AS anr_tone,
       ${series('latest_crash_free_users')} AS users_series, ${series('latest_anr_rate')} AS anr_series, ${limits},
       ${issuesJson('top')} AS crashes, ${issuesJson('new')} AS fresh
FROM grafana_crash_apps a WHERE a.version IS NOT NULL ORDER BY a.app`, 'crash-card.hbs', { title: 'Crashlytics · latest release', empty: 'No release data yet.', afterRender: charts }),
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
    timeseries('Users and sessions', [0, y + 8, 24, 7], `
SELECT recorded_at AS time, COALESCE(label, app_id) || ' · users' AS metric, users AS value FROM crash_metrics WHERE $__timeFilter(recorded_at)
UNION ALL
SELECT recorded_at, COALESCE(label, app_id) || ' · sessions', sessions FROM crash_metrics WHERE $__timeFilter(recorded_at)
ORDER BY 1`, {
      unit: 'short', decimals: 0, legendCalcs: ['lastNotNull'], description: 'In the Crashlytics window of each run. Sessions use the right axis.',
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
    description: 'Pull requests, Crashlytics and incidents from the Morning Deck database.',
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
    templating: { list: [{ name: 'action_url', type: 'constant', hide: 2, query: ACTION_URL, current: { text: ACTION_URL, value: ACTION_URL } }] },
    links: [],
    panels,
  };
}

export const dashboardJson = () => JSON.stringify(buildDashboard(), null, 2) + '\n';

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(DASHBOARD_FILE, dashboardJson());
  console.log(`Wrote ${DASHBOARD_FILE}`);
}

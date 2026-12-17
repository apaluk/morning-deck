// The shared parts of the widget SQL and the brief items: the files of an integration folder, the time range and the
// settings of a widget in SQL. integrations/<name>/card.mjs and integrations/<name>/brief.mjs import them, and scripts/cards.mjs
// (the frame of the board) too. This module imports nothing of the board, so an integration can import it.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * A reader of the files next to a module: fileReader(import.meta.url)('sla.hbs') is the text of that file.
 * LF only: with git core.autocrlf the files are CRLF on Windows, and the cards must not depend on the platform.
 */
export const fileReader = (moduleUrl) => {
  const dir = dirname(fileURLToPath(moduleUrl));
  return (file) => readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n');
};

/** The text of a script of Board UI (board/ui/<file>), for the `afterRender` of a widget that uses a shared component. */
export const uiScript = (file) => readFileSync(fileURLToPath(new URL(`../board/ui/${file}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

// ---- The time range ---------------------------------------------------------------------------------------------
// The range chooser: [value, name]. The value goes into `interval '${range}'` in SQL. 90 days is the limit of the
// Crashlytics API.
export const RANGES = [['24h', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days']];
export const RANGE_DEFAULT = '7d';
// The name of the chosen range in SQL, for example 'last 7 days'
export const rangeName = `CASE '\${range}' ${RANGES.map(([v, t]) => `WHEN '${v}' THEN '${t.toLowerCase()}'`).join(' ')} END`;
// The step of the Crashlytics graphs: hourly for 24 hours; daily for 7 days and more. `young` is a boolean SQL
// expression: a release with fewer than 7 daily points uses the hourly points in the ranges above 7 days, so its graph
// is full. In the 7-day range the daily points of a young release already cover its whole life.
export const shortRange = "interval '${range}' < interval '7 days'";
export const longRange = "interval '${range}' > interval '7 days'";
export const stepOf = (young) => `CASE WHEN ${shortRange}${young ? ` OR (${longRange} AND ${young})` : ''} THEN 'hour' ELSE 'day' END`;

// ---- Small SQL texts --------------------------------------------------------------------------------------------
export const tone = (col, good) => `CASE WHEN ${col} IS NULL THEN 'none' WHEN ${good} THEN 'good' ELSE 'bad' END`;
// Whole days since a time, and '1 day' / '4 days' for a number of days
export const wholeDays = (col) => `floor(extract(epoch FROM now() - ${col}) / 86400)::int`;
export const dayCount = (n) => `${n} || CASE WHEN ${n} = 1 THEN ' day' ELSE ' days' END`;
export const daysAgo = (col) => `CASE WHEN now() - ${col} < interval '1 day' THEN 'today' WHEN now() - ${col} < interval '2 days' THEN '1 day' ELSE extract(day FROM now() - ${col})::int || ' days' END`;

// ---- The settings of a widget in SQL ------------------------------------------------------------------------------
// The query of a widget gets the settings of the widget as the parameter $1 (a JSON text): the selection (a list of
// items) and the alert limits. No data of the user goes into the SQL text. The query of the brief gets the list of all
// widgets: [{ id, kind, settings }], and its items read the settings of each widget as w.s.
export const SETTINGS = '$1::jsonb';
/** An alert limit of a widget as a number. s: the SQL expression of the settings. */
export const lim = (key, dflt, s = SETTINGS) => `COALESCE((${s}->'limits'->>'${key}')::float8, ${dflt})`;
/** True when the row is in the selection of the widget: the list `list` has an item with these values. */
export const pick = (s, list, pairs) => `EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(${s}->'${list}', '[]'::jsonb)) m WHERE ${pairs.map(([k, col]) => `m->>'${k}' IS NOT DISTINCT FROM ${col}::text`).join(' AND ')})`;
/** The number of items in the selection list `list`. */
export const count = (s, list) => `jsonb_array_length(COALESCE(${s}->'${list}', '[]'::jsonb))`;

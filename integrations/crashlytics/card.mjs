// The widgets of Crashlytics: the query, the template and the script (scripts/cards.mjs builds the cards from it). The
// query reads only the views of view.sql and gets the settings of its widget as $1. See integrations/incidents/card.mjs for
// the parts. The graphs show the time range: hourly points up to 7 days, daily points for 30 and 90 days (rangeSeries).
import { SETTINGS, count, fileReader, lim, longRange, pick, shortRange, stepOf, tone } from '../../scripts/card-kit.mjs';

const read = fileReader(import.meta.url);

/** The name of the integration in board_errors and board_updates (view.sql). */
export const name = 'Crashlytics';
// The defaults of the alert limits (the same as in panel.json), used when the settings of a widget have no value.
export const CRASH_FREE_MIN = 90;
export const ANR_MAX = 1;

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

/** The widget kinds (setup.widgets in panel.json). See integrations/incidents/card.mjs. range: the name in the range chooser. */
export const kinds = {
  crash: {
    size: [9, 7],
    order: 1,
    detail: true,
    range: 'Crashlytics',
    card: (w) => {
      const release = w.settings?.scope === 'release';
      return {
        sql: crashSql(release ? 'release' : 'all'), file: 'crash-card.hbs',
        opts: release
          ? { title: 'Crashlytics · Release {{version}}', emptyTitle: 'Crashlytics · Latest release', empty: 'No release data yet.', afterRender: read('charts.js') }
          : { title: 'Crashlytics · All versions', empty: 'No Crashlytics data yet.', afterRender: read('charts.js') },
      };
    },
  },
};

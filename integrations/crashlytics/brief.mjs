// The notifications of Crashlytics, for the notification panel and the morning message (scripts/cards.mjs → briefSql).
// See integrations/incidents/brief.mjs for the parts: ctes (WITH parts, names unique on the whole brief, they can read the
// widgets `w`: id, kind, settings s, place pos) and items (SELECTs with the columns of the brief items). The items read
// only the views of view.sql and run as board_ro.
import { lim, pick } from '../../scripts/card-kit.mjs';
import { ANR_MAX, CRASH_FREE_MIN } from './card.mjs';

// A new crash needs NEW_CRASH_USERS users to show, and is red from NEW_CRASH_BAD users. Crash-free users within CF_NEAR
// points above the minimum is "near", for an app with at least CF_NEAR_USERS users.
const NEW_CRASH_USERS = 10;
const NEW_CRASH_BAD = 100;
const CF_NEAR = 0.1;
const CF_NEAR_USERS = 1000;
// The Crashlytics `days` limit → the range of board_crash_totals (the nearest range that is not shorter)
const daysRange = (s) => `CASE WHEN ${lim('days', 7, s)} <= 1 THEN '24h' WHEN ${lim('days', 7, s)} <= 7 THEN '7d' WHEN ${lim('days', 7, s)} <= 30 THEN '30d' ELSE '90d' END`;

export const ctes = [
  `latest AS (
  SELECT w.id AS widget, w.pos, a.app, a.app_id, COALESCE(t.users, a.users) AS users,
         COALESCE(t.crash_free_users, a.crash_free_users) AS crash_free_users, COALESCE(t.anr_rate, a.anr_rate) AS anr_rate,
         a.version AS latest_version, a.release_anr_rate AS latest_anr_rate,
         ${lim('crashFreeMin', CRASH_FREE_MIN, 'w.s')} AS cf_min, ${lim('anrMax', ANR_MAX, 'w.s')} AS anr_max
  FROM w JOIN board_crash_apps a ON w.kind = 'crash' AND ${pick('w.s', 'apps', [['appId', 'a.app_id']])}
  LEFT JOIN board_crash_totals t ON t.app_id = a.app_id AND t.scope = 'all' AND t.range = ${daysRange('w.s')}
)`,
];

export const items = [
  `SELECT CASE WHEN i.users >= ${NEW_CRASH_BAD} THEN 1 ELSE 2 END, '↯', 'bug',
         'New crash' || COALESCE(' in ' || regexp_replace(regexp_replace(i.version, ' \\(.*\\)$', ''), '-[0-9a-f]{6,}$', ''), '') || ': ' || i.title,
         i.app || ' · ' || i.users || CASE WHEN i.users = 1 THEN ' user' ELSE ' users' END, i.url,
         CASE WHEN i.users >= ${NEW_CRASH_BAD} THEN 'bad' ELSE 'warn' END, -i.users,
         w.id, 'crash-new:' || i.app_id || ':' || i.title, CASE WHEN w.s->>'scope' = 'release' THEN 0 ELSE 1 END, w.pos
  FROM board_crash_issues i JOIN w ON w.kind = 'crash' AND ${pick('w.s', 'apps', [['appId', 'i.app_id']])}
  WHERE i.kind = 'new' AND i.users >= ${NEW_CRASH_USERS}`,
  `SELECT 1, '↯', 'shield-x', 'Crash-free users at ' || round(crash_free_users, 2) || '%', app || ' · below ' || cf_min || '%', NULL, 'bad', 0,
         widget, 'cf:' || app_id, 0, pos
  FROM latest WHERE crash_free_users <= cf_min`,
  `SELECT 3, '↯', 'shield-half', 'Crash-free users at ' || round(crash_free_users, 2) || '%, near ' || cf_min || '%',
         app || ' · ' || users || ' users', NULL, 'warn', 0, widget, 'cf:' || app_id, 0, pos
  FROM latest WHERE crash_free_users > cf_min AND crash_free_users <= cf_min + ${CF_NEAR} AND users >= ${CF_NEAR_USERS}`,
  `SELECT 2, '↯', 'snail', 'ANR rate is ' || round(anr_rate, 2) || '%, above ' || anr_max || '%',
         app || COALESCE(' · release ' || regexp_replace(latest_version, '-[0-9a-f]{6,}$', '') || ' at ' || round(latest_anr_rate, 2) || '%', ''), NULL, 'warn', 0,
         widget, 'anr:' || app_id, 0, pos
  FROM latest WHERE anr_rate > anr_max`,
];

// The notifications of Google Play, for the notification panel and the morning message (scripts/cards.mjs → briefSql).
// See integrations/incidents/brief.mjs for the parts: ctes (WITH parts, names unique on the whole brief, they can read the
// widgets `w`: id, kind, settings s, place pos) and items (SELECTs with the columns of the brief items). The items read
// only the views of view.sql and run as board_ro.
import { dayCount, lim, pick, wholeDays } from '../../scripts/card-kit.mjs';
import { STALLED_DAYS } from './card.mjs';

// the version a person reads: '2.0.0' from the release name '2000 (2.0.0-a1b2c3d4)'; the name when it has no x.y
// version (the same as shortVersion in board/cards/helpers.js)
const short = (col) => `COALESCE(substring(${col} from '\\d+\\.\\d+(?:\\.\\d+)*'), ${col})`;

export const ctes = [
  `play AS (
  SELECT r.*, w.id AS widget, w.pos, ${lim('stalledDays', STALLED_DAYS, 'w.s')} AS stalled_days FROM board_play_releases r
  JOIN w ON w.kind = 'play' AND ${pick('w.s', 'apps', [['packageName', 'r.package_name']])}
)`,
  `stalled AS (
  SELECT p.*, w.id AS widget, w.pos FROM board_play_process p
  JOIN w ON w.kind = 'play' AND ${pick('w.s', 'apps', [['packageName', 'p.package_name']])}
  WHERE p.rollout_status = 'inProgress' AND p.rollout_days >= ${lim('stalledDays', STALLED_DAYS, 'w.s')}
)`,
];

export const items = [
  `SELECT 1, '‖', 'circle-pause', 'Rollout halted: ' || concat_ws(' ', app, track, ${short('version_name')}),
         concat_ws(' · ', rollout_pct || '%', CASE WHEN NOT status_baseline AND now() - status_since >= interval '1 day' THEN 'halted for ' || ${dayCount(wholeDays('status_since'))} END, 'Google Play'), console_url, 'bad', 0,
         widget, 'play-halt:' || concat_ws('/', package_name, track, version_code), 0, pos
  FROM play WHERE status = 'halted'`,
  `SELECT 2, '⧗', 'hourglass', 'Rollout stalled: ' || concat_ws(' ', app, ${short('rollout_version')}) || COALESCE(' at ' || rollout_pct || '%', ''),
         concat_ws(' · ', CASE WHEN rollout_baseline THEN 'At least ' ELSE '' END || ${dayCount('rollout_days')} || COALESCE(' at ' || rollout_pct || '%', ''), 'Google Play'), console_url, 'warn', 0,
         widget, 'play-stall:' || package_name, 0, pos
  FROM stalled`,
  `SELECT 4, '↗', 'rocket', 'Rolling out ' || COALESCE(${short('version_name')} || ' ', '') || 'at ' || rollout_pct || '%', concat_ws(' · ', app, 'production'), console_url, 'info', 0,
         widget, 'play-roll:' || package_name, 0, pos
  FROM play r WHERE status = 'inProgress' AND track = 'production' AND rollout_pct < 100
    AND NOT EXISTS (SELECT 1 FROM stalled p WHERE p.widget = r.widget AND p.package_name = r.package_name AND p.rollout_version_code = r.version_code)`,
];

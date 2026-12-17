// The notifications of the incidents, for the notification panel and the morning message (scripts/cards.mjs → briefSql).
// - ctes: the WITH parts of this integration. Their names must be unique on the whole brief. They can read `w`: the
//   widgets of the board (id, kind, settings s, place pos).
// - items: SELECTs with the columns of the brief items, in this order: sev (1 red … 4 blue), icon, ico (an icon file of
//   board/cards/icons), title, sub, url, tone (bad, warn, good or info), ord (the order within a severity), widget (the
//   id of the widget that opens it), ikey (what the item is about: one item for each ikey, the worst severity wins),
//   pref (which widget opens it first) and pos (the place of the widget).
// The frame (scripts/cards.mjs) adds the health lines, sorts the items and keeps the first 8. The items read only the
// views of view.sql and run as board_ro. A limit of a widget is read with lim(key, default, 'w.s').
import { pick } from '../../scripts/card-kit.mjs';

export const ctes = [
  `inc AS (
  SELECT i.*, w.id AS widget, w.pos FROM board_incidents i
  JOIN w ON w.kind = 'incidents' AND ${pick('w.s', 'queues', [['serviceDesk', 'i.service_desk'], ['queueId', 'i.queue_id']])}
)`,
];

export const items = [
  `SELECT 1 AS sev, '!' AS icon, 'siren' AS ico, key || ' breached its SLA' AS title, title || ' · ' || bucket AS sub, url, 'bad' AS tone, COALESCE(sla_remaining_ms, 0) AS ord,
         widget, 'sla:' || key AS ikey, 0 AS pref, pos
  FROM inc WHERE sla_state = 'breached'`,
  `SELECT 2, '◷', 'alarm-clock', key || ' is due in ' || sla_remaining, title || ' · ' || bucket, url, 'warn', sla_remaining_ms,
         widget, 'sla:' || key, 0, pos
  FROM inc WHERE sla_state = 'due soon'`,
  `SELECT 3, '+', 'user-x', CASE WHEN count(*) = 1 THEN '1 unassigned incident' ELSE count(*) || ' unassigned incidents' END,
         'Nobody owns them yet', NULL, 'info', 0, widget, 'inc-unassigned:' || concat_ws('/', service_desk, queue_id), 0, pos
  FROM inc WHERE bucket = 'unassigned' GROUP BY widget, pos, service_desk, queue_id HAVING count(*) > 0`,
];

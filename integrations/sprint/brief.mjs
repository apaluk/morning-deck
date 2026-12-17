// The notifications of the sprint, for the notification panel and the morning message (scripts/cards.mjs → briefSql).
// See integrations/incidents/brief.mjs for the parts: ctes (WITH parts, names unique on the whole brief, they can read the
// widgets `w`: id, kind, settings s, place pos) and items (SELECTs with the columns of the brief items). The items read
// only the views of view.sql and run as board_ro.
import { pick } from '../../scripts/card-kit.mjs';

// The sprint item shows from SPRINT_END_DAYS days before the end.
const SPRINT_END_DAYS = 2;

export const ctes = [];

export const items = [
  `SELECT 4, '⚑', 'flag', 'Sprint ends in ' || CASE WHEN s.end_at - now() < interval '1 day'
           THEN ceil(extract(epoch FROM s.end_at - now()) / 3600)::int || CASE WHEN s.end_at - now() <= interval '1 hour' THEN ' hour' ELSE ' hours' END
           ELSE ceil(extract(epoch FROM s.end_at - now()) / 86400)::int || ' days' END
         || ': ' || (s.sp_planned - s.sp_done)::float8 || ' SP not done',
         s.sprint || ' · ' || (s.tickets - s.done_tickets) || CASE WHEN s.tickets - s.done_tickets = 1 THEN ' ticket' ELSE ' tickets' END || ' not done', s.sprint_url, 'info', 0,
         w.id, 'sprint:' || s.jql, 0, w.pos
  FROM board_sprint_summary s JOIN w ON w.kind = 'sprint' AND ${pick('w.s', 'boards', [['jql', 's.jql']])}
  WHERE s.platform = 'all' AND s.end_at > now() AND s.end_at <= now() + interval '${SPRINT_END_DAYS} days' AND s.tickets > s.done_tickets`,
];

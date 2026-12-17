// The notifications of Honeycomb, for the notification panel and the morning message (scripts/cards.mjs → briefSql).
// See integrations/incidents/brief.mjs for the parts: ctes (WITH parts, names unique on the whole brief, they can read the
// widgets `w`: id, kind, settings s, place pos) and items (SELECTs with the columns of the brief items). The items read
// only the views of view.sql and run as board_ro.

export const ctes = [];

export const items = [
  `SELECT 1, '▲', 'flame', 'SLO burn alert: ' || s.name, COALESCE('Budget left: ' || round(s.budget_remaining, 1) || '% · ', '') || COALESCE(s.burn_alerts, 'Honeycomb'), s.url, 'bad', 0,
         w.id, 'slo:' || s.name, 0, w.pos
  FROM board_honeycomb_slos s JOIN w ON w.kind = 'hc-slos' WHERE s.state = 'triggered'`,
  `SELECT 2, '▽', 'battery-low', 'SLO out of budget: ' || s.name, concat_ws(' · ', 'Budget left: ' || round(s.budget_remaining, 1) || '%', 'Honeycomb'), s.url, 'warn', 0,
         w.id, 'slo:' || s.name, 0, w.pos
  FROM board_honeycomb_slos s JOIN w ON w.kind = 'hc-slos' WHERE s.budget_remaining <= 0 AND s.state <> 'triggered'`,
];

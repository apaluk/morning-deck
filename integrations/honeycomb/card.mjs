// The widgets of Honeycomb: the queries and the templates (scripts/cards.mjs builds the cards from them). The queries read
// only the views of view.sql and get the settings of their widget as $1. See integrations/incidents/card.mjs for the parts.
import { SETTINGS, pick } from '../../scripts/card-kit.mjs';

/** The name of the integration in board_errors and board_updates (view.sql). */
export const name = 'Honeycomb';
const HC_EMPTY = 'No Honeycomb data. Add the data with the widget settings.';

/**
 * The widget kinds (setup.widgets in panel.json). See integrations/incidents/card.mjs. The SLO widget shows the 4 worst SLOs
 * (the snapshot sorts them); the query widget shows the total and the top 3 groups (an address without its host, so the
 * path is readable; the full value is in the tooltip).
 */
export const kinds = {
  'hc-slos': {
    size: [9, 5],
    order: 7,
    card: () => ({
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
  },
  'hc-queries': {
    size: [9, 5],
    order: 8,
    card: () => ({
      sql: `
SELECT q.label, q.url, q.time_window, q.total, q.error,
       CASE WHEN q.total > 0 THEN 'warn' ELSE 'good' END AS tone,
       (SELECT COALESCE(json_agg(json_build_object('key', r.key, 'short', COALESCE(NULLIF(regexp_replace(r.key, '^https?://[^/]+', ''), ''), r.key), 'value', r.value) ORDER BY r.rank), '[]')
          FROM board_honeycomb_rows r WHERE r.query_rank = q.rank AND r.rank <= 3) AS top
FROM board_honeycomb_queries q
WHERE ${pick(SETTINGS, 'queries', [['label', 'q.label']])} ORDER BY q.rank`,
      file: 'hc-queries.hbs', opts: { title: 'Honeycomb · queries', empty: HC_EMPTY },
    }),
  },
};

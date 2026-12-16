// The widget of the incidents: the query, the templates and the script (scripts/cards.mjs builds the cards from it).
// The query reads only the views of view.sql. It gets the settings of its widget as $1 (the selected queues).
import { SETTINGS, fileReader, pick } from '../../scripts/card-kit.mjs';

const read = fileReader(import.meta.url);

/** The name of the integration in board_errors and board_updates (view.sql). */
export const name = 'Incidents';

/**
 * The widget kinds (setup.widgets in panel.json). size: the base size in the grid, [columns, rows]. order: the place on
 * the default board. detail: the widget has a detail view, so a notification opens it. card(widget): the query, the
 * template (a file of this folder) and the options of scripts/cards.mjs → card().
 */
export const kinds = {
  incidents: {
    size: [8, 5],
    order: 4,
    detail: true,
    card: () => ({
      sql: `
SELECT i.bucket, i.key, i.title, i.url, i.status, i.status_category, i.priority,
       CASE i.sla_state WHEN 'due soon' THEN 'soon' ELSE i.sla_state END AS state,
       CASE WHEN i.sla_state = 'breached' THEN replace(COALESCE(i.sla_remaining, ''), '-', '') || ' over'
            WHEN i.sla_state = 'paused' THEN COALESCE(i.sla_remaining, '–') || ' · paused'
            WHEN i.sla_state = 'none' THEN 'no SLA' ELSE i.sla_remaining END AS time_left,
       q.queue, q.queue_url, q.total, q.others, q.truncated,
       round(extract(epoch FROM q.generated_at) * 1000) AS updated_ms
FROM board_incident_queue q
LEFT JOIN board_incidents i ON i.service_desk IS NOT DISTINCT FROM q.service_desk AND i.queue_id IS NOT DISTINCT FROM q.queue_id
WHERE ${pick(SETTINGS, 'queues', [['serviceDesk', 'q.service_desk'], ['queueId', 'q.queue_id']])}
ORDER BY CASE i.sla_state WHEN 'breached' THEN 0 WHEN 'due soon' THEN 1 WHEN 'ok' THEN 2 WHEN 'paused' THEN 3 ELSE 4 END, i.sla_remaining_ms NULLS LAST`,
      file: 'sla.hbs', opts: { title: 'Incidents', emptyFile: 'sla-empty.hbs', afterRender: read('inc-actions.js') },
    }),
  },
};

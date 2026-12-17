-- The views of the incidents (the snapshot panel_state 'incidents'). db-init runs this file after db/board.sql
-- (scripts/db-views.mjs). The widget and the notifications of this integration read only these views.

-- One row per incident: bucket 'mine' or 'unassigned'. sla_state: breached, due soon (< 24 h), paused, ok or none.
CREATE VIEW board_incidents AS
SELECT l.bucket,
       i->>'key' AS key,
       i->>'title' AS title,
       i->>'url' AS url,
       i->>'type' AS type,
       i->>'status' AS status,
       i->>'statusCategory' AS status_category,
       i->>'priority' AS priority,
       (i->'sla'->>'remainingMs')::bigint AS sla_remaining_ms,
       i->'sla'->>'remaining' AS sla_remaining,
       (i->'sla'->>'breachAt')::timestamptz AS sla_breach_at,
       CASE
         WHEN jsonb_typeof(i->'sla') IS DISTINCT FROM 'object' THEN 'none'
         WHEN COALESCE((i->'sla'->>'breached')::boolean, false) OR (i->'sla'->>'remainingMs')::bigint < 0 THEN 'breached'
         WHEN COALESCE((i->'sla'->>'paused')::boolean, false) THEN 'paused'
         WHEN (i->'sla'->>'remainingMs')::bigint < 86400000 THEN 'due soon'
         ELSE 'ok'
       END AS sla_state,
       q->>'serviceDesk' AS service_desk,
       (q->>'queueId')::int AS queue_id,
       q->>'queue' AS queue,
       q->>'queueUrl' AS queue_url,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'queues')) q
CROSS JOIN LATERAL (VALUES ('mine', q->'mine'), ('unassigned', q->'unassigned')) AS l(bucket, items)
CROSS JOIN LATERAL jsonb_array_elements(board_array(l.items)) i
WHERE s.panel = 'incidents';

-- The queues: one row for each queue of config.json (incidents.queues).
CREATE VIEW board_incident_queue AS
SELECT q->>'serviceDesk' AS service_desk,
       (q->>'queueId')::int AS queue_id,
       q->>'queue' AS queue,
       q->>'queueUrl' AS queue_url,
       (q->>'total')::int AS total,
       (q->>'othersCount')::int AS others,
       COALESCE((q->>'truncated')::boolean, false) AS truncated,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'queues')) q
WHERE s.panel = 'incidents';

-- Incidents of other people: one row per queue and person.
CREATE VIEW board_incident_others AS
SELECT q->>'serviceDesk' AS service_desk, (q->>'queueId')::int AS queue_id, o.key AS person, o.value::int AS incidents, s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'queues')) q
CROSS JOIN LATERAL jsonb_each_text(CASE WHEN jsonb_typeof(q->'othersByPerson') = 'object' THEN q->'othersByPerson' ELSE '{}'::jsonb END) o
WHERE s.panel = 'incidents';

-- The errors of the last sync, for board_errors (db/board-end.sql). panel is the name of the integration (card.mjs).
CREATE VIEW board_errors_incidents AS
SELECT 'Incidents' AS panel, q->>'queue' AS source, e AS message, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'queues')) q
CROSS JOIN LATERAL jsonb_array_elements_text(board_array(q->'errors')) e
WHERE s.panel = 'incidents';

-- The time of the last sync, for board_updates (db/board-end.sql).
CREATE VIEW board_updates_incidents AS
SELECT 'Incidents' AS panel, s.generated_at FROM panel_state s WHERE s.panel = 'incidents';

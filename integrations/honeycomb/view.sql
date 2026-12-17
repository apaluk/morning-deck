-- The views of Honeycomb (the snapshot panel_state 'honeycomb'). db-init runs this file after db/board.sql
-- (scripts/db-views.mjs). The widget and the notifications of this integration read only these views.

-- One row per Honeycomb SLO, worst first (rank). state: triggered (a burn alert fires), ok, noEvents, noAlerts or unknown.
-- budget_remaining: the error budget that is left, in %. Below 0: the SLO is out of budget.
CREATE VIEW board_honeycomb_slos AS
SELECT o.rank::int AS rank,
       o.slo->>'name' AS name,
       o.slo->>'url' AS url,
       (o.slo->>'target')::numeric AS target,
       o.slo->>'period' AS period,
       COALESCE(o.slo->>'state', 'unknown') AS state,
       (o.slo->>'compliance')::numeric AS compliance,
       (o.slo->>'budgetRemaining')::numeric AS budget_remaining,
       o.slo->>'burnAlerts' AS burn_alerts,
       (SELECT string_agg(t, ', ') FROM jsonb_array_elements_text(board_array(o.slo->'tags')) t) AS tags,
       s.data->>'environment' AS environment,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'slos')) WITH ORDINALITY AS o(slo, rank)
WHERE s.panel = 'honeycomb';

-- One row per Honeycomb query of config.json. total: the sum of all groups. time_window: for example 24h.
CREATE VIEW board_honeycomb_queries AS
SELECT q.rank::int AS rank,
       q.query->>'label' AS label,
       q.query->>'dataset' AS dataset,
       q.query->>'window' AS time_window,
       (q.query->>'total')::numeric AS total,
       q.query->>'url' AS url,
       q.query->>'error' AS error,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'queries')) WITH ORDINALITY AS q(query, rank)
WHERE s.panel = 'honeycomb';

-- The result rows of the Honeycomb queries: one row per group (key), in the order of the query.
CREATE VIEW board_honeycomb_rows AS
SELECT q.rank::int AS query_rank,
       q.query->>'label' AS label,
       r.rank::int AS rank,
       r.item->>'key' AS key,
       (r.item->>'value')::numeric AS value
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'queries')) WITH ORDINALITY AS q(query, rank)
CROSS JOIN LATERAL jsonb_array_elements(board_array(q.query->'rows')) WITH ORDINALITY AS r(item, rank)
WHERE s.panel = 'honeycomb';

-- The errors of the last sync, for board_errors (db/board-end.sql). panel is the name of the integration (card.mjs).
CREATE VIEW board_errors_honeycomb AS
SELECT 'Honeycomb' AS panel, s.data->>'environment' AS source, e AS message, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements_text(board_array(s.data->'errors')) e
WHERE s.panel = 'honeycomb';

-- The time of the last sync, for board_updates (db/board-end.sql).
CREATE VIEW board_updates_honeycomb AS
SELECT 'Honeycomb' AS panel, s.generated_at FROM panel_state s WHERE s.panel = 'honeycomb';

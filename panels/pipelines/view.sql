-- The views of the pipelines (the snapshot panel_state 'pipelines'). db-init runs this file after db/board.sql
-- (scripts/db-views.mjs). The widget and the notifications of this integration read only these views.

-- One row per completed pipeline run. result: succeeded (also partially succeeded, then partial is true), failed or
-- canceled. duration_s is null when the run has no start time. The commit has a message and an author only for the
-- newest runs and the newest failed runs; failed_step and failed_message only for failed runs (n8n: Pick run details).
CREATE VIEW board_pipeline_runs AS
SELECT r->>'pipeline' AS pipeline,
       (r->>'pipelineId')::int AS pipeline_id,
       (r->>'id')::bigint AS run_id,
       r->>'number' AS number,
       CASE WHEN r->>'result' = 'partial' THEN 'succeeded' ELSE r->>'result' END AS result,
       r->>'result' = 'partial' AS partial,
       r->>'branch' AS branch,
       r->>'by' AS requested_by,
       r->>'reason' AS reason,
       (r->>'startedAt')::timestamptz AS started_at,
       (r->>'finishedAt')::timestamptz AS finished_at,
       round(extract(epoch FROM (r->>'finishedAt')::timestamptz - (r->>'startedAt')::timestamptz))::int AS duration_s,
       r->>'url' AS url,
       r->'commit'->>'sha' AS commit_sha,
       r->'commit'->>'message' AS commit_message,
       r->'commit'->>'author' AS commit_author,
       r->'commit'->>'url' AS commit_url,
       r->>'failedStep' AS failed_step,
       r->>'failedMessage' AS failed_message,
       r->>'org' AS org,
       r->>'project' AS project,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'runs')) r
WHERE s.panel = 'pipelines';

-- One row per selected pipeline, with the link to its page and to the pipelines of its project. The failure rate limits
-- are not here: each widget has its own (settings.limits).
CREATE VIEW board_pipelines AS
SELECT p->>'label' AS pipeline,
       (p->>'id')::int AS pipeline_id,
       p->>'url' AS url,
       p->>'org' AS org,
       p->>'project' AS project,
       'https://dev.azure.com/' || (p->>'org') || '/' || replace(p->>'project', ' ', '%20') || '/_build' AS project_url,
       COALESCE((s.data->>'truncated')::boolean, false) AS truncated,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'pipelines')) p
WHERE s.panel = 'pipelines';

-- The errors of the last sync, for board_errors (db/board-end.sql). panel is the name of the integration (card.mjs).
CREATE VIEW board_errors_pipelines AS
SELECT 'Pipelines' AS panel, 'Azure DevOps' AS source, e AS message, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements_text(board_array(s.data->'errors')) e
WHERE s.panel = 'pipelines';

-- The time of the last sync, for board_updates (db/board-end.sql).
CREATE VIEW board_updates_pipelines AS
SELECT 'Pipelines' AS panel, s.generated_at FROM panel_state s WHERE s.panel = 'pipelines';

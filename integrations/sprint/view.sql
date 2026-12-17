-- The views of the sprint (the snapshot panel_state 'sprint'). db-init runs this file after db/board.sql
-- (scripts/db-views.mjs). The widget and the notifications of this integration read only these views.

-- One row per ticket of the current sprint of each board (sprint.boards of config.json). jql names the board: it is what
-- a widget selects its board by. stage: open, progress, review, test or done (stage_order sorts them).
-- platforms: the names for display; is_android, is_ios and is_bff filter (a ticket can have two platforms).
CREATE VIEW board_sprint AS
SELECT b->>'jql' AS jql,
       i->>'key' AS key,
       i->>'title' AS title,
       i->>'url' AS url,
       i->>'type' AS type,
       i->>'status' AS status,
       i->>'stage' AS stage,
       CASE i->>'stage' WHEN 'open' THEN 1 WHEN 'progress' THEN 2 WHEN 'review' THEN 3 WHEN 'test' THEN 4 WHEN 'done' THEN 5 END AS stage_order,
       (i->>'sp')::numeric AS sp,
       i->>'assignee' AS assignee,
       (SELECT string_agg(CASE v WHEN 'ios' THEN 'iOS' WHEN 'bff' THEN 'BFF' ELSE initcap(v) END, ', ' ORDER BY v)
          FROM jsonb_array_elements_text(board_array(i->'platforms')) v) AS platforms,
       board_array(i->'platforms') @> '"android"' AS is_android,
       board_array(i->'platforms') @> '"ios"' AS is_ios,
       board_array(i->'platforms') @> '"bff"' AS is_bff,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'boards')) b
CROSS JOIN LATERAL jsonb_array_elements(board_array(b->'issues')) i
WHERE s.panel = 'sprint';

-- The numbers of each filter: one row per platform ('all', 'android', 'ios', 'bff'), with the tickets and the story
-- points (SP) of each stage, and the sprint itself. SP: planned = all, done, in progress (progress + review + test), open.
CREATE VIEW board_sprint_summary AS
SELECT b->>'jql' AS jql,
       b->>'project' AS project,
       p.key AS platform,
       (p.value->>'count')::int AS tickets,
       COALESCE((p.value->>'unestimated')::int, 0) AS unestimated,
       COALESCE((p.value->'sp'->>'planned')::numeric, 0) AS sp_planned,
       COALESCE((p.value->'sp'->>'done')::numeric, 0) AS sp_done,
       COALESCE((p.value->'sp'->>'inProgress')::numeric, 0) AS sp_in_progress,
       COALESCE((p.value->'sp'->>'open')::numeric, 0) AS sp_open,
       COALESCE((p.value->'byStage'->'open'->>'count')::int, 0) AS open_tickets,
       COALESCE((p.value->'byStage'->'open'->>'sp')::numeric, 0) AS open_sp,
       COALESCE((p.value->'byStage'->'progress'->>'count')::int, 0) AS progress_tickets,
       COALESCE((p.value->'byStage'->'progress'->>'sp')::numeric, 0) AS progress_sp,
       COALESCE((p.value->'byStage'->'review'->>'count')::int, 0) AS review_tickets,
       COALESCE((p.value->'byStage'->'review'->>'sp')::numeric, 0) AS review_sp,
       COALESCE((p.value->'byStage'->'test'->>'count')::int, 0) AS test_tickets,
       COALESCE((p.value->'byStage'->'test'->>'sp')::numeric, 0) AS test_sp,
       COALESCE((p.value->'byStage'->'done'->>'count')::int, 0) AS done_tickets,
       COALESCE((p.value->'byStage'->'done'->>'sp')::numeric, 0) AS done_sp,
       b->'sprint'->>'name' AS sprint,
       (b->'sprint'->>'startDate')::timestamptz AS start_at,
       (b->'sprint'->>'endDate')::timestamptz AS end_at,
       b->>'url' AS sprint_url,
       (b->>'total')::int AS total,
       COALESCE((b->>'truncated')::boolean, false) AS truncated,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'boards')) b
CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(b->'summary') = 'object' THEN b->'summary' ELSE '{}'::jsonb END) p
WHERE s.panel = 'sprint';

-- The errors of the last sync, for board_errors (db/board-end.sql). panel is the name of the integration (card.mjs).
CREATE VIEW board_errors_sprint AS
SELECT 'Sprint' AS panel, COALESCE(b->'sprint'->>'name', b->>'project') AS source, e AS message, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'boards')) b
CROSS JOIN LATERAL jsonb_array_elements_text(board_array(b->'errors')) e
WHERE s.panel = 'sprint';

-- The time of the last sync, for board_updates (db/board-end.sql).
CREATE VIEW board_updates_sprint AS
SELECT 'Sprint' AS panel, s.generated_at FROM panel_state s WHERE s.panel = 'sprint';

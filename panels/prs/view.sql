-- The views of the pull requests (the snapshot panel_state 'prs'). db-init runs this file after db/board.sql
-- (scripts/db-views.mjs). The widget and the notifications of this integration read only these views.

-- One row per pull request: list 'mine' or 'review'.
CREATE VIEW board_prs AS
SELECT r->>'label' AS repo,
       r->>'org' AS org,
       r->>'project' AS project,
       -- The place of the repo in config.json (prs.repos): the PR card shows the repos in this order
       rr.repo_pos::int AS repo_pos,
       l.list,
       (p->>'prId')::int AS pr_id,
       p->>'title' AS title,
       p->>'url' AS url,
       p->>'author' AS author,
       COALESCE((p->>'isDraft')::boolean, false) AS is_draft,
       COALESCE((p->>'hasConflicts')::boolean, false) AS has_conflicts,
       p->>'targetBranch' AS target_branch,
       COALESCE(p->'build'->>'state', 'none') AS build_state,
       p->'build'->>'failedStep' AS failed_step,
       p->'build'->>'url' AS build_url,
       (p->'comments'->>'unresolved')::int AS unresolved_comments,
       (p->'comments'->>'total')::int AS comments,
       (SELECT count(*) FROM jsonb_array_elements(board_array(p->'reviewers')) v
         WHERE (v->>'vote')::int >= 5 AND NOT COALESCE((v->>'isGroup')::boolean, false))::int AS approvals,
       (SELECT string_agg(CASE (v->>'vote')::int WHEN 10 THEN '✓ ' WHEN 5 THEN '✓ ' WHEN -5 THEN '⏳ ' WHEN -10 THEN '✗ ' END
                          || (v->>'name'), ', ' ORDER BY (v->>'vote')::int DESC)
          FROM jsonb_array_elements(board_array(p->'reviewers')) v
         WHERE (v->>'vote')::int <> 0 AND NOT COALESCE((v->>'isGroup')::boolean, false)) AS reviewers,
       (SELECT COALESCE(jsonb_agg(jsonb_build_object('name', v->>'name', 'vote', (v->>'vote')::int) ORDER BY (v->>'vote')::int DESC), '[]')
          FROM jsonb_array_elements(board_array(p->'reviewers')) v
         WHERE (v->>'vote')::int <> 0 AND NOT COALESCE((v->>'isGroup')::boolean, false)) AS reviewer_votes,
       (p->>'createdAt')::timestamptz AS created_at,
       (p->>'lastPushAt')::timestamptz AS last_push_at,
       COALESCE((p->>'ready')::boolean, false) AS ready,
       COALESCE((p->>'problem')::boolean, false) AS problem,
       COALESCE((p->>'needsMe')::boolean, false) AS needs_me,
       -- A reviewer waits for the author (vote -5) or rejected the PR (vote -10)
       EXISTS (SELECT 1 FROM jsonb_array_elements(board_array(p->'reviewers')) v
                WHERE (v->>'vote')::int < 0 AND NOT COALESCE((v->>'isGroup')::boolean, false)) AS changes_requested,
       -- The build button of my PRs: {label, title, params}. params is the body for the n8n webhook <path>/action.
       CASE WHEN l.list = 'mine' THEN
         (SELECT jsonb_build_object('label', a.label, 'title', a.title,
                   'params', jsonb_build_object('org', r->>'org', 'project', r->>'project') || a.params)
            FROM (SELECT * FROM (VALUES
                    (1, 'Rerun', 'Retry the failed jobs',
                     CASE WHEN p->'build'->>'state' = 'failed' AND p->'build'->>'failedBuildId' IS NOT NULL
                          THEN jsonb_build_object('action', 'rerun', 'buildId', p->'build'->>'failedBuildId') END),
                    (2, 'Rebuild', 'Queue the build again',
                     CASE WHEN p->'build'->>'state' = 'expired' AND p->'build'->'expired'->0 IS NOT NULL THEN
                       CASE WHEN p->'build'->'expired'->0->>'evaluationId' IS NOT NULL
                            THEN jsonb_build_object('action', 'rebuild', 'evaluationId', p->'build'->'expired'->0->>'evaluationId')
                            ELSE jsonb_build_object('action', 'rebuild', 'definitionId', p->'build'->'expired'->0->>'definitionId', 'prId', p->>'prId') END
                     END),
                    (3, 'Run build', 'Queue a build of this PR',
                     CASE WHEN COALESCE(p->'build'->>'state', 'none') = 'none' AND r->>'buildDefinitionId' IS NOT NULL
                          THEN jsonb_build_object('action', 'rebuild', 'definitionId', r->>'buildDefinitionId', 'prId', p->>'prId') END)
                  ) v(ord, label, title, params)) a
           WHERE a.params IS NOT NULL ORDER BY a.ord LIMIT 1)
       END AS action,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'repos')) WITH ORDINALITY AS rr(r, repo_pos)
CROSS JOIN LATERAL (VALUES ('mine', r->'mine'), ('review', r->'review')) AS l(list, items)
CROSS JOIN LATERAL jsonb_array_elements(board_array(l.items)) p
WHERE s.panel = 'prs';

-- The errors of the last sync, for board_errors (db/board-end.sql). panel is the name of the integration (card.mjs).
CREATE VIEW board_errors_prs AS
SELECT 'Pull requests' AS panel, r->>'label' AS source, r->>'error' AS message, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'repos')) r
WHERE s.panel = 'prs' AND r->>'error' IS NOT NULL;

-- The time of the last sync, for board_updates (db/board-end.sql).
CREATE VIEW board_updates_prs AS
SELECT 'Pull requests' AS panel, s.generated_at FROM panel_state s WHERE s.panel = 'prs';

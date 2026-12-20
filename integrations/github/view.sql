-- The views of GitHub (the snapshot panel_state 'github'). db-init runs this file after db/board.sql (scripts/db-views.mjs).
-- The widgets and the notifications of this integration read only these views.

-- One row per open pull request. grp: mine, review (a review waits for me), bots or other. reviewer_votes uses the
-- numbers of the helper `votes`: 10 approved, -10 changes requested, -5 a review is requested and not given yet.
CREATE VIEW board_gh_prs AS
SELECT r->>'owner' AS owner,
       r->>'repo' AS repo_name,
       COALESCE(NULLIF(r->>'label', ''), r->>'repo') AS repo,
       rr.repo_pos::int AS repo_pos,
       r->>'viewer' AS viewer,
       p->>'group' AS grp,
       (p->>'number')::int AS number,
       p->>'title' AS title,
       p->>'url' AS url,
       p->>'author' AS author,
       COALESCE((p->>'isBot')::boolean, false) AS is_bot,
       COALESCE((p->>'isDraft')::boolean, false) AS is_draft,
       (p->>'createdAt')::timestamptz AS created_at,
       (p->>'updatedAt')::timestamptz AS updated_at,
       p->>'mergeable' AS mergeable,
       p->>'reviewDecision' AS review_decision,
       COALESCE((p->>'waitsForMe')::boolean, false) AS waits_for_me,
       (p->>'requestedAt')::timestamptz AS requested_at,
       COALESCE((p->>'unresolved')::int, 0) AS unresolved_comments,
       COALESCE(p->>'build', 'none') AS build_state,
       p->'failedCheck'->>'name' AS failed_check,
       p->'failedCheck'->>'url' AS failed_check_url,
       (SELECT COALESCE(jsonb_agg(v ORDER BY (v->>'vote')::int DESC), '[]'::jsonb) FROM (
          SELECT jsonb_build_object('name', x->>'name', 'vote', CASE x->>'state' WHEN 'APPROVED' THEN 10 WHEN 'CHANGES_REQUESTED' THEN -10 END) AS v
            FROM jsonb_array_elements(board_array(p->'reviews')) x WHERE x->>'state' IN ('APPROVED', 'CHANGES_REQUESTED')
          UNION ALL
          SELECT jsonb_build_object('name', q, 'vote', -5) FROM jsonb_array_elements_text(board_array(p->'requested')) q
        ) t) AS reviewer_votes,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'repos')) WITH ORDINALITY AS rr(r, repo_pos)
CROSS JOIN LATERAL jsonb_array_elements(board_array(r->'prs')) p
WHERE s.panel = 'github';

-- One row per selected workflow, with the link to its page.
CREATE VIEW board_gh_workflows AS
SELECT w->>'owner' AS owner,
       w->>'repo' AS repo,
       w->>'workflow' AS workflow,
       w->>'branch' AS branch,
       COALESCE(NULLIF(w->>'label', ''), w->>'workflow') AS label,
       w->>'url' AS url,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'workflows')) w
WHERE s.panel = 'github';

-- One row per completed workflow run. result: succeeded, failed or canceled (the other conclusions).
CREATE VIEW board_gh_runs AS
SELECT r->>'owner' AS owner,
       r->>'repo' AS repo,
       r->>'workflow' AS workflow,
       r->>'branch' AS branch,
       COALESCE(NULLIF(r->>'label', ''), r->>'workflow') AS label,
       (r->>'id')::bigint AS run_id,
       r->>'number' AS number,
       r->>'title' AS title,
       r->>'event' AS event,
       r->>'by' AS requested_by,
       r->>'runBranch' AS run_branch,
       r->>'result' AS result,
       (r->>'startedAt')::timestamptz AS started_at,
       (r->>'finishedAt')::timestamptz AS finished_at,
       round(extract(epoch FROM (r->>'finishedAt')::timestamptz - (r->>'startedAt')::timestamptz))::int AS duration_s,
       r->>'url' AS url,
       r->>'sha' AS commit_sha,
       r->>'message' AS commit_message,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'runs')) r
WHERE s.panel = 'github';

-- The errors of the last sync, for board_errors (db/board-end.sql). panel is the name of the integration (card.mjs).
-- The time of the last sync, for a widget that has no PR or run to read it from.
CREATE VIEW board_gh_sync AS
SELECT s.generated_at FROM panel_state s WHERE s.panel = 'github';

CREATE VIEW board_errors_github AS
SELECT 'GitHub' AS panel, 'GitHub' AS source, e AS message, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements_text(board_array(s.data->'errors')) e
WHERE s.panel = 'github';

-- The time of the last sync, for board_updates (db/board-end.sql).
CREATE VIEW board_updates_github AS
SELECT 'GitHub' AS panel, s.generated_at FROM panel_state s WHERE s.panel = 'github';

-- Read-only access for the board. The db-init service of docker-compose.yml runs this file after db/schema.sql,
-- each time the stack starts. Every statement is idempotent.
-- psql variable: board_password (from BOARD_DB_PASSWORD in .env).

-- Clean-up of a database from before the rename: the views grafana_*, the function grafana_array and the role grafana_ro
-- (the names of the old Grafana dashboard). Nothing happens when they are not there.
DROP VIEW IF EXISTS grafana_sprint, grafana_sprint_summary, grafana_prs, grafana_incidents, grafana_incident_queue, grafana_incident_others, grafana_crash_apps, grafana_crash_issues, grafana_crash_history, grafana_crash_totals, grafana_play_releases, grafana_play_log, grafana_play_process, grafana_honeycomb_slos, grafana_honeycomb_queries, grafana_honeycomb_rows, grafana_pipeline_runs, grafana_pipelines, grafana_errors, grafana_updates;
DROP FUNCTION IF EXISTS grafana_array(jsonb);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'grafana_ro') THEN
    DROP OWNED BY grafana_ro;
    DROP ROLE grafana_ro;
  END IF;
END
$$;

-- The role. ALTER keeps the password the same as in .env.
SELECT 'CREATE ROLE board_ro LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'board_ro') \gexec
ALTER ROLE board_ro WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'board_password';
ALTER ROLE board_ro SET default_transaction_read_only = on;

-- A JSON array, or an empty array for null and other types. jsonb_array_elements fails on a scalar.
CREATE OR REPLACE FUNCTION board_array(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS
$$ SELECT CASE WHEN jsonb_typeof(j) = 'array' THEN j ELSE '[]'::jsonb END $$;

-- Views turn the panel snapshots (panel_state.data) into plain columns. The board reads only the views.
-- A changed view is dropped and created again, because CREATE OR REPLACE VIEW cannot remove or rename columns.
DROP VIEW IF EXISTS board_sprint, board_sprint_summary, board_prs, board_incidents, board_incident_queue, board_incident_others, board_crash_apps, board_crash_issues, board_crash_history, board_crash_totals, board_play_releases, board_play_log, board_play_process, board_honeycomb_slos, board_honeycomb_queries, board_honeycomb_rows, board_pipeline_runs, board_pipelines, board_errors, board_updates;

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

-- Each app in the latest Crashlytics snapshot: all versions and the latest release. console_url is the app in the
-- Firebase console (config.json), build is the build number of the latest release. The alert limits are not here: each
-- widget has its own (settings.limits). app_id is what a widget selects its apps by.
CREATE VIEW board_crash_apps AS
SELECT a->>'label' AS app,
       a->>'appId' AS app_id,
       (a->>'crashFreeUsers')::numeric AS crash_free_users,
       (a->>'crashFreeSessions')::numeric AS crash_free_sessions,
       (a->>'anrRate')::numeric AS anr_rate,
       (a->>'users')::bigint AS users,
       (a->>'days')::int AS days,
       a->'latest'->>'version' AS version,
       (a->'latest'->>'crashFreeUsers')::numeric AS release_crash_free_users,
       (a->'latest'->>'crashFreeSessions')::numeric AS release_crash_free_sessions,
       (a->'latest'->>'anrRate')::numeric AS release_anr_rate,
       (a->'latest'->>'users')::bigint AS release_users,
       s.generated_at,
       a->>'console' AS console_url,
       a->'latest'->>'build' AS build
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'apps')) a
WHERE s.panel = 'crash';

-- Crashes of the latest snapshot: kind 'top' or 'new' (latest release), or 'all' (top crashes of all versions).
CREATE VIEW board_crash_issues AS
SELECT a->>'label' AS app,
       a->>'appId' AS app_id,
       l.kind,
       l.rank::int AS rank,
       i->>'title' AS title,
       i->>'subtitle' AS subtitle,
       (i->>'users')::bigint AS users,
       (i->>'events')::bigint AS events,
       i->>'url' AS url,
       CASE WHEN l.kind = 'all' THEN NULL ELSE a->>'issuesVersion' END AS version,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'apps')) a
CROSS JOIN LATERAL (
  SELECT 'top' AS kind, e.value, e.ordinality AS rank FROM jsonb_array_elements(board_array(a->'top')) WITH ORDINALITY e
  UNION ALL
  SELECT 'new', e.value, e.ordinality FROM jsonb_array_elements(board_array(a->'fresh')) WITH ORDINALITY e
  UNION ALL
  SELECT 'all', e.value, e.ordinality FROM jsonb_array_elements(board_array(a->'topAll')) WITH ORDINALITY e
) AS l(kind, i, rank)
WHERE s.panel = 'crash';

-- The history of the rates: one row per point. scope 'all' (all versions) or 'release' (the latest release, with its
-- version), granularity 'hour' (last 7 days) or 'day' (last 90 days). young: the release has fewer than 7 daily points.
CREATE VIEW board_crash_history AS
SELECT a->>'label' AS app,
       a->>'appId' AS app_id,
       l.scope,
       l.version,
       g.granularity,
       COALESCE((l.history->>'young')::boolean, false) AS young,
       (p->>'t')::timestamptz AS t,
       (p->>'crashFreeUsers')::numeric AS crash_free_users,
       (p->>'crashFreeSessions')::numeric AS crash_free_sessions,
       (p->>'anrRate')::numeric AS anr_rate,
       (p->>'users')::bigint AS users,
       (p->>'sessions')::bigint AS sessions
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'apps')) a
CROSS JOIN LATERAL (VALUES ('all', NULL::text, a->'history'), ('release', a->'latest'->>'version', a->'latest'->'history')) AS l(scope, version, history)
CROSS JOIN LATERAL (VALUES ('hour', l.history->'hour'), ('day', l.history->'day')) AS g(granularity, points)
CROSS JOIN LATERAL jsonb_array_elements(board_array(g.points)) p
WHERE s.panel = 'crash';

-- The totals of each range of the range chooser (24h, 7d, 30d, 90d), for the card numbers. scope 'all' or 'release'.
-- users are distinct users in the whole range, not a sum of the points.
CREATE VIEW board_crash_totals AS
SELECT a->>'label' AS app,
       a->>'appId' AS app_id,
       l.scope,
       r.key AS range,
       (r.value->>'crashFreeUsers')::numeric AS crash_free_users,
       (r.value->>'crashFreeSessions')::numeric AS crash_free_sessions,
       (r.value->>'anrRate')::numeric AS anr_rate,
       (r.value->>'users')::bigint AS users,
       (r.value->>'sessions')::bigint AS sessions
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'apps')) a
CROSS JOIN LATERAL (VALUES ('all', a->'totals'), ('release', a->'latest'->'totals')) AS l(scope, totals)
CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(l.totals) = 'object' THEN l.totals ELSE '{}'::jsonb END) r
WHERE s.panel = 'crash';

-- One row per Google Play release, in the order of the snapshot (apps, tracks, releases). version_name is the first
-- version code when the release has no name (a draft). rollout_pct is empty when the release has no user fraction.
-- version_code is the first version code. first_seen and baseline come from the release log (play_release_log): empty
-- for a release that is not logged (a draft). status_since and status_baseline come from the latest row of the rollout
-- log (play_rollout_log): since when the release has its current status and percent (baseline: since the tracking
-- started). The lateral subqueries keep the snapshot order (no hash join).
CREATE VIEW board_play_releases AS
SELECT a->>'label' AS app,
       a->>'packageName' AS package_name,
       tr->>'track' AS track,
       COALESCE(rl->>'name', board_array(rl->'versionCodes')->>0) AS version_name,
       (SELECT string_agg(c, ', ' ORDER BY n) FROM jsonb_array_elements_text(board_array(rl->'versionCodes')) WITH ORDINALITY v(c, n)) AS version_codes,
       rl->>'status' AS status,
       (rl->>'rolloutPct')::numeric AS rollout_pct,
       a->>'consoleUrl' AS console_url,
       s.generated_at,
       (board_array(rl->'versionCodes')->>0)::bigint AS version_code,
       lg.first_seen,
       lg.baseline,
       st.since AS status_since,
       st.baseline AS status_baseline
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'apps')) a
CROSS JOIN LATERAL jsonb_array_elements(board_array(a->'tracks')) tr
CROSS JOIN LATERAL jsonb_array_elements(board_array(tr->'releases')) rl
LEFT JOIN LATERAL (SELECT l.first_seen, l.baseline FROM play_release_log l
                   WHERE l.package_name = a->>'packageName' AND l.track = tr->>'track'
                     AND l.version_code = (board_array(rl->'versionCodes')->>0)::bigint) lg ON true
LEFT JOIN LATERAL (SELECT l.since, l.baseline FROM play_rollout_log l
                   WHERE l.package_name = a->>'packageName' AND l.track = tr->>'track'
                     AND l.version_code = (board_array(rl->'versionCodes')->>0)::bigint
                   ORDER BY l.since DESC LIMIT 1) st ON true
WHERE s.panel = 'play';

-- The Google Play release log: one row per logged release, newest first. app is the label of the package in the latest
-- snapshot (the package name when the app is no longer configured). baseline: seen at the first run, date unknown.
CREATE VIEW board_play_log AS
SELECT COALESCE((SELECT a->>'label' FROM panel_state s
                 CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'apps')) a
                 WHERE s.panel = 'play' AND a->>'packageName' = l.package_name LIMIT 1), l.package_name) AS app,
       l.package_name, l.track, l.version_code, l.version_name, l.first_seen, l.baseline
FROM play_release_log l
ORDER BY l.first_seen DESC, l.package_name, l.track, l.version_code DESC;

-- The Google Play release process: one row per app of the latest snapshot, from the release and rollout logs. Unknown
-- values are NULL, never invented.
--   lead_time_last, lead_time_median5: for a version code, the time from its first sight on any track to its first sight
--     on production, when neither sight is a baseline (seen at the first run: the real date is unknown). last = the
--     release that reached production last; median of the last 5 (lead_time_n of them), NULL with fewer than 2.
--   last_release_*: the newest stable production release (completed, highest version code) and its first sight on
--     production. last_release_baseline: it was already out at the first run, so the days are "at least".
--   rollout_*: the production release in rollout (inProgress or halted, newer than the stable one), and since when it
--     has its status and percent (rollout log; baseline: since the tracking started, so "at least").
--   A rollout is stalled when it is in progress at the same percent for the days of the widget (settings.limits.stalledDays).
--     The widgets decide that with rollout_status and rollout_days. A halted rollout is never stalled (it is worse: the
--     notification panel shows it in red).
-- The days are whole days up to now().
CREATE VIEW board_play_process AS
WITH apps AS (
  SELECT a->>'label' AS app, a->>'packageName' AS package_name, a->>'consoleUrl' AS console_url,
         s.generated_at, x.n
  FROM panel_state s
  CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'apps')) WITH ORDINALITY x(a, n)
  WHERE s.panel = 'play'
), leads AS (
  SELECT l.package_name, p.first_seen - min(l.first_seen) AS lead,
         row_number() OVER (PARTITION BY l.package_name ORDER BY p.first_seen DESC, l.version_code DESC) AS k
  FROM play_release_log l
  JOIN play_release_log p ON p.package_name = l.package_name AND p.version_code = l.version_code AND p.track = 'production'
  GROUP BY l.package_name, l.version_code, p.first_seen
  HAVING NOT bool_or(l.baseline)
), lead_stats AS (
  SELECT package_name,
         min(lead) FILTER (WHERE k = 1) AS lead_last,
         CASE WHEN count(*) FILTER (WHERE k <= 5) >= 2 THEN percentile_cont(0.5) WITHIN GROUP (ORDER BY lead) FILTER (WHERE k <= 5) END AS lead_median5,
         count(*) FILTER (WHERE k <= 5) AS lead_n
  FROM leads GROUP BY package_name
), stable AS (
  SELECT DISTINCT ON (package_name) package_name, version_name, version_code, first_seen, baseline
  FROM board_play_releases
  WHERE track = 'production' AND status = 'completed' AND version_code IS NOT NULL
  ORDER BY package_name, version_code DESC
), rolling AS (
  SELECT DISTINCT ON (r.package_name) r.package_name, r.version_name, r.version_code, r.status, r.rollout_pct, r.status_since, r.status_baseline
  FROM board_play_releases r
  LEFT JOIN stable s ON s.package_name = r.package_name
  WHERE r.track = 'production' AND r.status IN ('inProgress', 'halted') AND r.version_code IS NOT NULL
    AND (s.version_code IS NULL OR r.version_code > s.version_code)
  ORDER BY r.package_name, r.version_code DESC
)
SELECT a.app,
       a.package_name,
       a.console_url,
       ls.lead_last AS lead_time_last,
       ls.lead_median5 AS lead_time_median5,
       COALESCE(ls.lead_n, 0)::int AS lead_time_n,
       st.version_name AS last_release_version,
       st.first_seen AS last_release_at,
       st.baseline AS last_release_baseline,
       -- GREATEST ignores NULL: without CASE an unknown time would give 0 days
       CASE WHEN st.first_seen IS NOT NULL THEN GREATEST(0, floor(extract(epoch FROM now() - st.first_seen) / 86400))::int END AS days_since_release,
       ro.version_name AS rollout_version,
       ro.version_code AS rollout_version_code,
       ro.rollout_pct,
       ro.status AS rollout_status,
       ro.status_since AS rollout_since,
       CASE WHEN ro.status_since IS NOT NULL THEN GREATEST(0, floor(extract(epoch FROM now() - ro.status_since) / 86400))::int END AS rollout_days,
       ro.status_baseline AS rollout_baseline,
       a.generated_at
FROM apps a
LEFT JOIN lead_stats ls ON ls.package_name = a.package_name
LEFT JOIN stable st ON st.package_name = a.package_name
LEFT JOIN rolling ro ON ro.package_name = a.package_name
ORDER BY a.n;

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

-- Errors of the last run, from all panels.
CREATE VIEW board_errors AS
SELECT 'Pull requests' AS panel, r->>'label' AS source, r->>'error' AS message, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'repos')) r
WHERE s.panel = 'prs' AND r->>'error' IS NOT NULL
UNION ALL
SELECT 'Crashlytics', a->>'label', e, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'apps')) a
CROSS JOIN LATERAL jsonb_array_elements_text(board_array(a->'errors')) e
WHERE s.panel = 'crash'
UNION ALL
SELECT 'Incidents', q->>'queue', e, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'queues')) q
CROSS JOIN LATERAL jsonb_array_elements_text(board_array(q->'errors')) e
WHERE s.panel = 'incidents'
UNION ALL
SELECT 'Google Play', a->>'label', e, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'apps')) a
CROSS JOIN LATERAL jsonb_array_elements_text(board_array(a->'errors')) e
WHERE s.panel = 'play'
UNION ALL
SELECT 'Google Play', NULL, e, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements_text(board_array(s.data->'errors')) e
WHERE s.panel = 'play'
UNION ALL
SELECT 'Honeycomb', s.data->>'environment', e, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements_text(board_array(s.data->'errors')) e
WHERE s.panel = 'honeycomb'
UNION ALL
SELECT 'Sprint', COALESCE(b->'sprint'->>'name', b->>'project'), e, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'boards')) b
CROSS JOIN LATERAL jsonb_array_elements_text(board_array(b->'errors')) e
WHERE s.panel = 'sprint'
UNION ALL
SELECT 'Pipelines', 'Azure DevOps', e, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements_text(board_array(s.data->'errors')) e
WHERE s.panel = 'pipelines';

-- The time of the last run of each panel.
CREATE VIEW board_updates AS
SELECT CASE panel WHEN 'prs' THEN 'Pull requests' WHEN 'crash' THEN 'Crashlytics' WHEN 'incidents' THEN 'Incidents'
                  WHEN 'play' THEN 'Google Play' WHEN 'honeycomb' THEN 'Honeycomb' WHEN 'sprint' THEN 'Sprint' WHEN 'pipelines' THEN 'Pipelines' ELSE panel END AS panel,
       generated_at
FROM panel_state;

-- The board reads only these objects.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM board_ro;
GRANT CONNECT ON DATABASE morning_deck TO board_ro;
GRANT USAGE ON SCHEMA public TO board_ro;
GRANT SELECT ON board_prs, board_incidents, board_incident_queue, board_incident_others, board_crash_apps, board_crash_issues,
                board_crash_history, board_crash_totals, board_play_releases, board_play_log, board_play_process,
                board_honeycomb_slos, board_honeycomb_queries, board_honeycomb_rows, board_sprint, board_sprint_summary, board_pipeline_runs, board_pipelines,
                board_errors, board_updates TO board_ro;

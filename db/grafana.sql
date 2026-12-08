-- Read-only access for Grafana. The grafana-init service of docker-compose.yml runs this file after db/schema.sql,
-- each time Grafana starts. Every statement is idempotent.
-- psql variable: grafana_password (from GRAFANA_DB_PASSWORD in .env).

-- The role. ALTER keeps the password the same as in .env.
SELECT 'CREATE ROLE grafana_ro LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'grafana_ro') \gexec
ALTER ROLE grafana_ro WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'grafana_password';
ALTER ROLE grafana_ro SET default_transaction_read_only = on;

-- A JSON array, or an empty array for null and other types. jsonb_array_elements fails on a scalar.
CREATE OR REPLACE FUNCTION grafana_array(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS
$$ SELECT CASE WHEN jsonb_typeof(j) = 'array' THEN j ELSE '[]'::jsonb END $$;

-- Views turn the panel snapshots (panel_state.data) into plain columns. Grafana reads only the views.
-- A changed view is dropped and created again, because CREATE OR REPLACE VIEW cannot remove or rename columns.
DROP VIEW IF EXISTS grafana_sprint, grafana_sprint_summary, grafana_prs, grafana_incidents, grafana_incident_queue, grafana_incident_others, grafana_crash_apps, grafana_crash_issues, grafana_crash_history, grafana_crash_totals, grafana_honeycomb_slos, grafana_honeycomb_queries, grafana_honeycomb_rows, grafana_errors, grafana_updates;

-- One row per pull request: list 'mine' or 'review'.
CREATE VIEW grafana_prs AS
SELECT r->>'label' AS repo,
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
       (SELECT count(*) FROM jsonb_array_elements(grafana_array(p->'reviewers')) v
         WHERE (v->>'vote')::int >= 5 AND NOT COALESCE((v->>'isGroup')::boolean, false))::int AS approvals,
       (SELECT string_agg(CASE (v->>'vote')::int WHEN 10 THEN '✓ ' WHEN 5 THEN '✓ ' WHEN -5 THEN '⏳ ' WHEN -10 THEN '✗ ' END
                          || (v->>'name'), ', ' ORDER BY (v->>'vote')::int DESC)
          FROM jsonb_array_elements(grafana_array(p->'reviewers')) v
         WHERE (v->>'vote')::int <> 0 AND NOT COALESCE((v->>'isGroup')::boolean, false)) AS reviewers,
       (SELECT COALESCE(jsonb_agg(jsonb_build_object('name', v->>'name', 'vote', (v->>'vote')::int) ORDER BY (v->>'vote')::int DESC), '[]')
          FROM jsonb_array_elements(grafana_array(p->'reviewers')) v
         WHERE (v->>'vote')::int <> 0 AND NOT COALESCE((v->>'isGroup')::boolean, false)) AS reviewer_votes,
       (p->>'createdAt')::timestamptz AS created_at,
       (p->>'lastPushAt')::timestamptz AS last_push_at,
       COALESCE((p->>'ready')::boolean, false) AS ready,
       COALESCE((p->>'problem')::boolean, false) AS problem,
       COALESCE((p->>'needsMe')::boolean, false) AS needs_me,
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
CROSS JOIN LATERAL jsonb_array_elements(grafana_array(s.data->'repos')) r
CROSS JOIN LATERAL (VALUES ('mine', r->'mine'), ('review', r->'review')) AS l(list, items)
CROSS JOIN LATERAL jsonb_array_elements(grafana_array(l.items)) p
WHERE s.panel = 'prs';

-- One row per incident: bucket 'mine' or 'unassigned'. sla_state: breached, due soon (< 24 h), paused, ok or none.
CREATE VIEW grafana_incidents AS
SELECT l.bucket,
       i->>'key' AS key,
       i->>'title' AS title,
       i->>'url' AS url,
       i->>'type' AS type,
       i->>'status' AS status,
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
       s.data->>'queue' AS queue,
       s.data->>'queueUrl' AS queue_url,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL (VALUES ('mine', s.data->'mine'), ('unassigned', s.data->'unassigned')) AS l(bucket, items)
CROSS JOIN LATERAL jsonb_array_elements(grafana_array(l.items)) i
WHERE s.panel = 'incidents';

-- The queue: one row.
CREATE VIEW grafana_incident_queue AS
SELECT s.data->>'queue' AS queue,
       s.data->>'queueUrl' AS queue_url,
       (s.data->>'total')::int AS total,
       (s.data->>'othersCount')::int AS others,
       COALESCE((s.data->>'truncated')::boolean, false) AS truncated,
       s.generated_at
FROM panel_state s
WHERE s.panel = 'incidents';

-- Incidents of other people: one row per person.
CREATE VIEW grafana_incident_others AS
SELECT o.key AS person, o.value::int AS incidents, s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_each_text(CASE WHEN jsonb_typeof(s.data->'othersByPerson') = 'object' THEN s.data->'othersByPerson' ELSE '{}'::jsonb END) o
WHERE s.panel = 'incidents';

-- Each app in the latest Crashlytics snapshot: all versions and the latest release.
CREATE VIEW grafana_crash_apps AS
SELECT a->>'label' AS app,
       (a->>'crashFreeUsers')::numeric AS crash_free_users,
       (a->>'crashFreeSessions')::numeric AS crash_free_sessions,
       (a->>'anrRate')::numeric AS anr_rate,
       (a->>'users')::bigint AS users,
       (a->>'days')::int AS days,
       (a->>'crashFreeMin')::numeric AS crash_free_min,
       (a->>'anrMax')::numeric AS anr_max,
       a->'latest'->>'version' AS version,
       (a->'latest'->>'crashFreeUsers')::numeric AS release_crash_free_users,
       (a->'latest'->>'crashFreeSessions')::numeric AS release_crash_free_sessions,
       (a->'latest'->>'anrRate')::numeric AS release_anr_rate,
       (a->'latest'->>'users')::bigint AS release_users,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(grafana_array(s.data->'apps')) a
WHERE s.panel = 'crash';

-- Crashes of the latest snapshot: kind 'top' or 'new' (latest release), or 'all' (top crashes of all versions).
CREATE VIEW grafana_crash_issues AS
SELECT a->>'label' AS app,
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
CROSS JOIN LATERAL jsonb_array_elements(grafana_array(s.data->'apps')) a
CROSS JOIN LATERAL (
  SELECT 'top' AS kind, e.value, e.ordinality AS rank FROM jsonb_array_elements(grafana_array(a->'top')) WITH ORDINALITY e
  UNION ALL
  SELECT 'new', e.value, e.ordinality FROM jsonb_array_elements(grafana_array(a->'fresh')) WITH ORDINALITY e
  UNION ALL
  SELECT 'all', e.value, e.ordinality FROM jsonb_array_elements(grafana_array(a->'topAll')) WITH ORDINALITY e
) AS l(kind, i, rank)
WHERE s.panel = 'crash';

-- The history of the rates: one row per point. scope 'all' (all versions) or 'release' (the latest release, with its
-- version), granularity 'hour' (last 7 days) or 'day' (last 90 days). young: the release has fewer than 7 daily points.
CREATE VIEW grafana_crash_history AS
SELECT a->>'label' AS app,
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
CROSS JOIN LATERAL jsonb_array_elements(grafana_array(s.data->'apps')) a
CROSS JOIN LATERAL (VALUES ('all', NULL::text, a->'history'), ('release', a->'latest'->>'version', a->'latest'->'history')) AS l(scope, version, history)
CROSS JOIN LATERAL (VALUES ('hour', l.history->'hour'), ('day', l.history->'day')) AS g(granularity, points)
CROSS JOIN LATERAL jsonb_array_elements(grafana_array(g.points)) p
WHERE s.panel = 'crash';

-- The totals of each range of the range chooser (24h, 7d, 30d, 90d), for the card numbers. scope 'all' or 'release'.
-- users are distinct users in the whole range, not a sum of the points.
CREATE VIEW grafana_crash_totals AS
SELECT a->>'label' AS app,
       l.scope,
       r.key AS range,
       (r.value->>'crashFreeUsers')::numeric AS crash_free_users,
       (r.value->>'crashFreeSessions')::numeric AS crash_free_sessions,
       (r.value->>'anrRate')::numeric AS anr_rate,
       (r.value->>'users')::bigint AS users,
       (r.value->>'sessions')::bigint AS sessions
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(grafana_array(s.data->'apps')) a
CROSS JOIN LATERAL (VALUES ('all', a->'totals'), ('release', a->'latest'->'totals')) AS l(scope, totals)
CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(l.totals) = 'object' THEN l.totals ELSE '{}'::jsonb END) r
WHERE s.panel = 'crash';

-- One row per Honeycomb SLO, worst first (rank). state: triggered (a burn alert fires), ok, noEvents, noAlerts or unknown.
-- budget_remaining: the error budget that is left, in %. Below 0: the SLO is out of budget.
CREATE VIEW grafana_honeycomb_slos AS
SELECT o.rank::int AS rank,
       o.slo->>'name' AS name,
       o.slo->>'url' AS url,
       (o.slo->>'target')::numeric AS target,
       o.slo->>'period' AS period,
       COALESCE(o.slo->>'state', 'unknown') AS state,
       (o.slo->>'compliance')::numeric AS compliance,
       (o.slo->>'budgetRemaining')::numeric AS budget_remaining,
       o.slo->>'burnAlerts' AS burn_alerts,
       (SELECT string_agg(t, ', ') FROM jsonb_array_elements_text(grafana_array(o.slo->'tags')) t) AS tags,
       s.data->>'environment' AS environment,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(grafana_array(s.data->'slos')) WITH ORDINALITY AS o(slo, rank)
WHERE s.panel = 'honeycomb';

-- One row per Honeycomb query of config.json. total: the sum of all groups. time_window: for example 24h.
CREATE VIEW grafana_honeycomb_queries AS
SELECT q.rank::int AS rank,
       q.query->>'label' AS label,
       q.query->>'dataset' AS dataset,
       q.query->>'window' AS time_window,
       (q.query->>'total')::numeric AS total,
       q.query->>'url' AS url,
       q.query->>'error' AS error,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(grafana_array(s.data->'queries')) WITH ORDINALITY AS q(query, rank)
WHERE s.panel = 'honeycomb';

-- The result rows of the Honeycomb queries: one row per group (key), in the order of the query.
CREATE VIEW grafana_honeycomb_rows AS
SELECT q.rank::int AS query_rank,
       q.query->>'label' AS label,
       r.rank::int AS rank,
       r.item->>'key' AS key,
       (r.item->>'value')::numeric AS value
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(grafana_array(s.data->'queries')) WITH ORDINALITY AS q(query, rank)
CROSS JOIN LATERAL jsonb_array_elements(grafana_array(q.query->'rows')) WITH ORDINALITY AS r(item, rank)
WHERE s.panel = 'honeycomb';

-- One row per ticket of the current sprint. stage: open, progress, review, test or done (stage_order sorts them).
-- platforms: the names for display; is_android, is_ios and is_bff filter (a ticket can have two platforms).
CREATE VIEW grafana_sprint AS
SELECT i->>'key' AS key,
       i->>'title' AS title,
       i->>'url' AS url,
       i->>'type' AS type,
       i->>'status' AS status,
       i->>'stage' AS stage,
       CASE i->>'stage' WHEN 'open' THEN 1 WHEN 'progress' THEN 2 WHEN 'review' THEN 3 WHEN 'test' THEN 4 WHEN 'done' THEN 5 END AS stage_order,
       (i->>'sp')::numeric AS sp,
       i->>'assignee' AS assignee,
       (SELECT string_agg(CASE v WHEN 'ios' THEN 'iOS' WHEN 'bff' THEN 'BFF' ELSE initcap(v) END, ', ' ORDER BY v)
          FROM jsonb_array_elements_text(grafana_array(i->'platforms')) v) AS platforms,
       grafana_array(i->'platforms') @> '"android"' AS is_android,
       grafana_array(i->'platforms') @> '"ios"' AS is_ios,
       grafana_array(i->'platforms') @> '"bff"' AS is_bff,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_array_elements(grafana_array(s.data->'issues')) i
WHERE s.panel = 'sprint';

-- The numbers of each filter: one row per platform ('all', 'android', 'ios', 'bff'), with the tickets and the story
-- points (SP) of each stage, and the sprint itself. SP: planned = all, done, in progress (progress + review + test), open.
CREATE VIEW grafana_sprint_summary AS
SELECT p.key AS platform,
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
       s.data->'sprint'->>'name' AS sprint,
       (s.data->'sprint'->>'startDate')::timestamptz AS start_at,
       (s.data->'sprint'->>'endDate')::timestamptz AS end_at,
       s.data->>'url' AS sprint_url,
       (s.data->>'total')::int AS total,
       COALESCE((s.data->>'truncated')::boolean, false) AS truncated,
       s.generated_at
FROM panel_state s
CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(s.data->'summary') = 'object' THEN s.data->'summary' ELSE '{}'::jsonb END) p
WHERE s.panel = 'sprint';

-- Errors of the last run, from all panels.
CREATE VIEW grafana_errors AS
SELECT 'Pull requests' AS panel, r->>'label' AS source, r->>'error' AS message, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements(grafana_array(s.data->'repos')) r
WHERE s.panel = 'prs' AND r->>'error' IS NOT NULL
UNION ALL
SELECT 'Crashlytics', a->>'label', e, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements(grafana_array(s.data->'apps')) a
CROSS JOIN LATERAL jsonb_array_elements_text(grafana_array(a->'errors')) e
WHERE s.panel = 'crash'
UNION ALL
SELECT 'Incidents', s.data->>'queue', e, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements_text(grafana_array(s.data->'errors')) e
WHERE s.panel = 'incidents'
UNION ALL
SELECT 'Honeycomb', s.data->>'environment', e, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements_text(grafana_array(s.data->'errors')) e
WHERE s.panel = 'honeycomb'
UNION ALL
SELECT 'Sprint', s.data->'sprint'->>'name', e, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements_text(grafana_array(s.data->'errors')) e
WHERE s.panel = 'sprint';

-- The time of the last run of each panel.
CREATE VIEW grafana_updates AS
SELECT CASE panel WHEN 'prs' THEN 'Pull requests' WHEN 'crash' THEN 'Crashlytics' WHEN 'incidents' THEN 'Incidents' WHEN 'honeycomb' THEN 'Honeycomb' WHEN 'sprint' THEN 'Sprint' ELSE panel END AS panel,
       generated_at
FROM panel_state;

-- Grafana reads only these objects.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM grafana_ro;
GRANT CONNECT ON DATABASE morning_deck TO grafana_ro;
GRANT USAGE ON SCHEMA public TO grafana_ro;
GRANT SELECT ON grafana_prs, grafana_incidents, grafana_incident_queue, grafana_incident_others, grafana_crash_apps, grafana_crash_issues,
                grafana_crash_history, grafana_crash_totals, grafana_honeycomb_slos, grafana_honeycomb_queries, grafana_honeycomb_rows,
                grafana_sprint, grafana_sprint_summary, grafana_errors, grafana_updates TO grafana_ro;

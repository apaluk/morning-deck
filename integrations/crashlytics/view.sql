-- The views of Crashlytics (the snapshot panel_state 'crash'). db-init runs this file after db/board.sql
-- (scripts/db-views.mjs). The widget and the notifications of this integration read only these views.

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

-- The errors of the last sync, for board_errors (db/board-end.sql). panel is the name of the integration (card.mjs).
CREATE VIEW board_errors_crashlytics AS
SELECT 'Crashlytics' AS panel, a->>'label' AS source, e AS message, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'apps')) a
CROSS JOIN LATERAL jsonb_array_elements_text(board_array(a->'errors')) e
WHERE s.panel = 'crash';

-- The time of the last sync, for board_updates (db/board-end.sql).
CREATE VIEW board_updates_crashlytics AS
SELECT 'Crashlytics' AS panel, s.generated_at FROM panel_state s WHERE s.panel = 'crash';

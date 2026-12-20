-- The views of Google Play (the snapshot panel_state 'play', and the release and rollout logs of db/migrations/).
-- db-init runs this file after db/board.sql (scripts/db-views.mjs). The widget and the notifications of this
-- integration read only these views.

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

-- The errors of the last sync, for board_errors (db/board-end.sql). panel is the name of the integration (card.mjs).
CREATE VIEW board_errors_googleplay AS
SELECT 'Google Play' AS panel, a->>'label' AS source, e AS message, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements(board_array(s.data->'apps')) a
CROSS JOIN LATERAL jsonb_array_elements_text(board_array(a->'errors')) e
WHERE s.panel = 'play'
UNION ALL
SELECT 'Google Play', NULL, e, s.generated_at
FROM panel_state s CROSS JOIN LATERAL jsonb_array_elements_text(board_array(s.data->'errors')) e
WHERE s.panel = 'play';

-- The time of the last sync, for board_updates (db/board-end.sql).
CREATE VIEW board_updates_googleplay AS
SELECT 'Google Play' AS panel, s.generated_at FROM panel_state s WHERE s.panel = 'play';

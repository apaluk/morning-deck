INSERT INTO panel_state (user_id, panel, data, generated_at)
VALUES ($2::text, 'play', $1::jsonb, COALESCE(($1::jsonb->>'generatedAt')::timestamptz, now()))
ON CONFLICT (user_id, panel) DO UPDATE SET data = EXCLUDED.data, generated_at = EXCLUDED.generated_at;

-- The release log: one row per release (package, track, first version code) the first time it is seen. Drafts are not
-- logged, so first_seen is when the release went out. baseline: the package had no rows before this insert (the first
-- run), so the date is only when the tracking started. A release that is already logged keeps its row.
INSERT INTO play_release_log (user_id, package_name, track, version_code, version_name, first_seen, baseline)
SELECT $2::text, r.package_name, r.track, r.version_code, r.version_name, r.seen,
       NOT EXISTS (SELECT 1 FROM play_release_log l WHERE l.user_id = $2::text AND l.package_name = r.package_name)
FROM (SELECT a->>'packageName' AS package_name,
             t->>'track' AS track,
             (rl->'versionCodes'->>0)::bigint AS version_code,
             COALESCE(rl->>'name', rl->'versionCodes'->>0) AS version_name,
             rl->>'status' AS status,
             COALESCE(($1::jsonb->>'generatedAt')::timestamptz, now()) AS seen
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof($1::jsonb->'apps') = 'array' THEN $1::jsonb->'apps' ELSE '[]'::jsonb END) a
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(a->'tracks') = 'array' THEN a->'tracks' ELSE '[]'::jsonb END) t
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(t->'releases') = 'array' THEN t->'releases' ELSE '[]'::jsonb END) rl) r
WHERE r.package_name IS NOT NULL AND r.track IS NOT NULL AND r.version_code IS NOT NULL
  AND r.status IS DISTINCT FROM 'draft'
ON CONFLICT DO NOTHING;

-- The rollout log: a row for a release (package, track, first version code) that has no row yet, or whose latest row
-- has another status or rollout percent. since = the time of this run. Drafts are not logged. baseline: the package had
-- no rows in this table before this statement (the first run), so since is only when the tracking started. The same
-- run twice adds nothing.
INSERT INTO play_rollout_log (user_id, package_name, track, version_code, status, rollout_pct, since, baseline)
SELECT $2::text, r.package_name, r.track, r.version_code, r.status, r.rollout_pct, r.seen,
       NOT EXISTS (SELECT 1 FROM play_rollout_log l WHERE l.user_id = $2::text AND l.package_name = r.package_name)
FROM (SELECT a->>'packageName' AS package_name,
             t->>'track' AS track,
             (rl->'versionCodes'->>0)::bigint AS version_code,
             rl->>'status' AS status,
             CASE WHEN jsonb_typeof(rl->'rolloutPct') = 'number' THEN (rl->>'rolloutPct')::numeric END AS rollout_pct,
             COALESCE(($1::jsonb->>'generatedAt')::timestamptz, now()) AS seen
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof($1::jsonb->'apps') = 'array' THEN $1::jsonb->'apps' ELSE '[]'::jsonb END) a
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(a->'tracks') = 'array' THEN a->'tracks' ELSE '[]'::jsonb END) t
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(t->'releases') = 'array' THEN t->'releases' ELSE '[]'::jsonb END) rl) r
WHERE r.package_name IS NOT NULL AND r.track IS NOT NULL AND r.version_code IS NOT NULL
  AND r.status IS DISTINCT FROM 'draft'
  AND NOT EXISTS (SELECT 1 FROM (SELECT l.status, l.rollout_pct FROM play_rollout_log l
                                 WHERE l.user_id = $2::text AND l.package_name = r.package_name AND l.track = r.track AND l.version_code = r.version_code
                                 ORDER BY l.since DESC LIMIT 1) last
                  WHERE last.status IS NOT DISTINCT FROM r.status AND last.rollout_pct IS NOT DISTINCT FROM r.rollout_pct)
ON CONFLICT DO NOTHING;

SELECT 1 AS ok;

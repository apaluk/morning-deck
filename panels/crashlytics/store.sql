__SCHEMA__

INSERT INTO panel_state (panel, data, generated_at)
VALUES ('crash', $1::jsonb, COALESCE(($1::jsonb->>'generatedAt')::timestamptz, now()))
ON CONFLICT (panel) DO UPDATE SET data = EXCLUDED.data, generated_at = EXCLUDED.generated_at;

INSERT INTO crash_metrics (app_id, label, recorded_at, crash_free_users, crash_free_sessions, crash_rate, anr_rate,
                           users, sessions, latest_version, latest_crash_free_users, latest_anr_rate)
SELECT a->>'appId', a->>'label', COALESCE(($1::jsonb->>'generatedAt')::timestamptz, now()),
       (a->>'crashFreeUsers')::numeric, (a->>'crashFreeSessions')::numeric,
       (a->>'crashRate')::numeric, (a->>'anrRate')::numeric,
       (a->>'users')::bigint, (a->>'sessions')::bigint,
       a->'latest'->>'version', (a->'latest'->>'crashFreeUsers')::numeric, (a->'latest'->>'anrRate')::numeric
FROM jsonb_array_elements(COALESCE($1::jsonb->'apps', '[]'::jsonb)) AS a
WHERE a->>'appId' IS NOT NULL;

-- Keep the newest 30 rows of each app.
DELETE FROM crash_metrics
WHERE id IN (
  SELECT id FROM (
    SELECT id, row_number() OVER (PARTITION BY app_id ORDER BY recorded_at DESC, id DESC) AS rn
    FROM crash_metrics
  ) ranked
  WHERE rn > 30
);

SELECT 1 AS ok;

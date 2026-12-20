INSERT INTO panel_state (user_id, panel, data, generated_at)
VALUES ($2::text, 'pipelines', $1::jsonb, COALESCE(($1::jsonb->>'generatedAt')::timestamptz, now()))
ON CONFLICT (user_id, panel) DO UPDATE SET data = EXCLUDED.data, generated_at = EXCLUDED.generated_at;

SELECT 1 AS ok;

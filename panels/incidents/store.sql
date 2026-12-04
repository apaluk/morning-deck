__SCHEMA__

INSERT INTO panel_state (panel, data, generated_at)
VALUES ('incidents', $1::jsonb, COALESCE(($1::jsonb->>'generatedAt')::timestamptz, now()))
ON CONFLICT (panel) DO UPDATE SET data = EXCLUDED.data, generated_at = EXCLUDED.generated_at;

SELECT 1 AS ok;

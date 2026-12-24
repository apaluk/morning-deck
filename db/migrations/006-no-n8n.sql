-- The sync service replaced n8n. engine_ref held the id of the n8n workflow of a user. The config of a user loses the
-- section `n8n` (its schedule is now `schedule`) and the credential `postgres` of the workflow (scripts/widgets.mjs → migrate
-- does the same for a config from a file).
DROP TABLE IF EXISTS engine_ref;
UPDATE user_config
SET config = ((config - 'n8n') #- '{credentials,postgres}')
  || CASE WHEN config->'n8n' ? 'schedule' AND NOT config ? 'schedule'
          THEN jsonb_build_object('schedule', config->'n8n'->'schedule') ELSE '{}'::jsonb END
WHERE config ? 'n8n' OR config->'credentials' ? 'postgres';

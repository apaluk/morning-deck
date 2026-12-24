-- Read-only access for the board. The db-init service of docker-compose.yml runs this file after the migrations (db/migrate.sh),
-- each time the stack starts. Every statement is idempotent.
-- psql variables: board_password (from BOARD_DB_PASSWORD in .env), board_rw_password (from BOARD_RW_PASSWORD) and
-- board_sync_password (from BOARD_SYNC_PASSWORD).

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

-- The role of the settings: the board and the setup service read and write the config, the layout and the workflow id of
-- the user with it (the tables of db/migrations/003-user-config.sql). The sign-in of the board server also uses it: it
-- reads and adds users (app_user) and keeps the sessions (user_session). The data of the panels is not its business, and
-- neither service gets the password of the owner.
SELECT 'CREATE ROLE board_rw LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'board_rw') \gexec
ALTER ROLE board_rw WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'board_rw_password';
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM board_rw;
GRANT CONNECT ON DATABASE morning_deck TO board_rw;
GRANT USAGE ON SCHEMA public TO board_rw;
GRANT SELECT, INSERT, UPDATE ON app_user TO board_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON user_session TO board_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON user_config, user_config_history, user_layout, engine_ref TO board_rw;

-- The role of the sync service (scripts/sync/worker.mjs): it writes the snapshots, reads the config and the tokens and runs
-- the queue. It never runs as the owner, so that row security stops a write for another user (db/board-end.sql).
SELECT 'CREATE ROLE board_sync LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'board_sync') \gexec
ALTER ROLE board_sync WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD :'board_sync_password';

-- No JIT in this database. The queries of the cards are large but the data is small: the JIT compile took about 3.8 s
-- for a query that runs in 2 ms. The setting is for new connections of every role.
DO $$
BEGIN
  EXECUTE format('ALTER DATABASE %I SET jit = off', current_database());
END
$$;

-- A JSON array, or an empty array for null and other types. jsonb_array_elements fails on a scalar.
CREATE OR REPLACE FUNCTION board_array(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS
$$ SELECT CASE WHEN jsonb_typeof(j) = 'array' THEN j ELSE '[]'::jsonb END $$;

-- Views turn the snapshots (panel_state.data) into plain columns. The board reads only the views. Each integration has
-- its views in integrations/<name>/view.sql: db-init runs them after this file, and db/board-end.sql last (board_errors,
-- board_updates and the rights of board_ro). All board_* views are dropped first and created again: CREATE OR REPLACE
-- VIEW cannot remove or rename columns, and the views of an integration that is no longer there go away.
DO $$
DECLARE v text;
BEGIN
  FOR v IN SELECT viewname FROM pg_views WHERE schemaname = 'public' AND viewname LIKE 'board\_%' LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I CASCADE', v);
  END LOOP;
END
$$;

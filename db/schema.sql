-- Morning Deck tables. Every statement is idempotent. scripts/build.mjs puts this file at the start of
-- each Postgres query, so the tables exist after the first run.
CREATE TABLE IF NOT EXISTS panel_state (
  panel        text PRIMARY KEY,
  data         jsonb NOT NULL,
  generated_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS crash_metrics (
  id                      bigserial PRIMARY KEY,
  app_id                  text NOT NULL,
  label                   text,
  recorded_at             timestamptz NOT NULL DEFAULT now(),
  crash_free_users        numeric,
  crash_free_sessions     numeric,
  crash_rate              numeric,
  anr_rate                numeric,
  users                   bigint,
  sessions                bigint,
  latest_version          text,
  latest_crash_free_users numeric,
  latest_anr_rate         numeric
);
CREATE INDEX IF NOT EXISTS crash_metrics_app_time ON crash_metrics (app_id, recorded_at DESC);

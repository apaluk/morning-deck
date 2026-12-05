-- Morning Deck tables. Every statement is idempotent. scripts/build.mjs puts this file at the start of
-- each Postgres query, so the tables exist after the first run.
CREATE TABLE IF NOT EXISTS panel_state (
  panel        text PRIMARY KEY,
  data         jsonb NOT NULL,
  generated_at timestamptz NOT NULL
);
-- The Crashlytics history is now saved in the panel_state snapshot. The old table held only about 30 hours of
-- snapshots, so it is dropped (a no-op once it is gone).
DROP TABLE IF EXISTS crash_metrics;

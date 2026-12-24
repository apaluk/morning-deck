-- Baseline: the tables of Morning Deck before migrations. Every statement is idempotent, so a database that already
-- has the tables accepts it. db/migrate.sh runs the files of this folder in order, each one once.
CREATE TABLE IF NOT EXISTS panel_state (
  panel        text PRIMARY KEY,
  data         jsonb NOT NULL,
  generated_at timestamptz NOT NULL
);
-- The Crashlytics history is now saved in the panel_state snapshot. The old table held only about 30 hours of
-- snapshots, so it is dropped (a no-op once it is gone).
DROP TABLE IF EXISTS crash_metrics;
-- Google Play release log: when the sync first saw each release (the Play API gives no release date). Store Play adds the
-- releases of each snapshot and never changes a row. baseline: the package had no rows yet (the first run), so the
-- release was live before and its real date is unknown.
CREATE TABLE IF NOT EXISTS play_release_log (
  package_name text NOT NULL,
  track        text NOT NULL,
  version_code bigint NOT NULL,
  version_name text,
  first_seen   timestamptz NOT NULL,
  baseline     boolean NOT NULL,
  PRIMARY KEY (package_name, track, version_code)
);
-- Google Play rollout log: the status and rollout percent of each release over time. Store Play adds a row when a
-- release is new or its latest row has another status or percent; since = the time of that run (accurate to the hourly
-- run). baseline: the package had no rows in this table yet (the first run after the deploy), so since is only when the
-- tracking started, not when the release reached that state.
CREATE TABLE IF NOT EXISTS play_rollout_log (
  package_name text NOT NULL,
  track        text NOT NULL,
  version_code bigint NOT NULL,
  status       text,
  rollout_pct  numeric,
  since        timestamptz NOT NULL,
  baseline     boolean NOT NULL,
  PRIMARY KEY (package_name, track, version_code, since)
);

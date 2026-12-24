-- The settings of a user were files (config.json, its backup, layout.json) and a line in .env: now they are rows.
-- config: the widgets, tabs, settings and credential names (never a token). version: counts the saves, so the board
-- knows when to read it again. The history replaces config.json.bak.
CREATE TABLE user_config (
  user_id    text PRIMARY KEY REFERENCES app_user (id) ON DELETE CASCADE,
  config     jsonb NOT NULL,
  version    integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE user_config_history (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id  text NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  version  integer NOT NULL,
  config   jsonb NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_config_history_user ON user_config_history (user_id, version DESC);
-- The grid of the board (the places of the widgets).
CREATE TABLE user_layout (
  user_id text PRIMARY KEY REFERENCES app_user (id) ON DELETE CASCADE,
  layout  jsonb NOT NULL
);
-- The id of the workflow of the user in the sync engine (dropped in 006).
CREATE TABLE engine_ref (
  user_id     text PRIMARY KEY REFERENCES app_user (id) ON DELETE CASCADE,
  workflow_id text NOT NULL
);

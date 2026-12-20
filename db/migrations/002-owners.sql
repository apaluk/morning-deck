-- Owners: every row of data belongs to a user. The one user of today is `local`.
CREATE TABLE app_user (
  id         text PRIMARY KEY,
  issuer     text NOT NULL,
  subject    text NOT NULL,
  email      text,
  name       text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (issuer, subject)
);
INSERT INTO app_user (id, issuer, subject) VALUES ('local', 'local', 'local');

-- The default `local` fills the rows that exist; it is dropped so that a write without a user id fails.
ALTER TABLE panel_state ADD COLUMN user_id text NOT NULL DEFAULT 'local' REFERENCES app_user (id);
ALTER TABLE panel_state ALTER COLUMN user_id DROP DEFAULT;
ALTER TABLE panel_state DROP CONSTRAINT panel_state_pkey, ADD PRIMARY KEY (user_id, panel);

ALTER TABLE play_release_log ADD COLUMN user_id text NOT NULL DEFAULT 'local' REFERENCES app_user (id);
ALTER TABLE play_release_log ALTER COLUMN user_id DROP DEFAULT;
ALTER TABLE play_release_log DROP CONSTRAINT play_release_log_pkey, ADD PRIMARY KEY (user_id, package_name, track, version_code);

ALTER TABLE play_rollout_log ADD COLUMN user_id text NOT NULL DEFAULT 'local' REFERENCES app_user (id);
ALTER TABLE play_rollout_log ALTER COLUMN user_id DROP DEFAULT;
ALTER TABLE play_rollout_log DROP CONSTRAINT play_rollout_log_pkey, ADD PRIMARY KEY (user_id, package_name, track, version_code, since);

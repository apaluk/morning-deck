-- Sign-in sessions. The cookie holds a random id; the table holds only its SHA-256, so a read of the table is no way in.
CREATE TABLE IF NOT EXISTS user_session (
  id_hash    text PRIMARY KEY,
  user_id    text NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  renewed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_session_user ON user_session (user_id);

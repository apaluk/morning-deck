-- The own sync worker (scripts/sync/worker.mjs).
-- user_credential: the tokens of the users. secret is AES-256-GCM (iv, tag, ciphertext); the key CREDENTIAL_KEY is only in
-- the sync service. key_id says which key encrypted it, so that a later change of the key is possible.
CREATE TABLE IF NOT EXISTS user_credential (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    text NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  key        text NOT NULL,
  type       text NOT NULL,
  name       text NOT NULL,
  owner      text NOT NULL DEFAULT '',
  secret     bytea NOT NULL,
  key_id     text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_credential_user ON user_credential (user_id);

-- sync_run: the queue and the history of the syncs and the messages. A user has at most one running job.
CREATE TABLE IF NOT EXISTS sync_run (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      text NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('sync', 'message')),
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ok', 'failed')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  error        text,
  panels       jsonb
);
CREATE INDEX IF NOT EXISTS sync_run_user ON sync_run (user_id, id DESC);
CREATE INDEX IF NOT EXISTS sync_run_queued ON sync_run (status, id);
CREATE UNIQUE INDEX IF NOT EXISTS sync_run_running ON sync_run (user_id) WHERE status = 'running';

---
name: sync-debug
description: Finds why a widget shows no data, old data or an error, from the sync runs and the sync errors in Postgres and the log of the sync service. Use when a widget is empty or stale, when the notification panel shows a sync error, or when a sync failed.
---

# Debug the sync

Work from the evidence to the cause. Done: you can name the integration, the file (its `sync.mjs` or a Code node file)
and the cause, and a test in `test/` goes **red** on that cause before you fix it.

1. **Read the sync state.** A failed HTTP call is an item with `error`, so a broken API often shows here and not as a
   failed run:

   ```bash
   docker compose exec -T postgres psql -U morning_deck -d morning_deck -Atc "select * from board_errors; select * from board_updates"
   ```

   An old `generated_at` means the integration did not store a snapshot.
2. **Read the sync runs.** The last runs of each user, with the result of each integration:

   ```bash
   docker compose exec -T postgres psql -U morning_deck -d morning_deck -Atc "select id, user_id, kind, status, finished_at, error, panels from sync_run order by id desc limit 10"
   ```

   Then read the log of the service: `docker compose logs --tail 100 sync`. Never print a token: the log has none.
3. **Map the error to its file.** `integrations/<name>/sync.mjs` names the calls and the Code node files in order. Find
   the first call with an error or the first file with an empty output.
4. **Reproduce it in a test.** Add a case to `test/<name>.test.mjs` with `runAll` from `test/harness.mjs`, or to
   `test/sync.test.mjs` for the calls, with input of the same shape as the failed run. Use made-up values: the run data
   holds real names and IDs.
5. **Fix, then verify.** `npm test`, `npm run redeploy`, then press Refresh on the board and repeat step 1. Done:
   `board_errors` has no row for the integration and `generated_at` is new. Then run `live-check`.

When the cause is a token or a permission of the API, or "No saved token", stop and tell the user: they type tokens in
the Setup panel.

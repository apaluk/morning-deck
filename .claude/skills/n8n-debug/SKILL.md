---
name: n8n-debug
description: Finds why a widget shows no data, old data or an error, from the n8n executions and the sync errors in Postgres. Use when a widget is empty or stale, when the notification panel shows a sync error, or when an n8n run failed.
---

# Debug the n8n sync

Work from the evidence to the cause. Done: you can name the node, the integration file and the cause, and a test in
`test/` goes **red** on that cause before you fix it.

1. **Read the sync state.** The HTTP nodes continue on error, so a broken API often shows here and not as a failed run:

   ```bash
   docker compose exec -T postgres psql -U morning_deck -d morning_deck -Atc "select * from board_errors; select * from board_updates"
   ```

   An old `generated_at` means the integration did not store a snapshot.
2. **Read the n8n runs** with the n8n MCP tools (only read; change nothing in n8n). Find the workflow with
   `search_workflows` (the name is `n8n.workflowName` of `config.example.json` unless the user changed it), then
   `search_workflow_executions` for the last runs and `get_workflow_execution` for the failed one. Find the first node
   with an error or with an empty output.
3. **Map the node to its file.** `grep -ln '"<node name>"' integrations/*/workflow.json` gives the integration; the
   `@file:` path of the node gives its Code node source. The shared nodes are in `workflow/template.json`.
4. **Reproduce it in a test.** Add a case to `test/<name>.test.mjs` with `runAll` from `test/harness.mjs` and input of
   the same shape as the failed run. Use made-up values: the run data holds real names and IDs.
5. **Fix, then verify.** `npm test`, `npm run redeploy`, then press Refresh on the board (it starts the n8n sync) and
   repeat step 1. Done: `board_errors` has no row for the integration and `generated_at` is new. Then run `live-check`.

When the cause is a credential or a permission of the API, stop and tell the user: they fix credentials in the Setup
panel or in n8n.

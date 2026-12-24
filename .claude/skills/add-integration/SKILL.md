---
name: add-integration
description: Adds a new integration (a new data source with its sync, views and widgets) in `integrations/<name>/`. Use when asked to add, create or scaffold an integration, a data source or a new kind of widget from a new API.
---

# Add an integration

[docs/adding-an-integration.md](../../../docs/adding-an-integration.md) is the source of truth for the files and their
contract. Read it all before step 2. `test/integrations.test.mjs` enforces the contract.

1. **Agree on the scope with the user.** The API, the data of the widget, the credential type (`scripts/sync/request.mjs`), and the
   notifications (`brief.mjs`). Done: you can name each widget kind and each column that it shows.
2. **Copy the closest integration.** `incidents` is the smallest full example; `googleplay` has a service account
   credential; `honeycomb` calls an MCP server. Copy the folder to `integrations/<name>/`, then rename each key,
   Code node name, `panel_state` key, view name (`board_<name>_*`, `board_errors_<name>`, `board_updates_<name>`) and
   widget kind. Done: `grep -rn <old name> integrations/<name>/` finds nothing.
3. **Write the Code nodes test-first.** Make a test file `test/<name>.test.mjs` with `runAll` from `test/harness.mjs`
   and a made-up API response. Done: the snapshot test passes and also covers an API error (an item with `error`).
4. **Add the placeholders.** Each new setting goes into `config.example.json` with a placeholder value, and each new
   name goes into `docs/glossary.md` when it is a new term.
5. **Run `npm test`.** Done: all tests pass, `test/integrations.test.mjs` included.
6. **Deploy.** Run `npm run redeploy`. The user creates the credential in the Setup panel of the board and adds the
   widget in edit mode: tell them the steps and wait for them. Tokens never go into a file or a command.
7. **Check it live** with the `live-check` skill. Then run the `sync-debug` skill when the widget shows no data.

All test data and examples are made up: use `example`, `demo` and `Contoso` names, never a real org, project or ID.

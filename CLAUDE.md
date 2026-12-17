# Morning Deck

A personal board: PRs (Azure DevOps), Crashlytics and incidents (Jira Service Management). n8n syncs
the data into Postgres.
Read `README.md` and `docs/architecture.md` first. `docs/adding-an-integration.md` explains the files of an integration.
The names are in `docs/glossary.md`.

Each integration is in one folder, `integrations/<name>/`: `panel.json`, `setup.mjs`, the Code node `*.js` files, `store.sql`,
`workflow.json` (its n8n nodes), `view.sql` (its `board_*` views), `card.mjs` and `*.hbs` (its widgets) and `brief.mjs`
(its notifications). Delete the folder to remove the integration from every layer. `test/integrations.test.mjs` checks
that each integration uses only its own snapshot and views. The shared parts are `workflow/template.json`, `db/board.sql`,
`db/board-end.sql`, `scripts/cards.mjs`, `scripts/card-kit.mjs`, `board/cards/` and `board/ui/`.

## Commands

- `npm test`: run all tests. Run them after each change.
- `npm run build`: build the workflow JSON into `dist/`.
- `npm run deploy`: build and publish the workflow to the n8n in `.env`. Use `-- --dry` for a summary only.
- `npm run setup`: the first steps in the terminal when they are necessary (n8n, API key, database), then it starts the board
  and opens it. The widgets, their connections and the board settings are set on the board itself (edit mode, the Setup panel,
  Board settings). The setup service (`scripts/setup-ui.mjs`, an API with no page) is the Docker service `setup`, with no published
  port; only the board server calls it. `npm run setup:cli` asks everything in the terminal.
- `npm run board`: the board server on this computer (`scripts/board-server.mjs`; the widgets are in `integrations/<name>/card.mjs`, collected
  by `scripts/cards.mjs`). It starts the setup service in the same process. In Docker it is the service `board` on http://localhost:3000 (`BOARD_PORT` in `.env`). The service
  `db-init` runs `db/schema.sql`, `db/board.sql`, each `integrations/<name>/view.sql` and `db/board-end.sql` before it starts
  (`scripts/db-views.mjs` has the same list for the tests).

## Rules

- Do not read or print `.env` or `config.json`. They hold the n8n API key and personal settings. Both are git-ignored.
- Tokens and keys go into n8n credentials only. The user creates them in the n8n UI or in the Setup panel of the board.
- Do not put personal or company data (names, emails, org or project names, IDs) in committed files.
  Use `config.example.json` and `.env.example` for placeholders.
- Build widget UI from the Board UI components (`board/ui/`, `docs/ui.md`). An element that 2 or more widgets share
  goes into Board UI.
- Each detail view (`viewPanel`) has the "← Back to the board" link at the top left, before the content.
  A test in `test/board.test.mjs` checks this.
- Deploy each finished change to the live stack when `npm test` passes. Do not wait for the user to ask.
  For a change to the widgets, the views or the brief (`integrations/*/card.mjs`, `integrations/*/*.hbs`, the widget scripts in
  `integrations/*/`, `integrations/*/brief.mjs`, `integrations/*/view.sql`, `scripts/board*.mjs`, `scripts/cards.mjs`, `scripts/card-kit.mjs`,
  `board/`, `db/board.sql` or `db/board-end.sql`), run `docker compose up -d --build db-init board` from the worktree that
  has the change. For a change to the setup service (`scripts/setup-ui.mjs`, `scripts/widgets.mjs`, `scripts/build.mjs`,
  `integrations/*/setup.mjs`), also run `docker compose up -d --force-recreate setup`.
  For a change to the n8n workflow (`workflow/`, `integrations/*/workflow.json`, `integrations/*/panel.json`, the Code node files or
  `integrations/*/store.sql`), also run `npm run deploy`.
  Then check the live result in the browser pane: open http://localhost:3000 and read the DOM of the changed widget
  (`javascript_tool`), for example that the new elements are there and visible.
  A passing test is not a live check.
- Use the names of `docs/glossary.md` in docs and UI text.
- Keep the docs small. Write why, not how: the code shows how. For a change, add 1 or 2 sentences at most, or nothing
  when the reason is clear from the code. Endpoints, function names and step-by-step flows stay in the code.
  Do not put measurements (times, sizes) in the docs: they depend on the data and the machine, and they get old.
- Commit and push only when the user asks.
- Never commit sensitive data. Before each commit, run `npm test` and read the staged diff (`git diff --cached`).
  Look for tokens, keys, passwords, emails, real names, org or project names and real IDs. Only placeholders and
  made-up demo data are allowed. `.env`, `config.json`, `config.json.bak` and `dist/` must never be staged.

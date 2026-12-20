# Morning Deck

A personal board: PRs (Azure DevOps), Crashlytics and incidents (Jira Service Management). n8n syncs
the data into Postgres.
Read `README.md` and `docs/architecture.md` first. `docs/adding-an-integration.md` explains the files of an integration.
The names are in `docs/glossary.md`.
The plan for many users, a host and mobile apps is `plans/multi-user-web-and-mobile.md`. When a change does a step of
it, tick the step and update the plan in the same change (the rule is at the top of the plan).

Each integration is in one folder, `integrations/<name>/`: `panel.json`, `setup.mjs`, the Code node `*.js` files, `store.sql`,
`workflow.json` (its n8n nodes), `view.sql` (its `board_*` views), `card.mjs` and `*.hbs` (its widgets) and `brief.mjs`
(its notifications). Delete the folder to remove the integration from every layer. `test/integrations.test.mjs` checks
that each integration uses only its own snapshot and views. The shared parts are `workflow/template.json`, `db/board.sql`,
`db/board-end.sql`, `scripts/cards.mjs`, `scripts/card-kit.mjs`, `board/cards/` and `board/ui/`.

## Commands

- `npm test`: run all tests. Run them after each change.
- `npm run build`: build the workflow JSON into `dist/`.
- `npm run deploy`: build and publish the workflow to the n8n in `.env`. Use `-- --dry` for a summary only.
- `npm run redeploy`: bring the changes of this checkout to the live stack. Use `-- --dry` for the plan only.
- `npm run check`: the commit check of the staged changes (the same as the hook).
- `npm run setup`: the first steps in the terminal when they are necessary (n8n, API key, database), then it starts the board
  and opens it. The widgets, their connections and the board settings are set on the board itself (edit mode, the Setup panel,
  Board settings). The setup service (`scripts/setup-ui.mjs`, an API with no page) is the Docker service `setup`, with no published
  port; only the board server calls it. `npm run setup:cli` asks everything in the terminal.
- `npm run board`: the board server on this computer (`scripts/board-server.mjs`; the widgets are in `integrations/<name>/card.mjs`, collected
  by `scripts/cards.mjs`). It starts the setup service in the same process. In Docker it is the service `board` on http://localhost:3000 (`BOARD_PORT` in `.env`). The service
  `db-init` runs the migrations (`db/migrate.sh`), `db/board.sql`, each `integrations/<name>/view.sql` and `db/board-end.sql` before it starts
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
  Run `npm run redeploy` from the worktree that has the change. It finds the changed files and runs only the
  necessary steps (board, setup service, n8n workflow). When you add a new kind of file, add it to `scripts/redeploy.mjs`.
  Then check the live result with the `live-check` skill. A passing test is not a live check.
- Use the names of `docs/glossary.md` in docs and UI text.
- Keep the docs small. Write why, not how: the code shows how. For a change, add 1 or 2 sentences at most, or nothing
  when the reason is clear from the code. Endpoints, function names and step-by-step flows stay in the code.
  Do not put measurements (times, sizes) in the docs: they depend on the data and the machine, and they get old.
- Commit and push only when the user asks.
- Never commit sensitive data. Before each commit, read the staged diff (`git diff --cached`).
  Look for real names, org or project names and real IDs. Only placeholders and made-up demo data are allowed.
  A hook in `.claude/settings.json` runs `scripts/check-staged.mjs` before each `git commit`: it blocks private files,
  keys, real emails, the personal values of `config.json` and a failing `npm test`. It cannot find all personal data,
  so the read of the diff is still necessary. Do not work around a block: tell the user.

# Morning Deck

A personal board: PRs (Azure DevOps), Crashlytics and incidents (Jira Service Management). n8n syncs
the data into Postgres.
Read `README.md` and `docs/architecture.md` first. `docs/adding-an-integration.md` explains `panel.json` and `setup.mjs`.
The names are in `docs/glossary.md`.

## Commands

- `npm test`: run all tests. Run them after each change.
- `npm run build`: build the workflow JSON into `dist/`.
- `npm run deploy`: build and publish the workflow to the n8n in `.env`. Use `-- --dry` for a summary only.
- `npm run setup`: the setup page in the browser (integrations on and off, their settings, deploy). With Docker it stays on at http://localhost:5680 (service `setup`). The first steps (n8n, API key,
  database) run in the terminal when they are necessary. `npm run setup:cli` asks everything in the terminal.
- `npm run board`: the board server on this computer (`scripts/board-server.mjs`; the widgets are in `scripts/cards.mjs` and
  `board/cards/`). In Docker it is the service `board` on http://localhost:3000 (`BOARD_PORT` in `.env`). The service
  `db-init` runs `db/schema.sql` and `db/board.sql` before it starts.

## Rules

- Do not read or print `.env` or `config.json`. They hold the n8n API key and personal settings. Both are git-ignored.
- Tokens and keys go into n8n credentials only. The user creates them in the n8n UI or with `npm run setup`.
- Do not put personal or company data (names, emails, org or project names, IDs) in committed files.
  Use `config.example.json` and `.env.example` for placeholders.
- Build widget UI from the Board UI components (`board/ui/`, `docs/ui.md`). An element that 2 or more widgets share
  goes into Board UI.
- Each detail view (`viewPanel`) has the "← Back to the board" link at the top left, before the content.
  A test in `test/board.test.mjs` checks this.
- Deploy each finished change to the live stack when `npm test` passes. Do not wait for the user to ask.
  For a change to the widgets, `scripts/board*.mjs`, `scripts/cards.mjs`, `board/` or `db/board.sql`, run
  `docker compose up -d --build db-init board` from the worktree that has the change. For a change to the n8n
  workflow, also run `npm run deploy`.
  Then check the live result in the browser pane: open http://localhost:3000 and read the DOM of the changed widget
  (`javascript_tool`), for example that the new elements are there and visible.
  A passing test is not a live check.
- Use the names of `docs/glossary.md` in docs and UI text.
- Commit and push only when the user asks.
- Never commit sensitive data. Before each commit, run `npm test` and read the staged diff (`git diff --cached`).
  Look for tokens, keys, passwords, emails, real names, org or project names and real IDs. Only placeholders and
  made-up demo data are allowed. `.env`, `config.json`, `config.json.bak` and `dist/` must never be staged.

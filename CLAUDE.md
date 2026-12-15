# Morning Deck

A personal Grafana dashboard: PRs (Azure DevOps), Crashlytics and incidents (Jira Service Management). n8n fetches
the data into Postgres.
Read `README.md` and `docs/architecture.md` first. `docs/adding-a-panel.md` explains `panel.json` and `setup.mjs`.

## Commands

- `npm test`: run all tests. Run them after each change.
- `npm run build`: build the workflow JSON into `dist/`.
- `npm run deploy`: build and publish the workflow to the n8n in `.env`. Use `-- --dry` for a summary only.
- `npm run setup`: the setup page in the browser (panels on and off, their settings, deploy). With Docker it stays on at http://localhost:5680 (service `setup`). The first steps (n8n, API key,
  database, Grafana) run in the terminal when they are necessary. `npm run setup:cli` asks everything in the terminal.
- `npm run grafana`: build the Grafana dashboard JSON from `scripts/grafana.mjs`: `grafana/dashboards/` (all panels, in
  git) and `grafana/live/` (only the panels that are on in `config.json`, git-ignored). The service `setup` puts the
  live board into Grafana (`scripts/grafana-sync.mjs`) and keeps the layout that the user saved there.

## Rules

- Do not read or print `.env` or `config.json`. They hold the n8n API key and personal settings. Both are git-ignored.
- Tokens and keys go into n8n credentials only. The user creates them in the n8n UI or with `npm run setup`.
- Do not put personal or company data (names, emails, org or project names, IDs) in committed files.
  Use `config.example.json` and `.env.example` for placeholders.
- Each expanded card view (`viewPanel`) has the "← Back to the board" link at the top left, before the content.
  A test in `test/grafana.test.mjs` checks this.
- Grafana sanitizes the HTML of a card and removes every `<svg>`, with no error. Do not put `<svg>` in a template or
  a helper. Draw SVG in an afterRender script (`charts.js`, `brief-icons.js`, `play-logo.js`). A test checks this.
- Deploy each finished change to the live stack when `npm test` passes. Do not wait for the user to ask.
  For a change to the Grafana cards, the dashboard or `db/grafana.sql`, run `npm run grafana`, then `docker compose up -d --build grafana-init grafana setup`
  from the worktree that has the change. For a change to the n8n workflow, also run `npm run deploy`.
  Then check the live result in the browser pane: open http://localhost:3000/d/morning-deck and read the DOM of the
  changed card (`javascript_tool`), for example that the new elements are there and visible. The sign-in stays in the
  pane; if Grafana asks for it, ask the user to sign in there. A passing test or a sync log is not a live check.
- Commit and push only when the user asks.
- Never commit sensitive data. Before each commit, run `npm test` and read the staged diff (`git diff --cached`).
  Look for tokens, keys, passwords, emails, real names, org or project names and real IDs. Only placeholders and
  made-up demo data are allowed. `.env`, `config.json`, `config.json.bak` and `dist/` must never be staged.

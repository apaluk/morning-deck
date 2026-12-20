# Morning Deck

A personal morning board with the data from [n8n](https://n8n.io). It shows the
things that need your attention. The names are in the [glossary](docs/glossary.md). It has these integrations:

- **Pull requests** (Azure DevOps): your PRs and the PRs that wait for your review, with reviewers, build, comments
  and last push. Buttons rerun a failed build, rebuild an expired build or start a build.
- **Crashlytics** (Firebase): crash-free users and sessions, the ANR rate, and the top and new crashes.
- **Incidents** (Jira Service Management): your tickets and the unassigned tickets of a queue, by time to resolution.
- **Google Play**: the release in rollout and the stages of each track (internal, closed, open, production), with
  halted, stalled and production rollouts in the notification panel.
- **Honeycomb**: SLOs with compliance and error budget, and the results of your queries (for example failing requests).
- **Sprint** (Jira): the tickets of the current sprint by stage (open, in progress, in review, in test, done) with the
  platform (Android, iOS, BFF) and the story points planned, done and in progress, with a filter on the widget (All, Android, iOS, BFF, or Mine: the tickets assigned to you).
- **GitHub** (github.com): your pull requests and the ones that wait for your review, and the runs of GitHub Actions workflows.
  A fine-grained token reads one owner, so you add one connection for each owner.
- **Pipelines** (Azure DevOps): how many runs of the pipelines you select failed and succeeded in the time range you choose,
  with the failure rate, a list of the runs, and notifications when too many runs fail.

n8n syncs the data every hour and saves it in Postgres. The board shows it at http://localhost:3000: the urgent items
in the notification panel on the left, widgets with small graphs on the right, light or dark with the theme of your system. It has no login: it
listens only on this computer.

Optional: a **morning message** in Microsoft Teams. Monday to Friday at the time you choose, a chat gets the list of
the notification panel (what needs you, most urgent first). See [docs/setup.md](docs/setup.md#morning-message-microsoft-teams).

See [docs/architecture.md](docs/architecture.md) for how it works and why.

## Quick start

You need [Node.js](https://nodejs.org) 20 or later. Then run:

```bash
npm run setup
```

The first time, the setup asks some questions in the terminal: it starts n8n, Postgres and the board in Docker (it
installs Docker if needed) and gets an n8n API key. Then it opens the **board** in your browser. You add the widgets on the
board itself. An empty board starts in edit mode with the list of widget kinds open. Select a kind. The **Setup panel**
opens on the right: it asks for the connection (a token), for what to show, and for the title and alert limits.
A live preview of the widget shows on the board. Tokens go straight into n8n credentials, never into a file.

The board has a slim header with the age of the data, **Refresh** (it starts a sync in n8n) and the **Board menu** (**Board settings**, **Edit board** and **Edit tabs**). The time range in the header starts in line with the widgets.
A **tab** is one project with its own widgets and notification panel. With 2 or more tabs, the title opens the tab switcher (keys 1 to 9).
An empty tab shows the **Add widget** tile without edit mode. Edit board shows a toolbar on each widget (drag, edit, remove) and the **Add widget** tile at the end. You can add many
widgets of one kind, each with its own selection and alert limits. The layout is saved in Postgres.
Moves and resizes are a draft: **Save** keeps them, **Discard** puts the board back to how it was before you selected
Edit board. Add, Edit and Remove of a widget save at once. Your layout stays when Morning Deck gets an update.
**Board settings** sets the morning message and the schedule of the sync.
The port is `BOARD_PORT` in `.env` (default 3000). `npm run setup` starts the board. To start it yourself, run
`docker compose up -d --build board`.

[docs/setup.md](docs/setup.md) tells what to prepare for each integration, and how to set up without the setup wizard.

## Upgrade from the Grafana version

Earlier versions showed the widgets in Grafana. The board replaces it. To update an install from that time, run these
commands in the Morning Deck folder, in this order:

```bash
git pull
npm install
docker compose up -d --build --remove-orphans db-init board setup
npm run deploy
```

- `--remove-orphans` stops and removes the old `grafana` container. It holds port 3000, so the board cannot start
  while it runs.
- `db-init` renames the database parts: the views `grafana_*` become `board_*`, and the role `grafana_ro` becomes
  `board_ro`.
- `npm run deploy` is necessary. Until it runs, the n8n workflow still reads the old `grafana_*` views, so the morning
  message fails.
- Your `.env` keeps working. `GRAFANA_DB_PASSWORD` is used when there is no `BOARD_DB_PASSWORD`. The board uses
  `BOARD_PORT` (default 3000), not `GRAFANA_PORT`: if you changed the Grafana port, set `BOARD_PORT` to it. You can
  delete `GRAFANA_ADMIN_PASSWORD`, `GRAFANA_PORT` and `GRAFANA_VERSION`.
- Old Grafana links (`/d/morning-deck/…`) open the board.
- The board does not take the places of the widgets that you saved in Grafana. Use **✎ Edit board** to arrange the widgets again.
- The Grafana data stays in the Docker volume `morning-deck_grafana_data`. When you do not need it, delete it with
  `docker volume rm morning-deck_grafana_data`. You cannot get it back.

## Development

```bash
npm test          # all tests, with fixture data
npm run build     # dist/morning-deck.workflow.json
npm run deploy    # build, write into your n8n workflow and publish (-- --dry for a summary)
npm run redeploy  # only the parts of the live stack that the changed files need (-- --dry for the plan)
npm run check     # check the staged changes before a commit: private files, keys, personal values, tests
npm run board     # the board server on this computer (needs PGHOST, PGUSER, PGPASSWORD and PGDATABASE; in Docker: the service `board`)
```

To change a rule (for example, what counts as "ready to merge"), edit the source in `integrations/`, add a test, and run
`npm run deploy`. To add an integration, see [docs/adding-an-integration.md](docs/adding-an-integration.md).

## Project layout

```
config.example.json    settings: repos, apps, queue, pipelines, thresholds, credential names
workflow/              template.json (the shared n8n nodes: triggers, morning message; with %%config%% and @file: placeholders),
                       collect.js and load.sql (the answer of the refresh webhook)
integrations/<name>/         one folder per integration, with all its layers: panel.json (setup fields), setup.mjs, workflow.json (n8n
                       nodes) and the Code node sources, store.sql (saves the snapshot), view.sql (its board_* views), card.mjs
                       and the templates and scripts (its widgets), brief.mjs (its notifications). Delete the folder to remove it.
db/                    migrations/ (tables, run once each by migrate.sh), board.sql and board-end.sql (roles, row security, the frame of the views)
board/                 the board: index.html, board.js, setup-panel.js, board-settings.js, next-sync.js, board.css, layout-merge.js, the Dockerfile, ui/ (Board UI:
                       the shared styles and helpers) and cards/ (the notification panel, the range chooser, and the styles and helpers of all widgets)
scripts/               setup service (an API) and wizard, widgets model, build, deploy, board (board-server.mjs: the server; board.mjs and cards.mjs: the
                       frame of the widgets and the notification panel; card-kit.mjs: SQL helpers for the integrations; db-views.mjs: the view files)
test/                  node:test tests and fixtures (made-up data only)
```

## Security

- API tokens stay in n8n credentials. `config.json` (a copy of your config: logins, project names) and `.env` (API key, passwords) are
  git-ignored.
- n8n and the board listen only on `127.0.0.1`. The setup service has no published port. Postgres has no published port.
- The board has no login. It reads the database as the read-only role `board_ro` and accepts a change of its layout
  only from its own page.
- The setup service is an API that only the board server reaches (inside Docker, with the token `SETUP_TOKEN` of `.env`).
  The board server passes a request of the Setup panel only when it comes from the board page. The board has no login:
  a program on this computer can change the widgets through it.
- The n8n webhooks (refresh and build actions) have no login. Anyone who can reach n8n can start a sync or a build.

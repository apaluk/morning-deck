# Morning Deck

A personal morning dashboard that runs on [n8n](https://n8n.io). It collects the things that need your attention into one
page of collapsible panels:

- **Pull requests** (Azure DevOps): your PRs and the PRs that wait for your review, with reviewers, build state, open
  comments and the time since the last push. Buttons rerun failed jobs, rebuild expired builds or start a build.
- **Crashlytics** (Firebase): crash-free users and sessions, the ANR rate, and the top and new crashes of the latest release.
- **Incidents** (Jira Service Management): your tickets and the unassigned tickets of a queue, sorted by time to resolution.

Each panel is collapsed by default and shows a one-line summary. Panels are independent: turn off the ones you do not use, or add your own.

![Morning Deck with demo data](docs/screenshot.png)

## How it works

n8n fetches the data every hour (and when you press **Refresh**), saves it in a Postgres database, and serves the
page from a webhook. Opening the page does not call any API, so it loads at once. Data older than 10 minutes is
refreshed automatically when you open the page.

```
Every hour / POST …/refresh ─► PRs ─► Crashlytics ─► Incidents ─► saved in Postgres
GET  /webhook/morning-deck  ─► page with the data from Postgres
POST …/action              ─► Rerun / Rebuild / Run build in Azure DevOps
```

See [docs/architecture.md](docs/architecture.md) for the details.

## Quick start

You need [Node.js](https://nodejs.org) 20 or later. Then run:

```bash
npm run setup
```

The setup wizard:

1. Starts n8n and Postgres in Docker. n8n runs at http://localhost:5678, if it does not run yet. If Docker is missing, it installs
   [Docker Desktop](https://www.docker.com/products/docker-desktop/) (Homebrew or winget) or shows the steps.
2. Opens n8n in the browser and guides you through the owner account and the API key. It saves the key in `.env`.
3. Starts Postgres next to n8n and creates the n8n credential for it. It writes the database password to `.env`.
4. Asks which panels you want. For each panel, it creates the n8n credential from your token or key and finds the
   values it can (repos, service desks, queues, SLA field).
5. Writes `config.json`, creates the workflow in n8n, publishes it and opens the page.

Tokens and keys go straight into n8n. The wizard does not save them in a file. You can run it again at any time;
your earlier answers are the defaults. [docs/setup.md](docs/setup.md) tells what to prepare for each panel, and how to
set up without the wizard.

## Development

```bash
npm test          # rules of each panel, with fixture data
npm run preview   # dist/preview.html: the page with demo data, no n8n needed
npm run build     # dist/morning-deck.workflow.json for n8n
npm run setup     # setup wizard: n8n, API key, database, panels, credentials, config.json, workflow
npm run deploy    # build and write it into your n8n workflow, then publish (needs .env)
```

- To change a rule (for example, what counts as "ready to merge"), edit the source in `panels/`, add a test, and
  run `npm run deploy`.
- To add a panel, see [docs/adding-a-panel.md](docs/adding-a-panel.md).

## Project layout

```
config.example.json   settings: repos, apps, queue, thresholds, credential names
db/schema.sql         the Postgres tables (created on the first run)
workflow/template.json n8n nodes and connections, with %%config%% and @file: placeholders
panels/<name>/        one folder per panel: panel.json (nodes, credentials), setup.mjs (wizard questions),
                      n8n Code node sources, store.sql, card.html, panel.css, panel.js
page/                 page core: index.html, core.css, core.js, boot.js, render-page.js, collect.js, load.sql
scripts/setup.mjs     setup wizard
scripts/preflight.mjs Docker check, install and start for the wizard
scripts/build.mjs     config + sources → dist/morning-deck.workflow.json
scripts/deploy.mjs    build + write into n8n + publish
scripts/preview.mjs   demo page for UI work
test/                 node:test tests and fixtures (made-up data only)
docs/                 setup, architecture, adding a panel
```

## Security notes

- API tokens and keys stay in n8n credentials. They are never in this repo or in the build output.
- `config.json` holds your logins and project names. `.env` holds the n8n API key and the database password. Both are in `.gitignore`.
- Postgres has no published port. Only n8n reaches it, on the Docker network.
- n8n serves the page without login. Keep n8n bound to `127.0.0.1` (as in `docker-compose.yml`).
  Anyone who can reach the webhook can see the data and use the build buttons.

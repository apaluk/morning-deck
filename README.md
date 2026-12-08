# Morning Deck

A personal morning dashboard that runs on [n8n](https://n8n.io). It shows the things that need your attention:

- **Pull requests** (Azure DevOps): your PRs and the PRs that wait for your review, with reviewers, build, comments
  and last push. Buttons rerun a failed build, rebuild an expired build or start a build.
- **Crashlytics** (Firebase): crash-free users and sessions, the ANR rate, and the top and new crashes.
- **Incidents** (Jira Service Management): your tickets and the unassigned tickets of a queue, by time to resolution.
- **Google Play** (only in Grafana): the releases and rollouts of each track, with halted and production rollouts in
  the brief.

![Morning Deck with demo data](docs/screenshot.png)

n8n fetches the data every hour (or when you press **Refresh**) and saves it in Postgres. Two views show it:

- **The n8n page** at `http://localhost:5678/webhook/morning-deck`. It refreshes itself when the data is older than
  10 minutes.
- **Grafana (optional)** at http://localhost:3000: the urgent items on the left, cards with small graphs on the right,
  light or dark with the Grafana theme. Log in as `admin` with `GRAFANA_ADMIN_PASSWORD` from `.env`.

See [docs/architecture.md](docs/architecture.md) for how it works.

## Quick start

You need [Node.js](https://nodejs.org) 20 or later. Then run:

```bash
npm run setup
```

The wizard starts n8n and Postgres in Docker (it installs Docker if needed), gets an n8n API key, asks if you want
Grafana, creates the credentials of the panels you select, and publishes the workflow. Tokens go straight into n8n
credentials, never into a file. Run it again at any time to change an answer.

[docs/setup.md](docs/setup.md) tells what to prepare for each panel, and how to set up without the wizard.

## Development

```bash
npm test          # all tests, with fixture data
npm run preview   # dist/preview.html: the page with demo data, no n8n needed
npm run build     # dist/morning-deck.workflow.json
npm run deploy    # build, write into your n8n workflow and publish (-- --dry for a summary)
npm run grafana   # build the Grafana dashboard JSON from scripts/grafana.mjs
```

To change a rule (for example, what counts as "ready to merge"), edit the source in `panels/`, add a test, and run
`npm run deploy`. To add a panel, see [docs/adding-a-panel.md](docs/adding-a-panel.md).

## Project layout

```
config.example.json    settings: repos, apps, queue, thresholds, credential names
workflow/template.json n8n nodes, with %%config%% and @file: placeholders
panels/<name>/         one folder per panel: panel.json, setup.mjs, Code node sources, store.sql, page card
panels/googleplay/     a Grafana-only panel: n8n nodes and setup, no page card
page/                  the n8n page: HTML, CSS, JavaScript, and the queries that load the data
db/                    schema.sql (tables), grafana.sql (read-only role and views)
grafana/               provisioning, the built dashboard and cards/ (templates, styles, scripts)
scripts/               setup wizard, build, deploy, preview, grafana
test/                  node:test tests and fixtures (made-up data only)
```

## Security

- API tokens stay in n8n credentials. `config.json` (logins, project names) and `.env` (API key, passwords) are
  git-ignored.
- n8n and Grafana listen only on `127.0.0.1`. Postgres has no published port. Grafana needs a login and
  reads the database as the read-only role `grafana_ro`.
- n8n serves the page without login. Anyone who can reach the webhook can see the data and use the build buttons.

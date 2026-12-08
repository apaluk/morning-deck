# Morning Deck

A personal morning dashboard in [Grafana](https://grafana.com), with the data from [n8n](https://n8n.io). It shows the
things that need your attention:

- **Pull requests** (Azure DevOps): your PRs and the PRs that wait for your review, with reviewers, build, comments
  and last push. Buttons rerun a failed build, rebuild an expired build or start a build.
- **Crashlytics** (Firebase): crash-free users and sessions, the ANR rate, and the top and new crashes.
- **Incidents** (Jira Service Management): your tickets and the unassigned tickets of a queue, by time to resolution.

n8n fetches the data every hour and saves it in Postgres. Grafana shows it at http://localhost:3000: the urgent items
on the left, cards with small graphs on the right, light or dark with the Grafana theme. Log in as `admin` with
`GRAFANA_ADMIN_PASSWORD` from `.env`.

See [docs/architecture.md](docs/architecture.md) for how it works.

## Quick start

You need [Node.js](https://nodejs.org) 20 or later. Then run:

```bash
npm run setup
```

The wizard starts n8n, Postgres and Grafana in Docker (it installs Docker if needed), gets an n8n API key, creates
the credentials of the panels you select, and publishes the workflow. Tokens go straight into n8n
credentials, never into a file. Run it again at any time to change an answer.

[docs/setup.md](docs/setup.md) tells what to prepare for each panel, and how to set up without the wizard.

## Development

```bash
npm test          # all tests, with fixture data
npm run build     # dist/morning-deck.workflow.json
npm run deploy    # build, write into your n8n workflow and publish (-- --dry for a summary)
npm run grafana   # build the Grafana dashboard JSON from scripts/grafana.mjs
```

To change a rule (for example, what counts as "ready to merge"), edit the source in `panels/`, add a test, and run
`npm run deploy`. To add a panel, see [docs/adding-a-panel.md](docs/adding-a-panel.md).

## Project layout

```
config.example.json    settings: repos, apps, queue, thresholds, credential names
workflow/              template.json (n8n nodes, with %%config%% and @file: placeholders), collect.js and load.sql
                       (the answer of the refresh webhook)
panels/<name>/         one folder per panel: panel.json, setup.mjs, Code node sources, store.sql
db/                    schema.sql (tables), grafana.sql (read-only role and views)
grafana/               provisioning, the built dashboard and cards/ (templates, styles, scripts)
scripts/               setup wizard, build, deploy, grafana
test/                  node:test tests and fixtures (made-up data only)
```

## Security

- API tokens stay in n8n credentials. `config.json` (logins, project names) and `.env` (API key, passwords) are
  git-ignored.
- n8n and Grafana listen only on `127.0.0.1`. Postgres has no published port. Grafana needs a login and
  reads the database as the read-only role `grafana_ro`.
- The n8n webhooks (refresh and build actions) have no login. Anyone who can reach n8n can start a fetch or a build.

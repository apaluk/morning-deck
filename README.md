# Morning Deck

A personal morning dashboard in [Grafana](https://grafana.com), with the data from [n8n](https://n8n.io). It shows the
things that need your attention:

- **Pull requests** (Azure DevOps): your PRs and the PRs that wait for your review, with reviewers, build, comments
  and last push. Buttons rerun a failed build, rebuild an expired build or start a build.
- **Crashlytics** (Firebase): crash-free users and sessions, the ANR rate, and the top and new crashes.
- **Incidents** (Jira Service Management): your tickets and the unassigned tickets of a queue, by time to resolution.
- **Google Play**: the release in rollout and the stages of each track (internal, closed, open, production), with
  halted, stalled and production rollouts in the brief.
- **Honeycomb**: SLOs with compliance and error budget, and the results of your queries (for example failing requests).
- **Sprint** (Jira): the tickets of the current sprint by stage (open, in progress, in review, in test, done) with the
  platform (Android, iOS, BFF) and the story points planned, done and in progress, with a filter on the card (All, Android, iOS, BFF, or Mine: the tickets assigned to you).
- **Pipelines** (Azure DevOps): how many runs of the pipelines you select failed and succeeded in the range you choose,
  with the failure rate, a list of the runs, and alerts in the brief when too many runs fail.

n8n fetches the data every hour and saves it in Postgres. Grafana shows it at http://localhost:3000: the urgent items
on the left, cards with small graphs on the right, light or dark with the Grafana theme. Log in as `admin`: the
setup page (`npm run setup`) copies or shows the password, which is `GRAFANA_ADMIN_PASSWORD` in `.env`.

Optional: a **morning message** in Microsoft Teams. Monday to Friday at the time you choose, a chat gets the list of
the brief (what needs you, most urgent first). See [docs/setup.md](docs/setup.md#morning-message-microsoft-teams).

See [docs/architecture.md](docs/architecture.md) for how it works.

## Quick start

You need [Node.js](https://nodejs.org) 20 or later. Then run:

```bash
npm run setup
```

The first time, the setup asks some questions in the terminal: it starts n8n, Postgres and Grafana in Docker (it
installs Docker if needed) and gets an n8n API key. Then it opens the **setup page** in your browser. There you turn
panels on and off, fill in their settings and deploy. Tokens go straight
into n8n credentials, never into a file. The setup page stays on at http://localhost:5680: the **⚙ Setup** button of
the dashboard opens it.

To move, resize or remove a card, select **Edit** in Grafana, change it, and select **Save dashboard**.
Your layout stays when Morning Deck gets an update.

[docs/setup.md](docs/setup.md) tells what to prepare for each panel, and how to set up without the wizard.

## Development

```bash
npm test          # all tests, with fixture data
npm run build     # dist/morning-deck.workflow.json
npm run deploy    # build, write into your n8n workflow and publish (-- --dry for a summary)
npm run grafana   # build the Grafana dashboard JSON from scripts/grafana.mjs (and the live board of your panels)
```

To change a rule (for example, what counts as "ready to merge"), edit the source in `panels/`, add a test, and run
`npm run deploy`. To add a panel, see [docs/adding-a-panel.md](docs/adding-a-panel.md).

## Project layout

```
config.example.json    settings: repos, apps, queue, pipelines, thresholds, credential names
workflow/              template.json (n8n nodes, with %%config%% and @file: placeholders), collect.js and load.sql
                       (the answer of the refresh webhook)
panels/<name>/         one folder per panel: panel.json (nodes and setup fields), setup.mjs, Code node sources, store.sql
db/                    schema.sql (tables), grafana.sql (read-only role and views)
grafana/               provisioning (the data source), the built dashboard, cards/ (templates, styles, scripts; layout.js:
                       the phone and tablet layout) and the Dockerfile with theme/patch.mjs (the app colours in the Grafana interface)
scripts/               setup wizard, build, deploy, grafana
test/                  node:test tests and fixtures (made-up data only)
```

## Security

- API tokens stay in n8n credentials. `config.json` (logins, project names) and `.env` (API key, passwords) are
  git-ignored.
- n8n, Grafana and the setup page listen only on `127.0.0.1`. Postgres has no published port. Grafana needs a login
  and reads the database as the read-only role `grafana_ro`.
- The setup page has no login. It accepts requests only from its own page, not from other web pages. A program on
  this computer can call it. It can show the Grafana password of `.env` and change the settings.
- The n8n webhooks (refresh and build actions) have no login. Anyone who can reach n8n can start a fetch or a build.

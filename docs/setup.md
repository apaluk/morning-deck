# Setup

Use the setup wizard: `npm run setup`. This page tells what to prepare, and how to set up without it.

## What you need

- Node.js 20 or later. With Homebrew: `brew install node`. With winget: `winget install OpenJS.NodeJS.LTS`.
- Docker. If it is missing, the wizard installs Docker Desktop with Homebrew or winget, or shows the steps. You can
  also use an n8n 2.x that you already run.
- For each panel that you want, the access below. You can add a panel later with `npm run setup`.

### Pull requests (Azure DevOps)

- The organization and project, from the URL `https://dev.azure.com/<organization>/<project>`.
- A Personal Access Token (Azure DevOps → **User settings → Personal access tokens → New Token**) with these scopes:
  - **Code (Read)**
  - **Build (Read & execute)**: the dashboard works with *Read*; the Rerun, Rebuild and Run build buttons need *execute*.
  - Re-queuing an expired build policy can also need **Code (Status)**.

The wizard lists the repos of the project. You select the ones to show and give each a short label.

### Crashlytics (Firebase)

- A service account key with read access to Crashlytics:
  1. In the Google Cloud console, open the Firebase project. Go to **IAM & Admin → Service Accounts → Create service
     account**.
  2. Give it the roles **Firebase Crashlytics Viewer** and **Service Usage Consumer**.
  3. Go to **Keys → Add key → JSON**. The browser downloads a `.json` file.
- The App ID of each app (Firebase console → **Project settings → General → Your apps**), for example
  `1:123456789012:android:0123abcd`.
- Optional: the package name or bundle ID, for the link to the Crashlytics console.

The wizard reads the key file and puts the key into an n8n credential. Delete the file after the setup.

Warning: do not use the key from the Firebase console **Service accounts** tab. That key has admin rights to the whole
project.

### Incidents (Jira Service Management)

- Your Jira site URL, for example `https://<site>.atlassian.net`.
- An API token from https://id.atlassian.com/manage-profile/security/api-tokens. The token has the same access as your
  Jira account.

The wizard lists the service desks and queues that you can see and finds the "Time to resolution" SLA field.

### Honeycomb

The panel reads through the Honeycomb MCP server, not the REST API. A Configuration API key can read SLOs only with
the permission **Manage SLOs**, which can also change them. The MCP server accepts a key that can only read.

- A Management API key (Honeycomb → **Team settings → API keys → Create Management API key**). Only a team owner can
  create it. Scopes: **Model Context Protocol** read and **Environments** read. No write scopes.
- The environment slug, from the URL `…/environments/<slug>`.
- For each query: the dataset slug and the query spec, in the JSON form of the Honeycomb query API (`calculations`, `filters`,
  `breakdowns`, `orders`, `limit`).

The setup page has a row for each query. The terminal wizard asks for the key and the SLO filter only: add the
queries on the setup page or in `config.json`.

### Sprint (Jira)

- The same Jira site and API token as the incidents panel.
- The key of your Jira project, for example `ABC`, and optionally the components of your team.

The setup builds the JQL from these, for example `project = ABC AND sprint in openSprints() AND component in (…) ORDER BY Rank`.
Type an own JQL (advanced) to use it instead. "Check the token" on the setup page finds the story points field, the
sprint field and the components. n8n does not show a saved token, so type it again for the check; it is not saved.
`npm run setup:cli` does not need the token for an existing n8n credential: n8n makes the call. The stages and the
platforms are found from the status and component names (see [architecture](architecture.md#sprint)).

## The setup

```bash
npm run setup
```

The steps 1 to 3 are questions in the terminal. They run only when something is missing: n8n does not answer, the API
key does not work, or the database has no credential. If all is ready, the setup page opens at once.

1. **n8n.** Type the n8n URL, or press Enter for `http://localhost:5678`. If n8n does not answer, the wizard installs or
   starts Docker, finds a free port and starts n8n with `docker compose up -d`. It writes your time zone to `.env`
   (`TZ`) for the hourly schedule.
2. **API key.** The wizard opens n8n. Create the owner account if the n8n is new. Then create an API key on
   **Settings → n8n API** with **No expiration**, and paste it. The key is saved in `.env`.
3. **Database.** The wizard starts Postgres, generates `POSTGRES_PASSWORD` if needed and creates the n8n credential.
   If your n8n does not run from `docker-compose.yml`, it asks for a Postgres that n8n can reach.
   Then it generates the Grafana passwords in `.env` and starts **Grafana**, which shows the dashboard.
4. **The setup page** opens in your browser. It runs on this computer only (`127.0.0.1`), while `npm run setup` runs.
   - **Panels.** The switch turns a panel on: the workflow then fetches its data. Drag a panel, or use the arrows, to
     change the order of the fetch.
   - **Settings.** Use an existing n8n credential, or type a token to create one. Then fill in the fields and select
     **Save**. With a typed token, a button checks it and loads lists to select from (repos, queues).
     You can also paste an address from the service (a repo, a queue, a Crashlytics page, a Honeycomb query): **Fill in**
     reads the values from it.
     A panel can be on only when it has a credential and all its fields. If you turn on a panel that is not ready, the
     page opens its settings and shows in red what is missing. You can save a panel without a credential and add it
     later.
   - **Save and deploy** writes `config.json` (the version from before stays as `config.json.bak`), creates or
     replaces the workflow, publishes it and fetches the data once. Then it shows the link to Grafana.
   - **Your dashboard** (at the top) has the Grafana address, the user `admin` and the buttons **Copy password** and
     **Show**. The password is `GRAFANA_ADMIN_PASSWORD` from `.env`. Grafana asks for it once and keeps you logged in.
   - **Close**, or Ctrl+C in the terminal, stops the setup page.

To change something later, run `npm run setup` again, or edit `config.json` and run `npm run deploy`.

`npm run setup:cli` asks all questions in the terminal, also the panels. Use it to turn Grafana on or off later, or
on a computer without a browser.

## Settings in config.json

The wizard writes these values. You can also edit them by hand. Start from `config.example.json`.

| Key | Meaning |
|---|---|
| `n8n.workflowName` | Name of the workflow in n8n. |
| `n8n.webhookPath` | Webhook URLs: `<n8n URL>/webhook/<webhookPath>/refresh` and `…/action`. |
| `n8n.schedule` | Cron expression for the automatic fetch. The default is every hour. |
| `credentials.*` | The n8n credentials (also `postgres`, the database): a name, or `{ "name": …, "id": … }`. The ID is in the credential URL in n8n. |
| `page.panels` | The panels to fetch, in order. A panel that is not in this list has no nodes in the workflow. |
| `prs.me` | Your Azure DevOps login (`uniqueName`, usually your email). It decides which PRs are "mine". |
| `prs.repos` | Repos to show. Repos can be in different organizations and projects. Optional `buildDefinitionId`: the pipeline that **Run build** starts. |
| `crashlytics.*` | Firebase project, apps, time window (`days`) and colour thresholds (`crashFreeMin`, `anrMax`, in %). |
| `incidents.*` | Jira site, service desk key, queue ID and the "Time to resolution" SLA field ID. |
| `honeycomb.mcpUrl`, `honeycomb.environment` | The MCP server of your region (`https://mcp.eu1.honeycomb.io/mcp` or `https://mcp.honeycomb.io/mcp`) and the environment slug. |
| `honeycomb.slos` | Which SLOs to show: `tags` (all must match, for example `team:mobile`) and `nameContains` (one must be in the name). Empty lists show all SLOs. |
| `honeycomb.queries` | Queries to run: `label`, `dataset` (slug), `window` (for example `24h`, `7d`) and `spec` (the Honeycomb query JSON; its time range is replaced by the window). |
| `sprint.*` | Jira site, the project key and components, the `jql` of the sprint tickets (the only one used; the setup writes it from the project and the components, or from `customJql`), the story points and sprint field IDs, and optional `statuses` and `platforms` to map your status and component names. |

## .env

`.env` is git-ignored. The wizard writes it; `.env.example` shows all keys.

| Key | Meaning |
|---|---|
| `N8N_URL` | The n8n URL. Default `http://localhost:5678`. |
| `N8N_API_KEY` | The n8n API key, for `npm run setup` and `npm run deploy`. |
| `N8N_WORKFLOW_ID` | The workflow that `npm run deploy` replaces. Empty: deploy creates a new workflow. |
| `POSTGRES_PASSWORD` | The password of the Postgres container. The wizard generates it. `docker compose` needs it to start. |
| `TZ`, `N8N_PORT`, `N8N_VERSION` | For `docker-compose.yml`: time zone, port and n8n image version. |
| `GRAFANA_DB_PASSWORD` | The password of the read-only database role `grafana_ro`. The wizard generates it. |
| `GRAFANA_ADMIN_PASSWORD` | The password of the Grafana user `admin`, used only at the first start. Change it later in Grafana. |
| `GRAFANA_PORT`, `GRAFANA_VERSION` | The Grafana port (default 3000) and image version. |

## Setup without the wizard

1. Put passwords in `.env` as `POSTGRES_PASSWORD`, `GRAFANA_DB_PASSWORD` and `GRAFANA_ADMIN_PASSWORD`. Start n8n,
   Postgres and Grafana: `docker compose up -d`. Create the n8n owner account in the browser.
2. Copy `config.example.json` to `config.json` and fill it in.
3. In n8n, create the credentials (**Overview → Credentials → Create credential**) with the names from
   `config.json → credentials`:
   - Azure DevOps: type **Basic Auth**. User: anything. Password: the Personal Access Token.
   - Crashlytics: type **Google Service Account API**. Paste `client_email` and `private_key` from the key file, turn on
     **Set up for use in HTTP Request node**, and set the scope to `https://www.googleapis.com/auth/cloud-platform`.
   - Jira: type **Jira SW Cloud API**, with your email, the API token and the site URL.
   - Honeycomb: type **Header Auth**. Name `Authorization`, value `Bearer <key ID>:<key secret>`.
   - Database: type **Postgres**. Host `postgres`, port `5432`, database `morning_deck`, user `morning_deck`, the password
     from `.env`, SSL `disable`.
4. Either:
   - create an API key (**Settings → n8n API**), put it in `.env` as `N8N_API_KEY`, and run `npm run deploy`; or
   - run `npm run build`, import `dist/morning-deck.workflow.json` (**Workflows → ⋯ → Import from File**), select the
     credential in each node that shows a warning, and publish the workflow.

## Deploy

`npm run deploy` builds the workflow, writes it into the workflow in `N8N_WORKFLOW_ID` (same ID, URL and settings) and
publishes it. `npm run deploy -- --dry` shows the changes first.

Warning: the deploy replaces all nodes. Changes that you made in the n8n editor are lost. Copy them into the repo first.

## Troubleshooting

| Problem | Cause |
|---|---|
| Grafana does not start, and `docker compose logs grafana-init` says `password authentication failed for user "morning_deck"` | `POSTGRES_PASSWORD` in `.env` is not the password of the database. Postgres takes the password only when it creates its data, and all checkouts share that data (the Docker volume `morning-deck_pg_data`). This happens after a setup in a second folder, which generated a new password. Use the `.env` of the first folder. If it is lost, set the password of the database to the one in `.env`: `set -a; . ./.env; set +a; docker compose exec postgres psql -U morning_deck -d morning_deck -c "ALTER USER morning_deck PASSWORD '$POSTGRES_PASSWORD'"`. Then put the same password in the Postgres credential in n8n. |
| The deploy fails with HTTP 409 "There is a conflict with one of the webhooks" | Another published workflow in n8n uses the same webhook address (`n8n.webhookPath`). This happens when `N8N_WORKFLOW_ID` in `.env` is empty or wrong, so the deploy created a second workflow. On the setup page, select **Use this workflow** for the published one, and delete the other in n8n. |
| The refresh webhook returns 404 "webhook is not registered" | The workflow is not published. |
| The brief shows "No fresh data" | The last run had an error. The item shows the source and the message. Usually a credential is wrong or has too few rights. |
| The PR card shows "404" or "203" for a repo | Wrong Azure DevOps token, or the token has no access to that repo. |
| Grafana or the refresh has no data, and the Postgres nodes show errors | The `postgres` credential is wrong, or the container does not run. Run `docker compose ps`, and check the credential in n8n. |
| `docker compose up` says `POSTGRES_PASSWORD` is not set | Put a password in `.env`, or run `npm run setup`. |
| `grafana-init` says to set `GRAFANA_DB_PASSWORD` | Put the Grafana passwords in `.env`, or run `npm run setup`. |
| Crashlytics says it needs a quota project | The service account does not have **Service Usage Consumer**. |
| The wizard says Docker has no permission (Linux) | Run `sudo usermod -aG docker $USER`, sign out and sign in again. |
| The wizard says n8n did not start in 3 minutes | Read the log lines that it shows, or run `docker compose logs n8n`. |
| `npm run setup` says n8n does not accept the key | The key was deleted or has expired. Create a new one in **Settings → n8n API**. |
| Grafana does not start | `grafana-init` failed. Run `docker compose logs grafana-init`. |
| Grafana cards show "No data" after a change of `db/grafana.sql` | The views are old. Run `docker compose run --rm grafana-init`. |
| A Grafana build button shows *Failed* | n8n does not run at `action_url`, or the workflow is not published. See `ACTION_URL` in `scripts/grafana.mjs`. |

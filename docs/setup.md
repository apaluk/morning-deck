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

### Pipelines (Azure DevOps)

- The organization and project, and the pipelines that you want to follow.
- The Personal Access Token of the pull requests panel also works, because it only needs **Build (Read)**. The wizard
  offers the existing credential. A new token needs the scope **Build (Read)**.

The wizard lists the pipelines of the project. You select them and give each a short label. Then you set the failure
rates that show a warning and an alert (a fraction: 0.1 is 10 %). Without a token, the wizard asks for the pipeline
IDs: the number after `definitionId=` in the URL of the pipeline.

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

### Google Play

n8n collects the release and rollout state of each app from the Google Play Android Developer API, and Grafana shows it.

- A service account key for Google Play. It is not the Crashlytics key (`credentials.google`): it needs another scope
  and access in Play Console.
  1. In the Google Cloud console, open a project and enable the **Google Play Android Developer API** (**APIs &
     Services → Library**).
  2. Go to **IAM & Admin → Service Accounts → Create service account**. It needs no Cloud role.
  3. Go to **Keys → Add key → JSON**. The browser downloads a `.json` file.
  4. In Play Console, go to **Users and permissions → Invite new users**. Type the service account email, add the apps
     and give the lowest permission: **View app information (read-only)**.
- The package name of each app, for example `com.example.app`, and a label.
- Optional: the link to the app in Play Console, for the link on the card. The API does not return it. On the setup
  page, paste the Play Console address of the app (or its Play Store address, for the package name) into **Fill in**.

The setup reads the key file and creates the n8n credential (type **Google Service Account API**, scope
`https://www.googleapis.com/auth/androidpublisher`). The button **Check the key file and the access** on the setup page
(and `npm run setup:cli` with a new key) opens and deletes a Play edit for each app to test the access. A failed test
only shows a warning; the setup continues.

Do not use the Google credential of the Crashlytics panel; create a new one. The Crashlytics credential has another
scope (`cloud-platform`), and Google Play answers it with HTTP 403.

After the deploy, run `docker compose run --rm grafana-init` once: it applies the schema (with the log tables
`play_release_log` and `play_rollout_log`) and the views (with `grafana_play_process`), so the Grafana card gets the Google Play data, and the brief uses the new views. Do it again after each update
that changes `db/schema.sql` or `db/grafana.sql`.

The release history starts at the deploy: the Play API gives no release date and no rollout history, so n8n logs when
it first sees each release and each change of its status or rollout percent. The releases of the first run show
"Tracked since <date>" (their real date is unknown); a release that comes out later shows "Released 2h ago" (accurate to
the hourly run). The view `grafana_play_log` has the log. The view `grafana_play_process` says "at least N
days" until the history is long enough, and its lead time needs a release that came out after the deploy (first seen
on a test track, then on production).

`googleplay.stalledDays` (default 3) is the number of days a production rollout may stay at the same percent before the
brief and the strip call it stalled. The wizard keeps your value.

Notes about the access:

- The invite can take hours to work. Until then, the test call shows HTTP 403, and the error text (from Google) is on
  the Google Play card and in the brief.
- The view-only permission may not be enough to open an edit. n8n opens an edit to read the tracks and deletes it
  again; it does not change anything. **Release apps to testing tracks** gives the service account write rights on
  the testing tracks. Grant it only if the HTTP 403 stays more than a day after the invite, and keep the key only in
  n8n. Do not give it release rights for production.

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

### Morning message (Microsoft Teams)

Optional. n8n sends the list of the brief to a Teams chat, Monday to Friday at the time you choose.

1. In Teams, open the chat that gets the message: a normal group chat or a chat with one other person. A meeting
   chat and the chat with yourself do not work (see Troubleshooting).
2. Select **⋯** (More options) at the top right of the chat → **Workflows**.
3. Select the template **Send webhook alerts to a chat**, give it a name, select **Next**, then **Add workflow**.
4. Teams shows an address (`https://…/triggers/manual/paths/invoke?…&sig=…`). Copy it.
5. On the setup page, open **Morning message**, paste the address, set the time, turn the switch on, and select
   **Save**. Then select **Save and deploy**.

The address is a secret: each person who has it can write to the chat. The setup page puts its signature (`sig`) into
an n8n credential (`credentials.teams`, type *Query Auth*) and only the rest of the address into `config.json`.

When there is no message:

- Saturday and Sunday (the schedule is Monday to Friday).
- The dates in **Days without a message**: public holidays and your days off. Morning Deck cannot read your
  out-of-office status from Teams or Outlook; that needs a Microsoft Graph app with the consent of an administrator.
- A quiet day: no item of the brief is red or amber.

**Send a test message** on the setup page sends the message at once, also on a day off and on a quiet day, with a line
that says it is a test. Use it to try your webhook. It needs a deployed workflow with the message on.

**Sync the data before the message**: n8n fetches the data of all panels first, so the message is up to date. With
**Skip the sync when the data is younger than** (15 or 30 minutes, 1 or 2 hours, or your own number of minutes) there is
no second fetch when the scheduled one ran just before.

### Sync of the data

**Sync of the data** on the setup page sets how often n8n fetches the data of all panels: every 15 or 30 minutes, every
hour, every 2 hours, **Manual only**, or **Custom** (a cron expression, for example `*/20 7-18 * * 1-5`). With
**Manual only** n8n does not fetch by itself: the data comes with the Refresh button of the dashboard and with the sync
before the morning message. The change is live after **Save and deploy**.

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
4. **The setup page** opens in your browser at `http://localhost:5680`. It runs on this computer only (`127.0.0.1`)
   and stays on: the **⚙ Setup** button of the dashboard opens it too.
   - **Panels.** The switch turns a panel on: the workflow then fetches its data.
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
   - **Layout** (at the top) shows if the dashboard in Grafana is up to date.

To move or resize a card, open the dashboard in Grafana and select **Edit** (top right). Drag a card by its title,
or drag its lower right corner. To hide a card, remove it there (the menu of the card → **Remove**). Then select
**Save dashboard**. Your layout stays when Morning Deck gets an update. To get a removed card back, open the
dashboard settings in Grafana (**Edit → Settings → Versions**) and restore a version that has it.

Without Docker (an n8n of your own), the setup page runs only while `npm run setup` runs, at an address that the
terminal shows. **Close**, or Ctrl+C in the terminal, stops it.

To change something later, run `npm run setup` again, or edit `config.json` and run `npm run deploy`.

`npm run setup:cli` asks all questions in the terminal, also the panels. Use it to turn Grafana on or off later, or
on a computer without a browser.

## Settings in config.json

The wizard writes these values. You can also edit them by hand. Start from `config.example.json`.

| Key | Meaning |
|---|---|
| `n8n.workflowName` | Name of the workflow in n8n. |
| `n8n.webhookPath` | Webhook URLs: `<n8n URL>/webhook/<webhookPath>/refresh` and `…/action`. |
| `n8n.schedule` | Cron expression for the automatic fetch of all panels, or `manual` for no automatic fetch. The default is every hour. |
| `credentials.*` | The n8n credentials (also `postgres`, the database): a name, or `{ "name": …, "id": … }`. The ID is in the credential URL in n8n. |
| `page.panels` | The panels to fetch, in order. A panel that is not in this list has no nodes in the workflow. |
| `prs.me` | Your Azure DevOps login (`uniqueName`, usually your email). It decides which PRs are "mine". |
| `prs.repos` | Repos to show. Repos can be in different organizations and projects. Optional `buildDefinitionId`: the pipeline that **Run build** starts. |
| `crashlytics.*` | Firebase project, apps, time window (`days`) and colour thresholds (`crashFreeMin`, `anrMax`, in %). |
| `incidents.*` | Jira site, service desk key, queue ID and the "Time to resolution" SLA field ID. |
| `googleplay.apps` | Apps for the Google Play card in Grafana: `label`, `packageName` (for example `com.example.app`) and the optional `console` link. Credential: `credentials.googlePlay`. |
| `googleplay.stalledDays` | Days a production rollout may stay at the same percent before it is "stalled" (amber in the brief). Default 3. |
| `honeycomb.mcpUrl`, `honeycomb.environment` | The MCP server of your region (`https://mcp.eu1.honeycomb.io/mcp` or `https://mcp.honeycomb.io/mcp`) and the environment slug. |
| `honeycomb.slos` | Which SLOs to show: `tags` (all must match, for example `team:mobile`) and `nameContains` (one must be in the name). Empty lists show all SLOs. |
| `honeycomb.queries` | Queries to run: `label`, `dataset` (slug), `window` (for example `24h`, `7d`) and `spec` (the Honeycomb query JSON; its time range is replaced by the window). |
| `pipelines.definitions` | The pipelines to show: `label`, `org`, `project` and `definitionId` for each. |
| `pipelines.failWarn`, `pipelines.failBad` | Failure rate for the warning and the alert, as fractions from 0 to 1 (0.1 = 10 %). |
| `message.enabled`, `message.time` | The morning message to Teams: on or off, and the time (`HH:MM`, in the time zone of n8n). It is sent Monday to Friday. |
| `message.syncFirst`, `message.skipSyncMinutes` | Fetch the data of all panels before the message. With `skipSyncMinutes` above 0 there is no fetch when the newest data is younger than that number of minutes. |
| `message.skipDates` | Dates without a message (`YYYY-MM-DD`): public holidays and days off. |
| `message.webhookUrl` | The address of the Teams workflow **without** its `sig` value. The signature is in the n8n credential `credentials.teams`. |
| `message.dashboardUrl` | The link of the button "Open the dashboard" in the message. |
| `sprint.*` | Jira site, the project key and components, the `jql` of the sprint tickets (the only one used; the setup writes it from the project and the components, or from `customJql`), the story points and sprint field IDs, and optional `statuses` and `platforms` to map your status and component names. |

Note: when `page.panels` is missing, all panels are on, also `googleplay`. Then the build needs
`credentials.googlePlay`. An older `config.json` without `page.panels` fails to build until you add the Google Play
panel with `npm run setup`, or set `page.panels` to the panels that you want (for example
`["prs", "crashlytics", "incidents", "honeycomb", "sprint"]`).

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
| `SETUP_PORT` | The port of the setup page (default 5680). `SETUP_UID` and `SETUP_GID`: the owner of the files that the page writes; the wizard sets them on Linux. |
| `GRAFANA_PORT`, `GRAFANA_VERSION` | The Grafana port (default 3000) and image version. |

## Setup without the wizard

1. Put passwords in `.env` as `POSTGRES_PASSWORD`, `GRAFANA_DB_PASSWORD` and `GRAFANA_ADMIN_PASSWORD`. Start n8n,
   Postgres and Grafana: `docker compose up -d`. Create the n8n owner account in the browser.
2. Copy `config.example.json` to `config.json` and fill it in.
3. In n8n, create the credentials (**Overview → Credentials → Create credential**) with the names from
   `config.json → credentials`:
   - Azure DevOps: type **Basic Auth**. User: anything. Password: the Personal Access Token (the pipelines panel uses the same one).
   - Crashlytics: type **Google Service Account API**. Paste `client_email` and `private_key` from the key file, turn on
     **Set up for use in HTTP Request node**, and set the scope to `https://www.googleapis.com/auth/cloud-platform`.
   - Jira: type **Jira SW Cloud API**, with your email, the API token and the site URL.
   - Google Play: type **Google Service Account API**, like Crashlytics, but with the Google Play key and the scope
     `https://www.googleapis.com/auth/androidpublisher`.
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
| **Send a test message** says "Select Save and deploy, then send again" | The workflow in n8n does not have the message nodes yet: the message was off at the last deploy. |
| **Send a test message** says "The message was not sent" | n8n could not post to Teams. Open the last execution of the workflow in n8n and look at the node *Send to Teams*. Usually the address is old (the Teams workflow was deleted or turned off): paste the new address on the setup page. |
| No message, and the run of the Teams workflow (make.powerautomate.com → My flows → run history) says "Call made for a thread which is not a ChatThread" | The workflow was made in a meeting chat or in the chat with yourself. Teams cannot post there. Make the workflow in a normal group chat. Or edit the flow: in the action **Post card in a chat or channel**, set **Post in** to **Chat with Flow bot** and **Recipient** to yourself; then the message comes to you only. |
| The brief shows "No fresh data" | The last run had an error. The item shows the source and the message. Usually a credential is wrong or has too few rights. |
| The PR card shows "404" or "203" for a repo | Wrong Azure DevOps token, or the token has no access to that repo. |
| Grafana or the refresh has no data, and the Postgres nodes show errors | The `postgres` credential is wrong, or the container does not run. Run `docker compose ps`, and check the credential in n8n. |
| `docker compose up` says `POSTGRES_PASSWORD` is not set | Put a password in `.env`, or run `npm run setup`. |
| `grafana-init` says to set `GRAFANA_DB_PASSWORD` | Put the Grafana passwords in `.env`, or run `npm run setup`. |
| Crashlytics says it needs a quota project | The service account does not have **Service Usage Consumer**. |
| The Google Play test call shows HTTP 403, or the card shows "Forbidden" | The service account is not invited for this app yet, or the invite has not spread (it can take hours). If it still fails more than a day later, the view-only permission is probably not enough: give it **Release apps to testing tracks** in Play Console (write rights on the testing tracks; keep the key only in n8n). Also check that the credential has the `androidpublisher` scope, not the Crashlytics one. |
| The Google Play test call shows HTTP 404, or the card shows that the package was not found | The package name is wrong, or the app is in another developer account than the invite. |
| The Google Play test call shows HTTP 401, or the wizard gets no Google token | The key is wrong or was deleted. Create a new JSON key for the service account. |
| `npm run deploy` says `config value missing: credentials.googlePlay` | `config.json` has no `page.panels`, so all panels are on. Run `npm run setup`, or set `page.panels` without `googleplay`. |
| The wizard says Docker has no permission (Linux) | Run `sudo usermod -aG docker $USER`, sign out and sign in again. |
| The wizard says n8n did not start in 3 minutes | Read the log lines that it shows, or run `docker compose logs n8n`. |
| `npm run setup` says n8n does not accept the key | The key was deleted or has expired. Create a new one in **Settings → n8n API**. |
| The setup page says "Cannot save provisioned dashboard", or to restart Grafana | Grafana runs since before an update and still has the dashboard that it loaded from a file. Run `npm run setup` (it restarts Grafana), or `docker compose restart grafana`. |
| Grafana shows the dashboard, but **Edit** does not save, or the layout is the default again | The setup service did not put the dashboard into Grafana. The row **Layout** of the setup page shows the cause, and so does `docker compose logs setup`. Usually the password of `admin` was changed in Grafana: put the new one in `.env` as `GRAFANA_ADMIN_PASSWORD` and run `npm run setup`. |
| The **⚙ Setup** button opens a page that does not load | The setup service does not run. Run `npm run setup`, or `docker compose up -d setup`. If the port 5680 is in use, set `SETUP_PORT` in `.env`. |
| The setup page cannot save (`EACCES`) on Linux | The files belong to another user than the service. Set `SETUP_UID` and `SETUP_GID` in `.env` to the output of `id -u` and `id -g`, and run `npm run setup`. |
| Grafana does not start | `grafana-init` failed. Run `docker compose logs grafana-init`. |
| Grafana cards show "No data" after a change of `db/grafana.sql` | The views are old. Run `docker compose run --rm grafana-init`. |
| A Grafana build button shows *Failed* | n8n does not run at `action_url`, or the workflow is not published. See `ACTION_URL` in `scripts/grafana.mjs`. |

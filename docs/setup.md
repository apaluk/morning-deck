# Setup

Run `npm run setup`, then add widgets on the board. This page tells what to prepare, and how to set up without the board. The names are in the [glossary](glossary.md).

## What you need

- Node.js 20 or later. With Homebrew: `brew install node`. With winget: `winget install OpenJS.NodeJS.LTS`.
- Docker. If it is missing, the setup installs Docker Desktop with Homebrew or winget, or shows the steps. You can
  also use an n8n 2.x that you already run.
- For each integration that you want, the access below. You can add a widget of a new integration later: select **Edit board** and **Add widget**.

### Pull requests (Azure DevOps)

- The organization and project, from the URL `https://dev.azure.com/<organization>/<project>`.
- A Personal Access Token (Azure DevOps → **User settings → Personal access tokens → New Token**) with these scopes:
  - **Code (Read)**
  - **Build (Read & execute)**: the board works with *Read*; the Rerun, Rebuild and Run build buttons need *execute*.
  - Re-queuing an expired build policy can also need **Code (Status)**.

The setup lists the repos of the project. You select the ones to show and give each a short label.

### Pipelines (Azure DevOps)

- The organization and project, and the pipelines that you want to follow.
- The Personal Access Token of the Pull requests integration also works, because it only needs **Build (Read)**. The setup offers the existing credential. A new token needs the scope **Build (Read)**.

The setup lists the pipelines of the project. You select them and give each a short label. Then you set the failure
rates that show a warning and an alert (a fraction: 0.1 is 10 %). Without a token, the setup asks for the pipeline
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

The setup reads the key file and puts the key into an n8n credential. Delete the file after the setup.

Warning: do not use the key from the Firebase console **Service accounts** tab. That key has admin rights to the whole
project.

### Incidents (Jira Service Management)

- Your Jira site URL, for example `https://<site>.atlassian.net`.
- An API token from https://id.atlassian.com/manage-profile/security/api-tokens. The token has the same access as your
  Jira account.

The setup lists the service desks and queues that you can see and finds the "Time to resolution" SLA field.

### Google Play

n8n fetches the release and rollout state of each app from the Google Play Android Developer API, and the board shows it.

- A service account key for Google Play. It is not the Crashlytics key (`credentials.google`): it needs another scope
  and access in Play Console.
  1. In the Google Cloud console, open a project and enable the **Google Play Android Developer API** (**APIs &
     Services → Library**).
  2. Go to **IAM & Admin → Service Accounts → Create service account**. It needs no Cloud role.
  3. Go to **Keys → Add key → JSON**. The browser downloads a `.json` file.
  4. In Play Console, go to **Users and permissions → Invite new users**. Type the service account email, add the apps
     and give the lowest permission: **View app information (read-only)**.
- The package name of each app, for example `com.example.app`, and a label.
- Optional: the link to the app in Play Console, for the link on the widget. The API does not return it. On the setup
  page, paste the Play Console address of the app (or its Play Store address, for the package name) into **Fill in**.

The setup reads the key file and creates the n8n credential (type **Google Service Account API**, scope
`https://www.googleapis.com/auth/androidpublisher`). The check of the key file and the access in the Setup panel
(and `npm run setup:cli` with a new key) opens and deletes a Play edit for each app to test the access. A failed test
only shows a warning; the setup continues.

Do not use the Google credential of the Crashlytics integration. Create a new one. The Crashlytics credential has another
scope (`cloud-platform`), and Google Play answers it with HTTP 403.

After the deploy, run `docker compose run --rm db-init` once. Do it again after each update that changes `db/migrations/`, `db/board.sql`, `db/board-end.sql` or a `integrations/<name>/view.sql`.

The release history starts at the deploy, because the Play API gives no release date. The releases of the first run show
"Tracked since <date>". A release that comes out later shows "Released 2h ago". The board says "at least N days" until
the history is long enough. See [architecture](architecture.md#google-play).

`googleplay.stalledDays` (default 3) is the number of days a production rollout may stay at the same percent before the
board calls it stalled. The setup keeps your value.

Notes about the access:

- The invite can take hours to work. Until then, the test call shows HTTP 403, and the error text (from Google) is on
  the Google Play widget and in the notification panel.
- The view-only permission may not be enough to open an edit. n8n opens an edit to read the tracks and deletes it
  again; it does not change anything. **Release apps to testing tracks** gives the service account write rights on
  the testing tracks. Grant it only if the HTTP 403 stays more than a day after the invite, and keep the key only in
  n8n. Do not give it release rights for production.

### Honeycomb

The integration reads through the Honeycomb MCP server, not the REST API. A Configuration API key can read SLOs only with
the permission **Manage SLOs**, which can also change them. The MCP server accepts a key that can only read.

- A Management API key (Honeycomb → **Team settings → API keys → Create Management API key**). Only a team owner can
  create it. Scopes: **Model Context Protocol** read and **Environments** read. No write scopes.
- The environment slug, from the URL `…/environments/<slug>`.
- For each query: the dataset slug and the query spec, in the JSON form of the Honeycomb query API (`calculations`, `filters`,
  `breakdowns`, `orders`, `limit`).

The Setup panel of a Honeycomb queries widget has a row for each query. The setup wizard asks for the key and the SLO filter only: add the
queries in the Setup panel or in `config.json`.

### Sprint (Jira)

- The same Jira site and API token as the Incidents integration.
- The key of your Jira project, for example `ABC`, and optionally the components of your team.

The setup builds the JQL from these, for example `project = ABC AND sprint in openSprints() AND component in (…) ORDER BY Rank`.
Type an own JQL (advanced) to use it instead. "Check the token" in the Setup panel finds the story points field, the
sprint field and the components. n8n does not show a saved token, so type it again for the check; it is not saved.
`npm run setup:cli` does not need the token for an existing n8n credential: n8n makes the call.

### Morning message (Microsoft Teams)

Optional. n8n sends the list of the notification panel to a Teams chat, Monday to Friday at the time you choose.

1. In Teams, open the chat that gets the message: a normal group chat or a chat with one other person. A meeting
   chat and the chat with yourself do not work (see Troubleshooting).
2. Select **⋯** (More options) at the top right of the chat → **Workflows**.
3. Select the template **Send webhook alerts to a chat**, give it a name, select **Next**, then **Add workflow**.
4. Teams shows an address (`https://…/triggers/manual/paths/invoke?…&sig=…`). Copy it.
5. On the board, open **Board settings** (the gear), turn on **Send the morning message to Microsoft Teams**, paste the address,
   set the time, and select **Save**. The setup service deploys the workflow for you.

The address is a secret: each person who has it can write to the chat. The setup service puts its signature (`sig`) into
an n8n credential (`credentials.teams`, type *Query Auth*) and only the rest of the address into `config.json`.

When there is no message:

- Saturday and Sunday (the schedule is Monday to Friday).
- The dates in **Days without a message**: public holidays and your days off. Morning Deck cannot read your
  out-of-office status from Teams or Outlook; that needs a Microsoft Graph app with the consent of an administrator.
- A quiet day: no notification is red or amber.

**Send a test message** in Board settings sends the message at once, also on a day off and on a quiet day, with a line
that says it is a test. Use it to try your webhook. It needs a deployed workflow with the message on.

**Sync the data before the message**: n8n syncs the data of all integrations first, so the message is up to date. With
**Skip the sync when the data is younger than** (15 or 30 minutes, 1 or 2 hours, or your own number of minutes) there is
no second sync when the scheduled one ran just before.

### Sync of the data

**Sync schedule** in Board settings sets how often n8n syncs the data of all integrations: every 20 minutes on weekdays,
every hour, **Only when I refresh**, or **Custom** (a cron expression, for example `*/20 7-18 * * 1-5`). With
**Only when I refresh** n8n does not sync by itself: the data comes with the Refresh button of the board and with the sync
before the morning message. The change is live after **Save**.

## The setup

```bash
npm run setup
```

The steps 1 to 3 are questions in the terminal. They run only when something is missing: n8n does not answer, the API
key does not work, or the database has no credential. If all is ready, the board opens at once.

1. **n8n.** Type the n8n URL, or press Enter for `http://localhost:5678`. If n8n does not answer, the setup wizard installs or
   starts Docker, finds a free port and starts n8n with `docker compose up -d`. It writes your time zone to `.env`
   (`TZ`) for the hourly schedule.
2. **API key.** The setup wizard opens n8n. Create the owner account if the n8n is new. Then create an API key on
   **Settings → n8n API** with **No expiration**, and paste it. The key is saved in `.env`.
3. **Database.** The setup wizard starts Postgres, generates `POSTGRES_PASSWORD` if needed and creates the n8n credential.
   If your n8n does not run from `docker-compose.yml`, it asks for a Postgres that n8n can reach.
   Then it generates `BOARD_DB_PASSWORD` and `BOARD_RW_PASSWORD` in `.env` (the passwords of the two database roles) and, when the
   settings exist, starts the **board**.
4. **The board** opens in your browser at `http://localhost:3000`. An empty board starts in edit mode with the list of widget
   kinds open. The setup service (the Docker service `setup`) runs next to it. It has no published port.
   - **Add widget.** Select **Edit board**, then the **Add widget** tile at the end. Select a kind. The list shows how many
     widgets of each kind are on the board.
   - **The Setup panel** opens on the right. **Connection**: use the saved connection, an existing n8n credential, or type
     a token to create one. **What to show**: load a list from the tool (repos, queues) and select, paste an address from the
     service (a repo, a queue, a Crashlytics page, a Honeycomb query) into **Fill**, or **Add by hand**. **On the board**: the
     title, and the alert limits of this widget under **Alert limits**. The widget on the board shows a live preview
     (PREVIEW for a new widget, EDITING for an existing one).
   - **Add to board** saves the config (the versions from before stay in its history in the database), creates the n8n credential,
     deploys the workflow when it must change, and syncs the data once. The panel says "Syncing the first data…" until
     this is done. A change of the alert limits or the title needs no deploy.
   - **Edit** (the pencil on a widget) opens the Setup panel for it. **Remove** (the bin) asks inside the widget. The data
     stays.
   - **Board settings** (the gear in the header) sets the morning message and the schedule of the sync.

To move or resize a widget, select **✎ Edit board** in the header. Drag a widget, or drag its lower right corner. The edit bar
shows how many changes you made. Moves and resizes are a draft. **Save** keeps them. **Discard** puts the board back to how it
was before you selected **✎ Edit board**. It asks first when there are changes. **Add**, **Edit** and **Remove** of a widget
save at once. On a tablet or a phone you can edit, add and remove widgets, but not move them. Your layout stays when
Morning Deck gets an update.

Without Docker (an n8n of your own), run `npm run board`. It starts the board and the setup service in the same process.

To change something later, use the board. The config is in Postgres; `config.json` is a copy that each save writes, so edit the config on the board, not the file (a change of the file is not read back).

`npm run setup:cli` asks all questions in the terminal, also the integrations. Use it on a computer without a browser.

## Settings in config.json

The setup writes these values. You can also edit them by hand. Start from `config.example.json`.

| Key | Meaning |
|---|---|
| `n8n.workflowName` | Name of the workflow in n8n. |
| `n8n.webhookPath` | Webhook URLs: `<n8n URL>/webhook/<webhookPath>/refresh` and `…/action`. |
| `n8n.schedule` | Cron expression for the automatic sync of all integrations, or `manual` for no automatic sync. The default is every hour. |
| `credentials.*` | The n8n credentials (also `postgres`, the database): a name, or `{ "name": …, "id": … }`. The ID is in the credential URL in n8n. |
| `page.panels` | The integrations to sync, in order. An integration that is not in this list has no nodes in the workflow. |
| `prs.me` | Your Azure DevOps login (`uniqueName`, usually your email). It decides which PRs are "mine". |
| `prs.repos` | Repos to show. Repos can be in different organizations and projects. Optional `buildDefinitionId`: the pipeline that **Run build** starts. |
| `crashlytics.*` | Firebase project, apps, time window (`days`) and colour thresholds (`crashFreeMin`, `anrMax`, in %). |
| `incidents.*` | Jira site, service desk key, queue ID and the "Time to resolution" SLA field ID. |
| `googleplay.apps` | Apps for the Google Play widget on the board: `label`, `packageName` (for example `com.example.app`) and the optional `console` link. Credential: `credentials.googlePlay`. |
| `googleplay.stalledDays` | Days a production rollout may stay at the same percent before it is "stalled" (amber in the notification panel). Default 3. |
| `honeycomb.mcpUrl`, `honeycomb.environment` | The MCP server of your region (`https://mcp.eu1.honeycomb.io/mcp` or `https://mcp.honeycomb.io/mcp`) and the environment slug. |
| `honeycomb.slos` | Which SLOs to show: `tags` (all must match, for example `team:mobile`) and `nameContains` (one must be in the name). Empty lists show all SLOs. |
| `honeycomb.queries` | Queries to run: `label`, `dataset` (slug), `window` (for example `24h`, `7d`) and `spec` (the Honeycomb query JSON; its time range is replaced by the window). |
| `pipelines.definitions` | The pipelines to show: `label`, `org`, `project` and `definitionId` for each. |
| `pipelines.failWarn`, `pipelines.failBad` | Failure rate for the warning and the alert, as fractions from 0 to 1 (0.1 = 10 %). |
| `message.enabled`, `message.time` | The morning message to Teams: on or off, and the time (`HH:MM`, in the time zone of n8n). It is sent Monday to Friday. |
| `message.syncFirst`, `message.skipSyncMinutes` | Sync the data of all integrations before the message. With `skipSyncMinutes` above 0 there is no sync when the newest data is younger than that number of minutes. |
| `message.skipDates` | Dates without a message (`YYYY-MM-DD`): public holidays and days off. |
| `message.webhookUrl` | The address of the Teams workflow **without** its `sig` value. The signature is in the n8n credential `credentials.teams`. |
| `message.dashboardUrl` | The link of the button "Open the board" in the message. |
| `sprint.*` | Jira site, the project key and components, the `jql` of the sprint tickets (the only one used; the setup writes it from the project and the components, or from `customJql`), the story points and sprint field IDs, and optional `statuses` and `platforms` to map your status and component names. |

Note: when `page.panels` is missing, all integrations are on, also `googleplay`. Then the build needs
`credentials.googlePlay`. An older `config.json` without `page.panels` fails to build until you add the Google Play
integration with `npm run setup`, or set `page.panels` to the integrations that you want (for example
`["prs", "crashlytics", "incidents", "honeycomb", "sprint"]`).

## .env

`.env` is git-ignored. The setup writes it; `.env.example` shows all keys.

| Key | Meaning |
|---|---|
| `N8N_URL` | The n8n URL. Default `http://localhost:5678`. |
| `N8N_API_KEY` | The n8n API key, for `npm run setup` and `npm run deploy`. |
| `N8N_WORKFLOW_ID` | The workflow that `npm run deploy` replaces. Empty: deploy creates a new workflow. |
| `POSTGRES_PASSWORD` | The password of the Postgres container. The setup generates it. `docker compose` needs it to start. |
| `TZ`, `N8N_PORT`, `N8N_VERSION` | For `docker-compose.yml`: time zone, port and n8n image version. |
| `BOARD_DB_PASSWORD` | The password of the read-only database role `board_ro`. The setup generates it. An older `.env` has it as `GRAFANA_DB_PASSWORD`: that name still works. |
| `BOARD_RW_PASSWORD` | The password of the database role `board_rw`, which the board and the setup service use to save the config, the layout and the workflow id. The setup generates it. |
| `SETUP_TOKEN` | The token between the board server and the setup service. `npm run setup` generates it. `SETUP_UID` and `SETUP_GID`: the owner of the files that the setup service writes; the setup sets them on Linux. |
| `BOARD_PORT` | The port of the board (default 3000). |
| `AUTH_MODE`, `PUBLIC_URL`, `ALLOWED_EMAILS`, `ALLOWED_DOMAINS` | Sign-in: see [Sign-in](#sign-in-optional). `local` (the default) has no sign-in. |
| `OIDC_MICROSOFT_CLIENT_ID`, `OIDC_MICROSOFT_CLIENT_SECRET`, `OIDC_GOOGLE_CLIENT_ID`, `OIDC_GOOGLE_CLIENT_SECRET` | The apps of the providers. A provider without a client ID is not offered. |

## Sign-in (optional)

Without it the board runs in local mode: no sign-in, and only for your computer. To let other people use the board, set
`AUTH_MODE=oidc` and `PUBLIC_URL` (the address that the users type) in `.env`, add at least one provider, and list who may
sign in (`ALLOWED_EMAILS`, `ALLOWED_DOMAINS`). Then restart the board. The redirect URL of each provider is
`<PUBLIC_URL>/auth/callback`.

- **Microsoft:** in the Entra admin center, **App registrations → New registration**. Account type: accounts in any
  organizational directory. Redirect URL: type Web, the redirect URL above. Under **Certificates & secrets**, create a
  client secret. Under **Token configuration**, add the optional claim `xms_edov` to the ID token: the board trusts an
  email only when the claim says that the domain is verified. Put the application (client) ID and the secret in
  `OIDC_MICROSOFT_CLIENT_ID` and `OIDC_MICROSOFT_CLIENT_SECRET`.
- **Google:** in the Google Cloud console, **APIs & Services → Credentials → Create credentials → OAuth client ID**, type
  Web application, with the redirect URL above. Put the client ID and the secret in `OIDC_GOOGLE_CLIENT_ID` and
  `OIDC_GOOGLE_CLIENT_SECRET`.

A person who is not on the list sees a "not invited" page and gets no account. The sync (n8n) still works for the
user `local` only: other users can save widgets, but they get no data until a later version.

## Setup without the setup wizard

1. Put passwords in `.env` as `POSTGRES_PASSWORD`, `BOARD_DB_PASSWORD` and `BOARD_RW_PASSWORD`. Start n8n and Postgres:
   `docker compose up -d postgres n8n`. Create the n8n owner account in the browser.
2. Copy `config.example.json` to `config.json` and fill it in. Then start the board and the setup service, which import that
   file once into Postgres: `docker compose up -d --build board setup`.
3. In n8n, create the credentials (**Overview → Credentials → Create credential**) with the names from
   `config.json → credentials`:
   - Azure DevOps: type **Basic Auth**. User: anything. Password: the Personal Access Token (the Pipelines integration uses the same one).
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
| The board does not start, and `docker compose logs db-init` says `password authentication failed for user "morning_deck"` | `POSTGRES_PASSWORD` in `.env` is not the password of the database. Postgres takes the password only when it creates its data, and all checkouts share that data (the Docker volume `morning-deck_pg_data`). This happens after a setup in a second folder, which generated a new password. Use the `.env` of the first folder. If it is lost, set the password of the database to the one in `.env`: `set -a; . ./.env; set +a; docker compose exec postgres psql -U morning_deck -d morning_deck -c "ALTER USER morning_deck PASSWORD '$POSTGRES_PASSWORD'"`. Then put the same password in the Postgres credential in n8n. |
| The deploy fails with HTTP 409 "There is a conflict with one of the webhooks" | Another published workflow in n8n uses the same webhook address (`n8n.webhookPath`). This happens when `N8N_WORKFLOW_ID` in `.env` is empty or wrong, so the deploy created a second workflow. Set `N8N_WORKFLOW_ID` in `.env` to the published workflow, and delete the other in n8n. |
| The refresh webhook returns 404 "webhook is not registered" | The workflow is not published. |
| **Send a test message** says "Select Save and deploy, then send again" | The workflow in n8n does not have the message nodes yet: the message was off at the last deploy. |
| **Send a test message** says "The message was not sent" | n8n could not post to Teams. Open the last execution of the workflow in n8n and look at the node *Send to Teams*. Usually the address is old (the Teams workflow was deleted or turned off): paste the new address in Board settings. |
| No message, and the run of the Teams workflow (make.powerautomate.com → My flows → run history) says "Call made for a thread which is not a ChatThread" | The workflow was made in a meeting chat or in the chat with yourself. Teams cannot post there. Make the workflow in a normal group chat. Or edit the flow: in the action **Post card in a chat or channel**, set **Post in** to **Chat with Flow bot** and **Recipient** to yourself; then the message comes to you only. |
| The notification panel shows "No fresh data" | The last run had an error. The notification shows the source and the message. Usually a credential is wrong or has too few rights. |
| The Pull requests widget shows "404" or "203" for a repo | Wrong Azure DevOps token, or the token has no access to that repo. |
| The board or the sync has no data, and the Postgres nodes show errors | The `postgres` credential is wrong, or the container does not run. Run `docker compose ps`, and check the credential in n8n. |
| `docker compose up` says `POSTGRES_PASSWORD` is not set | Put a password in `.env`, or run `npm run setup`. |
| `db-init` says to set `BOARD_DB_PASSWORD` | Put the password in `.env`, or run `npm run setup`. |
| Crashlytics says it needs a quota project | The service account does not have **Service Usage Consumer**. |
| The Google Play test call shows HTTP 403, or the widget shows "Forbidden" | The service account is not invited for this app yet, or the invite has not spread (it can take hours). If it still fails more than a day later, the view-only permission is probably not enough: give it **Release apps to testing tracks** in Play Console (write rights on the testing tracks; keep the key only in n8n). Also check that the credential has the `androidpublisher` scope, not the Crashlytics one. |
| The Google Play test call shows HTTP 404, or the widget shows that the package was not found | The package name is wrong, or the app is in another developer account than the invite. |
| The Google Play test call shows HTTP 401, or the setup gets no Google token | The key is wrong or was deleted. Create a new JSON key for the service account. |
| `npm run deploy` says `config value missing: credentials.googlePlay` | `config.json` has no `page.panels`, so all integrations are on. Run `npm run setup`, or set `page.panels` without `googleplay`. |
| The setup wizard says Docker has no permission (Linux) | Run `sudo usermod -aG docker $USER`, sign out and sign in again. |
| The setup wizard says n8n did not start in 3 minutes | Read the log lines that it shows, or run `docker compose logs n8n`. |
| `npm run setup` says n8n does not accept the key | The key was deleted or has expired. Create a new one in **Settings → n8n API**. |
| The Setup panel or Board settings shows "The setup service does not answer" | The setup service does not run, or `SETUP_TOKEN` is not the same in the board and in the service. Run `npm run setup`, or `docker compose up -d setup board`. |
| The Setup panel cannot save (`EACCES`) on Linux | The files belong to another user than the service. Set `SETUP_UID` and `SETUP_GID` in `.env` to the output of `id -u` and `id -g`, and run `npm run setup`. |
| The board does not start | `db-init` failed. Run `docker compose logs db-init`. |
| The widgets show "No data" after a change of the views (`db/board.sql`, `integrations/<name>/view.sql`) | The views are old. Run `docker compose run --rm db-init`. |
| A build button shows *Failed* | n8n does not run at `action_url`, or the workflow is not published. See `ACTION_URL` in `scripts/cards.mjs`. |

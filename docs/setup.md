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
  - **Build (Read & execute)**: the page works with *Read*; the Rerun, Rebuild and Run build buttons need *execute*.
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

### Google Play (Grafana only)

n8n collects the release and rollout state of each app from the Google Play Android Developer API. The panel is shown
only in Grafana (compose profile `grafana`, see below). The n8n page has no Google Play card.

- A service account key for Google Play. It is not the Crashlytics key (`credentials.google`): it needs another scope
  and access in Play Console.
  1. In the Google Cloud console, open a project and enable the **Google Play Android Developer API** (**APIs &
     Services → Library**).
  2. Go to **IAM & Admin → Service Accounts → Create service account**. It needs no Cloud role.
  3. Go to **Keys → Add key → JSON**. The browser downloads a `.json` file.
  4. In Play Console, go to **Users and permissions → Invite new users**. Type the service account email, add the apps
     and give the lowest permission: **View app information (read-only)**.
- The package name of each app, for example `com.example.app`, and a label.
- Optional: the link to the app in Play Console, for the link on the card. The API does not return it.

The wizard reads the key file and creates the n8n credential (type **Google Service Account API**, scope
`https://www.googleapis.com/auth/androidpublisher`). With a new key, it opens and deletes a Play edit for each app to
test the access. A failed test only shows a warning; the setup continues.

If the wizard offers an existing Google credential (for example the one of Crashlytics), choose **Create a new
credential**: the Crashlytics credential has another scope (`cloud-platform`), and Google Play answers it with HTTP 403.

With a `config.json` that already has `page.panels`, the question **Show the panel "Google Play (Grafana only)"?**
defaults to No. Answer `y`.

After the deploy, run `docker compose run --rm grafana-init` once: it applies the schema (with the log tables
`play_release_log` and `play_rollout_log`) and the views (with `grafana_play_process`), so the Grafana cards and the
*Release process* strip get the Google Play data, and the brief uses the new views. Do it again after each update
that changes `db/schema.sql` or `db/grafana.sql`.

The release history starts at the deploy: the Play API gives no release date and no rollout history, so n8n logs when
it first sees each release and each change of its status or rollout percent. The releases of the first run show
"Tracked since <date>" (their real date is unknown); a release that comes out later shows "Released 2h ago" (accurate to
the hourly run). The collapsed row *Google Play details* lists the log. The *Release process* strip says "at least N
days" until the history is long enough, and its lead time needs a release that came out after the deploy (first seen
on a test track, then on production).

`googleplay.stalledDays` (default 3) is the number of days a production rollout may stay at the same percent before the
brief and the strip call it stalled. The wizard keeps your value.

Notes about the access:

- The invite can take hours to work. Until then, the test call shows HTTP 403, and the error text (from Google) is on
  the Google Play card, in the brief and in Data health.
- The view-only permission may not be enough to open an edit. n8n opens an edit to read the tracks and deletes it
  again; it does not change anything. **Release apps to testing tracks** gives the service account write rights on
  the testing tracks. Grant it only if the HTTP 403 stays more than a day after the invite, and keep the key only in
  n8n. Do not give it release rights for production.

## The wizard

```bash
npm run setup
```

1. **n8n.** Type the n8n URL, or press Enter for `http://localhost:5678`. If n8n does not answer, the wizard installs or
   starts Docker, finds a free port and starts n8n with `docker compose up -d`. It writes your time zone to `.env`
   (`TZ`) for the hourly schedule.
2. **API key.** The wizard opens n8n. Create the owner account if the n8n is new. Then create an API key on
   **Settings → n8n API** with **No expiration**, and paste it. The key is saved in `.env`.
3. **Database.** The wizard starts Postgres, generates `POSTGRES_PASSWORD` if needed and creates the n8n credential.
   If your n8n does not run from `docker-compose.yml`, it asks for a Postgres that n8n can reach.
   Then it asks if you want **Grafana**. Yes sets `COMPOSE_PROFILES=grafana` and the Grafana passwords in `.env`, and
   starts Grafana.
4. **Panels.** For each panel that you select, use an existing n8n credential or paste a token to create one. Then
   answer the panel questions. With a token, the wizard shows lists to select from.
5. **Workflow.** The wizard writes `config.json` (the earlier version stays as `config.json.bak`), creates or replaces
   the workflow, publishes it and fetches the data once.

To change something later, run `npm run setup` again (Enter keeps an answer), or edit `config.json` and run
`npm run deploy`.

## Settings in config.json

The wizard writes these values. You can also edit them by hand. Start from `config.example.json`.

| Key | Meaning |
|---|---|
| `n8n.workflowName` | Name of the workflow in n8n. |
| `n8n.webhookPath` | Page URL: `<n8n URL>/webhook/<webhookPath>`. |
| `n8n.schedule` | Cron expression for the automatic fetch. The default is every hour. |
| `credentials.*` | The n8n credentials (also `postgres`, the database): a name, or `{ "name": …, "id": … }`. The ID is in the credential URL in n8n. |
| `page.panels` | Panels on the page, in order. A panel that is not in this list has no nodes in the workflow. |
| `page.staleMinutes` | The page refreshes itself when the data is older than this. |
| `page.defaultBranches` | PRs into these branches do not show a target-branch tag. |
| `prs.me` | Your Azure DevOps login (`uniqueName`, usually your email). It decides which PRs are "mine". |
| `prs.repos` | Repos to show. Repos can be in different organizations and projects. Optional `buildDefinitionId`: the pipeline that **Run build** starts. |
| `crashlytics.*` | Firebase project, apps, time window (`days`) and colour thresholds (`crashFreeMin`, `anrMax`, in %). |
| `incidents.*` | Jira site, service desk key, queue ID and the "Time to resolution" SLA field ID. |
| `googleplay.apps` | Apps for the Google Play card in Grafana: `label`, `packageName` (for example `com.example.app`) and the optional `console` link. Credential: `credentials.googlePlay`. |
| `googleplay.stalledDays` | Days a production rollout may stay at the same percent before it is "stalled" (amber in the brief and the *Release process* strip). Default 3. |

Note: when `page.panels` is missing, all panels are on, also `googleplay`. Then the build needs
`credentials.googlePlay`. An older `config.json` without `page.panels` fails to build until you add the Google Play
panel with `npm run setup`, or set `page.panels` to the panels that you want (for example
`["prs", "crashlytics", "incidents"]`).

## .env

`.env` is git-ignored. The wizard writes it; `.env.example` shows all keys.

| Key | Meaning |
|---|---|
| `N8N_URL` | The n8n URL. Default `http://localhost:5678`. |
| `N8N_API_KEY` | The n8n API key, for `npm run setup` and `npm run deploy`. |
| `N8N_WORKFLOW_ID` | The workflow that `npm run deploy` replaces. Empty: deploy creates a new workflow. |
| `POSTGRES_PASSWORD` | The password of the Postgres container. The wizard generates it. `docker compose` needs it to start. |
| `TZ`, `N8N_PORT`, `N8N_VERSION` | For `docker-compose.yml`: time zone, port and n8n image version. |
| `COMPOSE_PROFILES` | `grafana` starts Grafana with `docker compose up -d`. Empty: no Grafana. |
| `GRAFANA_DB_PASSWORD` | The password of the read-only database role `grafana_ro`. The wizard generates it. |
| `GRAFANA_ADMIN_PASSWORD` | The password of the Grafana user `admin`, used only at the first start. Change it later in Grafana. |
| `GRAFANA_PORT`, `GRAFANA_VERSION` | The Grafana port (default 3000) and image version. |

## Setup without the wizard

1. Put a password in `.env` as `POSTGRES_PASSWORD`. Start n8n and Postgres: `docker compose up -d`. Create the owner
   account in the browser.
2. Copy `config.example.json` to `config.json` and fill it in.
3. In n8n, create the credentials (**Overview → Credentials → Create credential**) with the names from
   `config.json → credentials`:
   - Azure DevOps: type **Basic Auth**. User: anything. Password: the Personal Access Token.
   - Crashlytics: type **Google Service Account API**. Paste `client_email` and `private_key` from the key file, turn on
     **Set up for use in HTTP Request node**, and set the scope to `https://www.googleapis.com/auth/cloud-platform`.
   - Jira: type **Jira SW Cloud API**, with your email, the API token and the site URL.
   - Google Play: type **Google Service Account API**, like Crashlytics, but with the Google Play key and the scope
     `https://www.googleapis.com/auth/androidpublisher`.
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
| Page returns 404 "webhook is not registered" | The workflow is not published. |
| A card shows "⚠ errors" | Hover over it, or open the card. Usually a credential is wrong or has too few rights. |
| The PR card shows "404" or "203" for a repo | Wrong Azure DevOps token, or the token has no access to that repo. |
| The page or the refresh has no data, and the Postgres nodes show errors | The `postgres` credential is wrong, or the container does not run. Run `docker compose ps`, and check the credential in n8n. |
| `docker compose up` says `POSTGRES_PASSWORD` is not set | Put a password in `.env`, or run `npm run setup`. |
| Crashlytics says it needs a quota project | The service account does not have **Service Usage Consumer**. |
| The Google Play test call shows HTTP 403, or the card shows "Forbidden" | The service account is not invited for this app yet, or the invite has not spread (it can take hours). If it still fails more than a day later, the view-only permission is probably not enough: give it **Release apps to testing tracks** in Play Console (write rights on the testing tracks; keep the key only in n8n). Also check that the credential has the `androidpublisher` scope, not the Crashlytics one. |
| The Google Play test call shows HTTP 404, or the card shows that the package was not found | The package name is wrong, or the app is in another developer account than the invite. |
| The Google Play test call shows HTTP 401, or the wizard gets no Google token | The key is wrong or was deleted. Create a new JSON key for the service account. |
| `npm run deploy` says `config value missing: credentials.googlePlay` | `config.json` has no `page.panels`, so all panels are on. Run `npm run setup`, or set `page.panels` without `googleplay`. |
| The Google Play card is not on the n8n page | It is shown only in Grafana. Turn on the compose profile `grafana`. |
| The wizard says Docker has no permission (Linux) | Run `sudo usermod -aG docker $USER`, sign out and sign in again. |
| The wizard says n8n did not start in 3 minutes | Read the log lines that it shows, or run `docker compose logs n8n`. |
| `npm run setup` says n8n does not accept the key | The key was deleted or has expired. Create a new one in **Settings → n8n API**. |
| Grafana does not start | `grafana-init` failed. Run `docker compose logs grafana-init`. |
| Grafana cards show "No data" after a change of `db/grafana.sql` | The views are old. Run `docker compose run --rm grafana-init`. |
| A Grafana build button shows *Failed* | n8n does not run at `action_url`, or the workflow is not published. See `ACTION_URL` in `scripts/grafana.mjs`. |

# Setup

The fastest way is the setup wizard: `npm run setup`. This page tells what to prepare before you start it, and how to
set up without the wizard.

## What you need

- Node.js 20 or later. With Homebrew: `brew install node`. With winget: `winget install OpenJS.NodeJS.LTS`.
- Nothing else for n8n. The wizard runs n8n in Docker with `docker-compose.yml`. If Docker is not installed, the
  wizard installs Docker Desktop with Homebrew (macOS) or winget (Windows), when you agree. On Linux, or without
  Homebrew or winget, it shows the installation steps and waits. You can also use an n8n 2.x that you already run.
- For each panel that you want, the access below. You can leave out a panel and add it later with `npm run setup`.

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

## The wizard

```bash
npm run setup
```

1. **n8n.** Type the n8n URL, or press Enter for `http://localhost:5678`. If n8n does not answer, the wizard:
   - checks Docker. It installs Docker Desktop and starts it, or it shows the steps and waits for you.
   - finds a free port. If another program uses port 5678, it asks for a different port.
   - starts n8n with `docker compose up -d` and waits until n8n answers.
   It writes your time zone to `.env` (`TZ`), because the hourly schedule uses it.
2. **Owner account and API key.** The wizard opens n8n in the browser and shows each step:
   - If this n8n is new, create the owner account (the n8n administrator) on the `/setup` page. It stays on this
     computer.
   - On **Settings → n8n API**, create an API key with the expiration **No expiration**, and paste it. The input is
     hidden. The key is saved in `.env`.
3. **Database.** The wizard starts Postgres next to n8n with `docker compose up -d`. n8n restarts only if its settings
   changed. If `.env` has no `POSTGRES_PASSWORD`, the wizard generates one and saves it there. Then it creates the n8n
   credential for Postgres, or uses one that you already have. If your n8n does not run from `docker-compose.yml`, the
   wizard asks for the host and port of a Postgres that n8n can reach.
4. **Panels.** Answer `y` or `n` for each panel. For each panel that you select:
   - Select an n8n credential that you already have, or create a new one. To create one, paste the token or the path
     to the key file. The wizard checks the token where it can.
   - Answer the panel questions. When the wizard has the token, it shows lists to select from.
5. **Workflow.** The wizard writes `config.json` and keeps the earlier version as `config.json.bak`. Then it creates
   the workflow in n8n (or replaces the one in `.env`), publishes it and fetches the data once.

At the end it shows the page URL: `http://localhost:5678/webhook/morning-deck`.

To change something later, run `npm run setup` again (press Enter to keep an answer), or edit `config.json` and run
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

## .env

`.env` is git-ignored. The wizard writes it; `.env.example` shows all keys.

| Key | Meaning |
|---|---|
| `N8N_URL` | The n8n URL. Default `http://localhost:5678`. |
| `N8N_API_KEY` | The n8n API key, for `npm run setup` and `npm run deploy`. |
| `N8N_WORKFLOW_ID` | The workflow that `npm run deploy` replaces. Empty: deploy creates a new workflow. |
| `POSTGRES_PASSWORD` | The password of the Postgres container. The wizard generates it. `docker compose` needs it to start. |
| `TZ`, `N8N_PORT`, `N8N_VERSION` | For `docker-compose.yml`: time zone, port and n8n image version. |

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
   - Database: type **Postgres**. Host `postgres`, port `5432`, database `morning_deck`, user `morning_deck`, the password
     from `.env`, SSL `disable`.
4. Either:
   - create an API key (**Settings → n8n API**), put it in `.env` as `N8N_API_KEY`, and run `npm run deploy`; or
   - run `npm run build`, import `dist/morning-deck.workflow.json` (**Workflows → ⋯ → Import from File**), select the
     credential in each node that shows a warning, and publish the workflow.

## Deploy

`npm run deploy` builds the workflow and writes it into the workflow in `N8N_WORKFLOW_ID`. It keeps the workflow ID,
the URL and the workflow settings, and then publishes the workflow. Use `npm run deploy -- --dry` to see what it will
change first.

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
| The wizard says Docker has no permission (Linux) | Run `sudo usermod -aG docker $USER`, sign out and sign in again. |
| The wizard says n8n did not start in 3 minutes | Read the log lines that it shows, or run `docker compose logs n8n`. |
| `npm run setup` says n8n does not accept the key | The key was deleted or has expired. Create a new one in **Settings → n8n API**. |
| Refresh button fails only in some browsers | n8n serves the page in a sandbox (`Origin: null`). The refresh and action webhooks allow all origins for this reason. |

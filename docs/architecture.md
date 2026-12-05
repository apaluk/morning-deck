# Architecture

```mermaid
flowchart TB
  subgraph apis["External APIs"]
    ado["Azure DevOps<br/><i>PRs, builds, policies</i>"]
    fcr["Firebase Crashlytics<br/><i>rates, top issues</i>"]
    jsm["Jira Service Management<br/><i>incidents, SLAs</i>"]
  end

  subgraph collect["n8n · collect"]
    trig(["Every hour<br/>POST …/refresh"])
    panels["Panels, one after the other<br/>PRs → Crashlytics → Incidents"]
    store["Store nodes"]
    trig --> panels --> store
  end

  subgraph pg["Postgres"]
    state[("panel_state<br/><i>latest snapshot per panel</i>")]
    metrics[("crash_metrics<br/><i>rate history, 30 rows per app</i>")]
    views[["grafana_* views<br/><i>jsonb to columns</i>"]]
    state --> views
  end

  subgraph serve["n8n · webhooks"]
    page["GET /webhook/&lt;path&gt;<br/>Render page"]
    action["POST …/action<br/>Prepare action → Call DevOps"]
  end

  subgraph graf["Grafana (optional)"]
    init["grafana-init<br/><i>schema, views, grafana_ro</i>"]
    dash["Morning Deck dashboard<br/><i>brief, cards, detail rows</i>"]
  end

  you(("You"))

  ado & fcr & jsm --> panels
  store -- "save" --> state & metrics
  state -- "read" --> page
  init -. "each start" .-> views
  views -- "SELECT as grafana_ro" --> dash
  metrics --> dash
  page -- "n8n page" --> you
  dash -- ":3000" --> you
  you -. "Rerun / Rebuild / Run build" .-> action
  action -. "retry or queue a build" .-> ado

  classDef ext fill:#fdf1dc,stroke:#b7791f,color:#1b1d21
  classDef flow fill:#e6eefc,stroke:#2f6fde,color:#1b1d21
  classDef db fill:#e5f3ec,stroke:#1f8a5b,color:#1b1d21
  classDef gr fill:#f3e8fd,stroke:#8a4fd8,color:#1b1d21
  classDef user fill:#fbe9e7,stroke:#c8423b,color:#1b1d21
  class ado,fcr,jsm ext
  class trig,panels,store,page,action flow
  class state,metrics,views db
  class init,dash gr
  class you user
  classDef group fill:none,stroke:#9aa0a8,stroke-dasharray:4 3,color:#7a808a
  class apis,collect,pg,serve,graf group
```

Solid lines show the data, dotted lines the build buttons and the Grafana start. Only the hourly run (or *Refresh*)
calls the APIs. The n8n page and Grafana read the same data from Postgres.

## Workflow

- Each panel is described in `panels/<name>/panel.json`: its nodes, its first and last node and its credentials.
  `scripts/build.mjs` keeps the panels in `page.panels` and connects them in that order.
- The panels do not depend on each other. Each ends with a *Store* node that saves its snapshot. After the last panel,
  *Collect snapshots* (`page/collect.js`) builds the answer of the refresh webhook.
- The HTTP and Postgres nodes continue on errors. A broken credential shows as an error on that card only. If the
  database load fails, the page fetches the data by itself.
- Manual test runs in the n8n editor also write to the database.

## Storage

Postgres is the `postgres` service in `docker-compose.yml`, with no published port. n8n uses the credential
`credentials.postgres`. The build puts `db/schema.sql` (`IF NOT EXISTS`) at the start of each query, so the tables
are created on the first run.

| Table | Content |
|---|---|
| `panel_state` | One row per panel (`prs`, `crash`, `incidents`): the latest snapshot as `jsonb` and `generated_at`. |
| `crash_metrics` | The history of the Crashlytics rates, one row per app on each run. Only the newest 30 rows per app stay. |

The *Store* nodes send the snapshot as one parameter (`$1`), so the SQL text never contains data.

## Grafana

Grafana is optional: the compose profile `grafana` (`COMPOSE_PROFILES=grafana` in `.env`).

- `grafana-init` runs at each start. It applies `db/schema.sql` and `db/grafana.sql`: the tables, the `grafana_*` views
  and the role `grafana_ro` (password `GRAFANA_DB_PASSWORD`). Grafana starts only after it succeeds.
- `grafana_ro` is read-only and can read only the views and `crash_metrics`. The views turn the `jsonb` snapshots into
  columns. If a snapshot changes its shape, change the view, not the dashboard.
- The dashboard is generated: edit `scripts/grafana.mjs` and run `npm run grafana`. A test checks that the JSON is up
  to date and runs every query as `grafana_ro` against demo data. The thresholds are constants in the same file
  (`CRASH_FREE_BAD`, `ANR_BAD`, `ACTION_URL` and others). The dashboard does not read `config.json`.
- The cards are [Business Text](https://grafana.com/grafana/plugins/marcusolsson-dynamictext-panel/) panels
  (version 6.1.0, installed from its GitHub release, because some networks block the Grafana catalog). The templates,
  CSS and scripts are in `grafana/cards`. Each template becomes one line, because it goes through Markdown.
- The layout: the brief on the left, the cards on the right, the detail tables in collapsed rows. A card opens its
  panel view (`viewPanel=panel-<id>`) for more: the top crashes, or the PR table per repo.
- The card graphs are SVG from `charts.js`, because a Grafana graph cannot be inside a card and always zooms. The data
  fills at least 40 % of the height. The red bad-behaviour line shows only when that rule still holds.
- The build buttons (`pr-actions.js`) send the column `action` of `grafana_prs` to the n8n webhook `<path>/action`
  (the hidden variable `action_url`).
- The control bar is hidden. The time range is 24 hours, the board refreshes every 5 minutes, and the brief has a
  *Refresh* button (`refresh.js`).

## Setup and deploy

- `scripts/setup.mjs` is the setup wizard. It uses the n8n public API to create the credentials and the workflow. Each
  panel adds its questions in `panels/<name>/setup.mjs`.
- `scripts/deploy.mjs` builds the workflow, writes it into `N8N_WORKFLOW_ID` and publishes it.

## Pull requests

| Data | Azure DevOps endpoint (api-version 7.1) |
|---|---|
| Active PRs, reviewers, votes, drafts, conflicts | `GET {org}/{project}/_apis/git/repositories/{repo}/pullrequests?searchCriteria.status=active` |
| Comment threads (active/pending = unresolved; system threads ignored) | `…/pullRequests/{id}/threads` |
| Pushes (newest iteration = last push) | `…/pullRequests/{id}/iterations` |
| Builds of the PR | `_apis/build/builds?repositoryId=…&branchName=refs/pull/{id}/merge` |
| Build policy state (`isExpired`, `buildIsNotCurrent`) | `_apis/policy/evaluations?artifactId=vstfs:///CodeReview/CodeReviewId/{projectId}/{prId}` (7.1-preview.1) |
| Failed step | `_apis/build/builds/{buildId}/timeline` |
| Rerun failed jobs | `PATCH _apis/build/builds/{buildId}?retry=true` |
| Rebuild (expired) | `PATCH _apis/policy/evaluations/{evaluationId}`, or `POST _apis/build/builds` |

Rules (see `panels/prs/save-snapshot.js` and its tests):

- **Mine**: created by `prs.me`, newest push first.
- **To review**: other people's PRs where I am a reviewer and have not approved, oldest first.
- **Ready to merge**: mine, not a draft, at least 2 approvals, build not failing.
- **With problems**: mine, not a draft, with open comments, a failed build or merge conflicts.
- **Need my review**: in *To review* and not a draft.
- **Expired build**: the build policy says expired or not current, or the build ran before the last push.

## Crashlytics

Data comes from the Crashlytics Reports API:
`GET https://firebasecrashlytics.googleapis.com/v1alpha/projects/{number}/apps/{appId}/reports/{report}`.

| Report | Use |
|---|---|
| `appSummary`, filter FATAL | Crash-free users and sessions. Without the filter, non-fatals and ANRs count as crashes. |
| `appSummary`, filter ANR | Users with an ANR ÷ all users = ANR rate. |
| `releaseVersions`, filter FATAL / ANR | Newest version first. Gives the latest release and its rates. |
| `topIssues`, filter FATAL + latest version | Top 3 crashes. |
| `topIssues`, filter FATAL, all versions | Top 5 crashes of all versions (`topAll`). |
| `topIssues`, filter FATAL + SIGNAL_FRESH + latest version | New crashes. |

## Incidents

1. `GET /rest/servicedeskapi/servicedesk/{serviceDesk}/queue/{queueId}` gives the queue's JQL.
2. `GET /rest/api/3/myself` gives your account ID.
3. `POST /rest/api/3/search/jql` with that JQL gives the tickets (at most 100).

The time left is `ongoingCycle.remainingTime` of the SLA field: red when breached, amber under 24 hours, grey when
paused.

## Page

The page is plain HTML, CSS and JavaScript, with no build step. Each `panels/<name>/panel.js` calls
`registerPanel({ id, render })` from `page/core.js`. Open cards are kept in the URL hash, because n8n serves the page
in a sandbox without `localStorage`. The page sends "simple" requests (no JSON body), so there is no CORS preflight.

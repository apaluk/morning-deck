# Architecture

```mermaid
flowchart TB
  subgraph apis["External APIs"]
    ado["Azure DevOps<br/><i>PRs, builds, pipeline runs</i>"]
    fcr["Firebase Crashlytics<br/><i>rates, top issues</i>"]
    jsm["Jira Service Management<br/><i>incidents, SLAs</i>"]
    hc["Honeycomb MCP<br/><i>SLOs, queries</i>"]
  end

  subgraph collect["n8n · collect"]
    trig(["Every hour<br/>POST …/refresh"])
    panels["Panels, one after the other<br/>PRs → Crashlytics → Incidents → Honeycomb → Pipelines"]
    store["Store nodes"]
    trig --> panels --> store
  end

  subgraph pg["Postgres"]
    state[("panel_state<br/><i>latest snapshot per panel,<br/>with the Crashlytics history</i>")]
    views[["grafana_* views<br/><i>jsonb to columns</i>"]]
    state --> views
  end

  subgraph serve["n8n · webhook"]
    action["POST …/action<br/>Prepare action → Call DevOps"]
  end

  subgraph graf["Grafana"]
    init["grafana-init<br/><i>schema, views, grafana_ro</i>"]
    dash["Morning Deck dashboard<br/><i>brief, cards, detail rows</i>"]
  end

  you(("You"))

  ado & fcr & jsm & hc --> panels
  store -- "save" --> state
  init -. "each start" .-> views
  views -- "SELECT as grafana_ro" --> dash
  dash -- ":3000" --> you
  you -. "Rerun / Rebuild / Run build" .-> action
  action -. "retry or queue a build" .-> ado

  classDef ext fill:#fdf1dc,stroke:#b7791f,color:#1b1d21
  classDef flow fill:#e6eefc,stroke:#2f6fde,color:#1b1d21
  classDef db fill:#e5f3ec,stroke:#1f8a5b,color:#1b1d21
  classDef gr fill:#f3e8fd,stroke:#8a4fd8,color:#1b1d21
  classDef user fill:#fbe9e7,stroke:#c8423b,color:#1b1d21
  class ado,fcr,jsm,hc ext
  class trig,panels,store,action flow
  class state,views db
  class init,dash gr
  class you user
  classDef group fill:none,stroke:#9aa0a8,stroke-dasharray:4 3,color:#7a808a
  class apis,collect,pg,serve,graf group
```

Solid lines show the data, dotted lines the build buttons and the Grafana start. Only the hourly run (or a POST to
`…/refresh`) calls the APIs. Grafana reads the data from Postgres. n8n does not serve a page.

## Workflow

- Each panel is described in `panels/<name>/panel.json`: its nodes, its first and last node and its credentials.
  `scripts/build.mjs` keeps the panels in `page.panels` and connects them in that order.
- The panels do not depend on each other. Each ends with a *Store* node that saves its snapshot. After the last panel,
  *Collect snapshots* (`workflow/collect.js`) builds the answer of the refresh webhook.
- The HTTP and Postgres nodes continue on errors. A broken credential shows as an error of that source only, in the
  view `grafana_errors` (the brief and the row *Errors of the last run*).
- Manual test runs in the n8n editor also write to the database.

## Storage

Postgres is the `postgres` service in `docker-compose.yml`, with no published port. n8n uses the credential
`credentials.postgres`. The build puts `db/schema.sql` (`IF NOT EXISTS`) at the start of each query, so the tables
are created on the first run.

| Table | Content |
|---|---|
| `panel_state` | One row per panel (`prs`, `crash`, `incidents`, `honeycomb`, `pipelines`): the latest snapshot as `jsonb` and `generated_at`. The `crash` snapshot holds the history of the rates (see Crashlytics). |

There is no history table. The Crashlytics API returns a time series, so each run saves it again in the snapshot.
`db/schema.sql` drops the old table `crash_metrics` (`DROP TABLE IF EXISTS`), so a database from an earlier version
loses it on the next run.

The *Store* nodes send the snapshot as one parameter (`$1`), so the SQL text never contains data.

## Grafana

Grafana is the `grafana` service in `docker-compose.yml`. It shows the dashboard at http://localhost:3000.

- `grafana-init` runs at each start. It applies `db/schema.sql` and `db/grafana.sql`: the tables, the `grafana_*` views
  and the role `grafana_ro` (password `GRAFANA_DB_PASSWORD`). Grafana starts only after it succeeds.
- `grafana_ro` is read-only and can read only the views. The views turn the `jsonb` snapshots into
  columns. If a snapshot changes its shape, change the view, not the dashboard.
- The dashboard is generated: edit `scripts/grafana.mjs` and run `npm run grafana`. A test checks that the JSON is up
  to date and runs every query as `grafana_ro` against demo data. Other settings are constants in the same file
  (`ACTION_URL` and others).
- The Crashlytics thresholds come from `config.json` (`crashlytics.crashFreeMin` and `anrMax`), through the snapshot
  (columns `crash_free_min` and `anr_max` of `grafana_crash_apps`). One threshold is used for the color of the
  numbers, the red line of the graphs and the alerts of the brief. For the Google Play bad-behavior limits, set
  `crashFreeMin` to 98.91 and `anrMax` to 0.47.
- The cards are [Business Text](https://grafana.com/grafana/plugins/marcusolsson-dynamictext-panel/) panels
  (version 6.1.0, installed from its GitHub release, because some networks block the Grafana catalog). The templates,
  CSS and scripts are in `grafana/cards`. Each template becomes one line, because it goes through Markdown.
- The dashboard is the same for every setup: it has the cards of all panels. A panel that is off (not in
  `page.panels`) has no data, and its cards say so.
- The layout: the brief on the left, the cards on the right, the detail tables in collapsed rows. A card opens its
  panel view (`viewPanel=panel-<id>`) for more: the top crashes, or the PR table per repo.
- The card graphs are SVG from `charts.js`, because a Grafana graph cannot be inside a card and always zooms. The data
  fills at least 40 % of the height. The red bad-behaviour line shows only when that rule still holds.
- The build buttons (`pr-actions.js`) send the column `action` of `grafana_prs` to the n8n webhook `<path>/action`
  (the hidden variable `action_url`).
- The control bar is hidden. The board refreshes every 5 minutes, and the brief has a *Refresh* button (`refresh.js`).
- The **range chooser** (`range.hbs`, `range.js`) is a card above the Crashlytics cards: a segmented control with
  24h, 7d, 30d and 90d. It sets the hidden dashboard variable `range` (`24h`, `7d`, `30d`, `90d`; the default is 7d)
  with `locationService.partial`, so the panels run again without a page reload. A link with `var-range=30d` works too.
  The Crashlytics graphs and the 4 numbers on each card show that range (see below). The Pipelines card and the
  pipeline alerts of the brief use it too.

## Setup and deploy

- `scripts/setup.mjs` starts the setup. The first steps run in the terminal, and only when they are necessary: n8n, the
  API key and the database. Then it starts the setup page.
- The setup page is `scripts/setup-ui.mjs` (a server on `127.0.0.1` with a random port) and `scripts/setup-ui.html`. It
  turns panels on and off, sets their order and settings, creates the n8n credentials and deploys. Each request needs
  the token of that run, which is in the page link. Tokens and keys go from the form into an n8n credential: they are
  not saved in a file and are never sent back to the page.
- The form of a panel comes from `panels/<name>/panel.json` → `setup`, with functions in `panels/<name>/setup.mjs`.
- `npm run setup:cli` asks all questions in the terminal. It uses the default export of `panels/<name>/setup.mjs`.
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
| `appSummary` with `granularity`, filter FATAL and ANR | The history: crash-free users and sessions, users, sessions and ANR users for each hour or day. |
| `appSummary` over 24 h and 30 d, filter FATAL and ANR | The card numbers of those ranges. |

### History and the range chooser

For all versions and for the latest release, the workflow asks for 2 series: hourly points for the last 7 days
(`granularity=TIME_GRANULARITY_HOUR`) and daily points for the last 90 days (`TIME_GRANULARITY_DAY`). That is 4
requests per app, and 8 when the app has ANR (Android) because the ANR users come from their own requests. 90 days is the limit of the API. The snapshot keeps them as
`history: { hour: [points], day: [points] }` (for the release in `latest.history`, with `young`). A point is
`{ t, crashFreeUsers, crashFreeSessions, users, sessions, anrRate }`. The ANR rate of a point is the ANR users ÷ all
users of that point. The view `grafana_crash_history` turns the points into rows.

| Range | Step | Points | Series |
|---|---|---|---|
| 24 hours | hour | 24 | hourly |
| 7 days | hour | 168 | hourly |
| 30 days | day | 30 | daily |
| 90 days | day | 90 | daily |

Grafana cuts the series to the range. A release that is less than 7 days old has fewer than 7 daily points
(`young`). In the 30- and 90-day views its graph uses the hourly points, which cover its whole life, so the graph is
full.

With a granularity, `groups[0].metrics[]` holds one entry per step, each with `startTime` and `endTime`. Steps with
no data have no user counts. The first entry is a summary of the whole interval. `crash-snapshot.js` skips every entry
that is longer than 1.5 steps, so the summary is not a point.

### Card numbers of each range

The 4 numbers on each card (crash-free users and sessions, ANR rate, users) follow the range chooser. They are
totals of the whole range: users are distinct users, not a sum of the points, because one person can be in many
points. The snapshot keeps them as `totals: { '24h', '7d', '30d', '90d' }` (for the release in `latest.totals`), and the
view `grafana_crash_totals` turns them into rows.

- 7 d and 90 d: the summary entry of the hourly and daily history.
- 24 h and 30 d: their own `appSummary` requests with no granularity (`total24h`, `total30d`, and the same with ANR and
  for the release). That is 2 to 4 more requests per scope and app.

The brief still uses the `days` window of `config.json` (`grafana_crash_apps`) for its crash-free and ANR alerts.

## Incidents

1. `GET /rest/servicedeskapi/servicedesk/{serviceDesk}/queue/{queueId}` gives the queue's JQL.
2. `GET /rest/api/3/myself` gives your account ID.
3. `POST /rest/api/3/search/jql` with that JQL gives the tickets (at most 100).

The time left is `ongoingCycle.remainingTime` of the SLA field: red when breached, amber under 24 hours, grey when
paused.

## Honeycomb

The panel calls the Honeycomb MCP server (`honeycomb.mcpUrl`) with JSON-RPC over HTTP. No model is used: each request
calls one tool with fixed arguments. The reason for MCP is the key: a Management API key with the scopes
**Model Context Protocol** read and **Environments** read cannot change anything, but the REST API needs a Configuration
key with **Manage SLOs**.

1. *Honeycomb session* sends `initialize`. If the server answers with an `Mcp-Session-Id` header, the next requests
   send it, after a `notifications/initialized` message.
2. *Honeycomb calls* (`honeycomb-calls.js`) makes one request per tool call, and *Call Honeycomb* sends them:

   | Tool | Use |
   |---|---|
   | `get_slos` | The SLOs of the environment (at most 100), filtered by `honeycomb.slos.tags`. |
   | `run_query` | One call per entry of `honeycomb.queries`: the `spec`, with `from` set to the `window`. |

3. *Honeycomb snapshot* (`honeycomb-snapshot.js`) reads the answers. An answer is JSON or an event stream. The tool
   text is Markdown for a model, so the node reads its tables: `# SLOs` and `# Results`. This format is not a fixed
   contract. If a table is missing, the snapshot has an error for that part.

Rules (see the tests):

- `honeycomb.slos.nameContains` filters the SLOs by name in the snapshot node, because the tool filters only by tag.
- SLO order: triggered burn alerts first, then the least error budget left.
- **Over budget**: budget left under 0 and not triggered.
- A query keeps its rows (the breakdown values) and the `TOTAL` row. The `OTHER` row is kept only when it is not 0.
- Counts are estimates when the dataset is sampled: Honeycomb multiplies them by the sample rate.

In Grafana (views `grafana_honeycomb_slos`, `grafana_honeycomb_queries` and `grafana_honeycomb_rows`):

- The card *Honeycomb · SLOs* shows the 4 worst SLOs: red with a burn alert, orange when out of budget.
- The card *Honeycomb · queries* shows each query with its total and its top 3 groups.
- The row *Honeycomb details* has all SLOs and all query rows.
- The brief has an item for each SLO with a triggered burn alert.

## Pipelines

The panel shows the runs of the pipelines that you select in `config.json` (`pipelines.definitions`, each with `label`,
`org`, `project` and `definitionId`). It uses the credential `azureDevOps` of the pull requests panel. The token needs
Build (Read).

`GET https://dev.azure.com/{org}/{project}/_apis/build/builds?definitions=1,2&statusFilter=completed&minTime=…&queryOrder=finishTimeDescending&$top=5000&api-version=7.1`
is one request per project. `minTime` is 90 days ago, the longest range. At 5000 runs the snapshot says `truncated`.
The snapshot keeps `runs` (one entry per run, newest first) and `pipelines`. The views `grafana_pipeline_runs` and
`grafana_pipelines` turn them into rows.

Details of the newest runs: *Pick run details* takes the 25 newest runs and the 25 newest failed runs. For each one,
`_apis/build/builds/{id}/changes?$top=1` gives the last commit (SHA, message, author, link). For each failed one,
`_apis/build/builds/{id}/timeline` gives the failed step ("Job › Task") and the first error. Other runs keep the commit
SHA and message of the build.

Rules:

- **Result**: `succeeded` and `partiallySucceeded` count as succeeded (a partial run has a mark). `failed` is failed.
  `canceled` is listed but is not in the rate.
- **Failure rate** = failed ÷ (succeeded + failed), over the runs that finished in the range of the range chooser.
- **Thresholds**: `pipelines.failWarn` (default 0.1) and `pipelines.failBad` (default 0.25) are fractions, so 0.1 means
  10 %. The card and the brief show percents. The rate is amber from `failWarn` and red from `failBad`.
- **Brief**: one item for each pipeline with at least 1 failed run in the range and a rate of `failWarn` or more:
  severity 1 (red) from `failBad`, else severity 2 (amber). The pipeline with the higher rate comes first.
- **Card**: a ring of the newest 60 runs (one segment per run, newest at the top, then clockwise) with *passed/counted*
  in the center, the failure rate, the last failure (age and failed step) and a link *DevOps ↗* to the pipelines of each
  project. The card fills the panel and scales with its size (a CSS size container). A segment has a tooltip with its
  run and opens the run in Azure DevOps. A click on the rest of the card opens the panel view: the pipeline names, the
  chips *All*, *Succeeded* and *Failed* (buttons, handled in `pipeline-filter.js` without a reload) and one line per
  run, newest first: branch, run, last commit, finished, duration, and for a failed run the failed step and the error.
  The row *Pipeline details* has the same runs as a table.

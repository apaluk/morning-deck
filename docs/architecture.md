# Architecture

```mermaid
flowchart TB
  subgraph apis["External APIs"]
    ado["Azure DevOps<br/><i>PRs, builds, pipeline runs</i>"]
    fcr["Firebase Crashlytics<br/><i>rates, top issues</i>"]
    jsm["Jira<br/><i>incidents, SLAs, sprint</i>"]
    gp["Google Play Developer API<br/><i>tracks, rollouts</i>"]
    hc["Honeycomb MCP<br/><i>SLOs, queries</i>"]
  end

  subgraph collect["n8n · collect"]
    trig(["Every hour<br/>POST …/refresh"])
    panels["Panels, one after the other<br/>PRs → Crashlytics → Incidents → Google Play → Honeycomb → Sprint → Pipelines"]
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
    dash["Morning Deck dashboard<br/><i>brief, cards</i>"]
  end

  you(("You"))

  ado & fcr & jsm & gp & hc --> panels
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
  class ado,fcr,jsm,gp,hc ext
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
  view `grafana_errors` (the brief shows it as *No fresh data*).
- Manual test runs in the n8n editor also write to the database.
- The morning message (`message.enabled`) is a second, small chain in the same workflow: *Message time* (cron, Monday
  to Friday at `message.time`) or *Message webhook* (`…/message`, the **Send a test message** button of the setup page) →
  *Message items* (Postgres) → *Build message* (`workflow/message.js`) → *Send to Teams*. *Message items* runs the SQL
  of the brief card (`@sql:brief` in the template is `messageSql()` of `scripts/grafana.mjs`, with the default range),
  so the message and the dashboard show the same list. *Build message* returns nothing on a date in
  `message.skipDates` or when no item is red or amber, and then *Send to Teams* does not run. It makes an Adaptive
  Card. *Send to Teams* posts it to `message.webhookUrl`; the `sig` value of that address comes from the n8n credential
  `credentials.teams` (Query Auth). When the message is off, the build removes these nodes.
- With `message.syncFirst`, the message triggers go to *Message freshness* first (Postgres: is the newest snapshot older
  than `message.skipSyncMinutes`?). *Sync first?* then starts the fetch at the first panel, or goes to *Message items* at
  once when the data is fresh. After *Collect snapshots* comes *Fetch only?*: a run that a message trigger started goes
  on to *Message items*. A run of the schedule or of the Refresh webhook ends there, on the first output, with the item
  of *Collect snapshots*, so the answer of the Refresh webhook is the same as without the message.
- `n8n.schedule` is a cron expression, or `manual`: then the build removes the schedule trigger *Every hour*.

## Storage

Postgres is the `postgres` service in `docker-compose.yml`, with no published port. n8n uses the credential
`credentials.postgres`. The build puts `db/schema.sql` (`IF NOT EXISTS`) at the start of each query, so the tables
are created on the first run.

| Table | Content |
|---|---|
| `panel_state` | One row per panel (`prs`, `crash`, `incidents`, `play`, `honeycomb`, `sprint`, `pipelines`): the latest snapshot as `jsonb` and `generated_at`. The `crash` snapshot holds the history of the rates (see Crashlytics). |
| `play_release_log` | One row per Google Play release (`package_name`, `track`, `version_code`: the first version code), with `version_name`, `first_seen` and `baseline`. *Store Play* adds the releases of each snapshot the first time it sees them and never changes a row (see Google Play). |
| `play_rollout_log` | The status and rollout percent of each Google Play release over time (`package_name`, `track`, `version_code`, `status`, `rollout_pct`, `since`, `baseline`). *Store Play* adds a row when a release is new or its latest row has another status or percent (see Google Play). |

There is no other history table (the two Play logs are small: one row per release, and per status or percent change).
The Crashlytics API returns a time series, so each run saves it again in the snapshot.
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
- Grafana does not load the dashboard from the file. The service `setup` puts it into Grafana through the HTTP API
  (`scripts/grafana-sync.mjs`): at its start, when the file changes, and when the setup page opens. See *The layout of
  the user* below.
- The Crashlytics thresholds come from `config.json` (`crashlytics.crashFreeMin` and `anrMax`), through the snapshot
  (columns `crash_free_min` and `anr_max` of `grafana_crash_apps`). One threshold is used for the color of the
  numbers, the red line of the graphs and the alerts of the brief. For the Google Play bad-behavior limits, set
  `crashFreeMin` to 98.91 and `anrMax` to 0.47.
- The cards are [Business Text](https://grafana.com/grafana/plugins/marcusolsson-dynamictext-panel/) panels
  (version 6.1.0, installed from its GitHub release, because some networks block the Grafana catalog). The templates,
  CSS and scripts are in `grafana/cards`. Each template becomes one line, because it goes through Markdown.
- The dashboard has the cards of all panels. A panel that is off (not in `page.panels`) has no data, and its cards
  say so. The user can hide such cards.
- The layout: the brief on the left, the cards on the right. There are no detail tables. The screen part is 24 grid
  rows high (`H` in `scripts/grafana.mjs`): the brief, and on the right the range chooser (1), the Crashlytics cards
  (7), pull requests and incidents (5), the Google Play *Release Rollout* card and the Sprint card side by side, half
  each (6), and the Honeycomb cards (5). A card opens its panel view (`viewPanel=panel-<id>`) for more: the PR table
  per repo, the runs of the pipelines or the incident lists.
- The cards have no Grafana title. Each card has its own **title bar** (`ttl-bar` in `cards.css`, the `title` option
  of `card()` in `scripts/grafana.mjs`): the title on the left (16 px, bold) and the links to other tools on the right
  (*Crashlytics ↗*, *DevOps ↗*, *Jira ↗*, *Play Console ↗*). It looks the same on every card. The links are in
  the title bar only, not in the card. The brief and the range chooser have no title bar.
- The brief has **no health banner**. The query still gives the column `verdict` over all brief items, also those cut
  by the limit of 8 (window functions before the `LIMIT`): any `bad` item gives `bad`, else any `warn` item gives
  `warn`, else `good`. Only the Teams morning message uses it ("Overall health").
- The **top line of the brief** (helper `dataTime`) shows the date and the time of the data: the newest save of
  `grafana_updates` (column `upd_ms` of the brief query), for example "data from 16:45 (4 min ago)". When one source
  is more than 10 minutes older (`old_panel`, `old_ms`), the line names it, for example "Google Play from 15:00". The
  empty brief has no query rows, so it shows the date and the clock.
- A **brief item** has the color of its tone on the title. The column `view` of the brief query names the card that
  shows the item: `prs`, `pipelines`, `incidents`, `crash-all` or `crash-release` (`BRIEF_VIEWS` in
  `scripts/grafana.mjs`). A click on the title opens the panel view of that card (helper `briefView`). The build puts a
  map from card keys to panel ids into `brief.hbs` (`__VIEWS__`), only for the cards that are on the board. An item
  without a card opens its `url` from the title. An item with a `url` (Jira, Azure DevOps, Firebase, Google Play,
  Honeycomb) also has a ↗ button that opens it.
- The **icon of a brief item** is a Lucide SVG (ISC license, `grafana/cards/icons/`, with its `LICENSE`). The column
  `ico` of the brief query is the file name without `.svg`. Grafana sanitizes the HTML of a card and removes every
  `<svg>`. So `brief.hbs` has the text icon and the name (`data-ico`), and the afterRender script `brief-icons.js`
  puts in the SVG after the render, as `charts.js` does with the graphs. The build (`briefIcons` in
  `scripts/grafana.mjs`) turns each shape into a `<path d>`, one path for each shape, and puts the map into the script.
  `cards.css` gives the stroke, in the color of the tone. If no file has the name, the card shows the text icon of the column `icon`. The Teams
  message still uses the text icon. To change an icon, put the Lucide file into `grafana/cards/icons/`, change the
  name in the query and delete the old file (a test finds unused files).
- The card graphs are SVG from `charts.js`, because a Grafana graph cannot be inside a card and always zooms. The data
  fills at least 40 % of the height. The red bad-behaviour line shows only when that rule still holds.
- The build buttons (`pr-actions.js`) send the column `action` of `grafana_prs` to the n8n webhook `<path>/action`
  (the hidden variable `action_url`).
- The control bar is hidden. The board refreshes every 5 minutes, and the brief has a *Refresh* button (`refresh.js`).
  It calls the n8n webhook `<path>/refresh` (the variable `action_url`, with `/refresh` in place of `/action`). That
  webhook runs the whole workflow and answers when the run is done, about 20 to 60 seconds. Then the button runs the
  queries of the board again. While it waits, it says "Fetching new data…". If n8n fails or does not answer in 3
  minutes, the board shows the data in the database, and the button says "Refresh failed" (its title says why).
- The **range chooser** (`range.hbs`, `range.js`) is a card above the Crashlytics cards: a segmented control with
  24h, 7d, 30d and 90d. It sets the hidden dashboard variable `range` (`24h`, `7d`, `30d`, `90d`; the default is 7d)
  with `locationService.partial`, so the panels run again without a page reload. A link with `var-range=30d` works too.
  The Crashlytics graphs and the 4 numbers on each card show that range (see below). The Pipelines card and the
  pipeline alerts of the brief use it too.
- The **Google Play** card (*Release Rollout*, the left half of its line; the Sprint card is the right half) is only
  in Grafana (see Google Play below). The brief shows the halted releases, the stalled and
  the other production rollouts. The release log is in the view `grafana_play_log` (no table on the dashboard).

### The layout of the user

The user can change the dashboard in Grafana: **Edit**, then drag a card, drag its corner or remove it, then **Save
dashboard**. A removed card comes back from the versions of the dashboard in Grafana (**Settings → Versions**).

- Grafana keeps the layout in its own database (the volume `grafana_data`). It is not in `config.json`.
- A dashboard that comes from a file (provisioning) is replaced each time the file changes. So the layout would be lost
  with each update of this repo. This is why the service `setup` saves the dashboard through the API instead.
- `mergeDashboard` takes the cards from the generated JSON and their places from the dashboard in Grafana. A card that
  the user removed stays away. A new card goes under the other cards. A layout that the user never changed follows
  the new default layout.
- Each card has a key (`mdk.key` in the JSON, from `card('<key>', …)` in `scripts/grafana.mjs`). The hidden variable
  `mdk_layout` of the saved dashboard holds, for each key, the panel id and the default place at the last save, and a
  hash of the generated JSON. Do not change the key of a card.
- Without a change of the generated JSON, the sync saves nothing. So it does not disturb a user who
  is editing in Grafana.
- The sync logs in as `admin` with `GRAFANA_ADMIN_PASSWORD` from `.env`. If the user changed that password in
  Grafana, the new one must be in `.env`.
- Until the first sync, the start page of Grafana shows the file as it is
  (`GF_DASHBOARDS_DEFAULT_HOME_DASHBOARD_PATH`). After it, the start page is the saved dashboard.
- `grafana/provisioning/dashboards/morning-deck.yml` reads an empty folder. Earlier versions loaded the dashboard from
  the file, and Grafana does not let anybody save such a dashboard. With this provider, Grafana deletes that old
  dashboard at its next start, and the sync creates the new one. `npm run setup` restarts Grafana when it is needed.

## Setup and deploy

- `scripts/setup.mjs` starts the setup. The first steps run in the terminal, and only when they are necessary: n8n, the
  API key and the database. Then it starts the setup page.
- The setup page is `scripts/setup-ui.mjs` and `scripts/setup-ui.html`. It turns panels on and off, sets their
  settings, creates the n8n credentials, deploys, and puts the dashboard into Grafana. Tokens and keys go
  from the form into an n8n credential: they are not saved in a file and are never sent back to the page.
- With Docker, the page is always on: the service `setup` of `docker-compose.yml` runs
  `node scripts/setup-ui.mjs --serve` in a Node container, with this folder mounted. Its address is
  `http://localhost:5680` (`SETUP_PORT`), published on `127.0.0.1` only. The **Setup** button of the brief opens it
  (the hidden variable `setup_url`). `npm run setup` starts the service again, so it runs the current code.
  - The always-on page has no token, because its address is fixed. Each `/api` request must have the header
    `X-Setup-Token`, the `Host` must be this server, and an `Origin` must be this server. A browser does not let
    another web page send such a request. A program on this computer can call the page, as it can call the n8n
    webhooks.
  - In the container, n8n and Grafana have other addresses than in the browser: `N8N_INTERNAL_URL` and
    `GRAFANA_INTERNAL_URL` (set in `docker-compose.yml`).
- Without Docker (an n8n of your own), the page runs in the terminal of `npm run setup`, on a random port. Each
  request then needs the token of that run, which is in the page link.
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

The brief has these items for my PRs (limits are constants at `BRIEF_MAX` in `scripts/grafana.mjs`):

- *Merge conflict: <PR>*: red. The PR is not a draft and has conflicts. The sub text is the repo and the target branch.
- *N pull requests have had no push for 5 days*: amber, severity 3. The PR is not a draft, has no approval and no
  asked changes, and its last push is older than `STALE_DAYS` (5). The sub text names the oldest PR.
- *N drafts older than 14 days*: blue, severity 4. The draft is older than `DRAFT_DAYS` (14). The sub text names the
  oldest draft and its age.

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
It has two more items:

- *New crash in <version>: <title>*: a new issue of the latest release (`grafana_crash_issues`, kind `new`) with at
  least `NEW_CRASH_USERS` (10) users. It is amber, and red from `NEW_CRASH_BAD` (100) users. The version has no hash
  and no build code. The sub text is the app and the number of users.
- *Crash-free users at X%, near Y%*: amber, severity 3. The rate is above `crashFreeMin`, but not more than `CF_NEAR`
  (0.1) points above it, and the app has at least `CF_NEAR_USERS` (1000) users. At or below `crashFreeMin`, the red
  item shows instead.

## Incidents

1. `GET /rest/servicedeskapi/servicedesk/{serviceDesk}/queue/{queueId}` gives the queue's JQL.
2. `GET /rest/api/3/myself` gives your account ID.
3. `POST /rest/api/3/search/jql` with that JQL gives the tickets (at most 100).

The time left is `ongoingCycle.remainingTime` of the SLA field: red when breached, amber under 24 hours, grey when
paused.

The brief shows *N unassigned incidents* as a blue item, severity 3.

The card on the board (`grafana/cards/sla.hbs`, helper `incCard`) has the title bar of every card: "Incidents" on the
left and a "Jira ↗" link to the queue on the right. Under it, the card shows:

- my count, with a bar and a legend by status: in progress (blue), to do (grey, the Jira status category `new`) and
  any other state (amber);
- the time limit rows: how many of my incidents are breached and how many are due in less than 24 hours, each with the
  first key and its time;
- a tile with the unassigned incidents (and how many of them are at the time limit) and the total of all teams in the
  queue.

A click on the card opens the panel view (`incLists`): the queue line and 2 lists, mine and unassigned, with the
status, the priority and the time to resolution. The query starts from `grafana_incident_queue`, so the card shows
the total of all teams also when no incident is mine or unassigned.

## Google Play

The Google Play panel (`panels/googleplay/`, key `googleplay` in `page.panels`) has n8n nodes and Grafana cards. Data
comes from the Google Play Android Developer API with the credential `credentials.googlePlay` (scope
`https://www.googleapis.com/auth/androidpublisher`). Base:
`https://androidpublisher.googleapis.com/androidpublisher/v3/applications/{package}/edits`.

| Node | Request |
|---|---|
| Open Play edit | `POST …/edits` (empty body) gives the edit ID. |
| Get Play tracks | `GET …/edits/{editId}/tracks` gives the tracks and their releases. |
| Close Play edit | `DELETE …/edits/{editId}`, so nothing stays open. Its result is ignored. |

The edit is only read and then deleted; nothing is committed. An app whose edit cannot be opened has `errors` and no
tracks; the other apps still work. The 3 HTTP nodes try again 2 times, 5 seconds apart (`retryOnFail`), because the
API sometimes answers 503 for a short time. *Play snapshot* (`play-snapshot.js`) saves the row `play` of `panel_state`:

```json
{
  "generatedAt": "2026-12-08T09:00:00.000Z",
  "apps": [
    {
      "label": "Android PROD",
      "packageName": "com.example.app",
      "consoleUrl": "https://play.google.com/console/…",
      "tracks": [
        { "track": "production", "releases": [{ "name": "1.2.3", "versionCodes": [123], "status": "inProgress", "rolloutPct": 20 }] }
      ],
      "errors": []
    }
  ],
  "errors": []
}
```

Statuses: `draft`, `inProgress`, `halted`, `completed`. `rolloutPct` is `userFraction` × 100 for `inProgress` and
`halted`, 100 for `completed` and null for `draft`. `consoleUrl` comes from `config.json` (`googleplay.apps[].console`),
because the API does not return the developer ID.

**Release log.** The Play API gives no release date. *Store Play* (`store.sql`, only `$1`) also inserts the releases of
the snapshot into `play_release_log` with `ON CONFLICT DO NOTHING`: a release (package, track, first version code) gets
a row the first time a run sees it, with `first_seen` = the `generatedAt` of that run. Drafts and releases without a
version code are not logged, so a draft that goes out later is logged then. `baseline` is true when the package had no
rows before the insert (its first run): such a release was out before the tracking started, and its date is unknown.
So:

- "Released 2h ago" is the time n8n first saw the release, accurate to the hourly run. It is not the time of the
  release in Play Console.
- A release of the first run says "Tracked since 8 Dec" (the date of the first run), never "Released … ago". The history
  starts at the deploy of this version; nothing older is known. A package whose first runs fail (no tracks) gets its
  baseline at the first run that works.
- A status change (`inProgress` → `completed`) adds no row: `first_seen` stays the first sighting.

**Rollout log.** *Store Play* also inserts into `play_rollout_log` (same statement rules: only `$1`, drafts and
releases without a version code are skipped): a row for a release (package, track, first version code) that has no
row yet, or whose latest row has another `status` or `rollout_pct`. `since` is the `generatedAt` of that run, so it is
the time the release reached its current state (accurate to the hourly run). `baseline` is true when the package had no
rows in this table before the statement: on the first run after the deploy every release is a baseline, and its
`since` only means "tracked since". The same run twice, or a run with nothing changed, adds no row. A release that goes
back to an earlier state (halted, then in progress again) gets a new row.

`googleplay.stalledDays` (default 3, `config.example.json`) goes through *Play config* and *Play snapshot* into the
snapshot as `apps[].stalledDays`.

The view `grafana_play_releases` has one row per release: `app`, `package_name`, `track`, `version_name` (the first
version code when the release has no name), `version_codes`, `status`, `rollout_pct`, `console_url`, `generated_at`,
`version_code` (the first version code), `first_seen` and `baseline` from the release log (empty for a release that is
not logged, such as a draft), and `status_since` and `status_baseline` from the latest row of the rollout log. The view `grafana_play_log` has one row per logged release, newest first: `app` (the label in
the latest snapshot, else the package name), `package_name`, `track`, `version_code`, `version_name`, `first_seen`,
`baseline`. Play errors go into `grafana_errors`, and its update time into `grafana_updates`.

The view `grafana_play_process` has one row per app of the latest snapshot (unknown values are NULL, never invented):

| Column | Meaning |
|---|---|
| `lead_time_last`, `lead_time_median5`, `lead_time_n` | Lead time of a version code: from its first sight on any track to its first sight on `production`, when neither sight is a baseline. `last` = the release that reached production last; the median of the last 5 (`lead_time_n` of them), NULL with fewer than 2. A release first seen on production has a lead time of 0. |
| `last_release_version`, `last_release_at`, `last_release_baseline`, `days_since_release` | The newest stable production release and its first sight on production. With a baseline the days are "at least". |
| `rollout_version`, `rollout_version_code`, `rollout_pct`, `rollout_status`, `rollout_since`, `rollout_days`, `rollout_baseline` | The release in rollout (below) and since when it has its status and percent (rollout log). |
| `stalled`, `stalled_days_limit` | `inProgress` at the same percent for `stalledDays` days or more. A halted rollout is never stalled (it is red anyway); false when there is no rollout. |

The days are whole days up to `now()`. All the views are granted to `grafana_ro`; the tables are not. The history of
both logs starts at the deploy of the version that added them: nothing older is known, so the first numbers are
baselines ("at least") and the lead time needs releases that came out after the deploy.

In Grafana (under Pull requests and Incidents, above the Honeycomb cards):

Production can hold two releases at once, because Google Play rolls a release out in stages:

- the **stable** release: the production release with status `completed` (100% of the users) and the highest version
  code;
- the release **in rollout**: a production release with status `inProgress` or `halted` (for example 20%) that is
  newer (a higher version code) than the stable one. When it reaches 100%, Play marks it `completed` and it becomes the
  stable release. An older `inProgress` or `halted` release, or a newer draft, is not in rollout.

- *Release Rollout – Google Play* (`play-card.hbs`, 9 columns: [6, 13, 9, 6]): the title bar has the Play logo (drawn by `play-logo.js`, because Grafana removes `<svg>` from the card HTML), the title and a
  *Play Console ↗* link (when there is one link). One band per app (the app name only when
  there are more apps; then the bands are compact, and the card scrolls when they do not fit). On the left, the release
  in rollout when there is one, else the stable release. When production has neither (a new app, or only a draft), the
  newest release of any track that is not a draft (then the newest draft), and the caption says where, for example
  "Internal · Released 2h ago". Its version, a pill ("Live • 100% rollout" green for `completed`, "Rolling out • 20%"
  amber for `inProgress`, "Halted • 20%" red for `halted`, "Draft" grey) and a caption ("Released 2h ago", "Tracked
  since 8 Dec" for a baseline, "Not released yet" for a draft). On the right, a stepper of four tracks: Internal
  (`internal`), Closed (`alpha` and every other track, such as custom closed tracks), Open (`beta`, `open`) and
  Production (`production`). Each step shows the newest release of its tracks: a dot (green completed, amber in
  progress, red halted, grey draft, a ring when empty) on a line, and its rollout under it (100%, the fraction, "Draft",
  or "–" when the track has no release). The errors of an app are red lines in its band.
- The helpers `playApps` and `playHead` (`helpers.js`) prepare every text, so the cards never print null, NaN or undefined. The icons are inline SVG. Light and dark use the colour set of `cards.css`.
- The brief: a halted release on any track is red ("Rollout halted: …", with "halted for N days" in the sub text when
  the rollout log knows it: not a baseline and at least one day). A stalled production rollout is amber ("⏳ Rollout
  stalled: <app> <version> at 20%", sub "5 days at 20% · Google Play", "At least …" for a baseline); it replaces the
  "Rolling out" item of the same release. Another rollout under 100 % on the production track is blue, severity 4 ("Rolling out …
  at …%"). It needs no action, so it does not make the verdict amber. Rollouts on other tracks are not in the brief.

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
- The brief has an item for each SLO with a triggered burn alert (red). An SLO that is out of budget (budget left 0 % or
  less) without a burn alert has an amber item, severity 2: "SLO out of budget: <name>".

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
  A pipeline with no finished run in the range (a canceled run counts as a run) has an amber item, severity 2:
  "<pipeline>: no runs".
- **Card**: a ring of the newest 60 runs (one segment per run, newest at the top, then clockwise) with *passed/counted*
  in the center, the failure rate and the last failure (age and failed step). The title bar has the pipeline names and
  a link *DevOps ↗* to the page of each pipeline. The ring fills the space under the title bar and scales with it (a
  CSS size container). A segment has a tooltip with its
  run and opens the run in Azure DevOps. A click on the rest of the card opens the panel view: the pipeline names, the
  chips *All*, *Succeeded* and *Failed* (buttons, handled in `pipeline-filter.js` without a reload) and one line per
  run, newest first: branch, run, last commit, finished, duration, and for a failed run the failed step and the error.

## Sprint

`POST /rest/api/3/search/jql` with `sprint.jql` (at most 100 tickets) gives the tickets of the current sprint. The
snapshot (`panels/sprint/sprint-snapshot.js`) keeps every ticket with its stage, platforms and story points (SP), and
the numbers of each filter (`summary.all`, `android`, `ios`, `bff`, `mine`).

- **Stage** from the status. `sprint.statuses` (`open`, `progress`, `review`, `test`, `done`: lists of status names)
  wins. Otherwise the status category decides (new → open, done → done), then the name (*review*; *test*, *accept*,
  *QA*), and everything else is in progress.
- **Platform** from the component names and the labels (`android`, `ios`, `bff` in the name), or the `Android - ` style
  prefix of the summary. `sprint.platforms` (`android`, `ios`, `bff`: lists of component or label names) adds names. A
  ticket of two platforms counts in both filters, and once in *All*.
- **SP**: *planned* = all SP of the sprint, *done* = SP in done, *in progress* = SP in progress, in review and in test.
  Tickets without SP count as 0 and are counted as *unestimated*.
- The sprint name and end date come from `sprint.sprintField` (the active sprint that most tickets are in).
- **Mine**: the tickets assigned to the owner of the Jira credential, on all platforms. The node *Get sprint user*
  (`GET /rest/api/3/myself`) gives the account ID. When it fails, *Mine* is empty and the card shows the error.
- The Jira credential is the same as for the incidents.
- **Brief**: when the sprint of *All* ends in `SPRINT_END_DAYS` (2) days or less and tickets are not done, the brief has
  a blue item, severity 4: "Sprint ends in N days: X SP not done" (hours when less than 1 day is left). The sub text
  is the sprint name and the number of tickets not done.
- **Grafana**: the views `grafana_sprint` (a row per ticket) and `grafana_sprint_summary` (a row per filter: `all`,
  `android`, `ios`, `bff`, `mine`). The *Sprint* card shows the five stages with tickets and SP, and the SP bar. Its chips (All, Android, iOS, BFF, Mine) set
  the hidden variable `platform` (like the range chooser sets `range`); the table *Sprint tickets* in the collapsed row
  *Sprint details* follows the same chip.

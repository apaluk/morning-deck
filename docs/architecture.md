# Architecture

This page explains why Morning Deck works as it does. The names are in the [glossary](glossary.md). The code shows
the details.

```mermaid
flowchart TB
  subgraph apis["External APIs"]
    ado["Azure DevOps<br/><i>PRs, builds, pipeline runs</i>"]
    fcr["Firebase Crashlytics<br/><i>rates, top issues</i>"]
    jsm["Jira<br/><i>incidents, SLAs, sprint</i>"]
    gp["Google Play Developer API<br/><i>tracks, rollouts</i>"]
    hc["Honeycomb MCP<br/><i>SLOs, queries</i>"]
  end

  subgraph collect["n8n · sync"]
    trig(["Every hour<br/>POST …/refresh"])
    panels["Integrations, one after the other<br/>PRs → Crashlytics → Incidents → Google Play → Honeycomb → Sprint → Pipelines"]
    store["Store nodes"]
    trig --> panels --> store
  end

  subgraph pg["Postgres"]
    state[("panel_state<br/><i>latest snapshot per integration,<br/>with the Crashlytics history</i>")]
    views[["board_* views<br/><i>jsonb to columns</i>"]]
    state --> views
  end

  subgraph serve["n8n · webhook"]
    action["POST …/action<br/>Prepare action → Call DevOps"]
  end

  subgraph brd["Board"]
    init["db-init<br/><i>migrations, views, board_ro</i>"]
    board["board service<br/><i>notification panel, widgets, layout</i>"]
    setup["setup service<br/><i>API: widgets, connections, settings</i>"]
  end

  you(("You"))

  ado & fcr & jsm & gp & hc --> panels
  store -- "save" --> state
  init -. "each start" .-> views
  views -- "SELECT as board_ro" --> board
  board -- ":3000" --> you
  board -. "/api/setup/* + token" .-> setup
  setup -. "config (Postgres), credentials, deploy" .-> panels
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
  class init,board,setup gr
  class you user
  classDef group fill:none,stroke:#9aa0a8,stroke-dasharray:4 3,color:#7a808a
  class apis,collect,pg,serve,brd group
```

Solid lines show the data. Dotted lines show the build buttons, the start of the board and the setup service. Only the hourly sync (or a
POST to `…/refresh`, which the Refresh button of the header sends) calls the APIs. The board reads Postgres. n8n does not serve a page.

## Design choices

**n8n fetches, Postgres stores, the board only reads.** n8n already holds the credentials and handles retries, so
no own code keeps tokens. The board never calls an API. It stays fast, and a broken API cannot break the page.
Postgres keeps the latest snapshot of each integration as `jsonb`.

**Integrations are independent.** Each integration ends with its own Store node. The HTTP and Postgres nodes continue
on errors. A wrong credential then breaks only that integration. The notification panel shows it as "No fresh data".

**One folder for each integration.** An integration has all its parts in `integrations/<name>/`: the n8n nodes
(`workflow.json` and the Code node sources), the Store node SQL (`store.sql`), its views (`view.sql`), its widget kinds
(`card.mjs` and the templates and scripts), its notifications (`brief.mjs`) and its setup (`panel.json`, `setup.mjs`).
The build, the server and `db-init` collect the parts of all folders. Delete the folder, and the integration is gone
from the workflow, the database views, the board and the notifications. The frame stays shared: the notification panel
(the health lines, the sort, the limit of 8), the range chooser, `board/cards/cards.css` and `helpers.js`, the layout,
the migrations (`db/migrations/`) and Board UI. `test/integrations.test.mjs` checks the contract: the views read only the snapshot of their
integration, a widget reads only the views of its integration, and the notifications run as `board_ro`.

**All data has an owner.** The rows of the snapshots and the Play logs have a `user_id` (today the one user is `local`), and the
config, its history, the layout and the workflow id are rows of that user (`scripts/store.mjs`). The database is the truth:
it makes one user's data safe from another's before there is a second user. `config.json` is only a git-ignored copy that
each save writes, so `npm run deploy` and the commit check keep working. The board and the setup service use the role
`board_rw`, which can read and write only these settings, so neither service gets the password of the owner.

**Sign-in is the only way to a board.** In local mode there is no sign-in and the one user is `local`, which is safe only because the board refuses a public address. With sign-in (`AUTH_MODE=oidc`), every `/api/*` route needs a session, the user id of the session reaches the database and the setup service, and the board accepts only the host and the origin of `PUBLIC_URL`. The users are found by the provider and the subject, never by email, because an email can change hands.

**The board reads through views.** The role `board_ro` can read only the `board_*` views, and row security shows each user only the rows of `app.user_id`, which the board sets in every transaction. With no user id a query gets no rows. The views turn the
snapshots into columns. When a snapshot changes its shape, change the view, not the widget. `db-init` runs at each
start (the migrations, `db/board.sql`, the `view.sql` of each integration, then `db/board-end.sql`), so the schema and
the views are always current. The migrations (`db/migrations/`) run once each, not in each Store query, so a change of a table
costs nothing at each sync. `board_errors` and `board_updates` are made of the views `board_errors_<name>` and
`board_updates_<name>` of each integration.

**Only `$1` and `$2` in SQL.** The Store nodes send the snapshot as `$1` and the owner of the rows (the user id) as `$2`. The SQL text never contains data, so
data cannot change the query. The board does the same: it replaces `${range}` and `${platform}` only with values
from a fixed list.

**Each widget query runs alone.** A broken query breaks only its widget. The page shows an error in that widget and
draws the others. Each widget also loads in its own request, so a slow query delays only its widget.

**JIT is off in the database.** The queries are long but the data is small, so the JIT compile takes much longer than
the query itself.

**SVG is drawn by scripts.** The sanitizer of the old Grafana board removed every `<svg>` from a template. The
board keeps the rule: templates and helpers print no `<svg>`. Scripts draw the graphs and icons after the render.
A test checks this.

**Widgets share Board UI.** `board/ui/` holds the colors, the type scale and the components that two or more widgets
need: `ui.css` has the styles, `ui.js` has the Handlebars helpers. A widget template uses the classes that start with
`ui-` and keeps only its own rules in `board/cards/cards.css`. The page loads `ui.js` before the helpers of the widgets.
The catalogue is [docs/ui.md](ui.md).

**The server saves the layout.** The layout is a row in Postgres, not in the browser. It survives an update and works
from each browser. The server accepts a write only from the page of the board.
The rules of the merge: a widget that you removed stays away, a new widget goes to the bottom, and a layout that you
never changed follows the new default places. Each widget has a key that never changes, because the layout uses it.

**A tab is a view on the same sync.** A widget has a `tab`, and the board builds one notification panel and one layout for each tab.
n8n still fetches the union of all widgets of all tabs, and the morning message lists all tabs together: the tabs are about how you
look at the data, not about what is fetched, so the workflow does not know them and a new, renamed or moved tab needs no deploy.

**The detail view is a URL.** `?viewPanel=` shows one widget on the whole board. It has the "← Back to the board" link
first. A test checks that.

**An integration turns off cleanly.** An integration that is not in `page.panels` has no nodes in the workflow and no
widgets. The board reads the config again when its version in Postgres changes.

**One threshold for one fact.** The Crashlytics limits (`crashFreeMin`, `anrMax`) color the numbers, draw the red line
of the graphs and make the notifications. The values of the Google Play limits for bad behavior are 98.91 and 0.47.

**The morning message uses the same list.** It runs the SQL of the notification panel, so the message and the board
agree. It sends nothing on the dates of `message.skipDates` or when no notification is red or amber. The message runs
as a second small chain in the same workflow. With `message.syncFirst` it starts a sync first, unless the data is
fresh.

**A widget is a view on a shared sync.** A widget is `{ id, kind, title, settings }` in the config → `page.widgets`.
Its settings hold the selection (the repos, queues or apps that it shows), the settings of the kind (for example the
Crashlytics scope: all versions or the latest release) and its own alert limits. You can add many widgets of one kind.
The integration section of `config.json` (for example `pipelines`) holds the shared fields (the site, your login) and the
union of the selections of all its widgets. n8n fetches each thing one time. `page.panels` is made from the widgets: an
integration is on when a widget uses it. The widget SQL gets its settings as the query parameter `$1` (`jsonb`), so a widget
filters the shared data by its own selection. A `config.json` from before the widgets (`page.panels`, no `page.widgets`) is
migrated when it is read: one widget for each card that was on, with the old limits copied into it. The old layout keys are
the widget ids, so the places that you saved stay. Code: `scripts/widgets.mjs`.

**Limits are per widget.** The notification panel checks each widget with its own limits. A thing that two widgets show gives
one notification, with the worst severity. The morning message runs the same SQL. The build gives it the widget list as the
query parameter.

**The setup service is an API only.** There is no setup page: the board is the user interface (edit mode, the Setup panel and
Board settings). The service `setup` has no published port. Only the board server calls it, through `/api/setup/*`, and adds
the token `SETUP_TOKEN` of `.env`. The service also checks the `Host` and the `Origin`. The board server accepts a change only
from its own page (the `Origin` and a JSON body). Without Docker, `npm run board` starts the service in the same process. A
save writes the config and deploys the workflow only when the build changes: a change of limits or titles needs no deploy.
An n8n node has one fixed credential and a Code node cannot call an API with one, so for an integration with one connection for each owner the build copies the API node for each connection (Switch, copies, Merge).

Tokens go from the Setup panel into n8n credentials. They are never saved in a file and never sent back.

**The live preview.** The Setup panel sends the unsaved settings to `POST /api/preview`. The board server runs the same query
as the card, read only, and the page draws the widget with the rows. The widget is marked PREVIEW or EDITING.

## Notifications

A notification has a severity. The notification panel shows the most urgent first, at most 8. The column `verdict`
(the worst severity of all notifications, also those cut by the limit) is used only by the morning message.
A click on a notification opens the detail view of the widget that shows it. The top line shows when the data is from.
It names a source that is more than 10 minutes older than the rest.

## Pull requests

- **Mine**: created by you, newest push first. **To review**: the PRs of other people where you are a reviewer and
  did not approve.
- **Ready to merge**: mine, not a draft, at least 2 approvals, build not failing.
- **Expired build**: the build policy says expired or not current, or the build ran before the last push. The
  Rebuild button handles it.
- Comment threads of the system do not count. Active and pending threads count as open.

Notifications: a merge conflict on a PR that is not a draft (red); PRs with no push for 5 days, no approval and no
asked changes (amber); drafts older than 14 days (blue).

## Crashlytics

- A crash is a fatal crash. The report without the filter would count non-fatal errors and ANRs as crashes, so the
  workflow always filters. The ANR rate is the users with an ANR divided by all users.
- **The history sits in the snapshot.** The API returns a time series, so each sync saves it again (hourly points for
  7 days and daily points for 90 days, the limit of the API). No history table is needed.
- **A time range shows a series.** 24 hours and 7 days use hourly points. 30 and 90 days use daily points.
  A release younger than 7 days has few daily points, so its long ranges use the hourly points.
- **The numbers are totals of the range.** Users are distinct users, not a sum of points, because one person is in
  many points. The 24 hour and 30 day totals have their own requests.
- The API adds a summary of the whole interval to a series. The snapshot skips it, so it is not a point.

Notifications: a new crash of the latest release with at least 10 users (amber, red from 100); crash-free users
slightly above the limit with at least 1000 users (amber). At or below the limit, the red notification shows instead.
The notifications use the window `days` of `config.json`, not the time range.

## Incidents

The time left comes from the SLA field. An incident is breached (red), due soon (amber, under 24 hours) or paused
(grey). The widget counts your incidents and the unassigned incidents. It shows the total of the queue, also when
none is yours.

Notifications: a breached incident (red); an incident due soon (amber); unassigned incidents (blue).

## Google Play

- **Why logs exist.** The API gives no release date and no rollout history. A run saves each new release in
  `play_release_log` and each change of status or percent in `play_rollout_log`. Rows never change, so the first sight
  is kept. "Released 2h ago" means "first seen by the sync", accurate to the sync interval.
- **What baseline means.** The first run of a package sees releases that were out before the tracking started. Their
  date is unknown. They are baselines, and the board says "Tracked since <date>". Lead times and "days since
  release" need releases that came after the start. Until then the numbers say "at least".
- **Read only.** The workflow opens an edit, reads the tracks and deletes the edit. It changes nothing. The nodes retry,
  because the API sometimes answers 503.
- **Stable release and release in rollout.** Production can hold both at once. A release in rollout must have a higher
  version code than the stable release. An older release that is `inProgress` or `halted`, or a newer draft, is
  not in rollout.
- **Stalled.** A production rollout at the same percent for `googleplay.stalledDays` days. A halted rollout is
  never stalled, because it is red already.
- The link to Play Console comes from `config.json`, because the API does not return the developer ID.

Notifications: a halted release on any track (red); a stalled production rollout (amber); another production rollout
below 100 percent (blue, it does not make the verdict amber).

## Honeycomb

The workflow calls the Honeycomb MCP server with fixed tool calls. No model is used. The reason is the key. A
Management API key with the scopes **Model Context Protocol** read and **Environments** read cannot change anything.
The REST API needs a key with **Manage SLOs**, which can change SLOs.

- The tool answers in Markdown for a model. The snapshot reads its tables. The format is not a fixed contract, so a
  missing table gives an error for that part only.
- SLO order: triggered burn alerts first, then the least error budget.
- An SLO is over budget when the budget left is under 0 and no alert is triggered.
- Counts are estimates when the dataset is sampled.

Notifications: an SLO with a triggered burn alert (red); an SLO out of budget without an alert (amber).

## Pipelines

- **Result.** Succeeded and partially succeeded count as succeeded. Canceled runs are listed but are not in the rate.
- **Failure rate** = failed ÷ (succeeded + failed) over the time range. It is amber from `failWarn` and red from
  `failBad`. Both are fractions.
- The snapshot keeps 90 days, the longest time range. The commit and the failed step are fetched only for the newest
  runs, to keep the number of requests small.

Notifications: a pipeline with a failure rate from `failWarn` (amber) or `failBad` (red), the worse one first; a
pipeline with no run in the range (amber).

## Sprint

- **Stage** comes from `sprint.statuses` first, then from the status category, then from the name. Everything else is
  in progress.
- **Platform** comes from the components, the labels or the prefix of the summary. A ticket of two platforms counts in
  both filters and once in All.
- **Story points.** Planned is all points. Done is the points in done. In progress adds review and test. A ticket
  without points counts as 0 and is "unestimated".
- **Mine** uses the account of the Jira credential on all platforms.

Notification: the sprint ends in 2 days or less and tickets are not done (blue).

## Setup and deploy

`npm run setup` runs the first steps in the terminal, only when they are necessary (n8n, its API key, the database). Then it
opens the board. You add the widgets there: the setup service creates the n8n credentials, saves the config and deploys. `npm run deploy` builds the workflow and
replaces the nodes of the workflow in `N8N_WORKFLOW_ID`. Changes made in the n8n editor are lost, so copy them into
the repo first.

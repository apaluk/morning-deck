# Architecture

## Workflow

```
Every hour ──────┐
POST …/refresh ──┴► PRs: Config ► List active PRs ► Flatten PRs ► Get threads ► Count comments
                      ► Get iterations ► Last push ► Get builds ► Get policies ► Build status
                      ► Has failed build? ─yes► Get timeline ► Failed step ─┐
                                          └no──────────────────────────────┴► All PRs ► Save snapshot ► Store PRs
                 ► Crashlytics: Crashlytics config ► Get Crashlytics report ► Latest release issues
                      ► Get latest issues ► Crashlytics snapshot ► Store Crashlytics
                 ► Incidents: Get incident queue ► Get Jira user ► Search incidents ► Incidents snapshot ► Store incidents
                 ► Load snapshots ► Collect snapshots (the answer of the refresh webhook)

GET  /webhook/<path>         ► Load page data ► Render page ► Respond with HTML
POST /webhook/<path>/action  ► Prepare action ► Call DevOps
```

- Each panel is described in `panels/<name>/panel.json`: its nodes, its first and last node and its credentials.
  `scripts/build.mjs` keeps only the panels in `page.panels` and connects them one after the other, in that order.
- The panels run one after the other, but they do not depend on each other. Each panel ends with a *Store* node
  (a Postgres node) that saves the panel data. After the last panel, *Load snapshots* reads all rows and
  *Collect snapshots* (`page/collect.js`) builds the answer of the refresh webhook. For the page, *Load page data*
  reads the same rows and *Render page* puts them into the page. Static data is not used.
- The HTTP nodes continue on errors. A broken credential shows as an error on that card only, and the next panels
  still run.
- A broken database does not stop the run. The Postgres nodes continue on errors. If the load fails, the page gets no
  data and fetches it by itself.
- Manual test runs in the n8n editor also write to the database, because the *Store* nodes are normal nodes.

## Storage

Postgres runs as the `postgres` service in `docker-compose.yml`. n8n connects with the credential
`credentials.postgres`, to host `postgres` on the Docker network. The container has no published port.

`db/schema.sql` has the tables. The build puts it at the start of each query, and each statement uses
`IF NOT EXISTS`. So the tables are created on the first run, with no init step.

| Table | Content |
|---|---|
| `panel_state` | One row per panel (`prs`, `crash`, `incidents`): the snapshot as `jsonb` and `generated_at`. Each run replaces the row, so only the latest value stays. The page reads this table. |
| `crash_metrics` | The history of the Crashlytics rates: crash-free users and sessions, crash rate, ANR rate, users, sessions, and the rates of the latest release. One row per app on each run. |

The *Store Crashlytics* query inserts one row per app into `crash_metrics`. Then it deletes all rows of each app except
the newest 30 (`row_number() OVER (PARTITION BY app_id ORDER BY recorded_at DESC, id DESC)`).

The *Store* nodes send the snapshot as one parameter (`$1`, with `queryReplacement` set to
`={{ [JSON.stringify($json)] }}`). The SQL text never contains data.

## Setup and deploy

- `scripts/setup.mjs` is the setup wizard. It uses the n8n public API (`/api/v1`) to list and create credentials and
  to create or update the workflow. Each panel adds its own questions in `panels/<name>/setup.mjs`.
- `scripts/deploy.mjs` builds the workflow and writes it into the workflow in `N8N_WORKFLOW_ID`, then publishes it.
- `scripts/n8n.mjs` has the API client and the `.env` helpers that both scripts use.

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

Data comes from the Crashlytics Reports API: `GET https://firebasecrashlytics.googleapis.com/v1alpha/projects/{number}/apps/{appId}/reports/{report}`.

| Report | Use |
|---|---|
| `appSummary`, filter FATAL | Crash-free users and sessions. Without the filter, non-fatals and ANRs count as crashes. |
| `appSummary`, filter ANR | Users with an ANR ÷ all users = ANR rate. |
| `releaseVersions`, filter FATAL / ANR | Newest version first. Gives the latest release and its rates. |
| `topIssues`, filter FATAL + latest version | Top 3 crashes. |
| `topIssues`, filter FATAL + SIGNAL_FRESH + latest version | New crashes. |

Colours: crash-free above `crashFreeMin` is green, otherwise red. ANR above `anrMax` is red, otherwise green.

## Incidents

1. `GET /rest/servicedeskapi/servicedesk/{serviceDesk}/queue/{queueId}` gives the queue's JQL.
2. `GET /rest/api/3/myself` gives your account ID.
3. `POST /rest/api/3/search/jql` with that JQL gives the tickets (at most 100).

Time to resolution is `ongoingCycle.remainingTime` of the SLA field. It is red when breached, amber under 24 hours, and
grey when paused. The *in progress* chip takes the worst colour of your tickets in status "In Progress".

## Page

The page is plain HTML, CSS and JavaScript. It has no build step and no framework.

- `page/core.js` holds the data, helpers, refresh, collapsing and the panel registry. Each `panels/<name>/panel.js`
  calls `registerPanel({ id, render })`.
- Open cards are kept in the URL hash (`#prs,crash`), because n8n serves the page in a sandbox without
  `localStorage`.
- The page calls the refresh and action webhooks with "simple" requests (no JSON body), so the browser does not
  send a CORS preflight.

# Google Play panel (Grafana) — design

Status: draft for review. Date: 2026-12-08.

## Goal

Show the release and rollout state of the Android apps in Google Play, next to the Crashlytics, pull request and
incident cards. The question it answers: *which versions are published on which track, how far has the rollout gone,
and is a release halted or stuck?*

The display is **Grafana only**. n8n collects the data (it holds the credentials and the schedule) and saves it in
Postgres. There is no card on the n8n page.

## Scope

In v1:

- Tracks (internal, closed, open, production, and other named tracks) of each configured app.
- For each release: version name, version codes, status (`draft`, `inProgress`, `halted`, `completed`) and the rollout
  percent.
- A Grafana card, brief alerts for halted and ongoing rollouts, and a link to the Play Console.
- Setup wizard questions, demo data, tests.

Out of v1 (listed so they are a decision, not an omission):

- A history of releases or rollout percent. The Play API returns only the current releases of a track. A history
  needs our own table. Add it later if the team wants graphs over time.
- Correlating a release with an Azure DevOps build and commit. It needs a rule that ties `versionCode` to a build
  number.
- Android Vitals rates, Teams alerts, AI summaries (other sections of the Innovation Day page).
- A card on the n8n page.

## Data collection (n8n)

New panel `panels/googleplay/` with `panel.json` (`cardId` is not needed because there is no page card; the panel
is listed in `page.panels` as `googleplay`, and `build.mjs` keeps or removes its nodes like the other panels).

`scripts/build.mjs` (lines 39-41) reads `panel.css`, `card.html` and `panel.js` of every panel in `page.panels`. A
panel with no page files would break the build, so the build must skip a missing file and a panel with no `cardId`
(a Grafana-only panel). Add a test for it, and keep the other panels unchanged. The page template and `collect.js` do
not mention `googleplay`.

Per app in `googleplay.apps`:

1. `Play config` (Code): one item per app, with `packageName`, `label`, `console`.
2. `Open Play edit`: `POST https://androidpublisher.googleapis.com/androidpublisher/v3/applications/{package}/edits`
   with an empty body.
3. `Get Play tracks`: `GET …/edits/{editId}/tracks`.
4. `Close Play edit`: `DELETE …/edits/{editId}`, so nothing stays open. Its result is ignored.
5. `Play snapshot` (Code): builds one item `play` (below). It does not save anything.
6. `Store Play`: copy of `panels/incidents/store.sql` with the panel name `play`.

All HTTP nodes continue on error. Errors go into `apps[].errors` and the card of that app shows them. An app whose
edit cannot be opened has no tracks, and the other apps still work.

Credential: type Google Service Account API (`googleApi`) with scope
`https://www.googleapis.com/auth/androidpublisher`, set up in the n8n UI or by the wizard. It is not the Crashlytics
credential: that one has a different scope and key. Config key: `credentials.googlePlay`.

Open question to check against the real API on the first call: whether a view-only Play Console permission is enough
to open an edit and read tracks. If it is not, the user must grant the next lowest permission, and
`docs/setup.md` must say which.

### Snapshot shape

```json
{
  "generatedAt": "2026-12-08T09:00:00.000Z",
  "apps": [
    {
      "label": "Android PROD",
      "packageName": "com.example.app",
      "consoleUrl": "https://play.google.com/console/…",
      "tracks": [
        {
          "track": "production",
          "releases": [
            { "name": "1.2.3", "versionCodes": [123], "status": "inProgress", "rolloutPct": 20 }
          ]
        }
      ],
      "errors": []
    }
  ],
  "errors": []
}
```

`rolloutPct` is `userFraction × 100` for `inProgress` and `halted` releases, 100 for `completed`, and null for
`draft`. Version codes keep the order of the API. The `console` link comes from `config.json` (the API does not return
the developer ID); when it is missing, the card has no link.

## Postgres and Grafana

- No new table. The snapshot is the row `play` in `panel_state`.
- `db/grafana.sql`: new view `grafana_play_releases`, one row per release:
  `app, package_name, track, version_name, version_codes, status, rollout_pct, console_url, generated_at`.
  Add it to the `DROP VIEW` and `GRANT SELECT` lines. Add Play errors to `grafana_errors` and `Google Play` to
  `grafana_updates`.
- `scripts/grafana.mjs` and `grafana/cards/`: a Business Text card `play-card.hbs` (with styles in `cards.css`):
  one section per app, one row per track: **track | version (code) | status badge | rollout bar with %**.
  Colours: `halted` red, `inProgress` amber, `completed` green, `draft` grey. The `play` card sits with the other
  cards on the right; `npm run grafana` regenerates `grafana/dashboards/morning-deck.json`.
- Brief items (left column): a halted release is severity 1 (red): "Rollout halted: <app> <track> <version>". A
  rollout under 100% on the production track is severity 2 (amber): "Rolling out <version> at <pct>%". The brief keeps
  its maximum of 8 items.
- An app with errors shows them in the card and in the existing "No fresh data" brief item.

The Grafana role stays read-only and reads only the view.

## Setup (`panels/googleplay/setup.mjs`)

- `ctx.credential({ type: 'googleApi', … })`: the user selects an existing credential or gives the path of the key
  file. The key goes into the n8n credential and is never written to a file, as in the Crashlytics wizard.
- Asks for the package name and the label of each app, and the optional console URL.
- With a new key, makes one test call (open an edit, then delete it) for each package, and says clearly if access
  is missing or has not spread yet. A failed test does not block the setup.
- Writes `googleplay.apps` to `config.json`. Adds placeholders to `config.example.json` and
  `docs/setup.md`.

## Tests

- `test/googleplay.test.mjs` with the harness (`runAll`/`runEach`): snapshot for each status, a failed HTTP node,
  an app with no tracks, `userFraction` to percent.
- Demo data (made up, with `com.example.app`) in `test/fixtures/demo-data.json`.
- The existing Grafana test checks that the dashboard JSON is up to date and that every query runs as `grafana_ro`
  against the demo data. The new view and card must pass it.
- `npm test` passes, and `npm run grafana` leaves no diff.

## Known test failures

Two tests already fail on Windows (`render page…` and the dashboard-up-to-date check), probably because of line
endings (`core.autocrlf`). They exist before this work. The implementation must not hide them, and must check the
dashboard test result on a clean build.

## Risks

- Access: the service account must be invited in the Play Console, and the invite can take hours to work. Without
  it, only demo data can be tested.
- API shape: the field names above come from the Play Developer API v3 docs, and have not been called yet. The first
  real call may need small changes in `Play snapshot`.
- Rate limits: one edit and two calls per app and hour are far below the quota.

## Addendum 2026-12-08: redesign to match the Innovation Day mock-up, with a release log

Decision (user): restyle the Google Play card like the mock-up and add what the mock-up needs. This reverses two v1
exclusions: a small release log is now in scope.

- **Release log.** The Play API gives no release date. A new table `play_release_log(package_name, track,
  version_code, version_name, first_seen, baseline)` in `db/schema.sql` (primary key package, track, version code)
  records when a release was first seen. `panels/googleplay/store.sql` inserts the releases of the snapshot with
  `ON CONFLICT DO NOTHING`, using only `$1`. `baseline` is true when the package had no rows yet (first run): such a
  release has no known date and shows "Tracked since <date>", never "Released <time> ago". A release first seen later
  is `baseline = false` and shows "Released 2h ago" (accurate to the hourly run).
- **Views.** `grafana_play_releases` gets `first_seen` and `baseline` (joined on package, track, first version
  code). New view `grafana_play_log` (one row per logged release, newest first). Both are granted to `grafana_ro`.
- **Cards** (right column, under Pull requests and Incidents, still inside the 5 free rows):
  - *Release Rollout · Google Play*: per app, a big version (the newest production release), a pill ("Live • 100%
    rollout" green, "Rolling out • 20%" amber, "Halted • 20%" red), a caption ("Released 2h ago" or "Tracked since
    8 Dec"), a "View in Play Console" link, and a stepper of four tracks: Internal, Closed (alpha and other closed
    tracks), Open (beta), Production. Each track is a dot on a line (green completed, amber in progress, red halted,
    grey empty) with the rollout percent under it ("–" when the track has no release). Errors stay as red lines.
  - *Latest Release* tile: rocket icon, "2.8.1 (100%)" (the newest **stable** production release: status completed,
    highest version code; else the newest release of any track), the same time caption, link to the Play Console.
    The *Release Rollout* card shows the release **in rollout** (inProgress or halted, newer than the stable one)
    when there is one, else the stable one. (Revised 2026-12-08: the tile was removed once, then restored with this
    meaning, because a staged rollout keeps the stable and the new release on the production track together.)
  - A collapsed detail row "Google Play details" with a table of the release log (app, track, version, first seen).
- Still out of scope: the Azure DevOps correlation and Teams alerts. Brief items stay as they are.

## Addendum 2026-12-08 (2): Cycle 1 — release-process metrics and health banner

Decision (user): no Crashlytics duplicates (no crash/ANR graphs from Play Vitals). Cycle 1 adds Play-only numbers from
our own release log, and a verdict on the brief. No new Google API.

- **Rollout log.** New table `play_rollout_log(package_name, track, version_code, status, rollout_pct, since,
  baseline)` in `db/schema.sql`. `panels/googleplay/store.sql` adds a row for a release when it has no row yet, or when
  its latest row has another status or rollout percent (`since` = the time of this run; only `$1`, schema placeholder
  first, like the release log). `baseline` is true when the package had no rows in this table before the statement:
  `since` is then only "tracked since", not a real change time.
- **Config.** `googleplay.stalledDays` (default 3) in `config.example.json`; `play-snapshot.js` passes it per app into
  the snapshot as `stalledDays` (like Crashlytics passes its thresholds). Wizard keeps it (`...previous`).
- **Views** (granted to `grafana_ro`, added to DROP VIEW):
  - `grafana_play_process`, one row per app:
    - `lead_time_last` and `lead_time_median5`: for a version code, the time from its first sight on any track to its
      first sight on `production` (both non-baseline); last = the newest such release; median of the last 5.
    - `last_release_at`, `last_release_baseline`, `days_since_release`: the first sight of the newest stable
      (completed) production release. When baseline, the card says "at least N days (tracked since …)".
    - `rollout_version`, `rollout_pct`, `rollout_status` (inProgress or halted release newer than the stable one),
      `rollout_since`, `rollout_days`, `rollout_baseline`, `stalled` (inProgress, `rollout_days >= stalledDays`),
      `stalled_days_limit`.
  - Missing data gives NULL, never invented numbers. Single releases give no median ("–").
- **Release process strip.** A card "Release process" at `[L, 19, 24 - L, 3]` under the rollout card and the tile;
  the screen part height `H` grows from 19 to 22 (the brief grows with it). Three cells: *Lead time* (last release,
  and "median of 5"), *Since last production release* (days), *Rollout* ("2.9.0 at 20% for 4 d", amber when stalled,
  red when halted, "No rollout in progress" grey). Same look and theme handling as the Play cards.
- **Brief.** New item: stalled rollout, sev 2, icon `⏳`, tone `warn`, "Rollout stalled: <app> <version> at 20%",
  sub "<n> days at 20% · Google Play", url console link. Halted items get "for N days" in the sub text when known.
- **Health banner.** The top of the brief shows a verdict, computed from ALL brief items before the 8-item limit:
  any `bad` tone -> red "Needs attention"; else any `warn` -> amber "Watch"; else green "Healthy". `good` and `info`
  items do not count. A reason line names the most urgent item ("All key metrics are within expected range" when
  green). Big icon (check / alert), same card style as the mock-up. The empty brief shows "Healthy".
- **Docs:** architecture.md (table, views, strip, banner rules), setup.md (history starts at deploy; run `docker
  compose run --rm grafana-init`).
- **Out of scope:** Reviews and ratings (Cycle 2), Vitals (dropped), Teams alerts.

# Plan: Morning Deck for many users, on the web and on mobile

Created: 2026-12-20. Status: Phase 0 spikes are done (except 0.3 iOS), Phase 1 is built (pull request 36), Phase 2 is built (pull request 37; 2.5 moved to Phase 6). The own sync worker of Phase 3 is built (3.1 to 3.6, pull request 41), and n8n is removed (3.7, pull request 42).

**How to keep this plan current.** Do one step (or one phase) at a time, in its own branch and pull request. When a
step is done, change its `[ ]` to `[x]` and add the pull request after it, for example `— done in #41`. When a step
changes the plan (a spike says "no", a decision changes), update the affected steps in the same pull request. Delete
text that is no longer true: this file says what is still to do, not the history.

## 1. The goal

1. A user signs in with SSO and sees only their own board and data.
2. Each user has their own widgets, tabs, layout, connections (tokens), schedule and morning message.
3. The app runs on an online host.
4. A thin iOS and Android app shows the same web UI.
5. Local development needs no sign-in. `npm test`, the commit check and the live check need no SSO, secret or network.

## 2. What blocks many users today

| # | Problem | Step |
|---|---------|------|
| A | `config.json` (a file) holds the widgets, tabs, settings and credential names of the one user. | 1.3, 1.4 |
| B | The layout is one file, `/data/layout.json`. | 1.3 |
| C | `panel_state` has the key `panel`, and the Play logs have no owner: a second user overwrites the data. | 1.2 |
| D | The `board_*` views read all rows of `panel_state`. | 1.5 |
| E | n8n runs one sync and one schedule, for one user. Fixed in 3.4. | 3.4 |
| F | The sync and the message freshness must read only the rows of one user. Fixed in 3.3. | 3.3 |
| G | The morning message ran the brief SQL as the table owner, so row security did not apply. Fixed in 3.3. | 3.3 |
| H | The browser called the n8n webhooks `refresh` and `action` directly, with no login. Fixed in 3.6. | 3.6 |
| I | The Setup panel accepted the credential of any user. Fixed in 3.6. | 3.6 |
| J | The board accepts only `Host: localhost` and `http`. | 2.4 |
| K | The server fetches URLs that the user types (Jira, GitHub, Honeycomb, Teams): server-side request forgery (SSRF). | 4.1 |
| L | Any cron is accepted, and Refresh has no limit. | 4.2 |
| M | `db/schema.sql` ran in each n8n Store query (`__SCHEMA__`), so a migration would run hourly for each user. Fixed in 1.1. | 1.1 |
| N | The key of the saved tokens (`CREDENTIAL_KEY`) has no backup. | 4.4 |
| O | The schedules used the time zone of the n8n container. Fixed in 3.4. | 3.4, 3.6 |
| P | `check-staged.mjs` reads `config.json`. `redeploy.mjs` copies it from the main checkout. | 1.4 |
| Q | A change of an integration must reach the sync of every user. Fixed in 3.4: one worker runs the same code for all users. | 3.4 |

## 3. Decisions (2026-12-20)

| # | Decision |
|---|----------|
| D1 | An own sync worker behind `scripts/engine.mjs`. |
| D2 | Sign-up with an allow list (`ALLOWED_EMAILS`, `ALLOWED_DOMAINS`). You are the admin. |
| D3 | Sign-in with Microsoft and Google (OIDC, library `openid-client`). |
| D4 | Private mobile distribution: TestFlight and Android internal testing. |
| D5 | Free host: an Oracle Cloud Always Free Arm VM with Docker Compose and Caddy. A free DuckDNS name until you buy a domain. |
| D6 | Pull-based deploy: the server gets the code from GitHub when you run one command. GitHub holds no server secret. |

**Oracle free VM (D5).** Check these on the live Oracle pages before Phase 5:

1. Oracle can take back an idle Always Free VM (CPU under 20% for 7 days,
   [Always Free resources](https://docs.oracle.com/iaas/Content/FreeTier/resourceref.htm)). Upgrade the account to
   Pay As You Go: the free resources stay free. Set a budget alert.
2. The free Arm limit may now be 2 CPUs and 12 GB
   ([InfoQ](https://infoq.com/news/2026/07/oracle-cloud-free-tier-limits/)). That is enough.
3. Buy the domain before Phase 6: app links in a released mobile app are hard to change.

## 4. Design rules

1. **One code path.** Local and hosted run the same code. Only settings differ.
2. **Local mode.** `AUTH_MODE=local` signs in each request as the user `local`. The server refuses to start in local
   mode when `PUBLIC_URL` is not `localhost` or `127.0.0.1`. The host uses `AUTH_MODE=oidc`.
3. **Fail closed.** With no user id set, row security returns no rows.
4. **Tokens are encrypted in Postgres** (`user_credential`). The key `CREDENTIAL_KEY` is only in the `sync` service.
   Never in a file, a log or the browser.
5. **The browser talks only to the board server.** The sync service and the setup service have no public port.
6. **Each phase ends green:** `npm test`, `npm run redeploy`, the live check and the checks of the phase. The local
   stack works after each phase.
7. **Tests inject a fake user and a fake engine.** No SSO, domain or secret in tests.

## 5. The phases

### Phase 0 — Spikes (throwaway, in a scratch folder)

- [x] **0.1 Row security on the real views.** In the demo database of the tests: add `user_id`, row-level security (RLS)
  on `panel_state`, `security_invoker` on all `board_*` views, demo data for 2 users. Run every widget query and the
  brief as `board_ro` after `set_config('app.user_id', …, true)` in a transaction.
  **Check:** user 1 gets the same rows as today, user 2 gets none of them. Query times stay about the same.
  **Result: yes** (spike, no pull request). All 13 cards of user 1 equal today's rows; user 2 sees only the constant
  cards; the total query time is about the same. Notes for step 1.5: `board_ro` needs `SELECT` on `panel_state` and the
  Play logs again (`board-end.sql` revokes it today), because a `security_invoker` view checks the rights of the caller.
  With no user id, the card `brief` shows its "No data yet" row and `gh-prs` shows an empty row made from the settings:
  no data of another user.
- [x] **0.2 Two n8n workflows from one template,** with other webhook paths, webhook ids made from the user id, and
  `settings.timezone`. **Check:** both publish, both refresh webhooks answer, each schedule uses its own time zone.
  **Result: yes** (spike, no pull request). `buildWorkflow` with another `webhookPath`, `workflowName` and `schedule`,
  plus a new `webhookId` on each webhook node and `settings.timezone`, gave 2 workflows that both publish with
  `deployWorkflow`. Both refresh webhooks are registered (they ran and failed only on the missing integration tokens).
  A cron at the same moment in 2 zones (Auckland and Los Angeles) started both workflows in the same second: each
  schedule uses the zone of its own workflow, not the zone of the n8n container.
- [ ] **0.3 Mobile sign-in.** An empty Capacitor app opens Google sign-in in the system browser and comes back through an
  app link with a session. Google blocks sign-in in an embedded web view, so step 2.5 depends on this.
  **Check:** works on the iOS simulator and an Android emulator.
  **Result, Android half (spike, no pull request):** works with a fake identity provider and a custom URL scheme
  (`morningdeck://auth?code=…`) on an Android 17 emulator: the Browser plugin opens the system browser (a Custom Tab),
  the redirect starts the app, the app opens `/auth/exchange?code=…` in its web view, and the `HttpOnly` cookie is set.
  A code works once, and an expired code is refused. Notes for step 2.5 and 6.2:
  - The app needs `ACCESS_LOCAL_NETWORK` in the manifest to reach a local development server. Without it the web view
    times out on `10.0.2.2` while the system browser works. A real host on the internet does not need it.
  - The web view saves a new cookie to disk only after a delay (the cookie was lost when the app was killed within
    10 seconds, and was kept after 50 seconds). The shell must call `CookieManager.flush()` after the exchange.
  - Still open: real Google sign-in, real app links on a public domain (`assetlinks.json`), and the whole iOS half
    (needs full Xcode).
- [x] **0.4 Arm.** Build and start the full stack with `--platform linux/arm64` on your Mac.
  **Check:** board, n8n, a sync and the live check work.
  **Result: yes** (spike, no pull request). All 4 images are `arm64`, the build and start work, and the board, n8n and
  the deploy of the workflow work. A Postgres write from n8n works. A full sync needs real integration tokens, so it
  stopped at the first HTTP call (no credential), as expected. Idle memory: n8n 420–730 MB, the other 3 services under
  100 MB together. The Mac is natively `arm64`, so this does not test emulation. The limit of the VM is not tested.

### Phase 1 — Per-user storage, still one user

The app looks the same as today, but all data has an owner and the config is in Postgres.

- [x] **1.1 Migrations.** — done in #36. `db/migrations/NNN-name.sql` and a `schema_migrations` table. `db/migrate.sh` (shell, so the
  `db-init` image and the tests run the same code) runs each file once in one transaction. `001-baseline.sql` is the old
  `db/schema.sql`. `__SCHEMA__` is gone from the Store and Load SQL (M).
  **Check:** a test runs the migrations 2 times on an empty database and on a database made by the baseline, with rows.
- [x] **1.2 Owners.** — done in #36. Table `app_user (id, issuer, subject, email, name)`, unique `(issuer, subject)`. `user_id` in
  `panel_state` (key `(user_id, panel)`) and in both Play logs. The migration creates the user `local` and gives it all
  rows. The 8 `store.sql` files and the Play log inserts take the user id as `$2`; the `queryReplacement` in each
  `integrations/<name>/workflow.json` fills it with `local` (not in `build.mjs`: the expression is in those files).
  **Check:** a sync after the deploy writes rows for `local`. On a copy of your live database, every widget shows the
  same data as before (a live check, done with the deploy).
- [x] **1.3 Config and layout in Postgres.** — done in #36. `user_config (user_id, config, version)`, `user_config_history` (replaces
  `config.json.bak`, the last 20), `user_layout (user_id, layout)`, `engine_ref (user_id, workflow_id)`. A new role
  `board_rw` (`BOARD_RW_PASSWORD`) can read and write only these tables and read `app_user`; the board and the setup
  service use it, so neither gets the owner password. A one-time import of `config.json` (the setup service) and
  `layout.json` (the board) for `local`.
  **Check:** an import test with `config.example.json`, and the live board shows the same widgets, tabs and places.
- [x] **1.4 Store module.** — done in #36. `scripts/store.mjs` (`getConfig`, `saveConfig`, `getLayout`, `saveLayout`, the workflow id)
  replaces the files in the board server and the setup service. The board reads the config again when
  `getConfigVersion` changes (a 3 s poll). In local mode each save also writes a git-ignored mirror `config.json`, so
  `npm run deploy` and `check-staged.mjs` work as today; the database is the truth and the file is not read back. `syncConfig` is gone from `redeploy.mjs` (P).
  **Check:** the setup and board tests pass with a fake store. The commit check still finds a personal value.
- [x] **1.5 Row security.** — done in #36. RLS on `panel_state` and the Play logs with `current_setting('app.user_id', true)`.
  `board-end.sql` sets `security_invoker` on every `board_*` view. The board runs each widget, preview and brief query in a
  transaction that sets the user id. The sync uses the role `board_sync` (3.1).
  **Check:** a test that every `board_*` view is `security_invoker`. A demo database test: user 2 sees no row of
  user 1, and no user id gives no rows.

### Phase 2 — Sign-in

- [x] **2.1 Auth module** `scripts/auth.mjs`: `AUTH_MODE`, the providers Microsoft (the `common` endpoint: check the
  `tid` and `iss` claims) and Google, the allow list on the verified email. A user is found by `(issuer, subject)`,
  never by email only. Not on the list: a "not invited" page, no user row. — done in #37
- [x] **2.2 Sessions.** Table `user_session` with a hash of the session id. Cookie `HttpOnly; SameSite=Lax` (and `Secure` on https),
  30 days, renewed when used. Logout deletes the row. — done in #37
- [x] **2.3 Guard.** Every `/api/*` route needs a user, except `/api/health`. The user id goes into the database
  transaction and, as `X-User-Id`, to the setup service (trusted only with `SETUP_TOKEN`). — done in #37
- [x] **2.4 Host and Origin (J)** compare with `PUBLIC_URL`. — done in #37
- [x] **2.6 Local test user.** `/auth/dev?user=demo2` switches to a second user, in local mode only. Claude uses it to
  check isolation without SSO. — done in #37
- [x] **2.7 Board menu:** the user name and "Sign out". — done in #37
  **Check:** tests for the guard, the cookie and the refusal of local mode on a public URL. A manual sign-in with
  Microsoft and Google on `http://localhost:3000` (`AUTH_MODE=oidc`, `PUBLIC_URL=http://localhost:3000`).

### Decision point before Phase 3 — keep n8n or build an own sync worker

- [x] An own sync worker. The n8n license question had no answer, and n8n was only a scheduler, an HTTP client and a
  token store. The worker reuses the Code node files.

### Phase 3 — One sync for each user

- [x] **3.1 Tables and role.** `user_credential` and `sync_run` (the queue and the history). The role `board_sync`
  writes under row security, so no part of the sync runs as the table owner (G). — done in #41
- [x] **3.2 Token encryption.** AES-256-GCM with a key id (`scripts/secrets.mjs`). `npm run setup` makes
  `CREDENTIAL_KEY`, `SYNC_TOKEN` and `BOARD_SYNC_PASSWORD`. — done in #41
- [x] **3.3 Sync runtime** (`scripts/sync/`). `integrations/<name>/sync.mjs` does what the `workflow.json` of the
  integration does, with the same Code node files. The morning message reads the brief under row security (F, G). — done in #41
- [x] **3.4 Worker.** The Docker service `sync`: a schedule for each user in their time zone, a queue, and an internal
  API (E, O, Q). The default hourly sync gets its minute from a hash of the user id, to spread the load. — done in #41
- [x] **3.5 Engine module** `scripts/engine.mjs`: the only client of the `sync` API, in Morning Deck words. — done in #41
- [x] **3.6 Board and setup service.** The buttons go through the board (H). The setup service uses only the
  credentials of the user (I). `timezone` is in the user config and in Board settings. — done in #41
  **Check of 3.1 to 3.6:** `npm test`, and live: PRs, Pipelines, Crashlytics and Google Play sync, and `demo2` sees an
  empty board. Still to check live: Jira, GitHub, the Teams message and a PR build button.
- [x] **3.7 Remove n8n.** — done in #42. The `n8n` service, the build and the deploy of the workflow, each `workflow.json`,
  `engine_ref`, and the docs (README, `architecture.md`, `adding-an-integration.md`, glossary, `CLAUDE.md`).
  `n8n.schedule` is now `schedule` (migration 006 and `scripts/widgets.mjs`). `npm run setup:cli` runs its questions in
  the setup container and saves the tokens through the engine. The volume `morning-deck_n8n_data` stays until you delete it.
  **Check:** the live check with no `n8n` container.

### Phase 4 — Ready for other people

- [ ] **4.1 SSRF guard (K).** `https` only, a public IP address after the DNS lookup, an allow list of hosts for each
  integration. On save and in `scripts/sync/request.mjs`. A firewall rule on the host blocks `169.254.169.254`.
  **Check:** tests with private, loopback and DNS names that point to private addresses.
- [ ] **4.2 Limits (L).** Schedule at most every 15 minutes, 1 refresh each minute, limits for widgets, tabs and
  connections, a rate limit on `/auth/*`. **Check:** tests.
- [ ] **4.3 Account.** "Export my data" (config without tokens) and "Delete my account" (all rows).
  **Check:** after delete, no row of the user stays (test and live with `demo2`).
- [ ] **4.4 Key backup (N).** Back up `CREDENTIAL_KEY`; a key id allows a later rotation.
- [ ] **4.5 Security headers.** Content-Security-Policy, `Referrer-Policy`, HSTS. **Check:** no console errors.
- [ ] **4.6 Docs:** README, `architecture.md`, `setup.md`, glossary (user, session, sync engine), Security.

### Phase 5 — The host

- [ ] **5.1 GitHub settings (you, in the repo settings).** A ruleset on `main`: pull request required, no force push, no
  delete, *Repository admin* in the bypass list. Actions: approval for workflows of outside contributors, read-only
  token. Tell the collaborators first. No secrets in GitHub.
- [ ] **5.2 Server.** The Oracle VM with Docker, a firewall that opens only ports 22, 80 and 443, SSH with a key only.
  A clone of the public repo (no credentials needed). A `.env` on the server only.
- [ ] **5.3 `docker-compose.prod.yml`** (an overlay): Caddy with HTTPS, only Caddy publishes ports, `AUTH_MODE=oidc`,
  `PUBLIC_URL`.
- [ ] **5.4 Deploy script `deploy/deploy.sh`** that you run on the server over SSH:
  1. `git fetch`, then show the new commits and ask you to confirm. Read them: the repo has collaborators.
  2. Check out the commit (or a commit that you name, for a rollback).
  3. `docker compose up -d --build` (the images build on the VM, so no image registry).
  4. Wait for `/api/health` and print the result.
- [ ] **5.5 Backups.** A daily `pg_dump` of the app database to Oracle Object Storage and one other place, and
  `CREDENTIAL_KEY` in a safe place. **Check:** restore one time on a new VM and sign in.
- [ ] **5.6 Smoke check without sign-in:** `/api/health` is 200, `/api/board` without a cookie is 401, HTTPS and headers
  are correct. Claude can run it. A free uptime monitor too.
- [ ] **5.7 Move your data.** Sign in, import the export of 4.3, type the tokens again in the Setup panel.
  **Check:** your board shows the same widgets as local. A second test account sees an empty board.

### Phase 6 — Mobile

- [ ] **6.1 PWA.** Manifest, icons, a small service worker (offline page only).
  **Check:** live check with the `mobile` preset, and "Add to Home Screen" works on iOS and Android.
- [ ] **6.2 Capacitor shell** in `mobile/`. A small local start page loads the host
  (`server.url` is for development only, [Capacitor config](https://capacitorjs.com/docs/config)). Links to other
  sites open in the system browser. Sign-in uses 2.5.
- [ ] **2.5 Mobile sign-in** (moved here from Phase 2: it needs the Capacitor app to test). `?app=1` sign-in in the system
  browser gives a one-time code (60 seconds, single use) through an app link. The app opens `/auth/exchange?code=…` in
  its web view, which sets the cookie.
  **Check:** tests for the one-time code (expired, used twice), then the sign-in on a simulator and an emulator.
- [ ] **6.3 App links:** `apple-app-site-association` and `assetlinks.json` from the board server.
- [ ] **6.4 Distribution:** TestFlight (needs a paid Apple Developer account) and Android internal testing.
  **Check:** sign in, use the board, open a link, sign out and delete the account, on a real iPhone and Android phone.
- [ ] Optional later: push notifications for red notifications.

## 6. How Claude checks a change

- On `localhost`: `npm test`, `npm run redeploy`, the live check in local mode with no sign-in.
  For isolation: `/auth/dev?user=demo2`.
- On the host: only the smoke check of 5.6. Claude needs no production account or secret.
- `scripts/redeploy.mjs` gets each new kind of file in the phase that adds it.

## 7. Order

```
Phase 0 -> 1 (storage) -> 2 (sign-in) -> 3 (sync worker) -> 4 (hardening) -> 5 (host) -> 6 (mobile)
```

Phases 1 to 4 run fully on `localhost`. Each phase is one branch and one pull
request.

## 8. Risks

- **Free host (D5):** Oracle can change its limits or take back the VM. Tested backups and `deploy.sh` on a new VM
  keep a move small.
- **Load:** one `sync` service is enough for tens of users. More users need more worker processes on the same queue.
  Before that, the start of a worker must not stop the jobs of the other workers.

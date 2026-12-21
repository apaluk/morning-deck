# Plan: Morning Deck for many users, on the web and on mobile

Created: 2026-12-20. Status: Phase 0 spikes are done (except 0.3 iOS and 0.5), Phase 1 is built (pull request 36), Phase 2 is built (without 2.5, which moved to Phase 6).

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
| E | One n8n workflow, one `N8N_WORKFLOW_ID` in `.env`, one webhook path. | 3.1 |
| F | `workflow/load.sql` and "Message freshness" read all of `panel_state`. | 3.2 |
| G | The morning message runs the brief SQL in n8n as the table owner, so row security does not apply. | 3.4 |
| H | The browser calls the n8n webhooks `refresh` and `action` directly, with no login. | 3.3 |
| I | The Setup panel lists all n8n credentials of a type and accepts any credential id. | 3.5 |
| J | The board accepts only `Host: localhost` and `http`. | 2.4 |
| K | The server fetches URLs that the user types (Jira, GitHub, Honeycomb, Teams): server-side request forgery (SSRF). | 4.1 |
| L | Any cron is accepted, and Refresh has no limit. | 4.2 |
| M | `db/schema.sql` ran in each n8n Store query (`__SCHEMA__`), so a migration would run hourly for each user. Fixed in 1.1. | 1.1 |
| N | n8n uses SQLite, a generated encryption key and the image `latest`. | 4.4 |
| O | The schedules use the time zone of the n8n container. | 3.6 |
| P | `check-staged.mjs` reads `config.json`. `redeploy.mjs` copies it from the main checkout. | 1.4 |
| Q | A change of a `workflow.json` must reach the n8n workflow of every user. | 3.1 |

## 3. Decisions (2026-12-20)

| # | Decision |
|---|----------|
| D1 | Keep n8n, behind one replaceable module (`scripts/engine.mjs`). |
| D2 | Sign-up with an allow list (`ALLOWED_EMAILS`, `ALLOWED_DOMAINS`). You are the admin. |
| D3 | Sign-in with Microsoft and Google (OIDC, library `openid-client`). |
| D4 | Private mobile distribution: TestFlight and Android internal testing. |
| D5 | Free host: an Oracle Cloud Always Free Arm VM with Docker Compose and Caddy. A free DuckDNS name until you buy a domain. |
| D6 | Pull-based deploy: the server gets the code from GitHub when you run one command. GitHub holds no server secret. |

**n8n license (D1).** The n8n license does not allow a back end that collects its users' credentials
([license docs](https://docs.n8n.io/privacy-and-security/sustainable-use-license)), but it allows users to connect
credentials to workflows that they cannot edit
([FAQ](https://docs.n8n.io/n8n-community-license/community-license/license-faq)). Morning Deck is between the two.
Ask license@n8n.io before the allow list grows past a few people. If the answer is no, an own sync worker replaces
`scripts/engine.mjs`.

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
4. **Tokens stay in n8n.** Never in a file, a log or the browser.
5. **The browser talks only to the board server.** n8n and the setup service have no public port.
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
  schedule uses the zone of its own workflow, not the zone of the n8n container. Step 3.1 must replace the fixed
  `webhookId` of the template (3 nodes) in the build.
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
- [ ] **0.5 License question** to license@n8n.io.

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
  `npm run deploy` and `check-staged.mjs` work as today; the database is the truth and the file is not read back. The setup
  service still writes `N8N_WORKFLOW_ID` to `.env` next to the database. `syncConfig` is gone from `redeploy.mjs` (P).
  **Check:** the setup and board tests pass with a fake store. The commit check still finds a personal value.
- [x] **1.5 Row security.** — done in #36. RLS on `panel_state` and the Play logs with `current_setting('app.user_id', true)`.
  `board-end.sql` sets `security_invoker` on every `board_*` view. The board runs each widget, preview and brief query in a
  transaction that sets the user id. The owner (n8n) is not under row security until 3.4.
  **Check:** a test that every `board_*` view is `security_invoker`. A demo database test: user 2 sees no row of
  user 1, and no user id gives no rows.

### Phase 2 — Sign-in

- [x] **2.1 Auth module** `scripts/auth.mjs`: `AUTH_MODE`, the providers Microsoft (the `common` endpoint: check the
  `tid` and `iss` claims) and Google, the allow list on the verified email. A user is found by `(issuer, subject)`,
  never by email only. Not on the list: a "not invited" page, no user row. — done in the phase 2 pull request (to `epic/multi-user`)
- [x] **2.2 Sessions.** Table `user_session` with a hash of the session id. Cookie `HttpOnly; SameSite=Lax` (and `Secure` on https),
  30 days, renewed when used. Logout deletes the row. — done in the phase 2 pull request (to `epic/multi-user`)
- [x] **2.3 Guard.** Every `/api/*` route needs a user, except `/api/health`. The user id goes into the database
  transaction and, as `X-User-Id`, to the setup service (trusted only with `SETUP_TOKEN`). Until the sync of each user
  exists (Phase 3), a user other than `local` can save widgets, tabs and settings, but the setup service does no n8n work
  for them: it skips the deploy and answers 409 to a new connection, a lookup with a saved connection and the test message. — done in the phase 2 pull request (to `epic/multi-user`)
- [x] **2.4 Host and Origin (J)** compare with `PUBLIC_URL`. — done in the phase 2 pull request (to `epic/multi-user`)
- [x] **2.6 Local test user.** `/auth/dev?user=demo2` switches to a second user, in local mode only. Claude uses it to
  check isolation without SSO. — done in the phase 2 pull request (to `epic/multi-user`)
- [x] **2.7 Board menu:** the user name and "Sign out". — done in the phase 2 pull request (to `epic/multi-user`)
  **Check:** tests for the guard, the cookie and the refusal of local mode on a public URL. A manual sign-in with
  Microsoft and Google on `http://localhost:3000` (`AUTH_MODE=oidc`, `PUBLIC_URL=http://localhost:3000`).

### Decision point before Phase 3 — keep n8n or build an own sync worker

- [ ] Decide here, because Phase 3 is the first n8n-specific work. Replace n8n if one of these is true:

1. n8n says that the license does not allow this use (step 0.5), or there is no answer yet.
2. The free VM has too little memory for n8n and its database next to the rest (spike 0.4).
3. You expect more than a few tens of users.

An own worker reuses the Code node files. It replaces the 23 HTTP calls, the Google service account sign-in, the
schedule for each user, the retries and the token store. Phases 3 and 4 then use it behind the same `engine.mjs`.

### Phase 3 — One sync for each user

- [ ] **3.1 Engine module** `scripts/engine.mjs`: `deploy`, `deployAll`, `refresh`, `action`, `sendMessage`,
  `createCredential`, `listCredentials`, `callWithCredential`, `removeUser`, all with a user id. The interface uses
  Morning Deck words only. n8n ids are only in the table `engine_ref`. The build gets the user: webhook path, webhook
  ids, workflow name, `settings.timezone`, and the user id as `$2`. `deployAll` rebuilds the workflow of every user
  and deploys only the changed ones (Q). `npm run deploy` and the release call it.
  **Check:** a test that only `engine.mjs` imports `n8n.mjs`. A fake engine (`test/fake-engine.mjs`) runs all setup
  and board tests.
- [ ] **3.2 User filter** in `load.sql` and "Message freshness" (F).
- [ ] **3.3 Proxy the buttons (H).** `POST /api/refresh` and `POST /api/action` on the board call n8n inside Docker. The
  webhooks get Header Auth with an internal secret. Remove `allowedOrigins: *` and `action_url` from the page.
- [ ] **3.4 Morning message (G).** n8n gets the brief from an internal board route (internal token, Docker network only)
  that runs with RLS. `dashboardUrl` is `PUBLIC_URL`.
- [ ] **3.5 Credential ownership (I).** Table `user_credential`. Lists, `mode: 'existing'`, connections and lookups accept
  only the credentials of the user. The shared Postgres credential is never shown.
- [ ] **3.6 Time zones (O).** `timezone` in the user config (from the browser, editable in Board settings), also for
  `next-sync.js`.
- [ ] **3.7 Load spread.** The default hourly cron gets a minute from a hash of the user id.
  **Check:** build tests for 2 users (other paths, ids, `$2`; no query without a user). A setup test: user 2 gets 404
  for a credential of user 1. Live: `local` and `demo2` each have a workflow, a refresh of one does not change the
  other, and the build buttons work.

### Phase 4 — Ready for other people

- [ ] **4.1 SSRF guard (K).** `https` only, a public IP address after the DNS lookup, an allow list of hosts for each
  integration. On save and in `http.mjs`. A firewall rule on the host blocks `169.254.169.254`.
  **Check:** tests with private, loopback and DNS names that point to private addresses.
- [ ] **4.2 Limits (L).** Schedule at most every 15 minutes, 1 refresh each minute, limits for widgets, tabs and
  connections, a rate limit on `/auth/*`. **Check:** tests.
- [ ] **4.3 Account.** "Export my data" (config without tokens) and "Delete my account" (n8n objects, then all rows).
  **Check:** after delete, no row and no n8n object of the user stays (test and live with `demo2`).
- [ ] **4.4 n8n for a server (N).** Postgres database, a fixed `N8N_ENCRYPTION_KEY` with a backup, a pinned version, no
  saved data of successful executions, short prune age. **Check:** the local stack still syncs after the move.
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
  4. Run `deployAll` (3.1) for the n8n workflows of all users.
  5. Wait for `/api/health` and print the result.
- [ ] **5.5 Backups.** A daily `pg_dump` (app and n8n) to Oracle Object Storage and one other place, and the n8n
  encryption key in a safe place. **Check:** restore one time on a new VM and sign in.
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
Phase 0 -> 1 (storage) -> 2 (sign-in) -> decide n8n -> 3 (sync engine) -> 4 (hardening) -> 5 (host) -> 6 (mobile)
```

Phases 1 and 2 do not depend on n8n. Phases 1 to 4 run fully on `localhost`. Each phase is one branch and one pull
request.

## 8. Risks

- **License (D1):** a "no" after Phase 3 means the n8n part of Phase 3 is done again. The decision point before
  Phase 3 avoids this.
- **Free host (D5):** Oracle can change its limits or take back the VM. Tested backups and `deploy.sh` on a new VM
  keep a move small.
- **Load:** one n8n is enough for tens of users. More users need n8n queue mode (Redis and workers).

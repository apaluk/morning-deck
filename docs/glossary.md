# Morning Deck glossary

The official names of Morning Deck. Use them in docs and in text that the user reads. Code keeps its own names:
the entry _In code_ gives them.

## The board

**Board**:
The one web page that shows everything that needs your attention. In local mode it runs on your computer and needs no sign-in.
_Avoid_: dashboard, deck, page
_In code_: `board/`, `scripts/board-server.mjs`

**Header**:
The slim bar at the top of the board. It holds the title, the time range (in line with the widgets), the age of the data, the Refresh button and the Board menu (Board settings, Edit board, Edit tabs). With 2 or more tabs, the title is the tab switcher.
_Avoid_: control bar, toolbar
_In code_: the `<header>` of `board/index.html`

**Tab**:
One project on the board. It has its own widgets and its own notification panel, which shows only the notifications of its widgets. You open a tab in the switcher in the header, and you add, rename, reorder and delete tabs in the Edit tabs panel (Board menu, or the edit bar). The panel does not start edit mode: tabs are a setting of the board, not a part of the layout.
_Avoid_: project, page, workspace
_In code_: `page.tabs` in `config.json`, `tab` of a widget, the URL parameter `?tab=`, `board/tabs-panel.js`

**Notification panel**:
The list on the left of the board. It shows what needs you now, most urgent first.
_Avoid_: brief, alert list
_In code_: `board/cards/brief.hbs`, the brief query in `scripts/cards.mjs` (the frame) and `integrations/<name>/brief.mjs` (the notifications of each integration)

**Notification**:
One line of the notification panel. It says what needs you and links to the place where you can act.
_Avoid_: brief item, alert, item
_In code_: the rows of the brief query, the `items` of `integrations/<name>/brief.mjs`

**Severity**:
How urgent a notification is: red (act now), amber (act soon) or blue (for your information). The same scale colors numbers on widgets.
_Avoid_: tone, level, priority
_In code_: the columns `severity` and `tone`

**Widget**:
One box on the right side of the board. It shows the data of one integration in numbers and small graphs. You can add many widgets of one kind, each with its own selection and alert limits.
_Avoid_: card, panel, tile
_In code_: `integrations/<name>/card.mjs` and its templates, `card()` in `scripts/cards.mjs`, `page.widgets` in `config.json`

**Widget kind**:
The type of a widget, for example Pull requests, Pipelines or Crashlytics. Each kind belongs to one integration. The Add widget list shows the kinds.
_Avoid_: widget type, template
_In code_: `setup.widgets.<kind>` in `integrations/<name>/panel.json`, `scripts/widgets.mjs`

**Edit mode**:
The state of the board in which you add, edit, move, resize and remove widgets. Each widget has a toolbar on its corner. The Add widget tile is the last box. You start it with Edit board.
_Avoid_: edit layout, customize
_In code_: `body.editing`, `board/board.js`

**Setup panel**:
The side panel that opens when you add or edit a widget. It has the sections Connection, What to show and On the board, and a live preview on the board.
_Avoid_: setup page, wizard, form
_In code_: `board/setup-panel.js`

**Board settings**:
The side panel that opens from the gear in the header. It sets the morning message and the schedule of the sync.
_Avoid_: global settings, preferences
_In code_: `board/board-settings.js`

**Widget title bar**:
The top line of a widget. It has the title and the links to the tools of the data, for example Jira.
_Avoid_: ttl-bar, card header
_In code_: the CSS class `ui-title-bar`

**Board UI**:
The shared parts of the widgets: colors, type, and components such as the title bar, the count row and the status dot. A widget builds its look from them.
_Avoid_: kit, design system
_In code_: `board/ui/`, `docs/ui.md`

**Detail view**:
One widget shown on the whole board, with more detail. A link at the top leads back to the board.
_Avoid_: expanded view, panel view, drill-down
_In code_: the URL parameter `?viewPanel=`

**Time range**:
The period that widgets and notifications use for their numbers: 24 hours, 7 days, 30 days or 90 days. You choose it in the header.
_Avoid_: range chooser, window
_In code_: the variable `range`

**Layout**:
The place and the size of each widget on the board. You can change it, and the board keeps your choice.
_Avoid_: arrangement, grid
_In code_: the table `user_layout` (the `layout.json` of before is imported once)

## The data

**User**:
The owner of a board and of its data. In local mode the one user is `local`, and nothing asks you to sign in. With sign-in, each person who is on the allow list is a user with their own board.
_Avoid_: account, profile
_In code_: the table `app_user` (the user of local mode is `local`), the column `user_id`, `scripts/auth.mjs`

**Session**:
The time that a user stays signed in on one browser: 30 days, renewed when used. Sign out ends it.
_Avoid_: login, token
_In code_: the table `user_session`, the cookie `md_session`

**Local mode**:
The way to run the board with no sign-in (`AUTH_MODE` not set). It is only for your computer: the board refuses to start with a public address. The address `/auth/dev?user=<name>` switches to a test user, to try a second board.
_Avoid_: dev mode, offline mode
_In code_: `AUTH_MODE=local`, `scripts/auth.mjs`

**Integration**:
One source of data, for example Azure DevOps or Crashlytics. It is on when at least one widget uses it. It fetches its data and gives it to its widgets and notifications.
_Avoid_: panel, module, plugin
_In code_: `integrations/<name>/` (one folder with all its parts), `page.panels` in the config (made from the widgets)

**Connection**:
The access of an integration to its tool: a user credential that holds the token. You set it in the Setup panel. Widgets of the same integration share it. An integration can have one connection for each owner (GitHub).
_Avoid_: login, account, secret
_In code_: `credentials` in the config (a list when the credential has `multiple`)

**User credential**:
The saved token of one connection of one user, encrypted with `CREDENTIAL_KEY`. Only the sync service can read it. Nobody gets it back.
_Avoid_: n8n credential, secret
_In code_: the table `user_credential`, `scripts/secrets.mjs`

**Snapshot**:
The latest data of one integration, as the last sync saved it. A new sync replaces it.
_Avoid_: state, cache
_In code_: the column `panel_state.data`

**Sync**:
One run that fetches the data of the integrations of one user and saves the snapshots. It runs on the schedule of the user or when you select Refresh.
_Avoid_: refresh (for the run), fetch, collect, workflow
_In code_: a row of `sync_run` with `kind = 'sync'`, `syncUser` in `scripts/sync/runner.mjs`

**Sync service**:
The service that runs the syncs and the morning messages of all users: a schedule, a queue and an internal API. It is the only service with `CREDENTIAL_KEY`. The board and the setup service reach it only through the engine module.
_Avoid_: sync engine, worker, n8n
_In code_: the Docker service `sync`, `scripts/sync/worker.mjs`; its client `scripts/engine.mjs`

**Morning message**:
The optional message in Microsoft Teams. It lists the notifications that need you, on working days at a time that you choose.
_Avoid_: digest, report
_In code_: `scripts/sync/message.js`

**Setup wizard**:
The questions in the terminal. They prepare Docker, the passwords and keys, and the services. After that, you add the widgets on the board. `npm run setup:cli` can also ask for every integration.
_Avoid_: installer
_In code_: `scripts/setup.mjs`, `npm run setup:cli`

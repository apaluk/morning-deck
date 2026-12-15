# Morning Deck glossary

The official names of Morning Deck. Use them in docs and in text that the user reads. Code keeps its own names:
the entry _In code_ gives them.

## The board

**Board**:
The one web page that shows everything that needs your attention. It runs on your computer and needs no sign-in.
_Avoid_: dashboard, deck, page
_In code_: `board/`, `scripts/board-server.mjs`

**Header**:
The slim bar at the top of the board. It holds the title, the time range and the buttons Setup, Refresh and Edit layout.
_Avoid_: control bar, toolbar
_In code_: the `<header>` of `board/index.html`

**Notification panel**:
The list on the left of the board. It shows what needs you now, most urgent first.
_Avoid_: brief, alert list
_In code_: `brief.hbs`, the brief query in `scripts/cards.mjs`

**Notification**:
One line of the notification panel. It says what needs you and links to the place where you can act.
_Avoid_: brief item, alert, item
_In code_: the rows of the brief query

**Severity**:
How urgent a notification is: red (act now), amber (act soon) or blue (for your information). The same scale colors numbers on widgets.
_Avoid_: tone, level, priority
_In code_: the columns `severity` and `tone`

**Widget**:
One box on the right side of the board. It shows the data of one integration in numbers and small graphs.
_Avoid_: card, panel, tile
_In code_: `card()` in `scripts/cards.mjs`, `board/cards/`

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
_In code_: `layout.json` in the volume `board_data`

## The data

**Integration**:
One source of data that you can turn on or off, for example Pull requests or Crashlytics. It fetches its data and gives it to its widgets and notifications.
_Avoid_: panel, module, plugin
_In code_: `panels/<name>/`, `page.panels` in `config.json`

**Snapshot**:
The latest data of one integration, as the last sync saved it. A new sync replaces it.
_Avoid_: state, cache
_In code_: the column `panel_state.data`

**Sync**:
One run of the n8n workflow that fetches the data of all integrations and saves the snapshots. It runs on a schedule or when you select Refresh.
_Avoid_: refresh (for the run), fetch, collect
_In code_: a run of the n8n workflow

**Morning message**:
The optional message in Microsoft Teams. It lists the notifications that need you, on working days at a time that you choose.
_Avoid_: digest, report
_In code_: `workflow/message.js`

**Setup page**:
The web page where you turn integrations on or off, fill in their settings and deploy.
_Avoid_: wizard (for the page), admin page
_In code_: `scripts/setup-ui.mjs`, `scripts/setup-ui.html`

**Setup wizard**:
The questions in the terminal. They prepare n8n, the API key and the database, and they can also set up every integration.
_Avoid_: installer
_In code_: `scripts/setup.mjs`, `npm run setup:cli`

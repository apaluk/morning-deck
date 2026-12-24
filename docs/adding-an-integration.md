# Adding an integration

An integration lives in one folder, `integrations/<name>/`. The folder name stays `panels` in code. See the
[glossary](glossary.md). The folder has all the parts of the integration:

```
integrations/<name>/
  panel.json      the description: title, order, credentials, the Setup panel (setup, widget kinds)
  setup.mjs       the functions of the Setup panel and the questions of the setup wizard
  sync.mjs        the sync: the API calls and the Code nodes, in order
  *.js            the sources of the Code nodes (make the requests, make the snapshot)
  store.sql       saves the snapshot in panel_state
  view.sql        the board_* views that turn the snapshot into columns
  card.mjs        the widget kinds: the query, the templates, the script, the size and the default place
  *.hbs, *.js     the templates and the scripts of the widgets
  brief.mjs       the notifications of the integration
```

The sync service (`scripts/sync/runner.mjs`), the board (`scripts/cards.mjs`) and `db-init` (`scripts/db-views.mjs`)
collect the parts of all folders. To remove an integration, delete its folder. The frame stays shared: the notification panel
(`board/cards/brief.hbs`, the health lines, the sort and the limit of 8 notifications), the range chooser,
`board/cards/cards.css` and `helpers.js`, the layout, `db/migrations/` and Board UI (`board/ui/`).
`test/integrations.test.mjs` checks the contract of each folder.

## 1. Describe it: panel.json

```json
{
  "title": "Weather (Open-Meteo)",
  "order": 4,
  "credentials": { "weatherApi": "httpHeaderAuth" }
}
```

| Key | Meaning |
|---|---|
| `title` | Name of the integration. |
| `order` | Default order in the sync and in the lists. |
| `credentials` | Config key and credential type, for each credential. The types are in `scripts/sync/request.mjs`. A sync with no saved token for a key skips the integration. |

## 2. Fetch the data: sync.mjs

```js
const dir = 'integrations/weather';
export async function sync(ctx) {
  const cities = ctx.code(`${dir}/weather-config.js`);         // a Code node: one item for each request
  if (!cities.length) return null;                              // nothing to fetch: the last snapshot stays
  const answers = await ctx.map(cities, (c) => ctx.call('weatherApi', { url: c.url }));
  return ctx.code(`${dir}/weather-snapshot.js`, { input: answers, nodes: { 'Weather config': cities } })[0];
}
```

1. Put the source of each Code node in `integrations/<name>/`. Read settings from `const CONFIG = __CONFIG__;` and add them
   to `config.example.json`. `ctx.code` runs a file for all items, `ctx.each` once for each item. `$('Name')` in a file
   reads the items that you give in `nodes`.
2. `ctx.call(key, { url, method, body, retry, connection })` makes one HTTP call with the token of `key`. A failed call
   gives `{ error: { message, description } }`, not an exception: list the errors in the snapshot, so a broken API breaks
   only your widget. `ctx.map` runs the calls, a few at once.
3. The snapshot file returns the data as one item. `sync()` returns it, and the sync service saves it with `store.sql`.
4. Save the snapshot. Copy `integrations/incidents/store.sql`, and change the key in `panel_state` (the owner is `$2`).
   Use only `$1` (the snapshot) and `$2` (the user id) in the SQL. If the source has no history, keep the history in the
   snapshot (as Crashlytics does) or add a table in a new migration (`db/migrations/`) with a `user_id` column.
5. A button of a widget: export `action(ctx, body)` from `sync.mjs` (see `integrations/prs/sync.mjs`). The board sends
   `POST /api/action` to it.

## 3. Show the data (the board)

1. **The views: `view.sql`.** Create views `board_<something>` that read only your snapshot
   (`FROM panel_state s ... WHERE s.panel = '<key>'`). Each view is dropped and created again at each start of
   `db-init`, and `board_ro` gets the right to read it. Add two views for the notification panel, with the name of the
   integration (the `name` of `card.mjs`) in the column `panel`:
   - `board_errors_<folder>`: the errors of the last sync (`panel, source, message, generated_at`),
   - `board_updates_<folder>`: the time of the last sync (`panel, generated_at`).

   `db/board-end.sql` joins them into `board_errors` and `board_updates`. Copy `integrations/incidents/view.sql`.
2. **The widget kinds: `card.mjs`.** Export `name` (the name of the integration) and `kinds`, with one entry for each
   kind of `setup.widgets` in `panel.json` (see below):

   ```js
   import { SETTINGS, fileReader, lim, pick } from '../../scripts/card-kit.mjs';
   const read = fileReader(import.meta.url);
   export const name = 'Weather';
   export const kinds = {
     weather: {
       size: [9, 5],   // the base size in the grid: [columns, rows]
       order: 9,       // the place on the default board
       detail: false,  // true: the widget has a detail view, and a notification opens it
       card: (widget) => ({
         sql: `SELECT city, temp, ${lim('maxTemp', 30)} AS max FROM board_weather WHERE ${pick(SETTINGS, 'cities', [['name', 'city']])}`,
         file: 'weather.hbs',
         opts: { title: 'Weather', empty: 'No weather data yet.', afterRender: read('weather.js') },
       }),
     },
   };
   ```

   - The widget SQL reads only the views of your `view.sql`. It reads its settings from `$1` (`jsonb`): filter the
     shared data by the selection list (`pick`), and read the alert limits with `lim(key, default)`.
   - `scripts/card-kit.mjs` has the shared SQL parts: the time range (`${range}`, `rangeName`), `lim`, `pick`, `count`,
     `tone` and the day texts. A variable of your own (like the platform filter of the sprint) goes into
     `export const vars` of `card.mjs`. Only its values go into SQL.
   - The templates and the scripts are files of the folder. Build them from Board UI (`docs/ui.md`). The styles and
     helpers that only your widget needs go into `board/cards/cards.css` and `board/cards/helpers.js`.
   - The id of a widget is the key of its place. It never changes. The user can add many widgets of one kind.
   - A widget without a saved place goes under the others.
   - If the widget has a detail view, put the "← Back to the board" link first, at the top left.
3. **The notifications: `brief.mjs`.** Export `ctes` (the WITH parts, with names that no other integration uses) and
   `items` (SELECTs with the columns `sev, icon, ico, title, sub, url, tone, ord, widget, ikey, pref, pos`). The widgets of
   the board are in `w` (`id, kind, s` for the settings, `pos`): join your view with `w ON w.kind = '<kind>'`, and
   read a limit of a widget with `lim(key, default, 'w.s')`. See `integrations/incidents/brief.mjs`. The board and the morning
   message run the same query, as `board_ro` on the board.
4. Run `docker compose up -d --build db-init board`.

## 4. Setup: panel.json and setup.mjs

### The Setup panel and the widget kinds

The Setup panel builds its form from `panel.json` → `setup`:

```json
"setup": {
  "credential": {
    "key": "weatherApi",
    "defaultName": "Weather API",
    "help": "Where to create the key, and which rights it needs.",
    "fields": [{ "key": "apiKey", "label": "API key", "secret": true }]
  },
  "lookup": "Check the key and load the cities",
  "link": { "label": "Paste a link to the city page", "placeholder": "https://weather.example.com/cities/brno", "help": "What the link fills." },
  "fields": [
    { "key": "units", "label": "Unit", "type": "select", "default": "C", "options": [{ "value": "C", "label": "Celsius" }] },
    { "key": "cities", "label": "Cities", "type": "rows", "help": "One row for each city.",
      "columns": [{ "key": "name", "label": "City", "help": "Shown under the field." }] }
  ],
  "widgets": {
    "weather": {
      "name": "Weather", "description": "The forecast of some cities", "tool": "Open-Meteo", "badge": { "text": "WX", "color": "#2b8a3e" },
      "title": "Weather", "list": "cities", "identity": ["name"], "noun": "cities", "shared": ["units"],
      "fields": [], "limits": [{ "key": "maxTemp", "label": "Hot above", "type": "number", "default": 30, "unit": "°C", "min": -50, "max": 60, "help": "For example 30." }]
    }
  }
}
```

- `credential.key` is a key of `credentials` in the same file. `secret` hides the text. `"type": "file"` reads a file.
  `"editable": true` is for a field that is not secret and has the same key in `credentialData()`: the user can then see
  it and change it without the token.
- A field `key` is a path in the config section of the integration. The values of `config.example.json` show as
  placeholders.
- Field types: text (the default), `number`, `bool`, `select`, `list`, `json` and `rows`. A field is necessary
  unless it has `"required": false`. A column with `"repeat": true` keeps its value for the next row that the user adds.
- Give each field a `help` text that says where to find the value, with an example.
- `widgets.<kind>` describes a widget kind. `list` is the field with the selection of the widget (the rows), and `identity`
  lists the columns that make a row unique. `single: true` lets a widget show one row only. `shared` lists the fields of the
  integration (the connection, the site) that the Setup panel shows in the Connection section. `fields` are the settings of
  one widget (for example a scope). `limits` are the alert limits of one widget. The Add widget list shows `name`,
  `description`, `tool` and `badge`.
- The section of the integration in `config.json` holds the shared fields and the union of the lists of its widgets
  (`scripts/widgets.mjs` → `unionConfig`). Do not edit the lists there: edit the widgets.
- `test/setup-ui.test.mjs` checks the example config, the `help` texts and the `link` placeholder.

`integrations/<name>/setup.mjs` has the functions of the Setup panel:

```js
// Necessary: the data of the credential (the fields of its type in scripts/sync/request.mjs).
export const credentialData = (input, config) => ({ name: 'X-Api-Key', value: input.apiKey });
// Optional, with "lookup": checks the token and loads lists. Throw an Error with a message for the user.
// `saved` is true when the connection is saved: then `http` calls through the sync service and `input` is empty.
// items: the rows for the checklist of the widget. values: fills shared fields.
export async function lookup({ values, input, http, saved }) {
  return { message: 'The key works.', items: [{ name: 'Brno' }, { name: 'Prague' }], values: {} };
}
// Optional, with "link": reads values from a pasted address. Return null when the address is not for this integration.
export function fromLink(link) {
  const m = /\/cities\/([^/]+)/.exec(new URL(link).pathname);
  return m && { message: 'Filled the city.', values: { city: m[1] }, row: null };
}
// Optional: changes the section of the integration before it is saved.
export const normalize = (config) => config;
```

The token inputs exist only in the request. Never save them, log them or return them.

### More than one connection

Some tokens read only a part of the data (a GitHub fine-grained token reads one owner). Set `"multiple": true` and
`"by": "owner"` in `setup.credential`: `config.credentials.<key>` is then a list `[{ "owner", "name", "id" }]`, and `by` names
the column of the rows that selects the connection. The Code node before the calls puts the index of the connection in
`connection` (the owners are in `__CONFIG__` → `connections.<key>`), and `ctx.call` gets it. `lookup()` gets `owner`, and it
runs once for each connection. The setup service adds and removes connections (`/api/connections/<integration>`).

### The questions of the setup wizard

`npm run setup:cli` calls the default export of `setup.mjs`. The questions are for the first setup: the widgets of an integration are
added and changed on the board afterwards.

```js
export default async function setup(ctx, { previous, defaults, credentials }) {
  const { ref, data } = await ctx.credential({
    type: 'httpHeaderAuth',
    defaultName: 'Weather API',
    current: credentials.weatherApi,
    collect: async () => ({ name: 'X-Api-Key', value: await ctx.secret('API key') }),
  });
  const city = await ctx.ask('City', previous?.city ?? defaults.city);
  return { config: { ...previous, city }, credentials: { weatherApi: ref } };
}
```

- `ctx.credential()` lets the user select a saved connection or type a new token, which goes to the sync service. `data`
  is null for a saved connection, because a saved token is never given out. To call the API anyway, use
  `ctx.viaCredential({ type, ref, url })`: the sync service makes the call. For a list of connections, pass `owner`.
- The questions run in the container of the setup service, because only there can they reach the sync service.
- `ctx` also has `ask`, `secret`, `yes`, `choose`, `say` and `http`.
- Never write tokens to a file. Return only names and IDs.

## 5. Test

- Add `test/<name>.test.mjs`. `runAll` and `runEach` in `test/harness.mjs` run a Code node with fake inputs.
  `test/sync.test.mjs` runs `sync.mjs` against a fake web service.
- Add demo data to `test/fixtures/demo-data.json`. The widget test runs the queries against it.
- `test/integrations.test.mjs` checks the folder: all parts are there, the views read only your snapshot, the widgets
  read only your views, and the notifications run alone as `board_ro`.
- Run `npm test`. Then run `npm run redeploy`.

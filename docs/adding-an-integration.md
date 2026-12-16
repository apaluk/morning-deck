# Adding an integration

An integration lives in `panels/<name>/`. The folder name stays `panels` in code. See the [glossary](glossary.md).
It has three parts:

- n8n nodes that fetch the data and save the snapshot in Postgres,
- a view and a widget on the board,
- the settings that the Setup panel of the board shows (`setup` in `panel.json`, and `setup.mjs`).

## 1. Describe it: panel.json

```json
{
  "title": "Weather (Open-Meteo)",
  "order": 4,
  "credentials": { "weatherApi": "httpHeaderAuth" },
  "entry": "Weather config",
  "exit": "Store weather",
  "nodes": ["Weather config", "Get weather", "Weather snapshot", "Store weather"]
}
```

| Key | Meaning |
|---|---|
| `title` | Name of the integration. |
| `order` | Default order in the workflow and in the lists. |
| `credentials` | Config key and n8n credential type, for each credential. |
| `entry`, `exit` | First and last node of the chain. The `exit` node is the Store node. The build connects the integrations one after the other. |
| `nodes` | All nodes of the integration, also webhooks. The build removes them when no widget uses the integration (`page.panels` is made from `page.widgets`). |

## 2. Fetch the data (n8n)

1. Put the source of each Code node in `panels/<name>/`. Read settings from `const CONFIG = __CONFIG__;` and add them
   to `config.example.json`.
2. The `entry` node is started by the integration before it. Do not use its input.
3. The snapshot node returns the data as one item. It does not save anything.
4. Set the HTTP nodes to **continue on error** and list the errors in the data. A broken API then breaks only your
   widget.
5. Add the nodes to `workflow/template.json` without connections to other integrations. Use `@file:` for code,
   `%%path.in.config%%` for config values and `@credential:<key>` for credentials.
6. Save the snapshot. Copy `panels/incidents/store.sql` and its Store node, and change the key in `panel_state`.
   Use only `$1` in the SQL. If the source has no history, keep the history in the snapshot (as Crashlytics does) or
   add a table to `db/schema.sql`.
7. Add the data to `workflow/collect.js`.

Tip: build the nodes in the n8n editor first, then copy them into the template.

## 3. Show the data (the board)

1. Add a view `board_<name>` to `db/board.sql`. Add it to the `DROP VIEW` and `GRANT SELECT` lines.
2. Add a widget kind: a `KIND_CARDS` entry in `scripts/cards.mjs` and `setup.widgets.<kind>` in `panel.json` (see below). The templates are in `board/cards`.
   - The id of a widget is the key of its place. It never changes. The user can add many widgets of one kind.
   - The widget SQL reads its settings from `$1` (`jsonb`): filter the shared data by the selection list, and read the alert limits with `COALESCE(($1::jsonb->'limits'->>'key')::float8, default)`.
   - A widget without a saved place goes under the others.
   - If the widget has a detail view, put the "← Back to the board" link first, at the top left.
3. Run `docker compose up -d --build db-init board`.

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

`panels/<name>/setup.mjs` has the functions of the Setup panel:

```js
// Necessary: the data of the n8n credential.
export const credentialData = (input, config) => ({ name: 'X-Api-Key', value: input.apiKey });
// Optional, with "lookup": checks the token and loads lists. Throw an Error with a message for the user.
// `saved` is true when the connection is a saved n8n credential: then `http` calls through n8n and `input` is empty.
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

- `ctx.credential()` lets the user select an existing credential or creates a new one. `data` is null for an existing
  credential, because n8n never gives out a stored secret. To call the API anyway, use
  `ctx.viaCredential({ type, ref, url })`: n8n makes the call.
- `ctx` also has `ask`, `secret`, `yes`, `choose`, `say` and `http`.
- Never write tokens to a file. Return only names and IDs.

## 5. Test

- Add `test/<name>.test.mjs`. `runAll` and `runEach` in `test/harness.mjs` run a Code node with fake n8n inputs.
- Add demo data to `test/fixtures/demo-data.json`. The widget test runs the queries against it.
- Run `npm test`. Then run `npm run setup` or `npm run deploy`.

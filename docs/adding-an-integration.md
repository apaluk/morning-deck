# Adding an integration

An integration lives in `panels/<name>/`. The folder name stays `panels` in code. See the [glossary](glossary.md).
It has three parts:

- n8n nodes that fetch the data and save the snapshot in Postgres,
- a view and a widget on the board,
- setup questions for `npm run setup`.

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
| `title` | Name on the setup page. |
| `order` | Position on the setup page and default order in the workflow. |
| `credentials` | Config key and n8n credential type, for each credential. |
| `entry`, `exit` | First and last node of the chain. The `exit` node is the Store node. The build connects the integrations one after the other. |
| `nodes` | All nodes of the integration, also webhooks. The build removes them when the integration is not in `page.panels`. |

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
2. Add a widget in `scripts/cards.mjs` with `card('<key>', …)`. The templates are in `board/cards`.
   - The key saves the place of the widget for each user. A widget key never changes.
   - A user with an own layout gets a new widget under the others.
   - If the widget has a detail view, put the "← Back to the board" link first, at the top left.
3. Run `docker compose up -d --build db-init board`.

## 4. Setup: panel.json and setup.mjs

### The form of the setup page

The setup page builds the form from `panel.json` → `setup`:

```json
"setup": {
  "intro": "A line of help above the form.",
  "credential": {
    "key": "weatherApi",
    "defaultName": "Weather API",
    "help": "Where to create the key, and which rights it needs.",
    "fields": [{ "key": "apiKey", "label": "API key", "secret": true }]
  },
  "lookup": "Check the key and load the cities",
  "link": { "label": "Paste a link to the city page", "placeholder": "https://weather.example.com/cities/brno", "help": "What the link fills." },
  "fields": [
    { "key": "city", "label": "City", "help": "Shown under the field." },
    { "key": "units.temperature", "label": "Unit", "type": "select", "default": "C", "options": [{ "value": "C", "label": "Celsius" }] }
  ]
}
```

- `credential.key` is a key of `credentials` in the same file. `secret` hides the text. `"type": "file"` reads a file.
- A field `key` is a path in the config section of the integration. The values of `config.example.json` show as
  placeholders.
- Field types: text (the default), `number`, `bool`, `select`, `list`, `json` and `rows`. A field is necessary
  unless it has `"required": false`.
- Give each field a `help` text that says where to find the value, with an example.
- `test/setup-ui.test.mjs` checks the example config, the `help` texts and the `link` placeholder.

`panels/<name>/setup.mjs` has the functions of the form:

```js
// Necessary: the data of the n8n credential.
export const credentialData = (input, config) => ({ name: 'X-Api-Key', value: input.apiKey });
// Optional, with "lookup": checks the token and loads lists. Throw an Error with a message for the user.
export async function lookup({ values, input, http }) {
  return { message: 'The key works.', options: { city: ['Brno', 'Prague'] }, values: {} };
}
// Optional, with "link": reads values from a pasted address. Return null when the address is not for this integration.
export function fromLink(link) {
  const m = /\/cities\/([^/]+)/.exec(new URL(link).pathname);
  return m && { message: 'Filled the city.', values: { city: m[1] }, row: null };
}
// Optional: changes the settings before they are saved.
export const normalize = (config) => config;
```

The token inputs exist only in the request. Never save them, log them or return them.

### The questions of the setup wizard

`npm run setup:cli` calls the default export of `setup.mjs`:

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

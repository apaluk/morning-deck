# Adding a panel

A panel lives in `panels/<name>/` and has three parts:

- n8n nodes that fetch the data and save it in Postgres,
- a Grafana view and card that show it,
- setup questions for `npm run setup`.

## 1. Describe the panel: panel.json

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
| `title` | Name in the setup wizard. |
| `order` | Position in the wizard and the default order of the panels in the workflow. |
| `credentials` | Config key → n8n credential type, for each credential the panel uses. |
| `entry`, `exit` | First and last node of the chain. The `exit` node is the *Store* node. The build connects the panels one after the other: triggers → `entry` … `exit` → next panel → *Load snapshots*. |
| `nodes` | All nodes of the panel, also webhooks such as the PR *Action webhook*. The build removes them when the panel is not in `page.panels`. |

## 2. Fetch the data (n8n)

1. Put the source of each Code node in `panels/<name>/`, for example `<name>-snapshot.js`.
   - Read settings from `const CONFIG = __CONFIG__;`. Add them to `config.example.json` under `<name>`.
   - The `entry` node is started by the panel before it. Do not use its input.
   - The snapshot node returns the data as one item. It does not save anything.
   - Set the HTTP nodes to **continue on error** and list the errors in your data. A broken API then only breaks
     your card.
2. Add the nodes to `workflow/template.json`, without connections to other panels. Point Code nodes to their source
   with `"jsCode": "@file:panels/<name>/<file>.js"` and use `%%path.in.config%%` for config values in other
   parameters. For a credential, use `"@credential:<key>"`.
3. Save the data in Postgres. Copy `panels/incidents/store.sql` and its *Store* node, and change the panel name (the
   `panel_state` key). Use only `$1` in the SQL, and keep the schema placeholder on the first line. For a history, save it
   in the snapshot when the source keeps it (see the Crashlytics history in `docs/architecture.md`). If the source
   has no history, add a table to `db/schema.sql` and delete the old rows in the store query.
4. Add your data to `workflow/collect.js`, next to `crash` and `incidents`. It reads the rows of `panel_state`
   (`panel` and `data`) and gives the answer of the refresh webhook.

Tip: build the nodes in the n8n editor first, then copy them into the template.

## 3. Show the data (Grafana)

1. Add a view `grafana_<name>` to `db/grafana.sql` that turns your `jsonb` into columns. Add it to the `DROP VIEW` and
   `GRANT SELECT` lines.
2. Add a card in `scripts/grafana.mjs` (templates in `grafana/cards`): `card('<key>', [x, y, w, h], …)`. Then
   run `npm run grafana`.
   - The key is the name under which the place of the card is saved for each user. Give a new card its own key, and
     do not change it later.
   - A user who has an own layout gets a new card under the other cards.
   - If the card has an expanded view, put the "← Back to the board" link (`viewUrl __PANEL__ false`) at the top
     left, before the content.
3. Run `docker compose run --rm grafana-init` to update the views of a running Grafana. The setup service puts the
   new dashboard into Grafana when the JSON changes.

## 4. Setup: panel.json and setup.mjs

### The form of the setup page

The setup page (`npm run setup`) builds the form of a panel from `panel.json` → `setup`:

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

- `credential.key` is a key of `credentials` in the same file. Its `fields` are the token inputs (`secret` hides the
  text, `"type": "file"` reads a file).
- A field `key` is a path in the panel's config section (`units.temperature`). The example values of
  `config.example.json` show as placeholders.
- Field types: text (the default, with optional `pattern` and `patternHelp`), `number`, `bool`, `select` (`options`),
  `list` (texts with commas), `json` and `rows` (a table: `columns` are fields; `repeat` copies the value of the row
  above into a new row). A field is necessary unless it has `"required": false`. `default` is the first value.
- Give each field, column and token input a `help` text that says where to find the value, with an example.
- `test/setup-ui.test.mjs` checks that the example config is valid for the fields, that each has a `help` and that
  `fromLink()` understands the `placeholder` of `link`.

`panels/<name>/setup.mjs` has the functions that the form needs:

```js
// Necessary: the data of the n8n credential, from the token inputs and the saved settings.
export const credentialData = (input, config) => ({ name: 'X-Api-Key', value: input.apiKey });
// Optional, with "lookup" in panel.json: checks the token and loads lists. Options are for a field key, or for
// "<rows key>.<column key>". Values fill only empty fields. Throw an Error with a message for the user.
export async function lookup({ values, input, http }) {
  return { message: 'The key works.', options: { city: ['Brno', 'Prague'] }, values: {} };
}
// Optional, with "link" in panel.json: reads values from an address that the user pasted. `row` fills or adds a row
// of a rows field. Return null when the address is not for this panel.
export function fromLink(link) {
  const m = /\/cities\/([^/]+)/.exec(new URL(link).pathname);
  return m && { message: 'Filled the city.', values: { city: m[1] }, row: null };
}
// Optional: changes the settings before they are saved (for example, removes a "/" at the end of a URL).
export const normalize = (config) => config;
```

The token inputs exist only in the request. Do not save them, log them or return them.

### The questions of the terminal wizard

`npm run setup:cli` calls the default export of `panels/<name>/setup.mjs` when the user selects the panel:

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

- `previous` is the panel's earlier config (use it for defaults), `defaults` the section from `config.example.json`.
- `ctx.credential()` lets the user select an existing n8n credential or creates a new one with the data from
  `collect()`. `data` is null when the user selected an existing credential: n8n never gives out a stored secret.
  To call the API anyway, use `ctx.viaCredential({ type, ref, url })`: n8n makes the call itself, through a temporary
  workflow that the wizard deletes, and you get the items of the answer (an array response as its elements).
- `ctx` also has `ask`, `secret` (hidden input), `yes`, `choose` (numbered list), `say` and `http(url, { user, password })`.
- Never write tokens to a file. Return only names and IDs.

## 5. Test

- Add a test in `test/<name>.test.mjs`. `runAll` and `runEach` in `test/harness.mjs` run a Code node with fake n8n
  inputs.
- Add demo data to `test/fixtures/demo-data.json`. The Grafana test runs the queries against it.
- Run `npm test`. It also checks the queries and runs the Grafana queries against the demo data. Then run
  `npm run setup` (to add the panel and its credential) or `npm run deploy`.

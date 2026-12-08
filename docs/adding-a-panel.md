# Adding a panel

A panel lives in `panels/<name>/` and has three parts:

- n8n nodes that fetch the data and save it in Postgres,
- page code that shows it,
- setup questions for `npm run setup`.

## 1. Describe the panel: panel.json

```json
{
  "title": "Weather (Open-Meteo)",
  "order": 4,
  "cardId": "weather",
  "credentials": { "weatherApi": "httpHeaderAuth" },
  "entry": "Weather config",
  "exit": "Store weather",
  "nodes": ["Weather config", "Get weather", "Weather snapshot", "Store weather"]
}
```

| Key | Meaning |
|---|---|
| `title` | Name in the setup wizard. |
| `order` | Position in the wizard and the default order on the page. |
| `cardId` | The `id` of the card in `card.html`. |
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
4. Add your data to `page/collect.js` and `page/render-page.js`, next to `crash` and `incidents`. They read the rows of
   `panel_state` (`panel` and `data`).

Tip: build the nodes in the n8n editor first, then copy them into the template.

## 3. Show the data (page)

1. `card.html`: copy a card from another panel and change the `id`s and the title.
2. `panel.css`: styles for your card only. Use the colour tokens from `page/core.css` (`--green`, `--amber`, `--red`,
   `--muted`, …).
3. `panel.js`: a render function that reads `DATA.<name>`, then `registerPanel({ id: '<cardId>', render: renderX });`.
   Helpers from `page/core.js`: `esc`, `ago`, `full`, `pct`, `n`, `setOpen`, `refresh`.

Note: a panel can be shown only in Grafana, like `panels/googleplay/`. Such a panel has no `cardId` in `panel.json`
and no page files (`card.html`, `panel.css`, `panel.js`); the build skips each missing file. Skip step 4 of section 2
too, and add a view to `db/grafana.sql` and a card to `scripts/grafana.mjs` instead.

## 4. Setup questions: setup.mjs

`scripts/setup.mjs` calls `panels/<name>/setup.mjs` when the user selects the panel:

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
  `collect()`. `data` is null when the user selected an existing credential, so you cannot call the API then.
- `ctx` also has `ask`, `secret` (hidden input), `yes`, `choose` (numbered list), `say` and `http(url, { user, password })`.
- Never write tokens to a file. Return only names and IDs.

## 5. Grafana (optional)

1. Add a view `grafana_<name>` to `db/grafana.sql` that turns your `jsonb` into columns. Add it to the `DROP VIEW` and
   `GRANT SELECT` lines.
2. Add a card or a table in `scripts/grafana.mjs` (templates in `grafana/cards`), then run `npm run grafana`.
3. Run `docker compose run --rm grafana-init` to update the views of a running Grafana.

## 6. Test

- Add a test in `test/<name>.test.mjs`. `runAll` and `runEach` in `test/harness.mjs` run a Code node with fake n8n
  inputs.
- Add demo data to `test/fixtures/demo-data.json` and check the look with `npm run preview`.
- Run `npm test`. It also checks the queries and runs the Grafana queries against the demo data. Then run
  `npm run setup` (to add the panel and its credential) or `npm run deploy`.

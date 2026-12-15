# Board UI

Board UI is the set of shared parts of the widgets. The names are in the [glossary](glossary.md).

- `board/ui/ui.css` has the tokens and the components. Component classes start with `ui-`.
- `board/ui/ui.js` has the Handlebars helpers of the components. It gets the same `context` as
  `board/cards/helpers.js`. The page runs it first.
- A rule that only one widget needs stays in `board/cards/cards.css`, with its own name.

Build widget UI from these components. An element that two or more widgets share goes into Board UI. Do not copy a
rule into `cards.css`.

## Tokens

Each color is written once in `ui.css`, as `light-dark(light, dark)`. The page follows `prefers-color-scheme`. A
widget follows the class `light` or `dark` on its root (the helper `{{mode}}`). Use the tokens. Do not write a hex
color in `cards.css` or `board.css`.

| Token | Use |
| --- | --- |
| `--text`, `--muted`, `--faint` | Text, secondary text, weak text |
| `--line`, `--track`, `--card` | Lines, the track of a bar and the page background, the widget background |
| `--link` | Links and buttons |
| `--good`, `--warn`, `--bad`, `--info`, `--none` | Marks and fills of a tone |
| `--good-ink`, `--warn-ink`, `--bad-ink`, `--none-ink` | Text of a tone on the background of the tone. Use `--bad-ink` for error text |
| `--good-bg`, `--warn-bg`, `--bad-bg`, `--info-bg`, `--none-bg` | Backgrounds of a tone |
| `--on-tone` | Text on a solid tone color |

Type: the system font (`--font`). The sizes are `--fs-xs` (11), `--fs-s` (12), `--fs-m` (13), `--fs-l` (14),
`--fs-num-m` (20), `--fs-num-l` (28) and `--fs-num-xl` (36). The weights are 400, 500 and 600. Text is in sentence case.

Tones are `good`, `warn`, `bad`, `info` and `none`. Components that show a calm state use `calm`, which is green.

## Widget root: `ui-widget`

The root element of every widget, except the notification panel and the time range. It is a column with a gap of 8 px,
a padding of `0 6px 2px` and a vertical scroll. In the detail view (`.open`) the padding is `8px 16px`.

```html
<div class="mdk sla {{mode}} ui-widget ui-opens{{#if (expanded __PANEL__)}} open{{/if}}">
```

`ui-opens` goes on a compact widget that opens its detail view on a click (Pull requests, Incidents, Pipelines). It
gives the widget the full height of its box, the pointer cursor and `container-type: inline-size`. Pipelines sets
`container-type: size` itself.

## Widget title bar: `ui-title-bar`, `ui-title`, `toolLink`

The top line of a widget. The title is on the left. The links to the tools are on the right.

```html
<div class="ui-title-bar"><span class="ui-title one">__TITLE__</span>{{toolLink queueUrl "Jira" "Open the queue in Jira"}}</div>
```

`{{toolLink url text tip}}` prints `<a class="ui-tool-link" … title="tip">text ↗</a>`. It opens a new tab. It escapes all
values. Without a `url` it prints nothing. Without a `tip` the tooltip is "Open in text". Every title bar link uses
this helper. A test checks it.

`{{join " · " app "Crashlytics"}}` joins the parts that are not empty. Use it for the text of a link.

## Back link: `backLink`

The first element of every detail view.

```html
{{#if (expanded __PANEL__)}}{{backLink __PANEL__}}{{/if}}
```

It prints `<div class="ui-back"><a class="ui-link-btn" href="…">← Back to the board</a></div>`. The address is the
current page without `viewPanel`.

## Text button: `ui-link-btn`

A link or a button that looks like text: 12 px, weight 600, link color, underline on hover. Use it for the back link, the
buttons of the header, Refresh and Setup of the notification panel and "✕ Clear". `ui-link-btn muted` is grey. A
button with `aria-pressed="true"` has the text color.

```html
<button class="ui-link-btn" type="button" aria-pressed="false">✥ Edit layout</button>
```

## External link: `extLink`

A block helper for a link to a page outside the board. It adds `target="_blank"` and `rel="noopener"`. The hash can have
`class` and `title`. Without a `url` it prints the content with no link.

```html
{{#extLink url class="one" title="Open the run"}}{{number}}{{/extLink}}
```

## Numbers: `ui-num-l`, `ui-num-m`

The big number (28 px, weight 600) and the medium number (20 px). Add a tone class to color it.

```html
<div class="ui-num-l {{tone}}">{{rate}}</div>
```

## Status dot: `ui-dot`

A round dot of 8 px. Tones: `good`, `warn`, `bad`, `info`, `none`. Build states: `succeeded`, `failed`, `running`,
`expired`, `partial` and `canceled`. Without a class the dot takes the custom property `--c` of itself or of its
parent. A widget uses `--c` for its own colors, for example the status colors of the incidents.

```html
<span class="ui-dot {{build_state}}"></span>
```

## Status chip: `ui-chip`

A small word on a tone: Draft, partial, a reviewer vote, a pipeline name. Tones: `good`, `warn`, `bad`, `info`, `none`.

```html
<span class="ui-chip warn">partial</span>
```

## Filter chip: `ui-filter`

One look for every filter group: an outlined grey chip. The selected chip is blue. The selected state is
`aria-checked="true"`, `aria-pressed="true"` or the class `on`. The class `off` fades a chip that cannot be selected.
The script of the widget keeps the behavior. A group of chips is `ui-filters`.

The count inside is `<b class="ui-filter-n {{tone}}">`. It keeps the color of its tone, also when the chip is selected.

```html
<div class="ui-filters" role="group"><button type="button" class="ui-filter" aria-pressed="false">Failed <b class="ui-filter-n bad">4</b></button></div>
```

## Count row: `ui-count-row`, `ui-count`, `ui-count-time`

A row with a count badge, a label and an optional time on the right. Tones: `bad`, `warn` and `calm`. A calm row shows a
green ✓ and a muted label.

```html
<a class="ui-count-row bad" href="…"><span class="ui-count">2</span><span class="one">breached · SD-1</span><span class="ui-count-time">3h over</span></a>
```

## Headline: `ui-headline`

A big number with its label. An optional muted note goes on the right.

```html
<a class="ui-headline" href="…"><b class="ui-num-l">3</b><span class="ui-headline-label">my PRs</span><i class="ui-headline-note">in 2 repos</i></a>
```

## Tile: `ui-tile` (helper `tile`)

A block on the right of a compact widget: how many things wait for you, and the next one. The helper `tile` makes it, so
every tile has the same parts in the same order, in every widget and state:

1. Head: the number and its label. The label stays the same at 0 ("0 need my review").
2. Detail (optional): the next thing to act on, at most 2 lines. When nothing waits, a calm text ("Nobody waits for you").
3. Status (optional): a short line in a tone, for example red when it is late ("waits 14 days", "2 at the time limit").
4. Foot (optional): a total at the bottom, with a line above it ("All teams 13").

Tones: `warn` (something waits) and `calm` (green, nothing waits). The widget helper gives the model:

```hbs
{{tile tile (viewUrl __PANEL__ true) class="pt pt-review"}}
```

```js
{ n: 4, label: 'need my review', tone: 'warn', tip: 'Open the PRs that need my review',
  detail: 'Add the dark theme · Ann', detailTip: '…', status: 'waits 14 days', statusTone: 'bad',
  foot: { label: 'All teams', value: 13 } }
```

The Pull requests widget (reviews that I owe) and the Incidents widget (unassigned incidents) use it.

The count rows, the headline and the tile get smaller in a widget that is 380 px wide or less.

## Stacked bar: `ui-bar`

A bar of 8 px with a track. Each child is a segment. Its color is a tone class (`good`, `warn`, `bad`, `info`, `none`) or
`--c`. The class `gap` puts 2 px between the segments.

```html
<div class="ui-bar"><span class="good" style="width:12%"></span><span class="info" style="width:73%"></span></div>
```

## Detail view: `ui-view-bar`, `ui-updated`, `ui-row`, `ui-row-head`, `ui-row-empty`

`ui-view-bar` is the toolbar above the table. `ui-updated` is the "updated X ago" text on its right.

A table row is a grid. `ui-row` sets the padding, the bottom line, bold links and `.r` for a right-aligned cell. The widget
sets the columns with its own class. `ui-row-head` is the header of a section (12 px, weight 600, muted). `ui-row-empty`
says that a section has no rows. On a narrow screen (up to 760 px) a row becomes two columns and the header goes away.

```html
<div class="inc-t ui-row ui-row-head"><span>Mine (2)</span><span>Status</span><span>Priority</span><span class="r">Time to resolution</span></div>
<div class="inc-t ui-row">…</div>
<div class="ui-row-empty">No incidents for you.</div>
```

## More and error lines: `ui-more`, `ui-error`

`ui-more` is a muted line such as "+3 more". `ui-error` is a line with error text, such as "⚠ conflicts".

```html
<div class="ui-more">+3 more</div>
<div class="ui-error">⚠ Quota exceeded</div>
```

## Not in Board UI

These parts belong to one widget: the time range, the pipeline ring, the Google Play stepper and logo, the Crashlytics
graphs, the notification items and the sprint stage layout.

# Board UI

Board UI is the set of shared parts of the widgets. The names are in the [glossary](glossary.md).

- `board/ui/ui.css` has the tokens and the components. Component classes start with `ui-`.
- `board/ui/ui.js` has the Handlebars helpers of the components. It gets the same `context` as
  `board/cards/helpers.js`. The page runs it first.
- `board/ui/icons.js` and `board/ui/parts.js` are ES modules for the page of the board (not for the widget templates). They
  draw the icons and build the DOM of the edit mode and of the side panels.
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
buttons of the header, Refresh of the notification panel and "✕ Clear". `ui-link-btn muted` is grey. A
button with `aria-pressed="true"` has the text color.

```html
<button class="ui-link-btn" type="button" aria-pressed="false">✎ Edit board</button>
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

A small word on a tone: Draft, partial, a reviewer vote, a pipeline name. Tones: `good`, `warn`, `bad`, `info`, `none`. It works in a widget
and on the page of the board (the change count of the edit bar).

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

## The page of the board: edit mode, panels and forms

These parts are for the page of the board, not for the inside of a widget. They use the tokens of `:root`. A script draws
every icon (`icon(name)` of `board/ui/icons.js`): no template has an `<svg>`. The builders are in `board/ui/parts.js`.

| Class | Builder | Use |
| --- | --- | --- |
| `ui-icon` | `icon(name)` | An icon of 16 px that has the color of the text. Names: grip, pencil, trash, plus, x, check, warning, chevron, chevron-down, arrow-up, arrow-down, search, upload, gear. |
| `ui-icon-btn` | `iconBtn({ icon, title, cls, onClick })` | A button of 28 px with only an icon. `title` is the tooltip. `danger` makes the hover red. |
| `ui-icon-btn grip` | `gripHandle({ title })` | The drag handle of a widget. It looks like an icon button, but it is a `span`: Gridstack starts no drag on a `button`. |
| `ui-btn` | `btn({ text, kind, icon, onClick })` | A text button. `kind`: empty, `primary`, `danger` or `ghost`. |
| `editbar` | | The bar of the edit mode, under the header. It has the title, the hint, the change count (`ui-chip warn`), **Discard** (`ui-btn-ghost`) and **Save** (`ui-btn-primary`). With changes, Discard shows a question in the bar (`editbar-confirm`, red): "Discard N changes?", **Keep editing** and **Discard**. Escape is Keep editing. |
| `ui-toolbar` | `toolbar(...buttons)` | The toolbar on the corner of a widget. It shows only in edit mode (`body.editing`). |
| `ui-confirm` | `confirmOverlay({ title, text, onConfirm, onCancel })` | The question on top of a widget, for example before it is removed. It shows an error inside itself. |
| `ui-popover`, `ui-search`, `ui-pick` | `popover({ anchor, content })` | A list under a button, for example the Add widget list. It closes on Escape and on a click outside. |
| `ui-menu`, `ui-menu-item`, `ui-menu-foot` | `menu({ trigger, items, footer, align })` | A dropdown under a button, aligned to its right edge (`align: 'left'`, `ui-menu-left`: the left edge): icon, label, one line of help, and a muted footer line. Arrow keys move, Escape closes and returns the focus. The Board menu in the header uses it. An item can also be `disabled` (a muted line, for example the name of the user), or have `checked` (a check mark, `ui-menu-check`), `chips` (a list of `ui-chip` on the right, `ui-menu-chips`; `ui-menu-clear` is the muted text when there is nothing to count) and `key` (a muted key hint, `ui-menu-key`), and `{ sep: true }` is a divider. The tab switcher uses them. |
| `ui-add-tile` | `addTile({ onClick })` | The dashed box "Add widget" at the end of the board. |
| `ui-logo` | `kindLogo(badge)` | The coloured square with the badge text of a widget kind. |
| `ui-sheet` | | The side panel of 460 px. Parts: `ui-sheet-head`, `ui-sheet-body`, `ui-sheet-foot`, and `ui-sec` (a section with an `h4`). |
| `ui-field`, `ui-label`, `ui-input`, `ui-help` | | A form field: the label, the input, and the help text below it. |
| `ui-ok` | | The green line "✓ Uses your … connection". |
| `ui-checks`, `ui-check` | | A checklist in a box. Use `ui-segs` for a choice of two or three values. |
| `ui-fold` | | A folded group (`<details>`), for example Alert limits. |
| `ui-limits` | | A grid of label and number. |
| `ui-drop` | | A box to drop a file or select it. |
| `ui-spin`, `ui-busy` | | A spinner, and a line with a spinner and a text such as "Syncing the first data…". |
| `preview-slot`, `preview-tag` | | The outline and the tag PREVIEW or EDITING on the widget that shows unsaved settings. |

On a tablet or a phone (up to 1099 px) the grip is hidden: the widgets can be edited, added and removed, not moved.

## Reviewer chips, build cell, run ring and run rows: `rvs`, `bld`, `ring`, `prun`

Shared by Pull requests, GitHub pull requests, Pipelines and GitHub Actions. `rvs` is a row of `ui-chip` (helper `votes`),
`bld` is a status dot with the text of the build (helper `buildText`). The ring (`ring`, `ring-side`, `ring-fail`) and the run rows
(`prun`) belong to a root with the class `pipes`. Their script is `board/ui/runs.js`: a widget loads it with
`uiScript('runs.js')` (`scripts/card-kit.mjs`) and gives the columns of the helper `pipeStats` (`tool` names the tool of the link).
These classes keep their old names and are the next to get the `ui-` prefix.

## Not in Board UI

These parts belong to one widget: the time range, the pipeline ring, the Google Play stepper and logo, the Crashlytics
graphs, the notification items and the sprint stage layout.

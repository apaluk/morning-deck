// Board UI: the Handlebars helpers of the shared parts of the widgets (docs/ui.md). The page runs this before
// board/cards/helpers.js, with the same `context` (context.handlebars is the Handlebars instance). Plain JS, no imports.
const hb = context.handlebars;
const esc = (v) => hb.escapeExpression(v === null || v === undefined ? '' : v);

// {{toolLink url "Jira" "Open the queue in Jira"}}: a link in the title bar to the tool that holds the data. It opens
// in a new tab, always ends with ↗ and always has a tooltip (the default is "Open in <text>"). No url: nothing.
hb.registerHelper('toolLink', (url, text, tip) => {
  if (!url) return '';
  const title = typeof tip === 'string' && tip ? tip : 'Open in ' + text;
  return new hb.SafeString(`<a class="ui-tool-link" href="${esc(url)}" target="_blank" rel="noopener" title="${esc(title)}">${esc(text)} ↗</a>`);
});

// {{join " · " app "Crashlytics"}}: the parts that are not empty, with the separator between them (for the text of a tool link)
hb.registerHelper('join', (sep, ...parts) => parts.slice(0, -1).filter((p) => p !== null && p !== undefined && p !== '').join(sep));

// {{backLink __PANEL__}}: the link at the top of every detail view. It goes back to the board (the address without viewPanel).
// It uses the helper viewUrl of helpers.js, which exists when the widget is drawn.
hb.registerHelper('backLink', (id) => new hb.SafeString(`<div class="ui-back"><a class="ui-link-btn" href="${esc(hb.helpers.viewUrl(id, false))}">← Back to the board</a></div>`));

// {{tile t href class="…"}}: the tile of a widget, the same parts in every widget and state (docs/ui.md). t is
// { n, label, tone, tip, detail, detailTip, status, statusTone, foot: { label, value } }. Only n and label are needed.
// head: the number and its label. detail: the next thing to act on, or a calm text (2 lines at most). status: a short line
// in a tone (for example red: late). foot: a total at the bottom, with a line above it.
hb.registerHelper('tile', (t, href, options) => {
  if (!t) return '';
  const cls = options && options.hash && options.hash.class ? ' ' + esc(options.hash.class) : '';
  const attr = (name, v) => (v ? ` ${name}="${esc(v)}"` : '');
  let html = `<a class="ui-tile ${esc(t.tone || 'calm')}${cls}"${attr('href', href)}${attr('title', t.tip)}>`
    + `<span class="ui-tile-head"><b class="ui-num-l">${esc(t.n)}</b><span class="ui-tile-label">${esc(t.label)}</span></span>`;
  if (t.detail) html += `<span class="ui-tile-detail"${attr('title', t.detailTip)}>${esc(t.detail)}</span>`;
  if (t.status) html += `<span class="ui-tile-status${t.statusTone ? ' ' + esc(t.statusTone) : ''}">${esc(t.status)}</span>`;
  if (t.foot) html += `<span class="ui-tile-foot"><span>${esc(t.foot.label)}</span><b>${esc(t.foot.value)}</b></span>`;
  return new hb.SafeString(html + '</a>');
});

// {{#extLink url class="one" title="…"}}…{{/extLink}}: a link to a page outside the board, in a new tab. Without a url the
// block is printed as it is, with no link (a row whose data has no address).
hb.registerHelper('extLink', function (url, options) {
  const inner = options.fn(this);
  if (!url) return inner;
  const { class: cls, title } = options.hash;
  return `<a href="${esc(url)}" target="_blank" rel="noopener"${cls ? ` class="${esc(cls)}"` : ''}${title ? ` title="${esc(title)}"` : ''}>${inner}</a>`;
});

// Builds the morning message for Microsoft Teams from the rows of the brief (Message items runs the brief query of
// the dashboard, scripts/cards.mjs → messageSql). Send to Teams posts the card to the webhook of a Teams workflow.
// - At the message time (Message time, Monday to Friday): no message on a day of message.skipDates, and no message
//   on a quiet day (no red or amber item). No output item means that Send to Teams does not run.
// - From the setup page (Message webhook, "Send a test message"): always a message, so the user sees that the webhook works.
const CONFIG = __CONFIG__;
const M = CONFIG.message ?? {};

let test = false;
try { test = $('Message webhook').isExecuted === true; } catch { /* the node did not run */ }

const rows = $input.all().map((i) => i.json);
const failed = rows.find((r) => r && r.error);
if (failed) throw new Error('The notification query failed: ' + (failed.error.message ?? failed.error));
const items = rows.filter((r) => r && r.title);

// The date of today in the time zone of the user (the sync gives `now` as the wall clock there), as in message.skipDates: 2026-12-24
const now = new Date();
const two = (n) => String(n).padStart(2, '0');
const today = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
// A quiet day: nothing in the list is red or amber (verdict is the same in each row, computed over all items)
const quiet = !items.length || items[0].verdict === 'good';
if (!test && ((M.skipDates ?? []).includes(today) || quiet)) return [];

const total = Number(items[0]?.total ?? 0);
const hour = now.getHours();
const greeting = hour < 12 ? 'Good morning.' : hour < 18 ? 'Good afternoon.' : 'Good evening.';
const count = total === 0 ? 'Nothing needs you.' : total === 1 ? '1 thing needs you.' : `${total} things need you.`;
const COLOR = { bad: 'Attention', warn: 'Warning', good: 'Good', info: 'Accent' };
const WORD = { bad: 'Needs attention', warn: 'Watch', good: 'Healthy' };
const link = (url) => (/^https?:\/\//.test(url ?? '') ? url : null);

const body = [
  { type: 'TextBlock', text: `${greeting} ${count}`, size: 'Large', weight: 'Bolder', wrap: true },
];
if (items.length) {
  const verdict = items[0].verdict ?? 'good';
  body.push({ type: 'TextBlock', text: `Overall health: ${WORD[verdict] ?? verdict}`, color: COLOR[verdict] ?? 'Default', weight: 'Bolder', spacing: 'None', wrap: true });
}
for (const item of items) {
  const block = {
    type: 'Container', spacing: 'Medium',
    items: [
      { type: 'TextBlock', text: `${item.icon ?? '•'} ${item.title}`, color: COLOR[item.tone] ?? 'Default', weight: 'Bolder', wrap: true },
      ...(item.sub ? [{ type: 'TextBlock', text: String(item.sub), isSubtle: true, spacing: 'None', wrap: true }] : []),
    ],
  };
  // a click on the item opens the incident, the pull request or the build
  if (link(item.url)) block.selectAction = { type: 'Action.OpenUrl', url: item.url };
  body.push(block);
}
if (total > items.length) body.push({ type: 'TextBlock', text: `+${total - items.length} more, less urgent`, isSubtle: true, wrap: true });
if (test) body.push({ type: 'TextBlock', text: 'This is a test from the Morning Deck setup page.', isSubtle: true, size: 'Small', separator: true, wrap: true });

const card = {
  $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
  body,
  ...(link(M.dashboardUrl) ? { actions: [{ type: 'Action.OpenUrl', title: 'Open the board', url: M.dashboardUrl }] } : {}),
};
// The form that the Teams workflow "Send webhook alerts to a chat" (or channel) reads: one card as an attachment
return [{ json: { test, items: items.length, total, message: { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: card }] } } }];

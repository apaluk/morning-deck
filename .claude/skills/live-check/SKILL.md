---
name: live-check
description: Checks a changed widget on the live board at http://localhost:3000 after `npm run redeploy`. Use as the last step of each change to a widget, a view, the brief or the board, before you say "done".
---

# Live check

A passing test is not a live check. The check is **green** only when each step below passes for each changed widget.

1. Find the widget key. Each widget is a `.grid-stack-item` with `gs-id` = the widget id (`crash-all`, `prs`, `play`;
   the notification panel is `brief`). A widget shows only on its own tab. Get the tabs and the widgets with
   `fetch('/api/board?tab=<id>')` (`tabs`, `cards[].key`, `cards[].kind`).
2. Open `http://localhost:3000/?tab=<tab id>` in the browser pane and run [check.js](check.js) with `javascript_tool`.
   Put the keys in `KEYS` and the new elements of the change in `EXPECT` (CSS selectors).
   Green: each widget has `found`, `w` and `h` above 0, `err` null, `empty` false (or the empty state is correct for
   the data), and each `EXPECT` selector is `visible`.
3. Open `/?tab=<tab id>&viewPanel=panel-<key>` and run the script again with the same `KEYS`. Green: `back` is true
   (the "← Back to the board" link at the top left).
4. For a layout change: `resize_window` with the presets `mobile` and `tablet`, reload, and run step 2 again. Then
   `resize_window` with the preset `desktop`.
5. When a step is red: read `read_console_messages` (`onlyErrors`), fix the cause, `npm test`, `npm run redeploy`,
   and start again at step 2.

Report the result of each step in one line. Name a red step, and do not call the change done.

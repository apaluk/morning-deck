// The widget of the sprint: the query, the template and the script (scripts/cards.mjs builds the cards from it). The
// query reads only the views of view.sql and gets the settings of its widget as $1. See integrations/incidents/card.mjs for
// the parts.
import { SETTINGS, fileReader, pick } from '../../scripts/card-kit.mjs';

const read = fileReader(import.meta.url);

/** The name of the integration in board_errors and board_updates (view.sql). */
export const name = 'Sprint';
// The filter of the sprint card: [value, name]. The chips (sprint.hbs) set the variable `platform`.
// 'mine': the tickets assigned to the owner of the Jira credential, on all platforms.
const PLATFORMS = [['all', 'All'], ['android', 'Android'], ['ios', 'iOS'], ['bff', 'BFF'], ['mine', 'Mine']];

/** The variables of the queries of this integration: [value, name] options and the default (scripts/cards.mjs → VARS). */
export const vars = { platform: { options: PLATFORMS, default: 'all' } };

/** The widget kinds (setup.widgets in panel.json). See integrations/incidents/card.mjs. */
export const kinds = {
  sprint: {
    size: [9, 6],
    order: 6,
    card: () => ({
      sql: `
SELECT s.platform, s.tickets, s.unestimated, s.sprint, s.sprint_url,
       s.sp_planned, s.sp_done, s.sp_in_progress, s.sp_open,
       s.open_tickets, s.open_sp, s.progress_tickets, s.progress_sp, s.review_tickets, s.review_sp, s.test_tickets, s.test_sp, s.done_tickets, s.done_sp,
       CASE WHEN s.end_at IS NULL THEN NULL ELSE to_char(s.end_at AT TIME ZONE 'UTC', 'FMDD Mon') END AS end_text,
       CASE WHEN s.end_at IS NULL THEN NULL ELSE GREATEST(0, ceil(extract(epoch FROM s.end_at - now()) / 86400))::int END AS days_left,
       CASE WHEN s.sp_planned > 0 THEN round(100 * s.sp_done / s.sp_planned) END AS done_pct,
       CASE WHEN s.sp_planned > 0 THEN round(100 * s.sp_in_progress / s.sp_planned) END AS progress_pct,
       CASE WHEN s.truncated THEN 'yes' END AS truncated,
       ${PLATFORMS.map(([v]) => `(SELECT tickets FROM board_sprint_summary WHERE platform = '${v}' AND jql = s.jql) AS ${v}_tickets`).join(', ')},
       round(extract(epoch FROM s.generated_at) * 1000) AS updated_ms
FROM board_sprint_summary s
WHERE s.platform = '\${platform}' AND ${pick(SETTINGS, 'boards', [['jql', 's.jql']])}`,
      file: 'sprint.hbs', opts: { title: 'Sprint · {{sprint}}', emptyTitle: 'Sprint', empty: 'No sprint data yet.', afterRender: read('sprint.js') },
    }),
  },
};

// The widget of the pull requests: the query, the template and the script (scripts/cards.mjs builds the cards from it).
// The query reads only the views of view.sql and gets the settings of its widget as $1. See integrations/incidents/card.mjs
// for the parts.
import { SETTINGS, fileReader, pick } from '../../scripts/card-kit.mjs';

const read = fileReader(import.meta.url);

/** The name of the integration in board_errors and board_updates (view.sql). */
export const name = 'Pull requests';
// Target branches that the PR table does not show
const DEFAULT_BRANCHES = ['develop', 'main', 'master'];

/** The widget kinds (setup.widgets in panel.json). See integrations/incidents/card.mjs. */
export const kinds = {
  prs: {
    size: [5, 5],
    order: 2,
    detail: true,
    card: () => ({
      sql: `
SELECT repo, list, title, url, author, is_draft, has_conflicts,
       CASE WHEN target_branch = ANY (ARRAY[${DEFAULT_BRANCHES.map((b) => `'${b}'`).join(', ')}]) THEN NULL ELSE NULLIF(target_branch, '') END AS target,
       build_state, failed_step, build_url, unresolved_comments, comments, reviewer_votes, action, ready, problem, changes_requested,
       (list = 'review' AND needs_me AND NOT is_draft) AS to_review,
       round(extract(epoch FROM last_push_at) * 1000) AS push_ms, round(extract(epoch FROM created_at) * 1000) AS created_ms,
       round(extract(epoch FROM generated_at) * 1000) AS updated_ms
FROM board_prs
WHERE ${pick(SETTINGS, 'repos', [['org', 'board_prs.org'], ['project', 'board_prs.project'], ['label', 'board_prs.repo']])}
ORDER BY repo_pos, list, CASE WHEN list = 'review' THEN created_at END NULLS LAST, last_push_at DESC NULLS LAST`,
      file: 'prs.hbs', opts: { title: 'Pull requests', empty: 'No open pull requests for you.', afterRender: read('pr-actions.js') },
    }),
  },
};

// The widgets of GitHub: the queries, the templates and the scripts (scripts/cards.mjs builds the cards from it). The queries
// read only the views of view.sql and get the settings of their widget as $1. See integrations/incidents/card.mjs for the parts.
import { SETTINGS, count, lim, pick, rangeName, uiScript } from '../../scripts/card-kit.mjs';

/** The name of the integration in board_errors and board_updates (view.sql). */
export const name = 'GitHub';
const GH_ACTIONS_TITLE = 'GitHub Actions{{#if names}} · {{names}}{{/if}}';

/** The widget kinds (setup.widgets in panel.json). See integrations/incidents/card.mjs. */
export const kinds = {
  'gh-prs': {
    size: [5, 5],
    order: 8,
    detail: true,
    card: () => ({
      sql: `
SELECT repo, owner, repo_name, grp, number, title, url, author, is_draft, mergeable = 'CONFLICTING' AS has_conflicts, review_decision, waits_for_me,
       unresolved_comments, build_state, failed_check, failed_check_url, reviewer_votes, ${lim('reviewWaitHours', 24)} AS review_wait_hours,
       round(extract(epoch FROM created_at) * 1000) AS created_ms, round(extract(epoch FROM updated_at) * 1000) AS updated_ms,
       round(extract(epoch FROM COALESCE(requested_at, created_at)) * 1000) AS requested_ms, round(extract(epoch FROM generated_at) * 1000) AS synced_ms
FROM board_gh_prs
WHERE ${pick(SETTINGS, 'repos', [['owner', 'board_gh_prs.owner'], ['repo', 'board_gh_prs.repo_name']])}
ORDER BY repo_pos, CASE grp WHEN 'mine' THEN 1 WHEN 'review' THEN 2 WHEN 'other' THEN 3 ELSE 4 END, updated_at DESC`,
      file: 'gh-prs.hbs', opts: { title: 'GitHub · pull requests', empty: 'No open pull requests.' },
    }),
  },
  'gh-actions': {
    size: [5, 5],
    order: 9,
    detail: true,
    range: 'the workflows',
    card: () => ({
      // The same columns as the Pipelines widget (helper pipeStats): a workflow is a pipeline, a run has a commit and no failed step
      sql: `
SELECT w.label AS pipeline, w.url, NULL AS project_url, 'GitHub' AS tool, w.owner AS org, w.repo AS project,
       ${lim('failWarn', 0.1)} AS fail_warn, ${lim('failBad', 0.25)} AS fail_bad, ${rangeName} AS range_text,
       r.run_id, r.number, r.result, false AS partial, COALESCE(r.run_branch, w.branch) AS branch, r.requested_by, r.duration_s, r.url AS run_url,
       left(r.commit_sha, 7) AS commit_short, r.commit_message, r.requested_by AS commit_author,
       'https://github.com/' || w.owner || '/' || w.repo || '/commit/' || r.commit_sha AS commit_url,
       NULL AS failed_step, r.title AS failed_message,
       ${count(SETTINGS, 'workflows')} > 1 AS many,
       round(extract(epoch FROM r.finished_at) * 1000) AS finished_ms, round(extract(epoch FROM w.generated_at) * 1000) AS updated_ms
FROM board_gh_workflows w
LEFT JOIN board_gh_runs r ON r.owner = w.owner AND r.repo = w.repo AND r.workflow = w.workflow AND r.branch IS NOT DISTINCT FROM w.branch
                         AND r.finished_at > now() - interval '\${range}'
WHERE ${pick(SETTINGS, 'workflows', [['owner', 'w.owner'], ['repo', 'w.repo'], ['workflow', 'w.workflow'], ['branch', 'w.branch']])}
ORDER BY r.finished_at DESC NULLS LAST, w.label`,
      file: 'gh-actions.hbs', opts: { title: GH_ACTIONS_TITLE, emptyTitle: 'GitHub Actions', empty: 'No workflows selected yet.', afterRender: uiScript('runs.js') },
    }),
  },
};

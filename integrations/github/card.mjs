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
      // One row for each selected repository without an open PR too (number is NULL): the GitHub link of the title bar and
      // the count of the repositories need the selection, also when no PR is open.
      sql: `
SELECT COALESCE(p.repo, NULLIF(sel.label, ''), sel.repo) AS repo, sel.owner, sel.repo AS repo_name, p.grp, p.number, p.title, p.url, p.author,
       p.is_draft, p.mergeable = 'CONFLICTING' AS has_conflicts, p.review_decision, p.waits_for_me, p.unresolved_comments, p.build_state,
       p.failed_check, p.failed_check_url, p.reviewer_votes, ${lim('reviewWaitHours', 24)} AS review_wait_hours,
       round(extract(epoch FROM p.created_at) * 1000) AS created_ms, round(extract(epoch FROM p.updated_at) * 1000) AS updated_ms,
       round(extract(epoch FROM COALESCE(p.requested_at, p.created_at)) * 1000) AS requested_ms,
       (SELECT round(extract(epoch FROM max(generated_at)) * 1000) FROM board_gh_sync) AS synced_ms
FROM ROWS FROM (jsonb_to_recordset(COALESCE(${SETTINGS}->'repos', '[]'::jsonb)) AS (owner text, repo text, label text)) WITH ORDINALITY AS sel(owner, repo, label, pos)
LEFT JOIN board_gh_prs p ON lower(p.owner) = lower(sel.owner) AND p.repo_name = sel.repo
ORDER BY sel.pos, CASE p.grp WHEN 'mine' THEN 1 WHEN 'review' THEN 2 WHEN 'other' THEN 3 ELSE 4 END, p.updated_at DESC`,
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

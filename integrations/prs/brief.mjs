// The notifications of the pull requests, for the notification panel and the morning message (scripts/cards.mjs → briefSql).
// See integrations/incidents/brief.mjs for the parts: ctes (WITH parts, names unique on the whole brief, they can read the
// widgets `w`: id, kind, settings s, place pos) and items (SELECTs with the columns of the brief items). The items read
// only the views of view.sql and run as board_ro.
import { dayCount, daysAgo, wholeDays, pick } from '../../scripts/card-kit.mjs';

// A PR of mine without a push for STALE_DAYS days is stale; a draft is old after DRAFT_DAYS days.
const STALE_DAYS = 5;
const DRAFT_DAYS = 14;

export const ctes = [
  `prs AS (
  SELECT p.*, w.id AS widget, w.pos FROM board_prs p
  JOIN w ON w.kind = 'prs' AND ${pick('w.s', 'repos', [['org', 'p.org'], ['project', 'p.project'], ['label', 'p.repo']])}
)`,
  `review AS (
  SELECT widget, pos, count(*) AS n, (array_agg(title ORDER BY created_at))[1] AS oldest, min(created_at) AS since
  FROM prs WHERE list = 'review' AND needs_me AND NOT is_draft GROUP BY widget, pos
)`,
  `comments AS (
  SELECT widget, pos, count(*) AS n, (array_agg(title ORDER BY unresolved_comments DESC, last_push_at))[1] AS top, max(unresolved_comments) AS most
  FROM prs WHERE list = 'mine' AND NOT is_draft AND unresolved_comments > 0 GROUP BY widget, pos
)`,
  `changes AS (
  SELECT widget, pos, count(*) AS n, (array_agg(title ORDER BY last_push_at))[1] AS oldest
  FROM prs WHERE list = 'mine' AND NOT is_draft AND changes_requested GROUP BY widget, pos
)`,
  `stale AS (
  SELECT widget, pos, count(*) AS n, (array_agg(title ORDER BY last_push_at))[1] AS oldest
  FROM prs WHERE list = 'mine' AND NOT is_draft AND approvals = 0 AND NOT changes_requested
    AND last_push_at < now() - interval '${STALE_DAYS} days' GROUP BY widget, pos
)`,
  `drafts AS (
  SELECT widget, pos, count(*) AS n, (array_agg(title ORDER BY created_at))[1] AS oldest, min(created_at) AS since
  FROM prs WHERE list = 'mine' AND is_draft AND created_at < now() - interval '${DRAFT_DAYS} days' GROUP BY widget, pos
)`,
];

export const items = [
  `SELECT 1, '✕', 'package-x', 'Build failed: ' || title, repo || ' · ' || COALESCE(failed_step, 'see the build'), COALESCE(build_url, url), 'bad', 0,
         widget, 'pr-build:' || concat_ws('/', org, project, pr_id), 0, pos
  FROM prs WHERE list = 'mine' AND build_state = 'failed' AND NOT is_draft`,
  `SELECT 1, '⚠', 'git-merge-conflict', 'Merge conflict: ' || title, concat_ws(' · ', repo, target_branch), url, 'bad', 0,
         widget, 'pr-conflict:' || concat_ws('/', org, project, pr_id), 0, pos
  FROM prs WHERE list = 'mine' AND has_conflicts AND NOT is_draft`,
  `SELECT 3, '✓', 'git-merge', 'Merge “' || title || '”', repo || ' · ' || approvals || ' approvals', url, 'good', 0,
         widget, 'pr-ready:' || concat_ws('/', org, project, pr_id), 0, pos
  FROM prs WHERE list = 'mine' AND ready`,
  `-- Severities of the PR items: a failed build (1) blocks the merge. Changes asked by a reviewer, unresolved comments
  -- and a review request older than 2 days (2) wait for me. A newer review request and a PR ready to merge (3) can wait.
  SELECT 2, '↺', 'pencil-line', CASE WHEN n = 1 THEN '1 pull request waits for your changes' ELSE n || ' pull requests wait for your changes' END,
         'A reviewer asked for changes · oldest: ' || oldest, NULL, 'warn', 0, widget, 'pr-changes', 0, pos
  FROM changes WHERE n > 0`,
  `SELECT 2, '✎', 'message-square-more', CASE WHEN n = 1 THEN '1 pull request has unresolved comments' ELSE n || ' pull requests have unresolved comments' END,
         top || ' · ' || most || ' open', NULL, 'warn', 0, widget, 'pr-comments', 0, pos
  FROM comments WHERE n > 0`,
  `SELECT CASE WHEN since < now() - interval '2 days' THEN 2 ELSE 3 END, '◉', 'eye',
         CASE WHEN n = 1 THEN '1 pull request waits for your review' ELSE n || ' pull requests wait for your review' END,
         'Oldest: ' || oldest || ' · ' || ${daysAgo('since')}, NULL, 'warn', 0, widget, 'pr-review', 0, pos
  FROM review WHERE n > 0`,
  `SELECT 3, '◷', 'clock', CASE WHEN n = 1 THEN '1 pull request has had no push for ${STALE_DAYS} days' ELSE n || ' pull requests have had no push for ${STALE_DAYS} days' END,
         'Oldest: ' || oldest, NULL, 'warn', 0, widget, 'pr-stale', 0, pos
  FROM stale WHERE n > 0`,
  `SELECT 4, '✎', 'git-pull-request-draft', CASE WHEN n = 1 THEN '1 draft older than ${DRAFT_DAYS} days' ELSE n || ' drafts older than ${DRAFT_DAYS} days' END,
         oldest || ' · ' || ${dayCount(wholeDays('since'))} || ' old', NULL, 'info', 0, widget, 'pr-drafts', 0, pos
  FROM drafts WHERE n > 0
`,
];

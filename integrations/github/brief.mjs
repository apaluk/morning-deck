// The notifications of GitHub, for the notification panel and the morning message (scripts/cards.mjs → briefSql).
// See integrations/incidents/brief.mjs for the parts: ctes (WITH parts, names unique on the whole brief, they can read the
// widgets `w`: id, kind, settings s, place pos) and items (SELECTs with the columns of the brief items). The items read
// only the views of view.sql and run as board_ro.
import { daysAgo, lim, pick } from '../../scripts/card-kit.mjs';

export const ctes = [
  `ghprs AS (
  SELECT p.*, w.id AS widget, w.pos, ${lim('reviewWaitHours', 24, 'w.s')} AS wait_hours FROM board_gh_prs p
  JOIN w ON w.kind = 'gh-prs' AND ${pick('w.s', 'repos', [['owner', 'p.owner'], ['repo', 'p.repo_name']])}
)`,
  `ghreview AS (
  SELECT widget, pos, count(*) AS n, (array_agg(title ORDER BY requested_at))[1] AS oldest, min(requested_at) AS since
  FROM ghprs WHERE grp = 'review' AND requested_at < now() - interval '1 hour' * wait_hours GROUP BY widget, pos
)`,
  `ghchanges AS (
  SELECT widget, pos, count(*) AS n, (array_agg(title ORDER BY updated_at))[1] AS oldest
  FROM ghprs WHERE grp = 'mine' AND NOT is_draft AND review_decision = 'CHANGES_REQUESTED' GROUP BY widget, pos
)`,
  `ghlast AS (
  SELECT DISTINCT ON (w.id, r.owner, r.repo, r.workflow, r.branch) w.id AS widget, w.pos, r.*
  FROM board_gh_runs r
  JOIN w ON w.kind = 'gh-actions' AND ${pick('w.s', 'workflows', [['owner', 'r.owner'], ['repo', 'r.repo'], ['workflow', 'r.workflow'], ['branch', 'r.branch']])}
  ORDER BY w.id, r.owner, r.repo, r.workflow, r.branch, r.finished_at DESC
)`,
];

export const items = [
  `SELECT 1, '✕', 'package-x', 'Checks failed: ' || title, repo || ' · ' || COALESCE(failed_check, 'see the checks'), COALESCE(failed_check_url, url), 'bad', 0,
         widget, 'gh-checks:' || concat_ws('/', owner, repo_name, number), 0, pos
  FROM ghprs WHERE grp = 'mine' AND build_state = 'failed' AND NOT is_draft`,
  `SELECT 1, '✕', 'circle-x', label || ': the newest run failed', concat_ws(' · ', run_branch, title), url, 'bad', 0,
         widget, 'gh-run:' || concat_ws('/', owner, repo, workflow, branch), 0, pos
  FROM ghlast WHERE result = 'failed'`,
  `SELECT 2, '◉', 'eye', CASE WHEN n = 1 THEN '1 pull request waits for your review' ELSE n || ' pull requests wait for your review' END,
         'Oldest: ' || oldest || ' · ' || ${daysAgo('since')}, NULL, 'warn', 0, widget, 'gh-review', 0, pos
  FROM ghreview WHERE n > 0`,
  `SELECT 2, '↺', 'pencil-line', CASE WHEN n = 1 THEN '1 pull request waits for your changes' ELSE n || ' pull requests wait for your changes' END,
         'A reviewer asked for changes · oldest: ' || oldest, NULL, 'warn', 0, widget, 'gh-changes', 0, pos
  FROM ghchanges WHERE n > 0`,
  `SELECT 3, '✓', 'git-merge', 'Merge “' || title || '”', repo || ' · approved', url, 'good', 0,
         widget, 'gh-ready:' || concat_ws('/', owner, repo_name, number), 0, pos
  FROM ghprs WHERE grp = 'mine' AND NOT is_draft AND review_decision = 'APPROVED' AND build_state <> 'failed' AND mergeable IS DISTINCT FROM 'CONFLICTING'`,
];

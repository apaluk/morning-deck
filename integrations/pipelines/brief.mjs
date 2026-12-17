// The notifications of the pipelines, for the notification panel and the morning message (scripts/cards.mjs → briefSql).
// See integrations/incidents/brief.mjs for the parts: ctes (WITH parts, names unique on the whole brief, they can read the
// widgets `w`: id, kind, settings s, place pos) and items (SELECTs with the columns of the brief items). The items read
// only the views of view.sql and run as board_ro.
import { lim, pick, rangeName } from '../../scripts/card-kit.mjs';

export const ctes = [
  `pipes AS (
  SELECT w.id AS widget, w.pos, p.pipeline, p.pipeline_id, p.org, p.project, p.url,
         ${lim('failWarn', 0.1, 'w.s')} AS fail_warn, ${lim('failBad', 0.25, 'w.s')} AS fail_bad,
         count(*) FILTER (WHERE r.result = 'failed') AS failed, count(*) FILTER (WHERE r.result = 'succeeded') AS ok,
         count(r.result) AS runs
  FROM board_pipelines p
  JOIN w ON w.kind = 'pipelines' AND ${pick('w.s', 'definitions', [['org', 'p.org'], ['project', 'p.project'], ['definitionId', 'p.pipeline_id']])}
  LEFT JOIN board_pipeline_runs r ON r.pipeline_id = p.pipeline_id AND r.pipeline = p.pipeline AND r.finished_at > now() - interval '\${range}'
  GROUP BY w.id, w.pos, w.s, p.pipeline, p.pipeline_id, p.org, p.project, p.url
)`,
];

export const items = [
  `SELECT 2, '∅', 'circle-dashed', pipeline || ': no runs', 'No finished run in the ' || ${rangeName}, url, 'warn', 0,
         widget, 'pipe-none:' || concat_ws('/', org, project, pipeline_id), 0, pos
  FROM pipes WHERE runs = 0`,
  `SELECT CASE WHEN failed::numeric / (ok + failed) >= fail_bad THEN 1 ELSE 2 END, '✕', 'circle-x',
         pipeline || ': ' || round(failed * 100.0 / (ok + failed)) || '% of runs failed',
         failed || ' of ' || (ok + failed) || ' runs · ' || ${rangeName}, url,
         CASE WHEN failed::numeric / (ok + failed) >= fail_bad THEN 'bad' ELSE 'warn' END, -round(failed * 1000.0 / (ok + failed)),
         widget, 'pipe-fail:' || concat_ws('/', org, project, pipeline_id), 0, pos
  FROM pipes WHERE failed >= 1 AND failed::numeric / (ok + failed) >= fail_warn`,
];

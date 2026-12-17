// The widget of the pipelines: the query, the template and the script (scripts/cards.mjs builds the cards from it). The
// query reads only the views of view.sql and gets the settings of its widget as $1. See integrations/incidents/card.mjs for
// the parts.
import { SETTINGS, count, fileReader, lim, pick, rangeName } from '../../scripts/card-kit.mjs';

const read = fileReader(import.meta.url);

/** The name of the integration in board_errors and board_updates (view.sql). */
export const name = 'Pipelines';
// The title of the Pipelines card: "Pipelines · Android CI · iOS CI" (helper pipeStats, names), or "Pipelines".
const PIPELINES_TITLE = 'Pipelines{{#if names}} · {{names}}{{/if}}';

/** The widget kinds (setup.widgets in panel.json). See integrations/incidents/card.mjs. range: the name in the range chooser. */
export const kinds = {
  pipelines: {
    size: [5, 5],
    order: 3,
    detail: true,
    range: 'the pipelines',
    card: () => ({
      sql: `
SELECT p.pipeline, p.url, p.project_url, p.org, p.project, ${lim('failWarn', 0.1)} AS fail_warn, ${lim('failBad', 0.25)} AS fail_bad, ${rangeName} AS range_text,
       r.run_id, r.number, r.result, r.partial, r.branch, r.requested_by, r.duration_s, r.url AS run_url,
       left(r.commit_sha, 7) AS commit_short, r.commit_message, r.commit_author, r.commit_url, r.failed_step, r.failed_message,
       ${count(SETTINGS, 'definitions')} > 1 AS many,
       round(extract(epoch FROM r.finished_at) * 1000) AS finished_ms, round(extract(epoch FROM p.generated_at) * 1000) AS updated_ms
FROM board_pipelines p
LEFT JOIN board_pipeline_runs r ON r.pipeline_id = p.pipeline_id AND r.pipeline = p.pipeline AND r.finished_at > now() - interval '\${range}'
WHERE ${pick(SETTINGS, 'definitions', [['org', 'p.org'], ['project', 'p.project'], ['definitionId', 'p.pipeline_id']])}
ORDER BY r.finished_at DESC NULLS LAST, p.pipeline`,
      file: 'pipelines.hbs', opts: { title: PIPELINES_TITLE, emptyTitle: 'Pipelines', empty: 'No pipelines selected yet.', afterRender: read('pipeline-filter.js') },
    }),
  },
};

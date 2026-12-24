// The widget of Google Play (Release Rollout): the query, the templates and the script (scripts/cards.mjs builds the
// cards from it). The query reads only the views of view.sql and gets the settings of its widget as $1. See
// integrations/incidents/card.mjs for the parts.
import { SETTINGS, fileReader, pick } from '../../scripts/card-kit.mjs';

const read = fileReader(import.meta.url);

/** The name of the integration in board_errors and board_updates (view.sql). */
export const name = 'Google Play';
// The default of the alert limit (the same as in panel.json), used when the settings of a widget have no value.
export const STALLED_DAYS = 3;

/** The widget kinds (setup.widgets in panel.json). See integrations/incidents/card.mjs. */
export const kinds = {
  // The rollout card reads one query: one row per track release, with the time the sync first saw it (seen_ms) and baseline.
  // Tracks: internal, alpha/closed, beta/open, production, then the others. The releases of one track keep the order of
  // the view (snapshot order, which test/cards.test.mjs pins). The errors of the Play integration are rows too.
  play: {
    size: [9, 6],
    order: 5,
    card: () => ({
      sql: `
SELECT app, track, version_name, version_codes, version_code, status, rollout_pct, console_url, seen_ms, baseline, message
FROM (SELECT app, track, version_name, version_codes, version_code, status, rollout_pct, console_url,
             round(extract(epoch FROM first_seen) * 1000) AS seen_ms, baseline, NULL AS message, 0 AS kind, row_number() OVER () AS n
      FROM board_play_releases
      WHERE ${pick(SETTINGS, 'apps', [['packageName', 'board_play_releases.package_name']])}
      UNION ALL
      SELECT COALESCE(source, 'Google Play'), NULL, NULL, NULL, NULL, 'error', NULL, NULL, NULL, NULL, message, 1, row_number() OVER ()
      FROM board_errors_googleplay) r
ORDER BY app, CASE track WHEN 'internal' THEN 0 WHEN 'alpha' THEN 1 WHEN 'closed' THEN 1 WHEN 'beta' THEN 2 WHEN 'open' THEN 2 WHEN 'production' THEN 3 ELSE 4 END, track, kind, n`,
      file: 'play-card.hbs', opts: { title: 'Release Rollout – Google Play', emptyFile: 'play-empty.hbs', afterRender: read('play-logo.js') },
    }),
  },
};

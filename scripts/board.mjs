// The cards of the board (scripts/board-server.mjs). The cards themselves (key, place, query, templates and scripts) are
// built in scripts/cards.mjs. This module has the queries with their variables and the address of the board.
import { RANGES, RANGE_DEFAULT, PLATFORMS, PLATFORM_DEFAULT, ACTION_URL, VARS, buildBoard, briefSql, messageSql, widgetCard, defaultWidgets, BASE } from './cards.mjs';

export { RANGES, RANGE_DEFAULT, PLATFORMS, PLATFORM_DEFAULT, ACTION_URL, VARS, buildBoard, briefSql, messageSql, widgetCard, defaultWidgets, BASE };

/** The query of a card with the values of the variables. An unknown value throws an error with status 400. */
export function fillQuery(sql, { range = VARS.range.default, platform = VARS.platform.default } = {}) {
  for (const [name, value] of Object.entries({ range, platform })) {
    if (!VARS[name].values.includes(value)) throw Object.assign(new Error(`Unknown ${name}.`), { status: 400 });
  }
  const text = sql.replaceAll('${range}', range).replaceAll('${platform}', platform);
  if (text.includes('${')) throw new Error('A query has a variable that the board does not know.');
  return text;
}

/** Where the board is, for the links of the setup page, `npm run setup` and `npm run deploy`. env: the variables of .env. */
export const boardUrl = (env) => `http://localhost:${env.BOARD_PORT || '3000'}`;

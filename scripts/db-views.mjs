// The SQL files of the board views, in the order that db-init (docker-compose.yml) runs them after the migrations (db/migrate.sh):
// db/board.sql (the role board_ro, board_array, all board_* views dropped), integrations/<name>/view.sql of each integration
// (in the order of the folder names, like the shell glob of db-init), then db/board-end.sql (board_errors,
// board_updates and the rights of board_ro). The tests load the same files.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './env.mjs';

/** The migration files, as paths from the repository folder, in the order of their names (db/migrate.sh runs them). */
export function migrationFiles(root = ROOT) {
  return readdirSync(join(root, 'db', 'migrations')).filter((f) => f.endsWith('.sql')).sort().map((f) => `db/migrations/${f}`);
}

/** The view files, as paths from the repository folder. */
export function viewFiles(root = ROOT) {
  const panels = readdirSync(join(root, 'integrations'), { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(root, 'integrations', d.name, 'view.sql')))
    .map((d) => d.name).sort();
  return ['db/board.sql', ...panels.map((p) => `integrations/${p}/view.sql`), 'db/board-end.sql'];
}

/** The text of all view files, one after the other (psql variable: board_password). */
export const boardSql = (root = ROOT) => viewFiles(root).map((f) => readFileSync(join(root, f), 'utf8')).join('\n');

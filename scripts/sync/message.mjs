// The morning message of one user: the brief query of the board, the card of scripts/sync/message.js, and a POST to the
// Teams webhook. With message.syncFirst the data is synced before when it is old.
import { messageSql } from '../cards.mjs';
import { validZone } from './schedule.mjs';
import { asUser } from './store.mjs';
import { runAll } from './code.mjs';
import { syncUser, userContext } from './runner.mjs';

/** A Date whose local fields are the wall clock of the time zone: the Code node reads the date and the hour of it. */
export function wallClock(date, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(date).map((p) => [p.type, Number(p.value)]));
  return new Date(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

/**
 * deps: the deps of syncUser and readSql (the role board_ro), publicUrl, env. test: always send, without the sync.
 * Returns { ok, sent, items? } or { ok: false, error }.
 */
export async function sendMessage(deps, userId, { test = false } = {}) {
  const { store, readSql, publicUrl, env = process.env, now = () => new Date(), requester } = deps;
  const user = await userContext(deps, userId);
  if (!user) return { ok: false, error: 'There is no config yet.' };
  const { config } = user;
  const message = config.message ?? {};
  if (!test && !message.enabled) return { ok: true, sent: false };
  if (!message.webhookUrl) return { ok: false, error: 'There is no webhook address. Save it in the Setup panel first.' };

  if (!test && message.syncFirst) {
    const minutes = Number(message.skipSyncMinutes) || 0;
    const [{ stale }] = await asUser(store.sql, userId, (tx) => tx`
      SELECT coalesce(max(generated_at) < now() - make_interval(mins => ${minutes}), true) AS stale FROM panel_state WHERE user_id = ${userId}`);
    // A failed sync does not stop the message: the card shows what failed
    if (stale) await syncUser(deps, userId);
  }

  const widgets = (config.page?.widgets ?? []).map(({ id, kind, settings }) => ({ id, kind, settings }));
  const rows = await asUser(readSql, userId, async (tx) => (await tx.unsafe(messageSql(), [tx.json(widgets)])).map((r) => ({ ...r })));
  const zone = validZone(config.timezone, validZone(env.TZ));
  const { output } = runAll('scripts/sync/message.js', {
    input: rows,
    nodes: test ? { 'Message webhook': [] } : {},
    config: { ...user.ctx.config, message: { ...message, dashboardUrl: publicUrl || message.dashboardUrl } },
    now: wallClock(now(), zone),
  });
  if (!output.length) return { ok: true, sent: false };
  const answer = await user.ctx.call('teams', { url: message.webhookUrl, method: 'POST', body: output[0].message, text: true });
  if (answer.error) return { ok: false, error: answer.error.description ?? answer.error.message };
  return { ok: true, sent: true, items: output[0].items };
}

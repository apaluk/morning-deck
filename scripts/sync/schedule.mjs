// When the jobs of a user are due. Pure functions: the worker and the setup service use the same rules.
import { createHash } from 'node:crypto';
import { Cron } from 'croner';

export const HOURLY = '0 * * * *';
/** n8n.schedule with this value: no automatic sync, only the Refresh button (and the sync before the message). */
export const MANUAL = 'manual';

/** The time zone when it is a real one, else the fallback. */
export function validZone(timeZone, fallback = 'UTC') {
  if (timeZone) {
    try { new Intl.DateTimeFormat('en', { timeZone }); return timeZone; } catch { /* not a zone */ }
  }
  return fallback;
}

/**
 * The cron expression of the sync of a user, or null. The default hourly sync gets a minute from the user id, so that
 * the users do not all start in the same minute.
 */
export function syncCron(userId, schedule = HOURLY) {
  if (schedule === MANUAL) return null;
  if (schedule !== HOURLY) return schedule;
  return `${createHash('sha256').update(String(userId)).digest().readUInt32BE(0) % 60} * * * *`;
}

/** "08:00" → the cron expression of Monday to Friday at that time, or null. */
export function messageCron(time) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time ?? '');
  return m ? `${Number(m[2])} ${Number(m[1])} * * 1-5` : null;
}

/** True when the expression has a time after `from` and at or before `to` (in the time zone). A bad expression is never due. */
export function isDue(cron, from, to, timeZone) {
  if (!cron) return false;
  try {
    const next = new Cron(cron, { timezone: timeZone, paused: true }).nextRun(from);
    return !!next && next.getTime() <= to.getTime();
  } catch { return false; }
}

/** The jobs ('sync', 'message') of a user that came due after `from` and until `to`. */
export function dueKinds({ userId, config, from, to, env = process.env }) {
  const zone = validZone(config.timezone, validZone(env.TZ));
  const kinds = [];
  if (isDue(syncCron(userId, config.n8n?.schedule ?? HOURLY), from, to, zone)) kinds.push('sync');
  if (config.message?.enabled && isDue(messageCron(config.message.time ?? '08:00'), from, to, zone)) kinds.push('message');
  return kinds;
}

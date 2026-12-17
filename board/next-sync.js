// The next run of a 5-part cron expression (the schedule of the sync, see board-settings.js). Pure: no DOM, no timers.
// It supports `*`, numbers, lists (a,b), ranges (a-b) and steps (*/n, a-b/n). Day of the week is 0-7 (0 and 7 are Sunday).
// When both day and weekday are limited, a day matches if either does (the rule of cron). It assumes that the browser
// and n8n have the same time zone.
const LIMITS = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

function parseField(text, [min, max]) {
  const out = new Set();
  for (const part of text.split(',')) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[4] === undefined ? 1 : Number(m[4]);
    if (step < 1) return null;
    let from = min;
    let to = max;
    if (m[1] !== '*') {
      from = Number(m[2]);
      to = m[3] === undefined ? (m[4] === undefined ? from : max) : Number(m[3]);
    }
    if (from < min || to > max || from > to) return null;
    for (let v = from; v <= to; v += step) out.add(v);
  }
  return out;
}

/** The first minute after `from` that the cron matches (a Date), or null: 'manual', not valid, or no run in 8 days. */
export function nextRun(cron, from = new Date()) {
  const parts = String(cron ?? '').trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const sets = parts.map((p, i) => parseField(p, LIMITS[i]));
  if (sets.some((s) => !s)) return null;
  const [minute, hour, dom, month, dow] = sets;
  const dowSet = new Set([...dow].map((d) => d % 7));
  const domAny = parts[2].startsWith('*');
  const dowAny = parts[4].startsWith('*');
  const t = new Date(from.getTime());
  t.setSeconds(0, 0);
  t.setMinutes(t.getMinutes() + 1);
  for (let i = 0; i < 8 * 24 * 60; i += 1) {
    const dayOk = domAny || dowAny ? (domAny || dom.has(t.getDate())) && (dowAny || dowSet.has(t.getDay())) : dom.has(t.getDate()) || dowSet.has(t.getDay());
    if (dayOk && month.has(t.getMonth() + 1) && hour.has(t.getHours()) && minute.has(t.getMinutes())) return t;
    t.setMinutes(t.getMinutes() + 1);
  }
  return null;
}

// The next run of a 5-part cron expression (the schedule of the sync, see board-settings.js). Pure: no DOM, no timers.
// It supports `*`, numbers, lists (a,b), ranges (a-b) and steps (*/n, a-b/n). Day of the week is 0-7 (0 and 7 are Sunday).
// When both day and weekday are limited, a day matches if either does (the rule of cron). timeZone is the zone of the user
// (the settings); without it, the zone of the browser.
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

// The fields of a time in the time zone: [minute, hour, day of month, month, day of week]
function zoneFields(timeZone) {
  if (!timeZone) return (t) => [t.getMinutes(), t.getHours(), t.getDate(), t.getMonth() + 1, t.getDay()];
  const format = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  return (t) => {
    const p = Object.fromEntries(format.formatToParts(t).map((x) => [x.type, Number(x.value)]));
    return [p.minute, p.hour, p.day, p.month, new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()];
  };
}

/** The first minute after `from` that the cron matches (a Date), or null: 'manual', not valid, or no run in 8 days. */
export function nextRun(cron, from = new Date(), timeZone = null) {
  const parts = String(cron ?? '').trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const sets = parts.map((p, i) => parseField(p, LIMITS[i]));
  if (sets.some((s) => !s)) return null;
  const [minute, hour, dom, month, dow] = sets;
  const dowSet = new Set([...dow].map((d) => d % 7));
  const domAny = parts[2].startsWith('*');
  const dowAny = parts[4].startsWith('*');
  let fields;
  try { fields = zoneFields(timeZone); } catch { fields = zoneFields(null); }
  // Steps of one minute of real time, so that a change of the clock (summer time) does not matter
  let t = Math.floor(from.getTime() / 60000) * 60000 + 60000;
  for (let i = 0; i < 8 * 24 * 60; i += 1, t += 60000) {
    const [mi, h, d, mo, wd] = fields(new Date(t));
    const dayOk = domAny || dowAny ? (domAny || dom.has(d)) && (dowAny || dowSet.has(wd)) : dom.has(d) || dowSet.has(wd);
    if (dayOk && month.has(mo) && hour.has(h) && minute.has(mi)) return new Date(t);
  }
  return null;
}

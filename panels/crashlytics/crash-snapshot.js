// Turns the Crashlytics report responses into one summary per app and returns it.
// The Store Crashlytics node saves it in Postgres.
// The response shape is { groups: [{ issue?, metrics: [{ ...counts }] }] }; parsing is defensive on purpose.
const metricsOf = (g) => (Array.isArray(g?.metrics) ? g.metrics[0] : g?.metrics) ?? g ?? {};
const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
const round = (v) => (v === null || Number.isNaN(v) ? null : Math.round(v * 100) / 100);

// History requests (keys of crash-config.js and latest-issues.js) → [scope, granularity, error type]
const HISTORY = {
  historyHour: ['all', 'hour', 'fatal'], historyDay: ['all', 'day', 'fatal'], historyHourAnr: ['all', 'hour', 'anr'], historyDayAnr: ['all', 'day', 'anr'],
  releaseHour: ['release', 'hour', 'fatal'], releaseDay: ['release', 'day', 'fatal'], releaseHourAnr: ['release', 'hour', 'anr'], releaseDayAnr: ['release', 'day', 'anr'],
};
// The length of one step, in ms. A daylight saving day has 25 hours, so a step may be up to 1.5 × longer.
const STEP = { hour: 3600000, day: 86400000 };
// One history response → [{ t (ISO string), m (the entry) }], oldest first. With a granularity, groups[0].metrics[]
// holds one entry per step, each with startTime and endTime. The first entry is a summary of the whole interval:
// it is longer than a step, so it is skipped. An entry without a start time is skipped too.
const seriesOf = (g, gran) => (Array.isArray(g?.metrics) ? g.metrics : [])
  .map((m) => {
    const ms = Date.parse(m?.startTime);
    const span = Date.parse(m?.endTime) - ms;
    if (Number.isNaN(ms) || span > STEP[gran] * 1.5) return null;
    return { t: new Date(ms).toISOString(), m };
  })
  .filter(Boolean)
  .sort((x, y) => (x.t < y.t ? -1 : x.t > y.t ? 1 : 0));
// The points of one series: FATAL gives the rates and counts, ANR is joined by time (ANR users ÷ ANR total users, the
// same rule as the ANR rate of the summary). Leading points without users (before the release began) are dropped.
const pointsOf = (h) => {
  const anr = new Map((h?.anr ?? []).map((e) => [e.t, e.m]));
  const points = (h?.fatal ?? []).map(({ t, m }) => {
    const users = num(m.totalUsersCount);
    const x = anr.get(t);
    const anrTotal = x ? num(x.totalUsersCount) ?? users : null;
    return {
      t,
      crashFreeUsers: round(num(m.crashFreeUsersPercentage)),
      crashFreeSessions: round(num(m.crashFreeSessionsPercentage)),
      users,
      sessions: num(m.totalSessionsCount),
      anrRate: anrTotal ? round(((num(x.impactedUsersCount) ?? 0) / anrTotal) * 100) : null,
    };
  });
  const first = points.findIndex((p) => p.users);
  return first < 0 ? [] : points.slice(first);
};
const historyOf = (h) => ({ hour: pointsOf(h?.hour), day: pointsOf(h?.day) });

// Totals for the card numbers of each range of the Grafana range chooser. 24 h and 30 d have their own requests (keys
// below → [scope, range, error type]); 7 d and 90 d are the summary entries of the hourly and daily history.
const TOTALS = {
  total24h: ['all', '24h', 'fatal'], total30d: ['all', '30d', 'fatal'], total24hAnr: ['all', '24h', 'anr'], total30dAnr: ['all', '30d', 'anr'],
  releaseTotal24h: ['release', '24h', 'fatal'], releaseTotal30d: ['release', '30d', 'fatal'], releaseTotal24hAnr: ['release', '24h', 'anr'], releaseTotal30dAnr: ['release', '30d', 'anr'],
};
const SUMMARY_RANGE = { hour: '7d', day: '90d' };
// The summary entry of a history response: the one that is longer than a step
const summaryOf = (g, gran) => (Array.isArray(g?.metrics) ? g.metrics : [])
  .find((m) => Date.parse(m?.endTime) - Date.parse(m?.startTime) > STEP[gran] * 1.5);
// { '24h': { fatal, anr }, … } → { '24h': { crashFreeUsers, crashFreeSessions, users, sessions, anrRate }, … }.
// A range without a FATAL total is left out. The ANR rate uses the same rule as the summary (ANR users ÷ ANR total users).
const totalsOf = (t, anrTracked) => Object.fromEntries(Object.entries(t ?? {}).filter(([, v]) => v.fatal).map(([range, { fatal, anr }]) => {
  const users = num(fatal.totalUsersCount);
  const anrTotal = anr ? num(anr.totalUsersCount) ?? users : null;
  return [range, {
    crashFreeUsers: round(num(fatal.crashFreeUsersPercentage)),
    crashFreeSessions: round(num(fatal.crashFreeSessionsPercentage)),
    users,
    sessions: num(fatal.totalSessionsCount),
    anrRate: anrTracked && anrTotal ? round(((num(anr.impactedUsersCount) ?? 0) / anrTotal) * 100) : null,
  }];
}));

const apps = {};
// Responses come from two HTTP nodes; each lines up 1:1 (by index) with the node that built its requests.
const cfgs = [...$('Crashlytics config').all(), ...$('Latest release issues').all()].map((x) => x.json);
const responses = [...$('Get Crashlytics report').all(), ...$input.all()];
responses.forEach((item, i) => {
  const cfg = cfgs[i];
  if (!cfg) return;
  const a = (apps[cfg.appId] ??= {
    appId: cfg.appId, label: cfg.label, console: cfg.console, days: cfg.days, crashFreeMin: cfg.crashFreeMin, anrMax: cfg.anrMax, anrTracked: cfg.anr,
    top: [], fresh: [], topAll: [], errors: [], versions: [], versionsAnr: [], h: {}, tot: {},
  });
  const res = item.json;
  if (res.error || !res.groups && res.code) {
    a.errors.push(cfg.key + ': ' + (res.error?.message ?? res.message ?? JSON.stringify(res.error ?? res).slice(0, 200)));
    return;
  }
  const groups = res.groups ?? [];
  if (HISTORY[cfg.key]) {
    const [scope, gran, kind] = HISTORY[cfg.key];
    ((a.h[scope] ??= {})[gran] ??= {})[kind] = seriesOf(groups[0], gran);
    const sum = summaryOf(groups[0], gran);
    if (sum) ((a.tot[scope] ??= {})[SUMMARY_RANGE[gran]] ??= {})[kind] = sum;
  } else if (TOTALS[cfg.key]) {
    const [scope, range, kind] = TOTALS[cfg.key];
    if (groups[0]) ((a.tot[scope] ??= {})[range] ??= {})[kind] = metricsOf(groups[0]);
  } else if (cfg.key === 'summary') {
    const m = metricsOf(groups[0]);
    a.crashFreeUsers = round(num(m.crashFreeUsersPercentage));
    a.crashFreeSessions = round(num(m.crashFreeSessionsPercentage));
    a.users = num(m.totalUsersCount);
    a.sessions = num(m.totalSessionsCount);
  } else if (cfg.key === 'anr') {
    const m = metricsOf(groups[0]);
    a.anrUsers = num(m.impactedUsersCount) ?? 0;
    a.anrTotalUsers = num(m.totalUsersCount);
  } else if (cfg.key === 'versions' || cfg.key === 'versionsAnr') {
    a[cfg.key] = groups.map((g) => ({ v: g.version ?? {}, m: metricsOf(g) }));
  } else {
    const list = groups.map((g) => {
      const is = g.issue ?? {};
      const m = metricsOf(g);
      return {
        id: is.id,
        title: is.title ?? is.name ?? 'Unknown issue',
        subtitle: is.subtitle ?? '',
        users: num(m.impactedUsersCount),
        events: num(m.eventsCount),
        url: is.uri ?? (is.id ? cfg.console + '/issues/' + is.id : cfg.console),
      };
    });
    if (cfg.key === 'topAll') {
      a.topAll = list;
      return;
    }
    if (cfg.key === 'top') a.top = list;
    else a.fresh = list;
    a.issuesVersion = cfg.issuesVersion ?? null;
  }
});

// Latest release = first group of releaseVersions (newest semantic version)
const latestOf = (a) => {
  const v = a.versions[0];
  if (!v) return null;
  const anr = a.versionsAnr.find((x) => x.v.displayName === v.v.displayName);
  const release = historyOf(a.h.release);
  const users = num(v.m.totalUsersCount);
  const anrUsers = anr ? num(anr.m.impactedUsersCount) ?? 0 : (a.anrTracked && a.versionsAnr.length ? 0 : null);
  return {
    version: v.v.displayVersion ?? v.v.displayName,
    build: v.v.buildVersion,
    users,
    crashFreeUsers: round(num(v.m.crashFreeUsersPercentage)),
    crashFreeSessions: round(num(v.m.crashFreeSessionsPercentage)),
    anrUsers,
    anrRate: anrUsers === null || !users ? null : round((anrUsers / users) * 100),
    // young: fewer than 7 daily points, so the Grafana graphs of a long range use the hourly points of this release
    history: { ...release, young: release.day.length < 7 },
    totals: totalsOf(a.tot.release, a.anrTracked),
  };
};

const list = Object.values(apps).map(({ versions, versionsAnr, h, tot, ...a }) => {
  const latest = latestOf({ ...a, versions, versionsAnr, h, tot });
  const crashRate = a.crashFreeUsers === null || a.crashFreeUsers === undefined ? null : round(100 - a.crashFreeUsers);
  const totalUsers = a.anrTotalUsers ?? a.users;
  const anrRate = !a.anrTracked || !totalUsers ? null : round((a.anrUsers / totalUsers) * 100);
  return { ...a, crashRate, anrRate, history: historyOf(h.all), totals: totalsOf(tot.all, a.anrTracked), latest };
});

const crash = { generatedAt: new Date().toISOString(), apps: list };
return [{ json: crash }];

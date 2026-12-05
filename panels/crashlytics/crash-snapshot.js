// Turns the Crashlytics report responses into one summary per app and returns it.
// The Store Crashlytics node saves it in Postgres.
// The response shape is { groups: [{ issue?, metrics: [{ ...counts }] }] }; parsing is defensive on purpose.
const metricsOf = (g) => (Array.isArray(g?.metrics) ? g.metrics[0] : g?.metrics) ?? g ?? {};
const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
const round = (v) => (v === null || Number.isNaN(v) ? null : Math.round(v * 100) / 100);

const apps = {};
// Responses come from two HTTP nodes; each lines up 1:1 (by index) with the node that built its requests.
const cfgs = [...$('Crashlytics config').all(), ...$('Latest release issues').all()].map((x) => x.json);
const responses = [...$('Get Crashlytics report').all(), ...$input.all()];
responses.forEach((item, i) => {
  const cfg = cfgs[i];
  if (!cfg) return;
  const a = (apps[cfg.appId] ??= {
    appId: cfg.appId, label: cfg.label, console: cfg.console, days: cfg.days, crashFreeMin: cfg.crashFreeMin, anrMax: cfg.anrMax, anrTracked: cfg.anr,
    top: [], fresh: [], topAll: [], errors: [], versions: [], versionsAnr: [],
  });
  const res = item.json;
  if (res.error || !res.groups && res.code) {
    a.errors.push(cfg.key + ': ' + (res.error?.message ?? res.message ?? JSON.stringify(res.error ?? res).slice(0, 200)));
    return;
  }
  const groups = res.groups ?? [];
  if (cfg.key === 'summary') {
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
  };
};

const list = Object.values(apps).map(({ versions, versionsAnr, ...a }) => {
  const latest = latestOf({ ...a, versions, versionsAnr });
  const crashRate = a.crashFreeUsers === null || a.crashFreeUsers === undefined ? null : round(100 - a.crashFreeUsers);
  const totalUsers = a.anrTotalUsers ?? a.users;
  const anrRate = !a.anrTracked || !totalUsers ? null : round((a.anrUsers / totalUsers) * 100);
  return { ...a, crashRate, anrRate, latest };
});

const crash = { generatedAt: new Date().toISOString(), apps: list };
return [{ json: crash }];

// Finds each app's newest release (first group of the releaseVersions report) and builds the
// top-crashes / new-crashes requests filtered to that version. Falls back to all versions if none is known.
// With a known version it also asks for the top crashes of all versions (key topAll), for the Grafana board, and for
// the history of the release (hourly and daily, keys releaseHour, releaseDay, releaseHourAnr, releaseDayAnr) and its
// totals of 24 h and 30 d (keys releaseTotal24h, releaseTotal30d and their Anr keys).
const reqs = $('Crashlytics config').all().map((x) => x.json);
const res = $input.all().map((x) => x.json);
const out = [];
const seen = new Set();
reqs.forEach((cfg, i) => {
  if (seen.has(cfg.appId)) return;
  seen.add(cfg.appId);
  const vi = reqs.findIndex((r) => r.appId === cfg.appId && r.key === 'versions');
  const version = vi >= 0 ? res[vi]?.groups?.[0]?.version?.displayName ?? null : null;
  const base = cfg.url.split('/reports/')[0] + '/reports/topIssues?';
  const interval = cfg.url.split('?')[1].split('&').filter((p) => p.startsWith('filter.interval.')).join('&');
  const v = version ? '&filter.version.display_names=' + encodeURIComponent(version) : '';
  const fatal = '&filter.issue.error_types=FATAL';
  out.push({ json: { ...cfg, key: 'top', issuesVersion: version, url: base + interval + fatal + v + '&page_size=3' } });
  out.push({ json: { ...cfg, key: 'new', issuesVersion: version, url: base + interval + fatal + v + '&filter.issue.signals=SIGNAL_FRESH&page_size=5' } });
  if (version) out.push({ json: { ...cfg, key: 'topAll', issuesVersion: null, url: base + interval + fatal + '&page_size=5' } });
  // The release history reuses the URLs of the history requests of the app (same windows) and adds the version filter.
  if (version) {
    for (const [from, to] of [['historyHour', 'releaseHour'], ['historyDay', 'releaseDay'], ['historyHourAnr', 'releaseHourAnr'], ['historyDayAnr', 'releaseDayAnr'],
      ['total24h', 'releaseTotal24h'], ['total30d', 'releaseTotal30d'], ['total24hAnr', 'releaseTotal24hAnr'], ['total30dAnr', 'releaseTotal30dAnr']]) {
      const h = reqs.find((r) => r.appId === cfg.appId && r.key === from);
      if (h) out.push({ json: { ...h, key: to, url: h.url + v } });
    }
  }
});
return out;

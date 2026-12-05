// Crashlytics panel: builds the report requests for each configured app.
// Values come from config.json → crashlytics (injected by scripts/build.mjs).
// Data comes from the Crashlytics Reports API (v1alpha), the same one the Firebase MCP server uses.
//   days         = window for all numbers
//   crashFreeMin = % — crash-free users/sessions above this are green, otherwise red
//   anrMax       = % — ANR rate above this is red, otherwise green
// The history requests (historyHour, historyDay, …) have their own windows: hourly points for the last 7 days and
// daily points for the last 90 days. The Grafana range chooser (24 h, 7 d, 30 d, 90 d) cuts these 2 series.
// The card numbers of each range come from the totals (total24h, total30d, and the summaries of the history).
const HOUR_DAYS = 7;
const DAY_DAYS = 90; // the Crashlytics Reports API keeps at most 90 days
const CONFIG = __CONFIG__;
const { days: DAYS, crashFreeMin: CRASH_FREE_MIN, anrMax: ANR_MAX, quotaProject: QUOTA_PROJECT, apps: APPS } = CONFIG.crashlytics;
const end = new Date();
const start = new Date(end - DAYS * 86400000);
const REPORTS = [
  // FATAL only: matches the console's crash-free cards (unfiltered = crashes + non-fatals + ANRs)
  { key: 'summary', report: 'appSummary', params: [['filter.issue.error_types', 'FATAL']] },
  { key: 'anr', report: 'appSummary', params: [['filter.issue.error_types', 'ANR']], androidOnly: true },
  // (top and new crashes are fetched afterwards for the latest release only — see *Latest release issues*)
  // Per release, newest version first (sorted by semantic version): crash-free from FATAL, ANR users from ANR
  { key: 'versions', report: 'releaseVersions', params: [['filter.issue.error_types', 'FATAL'], ['page_size', '5']] },
  { key: 'versionsAnr', report: 'releaseVersions', params: [['filter.issue.error_types', 'ANR'], ['page_size', '5']], androidOnly: true },
  // History: one point per hour (7 days) and one per day (90 days), for all versions. FATAL gives the crash-free
  // rates and the users, ANR gives the ANR users. (*Latest release issues* adds the same for the latest release.)
  { key: 'historyHour', report: 'appSummary', params: [['filter.issue.error_types', 'FATAL'], ['granularity', 'TIME_GRANULARITY_HOUR']], span: HOUR_DAYS },
  { key: 'historyDay', report: 'appSummary', params: [['filter.issue.error_types', 'FATAL'], ['granularity', 'TIME_GRANULARITY_DAY']], span: DAY_DAYS },
  { key: 'historyHourAnr', report: 'appSummary', params: [['filter.issue.error_types', 'ANR'], ['granularity', 'TIME_GRANULARITY_HOUR']], span: HOUR_DAYS, androidOnly: true },
  { key: 'historyDayAnr', report: 'appSummary', params: [['filter.issue.error_types', 'ANR'], ['granularity', 'TIME_GRANULARITY_DAY']], span: DAY_DAYS, androidOnly: true },
  // Totals of the ranges 24 h and 30 d, for the card numbers. The totals of 7 d and 90 d come with the history
  // responses above (their first entry is a summary of the whole window).
  { key: 'total24h', report: 'appSummary', params: [['filter.issue.error_types', 'FATAL']], span: 1 },
  { key: 'total30d', report: 'appSummary', params: [['filter.issue.error_types', 'FATAL']], span: 30 },
  { key: 'total24hAnr', report: 'appSummary', params: [['filter.issue.error_types', 'ANR']], span: 1, androidOnly: true },
  { key: 'total30dAnr', report: 'appSummary', params: [['filter.issue.error_types', 'ANR']], span: 30, androidOnly: true },
];
const out = [];
for (const app of APPS) {
  for (const r of REPORTS) {
    if (r.androidOnly && !app.anr) continue;
    // (no URLSearchParams in the Code node sandbox)
    const from = r.span ? new Date(end - r.span * 86400000) : start;
    const q = [
      ['filter.interval.start_time', from.toISOString()],
      ['filter.interval.end_time', end.toISOString()],
      ...r.params,
    ].map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
    out.push({
      json: {
        ...app,
        key: r.key,
        days: DAYS,
        crashFreeMin: CRASH_FREE_MIN,
        anrMax: ANR_MAX,
        quotaProject: QUOTA_PROJECT,
        url: `https://firebasecrashlytics.googleapis.com/v1alpha/projects/${app.projectNumber}/apps/${app.appId}/reports/${r.report}?${q}`,
      },
    });
  }
}
return out;

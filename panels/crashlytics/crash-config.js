// Crashlytics panel: builds the report requests for each configured app.
// Values come from config.json → crashlytics (injected by scripts/build.mjs).
// Data comes from the Crashlytics Reports API (v1alpha), the same one the Firebase MCP server uses.
//   days         = window for all numbers
//   crashFreeMin = % — crash-free users/sessions above this are green, otherwise red
//   anrMax       = % — ANR rate above this is red, otherwise green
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
];
const out = [];
for (const app of APPS) {
  for (const r of REPORTS) {
    if (r.androidOnly && !app.anr) continue;
    // (no URLSearchParams in the Code node sandbox)
    const q = [
      ['filter.interval.start_time', start.toISOString()],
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

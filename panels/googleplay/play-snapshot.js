// Builds the Google Play snapshot (the `play` row of panel_state) and returns it. The Store Play node saves it.
// The apps come from Play config and the tracks from Get Play tracks: same order and length, one item per app.
// A failed HTTP call (onError: continueRegularOutput) is an item with `error`; that app gets the message and no tracks.
// The error of Open Play edit comes first: when it fails, Get Play tracks fails too (no edit id), with a less useful message.
// n8n puts the HTTP status text in error.message ('Forbidden - perhaps check your credentials?') and Google's reason
// in error.description: the text keeps both, cut to 200 characters.
// stalledDays comes from Play config (googleplay.stalledDays, default 3): the view grafana_play_process reads it.
//   rolloutPct = userFraction × 100 with one decimal (0.001 → 0.1) for inProgress and halted, 100 for completed, null otherwise
const apps = $('Play config').all();
const opens = $('Open Play edit').all();
const results = $('Get Play tracks').all();
const message = (error) => (typeof error === 'object' && error !== null
  ? [error.message, error.description].filter(Boolean).join(': ') || JSON.stringify(error)
  : String(error)).slice(0, 200);

const rolloutPct = (r) => {
  if (r.status === 'completed') return 100;
  if ((r.status === 'inProgress' || r.status === 'halted') && typeof r.userFraction === 'number') {
    return Math.round(r.userFraction * 1000) / 10;
  }
  return null;
};
const toRelease = (r) => ({
  name: r.name ?? null,
  versionCodes: (r.versionCodes ?? []).map(Number),
  status: r.status ?? null,
  rolloutPct: rolloutPct(r),
});

const out = apps.map((item, i) => {
  const app = item.json;
  const openError = opens[i]?.json?.error;
  const res = results[i]?.json;
  const errors = openError ? [message(openError)]
    : !res ? ['No response from Get Play tracks']
      : res.error ? [message(res.error)] : [];
  return {
    label: app.label,
    packageName: app.packageName,
    consoleUrl: app.console ?? null,
    stalledDays: typeof app.stalledDays === 'number' ? app.stalledDays : 3,
    tracks: errors.length ? [] : (res.tracks ?? []).map((t) => ({
      track: t.track,
      releases: (t.releases ?? []).map(toRelease),
    })),
    errors,
  };
});

const play = {
  generatedAt: new Date().toISOString(),
  apps: out,
  errors: [],
};
return [{ json: play }];

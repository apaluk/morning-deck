// Google Play panel: one item per configured app (config.json → googleplay.apps, injected by scripts/build.mjs).
// The next nodes open a Play edit for each app, read its tracks and close the edit.
//   packageName = the Android application ID, for example com.example.app
//   console     = optional link to the app in the Play Console (the API does not return the developer ID)
const CONFIG = __CONFIG__;
const APPS = CONFIG.googleplay?.apps ?? [];
return APPS.map((app) => ({
  json: {
    label: app.label,
    packageName: app.packageName,
    console: app.console ?? null,
  },
}));

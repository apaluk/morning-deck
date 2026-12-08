// Builds the Sprint card data from the Jira search (config.json → sprint), and returns it.
// The Store sprint node saves it in Postgres.
//   stage    = open | progress | review | test | done, from the status (see stageOf)
//   platform = android | ios | bff, from the components, the labels or the "Android - " style prefix of the summary
//   summary  = the numbers of each filter (all, android, ios, bff, mine): tickets and story points (SP) of each stage.
//              mine = the tickets assigned to the owner of the Jira credential (Get sprint user), on all platforms.
//              planned = all SP, done = SP in done, inProgress = SP in progress + review + test, open = SP in open.
//              A ticket of 2 platforms counts in both filters, but once in `all`.
const CONFIG = __CONFIG__;
const S = CONFIG.sprint;
const JIRA = S.jiraUrl.replace(/\/$/, '');

const res = $input.first().json;
// The owner of the credential (/rest/api/3/myself). Without it, the Mine filter is empty.
let me = {};
try { me = $('Get sprint user').first().json ?? {}; } catch { me = {}; }
const errors = [res, me].filter((x) => x.error).map((x) => x.error.message ?? String(x.error));

const STAGES = ['open', 'progress', 'review', 'test', 'done'];
const PLATFORMS = ['android', 'ios', 'bff'];
const norm = (s) => String(s ?? '').trim().toLowerCase();

// config.sprint.statuses = { open: [names], progress: [...], review: [...], test: [...], done: [...] } wins.
// Otherwise: the status category (new → open, done → done), then the name (review, test), the rest is in progress.
function stageOf(status) {
  const name = norm(status?.name);
  for (const stage of STAGES) if ((S.statuses?.[stage] ?? []).some((x) => norm(x) === name)) return stage;
  const category = status?.statusCategory?.key;
  if (category === 'done') return 'done';
  if (category === 'new') return 'open';
  if (/review/.test(name)) return 'review';
  if (/test|accept|\bqa\b/.test(name)) return 'test';
  return 'progress';
}

const DEFAULT_PLATFORM = { android: /android/i, ios: /(^|[^a-z])ios([^a-z]|$)/i, bff: /(^|[^a-z])bff([^a-z]|$)/i };
// config.sprint.platforms = { android: [component or label names], ios: [...], bff: [...] } adds to the default match.
function platformsOf(f) {
  const names = [...(f.components ?? []).map((c) => c.name), ...(f.labels ?? [])];
  const found = PLATFORMS.filter((p) => {
    const custom = (S.platforms?.[p] ?? []).map(norm);
    return names.some((name) => custom.includes(norm(name)) || DEFAULT_PLATFORM[p].test(name));
  });
  if (found.length) return found;
  const prefix = /^\s*(android|ios|bff)\b/i.exec(f.summary ?? '');
  return prefix ? [prefix[1].toLowerCase()] : [];
}

const round = (v) => Math.round(v * 100) / 100;
function summarize(list) {
  const byStage = Object.fromEntries(STAGES.map((s) => [s, { count: 0, sp: 0 }]));
  let unestimated = 0;
  for (const i of list) {
    byStage[i.stage].count++;
    byStage[i.stage].sp += i.sp ?? 0;
    if (i.sp === null) unestimated++;
  }
  for (const s of STAGES) byStage[s].sp = round(byStage[s].sp);
  const sp = (...stages) => round(stages.reduce((sum, s) => sum + byStage[s].sp, 0));
  return {
    count: list.length,
    unestimated,
    byStage,
    sp: { planned: sp(...STAGES), open: sp('open'), inProgress: sp('progress', 'review', 'test'), done: sp('done') },
  };
}

// A response without a list of issues is an error (Jira error body, timeout, HTML page), not an empty sprint.
if (!errors.length && !Array.isArray(res.issues)) {
  errors.push(res.errorMessages?.[0] ?? res.message ?? 'Jira did not return a list of issues.');
}
const raw = Array.isArray(res.issues) ? res.issues : [];
const issues = raw.map((i) => {
  const f = i.fields ?? {};
  const sp = f[S.storyPointsField];
  return {
    key: i.key,
    title: f.summary,
    url: JIRA + '/browse/' + i.key,
    type: f.issuetype?.name ?? null,
    status: f.status?.name ?? null,
    stage: stageOf(f.status),
    sp: typeof sp === 'number' ? sp : null,
    assignee: f.assignee?.displayName ?? null,
    mine: !!me.accountId && f.assignee?.accountId === me.accountId,
    platforms: platformsOf(f),
  };
});

// The sprint: the active sprint that most of the tickets are in (a ticket can also be in older, closed sprints)
const sprints = new Map();
for (const i of raw) {
  for (const s of i.fields?.[S.sprintField] ?? []) {
    if (s.state !== 'active') continue;
    const e = sprints.get(s.id) ?? { name: s.name, startDate: s.startDate ?? null, endDate: s.endDate ?? null, count: 0 };
    e.count++;
    sprints.set(s.id, e);
  }
}
const top = [...sprints.values()].sort((a, b) => b.count - a.count)[0];

const sprintData = {
  generatedAt: new Date().toISOString(),
  sprint: top ? { name: top.name, startDate: top.startDate, endDate: top.endDate } : null,
  url: JIRA + '/issues/?jql=' + encodeURIComponent(S.jql),
  total: issues.length,
  truncated: res.isLast === false,
  summary: {
    ...Object.fromEntries(['all', ...PLATFORMS].map((p) => [p, summarize(p === 'all' ? issues : issues.filter((i) => i.platforms.includes(p)))])),
    mine: summarize(issues.filter((i) => i.mine)),
  },
  issues,
  errors,
};
return [{ json: sprintData }];

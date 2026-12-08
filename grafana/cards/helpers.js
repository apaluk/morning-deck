// Business Text helpers, shared by all cards. `context` comes from the plugin: context.grafana.theme is the
// Grafana theme, context.handlebars the Handlebars instance. Plain JS, no imports.
const dark = context.grafana.theme.isDark;
const hb = context.handlebars;
const hour = new Date().getHours();

// light or dark: the class on the card root picks the colour set in cards.css
hb.registerHelper('mode', () => (dark ? 'dark' : 'light'));
hb.registerHelper('greeting', () => (hour < 12 ? 'Good morning.' : hour < 18 ? 'Good afternoon.' : 'Good evening.'));
hb.registerHelper('today', () => new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
  + ' · ' + new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }));
hb.registerHelper('things', (n) => (Number(n) === 1 ? '1 thing needs you.' : n + ' things need you.'));
hb.registerHelper('pct', (v) => (v === null || v === undefined || v === '' ? '–' : Number(v).toFixed(2) + '%'));
hb.registerHelper('first', (rows) => (rows && rows.length ? rows[0] : {}));

// Pull requests: the board card (prCard), the filter chips (prKinds), the PRs per repo (only repos with PRs),
// and the cells of the PR table.
// prFlags says which counts a PR is in. Drafts are in "mine" only: they do not need anything yet.
const yes = (v) => v === true || v === 'true' || v === 't' || v === 1;
const prFlags = (p) => {
  const mine = p.list === 'mine';
  const live = mine && !yes(p.is_draft);
  return {
    mine, review: yes(p.to_review), comments: live && Number(p.unresolved_comments) > 0,
    author: live && yes(p.changes_requested), build: live && p.build_state === 'failed', ready: mine && yes(p.ready),
  };
};
// [key, label, tone]: the filter chips of the panel view, in this order
const KINDS = [
  ['mine', 'my PRs', 'info'], ['review', 'need my review', 'warn'], ['comments', 'unresolved comments', 'warn'],
  ['author', 'waiting for author', 'warn'], ['build', 'build failed', 'bad'], ['ready', 'ready to merge', 'good'],
];
const repoCount = (rows) => new Set((rows || []).filter((p) => p.list === 'mine').map((p) => p.repo)).size;
hb.registerHelper('prKinds', (rows) => {
  const r = (rows || []).map(prFlags);
  const repos = repoCount(rows);
  return KINDS.map(([key, label, tone]) => {
    const n = r.filter((f) => f[key]).length;
    return { key, label, n, tone: n ? tone : 'none', sub: key === 'mine' && repos > 1 ? 'in ' + repos + ' repos' : '' };
  });
});
// The board card. Left: my PRs and the 3 problems that need me as the author (the comments row counts the open
// comments, not the PRs). Right: the reviews that I owe and the oldest of them: its title, author and age. The age is
// late (red) from 2 days, as in the brief.
const DAY = 86400000;
hb.registerHelper('prCard', (rows) => {
  const all = rows || [];
  const f = all.map(prFlags);
  const n = (k) => f.filter((x) => x[k]).length;
  const open = all.reduce((a, p, i) => a + (f[i].comments ? Number(p.unresolved_comments) : 0), 0);
  const problems = [
    ['build', n('build'), 'build failed', 'no failed builds', 'bad'],
    ['author', n('author'), 'waiting for author', 'no PR waits for you', 'warn'],
    ['comments', open, 'open comments', 'no open comments', 'warn'],
  ].map(([key, c, label, calm, tone]) => ({ key, n: c, label: c ? label : calm, tone: c ? tone : 'none' }));
  // a review without a date is last: it cannot be the oldest
  const born = (p) => Number(p.created_ms) || Infinity;
  const reviews = all.filter((p, i) => f[i].review).sort((x, y) => born(x) - born(y));
  const first = reviews[0];
  const repos = repoCount(all);
  return {
    mine: n('mine'), repos: repos > 1 ? 'in ' + repos + ' repos' : '', problems, review: reviews.length,
    oldest: first ? {
      title: first.title, author: first.author || '', age: ago(first.created_ms) === 'now' ? 'just now' : ago(first.created_ms),
      late: Date.now() - Number(first.created_ms) >= 2 * DAY,
    } : null,
  };
});
hb.registerHelper('prUpdated', (rows) => (rows && rows.length ? rows[0].updated_ms : null));
// The filter classes of a PR row (f-<key>): the chips of the panel view show only the rows with their class (pr-actions.js)
hb.registerHelper('prTags', (p) => Object.entries(prFlags(p)).filter(([, v]) => v).map(([k]) => ' f-' + k).join(''));
hb.registerHelper('prRepos', (rows) => {
  const repos = [];
  for (const p of rows || []) {
    let repo = repos.find((x) => x.repo === p.repo);
    if (!repo) repos.push((repo = { repo: p.repo, mine: [], review: [] }));
    const item = { ...p, is_draft: yes(p.is_draft), has_conflicts: yes(p.has_conflicts) };
    (p.list === 'mine' ? repo.mine : repo.review).push(item);
  }
  return repos;
});
const VOTE = { 10: ['good', '✓', 'approved'], 5: ['good', '✓', 'approved with suggestions'], '-5': ['warn', '…', 'waiting for the author'], '-10': ['bad', '✕', 'rejected'] };
hb.registerHelper('votes', (v) => {
  let list = v;
  if (!Array.isArray(list)) { try { list = JSON.parse(v || '[]'); } catch { list = []; } }
  return list.map((r) => {
    const [cls, mark, label] = VOTE[r.vote] || ['none', '', ''];
    return { name: r.name, cls, mark, label, short: (r.name || '').split(/\s+/).map((w) => w[0]).join('') };
  });
});
const BUILD = { succeeded: 'OK', failed: 'Failed', running: 'Running', expired: 'Expired', canceled: 'Canceled', partial: 'Partial', none: 'No build' };
hb.registerHelper('buildText', (state, step) => (BUILD[state] || state) + (state === 'failed' && step ? ': ' + step : ''));
hb.registerHelper('comm', (open, total) => (!Number(total) ? '–' : Number(open) + '/' + Number(total)));
const ago = (ms) => {
  if (!ms) return '–';
  const m = Math.max(0, (Date.now() - Number(ms)) / 60000);
  if (m < 1) return 'now';
  if (m < 60) return Math.round(m) + ' min';
  if (m < 48 * 60) return Math.round(m / 60) + ' h';
  return Math.round(m / 1440) + ' days';
};
hb.registerHelper('ago', ago);
hb.registerHelper('agoText', (ms) => (ago(ms) === 'now' ? 'just now' : ago(ms) === '–' ? '–' : ago(ms) + ' ago'));
// Pipelines: the counts of the runs in the range (one row per run, or one row without a run for a pipeline with none),
// the rate with its tone, the pipeline links and the run rows for the list. Canceled runs are listed, not counted.
const shortReason = (r) => {
  const step = String(r.failed_step || '').split('›').pop().trim();
  return step || String(r.failed_message || '').trim() || 'No reason found';
};
const RING_MAX = 60; // the most runs in the ring of the Pipelines card; more get too thin to see
hb.registerHelper('pipeStats', (rows) => {
  const all = rows || [];
  const runs = all.filter((r) => r.run_id !== null && r.run_id !== undefined && r.run_id !== '').map((r) => ({
    ...r, partial: yes(r.partial), canceled: r.result === 'canceled',
  }));
  const succeeded = runs.filter((r) => r.result === 'succeeded').length;
  const failed = runs.filter((r) => r.result === 'failed').length;
  const counted = succeeded + failed;
  const lastFail = runs.find((r) => r.result === 'failed');
  const fraction = counted ? failed / counted : null;
  const first = all[0] || {};
  const warn = Number(first.fail_warn ?? 0.1);
  const bad = Number(first.fail_bad ?? 0.25);
  // the DevOps links: the page of each pipeline (its runs), else the pipelines of its project
  const links = [];
  for (const r of all) {
    const url = r.url || r.project_url;
    if (url && !links.some((l) => l.name === r.pipeline)) links.push({ url, name: r.pipeline });
  }
  return {
    total: runs.length, succeeded, failed, runs, links, manyLinks: links.length > 1,
    names: [...new Set(all.map((r) => r.pipeline).filter(Boolean))].join(' · '),
    manyPipelines: new Set(all.map((r) => r.pipeline)).size > 1,
    rate: fraction === null ? '–' : Math.round(fraction * 100) + '%',
    tone: fraction === null ? 'none' : fraction >= bad ? 'bad' : fraction >= warn ? 'warn' : 'good',
    rangeText: first.range_text ? 'Last ' + String(first.range_text).replace(/^last /, '') : '',
    updated: first.updated_ms,
    // The ring of the compact card: the newest 60 runs, newest first (s = succeeded, f = failed, c = canceled)
    ring: runs.slice(0, RING_MAX).map((r) => (r.result === 'failed' ? 'f' : r.result === 'canceled' ? 'c' : 's')).join(''),
    ringCount: Math.min(runs.length, RING_MAX),
    // The run link of each ring segment (same order as ring), as a JSON list
    ringUrls: JSON.stringify(runs.slice(0, RING_MAX).map((r) => r.run_url || '')),
    // The tooltip of each ring segment (same order as ring), as a JSON list of texts
    ringTips: JSON.stringify(runs.slice(0, RING_MAX).map((r) => [
      `Run ${r.number} · ${r.result === 'failed' ? 'failed' : r.canceled ? 'canceled' : r.partial ? 'passed (partial)' : 'passed'}`,
      [r.branch, new Set(all.map((x) => x.pipeline)).size > 1 ? r.pipeline : null, ago(r.finished_ms) === 'now' ? 'just now' : ago(r.finished_ms) + ' ago'].filter(Boolean).join(' · '),
      r.result === 'failed' && (r.failed_step || r.failed_message) ? '✕ ' + (r.failed_step || r.failed_message) : null,
      r.commit_message ? (r.commit_short ? r.commit_short + ' ' : '') + String(r.commit_message).slice(0, 80) : null,
      r.run_url ? 'Click to open the run in Azure DevOps' : null,
    ].filter(Boolean).join('\n'))),
    // The newest failed run, with a short reason: the failed task (the part after the job name), else the error
    lastFail: lastFail ? { ...lastFail, reason: shortReason(lastFail) } : null,
    counted,
  };
});
hb.registerHelper('dur', (s) => {
  if (s === null || s === undefined || s === '') return '–';
  const n = Math.round(Number(s));
  if (n < 60) return n + ' s';
  if (n < 3600) return Math.floor(n / 60) + ' min' + (n % 60 ? ' ' + (n % 60) + ' s' : '');
  return Math.floor(n / 3600) + ' h ' + Math.round((n % 3600) / 60) + ' min';
});
// Incidents. One row per incident (mine or unassigned), most urgent first, or one row without a key when there is none.
// Every row has the queue numbers: total (all teams) and others (assigned to other people).
// The colour of a status: in progress (blue), to do (grey, the Jira status category "new"), any other state (amber).
const incStatus = (i) => (String(i.status || '').toLowerCase() === 'in progress' ? 'ip' : i.status_category === 'new' ? 'todo' : 'wait');
const incRows = (rows) => (rows || []).filter((r) => r.key);
// The board card: my count and a bar by status, the link to the queue in Jira, the time limit rows (breached, due in less than 24 h), and the tile
// with the unassigned incidents and the total of all teams.
hb.registerHelper('incCard', (rows) => {
  const all = incRows(rows);
  const first = (rows || [])[0] || {};
  const mine = all.filter((i) => i.bucket === 'mine');
  const unassigned = all.filter((i) => i.bucket === 'unassigned');
  const groups = [];
  for (const i of mine) {
    const label = String(i.status || 'No status').toLowerCase();
    let g = groups.find((x) => x.label === label);
    if (!g) groups.push((g = { label, n: 0, cls: incStatus(i) }));
    g.n++;
  }
  const order = { ip: 0, todo: 1, wait: 2 };
  groups.sort((a, b) => order[a.cls] - order[b.cls] || b.n - a.n);
  const breached = mine.filter((i) => i.state === 'breached');
  const soon = mine.filter((i) => i.state === 'soon');
  const limit = [];
  if (breached.length) limit.push({ n: breached.length, tone: 'bad', label: 'breached · ' + breached[0].key, time: breached[0].time_left });
  if (soon.length) limit.push({ n: soon.length, tone: 'warn', label: 'due in < 24 h · next ' + soon[0].key, time: soon[0].time_left });
  const unDue = unassigned.filter((i) => i.state === 'breached' || i.state === 'soon').length;
  return {
    mine: mine.length, groups, tip: groups.map((g) => g.n + ' ' + g.label).join(', ') || 'No incidents for you',
    limit, calm: mine.length ? 'nothing near the time limit' : 'no incidents for you',
    unassigned: unassigned.length, unDue, unTone: unassigned.length ? 'warn' : 'none',
    total: Number(first.total) || 0, queueUrl: first.queue_url || '',
  };
});
// The panel view: the queue line and 2 lists (mine, unassigned) with the status colour of each incident.
hb.registerHelper('incLists', (rows) => {
  const all = incRows(rows).map((i) => ({ ...i, cls: incStatus(i) }));
  const first = (rows || [])[0] || {};
  return {
    queue: first.queue || 'Queue', queueUrl: first.queue_url || '', total: Number(first.total) || 0, others: Number(first.others) || 0,
    updated: first.updated_ms, truncated: yes(first.truncated),
    mine: all.filter((i) => i.bucket === 'mine'), unassigned: all.filter((i) => i.bucket === 'unassigned'),
  };
});
// At most 4 rows (Honeycomb SLOs); the rest are counted
hb.registerHelper('top4', (rows) => (rows || []).slice(0, 4));
hb.registerHelper('moreThan4', (rows) => Math.max(0, (rows || []).length - 4));
// The brief shows the most urgent items; `total` counts all of them
hb.registerHelper('notShown', (rows) => (rows && rows.length ? Math.max(0, Number(rows[0].total) - rows.length) : 0));
hb.registerHelper('num', (v) => (v === null || v === undefined || v === '' ? '–' : Number(v).toLocaleString('en-GB')));
hb.registerHelper('inc', (i) => Number(i) + 1);
// The build button of a PR: {label, title, params}. params goes into a hidden span as JSON text (pr-actions.js reads it).
hb.registerHelper('act', (v) => {
  let a = v;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = null; } }
  return a && a.label && a.params ? { label: a.label, title: a.title, params: JSON.stringify(a.params) } : null;
});
hb.registerHelper('json', (v) => {
  if (Array.isArray(v)) return v;
  try { return JSON.parse(v || '[]'); } catch { return []; }
});
// Google Play: the Release Rollout card. One band per app, from the release rows of the
// query (one row per track release, and rows with status 'error' for the errors of an app; an error without an app
// is shown under 'Google Play'). Every text is prepared here, so the cards never print null, NaN or undefined.
//   Stepper: Internal = internal, Closed = alpha and every other track, Open = beta (or open), Production = production.
//   A step shows the newest release of its tracks (the highest version code): 100% when completed, the rollout for
//   inProgress and halted, 'Draft' for a draft and '–' when the track has no release.
//   Production can hold two releases at once (a staged rollout): the stable one (completed, 100% of the users) and a
//   newer one in rollout (inProgress or halted, for example 20%).
//   The rollout card (left side): the release in rollout when it is newer than the stable one, else the stable one.
//   Without either, the newest release of any track that is not a draft (then the newest draft), and the caption
//   says where it is.
//   The Latest Release tile: the stable release ('2.8.1 (100%)'). Without one, the newest release of any track (not
//   a draft when there is another one), with nothing special said.
//   Caption: 'Released 2h ago' (first seen by n8n), or 'Tracked since 8 Dec' when the release was already out at the
//   first run (baseline: its real date is unknown). The tile shows the same caption without 'Released ' ('2h ago').
const text = (v) => (v === null || v === undefined ? '' : String(v));
const STEPS = [['Internal', ['internal']], ['Closed', []], ['Open', ['beta', 'open']], ['Production', ['production']]];
const stepOf = (track) => {
  const t = text(track);
  const i = STEPS.findIndex(([, names]) => names.includes(t));
  return i < 0 ? 1 : i; // alpha, closed and custom tracks are closed testing
};
const PLAY_TONE = { completed: 'good', inProgress: 'warn', halted: 'bad', draft: 'none' };
const PLAY_WORD = { completed: 'Live', inProgress: 'Rolling out', halted: 'Halted', draft: 'Draft' };
const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
const pctText = (n) => String(Math.round(n * 10) / 10) + '%';
// the rollout under a step: 100%, 20%, or a word when there is no percent
const share = (r) => {
  if (r.status === 'completed') return '100%';
  if (Number.isFinite(r.pct) && (r.status === 'inProgress' || r.status === 'halted')) return pctText(r.pct);
  return PLAY_WORD[r.status] || text(r.status) || '–';
};
const pill = (r) => {
  if (r.status === 'completed') return 'Live • 100% rollout';
  if (r.status === 'inProgress' || r.status === 'halted') return PLAY_WORD[r.status] + (Number.isFinite(r.pct) ? ' • ' + pctText(r.pct) : '');
  return PLAY_WORD[r.status] || text(r.status) || 'Unknown';
};
const since = (ms) => {
  const m = Math.max(0, (Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return Math.round(m) + ' min ago';
  if (m < 48 * 60) return Math.round(m / 60) + 'h ago';
  if (m < 14 * 1440) return Math.round(m / 1440) + 'd ago';
  return Math.round(m / 10080) + 'w ago';
};
const day = (ms) => {
  const d = new Date(ms);
  const o = { day: 'numeric', month: 'short' };
  if (d.getFullYear() !== new Date().getFullYear()) o.year = 'numeric';
  return d.toLocaleDateString('en-GB', o);
};
// 'Released 2h ago', 'Tracked since 8 Dec', 'Not released yet' or 'Not tracked yet'
const caption = (r) => {
  if (r.status === 'draft') return 'Not released yet';
  if (!Number.isFinite(r.seen)) return 'Not tracked yet';
  if (r.baseline) return 'Tracked since ' + day(r.seen);
  return 'Released ' + since(r.seen);
};
const codeOf = (r) => (r && Number.isFinite(r.code) ? r.code : -Infinity);
const newest = (list) => list.reduce((best, r) => (!best || codeOf(r) > codeOf(best) ? r : best), null);
// the releases of an app: [stable, the release of the rollout card, the release of the tile]
const pick = (releases) => {
  const prod = releases.filter((x) => x.track === 'production');
  const stable = newest(prod.filter((x) => x.status === 'completed'));
  const rolling = newest(prod.filter((x) => (x.status === 'inProgress' || x.status === 'halted') && (!stable || codeOf(x) > codeOf(stable))));
  const any = newest(releases.filter((x) => x.status !== 'draft')) || newest(releases);
  return [stable, rolling || stable || any, stable || any];
};
const playModel = (rows) => {
  const apps = [];
  for (const r of rows || []) {
    const isError = r.status === 'error';
    const name = text(r.app) || (isError ? 'Google Play' : 'App');
    let app = apps.find((a) => a.app === name);
    if (!app) apps.push((app = { app: name, url: '', releases: [], errors: [] }));
    if (!app.url) app.url = text(r.console_url);
    if (isError) {
      app.errors.push(text(r.message) || 'Unknown error');
      continue;
    }
    const codes = text(r.version_codes);
    const code = num(r.version_code);
    app.releases.push({
      track: text(r.track), status: text(r.status), version: text(r.version_name) || codes || '–', codes,
      code: Number.isFinite(code) ? code : num(codes.split(',')[0]), pct: num(r.rollout_pct), seen: num(r.seen_ms), baseline: yes(r.baseline),
    });
  }
  return apps.map((a) => {
    const steps = STEPS.map(([stepName], i) => {
      const r = newest(a.releases.filter((x) => stepOf(x.track) === i));
      return { name: stepName, tone: r ? PLAY_TONE[r.status] || 'none' : 'empty', share: r ? share(r) : '–' }; // not `pct`: that name is a helper
    });
    const [, latest, tile] = pick(a.releases);
    const out = { app: a.app, url: a.url, errors: a.errors, many: apps.length > 1, hasRelease: !!latest, steps };
    if (!latest) return { ...out, version: '', codes: '', tone: 'none', pill: '', caption: '', tile: { text: '', codes: '', tone: 'none', caption: '' } };
    // a release that is not on production says where it is: 'Internal · ', 'Closed (alpha) · '
    const stepName = STEPS[stepOf(latest.track)][0];
    const where = latest.track === 'production' ? ''
      : stepName + (latest.track && latest.track.toLowerCase() !== stepName.toLowerCase() ? ' (' + latest.track + ')' : '') + ' · ';
    const codes = (r) => (r.codes ? 'Version code ' + r.codes : '');
    return {
      ...out, version: latest.version, codes: codes(latest), tone: PLAY_TONE[latest.status] || 'none',
      pill: pill(latest), caption: where + caption(latest),
      // the tile: '2.8.1 (100%)' and '2h ago' (or 'Tracked since 8 Dec')
      tile: { text: tile.version + ' (' + share(tile) + ')', codes: codes(tile), tone: PLAY_TONE[tile.status] || 'none', caption: caption(tile).replace(/^Released /, '') },
    };
  });
};
hb.registerHelper('playApps', playModel);
// The header of the cards: the console link (when there is one app, or all apps share one link); for the tile also
// whether there are several apps (then each release has its app name) and whether any app has a release
hb.registerHelper('playHead', (rows) => {
  const apps = playModel(rows);
  const urls = [...new Set(apps.map((a) => a.url))];
  return { url: urls.length === 1 ? urls[0] : '', many: apps.length > 1, anyRelease: apps.some((a) => a.hasRelease) };
});
// Google Play: the Release process strip. One entry per app (rows of grafana_play_process), with 3 prepared cells
// {tone, pre, value, cap}: lead time, days since the last production release, and the rollout. Unknown values are '–'.
//   tone: 'ok' (normal), 'none' (grey: unknown or no rollout), 'warn' (a stalled rollout), 'bad' (a halted rollout).
//   pre: a small word before the value ('at least' when the date is only the start of the tracking: baseline).
// Not `pct` as a field name: that is a helper.
// a duration: '< 1 h' (n8n runs hourly, so minutes mean nothing), '30 h' up to 2 days, then '3.5 d' or '12 d'
const dur = (ms) => {
  const m = Math.max(0, ms / 60000);
  if (m < 60) return '< 1 h';
  if (m < 48 * 60) return Math.round(m / 60) + ' h';
  const d = m / 1440;
  return String(d < 10 ? Math.round(d * 10) / 10 : Math.round(d)) + ' d';
};
const dayWord = (n) => (n === 0 ? 'today' : n === 1 ? '1 day' : n + ' days');
const dayOr = (ms, other) => (Number.isFinite(ms) ? day(ms) : other);
const processModel = (rows) => {
  const list = rows || [];
  return list.map((r) => {
    const leadMs = num(r.lead_ms);
    const medianMs = num(r.median_ms);
    const n = num(r.lead_n);
    const lead = !Number.isFinite(leadMs) ? { tone: 'none', pre: '', value: '–', cap: 'Needs 2 releases seen on a track' } : {
      tone: 'ok', pre: '', value: dur(leadMs),
      cap: Number.isFinite(medianMs) ? 'median of last ' + (Number.isFinite(n) && n > 1 ? n : 5) + ': ' + dur(medianMs) : 'median – (1 release)',
    };
    const relDays = num(r.release_days);
    const relMs = num(r.release_ms);
    let since;
    if (!Number.isFinite(relDays)) since = { tone: 'none', pre: '', value: '–', cap: 'No stable production release' };
    else if (yes(r.release_baseline)) {
      // already out at the first run: only "at least"; on the first day not even that
      const cap = 'tracked since ' + dayOr(relMs, 'the first run');
      // first day: the version is the useful fact; the age is shown from the next day
      const ver = text(r.release_version);
      since = relDays >= 1 ? { tone: 'ok', pre: 'at least', value: dayWord(relDays), cap } : ver ? { tone: 'ok', pre: '', value: ver, cap: 'live · ' + cap } : { tone: 'none', pre: '', value: '–', cap };
    } else {
      since = { tone: 'ok', pre: '', value: dayWord(relDays), cap: [text(r.release_version), Number.isFinite(relMs) ? 'released ' + day(relMs) : ''].filter(Boolean).join(' · ') };
    }
    const version = text(r.rollout_version);
    const status = text(r.rollout_status);
    let rollout;
    if (!version && !status) rollout = { tone: 'none', pre: '', value: 'No rollout in progress', cap: '' };
    else {
      const share = num(r.rollout_pct);
      const days = num(r.rollout_days);
      const base = yes(r.rollout_baseline);
      const halted = status === 'halted';
      const stalled = !halted && yes(r.stalled);
      const limit = num(r.stalled_days_limit);
      let time = '';
      if (Number.isFinite(days) && days >= 1) time = 'for ' + (base ? 'at least ' : '') + days + ' d';
      else if (Number.isFinite(days)) time = base ? 'tracked since today' : halted ? 'today' : 'since today';
      // 'halted for 2 d', 'halted today', 'halted · tracked since today'
      const cap = !halted ? time : !time ? 'halted' : time.startsWith('tracked') ? 'halted · ' + time : 'halted ' + time;
      rollout = {
        tone: halted ? 'bad' : stalled ? 'warn' : 'ok', pre: '',
        value: (version || 'Release') + (Number.isFinite(share) ? ' at ' + pctText(share) : ''),
        cap: [cap, stalled ? 'stalled' + (Number.isFinite(limit) ? ' (limit ' + limit + ' d)' : '') : ''].filter(Boolean).join(' · '),
      };
    }
    return { app: text(r.app) || 'App', many: list.length > 1, lead, since, rollout };
  });
};
hb.registerHelper('playProcess', processModel);

// The health banner of the brief: the verdict of the query (computed over all items, also those the brief does not
// show), the word, and the reason (the most urgent item, '+N more' when more items need attention).
hb.registerHelper('health', (rows) => {
  const r = rows && rows.length ? rows[0] : {};
  const tone = r.verdict === 'bad' || r.verdict === 'warn' ? r.verdict : 'good';
  if (tone === 'good') return { tone, ok: true, word: 'Healthy', reason: 'All key metrics are within expected range' };
  const n = num(r.attention);
  const reason = text(r.reason) ? text(r.reason) + (Number.isFinite(n) && n > 1 ? ' · +' + (n - 1) + ' more' : '') : 'See the list below';
  return { tone, ok: false, word: tone === 'bad' ? 'Needs attention' : 'Watch', reason };
});

// The panel view: Grafana shows one panel on the whole screen when the URL has viewPanel=panel-<id>.
// A card shows more (the top crashes) in the panel view.
const params = () => new URLSearchParams(window.location.search);
hb.registerHelper('expanded', (id) => params().get('viewPanel') === 'panel-' + id);
hb.registerHelper('viewUrl', (id, open) => {
  const p = params();
  if (open) p.set('viewPanel', 'panel-' + id);
  else p.delete('viewPanel');
  return window.location.pathname + '?' + p.toString();
});

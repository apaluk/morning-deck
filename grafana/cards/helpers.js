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

// Pull requests: the 3 counts, the PRs per repo (only repos with PRs), and the cells of the PR table
const yes = (v) => v === true || v === 'true' || v === 't' || v === 1;
hb.registerHelper('prCounts', (rows) => {
  const r = rows || [];
  return {
    ready: r.filter((p) => p.list === 'mine' && yes(p.ready)).length,
    problems: r.filter((p) => p.list === 'mine' && yes(p.problem)).length,
    review: r.filter((p) => yes(p.to_review)).length,
    updated: r.length ? r[0].updated_ms : null,
  };
});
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
// At most 4 incident bars; the rest are counted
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

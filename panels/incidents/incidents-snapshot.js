// Builds the Incidents widget data from the Jira Service Management queues (config.json → incidents.queues), and
// returns it. The Store incidents node saves it in Postgres. One entry of `queues` for each queue; the nodes before this
// one ran once for each queue, in the same order.
//   mine       = assigned to me, sorted by time to resolution (least time left first)
//   unassigned = no assignee, same order
//   others     = only counted (per person in the tooltip)
const CONFIG = __CONFIG__;
const JIRA = CONFIG.incidents.jiraUrl;
const SLA_FIELD = CONFIG.incidents.slaField; // the "Time to resolution" SLA field

const configs = $('Incidents config').all().map((i) => i.json);
const queueAnswers = $('Get incident queue').all().map((i) => i.json);
const users = $('Get Jira user').all().map((i) => i.json);
const searches = $input.all().map((i) => i.json);

const toItem = (i) => {
  const f = i.fields ?? {};
  const c = f[SLA_FIELD]?.ongoingCycle;
  return {
    key: i.key,
    title: f.summary,
    url: JIRA + '/browse/' + i.key,
    type: f.issuetype?.name,
    status: f.status?.name,
    statusCategory: f.status?.statusCategory?.key,
    priority: f.priority?.name,
    assignee: f.assignee?.displayName ?? null,
    assigneeId: f.assignee?.accountId ?? null,
    // time to resolution: remaining ms (negative when breached), null when no running SLA cycle
    sla: c ? {
      remainingMs: c.remainingTime?.millis ?? null,
      remaining: c.remainingTime?.friendly ?? null,
      breached: !!c.breached,
      paused: !!c.paused,
      breachAt: c.breachTime?.iso8601 ?? null,
    } : null,
  };
};
const bySla = (a, b) => (a.sla?.remainingMs ?? Infinity) - (b.sla?.remainingMs ?? Infinity);

const queues = configs.map((cfg, n) => {
  const queue = queueAnswers[n] ?? {};
  const me = users[n] ?? {};
  const res = searches[n] ?? {};
  const errors = [queue, me, res].filter((x) => x.error).map((x) => x.error.message ?? String(x.error));
  const items = (res.issues ?? []).map(toItem);
  const mine = items.filter((i) => me.accountId && i.assigneeId === me.accountId).sort(bySla);
  const unassigned = items.filter((i) => !i.assigneeId).sort(bySla);
  const others = items.filter((i) => i.assigneeId && i.assigneeId !== me.accountId);
  const byPerson = {};
  others.forEach((i) => { byPerson[i.assignee] = (byPerson[i.assignee] ?? 0) + 1; });
  return {
    serviceDesk: cfg.serviceDesk,
    queueId: cfg.queueId,
    queue: queue.name ?? 'Queue ' + cfg.queueId,
    queueUrl: JIRA + '/jira/servicedesk/projects/' + cfg.serviceDesk + '/queues/custom/' + cfg.queueId,
    total: items.length,
    truncated: res.isLast === false,
    mine,
    mineInProgress: mine.filter((i) => (i.status ?? '').toLowerCase() === 'in progress').length,
    unassigned,
    othersCount: others.length,
    othersByPerson: byPerson,
    errors,
  };
});

return [{ json: { generatedAt: new Date().toISOString(), queues } }];

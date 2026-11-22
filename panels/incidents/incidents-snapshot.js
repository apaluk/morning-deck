// Builds the Incidents card data from a Jira Service Management queue (config.json → incidents),
// saves it in static data (`incidents`) and returns it.
//   mine       = assigned to me, sorted by time to resolution (least time left first)
//   unassigned = no assignee, same order
//   others     = only counted (per person in the tooltip)
const CONFIG = __CONFIG__;
const JIRA = CONFIG.incidents.jiraUrl;
const SLA_FIELD = CONFIG.incidents.slaField; // the "Time to resolution" SLA field

const queue = $('Get incident queue').first().json;
const me = $('Get Jira user').first().json;
const res = $input.first().json;
const errors = [queue, me, res].filter((x) => x.error).map((x) => x.error.message ?? String(x.error));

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

const items = (res.issues ?? []).map(toItem);
const mine = items.filter((i) => me.accountId && i.assigneeId === me.accountId).sort(bySla);
const unassigned = items.filter((i) => !i.assigneeId).sort(bySla);
const others = items.filter((i) => i.assigneeId && i.assigneeId !== me.accountId);
const byPerson = {};
others.forEach((i) => { byPerson[i.assignee] = (byPerson[i.assignee] ?? 0) + 1; });

const incidents = {
  generatedAt: new Date().toISOString(),
  queue: queue.name ?? 'Queue ' + CONFIG.incidents.queueId,
  queueUrl: JIRA + '/jira/servicedesk/projects/' + CONFIG.incidents.serviceDesk + '/queues/custom/' + CONFIG.incidents.queueId,
  total: items.length,
  truncated: res.isLast === false,
  mine,
  mineInProgress: mine.filter((i) => (i.status ?? '').toLowerCase() === 'in progress').length,
  unassigned,
  othersCount: others.length,
  othersByPerson: byPerson,
  errors,
};
$getWorkflowStaticData('global').incidents = incidents;
return [{ json: incidents }];

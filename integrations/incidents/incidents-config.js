// Incidents panel: one item for each queue (config.json → incidents.queues, injected by scripts/build.mjs).
// The next nodes read the queue, the user and the tickets of each item. The entry node is started by the panel before
// it. Its input is not used.
const CONFIG = __CONFIG__;
const { jiraUrl, queues = [] } = CONFIG.incidents;
return queues.map((q) => ({ json: { jiraUrl, serviceDesk: q.serviceDesk, queueId: q.queueId } }));

// Sprint panel: the Jira search request for the tickets of the current sprint.
// Values come from config.json → sprint (injected by scripts/build.mjs).
//   jql              = which tickets (for example: project = KEY AND sprint in openSprints() AND <team filter>)
//   storyPointsField = the custom field with the story points
//   sprintField      = the custom field with the sprints of a ticket (for the sprint name and end date)
// The entry node is started by the panel before it. Its input is not used.
const CONFIG = __CONFIG__;
const S = CONFIG.sprint;
const fields = ['summary', 'status', 'issuetype', 'assignee', 'components', 'labels', S.storyPointsField, S.sprintField];
return [{ json: { jql: S.jql, fields, maxResults: 100 } }];

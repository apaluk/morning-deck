// Sprint panel: the Jira search request for the tickets of the current sprint, one item for each board
// (config.json → sprint.boards, injected by scripts/build.mjs).
//   board.jql        = which tickets (for example: project = KEY AND sprint in openSprints() AND <team filter>)
//   storyPointsField = the custom field with the story points (shared by the boards)
//   sprintField      = the custom field with the sprints of a ticket (for the sprint name and end date)
// Each item has the search request (`request`) and the board it is for. The entry node is started by the panel before it.
// Its input is not used.
const CONFIG = __CONFIG__;
const S = CONFIG.sprint;
const fields = ['summary', 'status', 'issuetype', 'assignee', 'components', 'labels', S.storyPointsField, S.sprintField];
return (S.boards ?? []).map((board) => ({ json: { request: { jql: board.jql, fields, maxResults: 100 }, board } }));

// Runs last, after all panels are registered.
// Auto refresh when the page is opened (or the tab comes back) with data older than 10 minutes
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && stale()) refresh(); });
setInterval(render, 60000);
render();
if (stale()) refresh();

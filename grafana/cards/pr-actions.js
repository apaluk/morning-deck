// Business Text afterRender of the PR card: the build buttons (Rerun, Rebuild, Run build) of my PRs.
// A click sends the params to the n8n webhook <path>/action (the dashboard variable action_url).
// The body is form-encoded, so the browser sends a simple CORS request without a preflight.
const root = context.element || document;
const DEFAULT_URL = 'http://localhost:5678/webhook/morning-deck/action';
let url = DEFAULT_URL;
if (typeof context.grafana?.replaceVariables === 'function') {
  const v = context.grafana.replaceVariables('${action_url}');
  if (v && v.indexOf('$') < 0) url = v;
}
const buttons = [...root.querySelectorAll('.mdk .act')];
const timers = [];
const handlers = buttons.map((button) => {
  const p = button.querySelector('.act-params');
  let params = null;
  try { params = JSON.parse(p ? p.textContent : ''); } catch { params = null; }
  const label = button.firstChild ? button.firstChild.textContent : button.textContent;
  const onClick = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!params || button.classList.contains('busy') || button.classList.contains('done')) return;
    button.classList.remove('fail');
    button.classList.add('busy');
    button.textContent = '…';
    try {
      const res = await fetch(url, { method: 'POST', body: new URLSearchParams(params) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      button.classList.remove('busy');
      button.classList.add('done');
      button.textContent = 'Queued ✓';
      // Show the new build state when n8n has saved the next snapshot
      timers.push(setTimeout(() => { if (typeof context.grafana?.refresh === 'function') context.grafana.refresh(); }, 5000));
    } catch (err) {
      console.error('Morning Deck: the build action failed', err);
      button.classList.remove('busy');
      button.classList.add('fail');
      button.textContent = 'Failed · ' + label;
      button.title = 'The request to ' + url + ' failed. Click to try again.';
    }
  };
  button.addEventListener('click', onClick);
  return [button, onClick];
});
return () => {
  handlers.forEach(([b, h]) => b.removeEventListener('click', h));
  timers.forEach(clearTimeout);
};

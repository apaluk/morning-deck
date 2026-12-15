// Business Text afterRender of the brief: the Setup and Refresh buttons.
// Refresh fetches new data, then shows it: it calls the n8n webhook <path>/refresh, which runs the whole workflow and
// answers when the run is done (about 20 to 60 s), then runs the queries of all panels again (context.grafana.refresh,
// else a page reload). The address is the dashboard variable action_url with /refresh in place of /action. The body is
// form-encoded, so the browser sends a simple CORS request without a preflight. If n8n fails or does not answer in
// 3 minutes, the board still shows the data that is in the database, and the button title says what failed.
const root = context.element || document;
// The Setup button: its address is the hidden variable setup_url (the setup service sets it)
const setup = root.querySelector('.mdk .setup');
if (setup && typeof context.grafana?.replaceVariables === 'function') setup.href = context.grafana.replaceVariables('${setup_url}');
const DEFAULT_URL = 'http://localhost:5678/webhook/morning-deck/refresh';
let url = DEFAULT_URL;
if (typeof context.grafana?.replaceVariables === 'function') {
  const v = context.grafana.replaceVariables('${action_url}');
  if (v && v.indexOf('$') < 0) url = v.replace(/\/action\/?$/, '/refresh');
}
const button = root.querySelector('.mdk .refresh');
if (button) {
  const reload = () => {
    if (typeof context.grafana?.refresh === 'function') context.grafana.refresh();
    else window.location.reload();
  };
  const onClick = async () => {
    if (button.classList.contains('busy')) return;
    button.classList.remove('fail');
    button.classList.add('busy');
    button.textContent = '↻ Fetching new data…';
    try {
      const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ from: 'board' }), signal: AbortSignal.timeout(180000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      button.classList.remove('busy');
      button.textContent = '↻ Refresh';
    } catch (err) {
      console.error('Morning Deck: the n8n refresh failed', err);
      button.classList.remove('busy');
      button.classList.add('fail');
      button.textContent = '↻ Refresh failed';
      button.title = 'The request to ' + url + ' failed (' + err.message + '). The board shows the data in the database. Click to try again.';
    }
    reload();
  };
  button.addEventListener('click', onClick);
  return () => button.removeEventListener('click', onClick);
}

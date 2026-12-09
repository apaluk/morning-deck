// Business Text afterRender of the brief: the refresh button. The dashboard has no control bar, so this button
// runs the queries of all panels again (context.grafana.refresh), or reloads the page if that is not available.
const root = context.element || document;
// The Setup button: its address is the hidden variable setup_url (the setup service sets it)
const setup = root.querySelector('.mdk .setup');
if (setup && typeof context.grafana?.replaceVariables === 'function') setup.href = context.grafana.replaceVariables('${setup_url}');
const button = root.querySelector('.mdk .refresh');
if (button) {
  const onClick = () => {
    button.classList.add('busy');
    if (typeof context.grafana?.refresh === 'function') context.grafana.refresh();
    else window.location.reload();
  };
  button.addEventListener('click', onClick);
  return () => button.removeEventListener('click', onClick);
}

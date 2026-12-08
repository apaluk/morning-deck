// Business Text afterRender of the Incidents card: a click on the card (outside a link) opens the panel view.
// It clicks the "my incidents" link, and Grafana follows it.
const root = context.element || document;
const card = root.querySelector('.mdk.sla:not(.open)');
const open = card && card.querySelector('a.ia-h');
const onClick = (e) => {
  if (e.target.closest('a')) return;
  open.click();
};
if (open) card.addEventListener('click', onClick);
return () => { if (open) card.removeEventListener('click', onClick); };

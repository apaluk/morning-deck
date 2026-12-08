// Business Text afterRender of the sprint card: the filter chips (All, Android, iOS, BFF, Mine) set the dashboard
// variable `platform`. The card reads the current value from its query (data-current), so it is right after a
// reload or a shared link. Same method as the range chooser (range.js): locationService.partial changes the
// variable without a page reload; without it the URL changes and the page reloads.
// Keyboard: the group is a radiogroup. The arrow keys, Home and End move the choice and select it.
const root = context.element || document;
const group = root.querySelector('.mdk .spr-chips');
if (group) {
  const radios = [...group.querySelectorAll('[role="radio"]')];
  const values = radios.map((r) => r.dataset.value);
  const show = (value) => {
    const i = Math.max(0, values.indexOf(value));
    radios.forEach((r, j) => {
      r.setAttribute('aria-checked', j === i ? 'true' : 'false');
      r.tabIndex = j === i ? 0 : -1;
    });
    return i;
  };
  const apply = (value) => {
    const location = context.grafana?.locationService;
    if (location && typeof location.partial === 'function') {
      location.partial({ 'var-platform': value }, true);
    } else {
      const url = new URL(window.location.href);
      url.searchParams.set('var-platform', value);
      window.location.href = url.toString();
    }
  };
  const pick = (i, byKey) => {
    const value = values[(i + values.length) % values.length];
    show(value);
    // The card is drawn again when the variable changes: ask the next render to put the focus back on the choice
    window.__mdkSprintFocus = !!byKey;
    if (byKey) radios[values.indexOf(value)].focus();
    apply(value);
  };
  const onClick = (event) => {
    const i = radios.indexOf(event.target.closest('[role="radio"]'));
    if (i >= 0 && radios[i].getAttribute('aria-checked') !== 'true') pick(i, false);
  };
  const onKey = (event) => {
    const i = radios.indexOf(event.target.closest('[role="radio"]'));
    if (i < 0) return;
    const next = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: values.length - 1 }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      pick(next, true);
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (radios[i].getAttribute('aria-checked') !== 'true') pick(i, true);
    }
  };
  const current = show(group.dataset.current);
  if (window.__mdkSprintFocus) {
    window.__mdkSprintFocus = false;
    radios[current].focus();
  }
  group.addEventListener('click', onClick);
  group.addEventListener('keydown', onKey);
  return () => {
    group.removeEventListener('click', onClick);
    group.removeEventListener('keydown', onKey);
  };
}

// Business Text afterRender of the range chooser: a segmented control that sets the dashboard variable `range`
// (24h, 7d, 30d, 90d). The Crashlytics graphs read that variable. The card reads the current value from its query
// (data-current), so it is right after a reload or a shared link.
// A click sets the variable with locationService.partial, so the panels run again without a page reload. Without
// locationService it changes var-range in the URL and reloads the page.
// Keyboard: the group is a radiogroup. The arrow keys, Home and End move the choice and select it.
const root = context.element || document;
const track = root.querySelector('.mdk .rng-track');
if (track) {
  const radios = [...track.querySelectorAll('[role="radio"]')];
  const pill = track.querySelector('.rng-pill');
  const text = root.querySelector('.mdk .rng-text');
  const NAME = { '24h': 'last 24 hours, 1 point per hour', '7d': 'last 7 days, 1 point per hour', '30d': 'last 30 days, 1 point per day', '90d': 'last 90 days, 1 point per day' };
  const values = radios.map((r) => r.dataset.value);

  // Shows the choice: the pill moves to the segment (a CSS transition), the caption and the radio state change.
  const show = (value) => {
    const i = Math.max(0, values.indexOf(value));
    pill.style.transform = 'translateX(' + i * 100 + '%)';
    radios.forEach((r, j) => {
      r.setAttribute('aria-checked', j === i ? 'true' : 'false');
      r.tabIndex = j === i ? 0 : -1;
    });
    if (text) text.textContent = NAME[values[i]] || '';
    return i;
  };
  const apply = (value) => {
    const location = context.grafana?.locationService;
    if (location && typeof location.partial === 'function') {
      location.partial({ 'var-range': value }, true);
    } else {
      const url = new URL(window.location.href);
      url.searchParams.set('var-range', value);
      window.location.href = url.toString();
    }
  };
  const pick = (i, byKey) => {
    const value = values[(i + values.length) % values.length];
    show(value);
    // The card is drawn again when the variable changes: ask the next render to put the focus back on the choice
    window.__mdkRangeFocus = !!byKey;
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

  // First draw: no motion. The transition starts with the next frame, so only a later choice slides.
  const current = show(track.dataset.current);
  const frame = requestAnimationFrame(() => requestAnimationFrame(() => root.querySelector('.mdk.rng')?.classList.add('ready')));
  if (window.__mdkRangeFocus) {
    window.__mdkRangeFocus = false;
    radios[current].focus();
  }
  track.addEventListener('click', onClick);
  track.addEventListener('keydown', onKey);
  return () => {
    cancelAnimationFrame(frame);
    track.removeEventListener('click', onClick);
    track.removeEventListener('keydown', onKey);
  };
}

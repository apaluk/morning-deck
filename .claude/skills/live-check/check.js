// Paste into javascript_tool on the live board. It waits for the widgets, then reports each one.
const KEYS = ['prs'];          // the gs-id of each changed widget
const EXPECT = [];             // CSS selectors of the new elements, searched in each widget
await new Promise((r) => setTimeout(r, 2500));
const full = new URLSearchParams(location.search).has('viewPanel');
const report = (key) => {
  const root = full ? document.querySelector('.full-card') : document.querySelector(`.grid-stack-item[gs-id="${key}"]`);
  if (!root) return { key, found: false };
  const box = root.getBoundingClientRect();
  const visible = (sel) => [...root.querySelectorAll(sel)].some((e) => e.offsetWidth > 0 && e.offsetHeight > 0);
  return {
    key, found: true, w: Math.round(box.width), h: Math.round(box.height),
    err: root.querySelector('.card-err')?.textContent ?? null,
    empty: root.innerText.trim().length === 0,
    expect: Object.fromEntries(EXPECT.map((s) => [s, visible(s)])),
    overflowX: root.scrollWidth > root.clientWidth + 1,
  };
};
({
  url: location.pathname + location.search,
  back: [...document.querySelectorAll('a')].some((a) => a.textContent.includes('Back to the board')),
  widgets: full ? [report(KEYS[0])] : KEYS.map(report),
});

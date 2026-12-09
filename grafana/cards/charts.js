// Business Text runs this after each render (afterRender). It draws the small graphs of the Crashlytics cards as SVG.
// Each .chart holds its points as JSON text in .series: [[time in ms, value], ...]. The graph shows only the time
// range that has data, at most 3 grid lines, no points, and it never goes above 100 %. It does not zoom.
// On hover, a tooltip shows the value and the date and time of the nearest point. Daily points (30 and 90 days) show
// only the date, because the step is a day. The points come from the range chooser: the graph draws what it gets.
// .limit holds the bad-behaviour value: a red dashed line. The data always fills at least 40 % of the height, so the
// line does not look flat. The axis takes in the red line only when the data can still fill 40 %; otherwise a red
// line out of range is not drawn. The axis keeps a little space above and below the highest and lowest value.
const root = context.element || document;
const NS = 'http://www.w3.org/2000/svg';
const trim = (v) => String(Number(v.toFixed(2))) + '%';
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const timeLabel = (t, withDay, daily) => new Date(t).toLocaleString('en-GB', daily ? { day: 'numeric', month: 'short' } : withDay ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' });
// The smallest round step (1, 2, 2.5 or 5 × 10^n) with at most 3 values between lo and hi
const niceStep = (lo, hi) => {
  let p = 10 ** Math.floor(Math.log10((hi - lo) / 3));
  for (;;) {
    for (const f of [1, 2, 2.5, 5]) {
      const step = f * p;
      if (Math.floor(hi / step + 1e-9) - Math.ceil(lo / step - 1e-9) + 1 <= 3) return step;
    }
    p *= 10;
  }
};
const add = (parent, tag, attrs, text) => {
  const e = document.createElementNS(NS, tag);
  Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v));
  if (text !== undefined) e.textContent = text;
  parent.appendChild(e);
  return e;
};

const draw = (el) => {
  if (!el.dataset.points) el.dataset.points = el.querySelector('.series')?.textContent || '[]';
  if (el.dataset.limit === undefined) el.dataset.limit = el.querySelector('.limit')?.textContent || '';
  let pts;
  try { pts = JSON.parse(el.dataset.points).filter((p) => p[1] !== null); } catch { pts = []; }
  el.textContent = '';
  if (!pts.length) {
    el.innerHTML = '<div class="chart-none">No data yet</div>';
    return;
  }
  const W = el.clientWidth || 240;
  const H = el.clientHeight || 80;
  const left = 44, right = 6, top = 6, bottom = 16;
  const vals = pts.map((p) => Number(p[1]));
  const limit = el.dataset.limit === '' ? null : Number(el.dataset.limit);
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  if (hi - lo < 0.02) { lo -= 0.1; hi += 0.1; }
  const span = (a, b) => [Math.max(0, a - (b - a) * 0.15), Math.min(100, b + (b - a) * 0.15)];
  let [y0, y1] = span(lo, hi);
  if (limit !== null) {
    const [l0, l1] = span(Math.min(lo, limit), Math.max(hi, limit));
    if ((hi - lo) / (l1 - l0) >= 0.4) [y0, y1] = [l0, l1];
  }
  const step = niceStep(y0, y1);
  const t0 = pts[0][0];
  const t1 = pts[pts.length - 1][0];
  const x = (t) => (t1 === t0 ? left + (W - left - right) / 2 : left + ((t - t0) / (t1 - t0)) * (W - left - right));
  const y = (v) => top + (1 - (v - y0) / (y1 - y0)) * (H - top - bottom);

  const svg = add(el, 'svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` });
  for (let v = Math.ceil(y0 / step - 1e-9) * step; v <= y1 + step / 1000; v += step) {
    add(svg, 'line', { class: 'grid', x1: left, x2: W - right, y1: y(v), y2: y(v) });
    add(svg, 'text', { class: 'tick', x: left - 6, y: y(v) + 3, 'text-anchor': 'end' }, trim(v));
  }
  const withDay = !sameDay(t0, t1);
  const daily = pts.length > 1 && pts[1][0] - pts[0][0] >= 20 * 3600000; // one point per day
  add(svg, 'text', { class: 'tick', x: left, y: H - 3, 'text-anchor': 'start' }, timeLabel(t0, withDay, daily));
  if (t1 !== t0) add(svg, 'text', { class: 'tick', x: W - right, y: H - 3, 'text-anchor': 'end' }, timeLabel(t1, withDay, daily));
  const line = pts.map((p, i) => (i ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + y(Number(p[1])).toFixed(1)).join(' ');
  if (pts.length > 1) {
    add(svg, 'path', { class: 'area', d: `${line} L${x(t1).toFixed(1)} ${y(y0)} L${x(t0).toFixed(1)} ${y(y0)} Z` });
  }
  if (limit !== null && limit >= y0 && limit <= y1) {
    add(svg, 'line', { class: 'bad-line', x1: left, x2: W - right, y1: y(limit), y2: y(limit) });
  }
  if (pts.length > 1) add(svg, 'path', { class: 'line', d: line });
  else add(svg, 'line', { class: 'line', x1: left, x2: W - right, y1: y(vals[0]), y2: y(vals[0]) });

  // Hover: a guide line, a dot on the nearest point and a tooltip with the value, the date and the time
  const name = el.classList.contains('anr') ? 'ANR rate' : 'crash-free users';
  const guide = add(svg, 'line', { class: 'hover-line', x1: 0, x2: 0, y1: top, y2: H - bottom, visibility: 'hidden' });
  const dot = add(svg, 'circle', { class: 'hover-dot', r: 3.5, cx: 0, cy: 0, visibility: 'hidden' });
  add(svg, 'rect', { class: 'hover-area', x: left, y: 0, width: Math.max(0, W - left - right), height: H, fill: 'transparent' });
  const tip = document.createElement('div');
  tip.className = 'chart-tip';
  const tipValue = document.createElement('b');
  const tipTime = document.createElement('div');
  tip.append(tipValue, tipTime);
  el.appendChild(tip);
  const show = (event) => {
    const mx = event.clientX - svg.getBoundingClientRect().left;
    let best = pts[0];
    for (const p of pts) if (Math.abs(x(p[0]) - mx) < Math.abs(x(best[0]) - mx)) best = p;
    const px = x(best[0]);
    const py = y(Number(best[1]));
    guide.setAttribute('x1', px);
    guide.setAttribute('x2', px);
    dot.setAttribute('cx', px);
    dot.setAttribute('cy', py);
    guide.setAttribute('visibility', 'visible');
    dot.setAttribute('visibility', 'visible');
    tipValue.textContent = Number(best[1]).toFixed(2) + '% ' + name;
    tipTime.textContent = new Date(best[0]).toLocaleString('en-GB', daily ? { weekday: 'short', day: 'numeric', month: 'short' } : { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    tip.style.display = 'block';
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    tip.style.left = Math.min(Math.max(0, px - tw / 2), W - tw) + 'px';
    tip.style.top = (py - th - 8 >= 0 ? py - th - 8 : Math.min(H - th, py + 10)) + 'px';
  };
  const hide = () => {
    guide.setAttribute('visibility', 'hidden');
    dot.setAttribute('visibility', 'hidden');
    tip.style.display = 'none';
  };
  svg.addEventListener('mousemove', show);
  svg.addEventListener('mouseleave', hide);
};

// The graph is drawn for the width of its box. When the box changes width (a resize of the window, the phone and
// tablet layout, the edit mode of Grafana, the graphs going below each other), it is drawn again for the new width.
root.querySelectorAll('.mdk .chart').forEach((el) => {
  draw(el);
  el.__mdkW = el.clientWidth;
  if (typeof ResizeObserver === 'function' && !el.__mdkResize) {
    el.__mdkResize = new ResizeObserver(() => {
      const w = el.clientWidth;
      if (!w || w === el.__mdkW) return;
      el.__mdkW = w;
      requestAnimationFrame(() => draw(el));
    });
    el.__mdkResize.observe(el);
  }
});

/* Hand-rolled inline SVG. No chart library: the shapes here are simple, and a
   dependency would be larger than the code it replaced. Every chart is drawn in
   a viewBox and scaled by CSS, so it stays sharp and responsive. */

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtMoney = v => {
  const a = Math.abs(v);
  if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return (v / 1e3).toFixed(0) + 'k';
  return v.toFixed(0);
};

function frame(w, h, pad) {
  return {
    w, h, pad,
    x: (v, lo, hi) => pad.l + (v - lo) / ((hi - lo) || 1) * (w - pad.l - pad.r),
    y: (v, lo, hi) => h - pad.b - (v - lo) / ((hi - lo) || 1) * (h - pad.t - pad.b),
  };
}

/* ---- profit against cutoff ---------------------------------------------- */
export function profitChart(curve, cutoff, best, { w = 560, h = 220 } = {}) {
  const pad = { l: 52, r: 12, t: 14, b: 30 };
  const f = frame(w, h, pad);
  const xs = curve.map(c => c.cutoff);
  const ys = curve.map(c => c.profit);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const y1 = Math.max(...ys, 0), y0 = Math.min(...ys, 0);
  const px = v => f.x(v, x0, x1), py = v => f.y(v, y0, y1);

  const line = curve.map((c, i) => `${i ? 'L' : 'M'}${px(c.cutoff).toFixed(1)},${py(c.profit).toFixed(1)}`).join('');
  const area = `${line}L${px(x1).toFixed(1)},${py(0).toFixed(1)}L${px(x0).toFixed(1)},${py(0).toFixed(1)}Z`;

  const yTicks = [y0, y0 + (y1 - y0) / 2, y1].map(v =>
    `<line x1="${pad.l}" y1="${py(v).toFixed(1)}" x2="${w - pad.r}" y2="${py(v).toFixed(1)}" stroke="var(--grid)"/>
     <text x="${pad.l - 8}" y="${(py(v) + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--text3)">${fmtMoney(v)}</text>`).join('');
  const xTicks = [x0, (x0 + x1) / 2, x1].map(v =>
    `<text x="${px(v).toFixed(1)}" y="${h - 10}" text-anchor="middle" font-size="10" fill="var(--text3)">${Math.round(v)}</text>`).join('');

  const cur = curve.reduce((a, c) => (Math.abs(c.cutoff - cutoff) < Math.abs(a.cutoff - cutoff) ? c : a));
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Profit against cutoff score">
    ${yTicks}${xTicks}
    <path d="${area}" fill="var(--accent)" opacity=".10"/>
    <path d="${line}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round"/>
    ${py(0) < h - pad.b ? `<line x1="${pad.l}" y1="${py(0).toFixed(1)}" x2="${w - pad.r}" y2="${py(0).toFixed(1)}" stroke="var(--text3)" stroke-dasharray="3 3"/>` : ''}
    <line x1="${px(best.cutoff).toFixed(1)}" y1="${pad.t}" x2="${px(best.cutoff).toFixed(1)}" y2="${h - pad.b}"
          stroke="var(--amber)" stroke-width="1.2" stroke-dasharray="4 3"/>
    <text x="${px(best.cutoff).toFixed(1)}" y="${pad.t - 3}" text-anchor="middle" font-size="10" fill="var(--amber)">optimum ${best.cutoff}</text>
    <line x1="${px(cur.cutoff).toFixed(1)}" y1="${pad.t}" x2="${px(cur.cutoff).toFixed(1)}" y2="${h - pad.b}" stroke="var(--text)" stroke-width="1.2"/>
    <circle cx="${px(cur.cutoff).toFixed(1)}" cy="${py(cur.profit).toFixed(1)}" r="4" fill="var(--accent)" stroke="var(--bg)" stroke-width="2"/>
    <text x="${w - pad.r}" y="${pad.t + 8}" text-anchor="end" font-size="10.5" fill="var(--text2)">profit at cutoff ${Math.round(cur.cutoff)}: ${fmtMoney(cur.profit)}</text>
  </svg>`;
}

/* ---- score distribution, split at the cutoff ---------------------------- */
export function distributionChart(points, cutoff, { w = 560, h = 220, bins = 44 } = {}) {
  const pad = { l: 52, r: 12, t: 14, b: 30 };
  const f = frame(w, h, pad);
  const lo = Math.min(...points), hi = Math.max(...points);
  const width = (hi - lo) / bins || 1;
  const counts = new Array(bins).fill(0);
  for (const p of points) counts[Math.min(bins - 1, Math.floor((p - lo) / width))]++;
  const maxC = Math.max(...counts);
  const px = v => f.x(v, lo, hi), py = v => f.y(v, 0, maxC);

  const bars = counts.map((c, i) => {
    const cx = lo + (i + 0.5) * width;
    const approved = cx >= cutoff;
    const x = px(lo + i * width), bw = Math.max(1, px(lo + (i + 1) * width) - x - 1);
    return `<rect x="${x.toFixed(1)}" y="${py(c).toFixed(1)}" width="${bw.toFixed(1)}" height="${(h - pad.b - py(c)).toFixed(1)}"
      fill="${approved ? 'var(--accent)' : 'var(--text3)'}" opacity="${approved ? .85 : .32}"/>`;
  }).join('');

  const xTicks = [lo, (lo + hi) / 2, hi].map(v =>
    `<text x="${px(v).toFixed(1)}" y="${h - 10}" text-anchor="middle" font-size="10" fill="var(--text3)">${Math.round(v)}</text>`).join('');

  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Score distribution split at the cutoff">
    <line x1="${pad.l}" y1="${h - pad.b}" x2="${w - pad.r}" y2="${h - pad.b}" stroke="var(--grid)"/>
    ${bars}${xTicks}
    <line x1="${px(Math.max(lo, Math.min(hi, cutoff))).toFixed(1)}" y1="${pad.t}"
          x2="${px(Math.max(lo, Math.min(hi, cutoff))).toFixed(1)}" y2="${h - pad.b}"
          stroke="var(--text)" stroke-width="1.4"/>
    <text x="${pad.l}" y="${pad.t + 6}" font-size="10.5" fill="var(--text3)">declined</text>
    <text x="${w - pad.r}" y="${pad.t + 6}" text-anchor="end" font-size="10.5" fill="var(--accent)">approved</text>
  </svg>`;
}

/* ---- WoE by bin, for one feature ---------------------------------------- */
export function woeChart(bins, { w = 300, h = 96 } = {}) {
  const pad = { l: 6, r: 6, t: 8, b: 8 };
  const vals = bins.map(b => b.woe);
  const m = Math.max(0.35, ...vals.map(Math.abs));
  const bw = (w - pad.l - pad.r) / bins.length;
  const mid = pad.t + (h - pad.t - pad.b) / 2;
  const half = (h - pad.t - pad.b) / 2;
  const bars = bins.map((b, i) => {
    const hh = Math.abs(b.woe) / m * half;
    const x = pad.l + i * bw + 1.5;
    // negative WoE = safer than the book average, positive = riskier
    return `<rect x="${x.toFixed(1)}" y="${(b.woe > 0 ? mid : mid - hh).toFixed(1)}"
      width="${(bw - 3).toFixed(1)}" height="${hh.toFixed(1)}" rx="1.5"
      fill="${b.woe > 0 ? 'var(--red)' : 'var(--green)'}" opacity=".8"/>`;
  }).join('');
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Weight of evidence by bin">
    ${bars}<line x1="${pad.l}" y1="${mid}" x2="${w - pad.r}" y2="${mid}" stroke="var(--grid)"/>
  </svg>`;
}

export { fmtMoney, esc };

/* ---- gap closed against the cost of closing it -------------------------- */
export function rejectChart(points, current, { w = 560, h = 220 } = {}) {
  const pad = { l: 54, r: 14, t: 16, b: 32 };
  const f = frame(w, h, pad);
  const xs = points.map(p => p.cost), ys = points.map(p => p.through);
  const x0 = 0, x1 = Math.max(...xs, 1);
  const lo = Math.min(...ys), hi = Math.max(...ys, points[0].ceiling);
  const pad2 = (hi - lo) * 0.15 || 0.01;
  const py = v => f.y(v, lo - pad2, hi + pad2), px = v => f.x(v, x0, x1);

  const line = points.map((p, i) => `${i ? 'L' : 'M'}${px(p.cost).toFixed(1)},${py(p.through).toFixed(1)}`).join('');
  const ceil = points[0].ceiling;
  const ticks = [lo, (lo + hi) / 2, hi].map(v =>
    `<line x1="${pad.l}" y1="${py(v).toFixed(1)}" x2="${w - pad.r}" y2="${py(v).toFixed(1)}" stroke="var(--grid)"/>
     <text x="${pad.l - 8}" y="${(py(v) + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--text3)">${v.toFixed(2)}</text>`).join('');
  const xt = [x0, x1 / 2, x1].map(v =>
    `<text x="${px(v).toFixed(1)}" y="${h - 10}" text-anchor="middle" font-size="10" fill="var(--text3)">£${fmtMoney(v)}</text>`).join('');

  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Gini against the cost of random accepts">
    ${ticks}${xt}
    <line x1="${pad.l}" y1="${py(ceil).toFixed(1)}" x2="${w - pad.r}" y2="${py(ceil).toFixed(1)}"
          stroke="var(--amber)" stroke-dasharray="4 3"/>
    <text x="${w - pad.r}" y="${(py(ceil) - 5).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--amber)">ceiling ${ceil.toFixed(3)}</text>
    <path d="${line}" fill="none" stroke="var(--accent)" stroke-width="2"/>
    ${points.map(p => `<circle cx="${px(p.cost).toFixed(1)}" cy="${py(p.through).toFixed(1)}" r="2.5" fill="var(--accent)" opacity=".55"/>`).join('')}
    <circle cx="${px(current.cost).toFixed(1)}" cy="${py(current.through).toFixed(1)}" r="5" fill="var(--accent)" stroke="var(--bg)" stroke-width="2"/>
    <text x="${pad.l}" y="${pad.t}" font-size="10.5" fill="var(--text3)">through-the-door Gini vs losses deliberately incurred</text>
  </svg>`;
}

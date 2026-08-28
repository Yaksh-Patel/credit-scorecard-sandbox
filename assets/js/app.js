/* Wiring only: every number shown here comes from scorecard.js / metrics.js,
   which tools/check_parity.mjs holds to the Python reference. */
import * as S from './scorecard.js';
import { gini, ks, makeFastEconomics } from './metrics.js';
import { profitChart, distributionChart, woeChart, fmtMoney } from './charts.js';

const $ = id => document.getElementById(id);
const pct = (v, d = 1) => (v * 100).toFixed(d) + '%';
const money = v => (v < 0 ? '−' : '') + '£' + fmtMoney(Math.abs(v));

const LABEL = {
  utilisation: 'Credit utilisation',
  age_months: 'Months of credit history',
  inquiries_6m: 'Enquiries in 6 months',
  dti: 'Debt-to-income',
};
const fmtEdge = (f, v) =>
  f === 'utilisation' || f === 'dti' ? (v * 100).toFixed(0) + '%'
  : f === 'age_months' ? Math.round(v) + 'm'
  : String(Math.round(v));

let M = null;                     // the built model + portfolio
let curve = [], best = null;

/* ---- build ------------------------------------------------------------- */
function build(seed) {
  const rows = S.makePortfolio(20000, seed);
  const binning = S.buildBins(rows);
  const { X, y } = S.design(rows, binning);
  const beta = S.fit(X, y);
  const scored = S.scoreRows(rows, binning, beta);
  const fast = makeFastEconomics(scored);
  M = {
    rows, binning, beta, scored, fast,
    points: scored.map(s => s.points),
    baseRate: rows.reduce((a, r) => a + r.default, 0) / rows.length,
    gini: gini(scored), ks: ks(scored),
    totalIV: S.FEATURES.reduce((a, f) => a + binning[f].iv, 0),
  };
  const slider = $('cutoff');
  slider.min = Math.floor(fast.min);
  slider.max = Math.ceil(fast.max);
  if (+slider.value < +slider.min || +slider.value > +slider.max)
    slider.value = Math.round((fast.min + fast.max) / 2);
  renderDeep();
}

/* profit curve depends on the economics knobs, not on the cutoff */
function rebuildCurve() {
  const lgd = +$('lgd').value, margin = +$('margin').value;
  const lo = Math.floor(M.fast.min), hi = Math.ceil(M.fast.max);
  curve = [];
  for (let c = lo; c <= hi; c += 2) curve.push(M.fast(c, lgd, margin));
  best = curve.reduce((a, b) => (b.profit > a.profit ? b : a));
}

/* ---- the hook ---------------------------------------------------------- */
function renderTop() {
  const cutoff = +$('cutoff').value;
  const lgd = +$('lgd').value, margin = +$('margin').value;
  const e = M.fast(cutoff, lgd, margin);

  $('cutoff-val').textContent = cutoff;
  $('k-appr').textContent = pct(e.approval_rate);
  $('k-appr-d').textContent = e.approved.toLocaleString() + ' of ' + M.scored.length.toLocaleString();
  $('k-bad').textContent = pct(e.bad_rate_approved, 2);
  $('k-bad-d').textContent = 'book base rate ' + pct(M.baseRate, 2);
  $('k-el').textContent = money(e.expected_loss);
  $('k-rev').textContent = money(e.revenue);
  $('k-profit').textContent = money(e.profit);
  $('k-profit-d').textContent = best ? (cutoff === best.cutoff ? 'at the optimum'
    : money(best.profit - e.profit) + ' below the optimum') : '';
  $('k-profit').style.color = e.profit >= 0 ? 'var(--green)' : 'var(--red)';

  const be = margin / lgd;
  $('breakeven').textContent = pct(be, 1);
  const note = $('breakeven-note');
  note.textContent = be > M.baseRate ? 'above the base rate' : 'below the base rate';
  note.className = 'pill ' + (be > M.baseRate ? 'ok' : 'warn');

  $('verdict').innerHTML = verdict(e, be);
  $('chart-profit').innerHTML = profitChart(curve, cutoff, best);
  $('chart-dist').innerHTML = distributionChart(M.points, cutoff);
}

function verdict(e, be) {
  const lift = M.baseRate ? (1 - e.bad_rate_approved / M.baseRate) : 0;
  if (e.approval_rate > 0.97)
    return `Approving almost everyone. The scorecard is not being used — expected loss is
            <strong>${money(e.expected_loss)}</strong> and the bad rate barely moves off the book average.`;
  if (e.approval_rate < 0.08)
    return `Almost nobody qualifies. Losses are near zero and so is revenue — a book this
            small cannot cover fixed costs, which is why "minimise losses" is not the objective.`;
  if (e.profit < 0)
    return `Losing money at this cutoff. Break-even PD is <strong>${pct(be, 1)}</strong>; every
            approved account above that destroys value.`;
  return `Approving <strong>${pct(e.approval_rate)}</strong> cuts the bad rate from
          ${pct(M.baseRate, 2)} to <strong>${pct(e.bad_rate_approved, 2)}</strong> —
          ${pct(lift, 0)} lower — for a profit of <strong>${money(e.profit)}</strong>.`;
}

/* ---- depth ------------------------------------------------------------- */
function renderDeep() {
  $('m-gini').textContent = M.gini.toFixed(3);
  $('m-gini-d').textContent = M.gini > 0.4 ? 'strong for an application scorecard' : 'weak — below the usual 0.30 floor';
  $('m-ks').textContent = M.ks.toFixed(3);
  $('m-ks-d').textContent = M.ks > 0.4 ? 'good (KS > 0.40)' : 'acceptable (KS > 0.20)';
  $('m-base').textContent = pct(M.baseRate, 2);
  $('m-iv').textContent = M.totalIV.toFixed(3);

  $('coef').innerHTML =
    '<tr><th>Term</th><th class="num">Coefficient</th><th class="num">IV</th><th>Reading</th></tr>' +
    `<tr><td>Intercept</td><td class="num">${M.beta[0].toFixed(4)}</td><td class="num">—</td>
         <td>log-odds of default at WoE 0</td></tr>` +
    S.FEATURES.map((f, i) => {
      const iv = M.binning[f].iv;
      const band = iv < 0.02 ? 'unusable' : iv < 0.1 ? 'weak' : iv <= 0.3 ? 'strong'
        : iv <= 0.5 ? 'very strong' : 'suspicious — likely a proxy for the outcome';
      return `<tr><td>${LABEL[f]}</td><td class="num">${M.beta[i + 1].toFixed(4)}</td>
              <td class="num">${iv.toFixed(3)}</td><td>${band}</td></tr>`;
    }).join('');

  $('woe-tables').innerHTML = S.FEATURES.map(f => {
    const b = M.binning[f], edges = b.edges;
    const rows = b.bins.map((bin, i) => {
      const lo = i === 0 ? '−∞' : fmtEdge(f, edges[i - 1]);
      const hi = i === b.bins.length - 1 ? '∞' : fmtEdge(f, edges[i]);
      return `<tr><td class="mono">${lo} – ${hi}</td>
        <td class="num">${bin.n.toLocaleString()}</td>
        <td class="num">${bin.bad}</td>
        <td class="num">${pct(bin.bad_rate, 2)}</td>
        <td class="num" style="color:${bin.woe > 0 ? 'var(--red)' : 'var(--green)'}">${bin.woe >= 0 ? '+' : ''}${bin.woe.toFixed(3)}</td>
        <td class="num">${bin.iv.toFixed(4)}</td></tr>`;
    }).join('');
    return `<div style="margin-bottom:22px">
      <div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap">
        <strong>${LABEL[f]}</strong>
        <span class="pill">IV ${b.iv.toFixed(3)}</span>
        <span class="pill ok">bad rate monotonic</span>
      </div>
      <div class="g2" style="gap:14px;align-items:center;margin-top:8px">
        <div class="scroll"><table class="tbl">
          <tr><th>Bin</th><th class="num">n</th><th class="num">Bad</th><th class="num">Bad rate</th><th class="num">WoE</th><th class="num">IV</th></tr>
          ${rows}</table></div>
        <div>${woeChart(b.bins)}</div>
      </div></div>`;
  }).join('');

  const { factor, offset } = S.scaling();
  const k = S.FEATURES.length;
  $('points').innerHTML =
    '<tr><th>Feature</th><th>Bin</th><th class="num">WoE</th><th class="num">Points</th></tr>' +
    S.FEATURES.map((f, i) => M.binning[f].bins.map((bin, j) => {
      const e = M.binning[f].edges;
      const lo = j === 0 ? '−∞' : fmtEdge(f, e[j - 1]);
      const hi = j === M.binning[f].bins.length - 1 ? '∞' : fmtEdge(f, e[j]);
      const pts = -(bin.woe * M.beta[i + 1] + M.beta[0] / k) * factor + offset / k;
      return `<tr><td>${j === 0 ? LABEL[f] : ''}</td><td class="mono">${lo} – ${hi}</td>
        <td class="num">${bin.woe >= 0 ? '+' : ''}${bin.woe.toFixed(3)}</td>
        <td class="num"><strong>${pts.toFixed(1)}</strong></td></tr>`;
    }).join('')).join('');
}

/* ---- events ------------------------------------------------------------ */
function refresh({ rebuild = false } = {}) {
  if (rebuild) rebuildCurve();
  renderTop();
}

function syncKnobLabels() {
  $('lgd-o').textContent = (+$('lgd').value).toFixed(2);
  $('margin-o').textContent = ((+$('margin').value) * 100).toFixed(1) + '%';
}

$('cutoff').addEventListener('input', () => refresh());

for (const id of ['lgd', 'margin']) {
  $(id).addEventListener('input', () => { syncKnobLabels(); refresh({ rebuild: true }); });
}

$('optimum').addEventListener('click', () => {
  $('cutoff').value = best.cutoff;
  refresh();
});

$('regen').addEventListener('click', () => {
  const seed = Math.max(1, Math.min(99999, +$('seed').value || 42));
  $('seed').value = seed;
  build(seed);
  refresh({ rebuild: true });
});

$('theme').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('csb-theme', next); } catch (e) {}
  refresh();                       // charts read colours from CSS variables
});

/* ---- boot -------------------------------------------------------------- */
syncKnobLabels();
build(42);
$('cutoff').value = 565;
refresh({ rebuild: true });

// expose for the smoke test
window.__csb = { get model() { return M; }, get curve() { return curve; },
                 get best() { return best; }, refresh, build };

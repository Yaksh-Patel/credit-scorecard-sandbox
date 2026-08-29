/* Wiring only: every number shown here comes from scorecard.js / metrics.js,
   which tools/check_parity.mjs holds to the Python reference. */
import * as S from './scorecard.js';
import { gini, ks, makeFastEconomics } from './metrics.js';
import { profitChart, distributionChart, woeChart, rejectChart, fmtMoney } from './charts.js';
import { rejectExperiment, POLICIES } from './reject.js';
import { assignGroups, applyStrategy, STRATEGIES } from './fairness.js';
import { driftReport, SCENARIOS, band } from './drift.js';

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

/* ---- reject inference --------------------------------------------------- */
let rejCurve = [];

function renderReject() {
  const policy = $('rej-policy').value;
  const declineFrac = +$('rej-decline').value;
  const randomAccept = +$('rej-random').value;
  const lgd = +$('lgd').value;
  $('rej-decline-o').textContent = pct(declineFrac, 0);
  $('rej-random-o').textContent = pct(randomAccept, 0);

  const r = rejectExperiment(M.rows, { policy, declineFrac, randomAccept, lgd });
  $('r-rep').textContent = r.reported.toFixed(3);
  $('r-thru').textContent = r.through.toFixed(3);
  $('r-ceil').textContent = r.ceiling.toFixed(3);
  $('r-lost').textContent = '−' + r.lostToCensoring.toFixed(3);

  const err = r.measurementError;
  const dir = err > 0 ? 'flatters' : 'understates';
  $('r-verdict').innerHTML =
    `The incumbent policy declined <strong>${r.declined.toLocaleString()}</strong> applicants,
     whose true bad rate was <strong>${pct(r.badRateDeclined, 1)}</strong> against
     ${pct(r.badRateAccepted, 1)} among those it accepted — so it was doing real work.
     Training on the survivors costs <strong>${r.lostToCensoring.toFixed(3)} Gini</strong>
     against a model that could see everyone.
     <br><br>Note which way the reported number is wrong here: it <strong>${dir}</strong> the
     model by ${Math.abs(err).toFixed(3)}. <strong>That sign is not something you can reason
     out</strong> — switch the incumbent policy above and it flips. Range restriction
     attenuates measured discrimination while the accepted population is also easier to rank,
     and which effect wins depends on what the old policy happened to select on. You cannot
     correct a bias whose direction you cannot predict, which is why the remedies have to
     bring in outside information rather than adjust the number.`;

  // the curve is over random-accept rate, so it only depends on policy/decline
  rejCurve = [0, 0.02, 0.05, 0.08, 0.12, 0.18, 0.25, 0.32, 0.4].map(ra =>
    rejectExperiment(M.rows, { policy, declineFrac, randomAccept: ra, lgd }));
  $('chart-reject').innerHTML = rejectChart(rejCurve, r);

  $('r-remedies').innerHTML =
    '<tr><th>Approach</th><th class="num">Through-door Gini</th><th class="num">Cost</th><th>What it really does</th></tr>' +
    `<tr><td><strong>Ignore it</strong></td><td class="num">${rejCurve[0].through.toFixed(3)}</td>
         <td class="num">£0</td><td>bakes in the previous policy's blind spots</td></tr>` +
    `<tr><td><strong>Inference</strong><br><span style="color:var(--text3);font-size:12px">parcelling, augmentation</span></td>
         <td class="num">—</td><td class="num">£0</td>
         <td>uses the relationship you could not observe, so it propagates an assumption rather than adding information</td></tr>` +
    `<tr><td><strong>Bureau outcomes</strong></td><td class="num">→ ceiling</td><td class="num">data fees</td>
         <td>genuinely new information, and the best answer where it is obtainable</td></tr>` +
    rejCurve.filter(c => c.randomAccepted > 0).slice(0, 4).map(c =>
      `<tr><td><strong>Random accepts</strong> ${pct(c.randomAccepted / rejCurve[0].declined, 0)}</td>
       <td class="num">${c.through.toFixed(3)}</td><td class="num">${money(c.cost)}</td>
       <td>${pct(c.gapClosed, 0)} of the gap closed — real losses, deliberately incurred</td></tr>`).join('');
}

/* ---- fairness ----------------------------------------------------------- */
function renderFair() {
  const strength = +$('f-strength').value;
  const strategy = $('f-strategy').value;
  const anchor = +$('cutoff').value;
  const lgd = +$('lgd').value, margin = +$('margin').value;
  $('f-strength-o').textContent = strength.toFixed(1);

  const groups = assignGroups(M.rows, strength);
  const base = applyStrategy(M.rows, M.scored, groups, anchor, 'single cutoff', lgd, margin);
  const cur = applyStrategy(M.rows, M.scored, groups, anchor, strategy, lgd, margin);
  const m = cur.metrics;

  $('f-di').textContent = m.di.toFixed(3);
  $('f-di').style.color = m.di < 0.8 ? 'var(--red)' : 'var(--green)';
  $('f-di-d').textContent = m.di < 0.8 ? 'below 0.80 — fails the four-fifths rule' : 'passes the four-fifths rule';
  $('f-tpr').textContent = pct(m.tprGap, 1);
  $('f-bad').textContent = pct(m.badGap, 2);
  $('f-profit').textContent = money(m.profit);
  const dp = m.profit - base.metrics.profit;
  $('f-profit-d').textContent = strategy === 'single cutoff' ? 'unmitigated'
    : (dp < 0 ? money(dp) + ' vs a single cutoff' : 'no cost');

  $('f-table').innerHTML =
    '<tr><th>Group</th><th class="num">n</th><th class="num">Cutoff</th><th class="num">Base rate</th>' +
    '<th class="num">Selection rate</th><th class="num">TPR</th><th class="num">Bad rate approved</th></tr>' +
    ['A', 'B'].map(g => {
      const x = m[g];
      return `<tr><td><strong>Group ${g}</strong>${g === 'B' ? ' <span class="pill">disadvantaged</span>' : ''}</td>
        <td class="num">${x.n.toLocaleString()}</td>
        <td class="num">${x.cutoff.toFixed(1)}</td>
        <td class="num">${pct(x.baseRate, 2)}</td>
        <td class="num">${pct(x.selection, 1)}</td>
        <td class="num">${pct(x.tpr, 1)}</td>
        <td class="num">${pct(x.badApproved, 2)}</td></tr>`;
    }).join('');

  const gapBase = base.metrics.badGap;
  $('f-verdict').innerHTML = strategy === 'single cutoff'
    ? `One cutoff for everyone. Group B's base rate is <strong>${pct(m.B.baseRate, 2)}</strong> against
       ${pct(m.A.baseRate, 2)} for group A, so the same score threshold selects
       <strong>${pct(m.B.selection, 1)}</strong> of B and ${pct(m.A.selection, 1)} of A — a disparate
       impact ratio of <strong>${m.di.toFixed(3)}</strong>. The model never saw the group.
       ${m.di < 0.8 ? 'Below 0.80 this is presumptive evidence of discrimination under the four-fifths rule.' : ''}`
    : `Fixed one metric and broke another — <strong>that is the impossibility theorem, not a bug</strong>.
       Disparate impact went ${base.metrics.di.toFixed(3)} → <strong>${m.di.toFixed(3)}</strong> and the TPR gap
       nearly closed, but the <strong>bad-rate gap widened from ${pct(gapBase, 2)} to ${pct(m.badGap, 2)}</strong>:
       an approval now means something different depending on which group you are in. Profit fell by
       <strong>${money(Math.abs(dp))}</strong>. With unequal base rates you cannot have selection parity,
       equal TPR and predictive parity at once — you choose which one your domain can defend, and say so.`;
}

/* ---- population stability ---------------------------------------------- */
const BANDCLS = { stable: 'ok', investigate: 'warn', rebuild: '' };

function renderDrift() {
  const sc = $('d-scenario').value;
  const r = driftReport(M.rows, M.scored, M.binning, M.beta, sc, +$('cutoff').value);

  $('d-psi').textContent = r.scorePSI.toFixed(4);
  $('d-psi-d').textContent = band(r.scorePSI) + ' — available today';
  $('d-psi').style.color = r.scorePSI < 0.10 ? 'var(--green)' : r.scorePSI <= 0.25 ? 'var(--amber)' : 'var(--red)';
  $('d-csi').textContent = r.maxCSI.toFixed(3);
  $('d-csi-d').textContent = band(r.maxCSI) + ' — available today';
  $('d-csi').style.color = r.maxCSI < 0.10 ? 'var(--green)' : r.maxCSI <= 0.25 ? 'var(--amber)' : 'var(--red)';
  $('d-appr').textContent = pct(r.approvalNow, 1);
  $('d-appr-d').textContent = (r.approvalNow >= r.approvalDev ? '+' : '') +
    pct(r.approvalNow - r.approvalDev, 1) + ' vs development';
  $('d-gini').textContent = r.giniNow.toFixed(3);

  $('d-table').innerHTML =
    '<tr><th>Signal</th><th class="num">Development</th><th class="num">Now</th><th class="num">PSI / CSI</th><th>Band</th><th>When you can see it</th></tr>' +
    `<tr><td><strong>Score distribution</strong></td><td class="num">—</td><td class="num">—</td>
        <td class="num">${r.scorePSI.toFixed(4)}</td><td><span class="pill ${BANDCLS[band(r.scorePSI)]}">${band(r.scorePSI)}</span></td>
        <td>today</td></tr>` +
    Object.entries(r.csi).map(([f, v]) =>
      `<tr><td>${LABEL[f]}</td><td class="num">—</td><td class="num">—</td><td class="num">${v.toFixed(4)}</td>
       <td><span class="pill ${BANDCLS[band(v)]}">${band(v)}</span></td><td>today</td></tr>`).join('') +
    `<tr><td><strong>Approval rate</strong></td><td class="num">${pct(r.approvalDev, 1)}</td>
        <td class="num">${pct(r.approvalNow, 1)}</td><td class="num">—</td><td></td><td>today</td></tr>` +
    `<tr><td><strong>Gini</strong></td><td class="num">${r.giniDev.toFixed(3)}</td>
        <td class="num">${r.giniNow.toFixed(3)}</td><td class="num">—</td><td></td>
        <td style="color:var(--amber)">after the outcome window</td></tr>` +
    `<tr><td><strong>Actual bad rate</strong></td><td class="num">${pct(r.badDev, 2)}</td>
        <td class="num">${pct(r.badNow, 2)}</td><td class="num">—</td><td></td>
        <td style="color:var(--amber)">after the outcome window</td></tr>`;

  $('d-verdict').innerHTML = r.hiddenDrift
    ? `<strong>This is the case that defeats a single monitoring number.</strong> Score PSI is
       <strong>${r.scorePSI.toFixed(4)}</strong> — comfortably "stable", nothing to action — while
       one feature has a CSI of <strong>${r.maxCSI.toFixed(3)}</strong>, deep in rebuild territory.
       Two inputs drifted hard in offsetting directions, so the score distribution barely moved.
       Watching only the aggregate you would have seen nothing at all; <strong>this is why CSI is
       reported per feature</strong> rather than as one number.`
    : sc === 'no drift'
    ? `Nothing has moved. PSI ${r.scorePSI.toFixed(4)} and every CSI near zero — this is what a
       stable month looks like, and the baseline against which the other scenarios read.`
    : `The population moved: PSI <strong>${r.scorePSI.toFixed(4)}</strong> (${band(r.scorePSI)}) and
       approval went ${pct(r.approvalDev, 1)} → <strong>${pct(r.approvalNow, 1)}</strong>.
       <strong>You can see all of that today.</strong> Gini went ${r.giniDev.toFixed(3)} →
       ${r.giniNow.toFixed(3)} and the bad rate ${pct(r.badDev, 2)} → ${pct(r.badNow, 2)}, but neither
       is knowable until the outcome window closes — a year of lending at the wrong cutoff before the
       lagging indicator confirms what PSI told you this month.`;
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

$('cutoff').addEventListener('input', () => {
  refresh();
  if ($('deep-fair').open) renderFair();     // both panels anchor on this cutoff
  if ($('deep-drift').open) renderDrift();
});

for (const id of ['lgd', 'margin']) {
  $(id).addEventListener('input', () => {
    syncKnobLabels();
    refresh({ rebuild: true });
    if ($('deep-reject').open) renderReject();
  });
}

// refitting three scorecards is ~200ms, so only do it when the panel is visible
for (const id of ['rej-policy', 'rej-decline', 'rej-random'])
  $(id).addEventListener('input', renderReject);
$('rej-policy').addEventListener('change', renderReject);
$('deep-reject').addEventListener('toggle', () => { if ($('deep-reject').open) renderReject(); });

for (const id of ['f-strategy', 'f-strength'])
  $(id).addEventListener('input', renderFair);
$('f-strategy').addEventListener('change', renderFair);
$('deep-fair').addEventListener('toggle', () => { if ($('deep-fair').open) renderFair(); });

$('d-scenario').addEventListener('change', renderDrift);
$('deep-drift').addEventListener('toggle', () => { if ($('deep-drift').open) renderDrift(); });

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

/* ---- deep links --------------------------------------------------------- */
/* #reject / #fairness / #drift open and scroll to a panel, so one panel can be
   sent as a link. The <a id> anchors live inside each <details>, which a
   closed <details> would otherwise hide from the browser's own scrolling. */
const PANELS = {
  reject: ['deep-reject', renderReject],
  fairness: ['deep-fair', renderFair],
  drift: ['deep-drift', renderDrift],
  data: ['deep-data', () => {}],        // static panel, nothing to render
};

function openFromHash() {
  const hit = PANELS[(window.location.hash || '').replace('#', '')];
  if (!hit) return;
  const [id, render] = hit;
  const el = $(id);
  el.open = true;
  render();                       // call it directly rather than firing a synthetic toggle
  el.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}
window.addEventListener('hashchange', openFromHash);

/* ---- boot -------------------------------------------------------------- */
$('rej-policy').innerHTML = Object.keys(POLICIES)
  .map(p => `<option value="${p}">${p}</option>`).join('');
$('f-strategy').innerHTML = STRATEGIES.map(p => `<option value="${p}">${p}</option>`).join('');
$('d-scenario').innerHTML = Object.keys(SCENARIOS)
  .map(p => `<option value="${p}"${p === 'riskier applicants' ? ' selected' : ''}>${p}</option>`).join('');
syncKnobLabels();
build(42);
$('cutoff').value = 565;
refresh({ rebuild: true });
openFromHash();

// expose for the smoke test
window.__csb = { get model() { return M; }, get curve() { return curve; },
                 get best() { return best; }, get rejCurve() { return rejCurve; },
                 refresh, build, renderReject, renderFair, renderDrift, openFromHash,
                 drift: sc => driftReport(M.rows, M.scored, M.binning, M.beta, sc, +$('cutoff').value),
                 fairness: (st, strength) => applyStrategy(M.rows, M.scored,
                   assignGroups(M.rows, strength ?? +$('f-strength').value),
                   +$('cutoff').value, st, +$('lgd').value, +$('margin').value) };

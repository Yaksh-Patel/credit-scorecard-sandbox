/* The browser is the product; tools/reference.py is the oracle. This asserts
   they agree on a fixed seed, so a change to one that is not made to the other
   fails the build rather than silently shipping two different scorecards. */
import fs from 'node:fs';
import * as S from '../assets/js/scorecard.js';
import { gini, ks, economics, profitCurve, makeFastEconomics } from '../assets/js/metrics.js';
import { rejectExperiment, POLICIES } from '../assets/js/reject.js';
import { assignGroups, applyStrategy, STRATEGIES } from '../assets/js/fairness.js';
import { driftReport, SCENARIOS } from '../assets/js/drift.js';

const golden = JSON.parse(fs.readFileSync(new URL('./golden.json', import.meta.url)));
const TOL = 1e-9;
let bad = 0;

const close = (a, b) => Math.abs(a - b) <= TOL * Math.max(1, Math.abs(a), Math.abs(b));
function check(name, got, want) {
  const ok = Array.isArray(want)
    ? want.length === got.length && want.every((w, i) => close(got[i], w))
    : close(got, want);
  if (!ok) { bad++; console.log(`FAIL ${name}\n     js=${JSON.stringify(got)}\n     py=${JSON.stringify(want)}`); }
  else console.log(`  ok ${name}`);
}

const rows = S.makePortfolio(20000, 42);
check('base_rate', rows.reduce((a, r) => a + r.default, 0) / rows.length, golden.base_rate);

const binning = S.buildBins(rows);
for (const f of S.FEATURES) {
  check(`iv.${f}`, binning[f].iv, golden.iv[f]);
  check(`edges.${f}`, binning[f].edges, golden.edges[f]);
  check(`woe.${f}`, binning[f].bins.map(b => b.woe), golden.woe[f]);
  check(`bad_rate.${f}`, binning[f].bins.map(b => b.bad_rate), golden.bad_rate[f]);
}

const { X, y } = S.design(rows, binning);
const beta = S.fit(X, y);
check('beta', beta, golden.beta);

const scored = S.scoreRows(rows, binning, beta);
check('gini', gini(scored), golden.gini);
check('ks', ks(scored), golden.ks);

const e = economics(scored, 600);
check('econ_600.approval_rate', e.approval_rate, golden.econ_600.approval_rate);
check('econ_600.bad_rate_approved', e.bad_rate_approved, golden.econ_600.bad_rate_approved);
check('econ_600.profit', e.profit, golden.econ_600.profit);

const best = profitCurve(scored).reduce((a, b) => (b.profit > a.profit ? b : a));
check('best_cutoff', best.cutoff, golden.best_cutoff);

// the O(log n) slider path must agree with the plain O(n) implementation
const fast = makeFastEconomics(scored);
let fastBad = 0;
for (let c = Math.floor(fast.min) - 5; c <= Math.ceil(fast.max) + 5; c += 1) {
  for (const [lgd, margin] of [[0.75, 0.05], [0.45, 0.08], [0.9, 0.02]]) {
    const a = economics(scored, c, lgd, margin), b = fast(c, lgd, margin);
    if (!close(a.approval_rate, b.approval_rate) || !close(a.profit, b.profit) ||
        !close(a.bad_rate_approved, b.bad_rate_approved) ||
        !close(a.expected_loss, b.expected_loss)) fastBad++;
  }
}
check('fast economics matches plain economics at every cutoff', fastBad, 0);

// reject inference: the panel's whole argument rests on these numbers
for (const policy of Object.keys(POLICIES)) {
  const r = rejectExperiment(rows, { policy, declineFrac: 0.5, randomAccept: 0 });
  const w = golden.reject[policy];
  for (const key of ['reported', 'through', 'ceiling', 'lostToCensoring', 'measurementError'])
    check(`reject[${policy}].${key}`, r[key], w[key]);
}
const ra5 = rejectExperiment(rows, { declineFrac: 0.5, randomAccept: 0.05 });
for (const key of ['through', 'cost', 'gapClosed', 'randomAccepted'])
  check(`reject+5% random.${key}`, ra5[key], golden.reject_ra5[key]);

// the claim the panel makes: censoring ALWAYS costs discrimination
// fairness: the panel argues an impossibility, so the numbers must be exact
const groups = assignGroups(rows);
for (const st of STRATEGIES) {
  const r = applyStrategy(rows, scored, groups, 565, st, 0.75, 0.05);
  const w = golden.fairness[st];
  check(`fairness[${st}].cutoffB`, r.cutoffs.B, w.cutoffs.B);
  for (const key of ['di', 'tprGap', 'badGap', 'profit'])
    check(`fairness[${st}].${key}`, r.metrics[key], w.metrics[key]);
  for (const g of ['A', 'B'])
    for (const key of ['baseRate', 'selection', 'tpr', 'badApproved'])
      check(`fairness[${st}].${g}.${key}`, r.metrics[g][key], w.metrics[g][key]);
}

// the claim the panel rests on: fixing selection rate makes predictive parity worse
{
  const base = applyStrategy(rows, scored, groups, 565, 'single cutoff', 0.75, 0.05).metrics;
  const dp = applyStrategy(rows, scored, groups, 565, 'equalise selection rate', 0.75, 0.05).metrics;
  check('equalising selection lifts DI above 0.8', dp.di > 0.8 && base.di < 0.8, true);
  check('...and widens the bad-rate gap (the impossibility)', dp.badGap > base.badGap, true);
  check('...and costs profit', dp.profit < base.profit, true);
}

// drift: PSI/CSI values and the panel's central demonstration
for (const sc of Object.keys(SCENARIOS)) {
  const r = driftReport(rows, scored, binning, beta, sc, 565);
  const w = golden.drift[sc];
  for (const key of ['scorePSI', 'maxCSI', 'approvalDev', 'approvalNow', 'giniNow', 'badNow'])
    check(`drift[${sc}].${key}`, r[key], w[key]);
  for (const f of S.FEATURES) check(`drift[${sc}].csi.${f}`, r.csi[f], w.csi[f]);
}
{
  const off = driftReport(rows, scored, binning, beta, 'offsetting drift', 565);
  const risky = driftReport(rows, scored, binning, beta, 'riskier applicants', 565);
  check('offsetting drift: score PSI looks stable', off.scorePSI < 0.10, true);
  check('...while a feature is deep in rebuild territory', off.maxCSI > 0.25, true);
  check('...so CSI catches what score PSI misses', off.hiddenDrift, true);
  check('riskier applicants collapse the approval rate',
        risky.approvalNow < risky.approvalDev - 0.10, true);
}

check('training on accepts only always loses Gini',
  Object.keys(POLICIES).every(p =>
    rejectExperiment(rows, { policy: p, declineFrac: 0.5 }).lostToCensoring > 0), true);

console.log(`\n${bad ? 'FAIL' : 'PASS'}: ${bad} mismatch(es) between JS and the Python reference`);
process.exit(bad ? 1 : 0);

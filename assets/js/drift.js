/* Population stability. The point this panel exists to make is the one teams
   learn late: PSI is a LEADING indicator and Gini is a LAGGING one. With a
   12-month outcome window, discrimination cannot be measured for a year, while
   the population has already moved. And a stable overall PSI can hide two
   features drifting in offsetting directions -- which is why CSI is per
   feature, not a single number. */
import * as S from './scorecard.js';
import { gini } from './metrics.js';

export const SCENARIOS = {
  'no drift': {},
  'riskier applicants': { utilisation: 0.45, dti: 0.45 },
  'safer applicants': { utilisation: -0.4, dti: -0.4 },
  'offsetting drift': { utilisation: 0.6, age_months: 0.7 },
};

/* PSI = Σ (actual% − expected%) · ln(actual% / expected%)
   Symmetrised relative entropy, so it penalises movement in either direction
   and grows fast once a band's share halves or doubles. */
export function psi(expected, actual, edges) {
  const nb = edges.length + 1;
  const e = new Array(nb).fill(0), a = new Array(nb).fill(0);
  for (const v of expected) e[S.assign(v, edges)]++;
  for (const v of actual) a[S.assign(v, edges)]++;
  let total = 0;
  for (let i = 0; i < nb; i++) {
    const ep = Math.max(e[i] / expected.length, 1e-6);
    const ap = Math.max(a[i] / actual.length, 1e-6);
    total += (ap - ep) * Math.log(ap / ep);
  }
  return total;
}

export const band = v => (v < 0.10 ? 'stable' : v <= 0.25 ? 'investigate' : 'rebuild');

export function driftReport(dev, devScored, binning, beta, scenarioName, cutoff, seed = 777) {
  const shifts = SCENARIOS[scenarioName] || {};
  const now = S.makePortfolio(dev.length, seed, shifts);
  const nowScored = S.scoreRows(now, binning, beta);

  const devPts = devScored.map(s => s.points);
  const scoreEdges = S.quantileEdges(devPts, 10);
  const scorePSI = psi(devPts, nowScored.map(s => s.points), scoreEdges);

  const csi = {};
  for (const f of S.FEATURES)
    csi[f] = psi(dev.map(r => r[f]), now.map(r => r[f]), binning[f].edges);

  const rate = (sc, c) => sc.filter(s => s.points >= c).length / sc.length;
  const badOf = rows => rows.reduce((x, r) => x + r.default, 0) / rows.length;

  return {
    scorePSI, csi,
    maxCSI: Math.max(...Object.values(csi)),
    approvalDev: rate(devScored, cutoff), approvalNow: rate(nowScored, cutoff),
    giniDev: gini(devScored), giniNow: gini(nowScored),
    badDev: badOf(dev), badNow: badOf(now),
    // the trap: overall score looks fine while inputs have moved a long way
    hiddenDrift: scorePSI < 0.10 && Math.max(...Object.values(csi)) > 0.25,
  };
}

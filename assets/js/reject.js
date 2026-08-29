/* Reject inference: the constraint that is unique to lending.
   You only observe repayment for applicants you approved, so the training set
   is exactly the population your PREVIOUS policy selected as good risks.

   This is only demonstrable because the portfolio is synthetic: every applicant
   carries a true outcome, including the ones a policy declined. In production
   that counterfactual is precisely what you do not have -- which is the whole
   problem, and the reason the honest remedy costs money. */
import * as S from './scorecard.js';
import { gini } from './metrics.js';
import { mulberry32 } from './rng.js';

/* The incumbent credit policy: a hand-written rule on raw features, which is
   what a scorecard usually replaces. Lower = declined first. */
export const POLICIES = {
  'utilisation + enquiries': r => -(1.4 * r.utilisation + 0.16 * r.inquiries_6m),
  'debt-to-income only': r => -r.dti,
  'length of history': r => r.age_months,
};

function trainOn(rows) {
  const binning = S.buildBins(rows);
  const { X, y } = S.design(rows, binning);
  return { binning, beta: S.fit(X, y) };
}
const giniOf = (m, rows) => gini(S.scoreRows(rows, m.binning, m.beta));

/* Deterministic shuffle so the same inputs always give the same answer. */
function shuffled(n, seed) {
  const rnd = mulberry32(seed);
  return Array.from({ length: n }, (_, i) => [i, rnd()])
    .sort((a, b) => a[1] - b[1]).map(t => t[0]);
}

export function rejectExperiment(rows, {
  policy = 'utilisation + enquiries', declineFrac = 0.5,
  randomAccept = 0, lgd = 0.75, seed = 99,
} = {}) {
  const fn = POLICIES[policy];
  const sorted = [...rows].sort((a, b) => fn(a) - fn(b));
  const nDec = Math.round(rows.length * declineFrac);
  const declined = sorted.slice(0, nDec);
  const accepted = sorted.slice(nDec);

  // the deliberately-approved random slice below the cutoff
  const order = shuffled(declined.length, seed);
  const k = Math.round(declined.length * randomAccept);
  const extra = order.slice(0, k).map(i => declined[i]);
  const train = accepted.concat(extra);

  const mTrain = trainOn(train);            // what you can actually fit
  const mFull = trainOn(rows);              // the unobtainable ideal

  const reported = giniOf(mTrain, accepted);   // the number you would publish
  const through = giniOf(mTrain, rows);        // how it behaves through the door
  const ceiling = giniOf(mFull, rows);         // the ceiling

  const baseline = randomAccept > 0 ? giniOf(trainOn(accepted), rows) : through;
  const cost = extra.reduce((a, r) => a + r.pd_true * lgd * r.ead, 0);

  return {
    accepted: accepted.length, declined: declined.length, randomAccepted: k,
    trainN: train.length,
    badRateAccepted: accepted.reduce((a, r) => a + r.default, 0) / (accepted.length || 1),
    badRateDeclined: declined.reduce((a, r) => a + r.default, 0) / (declined.length || 1),
    reported, through, ceiling,
    measurementError: reported - through,   // sign is NOT predictable
    lostToCensoring: ceiling - through,     // always positive
    gapClosed: ceiling - baseline > 1e-12 ? (through - baseline) / (ceiling - baseline) : 0,
    cost,
  };
}

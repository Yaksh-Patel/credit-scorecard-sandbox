/* Discrimination and the operating point. Mirrors tools/reference.py. */

/* Mann-Whitney with tie handling. Higher points = safer, so a good model ranks
   defaulters LOW -- hence gini = 1 - 2*auc rather than 2*auc - 1. */
export function auc(scored) {
  const pairs = scored.map(s => [s.points, s.default]).sort((a, b) => a[0] - b[0]);
  const nBad = pairs.reduce((a, p) => a + p[1], 0);
  const nGood = pairs.length - nBad;
  if (!nBad || !nGood) return 0.5;
  const ranks = new Array(pairs.length).fill(0);
  let i = 0;
  while (i < pairs.length) {
    let j = i;
    while (j + 1 < pairs.length && pairs[j + 1][0] === pairs[i][0]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[k] = avg;
    i = j + 1;
  }
  let sumBad = 0;
  for (let k = 0; k < pairs.length; k++) if (pairs[k][1]) sumBad += ranks[k];
  return (sumBad - nBad * (nBad + 1) / 2) / (nBad * nGood);
}

export const gini = scored => 1 - 2 * auc(scored);

export function ks(scored) {
  const pts = [...scored].sort((a, b) => a.points - b.points);
  const nb = pts.reduce((a, s) => a + s.default, 0) || 1;
  const ng = pts.length - nb || 1;
  let cb = 0, cg = 0, best = 0;
  for (const s of pts) {
    cb += s.default / nb;
    cg += (1 - s.default) / ng;
    best = Math.max(best, Math.abs(cb - cg));
  }
  return best;
}

/* Unsecured consumer lending: ~5% net margin on exposure, ~75% loss given
   default. Break-even PD is margin/lgd = 6.7%, just above the 6.1% base rate,
   which is what makes the cutoff a real decision rather than a formality. */
export function economics(scored, cutoff, lgd = 0.75, margin = 0.05) {
  let approved = 0, el = 0, rev = 0, bad = 0;
  for (const s of scored) {
    if (s.points < cutoff) continue;
    approved++;
    el += s.pd * lgd * s.ead;
    rev += margin * s.ead;
    bad += s.default;
  }
  return {
    cutoff,
    approval_rate: scored.length ? approved / scored.length : 0,
    approved,
    bad_rate_approved: approved ? bad / approved : 0,
    expected_loss: el, revenue: rev, profit: rev - el,
  };
}

export function profitCurve(scored, opts = {}) {
  const { step = 5, lgd = 0.75, margin = 0.05 } = opts;
  const ps = scored.map(s => s.points);
  const lo = Math.floor(Math.min(...ps) / step) * step;
  const hi = Math.ceil(Math.max(...ps) / step) * step;
  const out = [];
  for (let c = lo; c <= hi; c += step) out.push(economics(scored, c, lgd, margin));
  return out;
}

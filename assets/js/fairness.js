/* Fairness: the impossibility theorem, made operational.
   The model here never sees the protected attribute. Group B is simply
   correlated with the risk features -- structural disadvantage showing up in
   the observables -- which is enough to produce disparate impact on its own.
   That is why "we removed the attribute" is not a defence.

   Groups are drawn from their OWN rng stream, so the portfolio and every
   existing golden value are untouched by this feature. */
import { mulberry32 } from './rng.js';

export function assignGroups(rows, strength = 0.9, seed = 7) {
  const rnd = mulberry32(seed);
  return rows.map(r => {
    const zu = (r.utilisation - 0.42) / 0.20, zd = (r.dti - 0.37) / 0.18;
    const p = 1 / (1 + Math.exp(-(strength * (0.6 * zu + 0.6 * zd) - 0.15)));
    return rnd() < p ? 'B' : 'A';
  });
}

export function groupMetrics(rows, scored, groups, cutoffs, lgd = 0.75, margin = 0.05) {
  const out = { A: null, B: null };
  for (const k of ['A', 'B']) {
    const idx = [];
    for (let i = 0; i < groups.length; i++) if (groups[i] === k) idx.push(i);
    const c = cutoffs[k];
    let appr = 0, bad = 0, profit = 0, goods = 0, goodsAppr = 0, base = 0;
    for (const i of idx) {
      const ok = scored[i].points >= c;
      base += rows[i].default;
      if (!rows[i].default) { goods++; if (ok) goodsAppr++; }
      if (ok) {
        appr++; bad += rows[i].default;
        profit += margin * rows[i].ead - scored[i].pd * lgd * rows[i].ead;
      }
    }
    out[k] = {
      n: idx.length, cutoff: c,
      baseRate: base / (idx.length || 1),
      selection: appr / (idx.length || 1),
      tpr: goodsAppr / (goods || 1),               // equal opportunity
      badApproved: bad / (appr || 1),              // predictive parity
      profit,
    };
  }
  const sel = [out.A.selection, out.B.selection];
  out.di = Math.min(...sel) / (Math.max(...sel) || 1);   // 4/5ths rule
  out.tprGap = Math.abs(out.A.tpr - out.B.tpr);
  out.badGap = Math.abs(out.A.badApproved - out.B.badApproved);
  out.profit = out.A.profit + out.B.profit;
  return out;
}

/* Cutoff for group B that matches group A on `key`. Fixed-iteration bisection
   so JS and the Python reference land on the same number. */
export function equalisingCutoff(rows, scored, groups, anchor, key, lgd, margin) {
  const target = groupMetrics(rows, scored, groups, { A: anchor, B: anchor }, lgd, margin).A[key];
  let lo = 400, hi = 800;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    const v = groupMetrics(rows, scored, groups, { A: anchor, B: mid }, lgd, margin).B[key];
    if (v < target) hi = mid; else lo = mid;
  }
  return (lo + hi) / 2;
}

export const STRATEGIES = ['single cutoff', 'equalise selection rate', 'equalise TPR'];

export function applyStrategy(rows, scored, groups, anchor, strategy, lgd, margin) {
  let cutoffs = { A: anchor, B: anchor };
  if (strategy === 'equalise selection rate')
    cutoffs = { A: anchor, B: equalisingCutoff(rows, scored, groups, anchor, 'selection', lgd, margin) };
  else if (strategy === 'equalise TPR')
    cutoffs = { A: anchor, B: equalisingCutoff(rows, scored, groups, anchor, 'tpr', lgd, margin) };
  return { cutoffs, metrics: groupMetrics(rows, scored, groups, cutoffs, lgd, margin) };
}

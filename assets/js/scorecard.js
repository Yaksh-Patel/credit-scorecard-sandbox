/* The scorecard pipeline. Mirrors tools/reference.py stage for stage;
   tools/check_parity.mjs asserts the two agree to 1e-9 on seed 42.
   If you change the maths here, change it there in the same commit. */
import { mulberry32, makeNormal } from './rng.js';

export const FEATURES = ['utilisation', 'age_months', 'inquiries_6m', 'dti'];
const WEIGHTS = { utilisation: 0.60, age_months: -0.65, inquiries_6m: 0.60, dti: 0.62 };
const INTERCEPT = -3.45;
export const PDO = 20, BASE_POINTS = 600, BASE_ODDS = 50;

export const sigmoid = z => (z > -700 ? 1 / (1 + Math.exp(-z)) : 0);
const clamp01 = v => Math.min(Math.max(v, 0), 1);

/* ---- portfolio ---------------------------------------------------------- */
/* `shifts` moves the latent z of a feature, producing a genuinely different
   applicant population. Defaults to none, so makePortfolio(n, seed) is exactly
   what it always was -- the parity check confirms that path is unchanged. */
export function makePortfolio(n = 20000, seed = 42, shifts = {}) {
  const rnd = mulberry32(seed);
  const g = makeNormal(mulberry32((seed ^ 0x9E3779B9) >>> 0));
  const rows = [];
  for (let i = 0; i < n; i++) {
    const zU = g() + (shifts.utilisation || 0), zA = g() + (shifts.age_months || 0),
          zI = g() + (shifts.inquiries_6m || 0), zD = g() + (shifts.dti || 0);
    const util = clamp01(sigmoid(zU * 1.1 - 0.35));
    const age = Math.max(1, 96 + zA * 52);
    const inq = Math.max(0, Math.round(Math.abs(zI * 1.6 + 0.9)));
    const dti = clamp01(sigmoid(zD * 0.9 - 0.55));
    const std = {
      utilisation: (util - 0.42) / 0.20,
      age_months: (age - 96) / 52,
      inquiries_6m: (inq - 1.4) / 1.3,
      dti: (dti - 0.37) / 0.18,
    };
    let logit = INTERCEPT;
    for (const f of FEATURES) logit += WEIGHTS[f] * std[f];
    const pdTrue = sigmoid(logit);
    const dflt = rnd() < pdTrue ? 1 : 0;
    const ead = Math.round(2000 * Math.exp(g() * 0.55 + 0.75) * 100) / 100;
    rows.push({ utilisation: util, age_months: age, inquiries_6m: inq, dti,
                ead, pd_true: pdTrue, default: dflt });
  }
  return rows;
}

/* ---- binning ------------------------------------------------------------ */
export function quantileEdges(vals, k) {
  const s = [...vals].sort((a, b) => a - b);
  const edges = [];
  for (let i = 1; i < k; i++) {
    const q = s[Math.min(s.length - 1, Math.round(i * s.length / k))];
    if (!edges.length || q > edges[edges.length - 1]) edges.push(q);
  }
  return edges;
}

export const assign = (v, edges) => {
  for (let i = 0; i < edges.length; i++) if (v < edges[i]) return i;
  return edges.length;
};

export function binStats(rows, feat, edges) {
  const bins = Array.from({ length: edges.length + 1 }, () => ({ n: 0, bad: 0 }));
  for (const r of rows) {
    const b = bins[assign(r[feat], edges)];
    b.n++; b.bad += r.default;
  }
  const totBad = bins.reduce((a, b) => a + b.bad, 0) || 1;
  const totGood = bins.reduce((a, b) => a + b.n - b.bad, 0) || 1;
  for (const b of bins) {
    const good = b.n - b.bad;
    b.bad_rate = b.n ? b.bad / b.n : 0;
    b.bad_pct = (b.bad || 0.5) / totBad;
    b.good_pct = (good || 0.5) / totGood;
    b.woe = Math.log(b.bad_pct / b.good_pct);
    b.iv = (b.bad_pct - b.good_pct) * b.woe;
  }
  return bins;
}

/* A bin holding almost nobody has a bad rate that is noise. */
export function mergeSmall(rows, feat, edges, minFrac = 0.05) {
  const n = rows.length;
  for (let it = 0; it < 20; it++) {
    const bins = binStats(rows, feat, edges);
    if (bins.length < 3) break;
    let idx = -1, smallest = Infinity;
    bins.forEach((b, i) => { if (b.n < minFrac * n && b.n < smallest) { smallest = b.n; idx = i; } });
    if (idx < 0) break;
    edges = idx === bins.length - 1
      ? [...edges.slice(0, idx - 1), ...edges.slice(idx)]
      : [...edges.slice(0, idx), ...edges.slice(idx + 1)];
  }
  return edges;
}

/* Monotonicity is required in the bad RATE. A scorecard where more utilisation
   sometimes means less risk cannot survive review, whatever it does for Gini. */
export function mergeNonMonotonic(rows, feat, edges, maxIter = 20) {
  for (let it = 0; it < maxIter; it++) {
    const bins = binStats(rows, feat, edges);
    const rates = bins.map(b => b.bad_rate);
    if (rates.length < 3) break;
    let up = 0;
    for (let i = 0; i < rates.length - 1; i++) if (rates[i + 1] >= rates[i]) up++;
    const wantUp = up >= (rates.length - 1) / 2;
    let worst = null, worstI = -1;
    for (let i = 0; i < rates.length - 1; i++) {
      const d = rates[i + 1] - rates[i];
      const bad = wantUp ? d < 0 : d > 0;
      if (bad && (worst === null || Math.abs(d) > worst)) { worst = Math.abs(d); worstI = i; }
    }
    if (worstI < 0) break;
    edges = [...edges.slice(0, worstI), ...edges.slice(worstI + 1)];
  }
  return { edges, bins: binStats(rows, feat, edges) };
}

export function buildBins(rows, k = 6) {
  const out = {};
  for (const f of FEATURES) {
    let edges = quantileEdges(rows.map(r => r[f]), k);
    edges = mergeSmall(rows, f, edges);
    const { edges: e2, bins } = mergeNonMonotonic(rows, f, edges);
    out[f] = { edges: e2, bins, iv: bins.reduce((a, b) => a + b.iv, 0) };
  }
  return out;
}

/* ---- logistic regression on WoE, by IRLS -------------------------------- */
export function design(rows, binning) {
  const X = [], y = [];
  for (const r of rows) {
    const row = [1];
    for (const f of FEATURES) row.push(binning[f].bins[assign(r[f], binning[f].edges)].woe);
    X.push(row); y.push(r.default);
  }
  return { X, y };
}

export function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const pv = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / pv;
      for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j];
    }
  }
  return Array.from({ length: n }, (_, i) => M[i][n] / (M[i][i] || 1e-12));
}

export function fit(X, y, iters = 8, ridge = 1e-6) {
  const p = X[0].length;
  let beta = new Array(p).fill(0);
  for (let it = 0; it < iters; it++) {
    const H = Array.from({ length: p }, (_, i) =>
      Array.from({ length: p }, (_, j) => (i === j ? ridge : 0)));
    const g = new Array(p).fill(0);
    for (let k = 0; k < X.length; k++) {
      const xi = X[k];
      let eta = 0;
      for (let i = 0; i < p; i++) eta += beta[i] * xi[i];
      const mu = sigmoid(eta);
      const w = Math.max(mu * (1 - mu), 1e-9);
      const r = y[k] - mu;
      for (let i = 0; i < p; i++) {
        g[i] += r * xi[i];
        for (let j = 0; j < p; j++) H[i][j] += w * xi[i] * xi[j];
      }
    }
    const step = solve(H, g);
    beta = beta.map((b, i) => b + step[i]);
  }
  return beta;
}

/* ---- scaling: log-odds to points ---------------------------------------- */
export function scaling() {
  const factor = PDO / Math.log(2);
  return { factor, offset: BASE_POINTS - factor * Math.log(BASE_ODDS) };
}

export function scoreRows(rows, binning, beta) {
  const { factor, offset } = scaling();
  const k = FEATURES.length;
  return rows.map(r => {
    const woes = [], pts = [];
    FEATURES.forEach((f, i) => {
      const w = binning[f].bins[assign(r[f], binning[f].edges)].woe;
      woes.push(w);
      pts.push(-(w * beta[i + 1] + beta[0] / k) * factor + offset / k);
    });
    let logit = beta[0];
    for (let i = 0; i < woes.length; i++) logit += beta[i + 1] * woes[i];
    return { pd: sigmoid(logit), points: pts.reduce((a, b) => a + b, 0),
             attr_points: pts, default: r.default, ead: r.ead };
  });
}

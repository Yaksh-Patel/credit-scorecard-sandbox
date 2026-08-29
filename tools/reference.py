"""Python reference for the scorecard pipeline.

The browser is the product; this is the oracle. Every stage here is mirrored in
assets/js/*.js and tools/check_parity.mjs asserts the two agree to 1e-9 on a
fixed seed. Written with the stdlib only, so CI needs no dependencies.
"""
import json, math, pathlib, sys
sys.path.insert(0, 'tools')
from prng_ref import mulberry32, normals

# ── portfolio ────────────────────────────────────────────────────────────────
# Latent creditworthiness drives BOTH the observable features and the outcome,
# which is what makes the features predictive without being deterministic.
FEATURES = ['utilisation', 'age_months', 'inquiries_6m', 'dti']
WEIGHTS  = {'utilisation': 0.60, 'age_months': -0.65, 'inquiries_6m': 0.60, 'dti': 0.62}
INTERCEPT = -3.45   # tuned so the base rate is ~6% and every IV lands in the
                    # 0.1-0.5 band -- above 0.5 a single feature is usually a
                    # proxy for the outcome rather than a predictor of it

def sigmoid(z):
    return 1.0 / (1.0 + math.exp(-z)) if z > -700 else 0.0

def make_portfolio(n=20000, seed=42, shifts=None):
    shifts = shifts or {}
    rnd = mulberry32(seed)
    g = normals(mulberry32(seed ^ 0x9E3779B9))
    rows = []
    for _ in range(n):
        z_util = next(g) + shifts.get('utilisation', 0)
        z_age  = next(g) + shifts.get('age_months', 0)
        z_inq  = next(g) + shifts.get('inquiries_6m', 0)
        z_dti  = next(g) + shifts.get('dti', 0)
        util = min(max(sigmoid(z_util * 1.1 - 0.35), 0.0), 1.0)
        age  = max(1.0, 96 + z_age * 52)                       # months of history
        inq  = max(0.0, round(abs(z_inq * 1.6 + 0.9)))         # enquiries in 6m
        dti  = min(max(sigmoid(z_dti * 0.9 - 0.55), 0.0), 1.0)
        std = {'utilisation': (util - 0.42) / 0.20,
               'age_months':  (age - 96.0) / 52.0,
               'inquiries_6m': (inq - 1.4) / 1.3,
               'dti':         (dti - 0.37) / 0.18}
        logit = INTERCEPT + sum(WEIGHTS[f] * std[f] for f in FEATURES)
        pd_true = sigmoid(logit)
        default = 1 if rnd() < pd_true else 0
        ead = round(2000 * math.exp(next(g) * 0.55 + 0.75), 2)  # exposure at default
        rows.append({'utilisation': util, 'age_months': age, 'inquiries_6m': inq,
                     'dti': dti, 'ead': ead, 'pd_true': pd_true, 'default': default})
    return rows

# ── WoE binning ──────────────────────────────────────────────────────────────
def quantile_edges(vals, k):
    s = sorted(vals)
    edges = []
    for i in range(1, k):
        q = s[min(len(s) - 1, int(round(i * len(s) / k)))]
        if not edges or q > edges[-1]:
            edges.append(q)
    return edges

def assign(v, edges):
    for i, e in enumerate(edges):
        if v < e:
            return i
    return len(edges)

def bin_stats(rows, feat, edges):
    nb = len(edges) + 1
    bins = [{'n': 0, 'bad': 0} for _ in range(nb)]
    for r in rows:
        b = bins[assign(r[feat], edges)]
        b['n'] += 1
        b['bad'] += r['default']
    tot_bad = sum(b['bad'] for b in bins) or 1
    tot_good = sum(b['n'] - b['bad'] for b in bins) or 1
    for b in bins:
        good = b['n'] - b['bad']
        b['bad_rate'] = b['bad'] / b['n'] if b['n'] else 0.0
        pb = (b['bad'] or 0.5) / tot_bad          # 0.5 guards an empty cell
        pg = (good or 0.5) / tot_good
        b['bad_pct'], b['good_pct'] = pb, pg
        b['woe'] = math.log(pb / pg)
        b['iv'] = (pb - pg) * b['woe']
    return bins

def merge_non_monotonic(rows, feat, edges, max_iter=20):
    """A scorecard where more utilisation sometimes means less risk is
    indefensible in review, whatever it does for Gini. Merge adjacent bins until
    the BAD RATE is monotonic -- the rate, not the count share."""
    for _ in range(max_iter):
        bins = bin_stats(rows, feat, edges)
        rates = [b['bad_rate'] for b in bins]
        if len(rates) < 3:
            break
        up = sum(1 for i in range(len(rates) - 1) if rates[i + 1] >= rates[i])
        want_up = up >= (len(rates) - 1) / 2
        worst, worst_i = None, -1
        for i in range(len(rates) - 1):
            d = rates[i + 1] - rates[i]
            bad = (d < 0) if want_up else (d > 0)
            if bad and (worst is None or abs(d) > worst):
                worst, worst_i = abs(d), i
        if worst_i < 0:
            break
        edges = edges[:worst_i] + edges[worst_i + 1:]
    return edges, bin_stats(rows, feat, edges)

def merge_small(rows, feat, edges, min_frac=0.05):
    """Merge bins below min_frac of the population into a neighbour. A bin with
    a handful of accounts has a bad rate that is noise, and on a count feature
    quantile binning readily produces one."""
    n = len(rows)
    for _ in range(20):
        bins = bin_stats(rows, feat, edges)
        if len(bins) < 3:
            break
        small = [i for i, b in enumerate(bins) if b['n'] < min_frac * n]
        if not small:
            break
        i = min(small, key=lambda j: bins[j]['n'])
        edges = edges[:i - 1] + edges[i:] if i == len(bins) - 1 else edges[:i] + edges[i + 1:]
    return edges


def build_bins(rows, k=6):
    out = {}
    for f in FEATURES:
        edges = quantile_edges([r[f] for r in rows], k)
        edges = merge_small(rows, f, edges)
        edges, bins = merge_non_monotonic(rows, f, edges)
        out[f] = {'edges': edges, 'bins': bins,
                  'iv': sum(b['iv'] for b in bins)}
    return out

# ── logistic regression on WoE, by IRLS ──────────────────────────────────────
def design(rows, binning):
    X, y = [], []
    for r in rows:
        row = [1.0]
        for f in FEATURES:
            bi = assign(r[f], binning[f]['edges'])
            row.append(binning[f]['bins'][bi]['woe'])
        X.append(row); y.append(float(r['default']))
    return X, y

def solve(A, b):
    n = len(b)
    M = [A[i][:] + [b[i]] for i in range(n)]
    for c in range(n):
        p = max(range(c, n), key=lambda r: abs(M[r][c]))
        M[c], M[p] = M[p], M[c]
        pv = M[c][c] or 1e-12
        for r in range(n):
            if r == c: continue
            f = M[r][c] / pv
            for j in range(c, n + 1):
                M[r][j] -= f * M[c][j]
    return [M[i][n] / (M[i][i] or 1e-12) for i in range(n)]

def fit(X, y, iters=8, ridge=1e-6):
    p = len(X[0]); beta = [0.0] * p
    for _ in range(iters):
        H = [[ridge if i == j else 0.0 for j in range(p)] for i in range(p)]
        g = [0.0] * p
        for xi, yi in zip(X, y):
            eta = sum(b * v for b, v in zip(beta, xi))
            mu = sigmoid(eta)
            w = max(mu * (1 - mu), 1e-9)
            r = yi - mu
            for i in range(p):
                g[i] += r * xi[i]
                for j in range(p):
                    H[i][j] += w * xi[i] * xi[j]
        step = solve(H, g)
        beta = [b + s for b, s in zip(beta, step)]
    return beta


# ── scaling: log-odds to scorecard points ────────────────────────────────────
# The industry convention. factor/offset are chosen so a fixed number of points
# (PDO) always doubles the good:bad odds, which is what makes points additive
# and a scorecard explainable to someone who will never see a logit.
PDO, BASE_POINTS, BASE_ODDS = 20.0, 600.0, 50.0

def scaling():
    factor = PDO / math.log(2)
    offset = BASE_POINTS - factor * math.log(BASE_ODDS)
    return factor, offset

def score_rows(rows, binning, beta):
    factor, offset = scaling()
    k = len(FEATURES)
    out = []
    for r in rows:
        woes, pts = [], []
        for i, f in enumerate(FEATURES):
            w = binning[f]['bins'][assign(r[f], binning[f]['edges'])]['woe']
            woes.append(w)
            # points per attribute: the scorecard row a reviewer actually reads
            pts.append(-(w * beta[i + 1] + beta[0] / k) * factor + offset / k)
        logit = beta[0] + sum(b * w for b, w in zip(beta[1:], woes))
        out.append({'pd': sigmoid(logit), 'points': sum(pts), 'attr_points': pts,
                    'default': r['default'], 'ead': r['ead']})
    return out

# ── discrimination ───────────────────────────────────────────────────────────
def auc(scored):
    """Mann-Whitney with tie handling. Higher score = safer, so a good model
    ranks non-defaulters above defaulters."""
    pairs = sorted(((s['points'], s['default']) for s in scored), key=lambda t: t[0])
    n_bad = sum(1 for _, d in pairs if d), 
    n_bad = sum(1 for _, d in pairs if d)
    n_good = len(pairs) - n_bad
    if not n_bad or not n_good:
        return 0.5
    ranks, i = [0.0] * len(pairs), 0
    while i < len(pairs):
        j = i
        while j + 1 < len(pairs) and pairs[j + 1][0] == pairs[i][0]:
            j += 1
        avg = (i + j) / 2.0 + 1.0
        for k in range(i, j + 1):
            ranks[k] = avg
        i = j + 1
    sum_bad = sum(ranks[k] for k in range(len(pairs)) if pairs[k][1])
    return (sum_bad - n_bad * (n_bad + 1) / 2.0) / (n_bad * n_good)

def gini(scored):
    return 1.0 - 2.0 * auc(scored)      # bads rank LOW, so invert

def ks(scored):
    pts = sorted(scored, key=lambda s: s['points'])
    nb = sum(s['default'] for s in pts) or 1
    ng = len(pts) - nb or 1
    cb = cg = 0.0; best = 0.0
    for s in pts:
        cb += s['default'] / nb
        cg += (1 - s['default']) / ng
        best = max(best, abs(cb - cg))
    return best

# ── the operating point ──────────────────────────────────────────────────────
# Unsecured consumer lending: ~5% net margin on exposure, ~75% loss given
# default. Break-even PD is margin/lgd = 6.7%, just above the 6.1% base rate,
# so the cutoff genuinely matters -- at 45% LGD nearly every account is
# profitable and the decision is uninteresting.
def economics(scored, cutoff, lgd=0.75, margin=0.05):
    appr = [s for s in scored if s['points'] >= cutoff]
    n = len(scored)
    el = sum(s['pd'] * lgd * s['ead'] for s in appr)
    rev = sum(margin * s['ead'] for s in appr)
    bad = sum(s['default'] for s in appr)
    return {'cutoff': cutoff,
            'approval_rate': len(appr) / n if n else 0.0,
            'approved': len(appr),
            'bad_rate_approved': bad / len(appr) if appr else 0.0,
            'expected_loss': el, 'revenue': rev, 'profit': rev - el}

def profit_curve(scored, lo=None, hi=None, step=5.0, **kw):
    ps = [s['points'] for s in scored]
    lo = math.floor((lo if lo is not None else min(ps)) / step) * step
    hi = math.ceil((hi if hi is not None else max(ps)) / step) * step
    out, c = [], lo
    while c <= hi:
        out.append(economics(scored, c, **kw)); c += step
    return out



# ── reject inference ─────────────────────────────────────────────────────────
# Mirrors assets/js/reject.js. Only demonstrable because the portfolio is
# synthetic: every applicant carries a true outcome including the declined ones,
# which is exactly the counterfactual production does not have.
POLICIES = {
    'utilisation + enquiries': lambda r: -(1.4 * r['utilisation'] + 0.16 * r['inquiries_6m']),
    'debt-to-income only':     lambda r: -r['dti'],
    'length of history':       lambda r: r['age_months'],
}

def _train_on(rows):
    binning = build_bins(rows)
    X, y = design(rows, binning)
    return binning, fit(X, y)

def _gini_of(m, rows):
    return gini(score_rows(rows, m[0], m[1]))

def _shuffled(n, seed):
    rnd = mulberry32(seed)
    return [i for i, _ in sorted(((i, rnd()) for i in range(n)), key=lambda t: t[1])]

def reject_experiment(rows, policy='utilisation + enquiries', decline_frac=0.5,
                      random_accept=0.0, lgd=0.75, seed=99):
    fn = POLICIES[policy]
    srt = sorted(rows, key=fn)
    n_dec = int(round(len(rows) * decline_frac))
    declined, accepted = srt[:n_dec], srt[n_dec:]
    order = _shuffled(len(declined), seed)
    k = int(round(len(declined) * random_accept))
    extra = [declined[i] for i in order[:k]]
    train = accepted + extra

    m_train, m_full = _train_on(train), _train_on(rows)
    reported = _gini_of(m_train, accepted)
    through = _gini_of(m_train, rows)
    ceiling = _gini_of(m_full, rows)
    baseline = _gini_of(_train_on(accepted), rows) if k else through
    return {
        'accepted': len(accepted), 'declined': len(declined), 'randomAccepted': k,
        'trainN': len(train),
        'reported': reported, 'through': through, 'ceiling': ceiling,
        'measurementError': reported - through,     # sign is NOT predictable
        'lostToCensoring': ceiling - through,        # always positive
        'gapClosed': ((through - baseline) / (ceiling - baseline)
                      if ceiling - baseline > 1e-12 else 0.0),
        'cost': sum(r['pd_true'] * lgd * r['ead'] for r in extra),
    }



# ── fairness ─────────────────────────────────────────────────────────────────
# Mirrors assets/js/fairness.js. Groups use their own rng stream so nothing
# above this line changes.
def assign_groups(rows, strength=0.9, seed=7):
    rnd = mulberry32(seed)
    out = []
    for r in rows:
        zu = (r['utilisation'] - 0.42) / 0.20
        zd = (r['dti'] - 0.37) / 0.18
        p = 1.0 / (1.0 + math.exp(-(strength * (0.6 * zu + 0.6 * zd) - 0.15)))
        out.append('B' if rnd() < p else 'A')
    return out

def group_metrics(rows, scored, groups, cutoffs, lgd=0.75, margin=0.05):
    out = {}
    for k in ('A', 'B'):
        idx = [i for i, gg in enumerate(groups) if gg == k]
        c = cutoffs[k]
        appr = bad = goods = goods_appr = base = 0
        profit = 0.0
        for i in idx:
            ok = scored[i]['points'] >= c
            base += rows[i]['default']
            if not rows[i]['default']:
                goods += 1
                if ok: goods_appr += 1
            if ok:
                appr += 1; bad += rows[i]['default']
                profit += margin * rows[i]['ead'] - scored[i]['pd'] * lgd * rows[i]['ead']
        out[k] = {'n': len(idx), 'cutoff': c,
                  'baseRate': base / (len(idx) or 1),
                  'selection': appr / (len(idx) or 1),
                  'tpr': goods_appr / (goods or 1),
                  'badApproved': bad / (appr or 1),
                  'profit': profit}
    sel = [out['A']['selection'], out['B']['selection']]
    out['di'] = min(sel) / (max(sel) or 1)
    out['tprGap'] = abs(out['A']['tpr'] - out['B']['tpr'])
    out['badGap'] = abs(out['A']['badApproved'] - out['B']['badApproved'])
    out['profit'] = out['A']['profit'] + out['B']['profit']
    return out

def equalising_cutoff(rows, scored, groups, anchor, key, lgd=0.75, margin=0.05):
    target = group_metrics(rows, scored, groups, {'A': anchor, 'B': anchor}, lgd, margin)['A'][key]
    lo, hi = 400.0, 800.0
    for _ in range(50):
        mid = (lo + hi) / 2
        v = group_metrics(rows, scored, groups, {'A': anchor, 'B': mid}, lgd, margin)['B'][key]
        if v < target: hi = mid
        else: lo = mid
    return (lo + hi) / 2

def apply_strategy(rows, scored, groups, anchor, strategy, lgd=0.75, margin=0.05):
    cut = {'A': anchor, 'B': anchor}
    if strategy == 'equalise selection rate':
        cut = {'A': anchor, 'B': equalising_cutoff(rows, scored, groups, anchor, 'selection', lgd, margin)}
    elif strategy == 'equalise TPR':
        cut = {'A': anchor, 'B': equalising_cutoff(rows, scored, groups, anchor, 'tpr', lgd, margin)}
    return {'cutoffs': cut,
            'metrics': group_metrics(rows, scored, groups, cut, lgd, margin)}



# ── population stability ─────────────────────────────────────────────────────
# Mirrors assets/js/drift.js.
SCENARIOS = {
    'no drift': {},
    'riskier applicants': {'utilisation': 0.45, 'dti': 0.45},
    'safer applicants': {'utilisation': -0.4, 'dti': -0.4},
    'offsetting drift': {'utilisation': 0.6, 'age_months': 0.7},
}

def psi(expected, actual, edges):
    nb = len(edges) + 1
    e = [0] * nb; a = [0] * nb
    for v in expected: e[assign(v, edges)] += 1
    for v in actual:   a[assign(v, edges)] += 1
    total = 0.0
    for i in range(nb):
        ep = max(e[i] / len(expected), 1e-6)
        ap = max(a[i] / len(actual), 1e-6)
        total += (ap - ep) * math.log(ap / ep)
    return total

def band(v):
    return 'stable' if v < 0.10 else ('investigate' if v <= 0.25 else 'rebuild')

def drift_report(dev, dev_scored, binning, beta, scenario, cutoff, seed=777):
    now = make_portfolio(len(dev), seed, SCENARIOS.get(scenario, {}))
    now_scored = score_rows(now, binning, beta)
    dev_pts = [s['points'] for s in dev_scored]
    score_edges = quantile_edges(dev_pts, 10)
    score_psi = psi(dev_pts, [s['points'] for s in now_scored], score_edges)
    csi = {f: psi([r[f] for r in dev], [r[f] for r in now], binning[f]['edges'])
           for f in FEATURES}
    rate = lambda sc, c: sum(1 for s in sc if s['points'] >= c) / len(sc)
    bad = lambda rows: sum(r['default'] for r in rows) / len(rows)
    return {'scorePSI': score_psi, 'csi': csi, 'maxCSI': max(csi.values()),
            'approvalDev': rate(dev_scored, cutoff), 'approvalNow': rate(now_scored, cutoff),
            'giniDev': gini(dev_scored), 'giniNow': gini(now_scored),
            'badDev': bad(dev), 'badNow': bad(now),
            'hiddenDrift': score_psi < 0.10 and max(csi.values()) > 0.25}


if __name__ == '__main__':
    rows = make_portfolio()
    br = sum(r['default'] for r in rows) / len(rows)
    print('portfolio: %d accounts, base rate %.4f' % (len(rows), br))
    binning = build_bins(rows)
    for f in FEATURES:
        b = binning[f]
        print('  %-13s bins=%d IV=%.4f  bad rates: %s'
              % (f, len(b['bins']), b['iv'],
                 ' '.join('%.3f' % x['bad_rate'] for x in b['bins'])))
    X, y = design(rows, binning)
    beta = fit(X, y)
    print('  beta:', [round(b, 5) for b in beta])

    scored = score_rows(rows, binning, beta)
    print('  Gini %.4f   KS %.4f' % (gini(scored), ks(scored)))
    print('  points: min %.1f  median %.1f  max %.1f'
          % (min(s['points'] for s in scored),
             sorted(s['points'] for s in scored)[len(scored) // 2],
             max(s['points'] for s in scored)))
    curve = profit_curve(scored)
    best = max(curve, key=lambda c: c['profit'])
    print('  profit-max cutoff %.0f -> approve %.1f%%, bad rate %.3f, profit %.0f'
          % (best['cutoff'], best['approval_rate'] * 100,
             best['bad_rate_approved'], best['profit']))
    def golden_values():
        return {'base_rate': br, 'beta': beta,
                'iv': {f: binning[f]['iv'] for f in FEATURES},
                'edges': {f: binning[f]['edges'] for f in FEATURES},
                'woe': {f: [b['woe'] for b in binning[f]['bins']] for f in FEATURES},
                'bad_rate': {f: [b['bad_rate'] for b in binning[f]['bins']] for f in FEATURES},
                'gini': gini(scored), 'ks': ks(scored),
                'econ_600': economics(scored, 600.0),
                'best_cutoff': best['cutoff'],
                'reject': {p: reject_experiment(rows, policy=p, decline_frac=0.5,
                                                random_accept=ra)
                           for p in POLICIES for ra in [0.0]},
                'reject_ra5': reject_experiment(rows, decline_frac=0.5, random_accept=0.05),
                'fairness': {st: apply_strategy(rows, scored, assign_groups(rows), 565.0, st)
                             for st in ('single cutoff', 'equalise selection rate', 'equalise TPR')},
                'drift': {sc: drift_report(rows, scored, binning, beta, sc, 565.0)
                          for sc in SCENARIOS}}

    # Compare against the committed golden values with a TOLERANCE, never by
    # regenerating and diffing bytes: math.exp and math.log are libm calls and
    # differ by an ULP between macOS and Linux, so a byte comparison fails on CI
    # for a file that is perfectly correct. Ask whether the numbers agree, not
    # whether the file is identical.
    if '--check' in sys.argv:
        want = json.loads(pathlib.Path('tools/golden.json').read_text())
        got = golden_values()
        TOL = 1e-9
        st = {'worst': 0.0, 'at': '', 'bad': 0}    # module scope, so no nonlocal

        def cmp(path, a, b):
            if isinstance(a, dict):
                for k in a:
                    cmp(path + '.' + str(k), a[k], b[k])
            elif isinstance(a, list):
                if len(a) != len(b):
                    st['bad'] += 1
                    print('FAIL %s: length %d vs %d' % (path, len(a), len(b)))
                    return
                for i, (x, y) in enumerate(zip(a, b)):
                    cmp('%s[%d]' % (path, i), x, y)
            else:
                d = abs(a - b) / max(1.0, abs(a), abs(b))
                if d > st['worst']:
                    st['worst'], st['at'] = d, path
                if d > TOL:
                    st['bad'] += 1
                    print('FAIL %s: %r vs %r' % (path, a, b))

        cmp('golden', got, want)
        print('  worst relative difference %.3e at %s (tolerance %.0e)'
              % (st['worst'], st['at'], TOL))
        print('  %s' % ('FAIL: golden.json is stale' if st['bad']
                        else 'ok: golden.json matches a fresh run'))
        sys.exit(1 if st['bad'] else 0)

    if '--json' in sys.argv:
        pathlib.Path('tools/golden.json').write_text(json.dumps(golden_values(), indent=1))
        print('  wrote tools/golden.json')

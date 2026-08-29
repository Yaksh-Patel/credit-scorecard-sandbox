# Credit Scorecard Sandbox

An interactive credit risk scorecard you can build and then operate. Generate a synthetic
loan portfolio, bin features into **weight of evidence** with monotonic bad-rate
enforcement, fit a scorecard, then move the cutoff and watch approval rate, expected loss
and profit move with it.

Static site, no build step, no backend. The portfolio is generated in your browser from a
seed, so nothing is uploaded and every run is reproducible. **There is no real data in this
tool** — the "About the data" panel on the page sets out how the applicants are generated,
how the parameters were chosen, and the specific ways the simulation is easier than a real
loan book.

> Third project built with AI assistance, alongside
> [ML Atlas](https://github.com/Yaksh-Patel/ml-guide) — which covers the theory this one
> makes tangible (topics 45, 49 and 52).

---

## Why this exists

Credit risk is the one domain where interpretability is a legal requirement rather than a
preference, the probability must be honest because it gets multiplied by money, and the
training data is biased by the decisions your previous model made. Those constraints — not
the algorithms — are what make it its own discipline, and they are much easier to *feel*
by moving a cutoff than to read about.

## The maths, and how it is kept honest

The browser is the product. `tools/reference.py` is the oracle: a dependency-free Python
implementation of the same pipeline, stage for stage. `tools/check_parity.mjs` asserts the
two agree to **1e-9** on a fixed seed — base rate, bin edges, WoE, IV, every bad rate, the
fitted coefficients, Gini, KS and the profit-maximising cutoff.

That only works because both sides generate the *same* portfolio, so `assets/js/rng.js`
and `tools/prng_ref.py` implement one portable PRNG (mulberry32 + Box-Muller) rather than
relying on numpy, whose generator cannot be reproduced in a browser.

| Stage | What it does |
|---|---|
| Portfolio | Latent creditworthiness drives both the observable features and the outcome |
| Binning | Quantile bins, then merge bins under 5% of the population, then merge until the **bad rate** is monotonic |
| WoE / IV | `WoE = ln(bad% / good%)` per bin; `IV = Σ (bad% − good%)·WoE` |
| Fit | Logistic regression on the WoE-coded features, by IRLS |
| Scaling | Log-odds to points, `PDO = 20` so a fixed number of points always doubles the odds |
| Operating point | Approval rate, bad rate among approved, `EL = PD × LGD × EAD`, revenue, profit |

### Calibration of the defaults

The synthetic portfolio is tuned so the numbers are defensible rather than flattering:

- **Base rate 6.1%** — plausible for a near-prime consumer book.
- **Every IV lands between 0.27 and 0.35.** Above 0.5 a single feature is usually a proxy
  for the outcome rather than a predictor of it, so a demo that shipped an IV of 0.93
  would be teaching the wrong lesson.
- **Gini 0.60, KS 0.46** — strong but not implausible for a clean synthetic set.
- **LGD 0.75, margin 5%**, giving a break-even PD of 6.7% just above the base rate. At a
  45% LGD nearly every account is profitable and the cutoff stops being a real decision.
- Fitted coefficients come out at **≈1.09 on each WoE feature**, which is what a
  well-specified WoE fit should give and a useful sign the pipeline is correct.

## What you can do with it

- **Move the cutoff.** Approval rate, bad rate among approved, expected loss, revenue and
  profit update together, with the profit-maximising cutoff marked on the curve.
- **Change the economics.** LGD and margin drive the break-even PD (`margin ÷ LGD`). When it
  sits below the base rate the cutoff stops being a real decision — which is itself the point.
- **Reseed the portfolio** to check nothing depends on one lucky draw.
- **Open "Reject inference"** for the constraint unique to lending — see below.
- **Open "Fairness"** to watch a group-blind model fail the four-fifths rule, then watch
  fixing that break something else.
- **Open "Population stability"** and pick *offsetting drift* — the case where a single
  monitoring number tells you nothing is wrong.
- **Open "Inside the scorecard"** for the WoE tables, information values with their
  conventional bands, the fitted coefficients, and the points table a reviewer would read.

## Deploying

Pages is published by the `deploy` job in `.github/workflows/validate.yml`, which runs
**only after every check passes** — a branch-based deploy would publish whatever was
pushed, broken or not. `configure-pages` sets Settings → Pages → Source to *GitHub Actions*
itself, so it does not depend on remembering a toggle.

## What reject inference actually showed

You only observe repayment for applicants you approved, so the training set is the
population your previous policy already selected as good risks. The panel can measure the
damage only because the portfolio is synthetic and the declined applicants carry true
outcomes — the counterfactual production never has.

Simulating it across three incumbent policies, three seeds and two decline rates gave one
robust result and one that surprised me:

| | |
|---|---|
| **Systematic** | Training on accepts only lost between **0.014 and 0.081 Gini** against a model trained on the full through-the-door population — in every one of the 18 configurations |
| **Not systematic** | The reported Gini landed anywhere from **0.087 below** the through-the-door figure to **0.048 above** it. The sign flipped with the incumbent policy: 9 of 18 below, 9 above |

Range restriction attenuates measured discrimination while the accepted population is
simultaneously easier to rank, and which wins depends on what the old policy selected on.
**You cannot correct a bias whose direction you cannot predict**, which is exactly why the
remedies have to bring in outside information rather than adjust the number.

The random-accept remedy is priced in the panel, and shows sharp diminishing returns — at
a 50% decline rate, 2% random accepts close 24% of the gap for about £65k, 5% close 45%
for £170k, and 40% close only 71% for £1.4M. That is the "permanent research budget"
argument made concrete.

> This contradicted a claim in [ML Atlas](https://github.com/Yaksh-Patel/ml-guide) topic 45,
> which said measured performance is *optimistic*. Building this is what caught it, and the
> atlas has been corrected.

## What the fairness panel demonstrates

The scorecard never sees the protected attribute. Group B is only *correlated* with the
risk features — structural disadvantage showing up in the observables — and that alone is
enough. At the default settings:

| Strategy | Cutoffs A/B | Disparate impact | TPR gap | Bad-rate gap | Profit |
|---|---|---|---|---|---|
| Single cutoff | 565 / 565 | **0.779** — fails 4/5ths | 0.159 | 0.0093 | £2.18M |
| Equalise selection rate | 565 / 547.2 | 0.996 | 0.010 | **0.0221** | £2.08M |
| Equalise TPR | 565 / 548.7 | 0.983 | 0.001 | **0.0221** | £2.09M |

Fixing disparate impact more than doubles the bad-rate gap and costs ~£104k. That is the
**impossibility theorem**, not a bug: with unequal base rates you cannot have selection
parity, equal TPR and predictive parity simultaneously. You pick the one your domain can
defend and say so out loud.

Both mitigations work by giving group B a different cutoff — which in US employment and
credit can constitute **disparate treatment**, unlawful even when the intent is to reduce
disparate impact. The cheapest technical fix is often the least deployable one.

## What the stability panel demonstrates

Gini tells you whether the model still discriminates, but only once outcomes mature — with
a 12-month performance window that is a **year-lagging** indicator. PSI tells you the
population moved, today.

| Scenario | Score PSI | Worst CSI | Approval | Gini |
|---|---|---|---|---|
| No drift | 0.0009 stable | 0.001 | 69.8% → 69.3% | 0.604 → 0.599 |
| Riskier applicants | 0.192 investigate | 0.204 | 69.8% → **52.8%** | 0.604 → 0.574 |
| Safer applicants | 0.153 investigate | 0.153 | 69.8% → 81.4% | 0.604 → 0.612 |
| **Offsetting drift** | **0.0029 stable** | **0.435 rebuild** | 69.8% → 72.0% | 0.604 → 0.594 |

That last row is the one worth sitting with. Score PSI reads **0.0029** — comfortably
stable, nothing to action — while one feature's CSI is **0.435**, deep in rebuild
territory. Utilisation rose and credit history lengthened at the same time, so the two
effects cancelled in the score and the aggregate moved almost not at all. **Monitoring only
the overall number, you would have seen nothing.** That is why CSI is reported per feature.

## Running it

```bash
python3 -m http.server 8000     # any static server; fetches need HTTP, not file://
```

## Checks

```bash
python3 tools/reference.py          # the oracle, stdlib only
python3 tools/reference.py --json   # regenerate the golden values
python3 tools/reference.py --check  # assert the committed values still match
node tools/check_parity.mjs         # assert JS matches Python to 1e-9

mkdir -p /tmp/smoke && cd /tmp/smoke && npm init -y >/dev/null && npm i jsdom --silent
cp <repo>/tools/smoke.mjs . && node smoke.mjs <repo>    # boots the page in jsdom
```

One detail worth knowing if you touch the checks: the golden values are compared with a
**tolerance, never by regenerating and diffing bytes**. `math.exp` and `math.log` are libm
calls that differ by an ULP between macOS and Linux, so a byte comparison fails on CI for a
file that is entirely correct — which is exactly what happened on the first run. The right
question is whether the numbers agree, not whether the file is identical.

CI runs all four on every push. Each one was verified to actually fail: drifting a single
constant makes the parity check red, and editing the maths without regenerating makes the
golden check red. The smoke test asserts the page renders, that raising the cutoff lowers
approval, that every bad rate is monotonic and every IV stays under the 0.5 proxy
threshold — a check that cannot go red is worse than no check.

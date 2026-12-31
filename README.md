<h1 align="center">Credit Scorecard Sandbox</h1>

<p align="center">
  An interactive credit risk scorecard you can build and then operate.<br>
  Move the cutoff, and watch who gets a loan and what it costs.
</p>

<p align="center">
  <a href="https://yaksh-patel.github.io/credit-scorecard-sandbox/"><b>Open the sandbox</b></a> ·
  <a href="docs/findings.md">What it shows</a> ·
  <a href="docs/checks.md">Run and check it</a>
</p>

<p align="center">
  <a href="https://github.com/Yaksh-Patel/credit-scorecard-sandbox/actions/workflows/validate.yml"><img src="https://github.com/Yaksh-Patel/credit-scorecard-sandbox/actions/workflows/validate.yml/badge.svg?branch=main" alt="Status of the validate workflow"></a>
</p>

<p align="center">
  <a href="https://yaksh-patel.github.io/credit-scorecard-sandbox/">
  <picture>
    <source media="(min-width: 601px) and (prefers-color-scheme: dark)" srcset=".github/readme/cutoff-dark.png">
    <source media="(min-width: 601px) and (prefers-color-scheme: light)" srcset=".github/readme/cutoff-light.png">
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/cutoff-phone-dark.png">
    <source media="(prefers-color-scheme: light)" srcset=".github/readme/cutoff-phone-light.png">
    <img src=".github/readme/cutoff-light.png" width="720" alt="The sandbox with the cutoff slider at 600 points. It approves 34.3% of 20,000 synthetic applicants, with a bad rate of 1.06% and a profit of £1.41M, £771k below the optimum. A chart of profit against cutoff marks the optimum at a lower score.">
  </picture>
  </a>
</p>

Generate a synthetic loan portfolio, bin features into **weight of evidence** with monotonic
bad-rate enforcement, fit a scorecard, then move the cutoff and watch approval rate, expected
loss and profit move with it.

Static site, no build step, no backend. The portfolio is generated in your browser from a
seed, so nothing is uploaded and every run is reproducible. **There is no real data in this
tool** — the "About the data" panel on the page sets out how the applicants are generated,
how the parameters were chosen, and the specific ways the simulation is easier than a real
loan book.

> Third project built with AI assistance, alongside
> [ML Atlas](https://github.com/Yaksh-Patel/ml-guide) — which covers the theory this one
> makes tangible (topics 48, 54 and 55).

## What you can do with it

- **Move the cutoff.** Approval rate, bad rate among approved, expected loss, revenue and
  profit update together, with the profit-maximising cutoff marked on the curve.
- **Change the economics.** LGD and margin drive the break-even PD (`margin ÷ LGD`). When it
  sits below the base rate the cutoff stops being a real decision — which is itself the point.
- **Reseed the portfolio** to check nothing depends on one lucky draw.
- **Open "Reject inference"** for the constraint unique to lending — see [below](#what-the-panels-show).
- **Open "Fairness"** to watch a group-blind model fail the four-fifths rule, then watch
  fixing that break something else.
- **Open "Population stability"** and pick *offsetting drift* — the case where a single
  monitoring number tells you nothing is wrong.
- **Open "Inside the scorecard"** for the WoE tables, information values with their
  conventional bands, the fitted coefficients, and the points table a reviewer would read.

## What the panels show

- **Reject inference.** A model trained only on approved applicants was weaker in all 18 set-ups
  tried, but the Gini it reported was sometimes too low and sometimes too high.
  [More](docs/findings.md#what-reject-inference-actually-showed)
- **Fairness.** The model never sees the group, yet one cutoff for everyone fails the four-fifths
  rule (0.779). Equalising the selection rate more than doubles the bad-rate gap.
  [More](docs/findings.md#what-the-fairness-panel-demonstrates)
- **Population stability.** Two shifts can cancel out: the score PSI reads 0.0029, stable, while
  one feature's CSI is 0.435, in the rebuild band.
  [More](docs/findings.md#what-the-stability-panel-demonstrates)

## Run it on your computer

```bash
python3 -m http.server 8000
```

Run this in the repo folder, then open http://localhost:8000. Any static server works, but
opening `index.html` as a file does not.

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

## Read more

| Page | What is in it |
|---|---|
| [What the panels show](docs/findings.md) | The full results for reject inference, fairness and population stability |
| [Run it, check it, deploy it](docs/checks.md) | The four checks, why they compare with a tolerance, and how the site is published |

---

<p align="center">
  <sub>Also by me:
  <a href="https://yaksh-patel.github.io/ml-guide/">ML Atlas</a> ·
  <a href="https://yaksh-patel.github.io/sql-atlas/">SQL Atlas</a> ·
  <a href="https://yaksh-patel.github.io/case-atlas/">Case Atlas</a> ·
  <a href="https://yaksh-patel.github.io">yaksh-patel.github.io</a></sub>
</p>

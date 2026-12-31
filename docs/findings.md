# What the panels show

[Back to the README](../README.md)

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

The full set of 18 runs isn't kept in this repo. `tools/golden.json` has three of them, one for each incumbent policy,
and all three fall inside these ranges.

Range restriction attenuates measured discrimination while the accepted population is
simultaneously easier to rank, and which wins depends on what the old policy selected on.
**You cannot correct a bias whose direction you cannot predict**, which is exactly why the
remedies have to bring in outside information rather than adjust the number.

The random-accept remedy is priced in the panel, and shows sharp diminishing returns — at
a 50% decline rate, 2% random accepts close 24% of the gap for about £65k, 5% close 45%
for £170k, and 40% close only 71% for £1.4M. That is the "permanent research budget"
argument made concrete.

> This contradicted a claim in [ML Atlas](https://github.com/Yaksh-Patel/ml-guide) topic 48,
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

# Run it, check it, deploy it

[Back to the README](../README.md)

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

CI runs all four on every push to `main` and every pull request. Each one was verified to
actually fail: drifting a single constant makes the parity check red, and editing the maths without regenerating makes the
golden check red. The smoke test asserts the page renders, that raising the cutoff lowers
approval, that every bad rate is monotonic and every IV stays under the 0.5 proxy
threshold — a check that cannot go red is worse than no check.

## Deploying

Pages is published by the `deploy` job in `.github/workflows/validate.yml`, which runs
**only after every check passes** — a branch-based deploy would publish whatever was
pushed, broken or not. `configure-pages` sets Settings → Pages → Source to *GitHub Actions*
itself, so it does not depend on remembering a toggle.

## The README pictures

`tools/readme_shots.cjs` takes them from the real page, and stops if the page and
`tools/golden.json` disagree. Run it again after a change to the look of the page.

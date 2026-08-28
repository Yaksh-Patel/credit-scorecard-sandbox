/* Boots index.html in jsdom, runs the app, and asserts the page actually
   populated. jsdom does not execute type="module", so the module graph is
   hand-run the same way the ML Atlas smoke test does it.
   Usage: node smoke.mjs <repo-path>   (run from a dir with jsdom installed) */
import { JSDOM, VirtualConsole } from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.argv[2];
const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => errors.push('jsdomError: ' + (e.message || e)));
vc.on('error', (...a) => errors.push('console.error: ' + a.join(' ')));

const dom = new JSDOM(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'), {
  runScripts: 'dangerously', url: 'http://localhost/', virtualConsole: vc, pretendToBeVisual: true,
});
const { window } = dom;
const d = window.document;

globalThis.window = window;
globalThis.document = d;
globalThis.localStorage = window.localStorage;
globalThis.matchMedia = window.matchMedia || (q => ({ matches: false, media: q, addEventListener(){}, removeEventListener(){} }));

await import(path.join(ROOT, 'assets/js/app.js'));

const $ = id => d.getElementById(id);
const txt = id => ($(id)?.textContent || '').trim();
const num = id => parseFloat(txt(id).replace(/[^\d.\-]/g, ''));

const checks = [];
const check = (name, ok, got) => checks.push({ name, ok: !!ok, got });

console.log('cutoff      :', txt('cutoff-val'));
console.log('approval    :', txt('k-appr'), '/', txt('k-appr-d'));
console.log('bad rate    :', txt('k-bad'), '/', txt('k-bad-d'));
console.log('expected loss:', txt('k-el'), ' revenue:', txt('k-rev'), ' profit:', txt('k-profit'));
console.log('gini / ks   :', txt('m-gini'), '/', txt('m-ks'), ' base:', txt('m-base'), ' IV:', txt('m-iv'));
console.log('verdict     :', txt('verdict').slice(0, 90));

const M = window.__csb.model;
check('model built', M && M.scored.length === 20000, M?.scored?.length);
check('base rate plausible (3-10%)', M.baseRate > 0.03 && M.baseRate < 0.10, M.baseRate);
check('gini matches reference (0.6038)', Math.abs(M.gini - 0.60376) < 1e-4, M.gini);
check('ks matches reference (0.4632)', Math.abs(M.ks - 0.46318) < 1e-4, M.ks);
check('KPIs populated', txt('k-appr') !== '—' && txt('k-profit') !== '—');
check('approval rate in range', num('k-appr') > 0 && num('k-appr') <= 100, txt('k-appr'));
check('profit chart rendered', $('chart-profit').querySelector('svg'));
check('distribution chart rendered', $('chart-dist').querySelector('svg'));
check('optimum is the profit maximum',
  window.__csb.curve.every(c => c.profit <= window.__csb.best.profit + 1e-9));

// every bad rate must be monotonic -- the whole point of the merge step
let monoOk = true;
for (const f of Object.keys(M.binning)) {
  const r = M.binning[f].bins.map(b => b.bad_rate);
  const up = r.every((v, i) => i === 0 || v >= r[i - 1] - 1e-12);
  const dn = r.every((v, i) => i === 0 || v <= r[i - 1] + 1e-12);
  if (!(up || dn)) { monoOk = false; console.log('  NOT MONOTONIC:', f, r); }
}
check('every feature bad rate is monotonic', monoOk);
check('every IV below the 0.5 proxy threshold',
  Object.values(M.binning).every(b => b.iv < 0.5),
  Object.fromEntries(Object.entries(M.binning).map(([k, v]) => [k, +v.iv.toFixed(3)])));

check('coefficient table populated', $('coef').querySelectorAll('tr').length >= 6);
check('WoE tables populated', $('woe-tables').querySelectorAll('table').length === 4);
check('points table populated', $('points').querySelectorAll('tr').length > 10);

// moving the cutoff must move the numbers
const before = txt('k-appr');
$('cutoff').value = String(+$('cutoff').value + 40);
$('cutoff').dispatchEvent(new window.Event('input'));
check('cutoff slider changes approval rate', txt('k-appr') !== before, before + ' -> ' + txt('k-appr'));
check('raising the cutoff lowers approval', num('k-appr') < parseFloat(before), txt('k-appr'));

// the optimum button
$('optimum').dispatchEvent(new window.Event('click'));
check('optimum button jumps to best cutoff',
  +$('cutoff').value === window.__csb.best.cutoff, $('cutoff').value);

check('no console/jsdom errors', errors.length === 0, errors.slice(0, 3));

console.log('\n---- checks ----');
for (const c of checks)
  console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '   got: ' + JSON.stringify(c.got)}`);
const failed = checks.filter(c => !c.ok).length;
console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed ? 1 : 0);

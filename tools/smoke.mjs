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

// ---- reject inference panel ----
$('deep-reject').open = true;
$('deep-reject').dispatchEvent(new window.Event('toggle'));
console.log('\nreject panel:', txt('r-rep'), '/', txt('r-thru'), '/', txt('r-ceil'), 'lost', txt('r-lost'));

check('reject KPIs populated', txt('r-thru') !== '—' && txt('r-ceil') !== '—');
check('reject chart rendered', $('chart-reject').querySelector('svg'));
check('remedies table populated', $('r-remedies').querySelectorAll('tr').length >= 5);
check('ceiling exceeds through-the-door',
  parseFloat(txt('r-ceil')) > parseFloat(txt('r-thru')), txt('r-ceil') + ' vs ' + txt('r-thru'));

// the panel's central claim, checked across every incumbent policy
const opts = [...$('rej-policy').options].map(o => o.value);
check('three incumbent policies offered', opts.length === 3, opts);
let allLose = true, signs = new Set();
for (const p of opts) {
  $('rej-policy').value = p;
  $('rej-policy').dispatchEvent(new window.Event('change'));
  // read the number from the model, not the DOM: the display uses a typographic
  // minus (U+2212) that parseFloat cannot read
  const lost = window.__csb.rejCurve[0].lostToCensoring;
  if (!(lost > 0)) allLose = false;
  signs.add(Math.sign(parseFloat(txt('r-rep')) - parseFloat(txt('r-thru'))));
}
check('censoring costs Gini under every policy', allLose);
check('measurement error changes sign across policies (the whole point)',
  signs.size > 1, [...signs]);

// spending money must close the gap
$('rej-policy').value = 'utilisation + enquiries';
$('rej-policy').dispatchEvent(new window.Event('change'));
const before0 = parseFloat(txt('r-thru'));
$('rej-random').value = '0.1';
$('rej-random').dispatchEvent(new window.Event('input'));
check('random accepts improve through-the-door Gini',
  parseFloat(txt('r-thru')) > before0, before0 + ' -> ' + txt('r-thru'));
check('the remedy costs money',
  window.__csb.rejCurve.some(c => c.cost > 0));

// ---- fairness panel ----
$('deep-fair').open = true;
$('deep-fair').dispatchEvent(new window.Event('toggle'));
console.log('\nfairness:', 'DI', txt('f-di'), '| TPR gap', txt('f-tpr'), '| bad gap', txt('f-bad'));

check('fairness KPIs populated', txt('f-di') !== '—' && txt('f-bad') !== '—');
check('group table has both groups', $('f-table').querySelectorAll('tr').length === 3);
check('three mitigations offered', [...$('f-strategy').options].length === 3);

// the model is group-blind, yet a single cutoff still fails the four-fifths rule
const single = window.__csb.fairness('single cutoff', 0.9);
check('single cutoff produces disparate impact (DI < 0.8)', single.metrics.di < 0.8,
      single.metrics.di);
check('group B has the higher base rate',
      single.metrics.B.baseRate > single.metrics.A.baseRate,
      [single.metrics.A.baseRate, single.metrics.B.baseRate]);

// the impossibility: fixing selection parity must worsen predictive parity
const dp = window.__csb.fairness('equalise selection rate', 0.9);
check('equalising selection fixes DI', dp.metrics.di > 0.8, dp.metrics.di);
check('...and widens the bad-rate gap', dp.metrics.badGap > single.metrics.badGap,
      [single.metrics.badGap, dp.metrics.badGap]);
check('...and costs profit', dp.metrics.profit < single.metrics.profit,
      [single.metrics.profit, dp.metrics.profit]);

// with no disadvantage in the features there should be no disparate impact
const flat = window.__csb.fairness('single cutoff', 0);
check('zero disadvantage => DI near 1', flat.metrics.di > 0.95, flat.metrics.di);

// ---- population stability panel ----
$('deep-drift').open = true;
$('deep-drift').dispatchEvent(new window.Event('toggle'));
console.log('\ndrift:', 'PSI', txt('d-psi'), '| maxCSI', txt('d-csi'), '| approval', txt('d-appr'));

check('drift KPIs populated', txt('d-psi') !== '—' && txt('d-csi') !== '—');
check('drift table populated', $('d-table').querySelectorAll('tr').length >= 8);
check('four scenarios offered', [...$('d-scenario').options].length === 4);

const none = window.__csb.drift('no drift');
const risky = window.__csb.drift('riskier applicants');
const off = window.__csb.drift('offsetting drift');

check('no drift => PSI near zero', none.scorePSI < 0.01, none.scorePSI);
check('riskier applicants raise PSI out of "stable"', risky.scorePSI > 0.10, risky.scorePSI);
check('riskier applicants cut approval sharply',
      risky.approvalDev - risky.approvalNow > 0.10,
      [risky.approvalDev, risky.approvalNow]);

// the panel's whole reason for existing
check('offsetting drift: score PSI reads "stable"', off.scorePSI < 0.10, off.scorePSI);
check('...while a feature CSI is in "rebuild"', off.maxCSI > 0.25, off.maxCSI);
check('...and the hidden-drift trap is flagged', off.hiddenDrift, true);

// switching scenario must actually change the display
$('d-scenario').value = 'offsetting drift';
$('d-scenario').dispatchEvent(new window.Event('change'));
check('scenario switch updates the verdict',
      txt('d-verdict').includes('defeats a single monitoring number'),
      txt('d-verdict').slice(0, 60));

// ---- intro, deep links and cross-links ----
check('intro present', $('intro') && $('intro').textContent.includes('synthetic portfolio'));
check('intro links to all three panels',
  ['#reject', '#fairness', '#drift'].every(h => $('intro').innerHTML.includes(h)));

const atlas = [...d.querySelectorAll('a[href*="ml-guide"]')].map(a => a.getAttribute('href'));
check('cross-links to the atlas present', atlas.length >= 3, atlas.length);
check('cross-links use real topic ids',
  atlas.some(h => h.includes('#creditrisk')) && atlas.some(h => h.includes('#responsibleai')),
  atlas);

check('about-the-data panel present',
  $('deep-data') && $('deep-data').textContent.includes('no real data in this tool'));
check('it states the limitations, not just the method',
  ['No unobserved confounding', 'features are independent', 'simulation result']
    .every(t => $('deep-data').textContent.includes(t)));
check('intro links to the data panel', $('intro').innerHTML.includes('#data'));

for (const [hash, id] of Object.entries({ reject: 'deep-reject', fairness: 'deep-fair', drift: 'deep-drift', data: 'deep-data' })) {
  $(id).open = false;
  window.location.hash = '#' + hash;
  window.__csb.openFromHash();
  check(`deep link #${hash} opens its panel`, $(id).open, $(id).open);
}

check('no console/jsdom errors', errors.length === 0, errors.slice(0, 3));

console.log('\n---- checks ----');
for (const c of checks)
  console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '   got: ' + JSON.stringify(c.got)}`);
const failed = checks.filter(c => !c.ok).length;
console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed ? 1 : 0);

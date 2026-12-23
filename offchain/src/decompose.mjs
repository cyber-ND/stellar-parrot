/**
 * Which part of the learned policy actually earns the headline?
 *
 * Answer, on this data: the quorum, and any divergence band at all. The three
 * fitted max_age values contribute nothing — deleting staleness entirely
 * scores the same. An outside audit found this; the project had been
 * presenting the gap as evidence that fitting thresholds works.
 */
import { loadRows, buildPanel, defaultSource } from './dataset.mjs';
import { buildReference, scorePolicy, handTyped, acceptEverything, heldOutSplit } from './score.mjs';
import { injectFaults } from './faults.mjs';
import { evaluate } from './policy.mjs';
import { fit } from './learn.mjs';
const { rows } = loadRows(defaultSource());
const { panel, feeds } = buildPanel(rows, 'XLM');
const refAt = buildReference(rows, 'XLM');
const { first, second } = heldOutSplit(panel);
const f = injectFaults(first, feeds, { seed: 11 }).panel;
const s = injectFaults(second, feeds, { seed: 97 }).panel;
const L = fit(f, feeds, refAt);
const show = (name, pol) => { const r = scorePolicy(pol, s, refAt, evaluate); console.log(name.padEnd(46), 'net=' + String(r.net).padStart(5), 'usable=' + r.usable, 'wrong=' + r.wrong, 'halt=' + r.halt); };
const n = feeds.length;
show('learned', L.policy);
show('hand-typed as published (300s/100bps/q=2)', handTyped(n));
show('hand-typed but quorum=1', { ...handTyped(n), min_quorum: 1 });
show('band only (no staleness, 100bps, q=1)', { rules: feeds.map(()=>({max_age:1e9})), max_divergence_bps:100, min_quorum:1 });
show('staleness only (300s, no band, q=1)', { rules: feeds.map(()=>({max_age:300})), max_divergence_bps:1e9, min_quorum:1 });
show('accept everything', acceptEverything(n));
console.log('\nlearned policy:', JSON.stringify(L.policy.rules.map(r=>r.max_age)), 'div=' + L.policy.max_divergence_bps, 'q=' + L.policy.min_quorum);

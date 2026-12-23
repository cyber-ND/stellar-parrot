/**
 * Which part of the learned policy actually earns the headline?
 *
 * On XLM: the quorum, and ONE time-or-cross check — the divergence band and
 * the jump guard score identically there and are interchangeable. The three
 * fitted max_age values contribute nothing; deleting staleness entirely scores
 * the same. An outside audit found that; the project had been presenting the
 * gap as evidence that fitting thresholds works.
 *
 * On USDC the two are NOT interchangeable, which is the whole argument for the
 * jump guard: one live feed means the spread is always zero and the band can
 * never fire. Run with `node src/decompose.mjs USDC`.
 */
import { loadRows, buildPanel, defaultSource } from './dataset.mjs';
import { buildReference, scorePolicy, handTyped, acceptEverything, heldOutSplit } from './score.mjs';
import { injectFaults } from './faults.mjs';
import { evaluate } from './policy.mjs';
import { fit } from './learn.mjs';
const { rows } = loadRows(defaultSource());
const ASSET = process.argv[2] ?? 'XLM';
const { panel, feeds } = buildPanel(rows, ASSET);
const refAt = buildReference(rows, ASSET);
const { first, second } = heldOutSplit(panel);
const f = injectFaults(first, feeds, { seed: 11 }).panel;
const s = injectFaults(second, feeds, { seed: 97 }).panel;
const L = fit(f, feeds, refAt);
const show = (name, pol) => { const r = scorePolicy(pol, s, refAt, evaluate); console.log(name.padEnd(46), 'net=' + String(r.net).padStart(5), 'usable=' + r.usable, 'wrong=' + r.wrong, 'halt=' + r.halt); };
const n = feeds.length;
console.log(`${ASSET} — ${feeds.length} feeds, faults on, held out\n`);
show('learned', L.policy);
show('learned, jump guard DISABLED', { ...L.policy, max_jump_bps: 1e9 });
show('learned, divergence band DISABLED', { ...L.policy, max_divergence_bps: 1e9 });
show('jump guard ALONE (q=1, nothing else)', { rules: feeds.map(()=>({max_age:1e9})), max_divergence_bps:1e9, min_quorum:1, max_jump_bps:L.policy.max_jump_bps });
show('hand-typed as published (300s/100bps/q=2)', handTyped(n));
show('hand-typed but quorum=1', { ...handTyped(n), min_quorum: 1 });
show('band only (no staleness, 100bps, q=1)', { rules: feeds.map(()=>({max_age:1e9})), max_divergence_bps:100, min_quorum:1, max_jump_bps:1e9 });
show('staleness only (300s, no band, q=1)', { rules: feeds.map(()=>({max_age:300})), max_divergence_bps:1e9, min_quorum:1, max_jump_bps:1e9 });
show('accept everything', acceptEverything(n));
console.log('\nlearned policy:', JSON.stringify(L.policy.rules.map(r=>r.max_age)),
  'div=' + L.policy.max_divergence_bps, 'q=' + L.policy.min_quorum, 'jump=' + L.policy.max_jump_bps);

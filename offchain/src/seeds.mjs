/**
 * Is the published seed pair a lucky draw?
 *
 * RESULTS.md claimed it was pessimistic. It is not: it beats 17 of 20
 * independent draws. The claim stood for four review rounds with no code
 * behind it, which is exactly what AGENTS.md says to treat as not done.
 * So here is the code.
 */
import { loadRows, buildPanel, defaultSource } from './dataset.mjs';
import { buildReference, scorePolicy, handTyped, heldOutSplit } from './score.mjs';
import { injectFaults } from './faults.mjs';
import { evaluate } from './policy.mjs';
import { fit } from './learn.mjs';
const { rows } = loadRows(defaultSource());
const { panel, feeds } = buildPanel(rows, 'XLM');
const refAt = buildReference(rows, 'XLM');
const { first, second } = heldOutSplit(panel);
const margin = (fs, ss) => {
  const f = injectFaults(first, feeds, { seed: fs }).panel;
  const s = injectFaults(second, feeds, { seed: ss }).panel;
  const L = fit(f, feeds, refAt);
  const learned = scorePolicy(L.policy, s, refAt, evaluate).net;
  const accept = scorePolicy({ rules: feeds.map(()=>({max_age:1e9})), max_divergence_bps:1e9, min_quorum:1 }, s, refAt, evaluate).net;
  return learned - accept;
};
const published = margin(11, 97);
const draws = [];
for (let k = 1; k <= 20; k++) draws.push(margin(k*7, k*7+3));
draws.sort((a,b)=>a-b);
const med = draws[9];
const rank = draws.filter(d => d < published).length + 1;
console.log('published seed (fit 11 / score 97) margin =', published);
console.log('20 seeds sorted:', draws.join(','));
console.log('median =', med);
console.log('published ranks', rank, 'of 20  ->', published > med ? 'OPTIMISTIC draw' : published < med ? 'pessimistic draw' : 'exactly median');

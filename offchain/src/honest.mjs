/**
 * The same evaluation, run twice: once with the self-referential label (the
 * feeds' own median) and once against independent exchange spot.
 *
 * If the two agree, the original finding survives its worst criticism. If they
 * disagree, the self-referential numbers were measuring agreement and should
 * not have been reported as accuracy.
 */
import { loadRows, buildPanel, defaultSource } from './dataset.mjs';
import { buildReference, buildIndependentReference, scorePolicy, handTyped, acceptEverything, DEFAULTS, heldOutSplit } from './score.mjs';
import { injectFaults } from './faults.mjs';
import { evaluate } from './policy.mjs';
import { fit } from './learn.mjs';

const ASSET = 'XLM';
const { rows } = loadRows(defaultSource());
const { panel, feeds } = buildPanel(rows, ASSET);

const refs = {
  'self-referential (feeds\' own median)': buildReference(rows, ASSET),
  'independent (Coinbase XLM-USD spot)': buildIndependentReference(ASSET),
};
if (!refs['independent (Coinbase XLM-USD spot)']) {
  console.error('run `node src/independent.mjs XLM` first'); process.exit(1);
}

// the pipeline's own split, so leakage.mjs proves THIS, not a copy of it
const { first, second } = heldOutSplit(panel);

for (const [label, refAt] of Object.entries(refs)) {
  console.log(`\n${'='.repeat(74)}\n${ASSET} — reference: ${label}`);

  // how much of the data can this label even grade?
  const gradable = second.filter((t) => refAt(t.bucket) !== null).length;
  console.log(`  scorable ticks: ${gradable}/${second.length}`);

  const show = (name, s) => console.log(
    `    ${name.padEnd(26)} net=${String(s.net).padStart(6)}  usable=${String(s.usable).padStart(4)}` +
    `  wrong=${String(s.wrong).padStart(4)}  halt=${String(s.halt).padStart(4)}  unscorable=${s.unscorable ?? 0}`);

  console.log('  REAL DATA');
  const realLearned = fit(first, feeds, refAt);
  show('learned, held out', scorePolicy(realLearned.policy, second, refAt, evaluate));
  show('hand-typed', scorePolicy(handTyped(feeds.length), second, refAt, evaluate));
  show('accept everything', scorePolicy(acceptEverything(feeds.length), second, refAt, evaluate));

  console.log('  WITH INJECTED FAULTS (simulated)');
  const fF = injectFaults(first, feeds, { seed: 11 }).panel;
  const sF = injectFaults(second, feeds, { seed: 97 }).panel;
  const L = fit(fF, feeds, refAt);
  show('learned, held out', scorePolicy(L.policy, sF, refAt, evaluate));
  show('hand-typed', scorePolicy(handTyped(feeds.length), sF, refAt, evaluate));
  show('accept everything', scorePolicy(acceptEverything(feeds.length), sF, refAt, evaluate));
  console.log(`    learned policy: ages=${L.policy.rules.map(r=>r.max_age).join(',')}s ` +
    `div=${L.policy.max_divergence_bps}bps quorum=${L.policy.min_quorum} jump=${L.policy.max_jump_bps}bps`);
}

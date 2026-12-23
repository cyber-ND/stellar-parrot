/**
 * Proposes a learned policy to the deployed guard.
 *
 * This is the half of the loop that was missing: the learner produced policies
 * and nothing ever carried one to the chain, so the promotion path existed only
 * in tests and the live policy stayed hand-typed for ever.
 *
 * It also closes a bug that would have corrupted the first real promotion.
 * Off-chain, buildPanel sorts feed ids alphabetically and the learner indexes
 * its rules by that order. On chain, the rules sit in whatever order they were
 * installed in. Publishing a learned policy without reconciling the two would
 * silently hand one feed another feed's staleness tolerance. Nothing in parity
 * can catch it, because parity reads the policy from the chain and feeds the
 * same indices to both sides.
 *
 * So the mapping is made explicit and checked. If the on-chain rule order is
 * not the off-chain order, this refuses to publish rather than guessing.
 *
 *   node src/publish.mjs            dry run: show the mapping and the candidate
 *   node src/publish.mjs --send     sign and submit it
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { makeServer, simulate, FEEDS } from './feeds.mjs';
import { loadRows, buildPanel, defaultSource } from './dataset.mjs';
import { buildReference, scorePolicy, handTyped, heldOutSplit } from './score.mjs';
import { injectFaults } from './faults.mjs';
import { evaluate, marginFor } from './policy.mjs';
import { fit } from './learn.mjs';

const NETWORK = 'testnet';
const CONTRACT = readFileSync(new URL('../../.contract-id', import.meta.url), 'utf8').trim();
const ASSET = process.env.ASSET ?? 'XLM';
const SEND = process.argv.includes('--send');

const server = makeServer(NETWORK);
const cur = await simulate(server, NETWORK, CONTRACT, 'current');
if (!cur.value) throw new Error(`cannot read current(): ${cur.error}`);

// --- map on-chain rule addresses back to registry ids -----------------------
const byAddress = new Map(FEEDS[NETWORK].map((f) => [f.contract, f.id]));
const onchainOrder = cur.value.rules.map((r) => {
  const addr = String(r.feed);
  const id = byAddress.get(addr);
  if (!id) throw new Error(`on-chain rule names a feed absent from the registry: ${addr}`);
  return id;
});

const { rows } = loadRows(defaultSource());
const keep = rows.filter((r) => onchainOrder.includes(r.feed));
const { panel, feeds } = buildPanel(keep, ASSET);

console.log(`contract ${CONTRACT}`);
console.log(`on-chain rule order : ${onchainOrder.join(', ')}`);
console.log(`off-chain panel order: ${feeds.join(', ')}`);

// --- the check that makes the index bug unshippable -------------------------
const sameOrder = feeds.length === onchainOrder.length
  && feeds.every((f, i) => f === onchainOrder[i]);
if (!sameOrder) {
  console.error('\nREFUSING TO PUBLISH: the learner indexes rules by the off-chain order and');
  console.error('the chain stores them in a different one, so every max_age would land on');
  console.error('the wrong feed. Reinstall the policy with rules in the panel order, or');
  console.error('teach this script a permutation. It will not guess.');
  process.exit(1);
}
console.log('order check: PASS — rule i means the same feed on both sides\n');

// --- fit on the data for exactly these feeds --------------------------------
const refAt = buildReference(keep, ASSET);
// the pipeline's own split, so leakage.mjs proves THIS, not a copy of it
const { first, second } = heldOutSplit(panel);
const fF = injectFaults(first, feeds, { seed: 11 }).panel;
const sF = injectFaults(second, feeds, { seed: 97 }).panel;

const learned = fit(fF, feeds, refAt);
const candNet = scorePolicy(learned.policy, sF, refAt, evaluate).net;
const baseNet = scorePolicy(handTyped(feeds.length), sF, refAt, evaluate).net;

console.log(`candidate: ${feeds.map((f, i) => `${f}=${learned.policy.rules[i].max_age}s`).join(' ')} ` +
  `div=${learned.policy.max_divergence_bps}bps quorum=${learned.policy.min_quorum} jump=${learned.policy.max_jump_bps}bps`);
console.log(`  held-out net_per_1k = ${candNet} (hand-typed on the same ticks: ${baseNet})`);
console.log('  NOTE: this score comes from the fault-injected evaluation. On unfaulted');
console.log('  mainnet data every policy ties at 1000, so a real-data score cannot rank them.');
for (const [k, v] of Object.entries(learned.identified)) {
  console.log(`  ${k.padEnd(24)} ${v.picked}${v.flat ? `  NOT IDENTIFIED (${v.tied.length} values tie)` : '  uniquely best'}`);
}

const incumbentNet = Number(cur.value.net_per_1k);
// The contract's own rule, imported rather than restated, so the dry run says
// what will happen instead of leaving it to the submission to find out.
const needed = incumbentNet + Number(marginFor(incumbentNet));
console.log(`\nincumbent v${cur.value.version} scores ${incumbentNet}; the margin rule needs ${needed}.`);
const sameAsLive = feeds.every((f, i) => learned.policy.rules[i].max_age === Number(cur.value.rules[i].max_age))
  && learned.policy.max_divergence_bps === Number(cur.value.max_divergence_bps)
  && learned.policy.min_quorum === Number(cur.value.min_quorum)
  && learned.policy.max_jump_bps === Number(cur.value.max_jump_bps);
console.log(candNet >= needed
  ? `  ${candNet} >= ${needed}: the contract should promote this.`
  : `  ${candNet} < ${needed}: the contract WILL REFUSE this, and the incumbent stays.\n` +
    (sameAsLive
      ? '  The candidate IS the live policy — same rules, same band, same quorum. A\n' +
        '  policy cannot clear a margin over itself, so a steady state looks like a\n' +
        '  refusal here. That is the brake working, not a disagreement.'
      : '  The candidate differs from the live policy but does not beat it by enough.\n' +
        '  Note the incumbent\'s score is self-reported: the contract is comparing a\n' +
        '  number it cannot verify against one it cannot verify.'));

const rules = feeds.map((f, i) => ({
  feed: FEEDS[NETWORK].find((x) => x.id === f).contract,
  max_age: learned.policy.rules[i].max_age,
  decimals: FEEDS[NETWORK].find((x) => x.id === f).decimals,
}));
const candidate = {
  version: 0,
  rules,
  max_divergence_bps: learned.policy.max_divergence_bps,
  min_quorum: learned.policy.min_quorum,
  max_jump_bps: learned.policy.max_jump_bps,
  published_at: 0,
  evidence: process.env.EVIDENCE ?? '0'.repeat(64),
  net_per_1k: String(candNet),
};

if (!SEND) {
  console.log('\ndry run. re-run with --send to submit:\n');
  console.log(JSON.stringify(candidate));
  process.exit(0);
}

const out = execFileSync('stellar', [
  'contract', 'invoke', '--id', CONTRACT, '--source', 'parrot-deployer',
  '--network', NETWORK, '--', 'propose', '--candidate', JSON.stringify(candidate),
], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
console.log(out);

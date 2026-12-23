/**
 * Proves that nothing in the pipeline reads data it should not have.
 *
 * Each check runs twice: once against the real system, once against a
 * deliberate cheater it must catch. A check whose cheater is caught by
 * construction proves nothing, so each cheater here is a real mutation of the
 * real system, not a stand-in that differs from itself.
 *
 * Three earlier versions of this file were decoration:
 *   - check 1's honest arm ignored the two arguments that differed between
 *     its own calls, so both sides were equal whatever the system did;
 *   - check 2 recomputed its own embargo and verified an arithmetic identity,
 *     so zeroing the pipeline's real embargo left this file green while the
 *     report printed "embargo 0 ticks";
 *   - check 3's cheater incremented a counter, so it differed from itself
 *     regardless of the reference it was supposedly corrupting.
 */
import { loadRows, buildPanel, defaultSource } from './dataset.mjs';
import { buildReference, scorePolicy, heldOutSplit, prequentialHistory, handTyped, DEFAULTS } from './score.mjs';
import { evaluate } from './policy.mjs';

const ASSET = 'XLM';
const { rows } = loadRows(defaultSource());
const { panel, feeds } = buildPanel(rows, ASSET);
const refAt = buildReference(rows, ASSET);
const policy = handTyped(feeds.length);
const bi = (k, v) => (typeof v === 'bigint' ? v.toString() : v);

let failures = 0;
const report = (ok, what, detail = '') => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${what}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

// ---------------------------------------------------------------- check 1
// No tick may carry a quote stamped later than the tick itself. This is a
// property of the panel the pipeline actually builds, so corrupting the panel
// is a real mutation rather than a different function.
console.log('check 1 — no decision is given data from its own future');

function noFutureQuotes(p) {
  for (const row of p) {
    for (const q of row.quotes) if (q.timestamp > row.bucket) return { clean: false, at: row.bucket };
  }
  return { clean: true };
}
const real = noFutureQuotes(panel);
report(real.clean, 'the panel the pipeline builds carries no future quote',
  real.clean ? `${panel.length} ticks checked` : `tick ${real.at}`);

// cheater: the same panel with one quote pulled back from the next tick —
// exactly the mistake a careless buildPanel would make
const leaky = panel.map((r) => ({ ...r, quotes: r.quotes.map((q) => ({ ...q })) }));
for (let i = 0; i < leaky.length - 1; i++) {
  const ahead = leaky[i + 1].quotes[0];
  if (ahead && ahead.timestamp > leaky[i].bucket) { leaky[i].quotes.push({ ...ahead }); break; }
}
const caught1 = !noFutureQuotes(leaky).clean;
report(caught1, 'the same check CATCHES a panel that leaked one tick back',
  caught1 ? 'check is live' : 'CHECK IS DECORATION');

// and the decision function itself must refuse such a quote even if handed one
const now = panel[10].bucket;
const withFuture = [{ feed_index: 0, price: 11_000_000_000_000n, timestamp: now + 600 }];
report(evaluate(policy, withFuture, now).used === 0, 'evaluate() refuses a future-dated quote');

// ---------------------------------------------------------------- check 2
// The reference is a centred window, so the two halves share evidence unless
// an embargo separates them. This reads the split the PIPELINE uses.
console.log('\ncheck 2 — the held-out split the pipeline actually uses is separated');

function separated(split) {
  if (!split.first.length || !split.second.length) return { ok: false, why: 'empty half' };
  const fitEnd = split.first[split.first.length - 1].bucket;
  const scoreStart = split.second[0].bucket;
  const fitReach = fitEnd + DEFAULTS.windowSec;       // newest evidence a fitted label touches
  const scoreReach = scoreStart - DEFAULTS.windowSec; // oldest evidence a scored label touches
  return { ok: fitReach <= scoreReach, fitReach, scoreReach, embargo: split.embargo };
}

const live = separated(heldOutSplit(panel));
report(live.ok, `the pipeline's own split (embargo ${live.embargo} ticks) separates the halves`,
  `fit labels reach ${live.fitReach}, scored labels reach back to ${live.scoreReach}`);

// cheater: the same function with the embargo removed. If someone sets the
// pipeline's windowSec to 0, heldOutSplit returns embargo 0 and the PASS above
// becomes a FAIL — which is the whole point of reading it from there.
const none = separated(heldOutSplit(panel, { windowSec: 0 }));
report(!none.ok, 'the same check CATCHES a split with no embargo',
  !none.ok ? 'check is live' : 'CHECK IS DECORATION');

// ---------------------------------------------------------------- check 3
// The label must not depend on the thing being judged. The cheater is a real
// reference that scoring is able to move, read through the same protocol.
console.log('\ncheck 3 — the reference does not move with the policy');

const sampleTicks = panel.filter((_, i) => i % 50 === 0).slice(0, 40);
const tight = { ...policy, max_divergence_bps: 1, min_quorum: 3 };
const loose = { ...policy, max_divergence_bps: 100000, min_quorum: 1 };

/** Read the reference, score two opposite policies, read it again. */
function stableUnderScoring(ref) {
  const before = sampleTicks.map((r) => ref(r.bucket));
  scorePolicy(tight, panel, ref, evaluate);
  scorePolicy(loose, panel, ref, evaluate);
  const after = sampleTicks.map((r) => ref(r.bucket));
  return JSON.stringify(before, bi) === JSON.stringify(after, bi);
}

report(stableUnderScoring(refAt), 'reference is identical before and after scoring two opposite policies');

// cheater: a reference that nudges itself every time a policy accepts a price —
// the shape a label would take if it quietly learned from the guard's verdicts
let drift = 0n;
const corruptible = (t) => {
  const v = refAt(t);
  return v === null ? null : v + drift;
};
const spy = (pol, quotes, nowTs, last) => {
  const v = evaluate(pol, quotes, nowTs, last);
  if (v.accepted) drift += 1n;              // scoring moves the label
  return v;
};
const beforeC = sampleTicks.map((r) => corruptible(r.bucket));
scorePolicy(tight, panel, corruptible, spy);
scorePolicy(loose, panel, corruptible, spy);
const afterC = sampleTicks.map((r) => corruptible(r.bucket));
const caught3 = JSON.stringify(beforeC, bi) !== JSON.stringify(afterC, bi);
report(caught3, 'the same check CATCHES a reference that scoring can move',
  caught3 ? `check is live (drifted ${drift})` : 'CHECK IS DECORATION');

// ---------------------------------------------------------------- check 4
// The prequential refit is a SECOND split, and it used to be outside this
// proof entirely. It had a real one-sided embargo: 15 ticks against a centred
// +/-900s window that needs 30, so every refit learned from labels reaching
// 840s into the chunk it was about to score. Checked here from now on.
console.log('\ncheck 4 — every prequential refit is separated from the chunk it scores');

function prequentialSeparated(historyFn) {
  const worst = [];
  for (let start = 300; start + 120 <= panel.length; start += 120) {
    const history = historyFn(panel, start);
    if (!history.length) continue;
    const fitReach = history[history.length - 1].bucket + DEFAULTS.windowSec;
    const scoreReach = panel[start].bucket - DEFAULTS.windowSec;
    worst.push(fitReach - scoreReach);
  }
  const over = Math.max(...worst);
  return { ok: over <= 0, over, refits: worst.length };
}

const pq = prequentialSeparated(prequentialHistory);
report(pq.ok, `the pipeline's own prequential history separates at all ${pq.refits} refits`,
  pq.ok ? `worst overlap ${pq.over}s (<= 0)` : `OVERLAP ${pq.over}s`);

// cheater: the one-sided embargo this file could not see before
const oneSided = (p, start) => p.slice(0, Math.max(1, start - Math.ceil(DEFAULTS.windowSec / 60)));
const bad = prequentialSeparated(oneSided);
report(!bad.ok, 'the same check CATCHES the one-sided embargo it used to miss',
  !bad.ok ? `check is live (would overlap ${bad.over}s)` : 'CHECK IS DECORATION');

console.log(`\n${failures ? failures + ' CHECK(S) FAILED' : 'all checks passed, and each one caught its cheater'}`);
process.exit(failures ? 1 : 0);

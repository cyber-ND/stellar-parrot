// Does information from the scoring window reach the fitting window?
//
// A check that cannot fail proves nothing, so each check here is run twice:
// once against the real system, and once against a deliberately cheating
// version it is supposed to catch. If a check passes the cheater, it is
// decoration and this file says so and exits non-zero.
//
// WHAT THIS CAN CATCH
//   - a decision function that reads a quote stamped later than the tick
//   - a fit/score split whose reference windows overlap
//   - a reference that moves when the policy under test changes
//
// WHAT THIS CANNOT CATCH
//   - bias shared by the feeds that build the reference. The reference is the
//     median of the graded feeds, so a common upstream error is invisible to
//     every check here. See score.mjs for the same warning.

import { loadRows, buildPanel, defaultSource } from './dataset.mjs';
import { buildReference, scorePolicy, DEFAULTS } from './score.mjs';
import { evaluate } from './policy.mjs';

const { rows } = loadRows(defaultSource());
const { panel, feeds } = buildPanel(rows, 'XLM');
const refAt = buildReference(rows, 'XLM');
const policy = { rules: feeds.map(() => ({ max_age: 600 })), max_divergence_bps: 100, min_quorum: 1 };

let failures = 0;
const report = (ok, name, detail = '') => {
  console.log(`${ok ? '  PASS' : '  FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) failures++;
};

// ---------------------------------------------------------------- check 1
// A verdict at tick t must not change when every observation after t is
// removed. If it does, the decision read the future.
function futureBlind(evalFn, sample = 220) {
  const step = Math.max(1, Math.floor(panel.length / sample));
  for (let i = 0; i < panel.length; i += step) {
    const row = panel[i];
    const full = evalFn(policy, row.quotes, row.bucket, panel, i);
    const truncated = evalFn(policy, row.quotes, row.bucket, panel.slice(0, i + 1), i);
    if (JSON.stringify(full, bi) !== JSON.stringify(truncated, bi)) {
      return { blind: false, at: row.bucket };
    }
  }
  return { blind: true };
}
const bi = (k, v) => (typeof v === 'bigint' ? v.toString() : v);

console.log('check 1 — the decision function cannot see past its own tick');
const honest = (pol, quotes, now) => evaluate(pol, quotes, now);
report(futureBlind(honest).blind, 'real evaluate() is future-blind');

// the cheater: peeks one tick ahead and lets a future quote into the decision
const cheat = (pol, quotes, now, view, i) => {
  const ahead = view && view[i + 1];
  const extra = ahead ? ahead.quotes.map((q) => ({ ...q, timestamp: now })) : [];
  return evaluate(pol, [...quotes, ...extra], now);
};
const caught = !futureBlind(cheat).blind;
report(caught, 'the same check CATCHES a function that peeks ahead',
  caught ? 'check is live' : 'CHECK IS DECORATION');

// ---------------------------------------------------------------- check 2
// The reference is a centred window, so ticks either side of a split share
// evidence unless an embargo separates them.
console.log('\ncheck 2 — the held-out split is really separated');
const tick = panel.length > 1 ? panel[1].bucket - panel[0].bucket : 60;

function overlap(embargoTicks) {
  const half = Math.floor(panel.length / 2);
  const fitEnd = panel[Math.max(0, half - embargoTicks - 1)].bucket;
  const scoreStart = panel[Math.min(panel.length - 1, half + embargoTicks)].bucket;
  // the newest evidence any fitted tick's label can reach
  const fitReach = fitEnd + DEFAULTS.windowSec;
  // the oldest evidence any scored tick's label can reach
  const scoreReach = scoreStart - DEFAULTS.windowSec;
  return { overlaps: fitReach > scoreReach, fitReach, scoreReach };
}
const used = Math.ceil(DEFAULTS.windowSec / tick);
const withEmbargo = overlap(used);
report(!withEmbargo.overlaps, `embargo of ${used} ticks separates the halves`,
  `fit labels reach ${withEmbargo.fitReach}, scored labels reach back to ${withEmbargo.scoreReach}`);

const without = overlap(0);
report(without.overlaps, 'the same check CATCHES a split with no embargo',
  without.overlaps ? 'check is live' : 'CHECK IS DECORATION');

// ---------------------------------------------------------------- check 3
// The label must not depend on the thing being judged.
console.log('\ncheck 3 — the reference does not move with the policy');
const tight = { ...policy, max_divergence_bps: 1, min_quorum: 3 };
const loose = { ...policy, max_divergence_bps: 100000, min_quorum: 1 };
const sampleTicks = panel.filter((_, i) => i % 50 === 0).slice(0, 40);
const refsBefore = sampleTicks.map((r) => refAt(r.bucket));
scorePolicy(tight, panel, refAt, evaluate);
scorePolicy(loose, panel, refAt, evaluate);
const refsAfter = sampleTicks.map((r) => refAt(r.bucket));
report(JSON.stringify(refsBefore, bi) === JSON.stringify(refsAfter, bi),
  'reference is identical before and after scoring two opposite policies');

// the cheater: a reference that shifts toward whatever the policy accepted
let poisoned = 0;
const cheatRef = (t) => { poisoned++; return refAt(t) + BigInt(poisoned); };
const a = sampleTicks.map((r) => cheatRef(r.bucket));
const b = sampleTicks.map((r) => cheatRef(r.bucket));
const caught3 = JSON.stringify(a, bi) !== JSON.stringify(b, bi);
report(caught3, 'the same check CATCHES a reference that drifts',
  caught3 ? 'check is live' : 'CHECK IS DECORATION');

console.log(`\n${failures ? failures + ' CHECK(S) FAILED' : 'all checks passed, and each one caught its cheater'}`);
process.exit(failures ? 1 : 0);

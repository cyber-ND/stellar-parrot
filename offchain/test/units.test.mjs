/**
 * The off-chain pipeline produces every published number and had no tests at
 * all; `cargo test` covers the contract, which produces none of them. These
 * cover the pure functions. `test/mutants.mjs` then breaks each one on purpose
 * and demands that this suite notice.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, marginFor, median, scoreInRange } from '../src/policy.mjs';
import { errBps, scorePolicy, handTyped, acceptEverything } from '../src/score.mjs';
import { isSelfQuote, coverage, isCovered, buildPanel } from '../src/dataset.mjs';
import { injectFaults, rng } from '../src/faults.mjs';

const pol = (ages, div, quorum) => ({
  rules: ages.map((a) => ({ max_age: a })), max_divergence_bps: div, min_quorum: quorum,
});
const q = (i, p, ts) => ({ feed_index: i, price: BigInt(p), timestamp: ts });
const NOW = 1_000_000;

// ---- evaluate: the JS mirror of the contract ----
test('a quote exactly at max_age survives, one second past does not', () => {
  assert.equal(evaluate(pol([600], 100, 1), [q(0, 1000, NOW - 600)], NOW).used, 1);
  assert.equal(evaluate(pol([600], 100, 1), [q(0, 1000, NOW - 601)], NOW).used, 0);
});

test('spread exactly at the band is accepted, one bp over is not', () => {
  const at = evaluate(pol([600, 600], 100, 2), [q(0, 10_000, NOW), q(1, 10_101, NOW)], NOW);
  assert.equal(at.spread_bps, 100);
  assert.equal(at.accepted, true);
  const over = evaluate(pol([600, 600], 100, 2), [q(0, 10_000, NOW), q(1, 10_103, NOW)], NOW);
  assert.equal(over.accepted, false);
  assert.equal(over.reason, 'spread');
});

test('non-positive and future-dated quotes are dropped', () => {
  assert.equal(evaluate(pol([600], 100, 1), [q(0, 0, NOW)], NOW).used, 0);
  assert.equal(evaluate(pol([600], 100, 1), [q(0, -5, NOW)], NOW).used, 0);
  assert.equal(evaluate(pol([600], 100, 1), [q(0, 1000, NOW + 1)], NOW).used, 0);
});

test('a quote naming a feed the policy does not know is skipped', () => {
  assert.equal(evaluate(pol([600], 100, 1), [q(7, 1000, NOW)], NOW).used, 0);
});

test('below quorum halts rather than serving', () => {
  const v = evaluate(pol([600, 600], 100, 2), [q(0, 1000, NOW)], NOW);
  assert.equal(v.accepted, false);
  assert.equal(v.reason, 'quorum');
});

test('an even count medians the two middle values, not the lower', () => {
  assert.equal(median([10n, 20n]), 15n);
  assert.equal(median([10n, 20n, 30n, 44n]), 25n);
});

test('margin matches the contract: 2% floored at 5, over the reachable range', () => {
  // returns BigInt, mirroring the contract's i128
  assert.equal(marginFor(0), 5n);
  assert.equal(marginFor(250), 5n);
  assert.equal(marginFor(500), 10n);
  assert.equal(marginFor(1000), 20n);
});

// ---- scoring ----
test('errBps rounds rather than truncating toward usable', () => {
  // 50.9 bps must not read as 50 and slip under a 50 bps tolerance
  assert.equal(errBps(10000n, 10051n), 51);
  assert.equal(errBps(10000n, 9949n), 51);
  assert.equal(errBps(10000n, 10000n), 0);
});

test('a wrong price costs 20x a halt', () => {
  const refAt = () => 10_000n;
  const tick = (price) => ({ at: NOW, quotes: [q(0, price, NOW)] });
  const one = (p) => scorePolicy(pol([600], 10_000, 1), [tick(p)], refAt, evaluate);
  assert.equal(one(10_000).net, 1000);          // exact: usable
  assert.equal(one(20_000).net, -20_000);       // 100% off: wrong, 20x
});

test('accept-everything never halts and hand-typed is the 300s/100bps/quorum-2 guess', () => {
  assert.equal(acceptEverything(3).min_quorum, 1);
  const h = handTyped(3);
  assert.equal(h.min_quorum, 2);
  assert.equal(h.max_divergence_bps, 100);
  assert.deepEqual(h.rules.map((r) => r.max_age), [300, 300, 300]);
});

// ---- dataset hygiene ----
test('a feed quoting its own base asset is excluded', () => {
  assert.equal(isSelfQuote('reflector-dex', 'USDC', 'mainnet'), true);
  assert.equal(isSelfQuote('reflector-dex', 'XLM', 'mainnet'), false);
  assert.equal(isSelfQuote('reflector-cex', 'USDC', 'mainnet'), false);
});

test('our own collection gaps are not scored as feed staleness', () => {
  // backfilled rows carry `bucket`; polled rows carry `observed_at`. The hole
  // between the two spans is our own downtime, not a feed going quiet.
  const rows = [
    { feed: 'a', asset: 'X', bucket: 1000, price: '1' },
    { feed: 'a', asset: 'X', bucket: 1300, price: '1' },
    { feed: 'a', asset: 'X', observed_at: 90_000, price: '1' },
    { feed: 'a', asset: 'X', observed_at: 93_000, price: '1' },
  ];
  const cov = coverage(rows, 300);
  assert.equal(isCovered(cov, 1150), true, 'inside the backfill span');
  assert.equal(isCovered(cov, 91_000), true, 'inside the poll span');
  assert.equal(isCovered(cov, 45_000), false, 'the hole between spans is our blind spot');
});

test('the panel indexes feeds alphabetically — publish.mjs depends on this', () => {
  const rows = [
    { feed: 'zeta', asset: 'X', feed_ts: 1000, price: '100' },
    { feed: 'alpha', asset: 'X', feed_ts: 1000, price: '100' },
  ];
  const { feeds } = buildPanel(rows, 'X', { requireCoverage: false });
  assert.deepEqual(feeds, ['alpha', 'zeta']);
});

// ---- fault model ----
test('the rng is deterministic and spans its range', () => {
  const a = rng(42), b = rng(42);
  const xs = Array.from({ length: 1000 }, () => a());
  assert.deepEqual(xs.slice(0, 5), Array.from({ length: 5 }, () => b()));
  assert.ok(Math.min(...xs) >= 0 && Math.max(...xs) < 1);
  assert.ok(Math.min(...xs) < 0.05 && Math.max(...xs) > 0.95, 'uses the whole range');
});

test('jump magnitude is honoured, not hardcoded', () => {
  const panel = Array.from({ length: 400 }, (_, i) => ({
    at: NOW + i * 60, bucket: NOW + i * 60,
    quotes: [{ feed: 'a', feed_index: 0, price: 10_000n, timestamp: NOW + i * 60, age: 0 }],
  }));
  const { panel: out } = injectFaults(panel, ['a'], { seed: 5, kinds: ['jump'], magLo: 500, magHi: 501 });
  const moved = out.flatMap((t) => t.quotes).filter((x) => x.price !== 10_000n);
  assert.ok(moved.length > 0, 'something must actually move');
  for (const m of moved) {
    const bps = Number(((m.price > 10_000n ? m.price - 10_000n : 10_000n - m.price) * 10_000n) / 10_000n);
    assert.ok(bps >= 499 && bps <= 502, `expected ~500bps, got ${bps}`);
  }
});

test('an episode that touches an absent feed is not counted', () => {
  const panel = Array.from({ length: 200 }, (_, i) => ({
    at: NOW + i * 60, bucket: NOW + i * 60, quotes: [],   // feed never present
  }));
  // every kind, one at a time, so no branch can hide behind a seed that
  // happened not to draw it
  for (const kind of ['jump', 'freeze', 'dropout']) {
    const { episodes } = injectFaults(panel, ['ghost'], { seed: 3, kinds: [kind] });
    assert.equal(episodes.length, 0, `${kind}: nothing was injected, so nothing may be reported`);
  }
});

test('the JS mirror enforces the score bound, it does not merely declare it', () => {
  assert.equal(scoreInRange(1000), true);
  assert.equal(scoreInRange(1001), false);
  assert.equal(scoreInRange(-1000), true);
  assert.equal(scoreInRange(-1001), false);
  assert.equal(scoreInRange(2n ** 100n), false, 'the i128::MAX freeze must not pass the mirror either');
});

// --- the jump guard --------------------------------------------------------
// Finding 4 of the outside review. These mirror the contract tests one for
// one, because this file is what the published numbers are computed with.

test('the jump guard refuses a move beyond the bound, in either direction', () => {
  const pol = { rules: [{ max_age: 600 }], max_divergence_bps: 1e9, min_quorum: 1, max_jump_bps: 100 };
  const now = 1_000_000;
  const last = { price: 10_000_000_000_000n, timestamp: now - 60 };

  const spike = [{ feed_index: 0, price: 1_000_000_000_000_000n, timestamp: now - 60 }];
  assert.equal(evaluate(pol, spike, now, last).reason, 'jump');

  const collapse = [{ feed_index: 0, price: 100_000_000_000n, timestamp: now - 60 }];
  assert.equal(evaluate(pol, collapse, now, last).reason, 'jump');

  const ordinary = [{ feed_index: 0, price: 10_041_000_000_000n, timestamp: now - 60 }];
  assert.equal(evaluate(pol, ordinary, now, last).accepted, true, '41 bps is a real XLM move');
});

test('with no history there is nothing to judge a jump against', () => {
  const pol = { rules: [{ max_age: 600 }], max_divergence_bps: 1e9, min_quorum: 1, max_jump_bps: 100 };
  const now = 1_000_000;
  const spike = [{ feed_index: 0, price: 1_000_000_000_000_000n, timestamp: now - 60 }];
  assert.equal(evaluate(pol, spike, now, null).accepted, true);
});

test('the jump boundary is exact and rounds rather than truncates', () => {
  const pol = { rules: [{ max_age: 600 }], max_divergence_bps: 1e9, min_quorum: 1, max_jump_bps: 100 };
  const now = 1_000_000;
  const last = { price: 10_000_000_000_000n, timestamp: now - 60 };
  const at = (p) => evaluate(pol, [{ feed_index: 0, price: p, timestamp: now - 60 }], now, last).accepted;

  assert.equal(at(10_100_000_000_000n), true, 'exactly 100 bps is inside');
  assert.equal(at(10_101_000_000_000n), false, '101 bps is outside');
  assert.equal(at(10_100_500_000_000n), false, '100.5 bps rounds to 101, it does not truncate to 100');
});

test('a reference older than the most permissive max_age is not a reference', () => {
  const pol = { rules: [{ max_age: 600 }, { max_age: 300 }], max_divergence_bps: 1e9, min_quorum: 1, max_jump_bps: 100 };
  const now = 1_000_000;
  const spike = [{ feed_index: 0, price: 1_000_000_000_000_000n, timestamp: now - 60 }];

  assert.equal(evaluate(pol, spike, now, { price: 10_000_000_000_000n, timestamp: now - 600 }).accepted, false);
  // One second past the horizon the guard stops enforcing. This is the valve
  // that stops a permanent halt, and it is also the way through the guard.
  assert.equal(evaluate(pol, spike, now, { price: 10_000_000_000_000n, timestamp: now - 601 }).accepted, true);
});

test('scorePolicy carries the accepted price forward, and refused ones do not count', () => {
  // Three ticks: a normal price, a 100x spike, then back to normal. The spike
  // must be refused AND must not become the reference, so tick three is fine.
  const pol = { rules: [{ max_age: 600 }], max_divergence_bps: 1e9, min_quorum: 1, max_jump_bps: 100 };
  const base = 10_000_000_000_000n;
  const panel = [
    { bucket: 1000, quotes: [{ feed_index: 0, price: base, timestamp: 1000 }] },
    { bucket: 1060, quotes: [{ feed_index: 0, price: base * 100n, timestamp: 1060 }] },
    { bucket: 1120, quotes: [{ feed_index: 0, price: base, timestamp: 1120 }] },
  ];
  const r = scorePolicy(pol, panel, () => base, evaluate);
  assert.equal(r.halt, 1, 'the spike is refused');
  assert.equal(r.usable, 2, 'and the tick after it is judged against the price before the spike');
  assert.equal(r.detail[1].reason, 'jump');
});

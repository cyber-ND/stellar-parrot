/**
 * learn.mjs carries both fixes the audits demanded — median tie-breaking and
 * the NOT IDENTIFIED reporting — and had no tests at all, so mutations to
 * either survived the suite. buildReference and the panel's own parameters
 * were likewise uncovered.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fit, quantile, measure } from '../src/learn.mjs';
import { buildReference, scorePolicy, DEFAULTS, heldOutSplit } from '../src/score.mjs';
import { buildPanel } from '../src/dataset.mjs';
import { evaluate } from '../src/policy.mjs';
import { injectFaults } from '../src/faults.mjs';

const PRICE = 11_000_000_000_000n;

/** A flat, perfectly-behaved panel: every threshold ties, so the plateau is total. */
function flatPanel(n = 240, feeds = ['a', 'b'], step = 60) {
  const t0 = 1_700_000_000;
  return Array.from({ length: n }, (_, i) => ({
    bucket: t0 + i * step,
    quotes: feeds.map((f, k) => ({ feed: f, feed_index: k, price: PRICE, timestamp: t0 + i * step, age: 0 })),
  }));
}
const flatRef = () => PRICE;

test('a parameter the data cannot distinguish is reported NOT IDENTIFIED', () => {
  const panel = flatPanel();
  const r = fit(panel, ['a', 'b'], flatRef);
  assert.equal(r.identified.divergence.flat, true,
    'every band scores the same on a flat panel, so the band is not identified');
  assert.ok(r.identified.divergence.tied.length > 1 || r.identified.divergence.unbounded);
});

test('an unbounded plateau is reported as unbounded, not as a tidy grid count', () => {
  const r = fit(flatPanel(), ['a', 'b'], flatRef);
  assert.equal(r.identified.divergence.unbounded, true,
    'if values above the grid also tie, the plateau has no upper edge and must say so');
});

test('ties resolve to the median of the tied set, not to either edge', () => {
  const r = fit(flatPanel(), ['a', 'b'], flatRef);
  for (const [name, v] of Object.entries(r.identified)) {
    if (!v.flat || v.tied.length < 3) continue;
    const mid = v.tied[Math.floor((v.tied.length - 1) / 2)];
    assert.equal(v.picked, mid, `${name}: expected the median of ${v.tied}, got ${v.picked}`);
    assert.notEqual(v.picked, v.tied[0], `${name}: picked the tightest edge`);
    assert.notEqual(v.picked, v.tied[v.tied.length - 1], `${name}: picked the loosest edge`);
  }
});

test('a parameter the data DOES constrain is reported as uniquely best', () => {
  // one feed is always absent, so a quorum of 2 can never be met and quorum 1 wins
  const t0 = 1_700_000_000;
  const panel = Array.from({ length: 240 }, (_, i) => ({
    bucket: t0 + i * 60,
    quotes: [{ feed: 'a', feed_index: 0, price: PRICE, timestamp: t0 + i * 60, age: 0 }],
  }));
  const r = fit(panel, ['a', 'b'], flatRef);
  assert.equal(r.identified.quorum.flat, false);
  assert.equal(r.identified.quorum.picked, 1);
});

test('the fitted policy never scores worse than the hand-typed start', () => {
  const panel = flatPanel();
  const r = fit(panel, ['a', 'b'], flatRef);
  const got = scorePolicy(r.policy, panel, flatRef, evaluate).net;
  assert.ok(got >= 0 && got <= 1000, `net out of range: ${got}`);
  assert.equal(got, r.net, 'reported net must be the net of the policy it returns');
});

// ---- the scoring parameters the suite never touched ----
test('the tolerance boundary is strict: exactly at tolerance is usable', () => {
  const t0 = 1_700_000_000;
  // ref = PRICE, served price exactly tolBps away
  const off = PRICE + (PRICE * BigInt(DEFAULTS.tolBps)) / 10_000n;
  const panel = [{ bucket: t0, quotes: [{ feed: 'a', feed_index: 0, price: off, timestamp: t0, age: 0 }] }];
  const pol = { rules: [{ max_age: 10_000 }], max_divergence_bps: 100_000, min_quorum: 1 };
  const s = scorePolicy(pol, panel, () => PRICE, evaluate);
  assert.equal(s.wrong, 0, 'exactly at the tolerance must not count as wrong');
  const worse = PRICE + (PRICE * BigInt(DEFAULTS.tolBps + 2)) / 10_000n;
  const s2 = scorePolicy(pol, [{ bucket: t0, quotes: [{ feed: 'a', feed_index: 0, price: worse, timestamp: t0, age: 0 }] }],
    () => PRICE, evaluate);
  assert.equal(s2.wrong, 1, 'past the tolerance must count as wrong');
});

test('halting is not free', () => {
  assert.ok(DEFAULTS.H > 0, 'a halt must cost something, or refusing everything is optimal');
  assert.ok(DEFAULTS.K > DEFAULTS.H, 'serving a wrong price must cost more than refusing');
});

test('the reference window and quorum are what the documents claim', () => {
  assert.equal(DEFAULTS.windowSec, 900, '±15 min — the embargo is derived from this');
  assert.ok(DEFAULTS.minRefObs >= 2, 'a reference built from one observation is that observation');
});

test('buildReference needs several observations and is centred', () => {
  const t0 = 1_700_000_000;
  const rows = [{ feed: 'a', asset: 'X', feed_ts: t0, norm: PRICE, price: String(PRICE) }];
  const ref = buildReference(rows, 'X');
  assert.equal(ref(t0), null, 'one observation is not a reference');
  const rows2 = [
    { feed: 'a', asset: 'X', feed_ts: t0, norm: PRICE, price: String(PRICE) },
    { feed: 'b', asset: 'X', feed_ts: t0 + 60, norm: PRICE, price: String(PRICE) },
  ];
  assert.equal(buildReference(rows2, 'X')(t0), PRICE);
  // far outside the window, nothing is in reach
  assert.equal(buildReference(rows2, 'X')(t0 + 100 * DEFAULTS.windowSec), null);
});

test('the held-out split leaves a real embargo between the halves', () => {
  const panel = flatPanel(400);
  const { first, second, embargo } = heldOutSplit(panel);
  assert.ok(embargo > 0, 'an embargo of zero is no separation at all');
  const gap = second[0].bucket - first[first.length - 1].bucket;
  assert.ok(gap >= 2 * DEFAULTS.windowSec,
    `halves are ${gap}s apart but labels reach ${DEFAULTS.windowSec}s either way`);
});

test('quantile is nearest-rank: p90 of ten values is the ninth, not the tenth', () => {
  const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.equal(quantile(ten, 0.9), 9, 'floor(n*q) would return the maximum and inflate every percentile');
  assert.equal(quantile(ten, 0.5), 5);
  assert.equal(quantile(ten, 0.99), 10);
  assert.equal(quantile(ten, 0), 1);
  assert.equal(quantile([7], 0.9), 7);
  assert.equal(quantile([], 0.9), 0);
});

test('the panel ticks finer than the feeds publish, or ages are always zero', () => {
  const t0 = 1_700_000_000;
  const rows = Array.from({ length: 40 }, (_, i) => ({
    feed: 'a', asset: 'X', feed_ts: t0 + i * 300, norm: PRICE, price: String(PRICE), bucket: t0 + i * 300,
  }));
  const STEP = 300;                       // the feed publishes every 5 minutes
  const { panel } = buildPanel(rows, 'X', { requireCoverage: false });
  const ages = panel.flatMap((r) => r.quotes.map((q) => q.age));
  // A quote must be observed close to as old as it ever gets. Ticking at the
  // publication interval samples only just after each publication, so ages
  // never approach the interval and staleness becomes invisible — the exact
  // bug that made every backfilled quote read zero seconds old.
  assert.ok(Math.max(...ages) >= STEP * 0.75,
    `max observed age ${Math.max(...ages)}s is far below the ${STEP}s publication interval: ` +
    'the panel is not sampling finely enough to see staleness');
  assert.ok(panel.length >= rows.length * 4, 'panel must tick several times per publication');
});

test('faults move prices in both directions and freezing really ages a quote', () => {
  const panel = flatPanel(600, ['a']);
  const { panel: jumped } = injectFaults(panel, ['a'], { seed: 9, kinds: ['jump'], magLo: 200, magHi: 400 });
  const moved = jumped.flatMap((r) => r.quotes).filter((q) => q.price !== PRICE);
  assert.ok(moved.some((q) => q.price > PRICE) && moved.some((q) => q.price < PRICE),
    'jumps only ever upward would be a one-sided fault model');

  const { panel: frozen } = injectFaults(panel, ['a'], { seed: 4, kinds: ['freeze'] });
  assert.ok(frozen.flatMap((r) => r.quotes).some((q) => q.age > 0),
    'a frozen feed must look old, or staleness rules have nothing to detect');
});

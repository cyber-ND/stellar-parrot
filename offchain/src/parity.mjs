// Does the JS mirror agree with the contract that is actually deployed?
//
// Every score this project reports comes from policy.mjs. If it disagrees with
// the chain, the numbers describe software nobody is running. Vectors are sent
// to the live contract by free simulation and compared verdict for verdict.
//
// The policy is READ FROM THE CHAIN, not declared here, so this cannot pass by
// testing the mirror against itself.

import { nativeToScVal } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import { makeServer, simulate } from './feeds.mjs';
import { evaluate } from './policy.mjs';

// Read the deployed id from disk rather than defaulting to a literal. A
// hardcoded fallback kept passing 16/16 against a contract that had been
// replaced two deployments earlier, so the parity proof was about a dead
// address. The id is written by deploy and is the one thing here that must
// not be allowed to go stale quietly.
const CONTRACT = process.env.PARROT_CONTRACT
  ?? readFileSync(new URL('../../.contract-id', import.meta.url), 'utf8').trim();
const NETWORK = 'testnet';

const quoteType = {
  feed_index: ['symbol', 'u32'],
  price: ['symbol', 'i128'],
  timestamp: ['symbol', 'u64'],
};

function quotesToScVal(quotes) {
  return nativeToScVal(
    quotes.map((q) => ({ feed_index: q.feed_index, price: q.price, timestamp: q.timestamp })),
    { type: quoteType },
  );
}

const NOW = 1_800_000_000;
const P = 11_076_363_868_028n;

/**
 * Edge cases first: boundaries are where a mirror drifts.
 *
 * The freshness boundary is derived from the policy that is actually deployed.
 * It used to be hardcoded at 300 s, which was the hand-typed `max_age` of the
 * very first deployment. Every promotion since moved the real boundary — it is
 * 3480 s now — so the two vectors named for it sat deep inside the fresh
 * region and tested nothing. A mirror broken at the freshness edge would have
 * passed them.
 */
/**
 * Two quotes whose measured spread is EXACTLY `target` basis points, under the
 * contract's own integer arithmetic rather than an algebraic approximation.
 *
 * These used to be three hardcoded prices crafted for a 100 bps band. The
 * deployed band moved and they stopped sitting on the boundary — the suite's
 * own self-check is what noticed, which is the first time one of these checks
 * has caught a staleness rather than being told about it.
 */
function pairAtSpread(target) {
  const lo = 1_000_000_000_000n;
  const spreadOf = (hi) => {
    const med = (lo + hi) / 2n;
    return Number(((hi - lo) * 10000n) / med);
  };
  // Binary search for the smallest hi whose measured spread reaches target.
  // Stepping by 1 does not work: at this magnitude one unit of hi moves the
  // spread by about 1e-8 bps, so a linear scan would need ~10^8 iterations to
  // cross a single basis point. The first version of this function tried that
  // and gave up at 520 when asked for 521.
  let loB = lo, hiB = lo * 2n;
  while (loB < hiB) {
    const mid = (loB + hiB) / 2n;
    if (spreadOf(mid) >= target) hiB = mid; else loB = mid + 1n;
  }
  if (spreadOf(loB) !== target) {
    console.error(`cannot build a vector at exactly ${target} bps (got ${spreadOf(loB)})`);
    process.exit(1);
  }
  return [[0, lo, NOW - 60], [1, loB, NOW - 60]];
}

const buildVectors = (onchain) => {
  const age0 = onchain.rules[0].max_age;
  const age1 = onchain.rules[1]?.max_age ?? age0;
  return [
  { name: 'three agreeing, all fresh',       quotes: [[0, P, NOW - 60], [1, P + 7_000_000_000n, NOW - 60], [2, P - 16_000_000_000n, NOW - 30]] },
  { name: `exactly at max_age (${age0}s)`,   quotes: [[0, P, NOW - age0], [1, P, NOW - age1]] },
  { name: `one second past (${age0 + 1}s)`,  quotes: [[0, P, NOW - age0 - 1], [1, P, NOW - age1]] },
  { name: 'each feed at its own boundary',   quotes: [[0, P, NOW - age0], [1, P, NOW - age1]] },
  { name: 'feed 1 past its own, feed 0 not', quotes: [[0, P, NOW - age0], [1, P, NOW - age1 - 1]] },
  { name: 'below quorum',                    quotes: [[0, P, NOW - 60]] },
  { name: 'zero price excluded',             quotes: [[0, 0n, NOW - 60], [1, P, NOW - 60]] },
  { name: 'negative price excluded',         quotes: [[0, -P, NOW - 60], [1, P, NOW - 60]] },
  { name: 'future timestamp excluded',       quotes: [[0, P, NOW + 60], [1, P, NOW - 60]] },
  { name: 'unknown feed index',              quotes: [[9, P, NOW - 60], [0, P, NOW - 60], [1, P, NOW - 60]] },
  // These two matter: the previous pair produced spread_bps 99 and 101 and
  // never 100, so flipping `>` to `>=` on either side passed 15/15.
  { name: `spread EXACTLY the band (${onchain.max_divergence_bps})`, quotes: pairAtSpread(onchain.max_divergence_bps) },
  { name: 'spread one bp over the band',     quotes: pairAtSpread(onchain.max_divergence_bps + 1) },
  { name: 'spread one bp under the band',    quotes: pairAtSpread(onchain.max_divergence_bps - 1) },
  // and a real median comparison, not one the spread rule rejects first
  { name: 'even count, median rounds down',  quotes: [[0, 10_000n, NOW - 60], [1, 10_001n, NOW - 60]] },
  { name: 'wild outlier, three feeds',       quotes: [[0, P, NOW - 60], [1, P, NOW - 60], [2, P * 9n, NOW - 60]] },
  // The hole an outside reviewer found: one feed repeating itself used to
  // satisfy the quorum AND show a spread of zero. These three fail against any
  // build without per-feed deduplication, which is the point of having them.
  { name: 'same feed twice, quorum bypass',  quotes: [[0, P, NOW - 60], [0, P, NOW - 60]] },
  { name: 'duplicate must not shrink spread',quotes: [[0, 10_000n, NOW - 60], [0, 10_000n, NOW - 60], [1, 10_200n, NOW - 60]] },
  { name: 'first fresh quote per feed wins', quotes: [[0, P, NOW - 60], [0, P * 9n, NOW - 120], [1, P, NOW - 60]] },
  { name: 'empty',                           quotes: [] },
  { name: 'all stale',                       quotes: [[0, P, NOW - 5000], [1, P, NOW - 5000]] },
  { name: 'tiny prices',                     quotes: [[0, 1n, NOW - 60], [1, 1n, NOW - 60]] },
  ];
};

const server = makeServer(NETWORK);

// The policy under test is whatever is live on chain.
const cur = await simulate(server, NETWORK, CONTRACT, 'current');
if (cur.error) { console.error('cannot read policy from chain:', cur.error); process.exit(1); }
const onchain = {
  rules: cur.value.rules.map((r) => ({ max_age: Number(r.max_age) })),
  max_divergence_bps: Number(cur.value.max_divergence_bps),
  min_quorum: Number(cur.value.min_quorum),
  max_jump_bps: Number(cur.value.max_jump_bps),
};
const VECTORS = buildVectors(onchain);
console.log(`policy v${cur.value.version} read from ${CONTRACT}`);
console.log(`  rules=${onchain.rules.map((r) => r.max_age + 's').join(' ')}  divergence=${onchain.max_divergence_bps}bps  quorum=${onchain.min_quorum}  jump=${onchain.max_jump_bps}bps\n`);

let pass = 0, fail = 0;
for (const v of VECTORS) {
  const quotes = v.quotes.map(([feed_index, price, timestamp]) => ({ feed_index, price, timestamp }));
  const chain = await simulate(server, NETWORK, CONTRACT, 'evaluate', [
    quotesToScVal(quotes), nativeToScVal(NOW, { type: 'u64' }),
  ]);
  if (chain.error) { console.log(`✗ ${v.name}: chain error ${chain.error}`); fail++; continue; }

  const mine = evaluate(onchain, quotes, NOW);
  const theirs = {
    accepted: chain.value.accepted,
    price: BigInt(chain.value.price),
    reason: chain.value.reason,
    used: Number(chain.value.used),
    spread_bps: Number(chain.value.spread_bps),
  };

  const same = mine.accepted === theirs.accepted && mine.price === theirs.price &&
    mine.reason === theirs.reason && mine.used === theirs.used &&
    mine.spread_bps === theirs.spread_bps;

  if (same) { pass++; console.log(`✓ ${v.name.padEnd(34)} ${theirs.reason} used=${theirs.used} spread=${theirs.spread_bps}`); }
  else {
    fail++;
    console.log(`✗ ${v.name}`);
    console.log(`    chain:  ${JSON.stringify(theirs, (k, x) => typeof x === 'bigint' ? x.toString() : x)}`);
    console.log(`    mirror: ${JSON.stringify(mine, (k, x) => typeof x === 'bigint' ? x.toString() : x)}`);
  }
}
// ---- the jump guard: stateful, so it needs its own vectors ---------------
// `evaluate` is history-free. `evaluate_since` takes the previous accepted
// reading explicitly, which is the only way to vector-test a rule that
// depends on what the guard did last time.
const B = onchain.max_jump_bps;
const REF = 10_000_000_000_000n;
const atBps = (bps) => REF + (REF * BigInt(Math.round(bps))) / 10000n;
const HORIZON = Math.max(...onchain.rules.map((r) => r.max_age));

const JUMP_VECTORS = [
  { name: `exactly at the jump bound (${B})`, price: atBps(B),     last: REF, lastTs: NOW - 60 },
  { name: 'one bp over the jump bound',       price: atBps(B + 1), last: REF, lastTs: NOW - 60 },
  { name: 'one bp under the jump bound',      price: atBps(B - 1), last: REF, lastTs: NOW - 60 },
  { name: 'a collapse, not a spike',          price: REF / 100n,   last: REF, lastTs: NOW - 60 },
  { name: 'no history, nothing to compare',   price: REF * 100n,   last: 0n,  lastTs: 0 },
  { name: `reference exactly at the horizon`, price: REF * 100n,   last: REF, lastTs: NOW - HORIZON },
  { name: 'reference one second past it',     price: REF * 100n,   last: REF, lastTs: NOW - HORIZON - 1 },
];

for (const v of JUMP_VECTORS) {
  const quotes = [
    { feed_index: 0, price: v.price, timestamp: NOW - 60 },
    { feed_index: 1, price: v.price, timestamp: NOW - 60 },
  ];
  const chain = await simulate(server, NETWORK, CONTRACT, 'evaluate_since', [
    quotesToScVal(quotes),
    nativeToScVal(NOW, { type: 'u64' }),
    nativeToScVal(v.last, { type: 'i128' }),
    nativeToScVal(v.lastTs, { type: 'u64' }),
  ]);
  if (chain.error) { console.log(`✗ ${v.name}: chain error ${chain.error}`); fail++; continue; }

  const last = v.last > 0n ? { price: v.last, timestamp: v.lastTs } : null;
  const mine = evaluate(onchain, quotes, NOW, last);
  const theirs = {
    accepted: chain.value.accepted,
    price: BigInt(chain.value.price),
    reason: chain.value.reason,
    used: Number(chain.value.used),
    spread_bps: Number(chain.value.spread_bps),
  };
  const same = mine.accepted === theirs.accepted && mine.price === theirs.price &&
    mine.reason === theirs.reason && mine.used === theirs.used &&
    mine.spread_bps === theirs.spread_bps;
  if (same) { pass++; console.log(`✓ ${v.name.padEnd(34)} ${theirs.reason} used=${theirs.used}`); }
  else {
    fail++;
    console.log(`✗ ${v.name}`);
    console.log(`    chain:  ${JSON.stringify(theirs, (k, x) => typeof x === 'bigint' ? x.toString() : x)}`);
    console.log(`    mirror: ${JSON.stringify(mine, (k, x) => typeof x === 'bigint' ? x.toString() : x)}`);
  }
}

console.log(`\n${pass} agree, ${fail} differ`);

// A parity suite that passes a deliberately broken mirror proves nothing.
// Flip the band comparison and demand that the vectors notice.
const brokenEvaluate = (pol, quotes, now) => {
  const v = evaluate(pol, quotes, now);
  if (v.reason === 'spread' && v.spread_bps === pol.max_divergence_bps) {
    return { ...v, accepted: true, reason: 'ok' };
  }
  if (v.accepted && v.spread_bps === pol.max_divergence_bps) {
    return { ...v, accepted: false, price: 0n, reason: 'spread' };
  }
  return v;
};
// And the same for the jump boundary: a mirror off by one there must be seen.
const brokenJump = (pol, quotes, now, last) => {
  const v = evaluate(pol, quotes, now, last);
  if (v.reason === 'jump') return { ...v, accepted: true, price: 0n, reason: 'ok' };
  return v;
};
let jumpCaught = 0;
for (const v of JUMP_VECTORS) {
  const quotes = [
    { feed_index: 0, price: v.price, timestamp: NOW - 60 },
    { feed_index: 1, price: v.price, timestamp: NOW - 60 },
  ];
  const last = v.last > 0n ? { price: v.last, timestamp: v.lastTs } : null;
  const good = evaluate(onchain, quotes, NOW, last);
  const bad = brokenJump(onchain, quotes, NOW, last);
  if (JSON.stringify(good, (k, x) => typeof x === 'bigint' ? x.toString() : x)
      !== JSON.stringify(bad, (k, x) => typeof x === 'bigint' ? x.toString() : x)) jumpCaught++;
}
console.log(`self-check: the jump vectors DO catch a guard that stops guarding (${jumpCaught} vector(s) differ)`);
if (jumpCaught === 0) { console.error('JUMP VECTORS ARE DECORATION'); process.exit(1); }

let caught = 0;
for (const v of VECTORS) {
  const quotes = v.quotes.map(([feed_index, price, timestamp]) => ({ feed_index, price, timestamp }));
  const good = evaluate(onchain, quotes, NOW);
  const bad = brokenEvaluate(onchain, quotes, NOW);
  if (JSON.stringify(good, (k, x) => typeof x === 'bigint' ? x.toString() : x)
      !== JSON.stringify(bad, (k, x) => typeof x === 'bigint' ? x.toString() : x)) caught++;
}
console.log(caught
  ? `self-check: the vectors DO catch an off-by-one at the band (${caught} vector(s) differ)`
  : 'self-check: FAILED — the vectors cannot catch a band off-by-one, they are decoration');

process.exit(fail || !caught ? 1 : 0);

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

/** Edge cases first: boundaries are where a mirror drifts. */
const VECTORS = [
  { name: 'three agreeing, all fresh',       quotes: [[0, P, NOW - 60], [1, P + 7_000_000_000n, NOW - 60], [2, P - 16_000_000_000n, NOW - 30]] },
  { name: 'exactly at max_age',              quotes: [[0, P, NOW - 300], [1, P, NOW - 300]] },
  { name: 'one second past max_age',         quotes: [[0, P, NOW - 301], [1, P, NOW - 300]] },
  { name: 'below quorum',                    quotes: [[0, P, NOW - 60]] },
  { name: 'zero price excluded',             quotes: [[0, 0n, NOW - 60], [1, P, NOW - 60]] },
  { name: 'negative price excluded',         quotes: [[0, -P, NOW - 60], [1, P, NOW - 60]] },
  { name: 'future timestamp excluded',       quotes: [[0, P, NOW + 60], [1, P, NOW - 60]] },
  { name: 'unknown feed index',              quotes: [[9, P, NOW - 60], [0, P, NOW - 60], [1, P, NOW - 60]] },
  // These two matter: the previous pair produced spread_bps 99 and 101 and
  // never 100, so flipping `>` to `>=` on either side passed 15/15.
  { name: 'spread EXACTLY the band (100)',   quotes: [[0, 10_000n, NOW - 60], [1, 10_101n, NOW - 60]] },
  { name: 'spread one bp over the band',     quotes: [[0, 10_000n, NOW - 60], [1, 10_103n, NOW - 60]] },
  { name: 'spread one bp under the band',    quotes: [[0, 10_000n, NOW - 60], [1, 10_100n, NOW - 60]] },
  // and a real median comparison, not one the spread rule rejects first
  { name: 'even count, median rounds down',  quotes: [[0, 10_000n, NOW - 60], [1, 10_001n, NOW - 60]] },
  { name: 'wild outlier, three feeds',       quotes: [[0, P, NOW - 60], [1, P, NOW - 60], [2, P * 9n, NOW - 60]] },
  { name: 'empty',                           quotes: [] },
  { name: 'all stale',                       quotes: [[0, P, NOW - 5000], [1, P, NOW - 5000]] },
  { name: 'tiny prices',                     quotes: [[0, 1n, NOW - 60], [1, 1n, NOW - 60]] },
];

const server = makeServer(NETWORK);

// The policy under test is whatever is live on chain.
const cur = await simulate(server, NETWORK, CONTRACT, 'current');
if (cur.error) { console.error('cannot read policy from chain:', cur.error); process.exit(1); }
const onchain = {
  rules: cur.value.rules.map((r) => ({ max_age: Number(r.max_age) })),
  max_divergence_bps: Number(cur.value.max_divergence_bps),
  min_quorum: Number(cur.value.min_quorum),
};
console.log(`policy v${cur.value.version} read from ${CONTRACT}`);
console.log(`  rules=${onchain.rules.map((r) => r.max_age + 's').join(' ')}  divergence=${onchain.max_divergence_bps}bps  quorum=${onchain.min_quorum}\n`);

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

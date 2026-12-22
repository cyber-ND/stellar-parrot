// Does the JS mirror agree with the contract that is actually deployed?
//
// Every score this project reports comes from policy.mjs. If it disagrees with
// the chain, the numbers describe software nobody is running. Vectors are sent
// to the live contract by free simulation and compared verdict for verdict.
//
// The policy is READ FROM THE CHAIN, not declared here, so this cannot pass by
// testing the mirror against itself.

import { nativeToScVal } from '@stellar/stellar-sdk';
import { makeServer, simulate } from './feeds.mjs';
import { evaluate } from './policy.mjs';

const CONTRACT = process.env.PARROT_CONTRACT
  ?? 'CAGKPFYPPZDWTQKCMVSV2GKPBEG3YAQCNMHTXOYHGNYHQVB63ECE3RF5';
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
  { name: 'even count, median rounds down',  quotes: [[0, 100n, NOW - 60], [1, 103n, NOW - 60]] },
  { name: 'spread exactly at the band',      quotes: [[0, 10_000n, NOW - 60], [1, 10_100n, NOW - 60]] },
  { name: 'spread one bp over the band',     quotes: [[0, 10_000n, NOW - 60], [1, 10_102n, NOW - 60]] },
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
process.exit(fail ? 1 : 0);

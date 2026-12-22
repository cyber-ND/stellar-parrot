/**
 * Grades every oracle quote against an INDEPENDENT spot price.
 *
 * The scoring harness builds its reference from the same feeds it judges, so
 * "no feed was ever materially wrong" was agreement, not accuracy. This grades
 * against Coinbase XLM-USD, which is not an input to any oracle here.
 *
 *   node src/independent.mjs XLM   (first, to fetch)
 *   node src/accuracy.mjs XLM
 */
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { loadRows, defaultSource, coverage, isCovered } from './dataset.mjs';
import { NORM_DECIMALS } from './feeds.mjs';

const ASSET = process.argv[2] ?? 'XLM';
const REF = new URL(`../../data/independent-${ASSET}.jsonl`, import.meta.url);
if (!existsSync(REF)) { console.error(`run: node src/independent.mjs ${ASSET}`); process.exit(1); }

const spot = new Map();      // minute -> coinbase close
const kraken = new Map();
for (const line of readFileSync(REF, 'utf8').trim().split('\n')) {
  const r = JSON.parse(line);
  if (r.coinbase !== undefined) spot.set(r.t, r.coinbase);
  if (r.kraken !== undefined) kraken.set(r.t, r.kraken);
}

const { rows } = loadRows(defaultSource());
const cov = coverage(rows);
const SCALE = 10 ** NORM_DECIMALS;

const q = (a, p) => a.length ? a[Math.max(0, Math.ceil(a.length * p) - 1)] : null;
const SERIES = [];
const dist = (name, errs, extra = '') => {
  errs.sort((x, y) => x - y);
  const over = errs.filter((e) => e > 50).length;
  SERIES.push({ name, n: errs.length, median: +q(errs, .5).toFixed(1), p90: +q(errs, .9).toFixed(1),
                p99: +q(errs, .99).toFixed(1), max: +errs[errs.length - 1].toFixed(1), over50: over,
                floor: extra.includes('floor') });
  console.log(`  ${name.padEnd(26)} n=${String(errs.length).padStart(5)}  ` +
    `median ${String(q(errs, .5)?.toFixed(1)).padStart(6)}  p90 ${String(q(errs, .9)?.toFixed(1)).padStart(6)}  ` +
    `p99 ${String(q(errs, .99)?.toFixed(1)).padStart(6)}  max ${String(errs[errs.length - 1]?.toFixed(1)).padStart(7)}  ` +
    `>50bps: ${over} (${(100 * over / errs.length).toFixed(2)}%)${extra}`);
};

console.log(`${ASSET} graded against Coinbase ${ASSET}-USD spot — an independent source, in bps\n`);

// the floor: two real exchanges against each other
const floor = [];
for (const [t, c] of spot) if (kraken.has(t)) floor.push(Math.abs(c - kraken.get(t)) / ((c + kraken.get(t)) / 2) * 10000);
dist('coinbase vs kraken', floor, '   <- the noise floor');
console.log('');

const byFeed = {};
let skippedNoRef = 0;
for (const r of rows) {
  if (r.asset !== ASSET) continue;
  const ts = Number(r.feed_ts);
  if (!isCovered(cov, ts)) continue;
  const minute = Math.floor(ts / 60) * 60;
  const ref = spot.get(minute) ?? spot.get(minute - 60) ?? spot.get(minute + 60);
  if (ref === undefined) { skippedNoRef++; continue; }
  // `price` is raw at the feed's OWN decimals (redstone is 8, Reflector 14).
  // `norm` is the value already scaled to NORM_DECIMALS. Reading `price` here
  // made every redstone quote read as 100% wrong — a decimals bug wearing the
  // costume of a broken oracle.
  const price = Number(BigInt(r.norm)) / SCALE;
  if (!(price > 0)) continue;
  (byFeed[r.feed] ??= []).push(Math.abs(price - ref) / ref * 10000);
}
for (const [feed, errs] of Object.entries(byFeed)) dist(feed, errs);

const all = Object.values(byFeed).flat();
console.log('');
dist('ALL oracle quotes', all);
if (skippedNoRef) console.log(`\n  (${skippedNoRef} quotes had no spot minute within ±60s and were skipped)`);

const worst = Math.max(...all);
console.log(`\nWorst single oracle quote against independent spot: ${worst.toFixed(1)} bps`);
console.log(`Tolerance used throughout this project: 50 bps`);
console.log(worst > 50
  ? `=> At least one quote WAS materially wrong by an independent measure.`
  : `=> No quote was materially wrong, and this time that is a measurement, not a tautology.`);

writeFileSync(new URL('../../docs/accuracy.json', import.meta.url),
  JSON.stringify({ asset: ASSET, source: 'Coinbase ' + ASSET + '-USD spot', series: SERIES,
                   worst: +worst.toFixed(1), tolerance: 50 }, null, 2) + '\n');

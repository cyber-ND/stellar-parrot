/**
 * Fetches an INDEPENDENT spot reference for the observation window.
 *
 * Why this file exists. Until now the reference price was the median of the
 * same oracle feeds being judged, in a centred window. That makes "no feed was
 * ever materially wrong" close to arithmetically forced: with two correlated
 * Reflector feeds, a quote only reads as wrong if they disagree by more than
 * twice the tolerance, and the divergence table already says they never did.
 * It measured agreement, not accuracy. Two separate audits named this the
 * limitation most likely to invalidate the whole result.
 *
 * Coinbase and Kraken spot are not inputs to any oracle here, so grading
 * against them is a real test rather than a restatement.
 *
 *   node src/independent.mjs XLM      -> data/independent-XLM.jsonl
 */
import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { loadRows, defaultSource } from './dataset.mjs';

const ASSET = process.argv[2] ?? 'XLM';
const OUT = new URL(`../../data/independent-${ASSET}.jsonl`, import.meta.url);

const SOURCES = {
  coinbase: {
    // granularity 60s, max 300 candles per request, true USD pair
    url: (a, from, to) => `https://api.exchange.coinbase.com/products/${a}-USD/candles` +
      `?granularity=60&start=${new Date(from * 1000).toISOString()}&end=${new Date(to * 1000).toISOString()}`,
    span: 300 * 60,
    parse: (j) => j.map((c) => ({ t: c[0], close: c[4] })),   // [time, low, high, open, close, vol]
  },
  kraken: {
    url: (a, from) => `https://api.kraken.com/0/public/OHLC?pair=${a}USD&interval=1&since=${from}`,
    span: 700 * 60,
    parse: (j) => {
      const key = Object.keys(j.result).find((k) => k !== 'last');
      return j.result[key].map((c) => ({ t: Number(c[0]), close: Number(c[4]) }));
    },
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchRange(name, asset, from, to) {
  const src = SOURCES[name];
  const out = new Map();
  for (let start = from; start < to; start += src.span) {
    const end = Math.min(start + src.span, to);
    const url = src.url(asset, start, end);
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'oracle-guard-research' } });
      if (!res.ok) { console.log(`  ${name}: HTTP ${res.status} for ${new Date(start * 1000).toISOString()}`); await sleep(1200); continue; }
      for (const row of src.parse(await res.json())) {
        if (row.t >= from && row.t <= to && Number.isFinite(row.close)) out.set(row.t, row.close);
      }
    } catch (e) {
      console.log(`  ${name}: ${e.message}`);
    }
    await sleep(350);                                  // stay well inside public limits
  }
  return out;
}

const { rows } = loadRows(defaultSource());
const ts = rows.filter((r) => r.asset === ASSET).map((r) => r.feed_ts).filter(Boolean);
const from = Math.min(...ts) - 300, to = Math.max(...ts) + 300;
console.log(`${ASSET}: ${new Date(from * 1000).toISOString()} -> ${new Date(to * 1000).toISOString()} (${((to - from) / 3600).toFixed(1)}h)`);

const got = {};
for (const name of Object.keys(SOURCES)) {
  console.log(`fetching ${name}…`);
  got[name] = await fetchRange(name, ASSET, from, to);
  console.log(`  ${name}: ${got[name].size} minute closes`);
}

// Merge into one line per minute, keeping each source separate so their
// disagreement is visible rather than averaged away.
const minutes = [...new Set(Object.values(got).flatMap((m) => [...m.keys()]))].sort((a, b) => a - b);
const lines = minutes.map((t) => JSON.stringify({
  t, ...Object.fromEntries(Object.entries(got).filter(([, m]) => m.has(t)).map(([k, m]) => [k, m.get(t)])),
}));
writeFileSync(OUT, lines.join('\n') + '\n');
console.log(`\nwrote ${lines.length} rows -> data/independent-${ASSET}.jsonl`);

// How much do the two independent sources disagree with each other? That is
// the floor on how precisely anything can be graded against them.
const both = minutes.filter((t) => got.coinbase?.has(t) && got.kraken?.has(t));
if (both.length) {
  const d = both.map((t) => {
    const a = got.coinbase.get(t), b = got.kraken.get(t);
    return Math.abs(a - b) / ((a + b) / 2) * 10000;
  }).sort((x, y) => x - y);
  const q = (p) => d[Math.max(0, Math.ceil(d.length * p) - 1)].toFixed(1);
  console.log(`coinbase vs kraken on ${both.length} shared minutes: median ${q(.5)}bps p90 ${q(.9)} p99 ${q(.99)} max ${d[d.length-1].toFixed(1)}`);
}

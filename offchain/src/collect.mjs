// Collector: builds the observation record the learner reads.
//
//   backfill  walk Reflector's ~22h retention window, one row per 5-min bucket
//   poll      append live quotes from every feed, including the push feeds
//             that keep no history
//
// Rows are append-only JSONL. Nothing here interprets a price; interpretation
// belongs to the learner, so the raw record stays auditable.

import { appendFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FEEDS, SAC, makeServer, simulate, lastPrice, priceAt, NO_DATA,
  assetSymbol, assetAddress, normalise, NORM_DECIMALS,
} from './feeds.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = join(HERE, '..', '..', 'data');
const FILE = join(DATA, 'observations.jsonl');

/** Assets we want, and how each feed names them. */
const WANTED = ['XLM', 'BTC', 'ETH', 'USDC', 'EURC'];

function assetRef(feed, symbol) {
  // Reflector's CEX and FX feeds key by ticker; DEX and push feeds key by the
  // Stellar Asset Contract address.
  if (feed.kind === 'cex' || feed.kind === 'fx') return assetSymbol(symbol);
  const sac = SAC[symbol];
  return sac ? assetAddress(sac) : null;
}

function write(rows) {
  if (!existsSync(DATA)) mkdirSync(DATA, { recursive: true });
  appendFileSync(FILE, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

function row(feed, symbol, quote, observedAt) {
  return {
    feed: feed.id,
    asset: symbol,
    price: quote.price,                                   // as the feed gave it
    norm: normalise(quote.price, feed.decimals).toString(), // at NORM_DECIMALS
    decimals: feed.decimals,
    feed_ts: quote.timestamp,     // when the feed says the price is from
    observed_at: observedAt,      // when we read it
  };
}

/** Which assets this feed actually serves, asked of the feed itself. */
async function servedBy(server, network, feed) {
  const a = await simulate(server, network, feed.contract, 'assets');
  if (a.error) return [];
  const out = [];
  for (const sym of WANTED) {
    const ref = assetRef(feed, sym);
    if (!ref) continue;
    // An asset can be advertised and still return nothing — DOT, MATIC, ATOM
    // and DAI do exactly that on reflector-cex. Probe before committing to it.
    const probe = await lastPrice(server, network, feed, ref);
    if (probe.price) out.push({ sym, ref });
  }
  return out;
}

/** Keys of rows already on disk, so a re-run resumes instead of refetching. */
function alreadyHave() {
  const have = new Set();
  if (!existsSync(FILE)) return have;
  for (const line of readFileSync(FILE, 'utf8').split('\n')) {
    if (!line) continue;
    try {
      const r = JSON.parse(line);
      if (r.bucket !== undefined) have.add(`${r.feed}|${r.asset}|${r.bucket}`);
    } catch {}
  }
  return have;
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function backfill(network, hours, paceMs = 120) {
  const server = makeServer(network);
  const now = Math.floor(Date.now() / 1000);
  const have = alreadyHave();
  if (have.size) console.log(`resuming: ${have.size} buckets already collected\n`);

  let total = 0, missing = 0, skipped = 0;

  for (const feed of FEEDS[network]) {
    if (!feed.history) {
      console.log(`${feed.id}: no history interface, poll only — skipping backfill`);
      continue;
    }
    const served = await servedBy(server, network, feed);
    console.log(`${feed.id}: serving ${served.map((s) => s.sym).join(', ') || '(none)'}`);

    for (const { sym, ref } of served) {
      const step = feed.resolution;
      const base = Math.floor(now / step) * step;
      const steps = Math.floor((hours * 3600) / step);
      let rows = [], gaps = 0, mine = 0, had = 0, failures = 0, gaveUp = false;

      for (let i = 0; i <= steps; i++) {
        const t = base - i * step;
        if (have.has(`${feed.id}|${sym}|${t}`)) { had++; continue; }

        const q = await priceAt(server, network, feed, ref, t);
        if (q.failed) {
          // Our problem, not the feed's. Never record it as a gap.
          failures++;
          if (failures >= 20) {
            gaveUp = true;
            console.log(`  ${sym}: stopping — ${failures} RPC failures, last: ${q.why}`);
            break;
          }
          await pause(2000);
          continue;
        }
        if (q === NO_DATA) gaps++;
        else {
          rows.push({ ...row(feed, sym, q, now), bucket: t });
          mine++;
          failures = 0;
        }
        // Flush often: a crash should cost seconds of work, not the whole asset.
        if (rows.length >= 50) { write(rows); rows = []; }
        if (paceMs) await pause(paceMs);
      }
      if (rows.length) write(rows);
      total += mine; missing += gaps; skipped += had;
      console.log(`  ${sym}: +${mine} new, ${had} already held, ${gaps} empty buckets, ${failures} rpc failures${gaveUp ? ' (STOPPED EARLY)' : ''}`);
    }
  }
  console.log(`\nbackfill done: +${total} new rows, ${skipped} already held, ${missing} empty buckets -> ${FILE}`);
}

async function poll(network, everySeconds, forMinutes) {
  const server = makeServer(network);
  const deadline = Date.now() + forMinutes * 60_000;
  const seen = new Set();

  // Don't re-append a quote we already hold.
  if (existsSync(FILE)) {
    for (const line of readFileSync(FILE, 'utf8').split('\n')) {
      if (!line) continue;
      try { const r = JSON.parse(line); seen.add(`${r.feed}|${r.asset}|${r.feed_ts}`); } catch {}
    }
  }

  const served = new Map();
  for (const feed of FEEDS[network]) served.set(feed.id, await servedBy(server, network, feed));

  while (Date.now() < deadline) {
    const observedAt = Math.floor(Date.now() / 1000);
    const rows = [];
    for (const feed of FEEDS[network]) {
      for (const { sym, ref } of served.get(feed.id) ?? []) {
        const q = await lastPrice(server, network, feed, ref);
        if (!q.price) continue;
        const key = `${feed.id}|${sym}|${q.timestamp}`;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push(row(feed, sym, q, observedAt));
      }
    }
    if (rows.length) {
      write(rows);
      console.log(`${new Date().toISOString()}  +${rows.length} new (${seen.size} held)`);
    }
    await new Promise((r) => setTimeout(r, everySeconds * 1000));
  }
}

const mode = process.argv[2] ?? 'poll';
const network = process.argv[3] ?? 'mainnet';
if (mode === 'backfill') await backfill(network, Number(process.argv[4] ?? 22));
else await poll(network, Number(process.argv[4] ?? 60), Number(process.argv[5] ?? 600));

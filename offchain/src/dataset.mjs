// Turns the raw observation log into what a guard would actually have seen.
//
// At bucket t a live guard calls lastprice() and gets whatever each feed had
// published by then — not a value timestamped t. Panels are built that way, so
// a quote's age is real and staleness is not assumed away.

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FEEDS } from './feeds.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DATA_FILE = join(HERE, '..', '..', 'data', 'observations.jsonl');
/**
 * Published figures are computed from a frozen snapshot, not the live log the
 * collector is still appending to. Otherwise a number cannot be reproduced the
 * day after it is written.
 */
export const SNAPSHOT_FILE = join(HERE, '..', '..', 'data', 'snapshot.jsonl');

/** Snapshot if it exists, live log otherwise. */
export function defaultSource() {
  return existsSync(SNAPSHOT_FILE) ? SNAPSHOT_FILE : DATA_FILE;
}

/**
 * A feed quoting its own base asset is the constant 1.0, not a price.
 * reflector-dex/USDC is 265 buckets of one value. It scores perfectly on every
 * naive health signal and carries no information; it must never reach a learner.
 */
export function isSelfQuote(feedId, asset, network = 'mainnet') {
  const feed = FEEDS[network].find((f) => f.id === feedId);
  return !!feed && feed.base === asset;
}

export function loadRows(file = DATA_FILE) {
  if (!existsSync(file)) throw new Error(`no observations at ${file} — run collect.mjs first`);
  const rows = [];
  const seen = new Set();
  let dropped = 0, dupes = 0;

  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    if (isSelfQuote(r.feed, r.asset)) { dropped++; continue; }
    const key = `${r.feed}|${r.asset}|${r.feed_ts}`;
    if (seen.has(key)) { dupes++; continue; }
    seen.add(key);
    rows.push({ ...r, norm: BigInt(r.norm), feed_ts: Number(r.feed_ts) });
  }
  return { rows, dropped, dupes };
}

/**
 * When were we actually watching?
 *
 * Backfilled rows carry the bucket they were read for, so they cover exactly
 * those buckets. Polled rows cover the span between the first and last poll.
 * Anything outside both is OUR blind spot, not a feed's silence — scoring it
 * would record our downtime as feed staleness, which is the same mistake as
 * counting a failed RPC call as a missing price.
 */
export function coverage(rows, step = 300) {
  let backFrom = Infinity, backTo = -Infinity;
  let pollFrom = Infinity, pollTo = -Infinity;
  for (const r of rows) {
    if (r.bucket !== undefined) {
      const b = Number(r.bucket);
      if (b < backFrom) backFrom = b;
      if (b > backTo) backTo = b;
    } else {
      const t = Number(r.observed_at);
      if (t < pollFrom) pollFrom = t;
      if (t > pollTo) pollTo = t;
    }
  }
  // Spans, not exact buckets: inside the backfilled span a missing bucket is a
  // real feed gap and must be scored. Outside it, we simply were not looking.
  return {
    spans: [
      ...(backTo >= backFrom ? [[backFrom, backTo + step]] : []),
      ...(pollTo >= pollFrom ? [[pollFrom, pollTo]] : []),
    ],
  };
}

export function isCovered(cov, t) {
  for (const [a, b] of cov.spans) if (t >= a && t <= b) return true;
  return false;
}

/**
 * One row per bucket: for each feed, the newest quote published at or before
 * that bucket, with the age the guard would have measured.
 *
 * `horizon` bounds how far back a quote may be carried forward, so a feed that
 * stopped publishing shows up as absent rather than as an ancient quote.
 */
/**
 * `tick` is how often a consumer asks for a price, and it is deliberately NOT
 * the feeds' publication interval.
 *
 * A backfilled row answers "what was stamped at bucket t", so sampling on
 * bucket boundaries makes every quote look zero seconds old. A real lending
 * protocol asks at arbitrary moments and gets whatever was last published, so
 * ticking finer than the feeds publish is what makes age real. Every age below
 * is still derived from a genuine publication timestamp.
 */
export function buildPanel(rows, asset, { step = 300, tick = 60, horizon = 48 * 3600, requireCoverage = true } = {}) {
  const forAsset = rows.filter((r) => r.asset === asset);
  if (!forAsset.length) return { asset, feeds: [], panel: [], blind: 0 };
  const cov = coverage(rows, step);

  const feeds = [...new Set(forAsset.map((r) => r.feed))].sort();
  const byFeed = new Map(feeds.map((f) => [f, []]));
  for (const r of forAsset) byFeed.get(r.feed).push(r);
  for (const list of byFeed.values()) list.sort((a, b) => a.feed_ts - b.feed_ts);

  const times = forAsset.map((r) => r.feed_ts);
  const start = Math.ceil(Math.min(...times) / tick) * tick;
  const end = Math.floor(Math.max(...times) / tick) * tick;

  const cursor = new Map(feeds.map((f) => [f, 0]));
  const latest = new Map();
  const panel = [];
  let blind = 0;

  for (let t = start; t <= end; t += tick) {
    for (const f of feeds) {
      const list = byFeed.get(f);
      let i = cursor.get(f);
      while (i < list.length && list[i].feed_ts <= t) { latest.set(f, list[i]); i++; }
      cursor.set(f, i);
    }
    // Advance the cursors first so state stays correct, then decide whether
    // this bucket is ours to judge.
    if (requireCoverage && !isCovered(cov, t)) { blind++; continue; }

    const quotes = [];
    for (const f of feeds) {
      const q = latest.get(f);
      if (!q) continue;
      const age = t - q.feed_ts;
      if (age > horizon) continue;
      quotes.push({ feed: f, feed_index: feeds.indexOf(f), price: q.norm, timestamp: q.feed_ts, age });
    }
    panel.push({ bucket: t, quotes });
  }
  return { asset, feeds, panel, blind };
}

/** Assets with at least `minFeeds` distinct feeds, which is what makes a guard meaningful. */
export function usableAssets(rows, minFeeds = 2) {
  const seen = new Map();
  for (const r of rows) {
    if (!seen.has(r.asset)) seen.set(r.asset, new Set());
    seen.get(r.asset).add(r.feed);
  }
  return [...seen.entries()]
    .filter(([, f]) => f.size >= minFeeds)
    .map(([asset, f]) => ({ asset, feeds: [...f].sort() }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { rows, dropped, dupes } = loadRows(process.argv[2] ?? defaultSource());
  console.log(`loaded ${rows.length} rows (dropped ${dropped} self-quotes, ${dupes} duplicates)\n`);
  const all = new Map();
  for (const r of rows) {
    const k = `${r.feed}|${r.asset}`;
    all.set(k, (all.get(k) ?? 0) + 1);
  }
  for (const [k, n] of [...all].sort()) console.log(`  ${k.padEnd(26)} ${n}`);
  console.log('\nusable for a guard (2+ feeds):');
  for (const { asset, feeds } of usableAssets(rows)) {
    const { panel, blind } = buildPanel(rows, asset);
    const full = panel.filter((p) => p.quotes.length >= 2).length;
    console.log(`  ${asset.padEnd(6)} feeds=${feeds.join(',').padEnd(28)} buckets=${panel.length}  with 2+ quotes=${full}  blind buckets skipped=${blind}`);
  }
}

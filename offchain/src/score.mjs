import { existsSync, readFileSync } from 'node:fs';
import { NORM_DECIMALS } from './feeds.mjs';
// What the guard is for, written as a number.
//
// A lending protocol consumes one price per tick. Three things can happen:
//
//   usable  a price within tolerance of what the market was actually doing
//   wrong   a price materially off — the expensive case, bad liquidations
//   halt    no price at all — the market stops; costly, but not ruinous
//
// net per 1,000 ticks = (usable − K·wrong − H·halt) · 1000 / ticks
//
// K and H are the trade-off, stated rather than buried: admitting one wrong
// price is assumed K times worse than one halt. Both are dials, and every
// published figure says which values produced it.

export const DEFAULTS = {
  tolBps: 50,   // beyond this, a served price is materially wrong
  K: 20,        // cost of serving a wrong price
  H: 1,         // cost of serving nothing
  windowSec: 900, // half-width of the centred reference window
  minRefObs: 2,   // publications needed before we claim to know the truth
};

/**
 * What the market was actually doing at time t.
 *
 * Built from quotes a feed genuinely PUBLISHED near t — never from a value
 * carried forward. A stale quote must not help define the truth it is about to
 * be judged against.
 *
 * This window looks forward as well as back. That is legitimate for a label and
 * illegitimate for a feature: the guard never sees it. `leakage.mjs` tests that
 * separation by trying to break it — see its header for what it can catch and
 * what it cannot.
 *
 * KNOWN LIMIT, stated here because it bounds every figure this file produces:
 * the reference is the median of the feeds being graded. Where two feeds share
 * an operator and track each other closely, a bias common to both is invisible
 * to this scorer. "No feed was materially wrong" means "no feed disagreed
 * materially with the others", which is a weaker statement.
 */
/**
 * An INDEPENDENT reference, built from exchange spot that no oracle here feeds.
 * Returns null if the file has not been fetched, so callers can fall back and
 * say which label they used rather than silently switching.
 *
 * Grading against this is the difference between measuring accuracy and
 * measuring agreement. Run `node src/independent.mjs XLM` first.
 */
export function buildIndependentReference(asset) {
  const file = new URL(`../../data/independent-${asset}.jsonl`, import.meta.url);
  if (!existsSync(file)) return null;
  const spot = new Map();
  for (const line of readFileSync(file, 'utf8').trim().split('\n')) {
    const r = JSON.parse(line);
    if (r.coinbase !== undefined) spot.set(r.t, r.coinbase);
  }
  if (!spot.size) return null;
  const SCALE = 10n ** BigInt(NORM_DECIMALS);
  return function referenceAt(t) {
    const m = Math.floor(t / 60) * 60;
    // the quote's own minute, else the minute either side; nothing further,
    // because a wider reach would start hiding staleness in the label
    const v = spot.get(m) ?? spot.get(m - 60) ?? spot.get(m + 60);
    if (v === undefined) return null;
    return BigInt(Math.round(v * Number(SCALE)));
  };
}

/**
 * THE held-out split. Exported so the pipeline and the leakage proof use the
 * same code: the proof used to recompute its own embargo and verify an
 * arithmetic identity, so setting the pipeline's embargo to zero left every
 * checker green while the report printed "embargo 0 ticks".
 */
export function heldOutSplit(panel, opts = {}) {
  const { windowSec } = { ...DEFAULTS, ...opts };
  const tickSec = panel.length > 1 ? panel[1].bucket - panel[0].bucket : 60;
  const embargo = Math.ceil(windowSec / tickSec);
  const half = Math.floor(panel.length / 2);
  return {
    embargo, tickSec,
    first: panel.slice(0, Math.max(1, half - embargo)),
    second: panel.slice(half + embargo),
  };
}

/**
 * The history a prequential refit may learn from, given the chunk starting at
 * `start`. The reference is a CENTRED window, so it reaches both forward and
 * back: separating two adjacent spans costs TWO embargoes, not one.
 *
 * The committed code used one. At every refit the fit window's labels reached
 * 840 s into the chunk being scored — 14 ticks of shared evidence — in the
 * path RESULTS.md calls "the honest simulation of deployment". leakage.mjs
 * could not see it because it only ever read heldOutSplit.
 */
export function prequentialHistory(panel, start, opts = {}) {
  const { windowSec } = { ...DEFAULTS, ...opts };
  const tickSec = panel.length > 1 ? panel[1].bucket - panel[0].bucket : 60;
  const embargo = 2 * Math.ceil(windowSec / tickSec);
  return panel.slice(0, Math.max(1, start - embargo));
}

export function buildReference(rows, asset, opts = {}) {
  const { windowSec, minRefObs } = { ...DEFAULTS, ...opts };
  const pubs = rows
    .filter((r) => r.asset === asset)
    .map((r) => ({ t: r.feed_ts, v: r.norm }))
    .sort((a, b) => a.t - b.t);

  return function referenceAt(t) {
    const lo = t - windowSec, hi = t + windowSec;
    const vals = [];
    for (const p of pubs) {
      if (p.t < lo) continue;
      if (p.t > hi) break;
      vals.push(p.v);
    }
    if (vals.length < minRefObs) return null;
    vals.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const n = vals.length;
    return n % 2 ? vals[(n - 1) / 2] : (vals[n / 2 - 1] + vals[n / 2]) / 2n;
  };
}

export function errBps(price, ref) {
  if (ref === 0n) return Infinity;
  const d = price > ref ? price - ref : ref - price;
  // Round rather than truncate. Truncating made a 49.9 bps error read as 49 and
  // slip under a 50 bps tolerance, biasing every table toward "usable".
  return Number((d * 20000n / ref + 1n) / 2n);
}

/**
 * Score a policy over a panel. `evaluateFn` is injected so the same scorer can
 * run the mirror or anything else that implements the interface.
 */
export function scorePolicy(policy, panel, referenceAt, evaluateFn, opts = {}) {
  const { tolBps, K, H } = { ...DEFAULTS, ...opts };
  let usable = 0, wrong = 0, halt = 0, unscorable = 0;
  const detail = [];

  // The jump guard is stateful: a tick is judged partly by what the guard
  // accepted before it. The contract keeps this in storage; here it has to be
  // carried along the panel, which is why scoring is no longer a plain map.
  // Only ACCEPTED prices update it, exactly as `read` does on chain.
  let last = null;

  for (const row of panel) {
    const ref = referenceAt(row.bucket);
    if (ref === null) { unscorable++; continue; }

    const v = evaluateFn(policy, row.quotes, row.bucket, last);
    if (v.accepted) last = { price: v.price, timestamp: row.bucket };
    if (!v.accepted) {
      halt++;
      detail.push({ bucket: row.bucket, outcome: 'halt', reason: v.reason, used: v.used });
      continue;
    }
    const e = errBps(v.price, ref);
    if (e > tolBps) {
      wrong++;
      detail.push({ bucket: row.bucket, outcome: 'wrong', errBps: e, used: v.used, spread: v.spread_bps });
    } else {
      usable++;
      detail.push({ bucket: row.bucket, outcome: 'usable', errBps: e, used: v.used });
    }
  }

  const ticks = usable + wrong + halt;
  const net = ticks ? Math.round(((usable - K * wrong - H * halt) * 1000) / ticks) : 0;
  return { net, usable, wrong, halt, unscorable, ticks, detail };
}

/** Accept anything that exists: the degenerate policy, and a necessary yardstick. */
export function acceptEverything(nFeeds) {
  return {
    rules: Array.from({ length: nFeeds }, () => ({ max_age: 10 ** 9 })),
    max_divergence_bps: 10 ** 9,
    min_quorum: 1,
    max_jump_bps: 10 ** 9,
  };
}

/** The hand-typed guard this project exists to argue with. Policy v1 on chain. */
export function handTyped(nFeeds) {
  return {
    rules: Array.from({ length: nFeeds }, () => ({ max_age: 300 })),
    max_divergence_bps: 100,
    min_quorum: 2,
    // The hand-typed guard had no jump bound at all, because the person typing
    // it was thinking about staleness and disagreement. That is the baseline
    // and it is left exactly as it was: giving it a free jump guard would hide
    // whatever the fitted one is worth.
    max_jump_bps: 10 ** 9,
  };
}

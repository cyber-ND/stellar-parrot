// A mirror of the on-chain `evaluate`, in BigInt so the arithmetic matches.
//
// Every score this project reports is produced by THIS function. If it drifts
// from the contract, the numbers describe something that was never deployed —
// so `npm run parity` runs shared vectors through both and demands identical
// verdicts.

/** Integer division truncating toward zero, as Rust's i128 `/` does. */
function idiv(a, b) {
  const q = a / b;
  return q;
}

export function median(sortedBig) {
  const n = sortedBig.length;
  if (n % 2 === 1) return sortedBig[(n - 1) / 2];
  const a = sortedBig[n / 2 - 1];
  const b = sortedBig[n / 2];
  return idiv(a + b, 2n);
}

/**
 * @param policy {{rules: {max_age:number}[], max_divergence_bps:number, min_quorum:number}}
 * @param quotes [{feed_index:number, price:bigint, timestamp:number}]
 * @param now    unix seconds
 */
/**
 * `last` is the previous ACCEPTED reading, `{ price, timestamp }`, or null for
 * no history. Mirrors Guard::judge, including the jump guard — which is the
 * only rule here that is stateful, so the caller has to carry the state.
 */
export function evaluate(policy, quotes, now, last = null) {
  const fresh = [];
  const seen = new Set();
  for (const q of quotes) {
    const rule = policy.rules[q.feed_index];
    if (!rule) continue;                       // feed this policy does not know
    if (q.price <= 0n) continue;               // advertised but not served
    if (q.timestamp > now) continue;           // a quote from the future
    if (now - q.timestamp > rule.max_age) continue;
    // One opinion per feed, mirroring the contract. A repeated feed_index used
    // to count twice on both sides, so parity agreed on the wrong answer.
    if (seen.has(q.feed_index)) continue;
    seen.add(q.feed_index);
    fresh.push(q.price);
  }

  const used = fresh.length;
  // belt and braces, matching lib.rs:311 exactly. `used == 0` is unreachable
  // on chain because check_quorum bars min_quorum 0 — but this file claims to
  // mirror the contract, so it mirrors it rather than relying on that.
  if (used === 0 || used < policy.min_quorum) {
    return { accepted: false, price: 0n, reason: 'quorum', used, spread_bps: 0 };
  }

  const sorted = [...fresh].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const lo = sorted[0];
  const hi = sorted[sorted.length - 1];
  const med = median(sorted);

  const spreadBig = idiv((hi - lo) * 10000n, med);
  const spread_bps = spreadBig > BigInt(0xffffffff) ? 0xffffffff : Number(spreadBig);

  if (spread_bps > policy.max_divergence_bps) {
    return { accepted: false, price: 0n, reason: 'spread', used, spread_bps };
  }

  // The jump guard. Everything above compares feeds to each other and is
  // therefore blind when the quorum is 1. This compares the answer to the
  // last answer. Mirrors lib.rs exactly, horizon included.
  if (last && last.price > 0n && now >= last.timestamp) {
    const elapsed = now - last.timestamp;
    const horizon = policy.rules.reduce((m, r) => (r.max_age > m ? r.max_age : m), 0);
    if (elapsed <= horizon) {
      const delta = med > last.price ? med - last.price : last.price - med;
      const moveBig = (delta * 20000n / last.price + 1n) / 2n;
      const move_bps = moveBig > BigInt(0xffffffff) ? 0xffffffff : Number(moveBig);
      if (move_bps > policy.max_jump_bps) {
        return { accepted: false, price: 0n, reason: 'jump', used, spread_bps };
      }
    }
  }

  return { accepted: true, price: med, reason: 'ok', used, spread_bps };
}

/** The margin the contract demands of a candidate. Mirrors Guard::margin_for. */
export const MIN_ABS_MARGIN = 5n;
export const MIN_REL_MARGIN_BPS = 200n;
// The contract's margin cap was removed as unreachable dead code; this mirror
// follows it. net_per_1k is bounded instead, which is what actually stops a
// self-reported score from freezing promotion for ever.
export const MAX_NET_PER_1K = 1000n;

/**
 * Mirrors the contract's ScoreOutOfRange check (lib.rs, `init` and `propose`).
 * This used to be a bare constant with a comment claiming the mirror "follows"
 * the contract — nothing called it, so the mirror declared the bound and did
 * not enforce it. An audit raised the constant to 100000 and the entire suite
 * stayed green.
 */
export function scoreInRange(netPer1k) {
  const n = BigInt(netPer1k);
  return n >= -MAX_NET_PER_1K && n <= MAX_NET_PER_1K;
}

export function marginFor(incumbentNet) {
  const n = BigInt(incumbentNet);
  if (n <= 0n) return MIN_ABS_MARGIN;
  let rel = idiv(n * MIN_REL_MARGIN_BPS, 10000n);
  return rel < MIN_ABS_MARGIN ? MIN_ABS_MARGIN : rel;
}

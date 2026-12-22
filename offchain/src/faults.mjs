// Fault injection — SIMULATION. Nothing produced here is a measurement.
//
// Twenty-one hours of calm mainnet contained no materially wrong price, so the
// cost of admitting one cannot be measured from real data. It can only be
// modelled. Every number derived with faults on is labelled simulated wherever
// it is reported, and never blended into a figure described as measured.
//
// Faults are applied to what the GUARD sees. The reference price is always
// rebuilt from the untouched observations, so the truth stays true.

/** Deterministic RNG, so a run is reproducible from its seed alone. */
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 0x100000000;
  };
}

export const FAULT_KINDS = ['freeze', 'jump', 'dropout'];

/**
 * The fault model, stated plainly because it is an assumption, not an
 * observation:
 *
 *   freeze   a feed stops publishing for 10–60 min while the market moves on.
 *            Its quote is not corrupted — it simply ages, and the real price
 *            path drifts away from it. This is the realistic oracle failure.
 *   jump     a feed misprints by 1–10% for 1–5 ticks. Glitch or manipulation.
 *   dropout  a feed returns nothing at all.
 *
 * Durations and magnitudes are choices. They are listed here so a reader can
 * disagree with them precisely.
 */
export function injectFaults(panel, feeds, { rate = 0.03, seed = 1, kinds = FAULT_KINDS } = {}) {
  const rand = rng(seed);
  const out = panel.map((r) => ({ bucket: r.bucket, quotes: r.quotes.map((q) => ({ ...q })) }));
  const episodes = [];

  let i = 0;
  while (i < out.length) {
    if (rand() > rate) { i++; continue; }

    const kind = kinds[Math.floor(rand() * kinds.length)];
    const feedIdx = Math.floor(rand() * feeds.length);
    const feed = feeds[feedIdx];

    if (kind === 'freeze') {
      const ticks = 10 + Math.floor(rand() * 50);          // 10–60 min at 60s ticks
      const start = out[i].quotes.find((q) => q.feed === feed);
      if (start) {
        const frozenPrice = start.price, frozenTs = start.timestamp;
        for (let j = i; j < Math.min(i + ticks, out.length); j++) {
          const q = out[j].quotes.find((x) => x.feed === feed);
          if (q) { q.price = frozenPrice; q.timestamp = frozenTs; q.age = out[j].bucket - frozenTs; }
        }
        episodes.push({ kind, feed, from: out[i].bucket, ticks });
      }
      i += ticks;
    } else if (kind === 'jump') {
      const ticks = 1 + Math.floor(rand() * 5);
      const mag = 100 + Math.floor(rand() * 900);           // 1%–10%, in bps
      const up = rand() < 0.5;
      for (let j = i; j < Math.min(i + ticks, out.length); j++) {
        const q = out[j].quotes.find((x) => x.feed === feed);
        if (q) {
          const delta = (q.price * BigInt(mag)) / 10000n;
          q.price = up ? q.price + delta : q.price - delta;
        }
      }
      episodes.push({ kind, feed, from: out[i].bucket, ticks, mag });
      i += ticks;
    } else {
      const ticks = 5 + Math.floor(rand() * 30);
      for (let j = i; j < Math.min(i + ticks, out.length); j++) {
        out[j].quotes = out[j].quotes.filter((x) => x.feed !== feed);
      }
      episodes.push({ kind, feed, from: out[i].bucket, ticks });
      i += ticks;
    }
  }
  return { panel: out, episodes };
}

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
    s ^= s >>> 17;              // logical, not arithmetic: a signed >> here
    s ^= s << 5; s >>>= 0;      // sign-extends and shortens the period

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
export function injectFaults(panel, feeds, {
  rate = 0.03,
  seed = 1,
  kinds = FAULT_KINDS,
  /**
   * Jump magnitude bounds, in bps. These were hardcoded at 100–1000, and 100
   * is exactly the divergence band the policies carry — so every injected jump
   * was guaranteed to sit at or above the detection threshold, and the
   * simulation could not help but vindicate the guard. They are arguments now
   * so the result can be tested against the assumption instead of resting on
   * it. See RESULTS.md for the sensitivity sweep.
   */
  magLo = 100,
  magHi = 1000,
  freezeLo = 10, freezeHi = 60,
} = {}) {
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
      const ticks = freezeLo + Math.floor(rand() * (freezeHi - freezeLo));
      const start = out[i].quotes.find((q) => q.feed === feed);
      if (start) {
        const frozenPrice = start.price, frozenTs = start.timestamp;
        let touched = 0;
        for (let j = i; j < Math.min(i + ticks, out.length); j++) {
          const q = out[j].quotes.find((x) => x.feed === feed);
          if (q) { q.price = frozenPrice; q.timestamp = frozenTs; q.age = out[j].bucket - frozenTs; touched++; }
        }
        if (touched) episodes.push({ kind, feed, from: out[i].bucket, ticks, touched });
      }
      i += ticks;
    } else if (kind === 'jump') {
      const ticks = 1 + Math.floor(rand() * 5);
      const mag = magLo + Math.floor(rand() * Math.max(1, magHi - magLo));
      const up = rand() < 0.5;
      let touched = 0;
      for (let j = i; j < Math.min(i + ticks, out.length); j++) {
        const q = out[j].quotes.find((x) => x.feed === feed);
        if (q) {
          const delta = (q.price * BigInt(mag)) / 10000n;
          q.price = up ? q.price + delta : q.price - delta;
          touched++;
        }
      }
      // Only count an episode that changed something. A feed absent from these
      // ticks absorbs the episode silently, and counting it overstates how
      // much fault the run actually contained.
      if (touched) episodes.push({ kind, feed, from: out[i].bucket, ticks, mag, touched });
      i += ticks;
    } else {
      const ticks = 5 + Math.floor(rand() * 30);
      let touched = 0;
      for (let j = i; j < Math.min(i + ticks, out.length); j++) {
        const before = out[j].quotes.length;
        out[j].quotes = out[j].quotes.filter((x) => x.feed !== feed);
        if (out[j].quotes.length !== before) touched++;
      }
      if (touched) episodes.push({ kind, feed, from: out[i].bucket, ticks, touched });
      i += ticks;
    }
  }
  return { panel: out, episodes };
}

// The learner.
//
// Derives a policy from observed behaviour instead of accepting typed-in
// constants. Candidate thresholds come from each feed's own measured
// publication cadence and the measured divergence between feeds, so the search
// space is set by the data rather than by taste.

import { evaluate } from './policy.mjs';
import { scorePolicy, DEFAULTS } from './score.mjs';

function quantile(sorted, q) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * q)))];
}

/**
 * What each feed actually does: how long its quotes go without being replaced,
 * and how far it sits from the other feeds.
 *
 * Measured only on the fitting window. Nothing here may see the scoring window.
 */
export function measure(panel, feeds) {
  const ages = feeds.map(() => []);
  const present = feeds.map(() => 0);
  const spreads = [];

  for (const row of panel) {
    for (const q of row.quotes) {
      ages[q.feed_index].push(q.age);
      present[q.feed_index]++;
    }
    const ps = row.quotes.map((q) => q.price).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (ps.length >= 2) {
      const med = ps.length % 2 ? ps[(ps.length - 1) / 2] : (ps[ps.length / 2 - 1] + ps[ps.length / 2]) / 2n;
      if (med > 0n) spreads.push(Number(((ps[ps.length - 1] - ps[0]) * 10000n) / med));
    }
  }

  const n = panel.length || 1;
  return {
    feeds: feeds.map((f, i) => {
      const a = ages[i].sort((x, y) => x - y);
      return {
        feed: f,
        availability: present[i] / n,
        ageP50: quantile(a, 0.5), ageP90: quantile(a, 0.9),
        ageP99: quantile(a, 0.99), ageMax: a.length ? a[a.length - 1] : 0,
      };
    }),
    spreads: spreads.sort((x, y) => x - y),
    spreadP50: quantile(spreads.sort((x, y) => x - y), 0.5),
    spreadP99: quantile(spreads.sort((x, y) => x - y), 0.99),
    spreadMax: spreads.length ? spreads[spreads.length - 1] : 0,
  };
}

/** Candidate thresholds, drawn from the measurement rather than from a hunch. */
function candidates(stats) {
  const perFeed = stats.feeds.map((f) => {
    const base = [f.ageP90, f.ageP99, f.ageMax];
    const set = new Set();
    for (const b of base) for (const mult of [1, 1.5, 2, 3]) set.add(Math.max(60, Math.round(b * mult)));
    set.add(300); set.add(600); set.add(900); set.add(3600); // include the usual hand-typed ones
    return [...set].sort((a, b) => a - b);
  });

  const div = new Set([stats.spreadP99, stats.spreadMax]);
  for (const m of [1, 1.25, 1.5, 2, 3, 5]) div.add(Math.max(1, Math.round(stats.spreadP99 * m)));
  for (const d of [10, 25, 50, 100, 200, 500]) div.add(d);

  return { perFeed, div: [...div].sort((a, b) => a - b) };
}

/**
 * Coordinate ascent from the hand-typed policy. Small, deterministic, and easy
 * to audit — the point is that the thresholds are derived, not that the search
 * is clever.
 */
export function fit(panel, feeds, referenceAt, opts = {}) {
  const stats = measure(panel, feeds);
  const cand = candidates(stats);
  const scoreOf = (p) => scorePolicy(p, panel, referenceAt, evaluate, opts).net;

  let best = {
    rules: feeds.map(() => ({ max_age: 300 })),
    max_divergence_bps: 100,
    min_quorum: Math.min(2, feeds.length),
  };
  let bestNet = scoreOf(best);
  const trail = [{ step: 'start (hand-typed)', net: bestNet }];

  let improved = true, pass = 0;
  while (improved && pass < 6) {
    improved = false; pass++;

    for (let i = 0; i < feeds.length; i++) {
      for (const age of cand.perFeed[i]) {
        const p = { ...best, rules: best.rules.map((r, j) => (j === i ? { max_age: age } : r)) };
        const net = scoreOf(p);
        if (net > bestNet) { best = p; bestNet = net; improved = true; trail.push({ step: `${feeds[i]} max_age=${age}s`, net }); }
      }
    }
    for (const d of cand.div) {
      const p = { ...best, max_divergence_bps: d };
      const net = scoreOf(p);
      if (net > bestNet) { best = p; bestNet = net; improved = true; trail.push({ step: `divergence=${d}bps`, net }); }
    }
    for (let qm = 1; qm <= feeds.length; qm++) {
      const p = { ...best, min_quorum: qm };
      const net = scoreOf(p);
      if (net > bestNet) { best = p; bestNet = net; improved = true; trail.push({ step: `quorum=${qm}`, net }); }
    }
  }
  return { policy: best, net: bestNet, stats, trail, passes: pass };
}

// The learner.
//
// Derives a policy from observed behaviour instead of accepting typed-in
// constants. Candidate thresholds come from each feed's own measured
// publication cadence and the measured divergence between feeds, so the search
// space is set by the data rather than by taste.

import { evaluate } from './policy.mjs';
import { scorePolicy, DEFAULTS } from './score.mjs';

/**
 * Nearest-rank percentile. `floor(n*q)` returned the maximum for p90 of ten
 * samples, which inflated every published age percentile and the candidate
 * thresholds derived from them.
 */
/**
 * Where coordinate ascent starts: the hand-typed guess this project argues
 * with. Exported so a test can pin it — silently reseeding the fitter with its
 * own published answer was invisible to the whole suite until the fourth audit.
 */
export function seedPolicy(feeds) {
  return {
    rules: feeds.map(() => ({ max_age: 300 })),
    max_divergence_bps: 100,
    min_quorum: Math.min(2, feeds.length),
    // Disabled at the start, because the hand-typed guard this fitter argues
    // with had no jump bound at all. Any bound it ends up with has to be
    // earned against that, not inherited from the seed.
    max_jump_bps: 10 ** 9,
  };
}

export function quantile(sorted, q) {
  if (!sorted.length) return 0;
  const rank = Math.max(1, Math.ceil(sorted.length * q));
  return sorted[Math.min(sorted.length, rank) - 1];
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

  // How far the price moves from one tick to the next. The divergence band is
  // measured across feeds; this is measured along time, and it is what sets
  // the candidate grid for the jump guard.
  const moves = [];
  let prevMed = null;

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
    if (ps.length >= 1) {
      const med = ps.length % 2 ? ps[(ps.length - 1) / 2] : (ps[ps.length / 2 - 1] + ps[ps.length / 2]) / 2n;
      if (med > 0n) {
        if (prevMed !== null && prevMed > 0n) {
          const d = med > prevMed ? med - prevMed : prevMed - med;
          moves.push(Number((d * 20000n / prevMed + 1n) / 2n));
        }
        prevMed = med;
      }
    }
  }
  moves.sort((x, y) => x - y);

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
    moves,
    moveP50: quantile(moves, 0.5),
    moveP99: quantile(moves, 0.99),
    moveMax: moves.length ? moves[moves.length - 1] : 0,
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

  // Jump candidates come from what the price was measured doing between
  // ticks, the same way the staleness candidates come from measured cadence.
  // 10^9 is in the grid so "no bound at all" is a candidate the fitter can
  // choose on merit — if a jump guard earns nothing here, it must be able to
  // say so rather than being forced to pick a number.
  const jump = new Set([10 ** 9]);
  for (const m of [1, 1.5, 2, 3, 5, 10]) {
    jump.add(Math.max(1, Math.round(Math.max(stats.moveP99, 1) * m)));
  }
  for (const j of [25, 50, 100, 200, 500, 1000]) jump.add(j);
  if (stats.moveMax > 0) jump.add(stats.moveMax);

  return { perFeed, div: [...div].sort((a, b) => a - b), jump: [...jump].sort((a, b) => a - b) };
}

/**
 * Coordinate ascent, with two rules that exist because of a review finding.
 *
 * 1. TIES GO TO THE CENTRE OF THE PLATEAU. Strict improvement alone means a
 *    parameter the data cannot constrain keeps whatever it started from. This
 *    fitter started at the hand-typed 100 bps band and reported 100 bps as
 *    "learned", when bands of 50, 100 and 200 score identically — 14 halts,
 *    0 wrong, net 955 apiece. The objective is flat there. Reporting the
 *    initialisation as a result describes the procedure, not the evidence.
 *
 *    Taking the tightest tied value instead is no better: on a single-feed
 *    asset the spread is always zero, so every band ties and "tightest" picks
 *    0 bps — vacuous on that data and dangerous the moment a second feed
 *    appears. The median of the tied set is the one choice that commits to
 *    neither edge of a plateau whose edges carry no information.
 *
 * 2. THE FLAT RANGE IS REPORTED. `identified` records, per parameter, every
 *    candidate value that ties for best. A single number where the range is
 *    wide is a claim the data does not support, and the caller is told so.
 */
export function fit(panel, feeds, referenceAt, opts = {}) {
  const stats = measure(panel, feeds);
  const cand = candidates(stats);
  const scoreOf = (p) => scorePolicy(p, panel, referenceAt, evaluate, opts).net;

  let best = seedPolicy(feeds);
  let bestNet = scoreOf(best);
  const trail = [{ step: 'start (hand-typed)', net: bestNet }];
  const identified = {};

  /**
   * Try every candidate for one parameter. Take the best net; among values
   * that tie, take the median of the tied set. Returns the full tying set so
   * the caller can see whether the choice was forced by evidence or merely
   * permitted by it.
   */
  function sweep(name, values, apply, floor = null) {
    let topNet = -Infinity;
    const scored = [];
    for (const v of values) {
      const net = scoreOf(apply(best, v));
      scored.push({ v, net });
      if (net > topNet) topNet = net;
    }
    const tied = scored.filter((x) => x.net === topNet).map((x) => x.v).sort((a, b) => a - b);

    // TIE-BREAK: the median of the tied set. `floor` is accepted and recorded
    // but deliberately NOT used to choose — see below.
    //
    // This rule is not free, and measuring how unfree was the main thing the
    // jump guard taught. On the two-feed testnet panel every band from 100 to
    // 520 bps ties at 971 in-sample. The median picks 520, which effectively
    // disables the band, and scores 739 out of sample where 100 scores 940.
    // **201 points of held-out score, decided by an arbitrary pick among
    // values the objective could not separate.** The plateaus this project
    // reports as NOT IDENTIFIED are not a harmless caveat; they are where the
    // result is actually being decided.
    //
    // The obvious repair — among ties, take the tightest value still at least
    // as loose as what the data was measured doing — was tried and is kept
    // here as `floor` so the attempt is on the record. It does not work, for a
    // reason worth stating: the floor is a percentile of the FITTING window,
    // and that window contains the injected faults. p99 of a contaminated
    // sample is the contamination. It gives a divergence floor of 416 bps and
    // scores 758, so it is no better and arrives by worse reasoning.
    //
    // Three further tweaks suggested themselves at this point. None was tried.
    // Choosing a tie-break by how it scores on the window used to judge it is
    // fitting to the test set, and the whole argument of this repository is
    // that doing so quietly is how projects like it fool themselves.
    const pick = tied[Math.floor((tied.length - 1) / 2)];
    void floor;

    // The tied set is the plateau's intersection with a 12-point candidate
    // grid, not the plateau. Reporting "9 values tie" when 2,962 consecutive
    // values score the same — and the plateau has no upper edge at all —
    // understates it by two orders of magnitude and flatters the fit. Probe
    // past the grid's top so an unbounded plateau is reported as unbounded.
    const top = tied[tied.length - 1];
    const probes = [top * 2, top * 10, 1e9].filter((v) => Number.isFinite(v) && v > top);
    const unbounded = probes.length > 0 && probes.every((v) => scoreOf(apply(best, v)) === topNet);

    identified[name] = {
      tied, picked: pick, net: topNet,
      flat: tied.length > 1 || unbounded,
      unbounded,
      gridMax: top,
    };

    // This read as "take a strict improvement, or a tie that changes nothing",
    // but `apply` never returns `.changed`, so `undefined !== false` was always
    // true and the condition was simply `topNet >= bestNet`. The fitter DOES
    // accept ties and move to the tied median. Behaviour kept — it produced
    // every published number — but the code now says so, and RESULTS.md no
    // longer claims this is strict-improvement-only ascent.
    if (topNet >= bestNet) {
      const next = apply(best, pick);
      if (scoreOf(next) >= bestNet) {
        const moved = JSON.stringify(next) !== JSON.stringify(best);
        best = next; bestNet = topNet;
        if (moved) trail.push({ step: `${name}=${pick}`, net: topNet, tiedWith: tied.length - 1 });
        return moved;
      }
    }
    return false;
  }

  let improved = true, pass = 0;
  while (improved && pass < 6) {
    improved = false; pass++;
    for (let i = 0; i < feeds.length; i++) {
      improved = sweep(`${feeds[i]} max_age`, cand.perFeed[i],
        (p, v) => ({ ...p, rules: p.rules.map((r, j) => (j === i ? { max_age: v } : r)) }),
        stats.feeds[i].ageP99) || improved;
    }
    improved = sweep('divergence', cand.div, (p, v) => ({ ...p, max_divergence_bps: v }),
      stats.spreadP99) || improved;
    // Quorum keeps the median rule: for it, larger is STRICTER, so a "floor"
    // drawn from observed behaviour would mean the opposite thing. It has been
    // uniquely identified on every panel measured here anyway.
    improved = sweep('quorum', Array.from({ length: feeds.length }, (_, i) => i + 1),
      (p, v) => ({ ...p, min_quorum: v })) || improved;
    improved = sweep('jump', cand.jump, (p, v) => ({ ...p, max_jump_bps: v }),
      stats.moveP99) || improved;
  }
  return { policy: best, net: bestNet, stats, trail, passes: pass, identified };
}

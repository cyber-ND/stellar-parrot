/**
 * Emits docs/curve.json: the per-chunk prequential trace the front page draws,
 * plus the sensitivity sweep and the identifiability report.
 *
 * The curve is cumulative net per 1,000 ticks as the run proceeds, for the
 * learning policy and for both baselines on exactly the same ticks. A curve
 * without its baselines beside it shows only that a number went up.
 */
import { writeFileSync } from 'node:fs';
import { loadRows, buildPanel, defaultSource } from './dataset.mjs';
import { buildReference, scorePolicy, handTyped, acceptEverything, DEFAULTS, prequentialHistory, heldOutSplit } from './score.mjs';
import { injectFaults } from './faults.mjs';
import { evaluate, marginFor } from './policy.mjs';
import { fit } from './learn.mjs';

const ASSET = 'XLM';
const WARM = 200, CHUNK = 100;

const { rows } = loadRows(defaultSource());
const { panel, feeds } = buildPanel(rows, ASSET);
const refAt = buildReference(rows, ASSET);
const faulted = injectFaults(panel, feeds, { seed: 97 }).panel;

const net = (u, w, h) => {
  const t = u + w + h;
  return t ? Math.round(((u - DEFAULTS.K * w - DEFAULTS.H * h) * 1000) / t) : 0;
};

let live = handTyped(feeds.length);
const acc = { learned: { u: 0, w: 0, h: 0 }, hand: { u: 0, w: 0, h: 0 }, accept: { u: 0, w: 0, h: 0 } };
const points = [], promotions = [];

for (let start = WARM; start < faulted.length; start += CHUNK) {
  const chunk = faulted.slice(start, start + CHUNK);
  if (!chunk.length) break;

  for (const [key, pol] of [['learned', live], ['hand', handTyped(feeds.length)], ['accept', acceptEverything(feeds.length)]]) {
    const s = scorePolicy(pol, chunk, refAt, evaluate);
    acc[key].u += s.usable; acc[key].w += s.wrong; acc[key].h += s.halt;
  }

  points.push({
    tick: start + chunk.length,
    at: chunk[chunk.length - 1].bucket,
    learned: net(acc.learned.u, acc.learned.w, acc.learned.h),
    handTyped: net(acc.hand.u, acc.hand.w, acc.hand.h),
    acceptEverything: net(acc.accept.u, acc.accept.w, acc.accept.h),
    policy: { ages: live.rules.map((r) => r.max_age), div: live.max_divergence_bps, quorum: live.min_quorum },
  });

  const history = prequentialHistory(faulted, start);
  const cand = fit(history, feeds, refAt);
  const liveNet = scorePolicy(live, history, refAt, evaluate).net;
  const needed = liveNet + Number(marginFor(liveNet));
  if (cand.net > 0 && cand.net >= needed) {
    live = cand.policy;
    promotions.push({ tick: start + chunk.length, from: liveNet, to: cand.net, needed });
  }
}

// --- the sensitivity that decides whether the curve means anything ---------
// the pipeline's own split, so leakage.mjs proves THIS, not a copy of it
const { first, second } = heldOutSplit(panel);
const sensitivity = [];
for (const [lo, hi] of [[51, 80], [60, 100], [81, 99], [100, 200], [100, 1000], [300, 1000]]) {
  let wins = 0; const diffs = [];
  for (let k = 1; k <= 20; k++) {
    const f = injectFaults(first, feeds, { seed: k * 7, magLo: lo, magHi: hi }).panel;
    const s = injectFaults(second, feeds, { seed: k * 7 + 3, magLo: lo, magHi: hi }).panel;
    const L = fit(f, feeds, refAt);
    const nl = scorePolicy(L.policy, s, refAt, evaluate).net;
    const na = scorePolicy(acceptEverything(feeds.length), s, refAt, evaluate).net;
    if (nl > na) wins++;
    diffs.push(nl - na);
  }
  diffs.sort((a, b) => a - b);
  sensitivity.push({ lo, hi, wins, of: 20, medianDiff: diffs[10] });
}

const fF = injectFaults(first, feeds, { seed: 11 }).panel;
const learned = fit(fF, feeds, refAt);
const realLearned = fit(first, feeds, refAt);

const out = {
  generated: new Date().toISOString(),
  asset: ASSET,
  feeds,
  note: 'The curve is simulated: faults are injected. On unfaulted mainnet data every policy ties at 1000.',
  points,
  promotions,
  sensitivity,
  identified: learned.identified,
  realData: {
    learned: scorePolicy(realLearned.policy, second, refAt, evaluate).net,
    handTyped: scorePolicy(handTyped(feeds.length), second, refAt, evaluate).net,
    acceptEverything: scorePolicy(acceptEverything(feeds.length), second, refAt, evaluate).net,
  },
};
writeFileSync(new URL('../../docs/curve.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
console.log(`docs/curve.json — ${points.length} points, ${promotions.length} promotions, ${sensitivity.length} sensitivity rows`);
console.log(`real data held out: learned ${out.realData.learned}, hand-typed ${out.realData.handTyped}, accept ${out.realData.acceptEverything}`);

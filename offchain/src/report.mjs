// Every number this project publishes, and the label that belongs to it.
//
//   in-sample     fitted and scored on the same ticks. A ceiling, not a result.
//   held out      fitted on the first half, frozen, scored on the second.
//   prequential   refitted as time passes; each tick judged by the policy that
//                 was live when it arrived. This is what the system did.
//
// Baselines sit beside every figure, including when they win.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { loadRows, buildPanel, usableAssets, defaultSource } from './dataset.mjs';
import { buildReference, scorePolicy, acceptEverything, handTyped, DEFAULTS , heldOutSplit , prequentialHistory } from './score.mjs';
import { injectFaults } from './faults.mjs';
import { evaluate, marginFor } from './policy.mjs';
import { fit } from './learn.mjs';

const FIT_SEED = 11, SCORE_SEED = 97;   // faults fitted on are never the faults scored on

function pol(p) {
  return `ages=[${p.rules.map((r) => r.max_age).join(',')}]s div=${p.max_divergence_bps}bps quorum=${p.min_quorum} jump=${p.max_jump_bps}bps`;
}
function line(label, s) {
  const unscorable = s.unscorable === undefined ? '' : `  unscorable=${s.unscorable}`;
  return `${label.padEnd(26)} net=${String(s.net).padStart(6)}  usable=${String(s.usable).padStart(5)} wrong=${String(s.wrong).padStart(4)} halt=${String(s.halt).padStart(5)}${unscorable}`;
}

/** Which parameters the data actually pins down, and which it merely permits. */
function identifiability(fitted) {
  const out = [];
  for (const [k, v] of Object.entries(fitted.identified ?? {})) {
    out.push(`    ${k.padEnd(26)} picked ${String(v.picked).padStart(5)}` +
      (v.flat ? `  — ${v.unbounded
        ? `the plateau has NO UPPER EDGE: every value above ${v.gridMax} tested scores the same`
        : `but ${v.tied.length} of the tested values tie: [${v.tied.join(', ')}]`}  NOT IDENTIFIED` : '  — uniquely best'));
  }
  return out.join('\n');
}

function concentration(detail) {
  const byReason = {}, admitted = [];
  for (const d of detail) {
    if (d.outcome === 'halt') byReason[d.reason] = (byReason[d.reason] ?? 0) + 1;
    // Every ACCEPTED tick, not only the ones already judged wrong. Taking the
    // max over wrong-only ticks printed 0 whenever nothing was wrong, which
    // reads as "every served price was exact" and is not what was measured.
    if (d.outcome === 'wrong' || d.outcome === 'usable') admitted.push(d.errBps);
  }
  admitted.sort((a, b) => a - b);
  return {
    byReason,
    worstAdmitted: admitted.length ? admitted[admitted.length - 1] : null,
    p99Admitted: admitted.length ? admitted[Math.max(0, Math.ceil(admitted.length * 0.99) - 1)] : null,
  };
}

const SOURCE = process.argv[2] ?? defaultSource();
const raw = readFileSync(SOURCE);
const fingerprint = createHash('sha256').update(raw).digest('hex').slice(0, 16);
const lineCount = raw.toString().split('\n').filter(Boolean).length;

const { rows } = loadRows(SOURCE);
const assets = usableAssets(rows);

console.log('STELLAR PARROT — measurement');
console.log(`dataset: ${SOURCE.split('/').pop()} — ${lineCount} rows, sha256:${fingerprint}`);
console.log('  (snapshot.jsonl is frozen and committed, so these figures reproduce exactly;');
console.log('   pass a path to score a different file, e.g. the live observations log)');
console.log(`tolerance ${DEFAULTS.tolBps}bps · wrong costs ${DEFAULTS.K}× a halt · reference ±${DEFAULTS.windowSec / 60}min`);
console.log(`fault seeds: fit=${FIT_SEED} score=${SCORE_SEED} (different, deliberately)\n`);

for (const { asset } of assets) {
  const { panel, feeds } = buildPanel(rows, asset);
  if (panel.length < 200) { console.log(`${asset}: ${panel.length} ticks, too few to split — skipped\n`); continue; }
  const refAt = buildReference(rows, asset);
  // Embargo. The reference is a CENTRED window, so a tick near the split has a
  // label built partly from the other side. Drop a window's worth of ticks
  // between the halves so no fitted tick shares evidence with a scored one.
  const tickSec = panel.length > 1 ? panel[1].bucket - panel[0].bucket : 60;
  // shared with leakage.mjs, so breaking it here turns that proof red
  const { embargo } = heldOutSplit(panel);
  const half = Math.floor(panel.length / 2);
  const { first, second } = heldOutSplit(panel);

  console.log(`${'='.repeat(78)}\n${asset} — ${panel.length} ticks, feeds: ${feeds.join(', ')}`);
  console.log(`fit ${first.length} ticks · embargo ${embargo * 2} ticks (${(embargo * 2 * tickSec / 60).toFixed(0)}min) · score ${second.length} ticks\n`);

  // ---------- real data only ----------
  console.log('REAL DATA ONLY (measured)');
  const fitReal = fit(first, feeds, refAt);
  console.log(`  learned on first half: ${pol(fitReal.policy)}`);
  console.log(identifiability(fitReal));
  console.log('  ' + line('learned, held out', scorePolicy(fitReal.policy, second, refAt, evaluate)));
  console.log('  ' + line('hand-typed v1, held out', scorePolicy(handTyped(feeds.length), second, refAt, evaluate)));
  console.log('  ' + line('accept everything, held out', scorePolicy(acceptEverything(feeds.length), second, refAt, evaluate)));
  const inSample = scorePolicy(fitReal.policy, first, refAt, evaluate);
  console.log('  ' + line('learned, IN-SAMPLE', inSample) + '   <- a ceiling, not a result');

  // ---------- with simulated faults ----------
  console.log('\nWITH INJECTED FAULTS (simulated, not measured)');
  const fitPanel = injectFaults(first, feeds, { seed: FIT_SEED }).panel;
  const scored = injectFaults(second, feeds, { seed: SCORE_SEED });
  console.log(`  ${scored.episodes.length} fault episodes in the scoring half: ` +
    Object.entries(scored.episodes.reduce((a, e) => ({ ...a, [e.kind]: (a[e.kind] ?? 0) + 1 }), {}))
      .map(([k, v]) => `${k}×${v}`).join(' '));

  const fitFault = fit(fitPanel, feeds, refAt);
  console.log(`  learned on faulted first half: ${pol(fitFault.policy)}`);
  console.log(identifiability(fitFault));
  const sLearned = scorePolicy(fitFault.policy, scored.panel, refAt, evaluate);
  const sHand = scorePolicy(handTyped(feeds.length), scored.panel, refAt, evaluate);
  const sAll = scorePolicy(acceptEverything(feeds.length), scored.panel, refAt, evaluate);
  console.log('  ' + line('learned, held out', sLearned));
  console.log('  ' + line('hand-typed v1, held out', sHand));
  console.log('  ' + line('accept everything, held out', sAll));

  const c = concentration(sLearned.detail);
  console.log(`  concentration: halts by reason ${JSON.stringify(c.byReason)}; ` +
    `error on ACCEPTED prices p99=${c.p99Admitted}bps worst=${c.worstAdmitted}bps`);

  // ---------- prequential ----------
  console.log('\nPREQUENTIAL (what it would have done, faults on, simulated)');
  const CHUNK = 120, WARM = 300;
  let live = handTyped(feeds.length);
  let u = 0, w = 0, h = 0, refits = 0, promotions = 0;
  const faulted = injectFaults(panel, feeds, { seed: SCORE_SEED }).panel;

  for (let start = WARM; start < faulted.length; start += CHUNK) {
    const chunk = faulted.slice(start, start + CHUNK);
    if (!chunk.length) break;
    const s = scorePolicy(live, chunk, refAt, evaluate);   // judged by the policy in force
    u += s.usable; w += s.wrong; h += s.halt;

    // Only the past, minus an embargo: the newest ticks have labels that reach
    // forward into the chunk we are about to score.
    const history = prequentialHistory(faulted, start);
    const cand = fit(history, feeds, refAt);
    refits++;
    // Use the contract's own rule, imported — not a second copy of it. The
    // duplicate here omitted the non-positive branch, so a candidate scoring
    // <= 0 would have been promoted off-chain and refused on chain.
    const liveNet = scorePolicy(live, history, refAt, evaluate).net;
    const needed = liveNet + Number(marginFor(liveNet));
    if (cand.net > 0 && cand.net >= needed) { live = cand.policy; promotions++; }
  }
  const ticks = u + w + h;
  const preqNet = ticks ? Math.round(((u - DEFAULTS.K * w - DEFAULTS.H * h) * 1000) / ticks) : 0;
  console.log(`  ${refits} refits, ${promotions} promotions accepted by the margin rule`);
  console.log('  ' + line('learned, prequential', { net: preqNet, usable: u, wrong: w, halt: h }));
  console.log('  ' + line('hand-typed, same ticks', scorePolicy(handTyped(feeds.length), faulted.slice(WARM), refAt, evaluate)));
  console.log('  ' + line('accept everything, same', scorePolicy(acceptEverything(feeds.length), faulted.slice(WARM), refAt, evaluate)));
  console.log(`  final live policy: ${pol(live)}\n`);
}

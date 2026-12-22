// Is there anything here to learn from? Run before trusting any fitted policy.
import { loadRows, buildPanel, usableAssets, defaultSource } from './dataset.mjs';
import { buildReference, scorePolicy, acceptEverything, handTyped, errBps, DEFAULTS } from './score.mjs';
import { evaluate } from './policy.mjs';

const { rows } = loadRows(process.argv[2] ?? defaultSource());
console.log(`tolerance ${DEFAULTS.tolBps} bps · wrong costs ${DEFAULTS.K}× a halt · reference window ±${DEFAULTS.windowSec / 60} min\n`);

for (const { asset } of usableAssets(rows)) {
  const { panel, feeds } = buildPanel(rows, asset);
  if (panel.length < 20) { console.log(`${asset}: only ${panel.length} covered buckets, skipping\n`); continue; }
  const refAt = buildReference(rows, asset);

  console.log(`=== ${asset} — ${panel.length} covered buckets, feeds: ${feeds.join(', ')}`);

  // How often is a quote, as the guard would see it, materially wrong?
  let seen = 0, off = 0, maxErr = 0;
  const byFeed = {};
  for (const row of panel) {
    const ref = refAt(row.bucket);
    if (ref === null) continue;
    for (const q of row.quotes) {
      seen++;
      const e = errBps(q.price, ref);
      byFeed[q.feed] ??= { n: 0, bad: 0, worst: 0, ages: [] };
      byFeed[q.feed].n++;
      byFeed[q.feed].ages.push(q.age);
      if (e > maxErr) maxErr = e;
      if (e > DEFAULTS.tolBps) { off++; byFeed[q.feed].bad++; }
      if (e > byFeed[q.feed].worst) byFeed[q.feed].worst = e;
    }
  }
  console.log(`  individual quotes: ${seen}, materially wrong: ${off} (${(100 * off / Math.max(seen, 1)).toFixed(2)}%), worst ${maxErr} bps`);
  for (const [f, s] of Object.entries(byFeed)) {
    const ages = s.ages.sort((a, b) => a - b);
    const p = (q) => ages[Math.min(ages.length, Math.max(1, Math.ceil(ages.length * q))) - 1];
    console.log(`    ${f.padEnd(15)} n=${String(s.n).padStart(4)} wrong=${String(s.bad).padStart(3)} worst=${String(s.worst).padStart(5)}bps  age p50=${p(.5)}s p90=${p(.9)}s p99=${p(.99)}s max=${ages[ages.length - 1]}s`);
  }

  for (const [name, pol] of [['accept everything', acceptEverything(feeds.length)], ['hand-typed v1', handTyped(feeds.length)]]) {
    const s = scorePolicy(pol, panel, refAt, evaluate);
    console.log(`  ${name.padEnd(18)} net=${String(s.net).padStart(6)}  usable=${s.usable} wrong=${s.wrong} halt=${s.halt} (unscorable ${s.unscorable})`);
  }
  console.log();
}

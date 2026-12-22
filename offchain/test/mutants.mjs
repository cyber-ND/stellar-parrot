/**
 * Breaks each piece of the pipeline on purpose and demands that units.test.mjs
 * notices. A suite nobody has watched fail is decoration — ten of twenty
 * mutations to the contract once left all seventeen of its tests green.
 *
 *   node test/mutants.mjs
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const MUTANTS = [
  ['src/policy.mjs',  'q.timestamp > now',                    'q.timestamp > now + 1',        'future quotes admitted'],
  ['src/policy.mjs',  'now - q.timestamp > rule.max_age',     'now - q.timestamp >= rule.max_age', 'max_age boundary off by one'],
  ['src/policy.mjs',  'spread_bps > policy.max_divergence_bps', 'spread_bps >= policy.max_divergence_bps', 'band boundary off by one'],
  ['src/policy.mjs',  'if (q.price <= 0n) continue;',          'if (q.price < 0n) continue;',  'zero price admitted'],
  ['src/policy.mjs',  'return MIN_ABS_MARGIN;',               'return 0n;',                   'margin floor removed'],
  ['src/score.mjs',   'K: 20',                                'K: 1',                         'wrong prices made cheap'],
  ['src/dataset.mjs', 'feed.base === asset',                  'false',                        'self-quotes let back in'],
  ['src/dataset.mjs', '.sort();',                             '.sort().reverse();',           'feed index order reversed'],
  ['src/faults.mjs',  'magLo + Math.floor(rand() * Math.max(1, magHi - magLo))', '100 + Math.floor(rand() * 900)', 'jump magnitude hardcoded again'],
  ['src/faults.mjs',  'if (touched) episodes.push({ kind, feed, from: out[i].bucket, ticks, mag, touched });',
                      'episodes.push({ kind, feed, from: out[i].bucket, ticks, mag, touched });', 'no-op episodes counted again'],
];

let caught = 0, missed = [];
for (const [file, from, to, label] of MUTANTS) {
  const original = readFileSync(file, 'utf8');
  if (!original.includes(from)) { missed.push(`${label} — PATTERN NOT FOUND in ${file}`); continue; }
  writeFileSync(file, original.replace(from, to));
  let survived = false;
  try {
    execFileSync('node', ['--test', 'test/units.test.mjs'], { stdio: 'pipe' });
    survived = true;                       // suite passed with broken code
  } catch { /* suite failed: the mutant was caught */ }
  writeFileSync(file, original);
  if (survived) missed.push(label); else { caught++; console.log(`  caught: ${label}`); }
}

console.log(`\n${caught}/${MUTANTS.length} mutants caught`);
if (missed.length) {
  console.log('SURVIVED (the suite cannot see these):');
  for (const m of missed) console.log(`  - ${m}`);
  process.exit(1);
}
console.log('every mutant was caught');

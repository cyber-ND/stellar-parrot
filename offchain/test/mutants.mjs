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

  // --- found surviving by the FOURTH audit. tolBps is the constant that
  // defines "wrong"; setting it to 500 erased the project's headline while
  // this file still printed 21/21. The fitter's start point is the whole
  // "coordinate ascent kept its hand-typed initialisation" narrative.
  ['src/score.mjs',   'tolBps: 50,',                          'tolBps: 500,',                 'tolerance widened until nothing is wrong'],
  ['src/score.mjs',   'tolBps: 50,',                          'tolBps: 5,',                   'tolerance narrowed until everything is'],
  ['src/faults.mjs',  'rate = 0.03,',                         'rate = 0.3,',                  'fault rate changed tenfold'],
  ['src/learn.mjs',   'max_divergence_bps: 100,\n    min_quorum: Math.min(2, feeds.length),',
                      'max_divergence_bps: 99,\n    min_quorum: 1,',                          'fitter seeded with its own answer'],
  ['src/learn.mjs',   'if (topNet >= bestNet) {',             'if (topNet > bestNet) {',      'tie acceptance silently changed'],
  ['src/policy.mjs',  'export const MAX_NET_PER_1K = 1000n;', 'export const MAX_NET_PER_1K = 100000n;', 'mirror score bound loosened'],

  // --- the jump guard, added after an outside reviewer found that nothing
  // --- here looked at price history. Every one of these is a way the guard
  // --- could silently stop guarding.
  ['src/policy.mjs',  'if (move_bps > policy.max_jump_bps) {',  'if (false) {',                 'jump guard disabled entirely'],
  ['src/policy.mjs',  'if (move_bps > policy.max_jump_bps) {',  'if (move_bps >= policy.max_jump_bps) {', 'jump boundary off by one'],
  ['src/policy.mjs',  'const moveBig = (delta * 20000n / last.price + 1n) / 2n;',
                      'const moveBig = delta * 10000n / last.price;',                           'jump move truncated instead of rounded'],
  ['src/policy.mjs',  'if (elapsed <= horizon) {',              'if (true) {',                  'stale reference still enforced'],
  ['src/score.mjs',   'if (v.accepted) last = { price: v.price, timestamp: row.bucket };',
                      'last = { price: v.accepted ? v.price : 1n, timestamp: row.bucket };',    'refused prices move the reference'],
  ['src/learn.mjs',   "for (const j of [25, 50, 100, 200, 500, 1000]) jump.add(j);",
                      "for (const j of [25, 50, 100, 200, 500, 1000]) jump.add(1e9);",          'jump grid collapsed to no-bound'],

  // --- found surviving by the third audit: learn.mjs and the scoring
  // --- parameters had no coverage at all, so all of these passed unnoticed
  ['src/learn.mjs',   'const pick = tied[Math.floor((tied.length - 1) / 2)];',
                      'const pick = tied[0];',                        'tie-break takes the tightest edge'],
  ['src/learn.mjs',   'const pick = tied[Math.floor((tied.length - 1) / 2)];',
                      'const pick = tied[tied.length - 1];',          'tie-break takes the loosest edge'],
  ['src/learn.mjs',   'flat: tied.length > 1 || unbounded,',          'flat: false,',  'identifiability always claims uniquely best'],
  ['src/learn.mjs',   'const unbounded = probes.length > 0 && probes.every((v) => scoreOf(apply(best, v)) === topNet);',
                      'const unbounded = false;',                     'unbounded plateau hidden'],
  ['src/learn.mjs',   'Math.ceil(sorted.length * q)',                 'Math.floor(sorted.length * q)', 'quantile off by one'],
  ['src/score.mjs',   'H: 1,',                                        'H: 0,',         'halting made free'],
  ['src/score.mjs',   'windowSec: 900,',                              'windowSec: 60,', 'reference window shrunk'],
  ['src/score.mjs',   'minRefObs: 2,',                                'minRefObs: 1,',  'one observation treated as truth'],
  ['src/score.mjs',   'const embargo = Math.ceil(windowSec / tickSec);', 'const embargo = 0;', 'held-out embargo removed'],
  ['src/dataset.mjs', 'tick = 60,',                                   'tick = 300,',    'panel can no longer see staleness'],
  ['src/faults.mjs',  'q.age = out[j].bucket - frozenTs;',            'q.age = 0;',     'frozen feed no longer looks old'],
];

let caught = 0, missed = [];
for (const [file, from, to, label] of MUTANTS) {
  const original = readFileSync(file, 'utf8');
  if (!original.includes(from)) { missed.push(`${label} — PATTERN NOT FOUND in ${file}`); continue; }
  writeFileSync(file, original.replace(from, to));
  let survived = false;
  try {
    execFileSync('node', ['--test', 'test/'], { stdio: 'pipe' });
    survived = true;                       // suite passed with broken code
  } catch { /* suite failed: the mutant was caught */ }
  finally { writeFileSync(file, original); }  // never leave the tree mutated
  if (survived) missed.push(label); else { caught++; console.log(`  caught: ${label}`); }
}

console.log(`\n${caught}/${MUTANTS.length} mutants caught`);
if (missed.length) {
  console.log('SURVIVED (the suite cannot see these):');
  for (const m of missed) console.log(`  - ${m}`);
  process.exit(1);
}
console.log('every mutant was caught');

# Results

Every figure below is reproducible: `cd offchain && npm run report` regenerates
[`docs/report-output.txt`](docs/report-output.txt) byte for byte from the
committed snapshot `sha256:56c4e3b63bd3e1a5`.

- **1,831 rows** collected; **1,562 feed these figures.** The other 269 are
  `reflector-dex` quoting USDC, its own base — a constant 1.0, dropped by
  `isSelfQuote`.
- Scoring rule: a served price more than **50 bps** from the reference is
  `wrong` and costs **20×** a `halt`. `net_per_1k` is net score per 1,000 ticks,
  so 1000 is perfect and negative means the guard is worse than useless.
- Held-out: fit on the first half, score on the second, with a **30-minute
  embargo** either side — the reference window is ±15 min, so without the
  embargo the label leaks across the split.
- Prequential: refit as the data arrives, score only what was never seen.

---

## The finding that matters most, and the correction to it

Earlier versions of this document led with *"over 21 hours no feed was ever
materially wrong."* **That was false.** The reference was the median of the same
feeds being graded, so a quote could only read as wrong if the feeds disagreed
with each other — a measure of agreement wearing the label of accuracy. Both
outside audits named it the limitation most likely to invalidate everything.

It is fixed rather than disclosed. `npm run independent` fetches Coinbase
XLM-USD spot, which feeds no oracle here, and `npm run honest` reruns the whole
evaluation under both labels. XLM, held out:

| reference | learned | hand-typed | accept everything | wrong |
|---|---|---|---|---|
| self-referential (feeds' own median) | 1000 | 987 | 1000 | **0** |
| **independent (Coinbase spot)** | **900** | 888 | **900** | **3** |

Three of 632 served prices were materially wrong. The old label scored them
perfect. Per-quote accuracy against independent spot:

| series | n | median | p90 | p99 | max | >50 bps |
|---|---|---|---|---|---|---|
| Coinbase vs Kraken *(noise floor)* | 682 | 2.8 | 7.8 | 17.3 | 21.8 | 0 |
| reflector-cex | 259 | 7.8 | 21.2 | 36.0 | **50.5** | 1 |
| reflector-dex | 256 | 12.0 | 28.6 | 43.6 | 49.8 | 0 |
| redstone | 3 | 6.7 | 11.5 | 11.5 | 11.5 | 0 |

Oracle error runs ~3.5× the spread between two real exchanges. That is a real
measurement of oracle quality, and it is the number this project should have
been reporting from the start.

### The guard still does not help on real data — and now we know why

Learned 900, accept-everything 900. Identical. The three wrong prices are
**common-mode**: both Reflector feeds drift from spot together, never disagree,
and a cross-feed divergence band is structurally incapable of seeing that. The
honest conclusion is that this class of guard addresses feed *disagreement*,
not feed *error*, and on this window the error that actually occurred was the
kind it cannot catch.

Under the independent label the fault result survives: learned **856**,
hand-typed 492, accept-everything **402**.

### What the old label said

**On real mainnet data the guard is unnecessary.** Accepting everything blindly
scores a perfect 1000 under the feeds' own median:

| XLM, real data, held out | net_per_1k | usable | wrong | halt |
|---|---|---|---|---|
| learned | 1000 | 632 | 0 | 0 |
| hand-typed baseline | 987 | 628 | 0 | 4 |
| **accept everything** | **1000** | 632 | 0 | 0 |
| learned, in-sample | 1000 | — | — | — *(a ceiling, not a result)* |

The learned policy ties the dumb baseline and the hand-typed one loses slightly
by halting four times for nothing. Nothing here demonstrates value.

## Where the guard does earn its keep, and what that rests on

With **injected faults** — simulated, not measured — the picture changes:

| XLM, faults on, held out | net_per_1k | usable | wrong | halt |
|---|---|---|---|---|
| **learned** | **956** | 618 | 0 | 14 |
| hand-typed baseline | 525 | 482 | 0 | 150 |
| accept everything | 535 | 618 | **14** | 0 |

10 effective fault episodes (5 jump, 1 dropout, 4 freeze). All 14 of the
learned policy's halts are `spread`. Error on **accepted** prices: p99 25 bps,
worst 27 bps.

Run prequentially — refitting as data arrives, which is the honest simulation
of deployment — learned **980**, accept-everything 789, hand-typed 511, across
9 refits and 1 promotion accepted by the margin rule.

### The sensitivity that decides whether any of this counts

The jump magnitude was hardcoded at 100–1000 bps. The lower bound is exactly
the divergence band being enforced, so **every injected fault was guaranteed
detectable** and the simulation could not produce any other verdict. An outside
audit found this; I verified it before changing anything. Over 20 fresh seeds:

| injected jump | learned beats accept-everything | median margin |
|---|---|---|
| 51–80 bps | **0 / 20** | 0 |
| 60–100 bps | 1 / 20 | 0 |
| **81–99 bps** | **2 / 20** | 0 |
| 100–200 bps | 18 / 20 | +150 |
| 100–1000 bps | 18 / 20 | +150 |
| 300–1000 bps | 18 / 20 | +150 |

Every row is `npm run curve`, written to [`docs/curve.json`](../docs/curve.json).
The 81–99 row used to be quoted here as "trails accept-everything in 6, by up to
49 points" with **no code behind it anywhere in the repo** — an outside audit
could not reproduce it and neither could I. It is now part of the sweep, and the
real figure is that the learner wins **2 of 20** there.

Below ~100 bps the guard cannot win. The reason is
structural: with two feeds the output is their median, so one feed wrong by *m*
shifts the result by *m/2*, and a 50 bps tolerance only sees harm at *m* ≥ 100.
**Taking the median is itself a guard**; the explicit band only adds anything
past that point. The headline simulated result is therefore conditional on
believing oracle faults are large. State that belief and the result follows;
reject it and this project does not help you.

**The published seed IS a lucky draw, and the sentence that used to sit here
said the opposite.** It read: *"The published seed is not cherry-picked: seed 97
gives +150 against a 20-seed median of +271 — a pessimistic draw."* Both figures
are real values from the distribution, attached to the wrong things, and the
conclusion is inverted. Run `npm run seeds`
([`docs/seeds-output.txt`](../docs/seeds-output.txt)):

```
published (fit 11 / score 97) margin = +421
20 draws: 0,0,30,60,60,60,91,91,91,147,150,211,241,271,271,331,361,451,511,511
median = 147 — the published pair ranks 18th of 20
```

So the headline fault margin is drawn from the top decile, not the middle. The
honest statement is that the learner beats accept-everything in 18 of 20 fault
realisations, that the **median** margin is +147, and that the pair this project
published and deployed is better than 17 of them. Treat +421 as the optimistic
end of the range and +147 as the expectation.

This claim had no command beside it for four review rounds, in a document whose
own rule (`AGENTS.md`) is that a claim without a command is not done. It now has
one.

### The headline gap is one integer, not a fitted policy

`npm run decompose` ([`docs/decompose-output.txt`](../docs/decompose-output.txt))
takes the learned policy apart on the same faulted ticks:

| policy | net |
|---|---|
| learned `[600,480,1860]s div=99 q=1` | **956** |
| hand-typed as published `300s/100bps/q=2` | 525 |
| **hand-typed with only `min_quorum` 2→1** | **956** — identical to learned |
| **no staleness at all** (`max_age=10⁹`), hand-typed 100 bps band, q=1 | **956** — identical to learned |
| staleness only, no band | 535 — the same as accept-everything |

Read that table before believing anything else in this document. **The entire
956-vs-525 gap is `min_quorum` going from 2 to 1.** Flip that one integer on the
hand-typed policy and it ties the learner exactly. The three fitted `max_age`
values — the thresholds this project exists to fit — contribute **nothing**:
remove staleness checking altogether and the score is unchanged. And the
hand-typed 100 bps band performs identically to the learned 99 bps.

RESULTS has long said of USDC that "the hand-typed figure is a strawman and
should be read as one… nobody would deploy that." The same is true of the XLM
hand-typed baseline, and that was never said here. It is a quorum-2 policy on an
asset with two feeds, so it halts whenever either is stale. The honest headline
is that **the guard's value on this data is the quorum and the existence of a
band — not the fitted values of anything.**

Found by an outside adversarial audit, not by me, after this table had been
presented as evidence that fitting thresholds works.

## Only the quorum is identified

Every threshold except `min_quorum` sits on a **plateau** — many values score
identically, so the data does not choose between them:

| XLM, faults on | picked | tying values |
|---|---|---|
| redstone `max_age` | 600 s | no upper edge above 3600 |
| reflector-cex `max_age` | 480 s | no upper edge above 3600 |
| reflector-dex `max_age` | 1860 s | no upper edge above 6660 |
| divergence band | 99 bps | **no upper edge** — the plateau starts at 39 and has no top: scanning to 3000 found 2,962 contiguous ties, scanning to 4000 found 3,962, and 10⁹ ties too. The count is the scan's ceiling, not the plateau's. |
| **`max_jump_bps`** | 100 bps | **no upper edge** — including 10⁹, i.e. no bound at all ties |
| **min_quorum** | **1** | **uniquely best** |

The new row says the honest thing about the jump guard **on XLM**: the fitter
picks 100 bps and every larger value, up to having no bound, scores the same.
With three feeds the divergence band already catches what it would catch. On
USDC the same parameter is the only thing that scores at all. One parameter,
opposite verdicts, decided by how many feeds are live — which is the argument
for measuring per asset instead of shipping a constant.

**And see [the plateaus are where the result is actually decided](#the-plateaus-are-where-the-result-is-actually-decided):**
these ties are not a presentation problem. Choosing among them moved the
deployed score by 201 points.

An earlier version of this document reported `divergence = 100 bps` as a
learned result. It was not learned, and the explanation given here for why was
also wrong. It said ascent "accepts strict improvements only, so a parameter the
objective cannot distinguish keeps its initialisation". It does not: the
acceptance test is `topNet >= bestNet`, ties included, so an undistinguished
parameter moves to the **median of the tied set** rather than staying put. The
condition that was supposed to make it strict was dead code — it called a
property `apply()` never returns, so it evaluated true unconditionally. Four
review rounds passed before anyone read it. There is now a test that pins tie
acceptance and a mutant that fails if it changes.

The figures quoted here were stale too. On the current pipeline, bands of 50,
66, 99, 100 and 200 all score **956 net, 14 halts, 0 wrong** — the old text said
955 and said band 50 did *not* tie. Verify with `npm run decompose` and the
report's own identifiability block.

Ties resolve to the **median of the tied set**. Be clear about what that means:
the tied set is the plateau's intersection with a 12-point candidate grid, so it
is the median of the *grid*, not of the plateau — and where the plateau is
unbounded the grid's top is an artifact of the grid. The report now probes past
the grid and prints `NO UPPER EDGE` rather than a tidy count. The honest reading
is that this data does not choose these thresholds at all; it only rules out the
small ones.

## USDC: where the jump guard earns its place

| USDC | learned | hand-typed | accept everything |
|---|---|---|---|
| real data, held out | 1000 | −959 | **1000** |
| **faults on, held out** | **968** | −959 | 667 |
| prequential | 553 | −994 | **691** |

This section used to be headed *"USDC: the baseline wins"*, and until the jump
guard existed it did. With faults the learned policy and accept-everything were
**identical to the point** — 667 apiece, 620 usable, 10 wrong, 0 halts. Now the
learner scores **968** against the same 667, catching all 10 wrong prices with
10 halts, every one of them `reason = jump`. Error on accepted prices fell from
a worst case of 910 bps to **4 bps**.

Why here and not on XLM is the whole argument for the rule
(`npm run decompose:usdc`,
[`docs/decompose-usdc-output.txt`](../docs/decompose-usdc-output.txt)):

| USDC, faults on, held out | net | wrong | halt |
|---|---|---|---|
| learned | **968** | 0 | 10 |
| learned, **jump guard disabled** | 667 | 10 | 0 |
| learned, **divergence band disabled** | 968 | 0 | 10 |
| jump guard alone, nothing else | 968 | 0 | 10 |
| band only (no staleness, q=1) | 667 | 10 | 0 |
| accept everything | 667 | 10 | 0 |

**The divergence band is worth exactly zero on USDC and the jump guard is worth
+301.** On XLM the two swap: either alone gets the full 956 and they are
interchangeable. The reason is structural rather than empirical. A band compares
feeds to each other, and this collector gave USDC one live feed for all but 13
ticks — a single quote has a spread of zero, so the band can never fire, at any
threshold. The jump guard compares the answer to the previous answer, so it
needs no second feed. **It is the only check that works on one source**, which
is also the situation the deployed testnet policy is in: `read` returns
`used: 1`.

**Prequentially the dumb baseline still wins** — 553 against 691, improved from
515 but still losing. The held-out result reverses and the prequential one does
not, and both are reported for the same reason they always were.

The hand-typed figure is a strawman and should be read as one: it applies
`min_quorum = 2` to a one-feed asset, so it halts almost always. Nobody would
deploy that.

## Limits that bound every number above

1. **Fixed, not disclosed: there is now an independent reference** (Coinbase
   XLM-USD), and it changed the headline — see the top of this document. What
   remains: it covers **XLM only**, Kraken's public endpoint spans about 12 h so
   it calibrates the noise floor rather than grading the full window, and every
   **USDC** figure below is still self-referential and inherits the weaker
   claim. Spot is per-minute while feeds publish every 5 minutes, so some
   measured error is publication lag, not inaccuracy; the two are not separated.
2. **XLM is two feeds.** RedStone appears in 13 of 1,294 ticks (1.0%) and in no
   fit window at all. Its `max_age` in any "learned" XLM policy is therefore
   arbitrary: every candidate ties, so the learner assigns the median of its own
   grid to a feed it has never observed. It is reported `NOT IDENTIFIED`, and
   the deployed policy drops RedStone, so nothing on chain depends on it.
3. **Mixed denominations.** `reflector-cex` quotes XLM/USD, `reflector-dex`
   quotes XLM/USDC, medianed without conversion. USDC/USD sat ~6 bps off par
   here, so the divergence is partly a persistent offset, not symmetric noise.
4. **Ticks are oversampled 5×.** 60 s ticks over 300 s publication: ~259
   independent observations per asset in total — about 129 per half, not 632.
5. **Prequential promotions use in-sample scores.** `fit()` returns the best of
   ~60 candidates scored on the window it was fitted to; the margin is the only
   defence against that selection optimism. The *scores* are out-of-sample; the
   *promotion decision* is not. The on-chain brake has the same shape.
6. **A trending market would read as error.** The reference is a 30-minute
   centred median. XLM moved 525 bps across this window with a largest 5-minute
   step of 41 bps; it never bit, but "calm" is doing real work.
7. **21 hours, one regime.** Reflector retains about 22 h of history, so this is
   what was reachable without paying for data.

## On chain

Contract `CBGOWMXPF6QKOKS3KT4R5VMU2CLMKBDABQDSS52LJPIOLV43U2Q3Y4AE`, testnet.
The deployed policy covers exactly the two feeds its score was measured on —
benchmarking one configuration and deploying another is how a result stops
meaning anything.

Every `net_per_1k` below is from the **fault-injected** evaluation, because on
unfaulted data every policy ties at 1000. The transactions are real; the scores
inside them are simulated, and the contract cannot verify either.

| step | outcome |
|---|---|
| `init` v1, hand-typed baseline | `net_per_1k = 313` |
| `propose` the learned policy | `{"needed":319,"offered":739,"promoted":true}` → **v2** |
| `read` the live feeds, for real | `{"accepted":true,"price":"11445656003077","used":1}`, and the price is **stored** |
| `last_seen(XLM)` afterwards | `{"price":"11445656003077","timestamp":1798031828}` |
| `propose` a candidate scoring 750 | `refused`, `refusals() = 1`, incumbent still v2 |
| `propose` with `min_quorum = 0` | `Error(Contract, #5)` |
| `propose` with `net_per_1k = i128::MAX` | `Error(Contract, #6)` |
| `propose` with `max_jump_bps = 0` | `Error(Contract, #7)` |

The deployed policy is the pipeline's current output: `npm run publish` prints
`reflector-cex=3480s reflector-dex=1860s div=520bps quorum=1 jump=84bps`, net
739, and those are the numbers on chain.

**739, where the previous deployment scored 940.** The jump guard did not cause
that; the tie-break did, and the next section is about it.

That last one was a real defect: `min_quorum = 0` was installable and then
trapped `evaluate` on an empty vector — a permanent denial of service reachable
by one bad init or one promoted policy. Found by audit, fixed, and reproduced
as a test.

### The plateaus are where the result is actually decided

Adding the jump guard moved the deployed score from 940 to 739 without the
guard itself costing anything. Four policies on the two-feed testnet panel:

| policy | fit window | held out | wrong | halt |
|---|---|---|---|---|
| what the fitter now picks, `div=520 jump=84` | 971 | **739** | 1 | 72 |
| what it picked before, `div=100` no jump | 971 | **940** | 0 | 19 |
| `div=100` **and** `jump=84` | 971 | 940 | 0 | 19 |
| `jump=84` only | 971 | 739 | 1 | 72 |

**All four tie at 971 on the window the fitter is allowed to see**, and they
range over 201 points on the window it is not. The sixth parameter did not
break the fit; it moved coordinate ascent to a different member of an in-sample
tie, and the tie-break — median of the tied set — chose one that sets the band
to 520 bps, which on this data is the same as switching the band off.

This document has reported those plateaus as `NOT IDENTIFIED` since the third
audit and framed them as a caution about over-reading a single number. That was
too gentle. **The tie-break rule is worth 201 points of held-out score here**,
more than most of the differences argued about elsewhere in this file. A tie
in-sample is not a tie out of sample, and `identified` has been pointing at the
place where the answer is really chosen.

What was tried, and why it is not in force: among tied values, take the
tightest that is still at least what the quantity was *measured* doing on the
fitting window. It reads nothing from the scoring window, so it is legitimate —
and it does not work, because the fitting window contains the injected faults.
The p99 of a contaminated sample is the contamination: it gives a divergence
floor of 416 bps and scores 758. The attempt survives in `learn.mjs` as the
unused `floor` argument with its reasoning attached.

Three further tweaks suggested themselves at that point and none was tried.
Picking a tie-break by how it scores on the window used to judge it is fitting
to the test set. The deployed policy is what the pipeline produces under its own
documented rule, and the rule's cost is stated here instead of being optimised
away.

### The brake defends the number it was given, even when that number was wrong

This happened on the **previous** deployment,
[`CC3W6TIJ…`](https://stellar.expert/explorer/testnet/contract/CC3W6TIJEGJNMDVPAWQHENH27LALVHDWVBX23KBBMMQPCTRKY3Z3AOSO),
and it is the most useful thing either chain has produced.

Fixing the one-sided embargo in the prequential refit changed what the fitter
produces: `reflector-dex 1860s` where that contract held 1920s, scoring **940**
on the two-feed testnet panel. The incumbent there was **938** — a number the
*leaking* pipeline produced, stored by the contract as self-reported fact. The
margin rule asks for `938 + 2% = 956`, so the correction was refused:

```
{"needed":"956","offered":"940","promoted":false,"reason":"notbetter","version":2}
```

([receipt](https://stellar.expert/explorer/testnet/tx/17eb1bb616a046a4806f3c2c9600d3ff23b4cdd8327d07e8b4152e42262f4cc7))

This is not a bug in the contract; it is the brake doing exactly what it was
written to do. It is a flaw in the **design**, and I did not see it coming:

> **The margin rule cannot tell a better policy from a corrected measurement.**
> It demands a 2% improvement over a number it has no way to verify. A revision
> whose entire purpose is to replace a figure now known to have been computed
> with a leak is judged by the same bar as a rival policy — and 940 against a
> leaked 938 is not a 2% improvement, so the wrong number stays.

Note what the two scores say: the fix barely moved the result (938 → 940). That
is the trap. A correction that *changes the answer a lot* would clear the margin
and install itself; a correction that merely replaces a bad measurement with a
good one of roughly the same size is exactly the case the brake rejects. The
contract has no concept of "the previous score was measured wrong" — only
`propose`, which compares two numbers it cannot check.

**The current deployment sidesteps this rather than solving it.** A reviewer
found a quorum bypass (below), the contract had to be rebuilt, and Soroban gave
no upgrade path — so a fresh `init` set the corrected policy directly. That is
luck, not a mechanism. The flaw is still in the code: propose a correction to
*this* contract and the same thing happens.

### What a reviewer found in the contract itself

Four findings, all verified before anything was changed:

| # | finding | status |
|---|---|---|
| 1 | `evaluate` never called the feeds; `FeedRule::feed` was declared and never read | fixed — `read(asset)` |
| 2 | freshness was checked against a caller-supplied `now` | fixed — `read` uses `env.ledger().timestamp()` |
| 3 | a repeated `feed_index` counted twice, filling the quorum **and** collapsing the spread to 0 | fixed — one opinion per feed |
| 4 | no price history, so a single feed's 100× jump is unchecked | fixed — `max_jump_bps` + stored last-accepted price |

Finding 3 deserves the attention. It defeated both of this guard's mechanisms
with one duplicated quote, and no check in the repository could see it: parity
compared the mirror against the chain and they were *both* wrong in the same
way. The three duplicate vectors now in `npm run parity` disagree with the old
contract and agree with the new one, which is what a regression proof should
look like.

Finding 4 turned out to be the valuable one. The fix is a `max_jump_bps` in the
policy and a last-accepted price in contract storage, written only on
acceptance. It is worth **nothing on XLM** and **+301 on USDC**, for the
structural reason set out above, and it is the only guard that does anything at
all when `read` returns `used: 1` — which is what the deployed policy gets from
testnet today.

It also cost 201 points of held-out score on the deployed panel, by way of the
tie-break, and that is reported rather than tuned away. Both numbers are the
result of adding one parameter.

`npm run publish` reconciles the off-chain feed order (alphabetical) with the
on-chain rule order (installation order) and **refuses to publish** if they
differ, rather than silently handing one feed another's staleness tolerance.
That refusal was verified against a deliberately reversed deployment.

## What checks the checkers

- `npm run leakage` — three separation checks, each run twice: once against the
  real system, once against a cheater built to violate it. All three catch
  their cheater.
- `npm run parity` — 28 vectors through the **live contract** and the JS mirror,
  reading the policy from the chain. Includes a spread of exactly the band, and
  a self-check proving the vectors catch an off-by-one there. An earlier set
  never produced that value, so a mirror broken at the boundary passed 15/15.
  The freshness-boundary vectors are now built from the **deployed** `max_age`
  rather than a hardcoded 300 s: pinned to the first deployment's hand-typed
  value, they had drifted 3,180 seconds inside the fresh region and were
  testing nothing under their own names. Three duplicate-feed vectors were
  added with the quorum fix, and they are the ones that separate the current
  contract from its predecessor.
- `npm run feeds` — re-reads every mainnet feed's own `decimals`, `resolution`
  and `base` and **exits non-zero** on a mismatch. It used to print ✗ and
  exit 0.
- `cargo test` — 45 tests, including eight for the jump guard (both boundary
  directions, the rounding, the staleness horizon on each side, that a refused
  price does not become the reference, and that a zero bound is uninstallable
  by `init` or by promotion). Six mutations were run against them — deleting
  the check, flipping its comparison, truncating instead of rounding, dropping
  the horizon, letting refused prices update the reference, and disabling the
  install-time validation. All six were caught. Also six that stand up mock oracle contracts
  (healthy, silent, and one that panics) and make `read` call them, which is
  the only way to prove the feed addresses are used at all. Three mutations
  were run against the new ones to confirm they fail when the protection is
  removed: deleting the per-feed dedup, making `normalise` a no-op, and
  replacing the ledger clock with a constant. All three were caught.

  Earlier rounds: mutation testing found 10 of 20 contract mutations surviving
  the original 17, including deleting `require_auth` from `propose`. Those
  tests cover authorization, both boundary comparisons, and the margin rate
  across the range `net_per_1k` can actually reach.

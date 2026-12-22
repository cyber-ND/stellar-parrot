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
| **independent (Coinbase spot)** | **898** | 885 | **898** | **3** |

Three of 617 served prices were materially wrong. The old label scored them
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

Learned 898, accept-everything 898. Identical. The three wrong prices are
**common-mode**: both Reflector feeds drift from spot together, never disagree,
and a cross-feed divergence band is structurally incapable of seeing that. The
honest conclusion is that this class of guard addresses feed *disagreement*,
not feed *error*, and on this window the error that actually occurred was the
kind it cannot catch.

Under the independent label the fault result survives: learned **887**,
hand-typed 446, accept-everything **455**.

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
| 100–200 bps | 18 / 20 | +154 |
| 100–1000 bps | 18 / 20 | +154 |
| 300–1000 bps | 18 / 20 | +154 |

Below ~100 bps the guard cannot win, and between 81 and 99 bps it actively
loses — across 20 seeds it trails accept-everything in 6, by up to 49 points,
because it halts for divergence that was never going to produce a wrong price.
"Inert" was too kind. The reason it cannot win is
structural: with two feeds the output is their median, so one feed wrong by *m*
shifts the result by *m/2*, and a 50 bps tolerance only sees harm at *m* ≥ 100.
**Taking the median is itself a guard**; the explicit band only adds anything
past that point. The headline simulated result is therefore conditional on
believing oracle faults are large. State that belief and the result follows;
reject it and this project does not help you.

The published seed is not cherry-picked: seed 97 gives +150 against a 20-seed
median of +271 — a pessimistic draw.

## Only the quorum is identified

Every threshold except `min_quorum` sits on a **plateau** — many values score
identically, so the data does not choose between them:

| XLM, faults on | picked | tying values |
|---|---|---|
| redstone `max_age` | 600 s | 5 tie: 60, 300, 600, 900, 3600 |
| reflector-cex `max_age` | 480 s | 8 tie: 240 … 3600 |
| reflector-dex `max_age` | 1860 s | 16 tie |
| divergence band | 99 bps | **no upper edge** — a dense scan finds 2,962 consecutive bands (39…3000+) scoring identically, and 10⁹ ties too |
| **min_quorum** | **1** | **uniquely best** |

An earlier version of this document reported `divergence = 100 bps` as a
learned result. It was not learned. Coordinate ascent from the hand-typed seed
accepts strict improvements only, so a parameter the objective cannot
distinguish keeps its initialisation — and 100 bps *was* the hand-typed
initialisation, published as derived on the same page that criticised
hand-typed constants. Bands of 50, 100 and 200 score identically: 955 net, 14
halts, 0 wrong, all three.

Ties resolve to the **median of the tied set**. Be clear about what that means:
the tied set is the plateau's intersection with a 12-point candidate grid, so it
is the median of the *grid*, not of the plateau — and where the plateau is
unbounded the grid's top is an artifact of the grid. The report now probes past
the grid and prints `NO UPPER EDGE` rather than a tidy count. The honest reading
is that this data does not choose these thresholds at all; it only rules out the
small ones.

## USDC: the baseline wins

| USDC | learned | hand-typed | accept everything |
|---|---|---|---|
| real data, held out | 1000 | −959 | **1000** |
| faults on, held out | 667 | −959 | **667** |
| prequential | 515 | −994 | **691** |

With faults the learned policy and accept-everything are **identical to the
point** — 667 apiece, 620 usable, 10 wrong, 0 halts. Prequentially the dumb
baseline beats the learner outright. Worst error on an accepted USDC price:
910 bps.

The hand-typed figure is a strawman and should be read as one: it applies
`min_quorum = 2` to an asset this collector gave one live feed for all but 13
ticks, so it halts almost always. Nobody would deploy that. The comparison that
counts is learned against accept-everything, and the learner loses.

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
   independent observations per asset per half, not 632.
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

Contract `CC3W6TIJEGJNMDVPAWQHENH27LALVHDWVBX23KBBMMQPCTRKY3Z3AOSO`, testnet.
The deployed policy covers exactly the two feeds its score was measured on —
benchmarking one configuration and deploying another is how a result stops
meaning anything.

Every `net_per_1k` below is from the **fault-injected** evaluation, because on
unfaulted data every policy ties at 1000. The transactions are real; the scores
inside them are simulated, and the contract cannot verify either.

| step | outcome |
|---|---|
| `init` v1, hand-typed baseline | `net_per_1k = 297` |
| `propose` the learned policy | `{"needed":302,"offered":938,"promoted":true}` → **v2** |
| `propose` a candidate scoring 950 | `refused`, `refusals() = 1`, incumbent still v2 |
| `propose` with `min_quorum = 0` | `Error(Contract, #5)` |
| `propose` with `net_per_1k = i128::MAX` | `Error(Contract, #6)` |

That last one was a real defect: `min_quorum = 0` was installable and then
trapped `evaluate` on an empty vector — a permanent denial of service reachable
by one bad init or one promoted policy. Found by audit, fixed, and reproduced
as a test.

`npm run publish` reconciles the off-chain feed order (alphabetical) with the
on-chain rule order (installation order) and **refuses to publish** if they
differ, rather than silently handing one feed another's staleness tolerance.
That refusal was verified against a deliberately reversed deployment.

## What checks the checkers

- `npm run leakage` — three separation checks, each run twice: once against the
  real system, once against a cheater built to violate it. All three catch
  their cheater.
- `npm run parity` — 16 vectors through the **live contract** and the JS mirror,
  reading the policy from the chain. Includes a spread of exactly the band, and
  a self-check proving the vectors catch an off-by-one there. An earlier set
  never produced that value, so a mirror broken at the boundary passed 15/15.
- `npm run feeds` — re-reads every mainnet feed's own `decimals`, `resolution`
  and `base` and **exits non-zero** on a mismatch. It used to print ✗ and
  exit 0.
- `cargo test` — 24 tests. Mutation testing found 10 of 20 contract mutations
  surviving the original 17, including deleting `require_auth` from `propose`;
  the new tests cover authorization, both boundary comparisons, and the margin
  rate across the range `net_per_1k` can actually reach.

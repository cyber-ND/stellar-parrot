# Stellar Parrot

A price-oracle guard on Soroban that **derives its own thresholds from how the
feeds actually behave**, and a contract that refuses to adopt a new policy
unless the evidence clears a margin.

Most oracle consumers hard-code a staleness limit and a divergence band —
`300 seconds`, `100 bps` — and never revisit them. Those constants are typed
once by someone guessing. Stellar Parrot measures the feeds instead, fits the
thresholds to what it measured, and puts the promotion decision in a contract
so nobody can wave a bad policy through.

**Live demo** — <https://cyber-nd.github.io/stellar-parrot/> reads the deployed contract
from testnet RPC in your browser. No backend, no key, nothing to install.

**Live on Stellar testnet** — `CCPDEX3LWTZNTA6NERVHFJBTG36N4EM5R47KGCPTCQGGDHRVWZCZ6ON3`

Every score below is from the **fault-injected** evaluation (simulated), because
on unfaulted mainnet data every policy ties at 1000 and no real-data score can
rank them. The *transactions* are real; the *numbers inside them* are simulated.

| what happened | receipt |
|---|---|
| contract deployed | [`bc71535b…`](https://stellar.expert/explorer/testnet/tx/bc71535be1dd31dc4f72c8fffc58d00909f60cb2fe751f98660d4d00cb1f3dfa) |
| seeded with the hand-typed baseline, `net_per_1k = 313` *(simulated)* | [`7c4a2163…`](https://stellar.expert/explorer/testnet/tx/7c4a2163911773f45180b17ee295572d4d0aeb2681688b6d689f17cd6cd49702) |
| learned policy proposed, scored 940 *(simulated)*, **promoted to v2** | [`cb0f88c5…`](https://stellar.expert/explorer/testnet/tx/cb0f88c5063ae2243dc5726ed4c2846f9b2554a0f3d9b565a1d256ecb36f1a16) — `{"needed":319,"offered":940,"promoted":true}` |
| a candidate scoring 950 — better, not by enough | [`b00620a1…`](https://stellar.expert/explorer/testnet/tx/b00620a1c61cbc2b61c8be1a6e5b73a9cb727de7bb4936ed96192c82aaf88954) — `{"needed":958,"offered":950,"promoted":false}`, `refusals() = 1` |
| a policy with `min_quorum = 0` | `Error(Contract, #5)` — uninstallable |
| a policy claiming `net_per_1k = i128::MAX` | `Error(Contract, #6)` — scores are bounded |

**`read(asset)` is the call a consumer should make**, and it works right now:

```bash
stellar contract invoke --id CCPDEX3LWTZNTA6NERVHFJBTG36N4EM5R47KGCPTCQGGDHRVWZCZ6ON3 \
  --network testnet --send=no -- read --asset '{"Other":"XLM"}'
```

It returns the guard's verdict on prices **it fetched itself** from the feed
addresses in the policy, timed by the ledger's own clock. Nothing is supplied
by the caller but the asset.

The first four rows are real testnet transactions, linked above. The last two
are contract behaviour, not transactions: nothing was submitted, because
`propose` checks the admin signature before it checks the policy. They are
provable by read-only simulation and by the contract tests
(`quorum_zero_must_not_be_installable`, `a_score_above_what_the_scorer_can_produce_is_rejected`).

**The build is reproducible, and that is two commands to check:**

```bash
stellar contract build
stellar contract fetch --id CCPDEX3LWTZNTA6NERVHFJBTG36N4EM5R47KGCPTCQGGDHRVWZCZ6ON3 --network testnet --out-file onchain.wasm
shasum -a 256 target/wasm32v1-none/release/stellar_parrot_guard.wasm onchain.wasm
```

Both print `ab4e2d7ec41f379c6a6ffceb51c5eda51c435f0c1e59f5fed581b9c1a20d889c`.

**Where the deployed thresholds came from.** The live policy is
`reflector-cex 3480s, reflector-dex 1860s, 100 bps, quorum 1`, and
`npm run publish` reproduces exactly those numbers
([`docs/publish-output.txt`](docs/publish-output.txt)). They differ from the
`ages=[600,3480,480]s` in [`docs/report-output.txt`](docs/report-output.txt)
because the report fits three *mainnet* feeds while the testnet contract holds
rules for the two that work on testnet — same fitter, different rule set.

**There is a previous deployment, and it is left on chain on purpose.**
[`CC3W6TIJ…`](https://stellar.expert/explorer/testnet/contract/CC3W6TIJEGJNMDVPAWQHENH27LALVHDWVBX23KBBMMQPCTRKY3Z3AOSO)
was the live guard until an outside reviewer found that one feed could satisfy
the quorum by repeating itself. Its transaction history is real and still
readable; it is simply superseded. What it cannot do is accept a fix — Soroban
contracts here have no upgrade path, so correcting the acceptance rule means a
new address. [What was wrong with it](#what-an-outside-review-found) is below.

---

## Read this before the numbers

This project spent most of its life reporting that **no feed was ever
materially wrong**. That claim was false, and it was false for a reason worth
reading: the reference price was the median of the same feeds being judged, so
a quote could only look wrong if the feeds disagreed with each other. It
measured agreement and called it accuracy.

Graded instead against **Coinbase XLM-USD spot**, which is not an input to any
oracle here (`npm run accuracy`):

| graded against | ticks | median err | p99 | max | served prices >50 bps |
|---|---|---|---|---|---|
| Coinbase vs Kraken — *the noise floor between two real exchanges* | 682 | 2.8 bps | 17.3 | 21.8 | 0 |
| reflector-cex | 259 | 7.8 bps | 36.0 | **50.5** | 1 |
| reflector-dex | 256 | 12.0 bps | 43.6 | 49.8 | 0 |
| redstone | 3 | 6.7 bps | 11.5 | 11.5 | 0 |
| **all oracle quotes** | **518** | **9.8 bps** | **41.1** | **50.5** | **1** |

So oracle error runs about **3.5× the spread between two real exchanges**
(9.8 ÷ 2.8, median against median — at p99 the ratio is 2.4×), and
on the held-out half **3 of 632 served prices were materially wrong** — where
the self-referential label scored a flawless zero.

**The headline gap is one integer.** `npm run decompose` takes the learned
policy apart: hand-typed with only `min_quorum` flipped 2→1 scores **956, the
same as learned**, and deleting staleness entirely also scores 956. The three
fitted `max_age` values contribute nothing on this data; the quorum and the
existence of a band do all the work. The fitted *values* are not what wins.

**The guard still does not help on real data**, and now for a sharper reason.
Those three errors are *common-mode*: both Reflector feeds drift from spot
together, so they never disagree, and a cross-feed divergence band is blind to
common-mode error **by construction**. Catching those needs an off-chain price,
which is the thing an oracle exists to avoid needing.

Every figure in which the guard earns its keep comes from **injected faults**,
labelled simulated wherever it appears. Against the independent reference the
fault result survives — learned 856, accept-everything 402 — but it turns on an
assumption that deserves its own section:

### The guard's value depends on how big you think a bad quote is

The fault model's jump magnitude was originally hardcoded at 100–1000 bps — and
100 bps is *exactly* the divergence band being enforced, so every injected
fault was guaranteed detectable. An outside audit caught it. Parameterised
properly, across 20 fresh seeds:

| injected jump | learned policy beats accept-everything |
|---|---|
| 51–80 bps | **0 / 20** |
| 60–100 bps | 1 / 20 |
| **81–99 bps** | **2 / 20** |
| 100–200 bps | 18 / 20 |
| 100–1000 bps | 18 / 20 |
| 300–1000 bps | 18 / 20 |

51–80 bps is still two to three times the 25 bps p99 of the pair with real
coverage. Against faults that size **this guard is worth nothing**, and it is
barely better at 81–99 bps, where it wins 2 seeds in 20. (An earlier version of
this paragraph said it *lost* in 6 of 20 "by as much as 49 points". That figure
had no code behind it anywhere in the repo; an outside audit could not
reproduce it and neither could I. The row above is now part of the sweep.)
The reason it cannot win is
structural rather than a bug: with two feeds the served price is their median,
so a single feed in error by *m* moves the output by *m/2*. A 50 bps tolerance
therefore only registers harm once one feed is 100 bps out — the same number
the band screens at. **The median is already a guard.** An explicit band only
adds something beyond that point.

A reader who believes oracle glitches are usually small should conclude this
project does not help them. That conclusion is supported by its own data.

---

## What it does

Two halves.

**On chain** (`contracts/guard`, Rust, 28 tests) holds the live policy: a
per-feed staleness tolerance, a cross-feed divergence band, and a quorum. Given
quotes it drops the stale, the non-positive and the future-dated, checks quorum,
takes the median, and refuses if the survivors disagree by more than the band.
It also owns `propose`: a candidate replaces the incumbent only if its score
clears the incumbent's by a margin, and a refusal is a returned verdict, not an
error — an early version signalled refusal by erroring, and Soroban rolled back
the refusal counter along with it.

**Off chain** (`offchain/`, Node, no key, no cost) reads four mainnet oracles
through free RPC simulation, builds a panel of what a consumer would have seen
at each moment, and fits the thresholds against a scoring rule where serving a
wrong price costs 20× halting.

## What the data says

Snapshot `sha256:56c4e3b63bd3e1a5` — 1,831 rows, of which **1,562 feed the
figures**; 269 are `reflector-dex` quoting USDC, its own base asset, a constant
1.0 that scores perfectly on every naive health signal and carries no
information. Excluded by `isSelfQuote`.

Measured divergence, re-runnable with `npm run divergence`:

| pair | ticks | median | p90 | p99 | max |
|---|---|---|---|---|---|
| reflector-cex vs reflector-dex (XLM) | 1,284 | 8 bps | 17 | 25 | 30 |
| redstone vs reflector-cex (XLM) | 13 | 6 bps | 13 | 43 | 43 |
| redstone vs reflector-dex (XLM) | 13 | **24 bps** | 30 | 42 | 42 |
| redstone vs reflector-cex (USDC) | 13 | 0 bps | 0 | 0 | 0 |

An earlier version of this table dropped the third row, which has three times
the median of the first. The 25 bps p99 quoted elsewhere is the cex-vs-dex pair
on 1,284 ticks; the RedStone pairs reach 43 bps on 13.

Results, baselines beside every figure, in [RESULTS.md](RESULTS.md).

## The front page

<https://cyber-nd.github.io/stellar-parrot/> — or `cd offchain && npm run site`
for the same page at <http://localhost:8411>.

It reads the deployed contract **live from testnet RPC in your browser** — no
backend and no key. The contract panel is live; the curve and the tables below
it are computed offline and cached in this repo, and the page says so. It draws
the prequential curve with both baselines on the same axes. Under the curve it shows the fault-sensitivity
table and the identifiability table, because a curve without the conditions it
depends on is just a line going up.

## How to run it

**What you need.** Node for everything off chain. For the contract tests, a
Rust toolchain. For the reproducible-build check above, also the
[Stellar CLI](https://developers.stellar.org/docs/tools/developer-tools/cli/install-cli)
and the wasm target (`rustup target add wasm32v1-none`). Built
and checked on Node v26.14.0 / npm 11.21.3, rustc 1.100.1 and stellar-cli 30.1.0 — those are the
versions these commands are known to pass on, not a claimed minimum. No API
keys, no `.env`, no environment variables at all: every chain read is an unauthenticated
`simulateTransaction` against a public RPC endpoint, which costs nothing and
needs no account.

The one command, from a clean clone:

```bash
git clone https://github.com/cyber-ND/stellar-parrot && cd stellar-parrot/offchain && npm install && npm run check
```

That runs the unit tests, the mutation tests, the leakage proof, a live re-read
of every mainnet feed's own metadata, and 16 parity vectors through the
**deployed** contract and the JS mirror. It needs network, because three of
those five steps read live contracts. It exits non-zero if any of them fails.

To see the result the project argues about:

```bash
npm run --silent report    # held-out, prequential, every baseline — no network, committed snapshot only
```

It reproduces [`docs/report-output.txt`](docs/report-output.txt) byte for byte.
**`--silent` matters**: without it npm prepends a four-line banner to stdout and
`cmp` fails at line 1 on a report that is otherwise identical. `node src/report.mjs`
works too.

The front page, which reads the live contract from your browser:

```bash
npm run site          # http://localhost:8411   (PORT=8477 npm run site to move it)
```

The contract tests (from the repo root, not `offchain/`):

```bash
cargo test -p stellar-parrot-guard     # 28 tests
```

Everything else:

```bash
npm run feeds        # re-read every mainnet feed's own decimals/resolution/base
npm run divergence   # the table above, from the committed snapshot
npm run leakage      # proves train/test separation, and catches its own cheaters
npm run parity       # 16 vectors through the LIVE contract and the JS mirror
npm run test         # 34 unit tests over the code that produces the numbers
npm run mutants      # breaks the pipeline 27 ways, demands the tests notice
npm run accuracy     # grade the feeds against exchange spot they do not produce
npm run honest       # the whole evaluation under both reference labels at once
npm run publish      # dry run: what would be proposed, and the order check
npm run curve        # regenerate docs/curve.json
```

Scripts that need network: `check`, `feeds`, `parity`, `publish`, `independent`.
The rest read only the committed snapshot in `data/`.

## What an outside review found

A reviewer read the contract and said a lending protocol could not safely rely
on it. Four findings; all four were real, and I had a test reproducing each
before changing a line.

**1. `evaluate` trusted the caller's prices.** `FeedRule::feed` — the oracle
address — was declared in the policy struct and **never read**. There were zero
cross-contract calls in the whole contract. The guard was a calculator applied
to whatever numbers you handed it, and the stored addresses were decoration
that looked like provenance.

*Fixed:* `read(asset)` fetches `lastprice` from each rule's own feed address.
`evaluate` is kept, because simulating a policy against historical quotes is a
real use and it is what parity and the front page do — but its doc comment now
says plainly that it reasons faithfully about fiction, and that a consumer must
call `read`.

**2. It trusted the caller's clock.** `evaluate(quotes, now)` checked freshness
against a caller-supplied `now`. `env.ledger().timestamp()` appeared nowhere in
it. Backdate `now` and a two-hour-old price is fresh.

*Fixed in `read`*, which takes no clock. There is a test that does the attack:
the same stale pair is accepted by `evaluate` with a chosen `now` and refused
by `read` on the same ledger.

**3. One feed could fill the quorum by repeating itself.** The worst of the
four, because it defeated *both* of this guard's mechanisms at once. Quotes
were counted, not feeds. Send `feed_index 0` twice and `used` was 2 — and since
the two copies agree exactly, the divergence band saw a spread of **zero**.
A quorum of two and a 50 bps band, both satisfied by one feed talking to itself.

*Fixed:* one opinion per feed, first fresh quote wins. This one is visible
across the deployment boundary — `npm run parity` sends three duplicate vectors
and the **old** contract disagrees with the mirror on all three.

**4. There is no price history, so a single feed's 100× jump is unchecked.**
**Not fixed.** This one is still live and it is worse than it sounds, because
the deployed quorum is 1 and only one of the two testnet feeds carries XLM in a
form the policy can query. Run the `read` command above and you get
`"used":1,"spread_bps":0` — a single feed, accepted, with nothing to check it
against. If `reflector-cex` printed 100× tomorrow, this guard would pass it on.

A real fix needs a `max_jump_bps` in the policy and a stored last-accepted
price, which means a new policy field, a mirror change, a fitted threshold and
a re-measurement of every number in `RESULTS.md`. I would rather leave it
documented than ship an unmeasured constant into the one place this project
spends its whole argument attacking unmeasured constants.

## What is still weak

**Only the quorum is identified, and the plateaus have no upper edge.** Every
other threshold ties across every value tested above it — a divergence band of
10⁹ scores exactly the same as the one that was picked. An earlier report said
"9 values tie", which was the plateau's intersection with a 12-point candidate
grid, not the plateau: a dense scan finds 2,962 consecutive bands scoring
identically, unbounded above. The report now says `NO UPPER EDGE`.

An earlier version hid this, and then explained it wrongly. The explanation
given was that coordinate ascent "accepts strict improvements only", so an
unconstrained parameter keeps its initialisation of 100 bps. It does not: the
test is `topNet >= bestNet`, ties included, so such a parameter moves to the
**median of the tied set**. The condition meant to make it strict called a
property the function never returns, so it was dead code that always evaluated
true. Either way a hand-typed constant was published as a learned result, on
the same page that attacked hand-typed constants.

**A divergence guard cannot see common-mode error.** This is now measured
rather than suspected: the three materially-wrong prices on the held-out half
are ones both Reflector feeds got wrong together. No cross-feed rule can catch
them. `npm run honest` runs the whole evaluation under both labels side by side
so the gap is visible instead of argued about.

**The independent reference covers XLM only**, and one exchange at full span —
Kraken's public OHLC endpoint returns about 12 hours, so it calibrates the noise
floor rather than grading the full window. USDC is still scored
self-referentially, so every USDC number below inherits the weaker claim.

**Spot is sampled per minute; the feeds publish every 5 minutes.** A quote is
compared to spot at its own publication minute, so some of the measured error
is genuine publication lag rather than inaccuracy. The two are not separated
here.

**XLM is two feeds, not three.** RedStone appears in 13 of 1,294 ticks (1.0%)
and in **zero** ticks of any fit window. The founding argument — Reflector's
300 s cadence against RedStone's 43,200 s, so one global rule cannot serve both
— rests on each contract's self-reported `resolution()` and is never exercised
by a measurement.

**The two XLM feeds are denominated differently.** `reflector-cex` quotes
XLM/USD, `reflector-dex` quotes XLM/USDC, and the guard medians them with no
conversion. Over this window USDC/USD sat about 6 bps off par, so part of the
measured "divergence" is a persistent offset rather than noise, and a USDC
depeg would read as oracle disagreement.

**1,294 ticks is not 1,294 observations.** The panel ticks every 60 s over feeds
publishing every 300 s, which is what makes staleness realistic, but it means
roughly 259 independent five-minute observations per asset. Any precision
implied by the tick counts is about 5× optimistic.

**On USDC the dumb baseline wins.** With faults the learned policy and
accept-everything score **identically at 667**; run prequentially,
accept-everything scores **691 against the learner's 515**. Published because it
is true.

**The stored score is unverifiable.** `propose` compares the candidate's
self-reported `net_per_1k` against the incumbent's, and the `evidence` hash is
stored but never checked. On chain these numbers were computed on different
windows by whoever submitted them. The margin is a brake, not a proof.

**`propose` requires the admin's signature.** This is not an autonomous loop;
it is a loop with a human holding the pen.

**`evaluate` trusts the caller's clock.** The signature is
`evaluate(env, quotes, now: u64)` and every freshness check compares against
that caller-supplied `now`, not `env.ledger().timestamp()`. Staleness tolerance
is this project's headline feature and a consumer can defeat it entirely by
passing a flattering clock. The contract is a policy holder meant to be called
by a consumer that supplies its own observations, so the quotes are already
trusted input — but the asymmetry is undocumented and it should not be. A
production version would read the ledger timestamp and reject a `now` far from
it. Found by an outside review of this repo, not by me.

**Nothing extends a TTL.** `DataKey::Archive(version)` is persistent storage and
the instance entries holding the admin, the policy and the refusal counter are
never bumped. `at(version)` is documented as being there so history can be
replayed; on a long enough timeline that history archives out and the function
starts failing. Hackathon-normal, but the replay claim is stated without the
caveat, so here is the caveat.

**`npm install` reports two high-severity advisories.** Both are the same
transitive `axios` issue inside `@stellar/stellar-sdk`. 17.5.0 is the newest
release there is, and `npm audit fix --force` does not fix it — it *downgrades*
to 15.0.0, a breaking change, and the advisory flags that line too. The SDK is
imported by exactly two scripts (`feeds.mjs`, `parity.mjs`), both of which only
read public contracts with a throwaway keypair, so there is nothing of yours for
it to lose. Left as it is, and said out loud, rather than pinned to an older
SDK to make the warning go away.

## Mistakes left on the record

From the fourth review round, which was the worst:

- **The leakage proof covered one of four pipelines.** It read `heldOutSplit`
  only, while `honest.mjs`, `curve.mjs` and `publish.mjs` each hand-rolled their
  own split — the three scripts that produce the RESULTS headline, the front
  page, and the policy actually proposed on chain. An auditor planted real
  train/test leakage in two of them and every checker stayed green.
- **And a real leak was shipping.** The prequential refit used a one-sided
  embargo — 15 ticks against a centred ±900 s window that needs 30 — so every
  refit learned from labels reaching 840 s into the chunk it was about to score.
  In the path this document calls "the honest simulation of deployment". Fixed;
  the proof now checks all four and fails on the old code.
- **The anti-cherry-picking claim was backwards.** It said the published seed
  was "a pessimistic draw". It ranks **18th of 20** — margin +421 against a
  median of +147. The two numbers quoted were real values from the distribution
  attached to the wrong things. It had no command beside it for four rounds.
- **The headline gap is one integer.** Hand-typed with only `min_quorum` flipped
  2→1 ties the learned policy exactly, and deleting staleness entirely changes
  nothing. The fitted thresholds — the point of the project — contribute zero.
- **`tolBps` had no mutation coverage.** Setting the constant that defines
  "wrong" to 500 erased the project's result while the suite still printed
  "21/21 mutants caught".
- **The brake cannot tell a correction from a rival.** On the previous
  deployment the leak fix produced a policy scoring 940 against an incumbent 938
  that the *leaking* pipeline had produced. Better — but not the 2% the margin
  rule demands, so the contract
  [refused its own author's correction](https://stellar.expert/explorer/testnet/tx/17eb1bb616a046a4806f3c2c9600d3ff23b4cdd8327d07e8b4152e42262f4cc7).
  A correction that moves the answer a lot installs itself; one that replaces a
  bad number with a good one of the same size does not. Still true of the
  current contract — the redeploy sidestepped it rather than solving it.
- **The feed addresses were never called, and nobody noticed for four review
  rounds.** Three independent audits, a parity suite, a leakage proof and a
  mutation runner all passed over a `pub feed: Address` that no line of code
  read. Every one of those checks tested whether the arithmetic was right. None
  asked where the numbers came from. See
  [what an outside review found](#what-an-outside-review-found).
- **The parity boundary vectors had drifted off the boundary.** Two vectors
  named "exactly at max_age" and "one second past" were pinned to 300 s — the
  hand-typed `max_age` of the first deployment. Every promotion since moved the
  real boundary to 3480 s, so both sat deep inside the fresh region testing
  nothing, while printing their reassuring names. They are derived from the
  deployed policy now.
- **"Accepts strict improvements only" was dead code.** The guard called a
  property the function never returns, so it was always true and ties were
  always taken. That sentence was the published explanation for why the 100 bps
  band appeared learned when it was not.


- The fault floor equalling the detection threshold — the whole simulated
  result rested on it. Found by an outside audit, not by me.
- The learned band that was never learned, published as a derived result.
- Ten of twenty mutations to the contract once left all 17 tests green,
  including deleting `require_auth`. There are 28 tests now and that set is
  covered.
- `feeds.mjs` printed ✗ on a mismatch and exited 0. `parity.mjs` never produced
  a spread exactly equal to the band, so a mirror broken at that boundary
  passed 15/15. Both checkers have since been shown failing on purpose.
- `score.mjs` cited `leakage.mjs` as proof that train and test were separated
  while no such file existed.
- "Worst admitted error 0 bps" was a default taken over wrong-only ticks. The
  real worst error on an accepted XLM price is 27 bps.
- Backfill asked each feed for the price *stamped* at time *t*, so every quote
  read zero seconds old and the panel could not see staleness — the failure
  mode this project is about — until the consumer tick was decoupled from the
  publication interval.
- A README claim of "21 bps apart on a calm day" came from a single live
  reading that sat at the 96th percentile of the distribution.

## Licence

MIT. Built for Stellar Hacks: Full Orbit.

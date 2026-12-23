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

**Live on Stellar testnet** — `CBGOWMXPF6QKOKS3KT4R5VMU2CLMKBDABQDSS52LJPIOLV43U2Q3Y4AE`

Every score below is from the **fault-injected** evaluation (simulated), because
on unfaulted mainnet data every policy ties at 1000 and no real-data score can
rank them. The *transactions* are real; the *numbers inside them* are simulated.

| what happened | receipt |
|---|---|
| contract deployed | [`6d4cc6c0…`](https://stellar.expert/explorer/testnet/tx/6d4cc6c0a730b3863e711e45dd17472c1bb488c5e6e21ce0fe43e1b956c2a1b0) |
| seeded with the hand-typed baseline, `net_per_1k = 313` *(simulated)* | [`e9a70c5c…`](https://stellar.expert/explorer/testnet/tx/e9a70c5c60f2b17e5875a487ebd08d421843fe723f9c229cc7ee05f572e15cbe) |
| learned policy proposed, scored 739 *(simulated)*, **promoted to v2** | [`e485e2a0…`](https://stellar.expert/explorer/testnet/tx/e485e2a095ddd51d5f89e4ee1c4e8abf82b1d076970f5e38c984d9b1db1ae409) — `{"needed":319,"offered":739,"promoted":true}` |
| **`read` executed for real**, fetching live feeds and storing what it accepted | [`6c951c8e…`](https://stellar.expert/explorer/testnet/tx/6c951c8e9efd96ea3c80573742588e67f38450a8c887c2ed226f1f6df154d9ee) — `{"accepted":true,"price":"11445656003077","used":1}` |
| a candidate scoring 750 — better, not by enough | [`9d12e754…`](https://stellar.expert/explorer/testnet/tx/9d12e754979e392aab7c7e4efac66aebf38557a2df589bf78e10228aab86046b) — `{"needed":753,"offered":750,"promoted":false}`, `refusals() = 1` |
| a policy with `min_quorum = 0` | `Error(Contract, #5)` — uninstallable |
| a policy claiming `net_per_1k = i128::MAX` | `Error(Contract, #6)` — scores are bounded |
| a policy with `max_jump_bps = 0` | `Error(Contract, #7)` — would halt the market for ever |

That fourth row is the one to look at. `read` is a **state-changing** call: it
fetched prices from the Reflector feeds, judged them, and wrote the accepted
price down as the reference the next reading will be measured against.

```bash
stellar contract invoke --id CBGOWMXPF6QKOKS3KT4R5VMU2CLMKBDABQDSS52LJPIOLV43U2Q3Y4AE \
  --network testnet --send=no -- last_seen --asset '{"Other":"XLM"}'
```

returns `{"price":"11445656003077","timestamp":1798031828}` — the guard's
memory, on chain.

**`read(asset)` is the call a consumer should make**, and it works right now:

```bash
stellar contract invoke --id CBGOWMXPF6QKOKS3KT4R5VMU2CLMKBDABQDSS52LJPIOLV43U2Q3Y4AE \
  --network testnet --send=no -- read --asset '{"Other":"XLM"}'
```

It returns the guard's verdict on prices **it fetched itself** from the feed
addresses in the policy, timed by the ledger's own clock. Nothing is supplied
by the caller but the asset.

The first five rows are real testnet transactions, linked above. The last three
are contract behaviour, not transactions: nothing was submitted, because
`propose` checks the admin signature before it checks the policy. They are
provable by read-only simulation and by the contract tests
(`quorum_zero_must_not_be_installable`, `a_score_above_what_the_scorer_can_produce_is_rejected`,
`a_zero_jump_bound_must_not_be_installable`).

**The build is reproducible, and that is two commands to check:**

```bash
stellar contract build
stellar contract fetch --id CBGOWMXPF6QKOKS3KT4R5VMU2CLMKBDABQDSS52LJPIOLV43U2Q3Y4AE --network testnet --out-file onchain.wasm
shasum -a 256 target/wasm32v1-none/release/stellar_parrot_guard.wasm onchain.wasm
```

Both print `cd1cf992e6771ad802d9ad1ac9784e8987919b6b784193b4157ab12bb59ead79`.

**Where the deployed thresholds came from.** The live policy is
`reflector-cex 3480s, reflector-dex 1860s, div 520 bps, quorum 1, jump 84 bps`,
and `npm run publish` reproduces exactly those numbers
([`docs/publish-output.txt`](docs/publish-output.txt)). They differ from the
`ages=[600,3480,480]s` in [`docs/report-output.txt`](docs/report-output.txt)
because the report fits three *mainnet* feeds while the testnet contract holds
rules for the two that work on testnet — same fitter, different rule set.

**Two earlier deployments are left on chain on purpose.** Soroban gives these
contracts no upgrade path, so every change to the acceptance rule is a new
address, and each of these was forced by a finding rather than by taste:

| contract | why it was replaced |
|---|---|
| [`CC3W6TIJ…`](https://stellar.expert/explorer/testnet/contract/CC3W6TIJEGJNMDVPAWQHENH27LALVHDWVBX23KBBMMQPCTRKY3Z3AOSO) | one feed could satisfy the quorum by repeating itself, and the duplicate collapsed the spread to zero |
| [`CCPDEX3L…`](https://stellar.expert/explorer/testnet/contract/CCPDEX3LWTZNTA6NERVHFJBTG36N4EM5R47KGCPTCQGGDHRVWZCZ6ON3) | no price history, so one feed's 100× move was unchecked |
| **`CBGOWMXP…`** | live |

Their transaction histories are real and still readable. `npm run parity` sends
vectors that the first one fails and the current one passes, which is what a
regression proof should look like.
[What the review found](#what-an-outside-review-found) is below.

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

**On chain** (`contracts/guard`, Rust, 45 tests) holds the live policy: a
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
of every mainnet feed's own metadata, and 28 parity vectors through the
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
cargo test -p stellar-parrot-guard     # 45 tests
```

Everything else:

```bash
npm run feeds        # re-read every mainnet feed's own decimals/resolution/base
npm run divergence   # the table above, from the committed snapshot
npm run leakage      # proves train/test separation, and catches its own cheaters
npm run parity       # 28 vectors through the LIVE contract and the JS mirror
npm run test         # 41 unit tests over the code that produces the numbers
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
*Fixed*, and it turned into the most interesting result in the project.

`Policy` gained `max_jump_bps`: how far the accepted price may move from the
last price **this guard accepted**. The contract stores that reference under
`DataKey::Last(asset)`, writes it only on acceptance — a refused price must not
become the justification for the next one — and `read` enforces it on the
ledger's clock. `max_jump_bps = 0` is uninstallable, the same way `min_quorum =
0` is: it would accept one price and halt the market for ever.

The fitter learns the bound from measured tick-to-tick movement, the same way
it learns staleness from measured cadence. **XLM moves at most 39 bps between
ticks** across 1,293 observations, median 0.

### What it is worth, which is not what I expected

`npm run decompose` and `npm run decompose:usdc`:

| faults on, held out | XLM (3 feeds) | USDC (1 live feed) |
|---|---|---|
| learned | **956** | **968** |
| learned, jump guard disabled | 956 | **667** |
| learned, divergence band disabled | 956 | 968 |
| jump guard alone, nothing else | 956 | 968 |
| accept everything | 535 | 667 |

**On XLM the jump guard is worth nothing**, because the divergence band already
catches those faults — the two are interchangeable, and either alone gets the
whole 956. **On USDC it is worth everything**: +301, and the band there is
worth exactly zero. That is not a coincidence, it is the structure. A
cross-feed band needs feeds to compare; USDC has one live feed, so its spread
is always zero and the band can never fire. The jump guard is the only check
that works when you have one source, which is also the situation the deployed
testnet policy is in (`read` returns `used: 1`).

So RESULTS' long-standing conclusion — *"USDC: the baseline wins"* — is now
**false on the held-out fault evaluation**, for the first time since this
project started. It is still true prequentially (553 against 691), and that is
in RESULTS unchanged.

### And it exposed something worse than itself

Adding the dimension made the **deployed** score go *down*: the two-feed
testnet panel scored 940 before the jump guard and scores **739** after. The
guard is not the culprit. Here are four policies on that panel:

| policy | fit window | held out |
|---|---|---|
| what the fitter now picks (`div=520, jump=84`) | 971 | **739** |
| what it picked before (`div=100`, no jump) | 971 | **940** |
| `div=100` **and** `jump=84` | 971 | 940 |
| `jump=84` only | 971 | 739 |

**All four are tied at 971 on the window the fitter can see.** They differ by
201 points on the window it cannot. The extra dimension did not break
anything — it moved the fitter to a different member of an in-sample tie, and
the tie-break rule picked one that disables the band.

This project has been reporting those plateaus as `NOT IDENTIFIED` and treating
it as a modest caveat about interpretation. It is not modest. **The tie-break
is deciding 201 points of out-of-sample score**, which is more than most of the
differences this document argues about. A tie in-sample is not a tie out of
sample, and `identified` has been quietly reporting the place where the result
is actually determined.

The obvious repair — among tied values take the tightest that is still at least
what the data was measured doing — was tried. It fails for a reason worth
keeping: the floor is a percentile of the *fitting* window, and that window
contains the injected faults, so p99 of a contaminated sample is the
contamination. It yields a 416 bps divergence floor and scores 758. The attempt
is in `learn.mjs` as the unused `floor` argument, with the reasoning.

Three more tweaks suggested themselves. None was tried, because choosing a
tie-break by how it scores on the window used to judge it is fitting to the
test set, and that is the exact failure this repository exists to argue about.
The deployed policy is what the pipeline produces under its own documented
rule: `div=520, jump=84`, scoring 739.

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

From the outside review of the contract, which was the most damaging round:

- **The plateaus were never harmless.** Four policies tie at 971 on the fitting
  window and range over 201 points out of sample. The project has been printing
  `NOT IDENTIFIED` since the third audit and treating it as a note about
  interpretation; it is where the result is being decided. Found only because
  adding a sixth parameter made the deployed score *fall* from 940 to 739.
- **The parity band vectors had gone stale, and the suite's own self-check
  caught it.** Three vectors crafted for a 100 bps band stopped sitting on the
  boundary when the deployed band moved to 520. This is the first time one of
  these checks has caught a staleness instead of being told about it — and it
  only worked because a previous round made the self-check real. The vectors
  are derived from the deployed policy now, by binary search, because the first
  attempt stepped by 1 where one unit moves the spread by 1e-8 bps.

From the fourth review round:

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
  including deleting `require_auth`. There are 45 tests now and that set is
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

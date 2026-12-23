# AGENTS.md

Run instructions and a map of what to check, for a reviewer — human or agent.

## How to run

Node and, for the contract tests, a Rust toolchain. Checked on Node v26.14.0 /
npm 11.21.3 and rustc 1.100.1. No API keys, no `.env`, no environment
variables: every chain read is an unauthenticated `simulateTransaction`, which
needs no account and costs nothing.

Nothing to install, if you only want to look: <https://cyber-nd.github.io/stellar-parrot/>
reads the live contract from your browser.

To run it yourself:

```bash
git clone https://github.com/cyber-ND/stellar-parrot && cd stellar-parrot/offchain && npm install && npm run check
```

`npm run check` must exit 0. It runs 41 unit tests, 33 mutation tests, the
leakage proof, a live re-read of every mainnet feed's metadata, and 28 parity
vectors through the deployed contract. It needs network.

```bash
cd offchain && npm run --silent report   # reproduces ../docs/report-output.txt byte for byte (--silent: npm's banner breaks cmp)
cd offchain && npm run site     # the front page at http://localhost:8411
cargo test -p stellar-parrot-guard   # 45 contract tests, from the repo root
```

## On chain

Testnet contract `CBGOWMXPF6QKOKS3KT4R5VMU2CLMKBDABQDSS52LJPIOLV43U2Q3Y4AE`,
wasm sha256 `cd1cf992e6771ad802d9ad1ac9784e8987919b6b784193b4157ab12bb59ead79`.

```bash
# the policy in force
stellar contract invoke --id CBGOWMXPF6QKOKS3KT4R5VMU2CLMKBDABQDSS52LJPIOLV43U2Q3Y4AE \
  --network testnet --source-account <yours> -- current

# the call a consumer should make: prices the CONTRACT fetches, ledger clock
stellar contract invoke --id CBGOWMXPF6QKOKS3KT4R5VMU2CLMKBDABQDSS52LJPIOLV43U2Q3Y4AE \
  --network testnet --send=no -- read --asset '{"Other":"XLM"}'

# what the guard last accepted: the reference its jump bound is measured from
stellar contract invoke --id CBGOWMXPF6QKOKS3KT4R5VMU2CLMKBDABQDSS52LJPIOLV43U2Q3Y4AE \
  --network testnet --send=no -- last_seen --asset '{"Other":"XLM"}'
```

`read` WRITES. Simulating it (`--send=no`) returns the verdict without storing
anything; submitting it stores the accepted price as the reference for the next
reading. `evaluate_since(quotes, now, last_price, last_ts)` is the pure form,
and it is what the parity vectors use to test a stateful rule without state.

`evaluate(quotes, now)` also exists and is what the mirror reproduces, but it
takes both the prices and the clock from the caller. It is for simulating a
policy against historical quotes. Do not wire a protocol to it.

Transaction hashes for the deploy, init, the promotion and the refusal are in
the README's receipt table, each linked to stellar.expert. The two rejected proposals
(`#5`, `#6`) have no transaction — `propose` checks the admin signature before
it checks the policy, so nothing was ever submitted. Reproduce them by
read-only simulation, or by `cargo test`.

That CLI command needs a funded testnet identity of your own. If you would
rather not make one, `cd offchain && npm run parity` reads the same live state
with a throwaway keypair and no account, and so does the front page in your
browser (`npm run site`). Both print the policy you see above.

## What to be sceptical of

The project's own claims, in the order they are most likely to be wrong:

1. **The headline fault result is simulated, and most of it is one integer.**
   Scores of 956 vs 525 come from injected faults whose magnitude (100–1000 bps)
   sits above the detection threshold; between 81 and 99 bps the learner beats
   accept-everything in only **2 of 20** seeds. Worse: `npm run decompose` shows
   the hand-typed policy with `min_quorum` flipped 2→1 also scores **956**. The
   fitted `max_age` values contribute nothing. `RESULTS.md` → "The headline gap
   is one integer".
2. **The published fault seed is a lucky draw.** Margin +421 against a 20-seed
   median of +147 — 18th of 20. `npm run seeds`. RESULTS said the opposite for
   four review rounds.
3. **Two reference labels disagree.** Against the feeds' own median, nothing is
   ever materially wrong. Against Coinbase spot, three ticks are. `npm run
   honest` prints both side by side. The second is the real one.
4. **The on-chain score is self-reported, and it sticks.** `propose` compares
   a number the submitter supplies; it is bounded and compared, never verified.
   This has already bitten. After a train/test leak was fixed the corrected
   policy scores 940, against an incumbent 938 that the *leaking* pipeline
   produced — a real improvement, but not the 2% the margin rule demands, so
   the contract refused it. The brake cannot distinguish a rival policy from a
   corrected measurement, and the chain is stuck one bug behind the code with
   no override. `RESULTS.md` → "The brake defends the number it was given".
5. **The tie-break is worth more than most of the results.** Four policies tie
   at 971 on the fitting window and span 201 points out of sample; the rule
   that picks among them chose the worse one, and the deployed score is 739
   where 940 was available. Every `NOT IDENTIFIED` in the report is pointing at
   this. `RESULTS.md` → "The plateaus are where the result is actually decided".
6. **The jump guard is worth nothing on XLM.** It is worth +301 on USDC, where
   one live feed makes the divergence band structurally useless. Same
   parameter, opposite verdicts: `npm run decompose` and `npm run
   decompose:usdc`. Do not read the USDC result as evidence for the XLM one.
7. **The thresholds are not identified.** The divergence plateau starts at 39
   and has no upper edge; a scan to 3000 counts 2,962 contiguous ties and a scan
   to 4000 counts 3,962, so the count is the scan's ceiling, not the plateau's.
   `npm run report` prints `NO UPPER EDGE`; it does not print a count.

Every figure in `RESULTS.md` names the command that regenerates it. If a claim
has no command next to it, treat it as not done.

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

`npm run check` must exit 0. It runs 34 unit tests, 27 mutation tests, the
leakage proof, a live re-read of every mainnet feed's metadata, and 16 parity
vectors through the deployed contract. It needs network.

```bash
cd offchain && npm run --silent report   # reproduces ../docs/report-output.txt byte for byte (--silent: npm's banner breaks cmp)
cd offchain && npm run site     # the front page at http://localhost:8411
cargo test -p stellar-parrot-guard   # 28 contract tests, from the repo root
```

## On chain

Testnet contract `CC3W6TIJEGJNMDVPAWQHENH27LALVHDWVBX23KBBMMQPCTRKY3Z3AOSO`,
wasm sha256 `dda81ab9da17971b7a2283addc20eecb582c15eec021061f8e539d449e2c1e30`.

```bash
stellar contract invoke --id CC3W6TIJEGJNMDVPAWQHENH27LALVHDWVBX23KBBMMQPCTRKY3Z3AOSO \
  --network testnet --source-account <yours> -- current
```

Transaction hashes for init, the promotion and the two refusals are in the
README's receipt table, each linked to stellar.expert. The two rejected proposals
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
5. **The thresholds are not identified.** The divergence plateau starts at 39
   and has no upper edge; a scan to 3000 counts 2,962 contiguous ties and a scan
   to 4000 counts 3,962, so the count is the scan's ceiling, not the plateau's.
   `npm run report` prints `NO UPPER EDGE`; it does not print a count.

Every figure in `RESULTS.md` names the command that regenerates it. If a claim
has no command next to it, treat it as not done.

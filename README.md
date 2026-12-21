# Stellar Parrot

**A price-feed guard for Stellar that measures its feeds instead of trusting constants.**

Lending protocols put a guard in front of every oracle price: reject it if it is
too old, or if the feeds disagree too much. Those two thresholds are almost
always typed in by hand. This project measures what the feeds actually do, derives
the thresholds per feed, and publishes the resulting policy on Stellar, where the
version history is public and every change is a transaction.

A parrot repeats what it hears. This one learns which voices to trust.

---

## Why hand-typed thresholds are wrong

Measured on Stellar **mainnet** on 2026-12-21 by simulated reads. Re-run them
yourself — `offchain/src/feeds.mjs` and the probes in `docs/` need no key and
cost nothing.

| What we measured | Value | What it breaks |
|---|---|---|
| XLM/USD, reflector-cex vs reflector-dex, 253 shared 5-min buckets over 21.1 h | median **8 bps**, p90 16, p99 25, max 30 | A 10 bps band would reject a large share of an ordinary day; a 100 bps band **never fired once in 21 hours**. Neither number was measured by whoever typed it. |
| Reflector resolution vs RedStone resolution | **300 s** vs **43 200 s** | 144×. One global staleness rule cannot serve both: 60 s discards every Reflector price, 12 h accepts an 11-hour-old RedStone price. |
| Reflector CEX `assets()` vs what it serves | 16 advertised, **4 return nothing** (DOT, MATIC, ATOM, DAI) | A guard that medians the advertised list silently averages in a zero. |
| reflector-dex quoting USDC, its own base asset | **265 buckets, one distinct value, flat for 22 h** | It is the constant 1.0, not a price. It looks like the most reliable feed in the set and carries no information at all. |

## How it is split

**Off-chain** (`offchain/`) reads the feeds, records what they do, and derives a
policy. Reading is free: every call is a simulated read needing no account and
no key.

**On-chain** (`contracts/guard/`) holds the live policy, enforces it, archives
every version, and refuses to install a candidate that is not clearly better.

The learner proposes; the contract decides. Nobody approves a promotion, and the
transaction hash is the receipt.

### The brake

A candidate must beat the incumbent by a margin, not merely tie it. The margin is
2% of the incumbent's score, floored at 5 and **capped at 250** — uncapped, a
strong incumbent would demand an impossible improvement and learning would stop.

A refusal is a returned outcome, never an error. Soroban rolls back storage when
a call errors, which would erase the refusal counter and its event along with it.

## Deployed now — Stellar testnet

| | |
|---|---|
| Guard contract | [`CAGKPFYPPZDWTQKCMVSV2GKPBEG3YAQCNMHTXOYHGNYHQVB63ECE3RF5`](https://stellar.expert/explorer/testnet/contract/CAGKPFYPPZDWTQKCMVSV2GKPBEG3YAQCNMHTXOYHGNYHQVB63ECE3RF5) |
| Deploy | [`fc622a61…`](https://stellar.expert/explorer/testnet/tx/fc622a61a6032cad644b28eb25765ee8e0e152df9b7f8e7dc16f2deb4d896948) |
| Policy v1 installed | [`2c342478…`](https://stellar.expert/explorer/testnet/tx/2c342478d90074a2eb12d4b7755c6a585432cfb5bbbf8ad869430682f0ee0178) |
| A refused candidate | [`a3c2d3a1…`](https://stellar.expert/explorer/testnet/tx/a3c2d3a1f3ac698d052637d0f2a8844841320028a42f3eb38223d12e2693f7aa) |

Policy **v1 is the hand-written baseline** — one 300-second staleness rule for
every feed, a 100 bps divergence band, quorum of 2. It is on chain so that the
thing the learner has to beat is public, and so a judge can read the comparison
rather than take our word for it.

## How to run

Needs Rust with the `wasm32v1-none` target, Stellar CLI 30.x, and Node 22.12+.

```
cargo test -p stellar-parrot-guard     # 17 tests, no network
stellar contract build                 # -> target/wasm32v1-none/release/
cd offchain && npm install
node src/feeds.mjs mainnet             # verify the registry against live contracts
node src/collect.mjs backfill mainnet 22
```

`src/feeds.mjs mainnet` re-reads every feed's own `decimals()` and `resolution()`
and compares them to what this repo claims. It takes no arguments and reads no
environment, so it passes or fails the same way for everyone.

## What is still weak

Honest status as of **2026-12-21**, the day the repo was started.

- **The learner is not written yet.** The contract enforces a policy and refuses
  bad candidates; nothing yet derives a policy from observations. Policy v1 on
  chain is hand-written, and its score is recorded as `0` because it has not been
  measured.
- **No measured results exist.** No prequential score, no held-out score, no
  baseline comparison. Nothing in this README claims a result, and nothing will
  until all three exist side by side.
- **Learning data is mainnet; enforcement is testnet.** Mainnet feeds carry real
  traffic, so that is where behaviour is measured. The contract runs on testnet.
  The two are different networks and we will keep saying so.
- **Rare failures may not happen in our window.** Eight days of observation may
  contain no genuine oracle break. The learner fits the *ordinary* behaviour of
  each feed. Anything involving injected faults will be labelled simulation and
  never reported as a measured result.
- **The brake's margin constants are chosen, not derived.** 2%, floor 5, cap 250
  are judgement calls.
- **An early claim here was overstated and has been corrected.** The first
  version of this README read "21 bps apart on a calm day" from a single live
  three-feed reading. Backfilling 21 hours showed the pairwise cex/dex median is
  **8 bps**, and that the 21 bps instant sat near the 96th percentile. One
  sample was not a typical day. The distribution replaced it.

## Licence

MIT.

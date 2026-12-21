# Day 1 — Stellar Hacks: Full Orbit

Deadline **2026-12-29 21:00 UTC+1**. Today 2026-12-21. **8 days.**

## Priced (playbook §2)

| Cost | Value |
|---|---|
| Entry | **$0** — free, online, no application, register on DoraHacks |
| Build | **$0** — testnet allowed; oracle reads are free RPC simulation; friendbot funds testnet |
| Payout | **XLM at CoinGecko rate on send day**, cash-equivalent. 1st $3,000 … 10th $400 |

Eligibility: 18+, not in CU/IR/KP/SY/sanctioned regions, crypto legal where you live.
Payout needs **Didit KYC** (government photo ID + live selfie) + W-8BEN, within 14 days of notice.

## Field

- **688 builds, 1,597 hackers.** Ten prizes. ~1.5% hit rate.
- **The build list is PRIVATE** ("Submissions are set private by the hackathon organizer"), so the
  playbook's lane survey cannot be run against the real field. Proxy used instead: the organizer's
  own "Already built (a lot)" list on the Ideas tab.

### Crowded lanes — organizer's own words, avoid
shielded pools and mixers · x402 paywalls · agent registries and marketplaces · ZK KYC gates ·
proof-of-reserves demos · Battleship or poker clones

### Judging
Working product 30 · Innovation 25 · Market fit 25 · Code quality 20.
"Judges will clone, build and run submissions." "Claims the judges can't confirm count as not done."
Ties broken on Working product. **Demo video optional.** Only work done 14–29 Dec is scored.

## On-chain verification (free simulated reads, mainnet, 2026-12-21)

Six oracle providers live on Stellar: Reflector, RedStone, Band, DIA, Pyth, Chainlink.

### Measured, not assumed

| Feed | decimals | resolution | assets |
|---|---|---|---|
| Reflector CEX `CAFJZQ…N34DLN` | 14 | **300 s** | 16 |
| Reflector DEX `CALI2B…B2PLE6M` | 14 | 300 s | 52 |
| Reflector FX `CBKGPW…YH4DXMCJZC` | 14 | 300 s | 24 (incl. NGN) |
| RedStone SEP-40 `CBMGLK…RJSR4WYRF` | 8 | **43200 s** | 23 |

**Three findings that make the project:**

1. **Live cross-feed disagreement.** XLM/USD at the same instant:
   Reflector CEX `$0.110764` · Reflector DEX `$0.110838` · RedStone `$0.110601`.
   Spread **0.214%** on a quiet market — wider than RedStone's own 0.01–0.5% deviation band.
2. **Advertised assets with no price.** Reflector CEX `assets()` lists 16; **DOT, MATIC, ATOM and DAI
   return NULL**. A guard that medians "everything in assets()" breaks on a quarter of the list.
3. **Cadence differs 144×.** Reflector buckets to 5-min boundaries (every asset read at age 4.4 min
   simultaneously); RedStone updates continuously (age 0.9 min). One global staleness constant is
   wrong for both: 60 s rejects every Reflector price; 12 h accepts an 11-hour-old RedStone price.

### Data availability
- `price(asset, timestamp)` retains **~22 h** at 5-min resolution (~264 points/asset). Confirmed:
  reads succeed at −18 h, return NULL at −23 h.
- `prices(asset, N)` caps at **~21 records** (NULL from N≥25).
- Backfill now: 92 series × ~264 ≈ **24k observations**, free. Plus ~2,300/series over 8 days of polling.

## Toolchain
Protocol 30 "Bell" on both networks. Stellar CLI 30.0.1, Soroban Rust SDK 30.0.0, JS SDK 17.4.0, Node 22.12+.
Local: Node v26.14.0 present. Rust absent — installing.

# Feed findings — mainnet, 2026-12-21

Every number here came from a simulated read against the live contract. No key,
no account, no cost. The scripts in `probes/` reproduce all of it; run them from
`offchain/` so they can resolve the SDK.

## What the contracts report about themselves

| Feed | Contract | decimals | resolution | assets() | history |
|---|---|---|---|---|---|
| reflector-cex | `CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN` | 14 | 300 s | 16 | yes |
| reflector-dex | `CALI2BYU2JE6WVRUFYTS6MSBNEHGJ35P4AVCZYF3B6QOE3QKOB2PLE6M` | 14 | 300 s | 52 | yes |
| reflector-fx | `CBKGPWGKSKZF52CFHMTRR23TBWTPMRDIYZ4O2P5VS65BMHYH4DXMCJZC` | 14 | 300 s | 24 | yes |
| redstone | `CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF` | 8 | 43 200 s | 23 | no |

## Retention

`price(asset, timestamp)` on reflector-cex returns a price at −18 h and `null`
at −23 h, so the window is roughly **22 hours** at 5-minute resolution: about
264 points per asset.

`prices(asset, N)` is not a way around it. It returns `N+1` records up to about
N=20 and `null` from N=25 — a much shallower cap than the retention window.
Backfill therefore walks `price()` bucket by bucket.

## Assets advertised but not served

`reflector-cex.assets()` lists 16. Four return no price: **DOT, MATIC, ATOM,
DAI**. The collector probes each advertised asset with `lastprice` before
committing to it, rather than trusting the list.

## Cross-feed spread

XLM/USD read at the same instant:

| Feed | Price | Age at read |
|---|---|---|
| reflector-cex | `$0.110764` | 4.4 min |
| reflector-dex | `$0.110838` | 4.4 min |
| redstone | `$0.110601` | 0.9 min |

Spread **21 bps** on an ordinary day.

Note the ages. Reflector buckets to 5-minute boundaries, so every asset reads at
the same age simultaneously; RedStone updates continuously. Age against a
wall clock means something different for each, which is why the policy carries a
`max_age` per feed instead of one constant.

## Divergence, measured over the retention window

Backfilled 2026-12-21: 1,795 rows, 21.1–22.0 h per series, 0 RPC failures.

Pairwise absolute difference on ticks where both feeds had published, in basis points:

Regenerate with `cd offchain && npm run divergence`. These came from an
uncommitted script before, so the headline table had no artifact behind it.

| Pair | ticks | median | p90 | p99 | max | over 100 bps |
|---|---|---|---|---|---|---|
| reflector-cex vs reflector-dex (XLM) | 1,284 | 8 | 17 | 25 | 30 | 0.0% |
| redstone vs reflector-cex (XLM) | 13 | 6 | 13 | 43 | 43 | 0.0% |
| redstone vs reflector-dex (XLM) | 13 | 24 | 30 | 42 | 42 | 0.0% |
| redstone vs reflector-cex (USDC) | 13 | 0 | 0 | 0 | 0 | 0.0% |

An earlier version of this table published a USDC row of 255 buckets, median 6,
p99 7. That row compared `reflector-cex` against `reflector-dex` quoting USDC —
which is that contract's own base asset, so the series is the constant 1.0. It
was not a divergence measurement at all. The real USDC pair has 13 ticks.

The two XLM Reflector feeds are also denominated differently — cex quotes
XLM/USD, dex quotes XLM/USDC — and the difference above is taken without
converting. USDC/USD sat about 6 bps off par across this window, so part of this
"divergence" is a persistent offset rather than noise.

A 100 bps divergence band — the common hand-typed value, and policy v1 here —
**did not fire once in 21 hours**. It is not protecting anything. A 10 bps band
would reject a large share of ordinary buckets. The usable band is somewhere
between: XLM's p99 is 25 bps. Note that the fitted band is **not identified** on
this data — nine values from 39 to 500 bps score identically. See RESULTS.md.

Note the measure. The 21 bps quoted from a single live reading was the spread
across *three* feeds at one instant; the table above is the *pairwise* cex/dex
difference across a full window. Both are true and they are not the same number.
The instant reading sat near this distribution's 96th percentile — it was not a
typical moment, and quoting it as one was wrong.

## A feed that is not a feed

`reflector-dex` quoting **USDC** returns 269 buckets with **one** distinct value,
flat across the whole 22 hours. USDC is that contract's base asset, so the series
is the constant 1.0.

By every naive health signal it is the best feed in the set: never stale, never
divergent, perfectly consistent. It carries no information. Any self-quote
against a feed's own base must be excluded before the learner sees it, or it will
learn that the most trustworthy source is the one that cannot say anything.

## Flat runs

Longest run of identical consecutive prices, as a liveness check:

| Series | longest flat run |
|---|---|
| reflector-cex XLM | 2 |
| reflector-cex BTC, ETH, USDC, EURC | 1 |
| reflector-dex XLM | 1 |
| reflector-dex USDC | **269** (the base-asset constant above) |

Reflector CEX updates nearly every bucket. The data is live, not a cached value
being re-served.

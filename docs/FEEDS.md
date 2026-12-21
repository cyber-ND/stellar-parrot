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

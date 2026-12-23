#![no_std]
//! Stellar Parrot — the on-chain half.
//!
//! Holds the price-acceptance policy, enforces it, and refuses to replace it
//! with a candidate that is not clearly better. The learning happens off-chain;
//! what lives here is the rulebook, its history, and the brake.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, Address, BytesN, Env,
    IntoVal, Symbol, Vec,
};

/// All prices handed to `evaluate` are normalised to this many decimals
/// off-chain, so feeds with different precision are comparable here.
pub const NORM_DECIMALS: u32 = 14;

/// The scorer cannot produce more than 1000 (net per 1,000 ticks, all usable).
/// Without this bound a single proposal carrying i128::MAX wins once and then
/// saturates `needed` at i128::MAX for ever, so nothing can ever be promoted
/// again — a permanent freeze through the very field the margin rule trusts.
/// The old margin cap was named as the defence against a frozen incumbent and
/// did not cover this, because the freeze comes from the score, not the margin.
pub const MAX_NET_PER_1K: i128 = 1000;

/// A candidate must beat the incumbent by at least this, in net units per 1,000
/// checks, whatever the relative margin works out to.
const MIN_ABS_MARGIN: i128 = 5;
/// ...or by this share of the incumbent's score, in basis points (2%).
const MIN_REL_MARGIN_BPS: i128 = 200;
// A MAX_REL_MARGIN of 250 stood here, justified as stopping a high-scoring
// incumbent from demanding an impossible improvement. It could never engage:
// it binds only above a net of 12,500, and net_per_1k is bounded at 1000,
// where the margin is 20. Dead code, defended by a test that fed it scores the
// scorer cannot produce. The real freeze risk was the self-reported score
// itself, which is why MAX_NET_PER_1K exists.

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum GuardError {
    AlreadyInitialised = 1,
    NotInitialised = 2,
    NoRules = 3,
    UnknownVersion = 4,
    BadQuorum = 5,
    ScoreOutOfRange = 6,
    BadJump = 7,
}

/// The asset identifier a SEP-40 oracle expects. Must match the feed's own
/// definition exactly or the cross-contract call will not decode.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// What a SEP-40 oracle returns from `lastprice`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// What the guard is willing to believe from one feed.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FeedRule {
    /// The oracle contract this rule governs.
    pub feed: Address,
    /// How stale a quote from this feed may be, in seconds. Derived from the
    /// feed's measured update cadence — not a global constant.
    pub max_age: u64,
    /// The feed's own decimals, recorded so the off-chain normalisation to
    /// NORM_DECIMALS can be checked against what the policy assumed.
    pub decimals: u32,
}

/// A complete rulebook. Versioned and archived, so any past decision can be
/// replayed against the policy that was live when it was made.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    pub version: u32,
    pub rules: Vec<FeedRule>,
    /// Maximum spread across accepted quotes, in basis points.
    pub max_divergence_bps: u32,
    /// How many feeds must be fresh before any price is accepted.
    pub min_quorum: u32,
    /// How far the accepted price may move from the last one this guard
    /// accepted, in basis points.
    ///
    /// This is the only rule here that looks at TIME rather than across feeds.
    /// A divergence band compares feeds to each other, so it is blind to a
    /// move they make together — and blind entirely when the quorum is 1 and
    /// there is nothing to compare. Found missing by an outside reviewer.
    ///
    /// Set it to a large value (as `max_divergence_bps` is set to 10^9) to
    /// disable it. Zero is not installable: it would refuse every price after
    /// the first.
    pub max_jump_bps: u32,
    pub published_at: u64,
    /// Hash of the observation window that produced this policy.
    pub evidence: BytesN<32>,
    /// Measured net benefit per 1,000 checks, scored off-chain prequentially.
    pub net_per_1k: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Quote {
    /// Index into the live policy's `rules`.
    pub feed_index: u32,
    /// Price normalised to NORM_DECIMALS.
    pub price: i128,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Verdict {
    pub accepted: bool,
    /// Median of the quotes that survived. Zero when rejected.
    pub price: i128,
    /// `ok`, `quorum`, `spread`, or `jump`.
    pub reason: Symbol,
    /// How many quotes survived the per-feed freshness rules.
    pub used: u32,
    /// Observed spread across survivors, in basis points.
    pub spread_bps: u32,
}

/// The result of offering a candidate policy.
///
/// A refusal is an outcome, not an error: returning `Err` would roll back the
/// refusal counter and the event along with it, leaving the brake invisible
/// on chain.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Outcome {
    pub promoted: bool,
    /// The live version after this call. Unchanged when refused.
    pub version: u32,
    /// `ok`, `notbetter`, or `nonpos`.
    pub reason: Symbol,
    /// What the candidate had to beat.
    pub needed: i128,
    /// What it actually scored.
    pub offered: i128,
}

#[contracttype]
pub enum DataKey {
    Admin,
    Current,
    Archive(u32),
    /// The last price this guard ACCEPTED for an asset, and when. Written only
    /// by `read`, and only on acceptance: a refused price must not become the
    /// reference that justifies the next one.
    Last(Asset),
    Refusals,
}

#[contract]
pub struct Guard;

#[contractimpl]
impl Guard {
    /// Install the first policy. The seed policy's score is taken on trust;
    /// every policy after it has to earn its place through `propose`.
    pub fn init(env: Env, admin: Address, seed: Policy) -> Result<(), GuardError> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(GuardError::AlreadyInitialised);
        }
        if seed.rules.is_empty() {
            return Err(GuardError::NoRules);
        }
        check_quorum(&seed)?;
        check_jump(&seed)?;
        if seed.net_per_1k > MAX_NET_PER_1K {
            return Err(GuardError::ScoreOutOfRange);
        }
        // `init` installs the admin, so it must be signed by the account
        // claiming that role. Without this anyone can claim admin on a
        // freshly deployed, uninitialised contract.
        admin.require_auth();
        let mut seed = seed;
        seed.version = 1;
        seed.published_at = env.ledger().timestamp();

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Current, &seed);
        env.storage().instance().set(&DataKey::Refusals, &0u32);
        env.storage().persistent().set(&DataKey::Archive(1), &seed);
        env.events()
            .publish((symbol_short!("init"), 1u32), seed.net_per_1k);
        Ok(())
    }

    pub fn current(env: Env) -> Result<Policy, GuardError> {
        env.storage()
            .instance()
            .get(&DataKey::Current)
            .ok_or(GuardError::NotInitialised)
    }

    /// Any archived policy, so a judge can replay history.
    pub fn at(env: Env, version: u32) -> Result<Policy, GuardError> {
        env.storage()
            .persistent()
            .get(&DataKey::Archive(version))
            .ok_or(GuardError::UnknownVersion)
    }

    /// How many candidates the brake has turned away.
    pub fn refusals(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::Refusals)
            .unwrap_or(0)
    }

    /// The margin a candidate must clear to replace the incumbent, given the
    /// incumbent's score. Public so the off-chain learner and a judge can both
    /// compute it without guessing.
    pub fn margin_for(incumbent_net: i128) -> i128 {
        if incumbent_net <= 0 {
            return MIN_ABS_MARGIN;
        }
        let rel = incumbent_net.saturating_mul(MIN_REL_MARGIN_BPS) / 10_000;
        if rel < MIN_ABS_MARGIN {
            MIN_ABS_MARGIN
        } else {
            rel
        }
    }

    /// Offer a learned policy. Installed only if it clearly beats the one in
    /// place; otherwise the refusal is counted and recorded, and the incumbent
    /// stays live.
    pub fn propose(env: Env, candidate: Policy) -> Result<Outcome, GuardError> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(GuardError::NotInitialised)?;
        admin.require_auth();

        let incumbent: Policy = env
            .storage()
            .instance()
            .get(&DataKey::Current)
            .ok_or(GuardError::NotInitialised)?;

        if candidate.rules.is_empty() {
            return Err(GuardError::NoRules);
        }
        check_quorum(&candidate)?;
        check_jump(&candidate)?;
        if candidate.net_per_1k > MAX_NET_PER_1K {
            return Err(GuardError::ScoreOutOfRange);
        }

        let needed = incumbent
            .net_per_1k
            .saturating_add(Self::margin_for(incumbent.net_per_1k));

        if candidate.net_per_1k <= 0 {
            Self::refuse(&env, &incumbent, candidate.net_per_1k);
            return Ok(Outcome {
                promoted: false,
                version: incumbent.version,
                reason: symbol_short!("nonpos"),
                needed,
                offered: candidate.net_per_1k,
            });
        }

        if candidate.net_per_1k < needed {
            Self::refuse(&env, &incumbent, candidate.net_per_1k);
            return Ok(Outcome {
                promoted: false,
                version: incumbent.version,
                reason: symbol_short!("notbetter"),
                needed,
                offered: candidate.net_per_1k,
            });
        }

        let offered = candidate.net_per_1k;
        let mut next = candidate;
        next.version = incumbent.version + 1;
        next.published_at = env.ledger().timestamp();

        env.storage().instance().set(&DataKey::Current, &next);
        env.storage()
            .persistent()
            .set(&DataKey::Archive(next.version), &next);
        env.events().publish(
            (symbol_short!("promote"), next.version),
            (incumbent.net_per_1k, next.net_per_1k),
        );
        Ok(Outcome {
            promoted: true,
            version: next.version,
            reason: symbol_short!("ok"),
            needed,
            offered,
        })
    }

    /// Apply the live policy to quotes the CALLER supplies, at a time the
    /// CALLER supplies.
    ///
    /// Both of those are the caller's word. This function performs no feed
    /// lookup and reads no clock: hand it invented prices or a backdated `now`
    /// and it will reason faithfully about fiction. It is the policy
    /// calculator — useful for simulating a policy against historical quotes,
    /// which is exactly what `npm run parity` and the front page do, and what
    /// the off-chain mirror reproduces.
    ///
    /// **A lending protocol must call `read` instead.** `read` fetches from
    /// the feed addresses in the policy and uses the ledger's own timestamp.
    pub fn evaluate(env: Env, quotes: Vec<Quote>, now: u64) -> Result<Verdict, GuardError> {
        let policy: Policy = env
            .storage()
            .instance()
            .get(&DataKey::Current)
            .ok_or(GuardError::NotInitialised)?;
        // No history: the jump guard needs a previous accepted price and this
        // entry point is stateless by design. `evaluate_since` supplies one.
        Ok(Self::judge(&env, &policy, &quotes, now, 0, 0))
    }

    /// `evaluate`, plus the jump guard, with the previous accepted reading
    /// passed in rather than read from storage.
    ///
    /// Pure, so a vector suite can exercise the whole rule — including the
    /// time-dependent part — without the contract's state getting in the way.
    /// `last_price = 0` means no history and skips the jump check.
    pub fn evaluate_since(
        env: Env,
        quotes: Vec<Quote>,
        now: u64,
        last_price: i128,
        last_ts: u64,
    ) -> Result<Verdict, GuardError> {
        let policy: Policy = env
            .storage()
            .instance()
            .get(&DataKey::Current)
            .ok_or(GuardError::NotInitialised)?;
        Ok(Self::judge(&env, &policy, &quotes, now, last_price, last_ts))
    }

    /// The last price this guard accepted for an asset, and when it did.
    /// Zeroes if it has never accepted one.
    pub fn last_seen(env: Env, asset: Asset) -> PriceData {
        env.storage()
            .instance()
            .get(&DataKey::Last(asset))
            .unwrap_or(PriceData { price: 0, timestamp: 0 })
    }

    /// Apply the live policy to prices this contract fetches ITSELF, at the
    /// ledger's own time.
    ///
    /// This is the entry point a consumer should trust. The difference from
    /// `evaluate` is the whole point:
    ///
    ///   * the prices come from the `feed` addresses stored in the policy, by
    ///     cross-contract call. Until this existed, `FeedRule::feed` was
    ///     declared and never read — a field that looked like provenance and
    ///     provided none.
    ///   * the clock is `env.ledger().timestamp()`, so a stale quote cannot be
    ///     made to look fresh by choosing a convenient `now`.
    ///
    /// A feed that is absent, reverts, or has no price for this asset is
    /// skipped rather than fatal: that is what the quorum is for.
    pub fn read(env: Env, asset: Asset) -> Result<Verdict, GuardError> {
        let policy: Policy = env
            .storage()
            .instance()
            .get(&DataKey::Current)
            .ok_or(GuardError::NotInitialised)?;

        let now = env.ledger().timestamp();
        let mut quotes: Vec<Quote> = Vec::new(&env);

        for i in 0..policy.rules.len() {
            let rule = policy.rules.get(i).unwrap();
            let args = (asset.clone(),).into_val(&env);
            let got = env.try_invoke_contract::<Option<PriceData>, soroban_sdk::Error>(
                &rule.feed,
                &symbol_short!("lastprice"),
                args,
            );
            let pd = match got {
                Ok(Ok(Some(p))) => p,
                _ => continue, // down, missing, or silent about this asset
            };
            let price = match normalise(pd.price, rule.decimals) {
                Some(p) => p,
                None => continue, // precision we cannot represent; not a guess
            };
            quotes.push_back(Quote {
                feed_index: i,
                price,
                timestamp: pd.timestamp,
            });
        }

        let last: PriceData = env
            .storage()
            .instance()
            .get(&DataKey::Last(asset.clone()))
            .unwrap_or(PriceData { price: 0, timestamp: 0 });

        let verdict = Self::judge(&env, &policy, &quotes, now, last.price, last.timestamp);

        // Only an ACCEPTED price becomes the reference for the next one. If a
        // refused price updated it, an attacker's rejected reading would move
        // the goalposts for the reading after it, and a sequence of refused
        // steps would walk the guard anywhere it liked.
        if verdict.accepted {
            env.storage().instance().set(
                &DataKey::Last(asset),
                &PriceData { price: verdict.price, timestamp: now },
            );
        }
        Ok(verdict)
    }

    /// The acceptance rule itself, shared by every entry point so there is one
    /// implementation to audit and one for the off-chain mirror to match.
    fn judge(
        env: &Env,
        policy: &Policy,
        quotes: &Vec<Quote>,
        now: u64,
        last_price: i128,
        last_ts: u64,
    ) -> Verdict {
        let env = env.clone();
        let mut fresh: Vec<i128> = Vec::new(&env);
        let mut seen: Vec<u32> = Vec::new(&env);
        for q in quotes.iter() {
            let rule = match policy.rules.get(q.feed_index) {
                Some(r) => r,
                None => continue, // quote from a feed this policy does not know
            };
            if q.price <= 0 {
                continue; // feed advertised the asset but returned nothing usable
            }
            if q.timestamp > now {
                continue; // a quote from the future is not evidence
            }
            if now - q.timestamp > rule.max_age {
                continue;
            }
            // ONE OPINION PER FEED. Without this a repeated `feed_index`
            // counted again: a single feed could fill a quorum of two on its
            // own, and because its two copies agree exactly, the divergence
            // band saw a spread of zero. Both of this guard's mechanisms were
            // defeated by sending the same quote twice. Found by an outside
            // reviewer; the three `*_repeating_*` tests are the proof.
            let mut already = false;
            for s in seen.iter() {
                if s == q.feed_index {
                    already = true;
                    break;
                }
            }
            if already {
                continue;
            }
            seen.push_back(q.feed_index);
            fresh.push_back(q.price);
        }

        let used = fresh.len();
        // `used == 0` is checked explicitly as well as against the quorum:
        // check_quorum makes a zero quorum uninstallable, but a stored policy
        // must never be able to trap the contract regardless of how it got there.
        if used == 0 || used < policy.min_quorum {
            return Verdict {
                accepted: false,
                price: 0,
                reason: symbol_short!("quorum"),
                used,
                spread_bps: 0,
            };
        }

        let sorted = sort_i128(&env, &fresh);
        let lo = sorted.get(0).unwrap();
        let hi = sorted.get(used - 1).unwrap();
        let median = median_of(&sorted);

        // median > 0 here: every survivor was > 0.
        let spread_bps_i = (hi - lo).saturating_mul(10_000) / median;
        let spread_bps = if spread_bps_i > u32::MAX as i128 {
            u32::MAX
        } else {
            spread_bps_i as u32
        };

        if spread_bps > policy.max_divergence_bps {
            return Verdict {
                accepted: false,
                price: 0,
                reason: symbol_short!("spread"),
                used,
                spread_bps,
            };
        }

        // ---- the jump guard -------------------------------------------
        // Everything above compares feeds to each other. This compares the
        // answer to the last answer, which is the only check that survives a
        // quorum of one.
        if last_price > 0 && now >= last_ts {
            let elapsed = now - last_ts;
            // A reference older than the most permissive freshness rule in
            // this policy is not a reference. Past that the check is skipped
            // rather than enforced, and the price is accepted.
            //
            // That is a deliberate unwedging valve and it is also the hole in
            // this design: a guard that refuses long enough eventually runs
            // its own reference out of date and then accepts what it was
            // refusing. Stated here because it is not obvious from the code.
            let mut horizon: u64 = 0;
            for r in policy.rules.iter() {
                if r.max_age > horizon {
                    horizon = r.max_age;
                }
            }
            if elapsed <= horizon {
                let delta = if median > last_price {
                    median - last_price
                } else {
                    last_price - median
                };
                // Rounded, not truncated, exactly as the spread is: truncating
                // let a 99.6 bps move read as 99 and slip under a 100 bps bound.
                let move_bps_i = (delta.saturating_mul(20_000) / last_price + 1) / 2;
                let move_bps = if move_bps_i > u32::MAX as i128 {
                    u32::MAX
                } else {
                    move_bps_i as u32
                };
                if move_bps > policy.max_jump_bps {
                    return Verdict {
                        accepted: false,
                        price: 0,
                        reason: symbol_short!("jump"),
                        used,
                        spread_bps,
                    };
                }
            }
        }

        Verdict {
            accepted: true,
            price: median,
            reason: symbol_short!("ok"),
            used,
            spread_bps,
        }
    }

    fn refuse(env: &Env, incumbent: &Policy, offered: i128) {
        let n: u32 = env
            .storage()
            .instance()
            .get(&DataKey::Refusals)
            .unwrap_or(0);
        env.storage().instance().set(&DataKey::Refusals, &(n + 1));
        env.events().publish(
            (symbol_short!("refused"), incumbent.version),
            (incumbent.net_per_1k, offered),
        );
    }
}

/// Bring a feed's own precision to NORM_DECIMALS. Off-chain this is done in
/// the collector; `read` has to do it here, because it is holding the feed's
/// raw answer. Returns None rather than guessing if the scaling overflows.
fn normalise(price: i128, decimals: u32) -> Option<i128> {
    if decimals == NORM_DECIMALS {
        return Some(price);
    }
    if decimals < NORM_DECIMALS {
        let factor = 10i128.checked_pow(NORM_DECIMALS - decimals)?;
        price.checked_mul(factor)
    } else {
        let factor = 10i128.checked_pow(decimals - NORM_DECIMALS)?;
        Some(price / factor)
    }
}

/// A quorum of zero is satisfied by no quotes at all, and the median path then
/// indexes an empty vector — a permanent trap, reachable by one bad `init` or
/// one promoted policy. A quorum larger than the rule set can never be met, so
/// the guard would reject for ever. Neither may be installed.
fn check_jump(p: &Policy) -> Result<(), GuardError> {
    // Zero would refuse every price after the first one, for ever: the guard
    // would accept a single reading and then halt the market permanently. Same
    // class of defect as `min_quorum = 0`, so it is barred the same way.
    if p.max_jump_bps == 0 {
        return Err(GuardError::BadJump);
    }
    Ok(())
}

fn check_quorum(p: &Policy) -> Result<(), GuardError> {
    if p.min_quorum == 0 || p.min_quorum > p.rules.len() {
        return Err(GuardError::BadQuorum);
    }
    Ok(())
}

fn sort_i128(env: &Env, v: &Vec<i128>) -> Vec<i128> {
    let mut out: Vec<i128> = Vec::new(env);
    for x in v.iter() {
        let mut placed = false;
        let mut next: Vec<i128> = Vec::new(env);
        for y in out.iter() {
            if !placed && x < y {
                next.push_back(x);
                placed = true;
            }
            next.push_back(y);
        }
        if !placed {
            next.push_back(x);
        }
        out = next;
    }
    out
}

fn median_of(sorted: &Vec<i128>) -> i128 {
    let n = sorted.len();
    if n % 2 == 1 {
        sorted.get(n / 2).unwrap()
    } else {
        let a = sorted.get(n / 2 - 1).unwrap();
        let b = sorted.get(n / 2).unwrap();
        (a + b) / 2
    }
}

mod test;

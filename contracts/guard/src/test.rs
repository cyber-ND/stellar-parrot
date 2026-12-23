#![cfg(test)]

use super::*;
use soroban_sdk::{testutils::Address as _, testutils::Ledger as _, Address, BytesN, Env, Vec};

const HOUR: u64 = 3600;
/// Large enough to disable the jump guard, the way `max_divergence_bps` is set
/// to 10^9 to disable the band. Tests that mean to exercise it say so.
const JUMP_OFF: u32 = 1_000_000_000;

fn setup(env: &Env, max_div_bps: u32, quorum: u32, net: i128) -> (GuardClient<'static>, Address) {
    let id = env.register(Guard, ());
    let client = GuardClient::new(env, &id);
    let admin = Address::generate(env);

    // Three feeds with deliberately different cadences, the way the real ones
    // behave: Reflector buckets to 5 minutes, RedStone heartbeats at 12 hours.
    let mut rules: Vec<FeedRule> = Vec::new(env);
    rules.push_back(FeedRule { feed: Address::generate(env), max_age: 600, decimals: 14 });
    rules.push_back(FeedRule { feed: Address::generate(env), max_age: 600, decimals: 14 });
    rules.push_back(FeedRule { feed: Address::generate(env), max_age: 13 * HOUR, decimals: 8 });

    let seed = Policy {
        version: 0,
        rules,
        max_divergence_bps: max_div_bps,
        min_quorum: quorum,
        max_jump_bps: JUMP_OFF,
        published_at: 0,
        evidence: BytesN::from_array(env, &[0u8; 32]),
        net_per_1k: net,
    };
    // mocked for this call only: the tests that assert init and propose
    // require a signature must not inherit a blanket mock
    client.mock_all_auths().init(&admin, &seed);
    (client, admin)
}

fn q(feed_index: u32, price: i128, timestamp: u64) -> Quote {
    Quote { feed_index, price, timestamp }
}

#[test]
fn accepts_three_agreeing_fresh_quotes() {
    let env = Env::default();
    let (client, _) = setup(&env, 100, 2, 100);
    let now = 1_000_000u64;

    // The real XLM spread measured on mainnet: 0.110764 / 0.110838 / 0.110601.
    let mut quotes: Vec<Quote> = Vec::new(&env);
    quotes.push_back(q(0, 11_076_363_868_028, now - 264));
    quotes.push_back(q(1, 11_083_800_000_000, now - 264));
    quotes.push_back(q(2, 11_060_100_000_000, now - 54));

    let v = client.evaluate(&quotes, &now);
    assert!(v.accepted);
    assert_eq!(v.used, 3);
    assert_eq!(v.price, 11_076_363_868_028); // median of the three
    // 0.214% spread == 21 bps, under the 100 bps band.
    assert_eq!(v.spread_bps, 21);
}

#[test]
fn a_tight_divergence_band_rejects_an_ordinary_day() {
    // The same real quotes under a hand-typed 10 bps band: this is the
    // mis-tuning the project exists to show.
    let env = Env::default();
    let (client, _) = setup(&env, 10, 2, 100);
    let now = 1_000_000u64;

    let mut quotes: Vec<Quote> = Vec::new(&env);
    quotes.push_back(q(0, 11_076_363_868_028, now - 264));
    quotes.push_back(q(1, 11_083_800_000_000, now - 264));
    quotes.push_back(q(2, 11_060_100_000_000, now - 54));

    let v = client.evaluate(&quotes, &now);
    assert!(!v.accepted);
    assert_eq!(v.reason, symbol_short!("spread"));
}

#[test]
fn per_feed_ages_keep_a_slow_feed_that_one_global_rule_would_bin() {
    let env = Env::default();
    let (client, _) = setup(&env, 100, 2, 100);
    let now = 1_000_000u64;

    // Feed 2 is 6 hours old. Its own rule allows 13 hours, so it survives;
    // a single 600-second rule for every feed would have thrown it away.
    let mut quotes: Vec<Quote> = Vec::new(&env);
    quotes.push_back(q(0, 11_076_000_000_000, now - 300));
    quotes.push_back(q(2, 11_070_000_000_000, now - 6 * HOUR));

    let v = client.evaluate(&quotes, &now);
    assert!(v.accepted);
    assert_eq!(v.used, 2);
}

#[test]
fn stale_beyond_its_own_rule_is_dropped() {
    let env = Env::default();
    let (client, _) = setup(&env, 100, 2, 100);
    let now = 1_000_000u64;

    let mut quotes: Vec<Quote> = Vec::new(&env);
    quotes.push_back(q(0, 11_076_000_000_000, now - 300));
    quotes.push_back(q(1, 11_080_000_000_000, now - 900)); // over its 600s rule
    quotes.push_back(q(2, 11_070_000_000_000, now - 14 * HOUR)); // over its 13h rule

    let v = client.evaluate(&quotes, &now);
    assert!(!v.accepted);
    assert_eq!(v.reason, symbol_short!("quorum"));
    assert_eq!(v.used, 1);
}

#[test]
fn a_feed_that_advertises_an_asset_but_returns_nothing_is_skipped() {
    // DOT, MATIC, ATOM and DAI are listed by Reflector's assets() and return
    // no price. A zero must never reach the median.
    let env = Env::default();
    let (client, _) = setup(&env, 100, 2, 100);
    let now = 1_000_000u64;

    let mut quotes: Vec<Quote> = Vec::new(&env);
    quotes.push_back(q(0, 0, now - 60));
    quotes.push_back(q(1, 11_080_000_000_000, now - 60));

    let v = client.evaluate(&quotes, &now);
    assert!(!v.accepted);
    assert_eq!(v.used, 1);
    assert_eq!(v.reason, symbol_short!("quorum"));
}

#[test]
fn a_quote_from_the_future_is_not_evidence() {
    let env = Env::default();
    let (client, _) = setup(&env, 100, 1, 100);
    let now = 1_000_000u64;

    let mut quotes: Vec<Quote> = Vec::new(&env);
    quotes.push_back(q(0, 11_076_000_000_000, now + 300));

    let v = client.evaluate(&quotes, &now);
    assert!(!v.accepted);
    assert_eq!(v.used, 0);
}

#[test]
fn quotes_from_an_unknown_feed_are_ignored() {
    let env = Env::default();
    let (client, _) = setup(&env, 100, 1, 100);
    let now = 1_000_000u64;

    let mut quotes: Vec<Quote> = Vec::new(&env);
    quotes.push_back(q(99, 11_076_000_000_000, now - 60));

    let v = client.evaluate(&quotes, &now);
    assert_eq!(v.used, 0);
}

// ---- the brake ----

fn candidate(env: &Env, client: &GuardClient, net: i128) -> Policy {
    let mut p = client.current();
    p.net_per_1k = net;
    p.evidence = BytesN::from_array(env, &[7u8; 32]);
    p
}

#[test]
fn promotes_a_clearly_better_candidate() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = setup(&env, 100, 2, 100);

    // Incumbent 100 -> margin is 2% capped, so 5 (the absolute floor) wins; need 105.
    let o = client.propose(&candidate(&env, &client, 140));
    assert!(o.promoted);
    assert_eq!(o.version, 2);
    assert_eq!(o.needed, 105);
    assert_eq!(client.current().net_per_1k, 140);
    assert_eq!(client.refusals(), 0);
}

#[test]
fn refuses_a_candidate_that_is_merely_equal() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = setup(&env, 100, 2, 100);

    let o = client.propose(&candidate(&env, &client, 100));
    assert!(!o.promoted);
    assert_eq!(o.reason, symbol_short!("notbetter"));
    assert_eq!(client.current().version, 1); // unchanged
    assert_eq!(client.current().net_per_1k, 100); // incumbent still live
    // The refusal survives the call, which it would not if this returned Err.
    assert_eq!(client.refusals(), 1);
}

#[test]
fn refuses_a_candidate_inside_the_margin() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = setup(&env, 100, 2, 100);

    // Needs 105; 104 is better but not clearly better.
    let o = client.propose(&candidate(&env, &client, 104));
    assert!(!o.promoted);
    assert_eq!(o.needed, 105);
    assert_eq!(o.offered, 104);
    assert_eq!(client.refusals(), 1);
}

#[test]
fn refuses_a_candidate_that_loses_money() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = setup(&env, 100, 2, 100);

    let o = client.propose(&candidate(&env, &client, -40));
    assert!(!o.promoted);
    assert_eq!(o.reason, symbol_short!("nonpos"));
    assert_eq!(client.refusals(), 1);
}


#[test]
fn the_margin_never_falls_below_the_absolute_floor() {
    assert_eq!(Guard::margin_for(1), MIN_ABS_MARGIN);
    assert_eq!(Guard::margin_for(0), MIN_ABS_MARGIN);
    assert_eq!(Guard::margin_for(-500), MIN_ABS_MARGIN);
}

#[test]
fn history_is_replayable() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = setup(&env, 100, 2, 100);
    env.ledger().set_timestamp(5_000);
    assert!(client.propose(&candidate(&env, &client, 200)).promoted);

    assert_eq!(client.at(&1).net_per_1k, 100);
    assert_eq!(client.at(&2).net_per_1k, 200);
    assert_eq!(client.at(&2).published_at, 5_000);
    assert_eq!(client.try_at(&99), Err(Ok(GuardError::UnknownVersion)));
}

#[test]
fn cannot_initialise_twice() {
    let env = Env::default();
    let (client, _) = setup(&env, 100, 2, 100);
    let admin = Address::generate(&env);
    let seed = client.current();
    assert_eq!(client.try_init(&admin, &seed), Err(Ok(GuardError::AlreadyInitialised)));
}

#[test]
fn median_is_the_middle_not_the_mean() {
    // A mean would let one wild feed drag the price; the median must not.
    let env = Env::default();
    let (client, _) = setup(&env, 100_000, 3, 100);
    let now = 1_000_000u64;

    let mut quotes: Vec<Quote> = Vec::new(&env);
    quotes.push_back(q(0, 11_000_000_000_000, now - 60));
    quotes.push_back(q(1, 11_100_000_000_000, now - 60));
    quotes.push_back(q(2, 99_000_000_000_000, now - 60)); // a feed gone mad

    let v = client.evaluate(&quotes, &now);
    assert_eq!(v.price, 11_100_000_000_000);
}

#[test]
fn refusals_accumulate_and_never_disturb_the_incumbent() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = setup(&env, 100, 2, 100);

    for net in [10i128, 100, 104, -5, 0] {
        let o = client.propose(&candidate(&env, &client, net));
        assert!(!o.promoted, "net {} should not promote", net);
    }
    assert_eq!(client.refusals(), 5);
    assert_eq!(client.current().version, 1);
    assert_eq!(client.current().net_per_1k, 100);

    // and the brake still lets a real improvement through afterwards
    assert!(client.propose(&candidate(&env, &client, 300)).promoted);
    assert_eq!(client.current().version, 2);
}

// ---- defects found by an outside audit, reproduced as tests ----

#[test]
fn quorum_zero_must_not_be_installable() {
    // With min_quorum = 0 and no surviving quotes, `used < min_quorum` is
    // false, and the median path then indexes an empty Vec. A single bad init
    // or one promoted policy would brick the guard permanently.
    let env = Env::default();
    let id = env.register(Guard, ());
    let client = GuardClient::new(&env, &id);
    let admin = Address::generate(&env);

    let mut rules: Vec<FeedRule> = Vec::new(&env);
    rules.push_back(FeedRule { feed: Address::generate(&env), max_age: 600, decimals: 14 });
    let seed = Policy {
        version: 0, rules, max_divergence_bps: 100, min_quorum: 0, published_at: 0, max_jump_bps: JUMP_OFF,
        evidence: BytesN::from_array(&env, &[0u8; 32]), net_per_1k: 100,
    };
    assert_eq!(client.try_init(&admin, &seed), Err(Ok(GuardError::BadQuorum)));
}

#[test]
fn quorum_zero_cannot_arrive_by_promotion_either() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = setup(&env, 100, 2, 100);
    let mut bad = client.current();
    bad.min_quorum = 0;
    bad.net_per_1k = 10_000;
    let o = client.try_propose(&bad);
    assert_eq!(o, Err(Ok(GuardError::BadQuorum)));
    assert_eq!(client.current().min_quorum, 2);
}

#[test]
fn propose_requires_the_admin_signature() {
    // No test covered authorization at all, so deleting require_auth left the
    // whole suite green.
    let env = Env::default();
    let (client, _) = setup(&env, 100, 2, 100);
    let mut cand = client.current();
    cand.net_per_1k = 900;
    // auths are NOT mocked here
    assert!(client.try_propose(&cand).is_err());
}

#[test]
fn max_age_boundary_is_inclusive_on_both_sides() {
    // `> max_age` vs `>= max_age` passed the suite unnoticed.
    let env = Env::default();
    let (client, _) = setup(&env, 10_000, 1, 100);
    let now = 1_000_000u64;
    let mut at: Vec<Quote> = Vec::new(&env);
    at.push_back(q(0, 11_000_000_000_000, now - 600)); // exactly max_age
    assert_eq!(client.evaluate(&at, &now).used, 1, "a quote exactly at max_age must survive");

    let mut past: Vec<Quote> = Vec::new(&env);
    past.push_back(q(0, 11_000_000_000_000, now - 601));
    assert_eq!(client.evaluate(&past, &now).used, 0, "one second past max_age must not");
}

#[test]
fn divergence_boundary_is_inclusive_on_both_sides() {
    // The parity vectors never produced spread_bps == the band exactly, so an
    // off-by-one here survived both suites.
    let env = Env::default();
    let (client, _) = setup(&env, 100, 2, 100);
    let now = 1_000_000u64;

    // 10_000 and 10_101 -> median 10_050, spread = 101*10000/10050 = 100 exactly
    let mut at: Vec<Quote> = Vec::new(&env);
    at.push_back(q(0, 10_000, now - 60));
    at.push_back(q(1, 10_101, now - 60));
    let v = client.evaluate(&at, &now);
    assert_eq!(v.spread_bps, 100);
    assert!(v.accepted, "spread exactly at the band must be accepted");

    let mut over: Vec<Quote> = Vec::new(&env);
    over.push_back(q(0, 10_000, now - 60));
    over.push_back(q(1, 10_103, now - 60));
    let w = client.evaluate(&over, &now);
    assert_eq!(w.spread_bps, 102);
    assert!(!w.accepted, "one bp over the band must be rejected");
}

#[test]
fn the_relative_margin_rate_is_exercised_in_its_reachable_range() {
    // net_per_1k cannot exceed 1000 by construction, so MAX_REL_MARGIN (which
    // binds only above 12,500) is unreachable. The 2% rate is what actually
    // governs, and nothing tested it.
    assert_eq!(Guard::margin_for(250), 5);    // 2% of 250 = 5, equals the floor
    assert_eq!(Guard::margin_for(500), 10);
    assert_eq!(Guard::margin_for(1000), 20);  // the best score the scorer can produce
    assert_eq!(Guard::margin_for(750), 15);
}

#[test]
fn an_empty_rule_set_cannot_be_promoted() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = setup(&env, 100, 2, 100);
    let mut bad = client.current();
    bad.rules = Vec::new(&env);
    bad.net_per_1k = 10_000;
    assert_eq!(client.try_propose(&bad), Err(Ok(GuardError::NoRules)));
}

#[test]
fn a_score_above_what_the_scorer_can_produce_is_rejected() {
    // i128::MAX promoted once makes `needed` saturate at i128::MAX for ever,
    // freezing learning permanently through the field the margin rule trusts.
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = setup(&env, 100, 2, 100);
    let mut cand = client.current();
    cand.net_per_1k = i128::MAX;
    assert_eq!(client.try_propose(&cand), Err(Ok(GuardError::ScoreOutOfRange)));
    cand.net_per_1k = MAX_NET_PER_1K + 1;
    assert_eq!(client.try_propose(&cand), Err(Ok(GuardError::ScoreOutOfRange)));
    // and the ceiling itself still works
    cand.net_per_1k = MAX_NET_PER_1K;
    assert!(client.try_propose(&cand).is_ok());
    assert_eq!(client.current().net_per_1k, MAX_NET_PER_1K);
}

#[test]
fn init_requires_the_admin_to_sign() {
    // Anyone could call init on a freshly deployed contract and install
    // themselves as admin.
    let env = Env::default();
    let id = env.register(Guard, ());
    let client = GuardClient::new(&env, &id);
    let admin = Address::generate(&env);
    let mut rules: Vec<FeedRule> = Vec::new(&env);
    rules.push_back(FeedRule { feed: Address::generate(&env), max_age: 600, decimals: 14 });
    let seed = Policy {
        version: 0, rules, max_divergence_bps: 100, min_quorum: 1, published_at: 0, max_jump_bps: JUMP_OFF,
        evidence: BytesN::from_array(&env, &[0u8; 32]), net_per_1k: 100,
    };
    // auths NOT mocked
    assert!(client.try_init(&admin, &seed).is_err());
}

// --- fourth audit. Fifty mutations to lib.rs; eight survived all 25 tests.
// These three cover the survivors with real consequences.

#[test]
fn a_quorum_larger_than_the_rule_set_must_not_be_installable() {
    // The twin of the quorum-zero DoS, and it had no test at all. Quorum 3 over
    // 2 rules can never be met, so `evaluate` refuses for ever: the same
    // permanent brick, arriving through the opposite end of the check. The
    // code defended it; nothing proved the defence was there.
    let env = Env::default();
    let id = env.register(Guard, ());
    let client = GuardClient::new(&env, &id);
    let admin = Address::generate(&env);

    let mut rules: Vec<FeedRule> = Vec::new(&env);
    rules.push_back(FeedRule { feed: Address::generate(&env), max_age: 600, decimals: 14 });
    rules.push_back(FeedRule { feed: Address::generate(&env), max_age: 600, decimals: 14 });
    let seed = Policy {
        version: 0, rules, max_divergence_bps: 100, min_quorum: 3, published_at: 0, max_jump_bps: JUMP_OFF,
        evidence: BytesN::from_array(&env, &[0u8; 32]), net_per_1k: 100,
    };
    env.mock_all_auths();
    assert_eq!(client.try_init(&admin, &seed), Err(Ok(GuardError::BadQuorum)));
}

#[test]
fn a_quorum_larger_than_the_rule_set_cannot_arrive_by_promotion_either() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = setup(&env, 100, 2, 100);
    let mut bad = client.current();
    bad.min_quorum = bad.rules.len() + 1;
    bad.net_per_1k = 900;
    assert_eq!(client.try_propose(&bad), Err(Ok(GuardError::BadQuorum)));
    assert_eq!(client.current().version, 1, "the incumbent must be untouched");
}

#[test]
fn the_promotion_boundary_is_exact_at_needed_not_merely_above_the_incumbent() {
    // `margin_for` turns an incumbent of 100 into a requirement of 105.
    // A candidate at exactly 105 must promote; 104 must not. The old suite
    // only tested equal-to-INCUMBENT, so `< needed` could become `<= needed`
    // and nothing noticed — while the off-chain mirror uses `>= needed`.
    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = setup(&env, 100, 2, 100);
    assert_eq!(client.margin_for(&100), 5);

    let mut just_under = client.current();
    just_under.net_per_1k = 104;
    assert_eq!(client.propose(&just_under).promoted, false, "104 is below the 105 needed");
    assert_eq!(client.current().version, 1);

    let mut exactly = client.current();
    exactly.net_per_1k = 105;
    assert_eq!(client.propose(&exactly).promoted, true, "105 meets the margin exactly");
    assert_eq!(client.current().version, 2);
}

// ---------------------------------------------------------------------------
// Four holes an outside reviewer found in `evaluate`, written as tests before
// anything was changed. Each one FAILED on the code as published.
// ---------------------------------------------------------------------------

#[test]
fn one_feed_must_not_be_able_to_fill_the_quorum_by_repeating_itself() {
    let env = Env::default();
    let (client, _) = setup(&env, 100, 2, 100);
    let now = 1_000_000u64;

    // The same feed, twice. Quorum is 2. Nothing else is supplied.
    let mut quotes: Vec<Quote> = Vec::new(&env);
    quotes.push_back(q(0, 11_076_363_868_028, now - 60));
    quotes.push_back(q(0, 11_076_363_868_028, now - 60));

    let v = client.evaluate(&quotes, &now);
    assert_eq!(v.used, 1, "a repeated feed must count once");
    assert!(!v.accepted, "one feed cannot satisfy a quorum of two");
    assert_eq!(v.reason, symbol_short!("quorum"));
}

#[test]
fn repeating_a_feed_must_not_collapse_the_spread_either() {
    let env = Env::default();
    let (client, _) = setup(&env, 50, 2, 100);
    let now = 1_000_000u64;

    // Two feeds 200 bps apart — well outside the 50 bps band — plus a third
    // quote duplicating the low one. Counting the duplicate drags the median
    // down and is the shape of a cheap price-pin.
    let mut quotes: Vec<Quote> = Vec::new(&env);
    quotes.push_back(q(0, 10_000_000_000_000, now - 60));
    quotes.push_back(q(0, 10_000_000_000_000, now - 60));
    quotes.push_back(q(1, 10_200_000_000_000, now - 60));

    let v = client.evaluate(&quotes, &now);
    assert_eq!(v.used, 2, "the duplicate must not become a third opinion");
    assert!(!v.accepted, "200 bps apart must still breach a 50 bps band");
}

#[test]
fn the_first_fresh_quote_from_a_feed_is_the_one_that_counts() {
    let env = Env::default();
    let (client, _) = setup(&env, 100, 1, 100);
    let now = 1_000_000u64;

    // A stale duplicate must not displace the fresh quote that came first,
    // and must not be silently dropped in a way that loses the feed entirely.
    let mut quotes: Vec<Quote> = Vec::new(&env);
    quotes.push_back(q(0, 11_000_000_000_000, now - 60));
    quotes.push_back(q(0, 99_000_000_000_000, now - 599));

    let v = client.evaluate(&quotes, &now);
    assert!(v.accepted);
    assert_eq!(v.used, 1);
    assert_eq!(v.price, 11_000_000_000_000);
}

// ---------------------------------------------------------------------------
// `read` — the entry point that fetches prices itself. These tests exist to
// prove the two things `evaluate` could never prove: that the stored feed
// address is actually called, and that the clock is the ledger's, not the
// caller's.
// ---------------------------------------------------------------------------

#[contract]
pub struct MockOracle;

#[contractimpl]
impl MockOracle {
    pub fn arm(env: Env, price: i128, timestamp: u64) {
        env.storage().instance().set(&symbol_short!("p"), &(price, timestamp));
    }
    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        let _ = asset;
        env.storage()
            .instance()
            .get::<Symbol, (i128, u64)>(&symbol_short!("p"))
            .map(|(price, timestamp)| PriceData { price, timestamp })
    }
}

/// A feed that is listed in the policy and answers nothing for this asset.
#[contract]
pub struct SilentOracle;

#[contractimpl]
impl SilentOracle {
    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        let _ = (env, asset);
        None
    }
}

/// A feed that is broken. It must not be able to take the guard down with it.
#[contract]
pub struct AngryOracle;

#[contractimpl]
impl AngryOracle {
    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        let _ = (env, asset);
        panic!("this feed is having a bad day");
    }
}

/// Install a policy whose rules point at real, callable oracle contracts.
fn setup_read(
    env: &Env,
    feeds: &[(Address, u32)], // (oracle address, its own decimals)
    max_div_bps: u32,
    quorum: u32,
) -> GuardClient<'static> {
    let id = env.register(Guard, ());
    let client = GuardClient::new(env, &id);
    let admin = Address::generate(env);

    let mut rules: Vec<FeedRule> = Vec::new(env);
    for (addr, decimals) in feeds {
        rules.push_back(FeedRule {
            feed: addr.clone(),
            max_age: 600,
            decimals: *decimals,
        });
    }
    let seed = Policy {
        version: 0,
        rules,
        max_divergence_bps: max_div_bps,
        min_quorum: quorum,
        max_jump_bps: JUMP_OFF,
        published_at: 0,
        evidence: BytesN::from_array(env, &[0u8; 32]),
        net_per_1k: 100,
    };
    client.mock_all_auths().init(&admin, &seed);
    client
}

fn xlm(env: &Env) -> Asset {
    Asset::Other(symbol_short!("XLM"))
}

#[test]
fn read_fetches_from_the_feed_addresses_in_the_policy() {
    let env = Env::default();
    env.ledger().set_timestamp(1_000_000);

    let a = env.register(MockOracle, ());
    let b = env.register(MockOracle, ());
    MockOracleClient::new(&env, &a).arm(&11_000_000_000_000, &(1_000_000 - 60));
    MockOracleClient::new(&env, &b).arm(&11_020_000_000_000, &(1_000_000 - 60));

    let client = setup_read(&env, &[(a, 14), (b, 14)], 100, 2);
    let v = client.read(&xlm(&env));

    assert!(v.accepted, "two fresh agreeing feeds must be accepted");
    assert_eq!(v.used, 2, "both stored addresses must have been called");
    assert_eq!(v.price, 11_010_000_000_000, "median of what the feeds said");
}

#[test]
fn read_uses_the_ledgers_clock_so_a_stale_feed_cannot_be_made_fresh() {
    let env = Env::default();
    env.ledger().set_timestamp(1_000_000);

    // Both feeds last published 2 hours ago, against a 600 s max_age.
    let a = env.register(MockOracle, ());
    let b = env.register(MockOracle, ());
    MockOracleClient::new(&env, &a).arm(&11_000_000_000_000, &(1_000_000 - 7200));
    MockOracleClient::new(&env, &b).arm(&11_020_000_000_000, &(1_000_000 - 7200));

    let client = setup_read(&env, &[(a.clone(), 14), (b.clone(), 14)], 100, 1);

    let v = client.read(&xlm(&env));
    assert!(!v.accepted, "two-hour-old prices are not fresh");
    assert_eq!(v.used, 0);

    // The same data through `evaluate`, with a `now` of the caller's choosing,
    // is accepted — which is exactly why a consumer must not use `evaluate`.
    let mut quotes: Vec<Quote> = Vec::new(&env);
    quotes.push_back(q(0, 11_000_000_000_000, 1_000_000 - 7200));
    quotes.push_back(q(1, 11_020_000_000_000, 1_000_000 - 7200));
    let lied = client.evaluate(&quotes, &(1_000_000 - 7200 + 60));
    assert!(lied.accepted, "evaluate believes the clock it is handed");

    // And `read` cannot be talked into it, because there is no clock argument.
    let still = client.read(&xlm(&env));
    assert!(!still.accepted);
}

#[test]
fn a_feed_that_is_silent_or_broken_is_skipped_not_fatal() {
    let env = Env::default();
    env.ledger().set_timestamp(1_000_000);

    let good = env.register(MockOracle, ());
    MockOracleClient::new(&env, &good).arm(&11_000_000_000_000, &(1_000_000 - 60));
    let silent = env.register(SilentOracle, ());
    let angry = env.register(AngryOracle, ());

    let client = setup_read(&env, &[(good, 14), (silent, 14), (angry, 14)], 100, 1);
    let v = client.read(&xlm(&env));

    assert!(v.accepted, "one healthy feed still satisfies a quorum of one");
    assert_eq!(v.used, 1, "the silent and the broken feed are simply absent");
    assert_eq!(v.price, 11_000_000_000_000);
}

#[test]
fn a_quorum_the_live_feeds_cannot_meet_refuses_rather_than_inventing_one() {
    let env = Env::default();
    env.ledger().set_timestamp(1_000_000);

    let good = env.register(MockOracle, ());
    MockOracleClient::new(&env, &good).arm(&11_000_000_000_000, &(1_000_000 - 60));
    let silent = env.register(SilentOracle, ());

    let client = setup_read(&env, &[(good, 14), (silent, 14)], 100, 2);
    let v = client.read(&xlm(&env));

    assert!(!v.accepted);
    assert_eq!(v.used, 1);
    assert_eq!(v.reason, symbol_short!("quorum"));
}

#[test]
fn read_normalises_each_feeds_own_decimals_before_comparing_them() {
    let env = Env::default();
    env.ledger().set_timestamp(1_000_000);

    // The same price, 0.11, expressed at 14 decimals and at 8. Compared raw
    // they differ by a factor of a million and no band would pass them.
    let wide = env.register(MockOracle, ());
    let narrow = env.register(MockOracle, ());
    MockOracleClient::new(&env, &wide).arm(&11_000_000_000_000, &(1_000_000 - 60));
    MockOracleClient::new(&env, &narrow).arm(&11_000_000, &(1_000_000 - 60));

    let client = setup_read(&env, &[(wide, 14), (narrow, 8)], 10, 2);
    let v = client.read(&xlm(&env));

    assert!(v.accepted, "the same price at two precisions must agree");
    assert_eq!(v.spread_bps, 0);
    assert_eq!(v.price, 11_000_000_000_000);
}

#[test]
fn read_still_refuses_feeds_that_genuinely_disagree() {
    let env = Env::default();
    env.ledger().set_timestamp(1_000_000);

    let a = env.register(MockOracle, ());
    let b = env.register(MockOracle, ());
    MockOracleClient::new(&env, &a).arm(&11_000_000_000_000, &(1_000_000 - 60));
    MockOracleClient::new(&env, &b).arm(&13_000_000_000_000, &(1_000_000 - 60)); // ~1800 bps

    let client = setup_read(&env, &[(a, 14), (b, 14)], 100, 2);
    let v = client.read(&xlm(&env));

    assert!(!v.accepted);
    assert_eq!(v.reason, symbol_short!("spread"));
    assert_eq!(v.used, 2);
}

// ---------------------------------------------------------------------------
// The jump guard. Finding 4 of the outside review: with a quorum of 1 there is
// nothing to compare a price against, so a single feed's 100x move sails
// through. This is the only rule here that looks backwards in time.
// ---------------------------------------------------------------------------

fn setup_jump(env: &Env, max_jump_bps: u32, quorum: u32) -> (GuardClient<'static>, Address) {
    let id = env.register(Guard, ());
    let client = GuardClient::new(env, &id);
    let admin = Address::generate(env);
    let mut rules: Vec<FeedRule> = Vec::new(env);
    rules.push_back(FeedRule { feed: Address::generate(env), max_age: 600, decimals: 14 });
    rules.push_back(FeedRule { feed: Address::generate(env), max_age: 600, decimals: 14 });
    let seed = Policy {
        version: 0,
        rules,
        max_divergence_bps: 100,
        min_quorum: quorum,
        max_jump_bps,
        published_at: 0,
        evidence: BytesN::from_array(env, &[0u8; 32]),
        net_per_1k: 100,
    };
    client.mock_all_auths().init(&admin, &seed);
    (client, admin)
}

#[test]
fn a_hundredfold_move_on_a_single_feed_is_refused() {
    let env = Env::default();
    let (client, _) = setup_jump(&env, 100, 1); // 1% bound, quorum of one
    let now = 1_000_000u64;

    let mut quotes: Vec<Quote> = Vec::new(&env);
    quotes.push_back(q(0, 1_100_000_000_000_000, now - 60)); // 100x of 0.11

    // With no history this is simply accepted: nothing to compare it to.
    let first = client.evaluate_since(&quotes, &now, &0, &0);
    assert!(first.accepted, "the first reading has no reference");

    // Given the price this guard accepted a minute ago, it is refused.
    let v = client.evaluate_since(&quotes, &now, &11_000_000_000_000, &(now - 60));
    assert!(!v.accepted);
    assert_eq!(v.reason, symbol_short!("jump"));
    assert_eq!(v.used, 1, "the quote was fresh and counted; the move is the problem");
}

#[test]
fn an_ordinary_move_is_not_refused() {
    let env = Env::default();
    let (client, _) = setup_jump(&env, 100, 1);
    let now = 1_000_000u64;

    // 41 bps — the largest five-minute step measured on XLM in this dataset.
    let mut quotes: Vec<Quote> = Vec::new(&env);
    quotes.push_back(q(0, 11_045_100_000_000, now - 60));

    let v = client.evaluate_since(&quotes, &now, &11_000_000_000_000, &(now - 60));
    assert!(v.accepted, "a real market move must not halt the feed");
    assert_eq!(v.price, 11_045_100_000_000);
}

#[test]
fn the_jump_boundary_is_exact_and_rounds_rather_than_truncates() {
    let env = Env::default();
    let (client, _) = setup_jump(&env, 100, 1);
    let now = 1_000_000u64;
    let last = 10_000_000_000_000i128;

    // Exactly 100 bps: accepted.
    let mut at: Vec<Quote> = Vec::new(&env);
    at.push_back(q(0, 10_100_000_000_000, now - 60));
    assert!(client.evaluate_since(&at, &now, &last, &(now - 60)).accepted);

    // 101 bps: refused.
    let mut over: Vec<Quote> = Vec::new(&env);
    over.push_back(q(0, 10_101_000_000_000, now - 60));
    let v = client.evaluate_since(&over, &now, &last, &(now - 60));
    assert!(!v.accepted);
    assert_eq!(v.reason, symbol_short!("jump"));

    // 100.5 bps rounds to 101 and is refused. Truncation would call it 100
    // and let it through, which is the bug this mirrors from the spread check.
    let mut half: Vec<Quote> = Vec::new(&env);
    half.push_back(q(0, 10_100_500_000_000, now - 60));
    assert!(!client.evaluate_since(&half, &now, &last, &(now - 60)).accepted);
}

#[test]
fn the_guard_catches_a_fall_as_well_as_a_rise() {
    let env = Env::default();
    let (client, _) = setup_jump(&env, 100, 1);
    let now = 1_000_000u64;

    let mut quotes: Vec<Quote> = Vec::new(&env);
    quotes.push_back(q(0, 110_000_000_000, now - 60)); // a hundredth of 0.11

    let v = client.evaluate_since(&quotes, &now, &11_000_000_000_000, &(now - 60));
    assert!(!v.accepted, "a collapse is as dangerous as a spike");
    assert_eq!(v.reason, symbol_short!("jump"));
}

#[test]
fn a_reference_older_than_any_freshness_rule_is_not_a_reference() {
    let env = Env::default();
    let (client, _) = setup_jump(&env, 100, 1);
    let now = 1_000_000u64;

    let mut quotes: Vec<Quote> = Vec::new(&env);
    quotes.push_back(q(0, 1_100_000_000_000_000, now - 60));

    // 600 s is the most permissive max_age in this policy. One second past it
    // the guard stops enforcing, and the 100x IS accepted. This is the valve
    // that stops a permanent halt, and it is also the way through the guard.
    let inside = client.evaluate_since(&quotes, &now, &11_000_000_000_000, &(now - 600));
    assert!(!inside.accepted, "600s is still within the horizon");

    let outside = client.evaluate_since(&quotes, &now, &11_000_000_000_000, &(now - 601));
    assert!(outside.accepted, "past the horizon there is no reference to judge against");
}

#[test]
fn read_remembers_only_what_it_accepted() {
    let env = Env::default();
    env.ledger().set_timestamp(1_000_000);

    let a = env.register(MockOracle, ());
    MockOracleClient::new(&env, &a).arm(&11_000_000_000_000, &(1_000_000 - 60));

    let id = env.register(Guard, ());
    let client = GuardClient::new(&env, &id);
    let admin = Address::generate(&env);
    let mut rules: Vec<FeedRule> = Vec::new(&env);
    rules.push_back(FeedRule { feed: a.clone(), max_age: 600, decimals: 14 });
    client.mock_all_auths().init(&admin, &Policy {
        version: 0, rules, max_divergence_bps: 100, min_quorum: 1, max_jump_bps: 100,
        published_at: 0, evidence: BytesN::from_array(&env, &[0u8; 32]), net_per_1k: 100,
    });

    assert_eq!(client.last_seen(&xlm(&env)).price, 0, "nothing accepted yet");

    let first = client.read(&xlm(&env));
    assert!(first.accepted);
    assert_eq!(client.last_seen(&xlm(&env)).price, 11_000_000_000_000);

    // The feed now jumps 100x. It is refused, and — the point of this test —
    // the refused price does NOT become the new reference.
    MockOracleClient::new(&env, &a).arm(&1_100_000_000_000_000, &(1_000_000 - 30));
    let second = client.read(&xlm(&env));
    assert!(!second.accepted);
    assert_eq!(second.reason, symbol_short!("jump"));
    assert_eq!(
        client.last_seen(&xlm(&env)).price,
        11_000_000_000_000,
        "a refused price must not move the goalposts for the next one"
    );
}

#[test]
fn a_zero_jump_bound_must_not_be_installable() {
    let env = Env::default();
    let id = env.register(Guard, ());
    let client = GuardClient::new(&env, &id);
    let admin = Address::generate(&env);
    let mut rules: Vec<FeedRule> = Vec::new(&env);
    rules.push_back(FeedRule { feed: Address::generate(&env), max_age: 600, decimals: 14 });
    let bad = Policy {
        version: 0, rules, max_divergence_bps: 100, min_quorum: 1, max_jump_bps: 0,
        published_at: 0, evidence: BytesN::from_array(&env, &[0u8; 32]), net_per_1k: 100,
    };
    assert_eq!(
        client.mock_all_auths().try_init(&admin, &bad),
        Err(Ok(GuardError::BadJump)),
        "zero would accept one price and then halt the market for ever"
    );
}

#[test]
fn a_zero_jump_bound_cannot_arrive_by_promotion_either() {
    let env = Env::default();
    let (client, _) = setup_jump(&env, 100, 1);
    let mut rules: Vec<FeedRule> = Vec::new(&env);
    rules.push_back(FeedRule { feed: Address::generate(&env), max_age: 600, decimals: 14 });
    let bad = Policy {
        version: 0, rules, max_divergence_bps: 100, min_quorum: 1, max_jump_bps: 0,
        published_at: 0, evidence: BytesN::from_array(&env, &[0u8; 32]), net_per_1k: 999,
    };
    assert_eq!(
        client.mock_all_auths().try_propose(&bad),
        Err(Ok(GuardError::BadJump))
    );
    assert_eq!(client.current().version, 1, "the incumbent must be untouched");
}

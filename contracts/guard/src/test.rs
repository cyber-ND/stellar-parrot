#![cfg(test)]

use super::*;
use soroban_sdk::{testutils::Address as _, testutils::Ledger as _, Address, BytesN, Env, Vec};

const HOUR: u64 = 3600;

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
        published_at: 0,
        evidence: BytesN::from_array(env, &[0u8; 32]),
        net_per_1k: net,
    };
    client.init(&admin, &seed);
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
fn the_margin_is_capped_so_a_strong_incumbent_cannot_freeze_learning() {
    // Uncapped, a 2% margin on an incumbent of 100_000 would demand +2000.
    // ANNEAL's uncapped penalty drove output to zero; this is that scar, tested.
    assert_eq!(Guard::margin_for(100_000), MAX_REL_MARGIN);
    assert_eq!(Guard::margin_for(1_000_000), MAX_REL_MARGIN);

    let env = Env::default();
    env.mock_all_auths();
    let (client, _) = setup(&env, 100, 2, 100_000);
    // +250 is enough even though 2% would have been +2000.
    let o = client.propose(&candidate(&env, &client, 100_000 + MAX_REL_MARGIN));
    assert!(o.promoted);
    assert_eq!(o.version, 2);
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

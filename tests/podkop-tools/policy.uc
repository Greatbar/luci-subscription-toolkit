// SPDX-License-Identifier: GPL-2.0-only
import { automatic_candidates, allowed_runtime_selection, priority_order, rank_by_latency, latency_target, observe, reserve_slot, nonemergency_allowed, latency_better, latency_improves, remaining, selection_event } from '/usr/libexec/podkop-tools/policy.uc';
import * as policy from '/usr/libexec/podkop-tools/policy.uc';
import * as journal from '/usr/libexec/podkop-tools/journal.uc';
let n=0;
function check(ok,label){if(!ok)die(label);n++;}
let nodes=[{id:'a'},{id:'b'},{id:'c'},{id:'d'}];
let first = policy.fast_failure(null,'route',1000,100,false);
let second = policy.fast_failure(first,'route',1015,115,false);
check(!first.confirmed && !second.confirmed && second.failures == 2, 'two_fast_failures_cannot_switch');
check(policy.fast_failure(second,'route',1030,130,false).confirmed &&
    policy.fast_failure(second,'route',1029,129,false).first_failed == 1000, 'third_spaced_failure_confirms');
check(!policy.fast_failure(second,'route',1020,120,false).confirmed &&
    !policy.fast_failure(second,'route',1025,125,false).confirmed, 'rapid_retries_cannot_shorten_window');
check(!policy.fast_failure(second,'route',1030,130,true) &&
    !policy.fast_failure(second,'route',1030,130,null), 'success_or_inconclusive_resets_fast_streak');
check(policy.fast_failure(second,'other',1030,130,false).failures == 1 &&
    policy.fast_failure(second,'route',1130,230,false).failures == 1 &&
    policy.fast_failure(second,'route',1030,80,false).failures == 1 &&
    policy.fast_failure(second,'route',1060,130,false).failures == 1,
    'route_gap_reboot_or_clock_change_resets_fast_streak');
let missed = policy.quarantine_step(null, 100000, false);
missed = policy.quarantine_step(missed, 101000, false);
check(!missed.until && !policy.quarantine_step(missed, 101100, true), 'success_breaks_failure_streak');
check(!policy.quarantine_step(missed, 101010, false).until && !policy.quarantine_step(missed, 101500, null).until,
    'duplicate_or_missing_observation_is_not_a_failure');
check(!policy.quarantine_step(missed, 121601, false).until, 'failures_must_share_a_six_hour_window');
let isolated = policy.quarantine_step(missed, 102000, false);
check(isolated.until == 123600 && policy.quarantine_step(isolated, 102100, true).until == 123600,
    'third_failure_starts_fixed_quarantine');
check(!policy.quarantine_step(isolated, 123600, true)?.until && !policy.quarantine_step(isolated, 123600, false).until,
    'expiry_needs_three_new_failures');
function another(record, at) {
    for (let offset in [0, 60, 120]) record = policy.quarantine_step(record, at + offset, false);
    return record;
}
let twice = another(policy.quarantine_step(isolated, 123600, true), 124000);
check(twice.until == 124120 + 43200, 'repeat_within_day_is_twelve_hours');
let triple = another(twice, twice.until + 1);
check(triple.until == twice.until + 121 + 86400 && another(triple, triple.until).until == triple.until + 120 + 86400,
    'quarantine_never_exceeds_one_day');
check(another(triple, triple.until + 86400).until == triple.until + 86400 + 120 + 21600 &&
    !policy.quarantine_step(triple, triple.until + 86400, true), 'quiet_day_resets_escalation');
check(policy.quarantine_step({until:123600}, 102900, true).until == 123600, 'legacy_six_hours_respected');
let scored = policy.stability_penalties({
    recovering:{attempts:100,successes:80,hours:10,day:{attempts:20,successes:20,hours:3}},
    falling:{attempts:100,successes:80,hours:10,day:{attempts:20,successes:10,hours:3}},
    sparse:{attempts:100,successes:80,hours:10,day:{attempts:7,successes:7,hours:3}},
    invalid:{attempts:100,successes:80,hours:10,day:{attempts:90,successes:60,hours:3}}
});
check(scored.recovering == 10 && scored.falling == 35 && scored.sparse == 20 && scored.invalid == 20,
    'equal_weight_only_for_sufficient_consistent_recent_data');
check(!policy.quarantine_step({until:999999999}, 100000, true) &&
    !policy.quarantine_step({failed:[100000,111000]}, 105000, false).until, 'untrusted_clock_or_damaged_state');
let penalties = policy.stability_penalties({
    a:{attempts:20,successes:20,hours:3}, b:{attempts:20,successes:15,hours:4},
    c:{attempts:20,successes:0,hours:3}, d:{attempts:19,successes:0,hours:9},
    e:{attempts:55,successes:3,hours:2}, f:{attempts:22,successes:23,hours:7}
});
check(penalties.a === 0.0 && penalties.b == 25 && penalties.c == 50 && length(keys(penalties)) == 3,
    'weekly_penalty_capped_and_sparse_data_neutral');
let history_race = {a:{delay:109,mbps:10}, b:{delay:100,mbps:10}};
check(policy.best_result(nodes, history_race, true, 'a').id == 'b' &&
    policy.best_result(nodes, history_race, true, 'a', penalties).id == 'a' &&
    rank_by_latency(nodes,history_race,penalties)[0].id=='a', 'history_only_affects_opted_in_comparisons');
check(!latency_improves(500,350,{},0,25) && latency_improves(500,300,{},0,25) &&
    !latency_improves(500,450,{},50,0), 'stability_never_weakens_real_switch_thresholds');
check(!policy.performance_better({delay:500,mbps:100},{delay:350,mbps:100},{},0,25) &&
    policy.performance_better({delay:500,mbps:100},{delay:250,mbps:100},{},0,25), 'paired_performance_checks_both_thresholds');
check(join('',map(priority_order(nodes,'b',['d','c']),x=>x.id))=='bdca','preferred_and_reserves');
let measured = { a: { delay: 57, speed: 100 }, b: { delay: 42.1, speed: 10 },
    c: { delay: 42.1, speed: 10.5 }, d: { delay: 42.2, speed: 200 } };
check(join('', map(rank_by_latency(nodes, measured), node => node.id)) == 'cbda', 'fractional_latency_and_speed_order');
let eligible = automatic_candidates(nodes, { ids: ['c', 'missing'] });
check(join('', map(priority_order(eligible, 'c', ['c', 'd']), node => node.id)) == 'dab',
    'excluded_preferred_or_prioritized_server_never_becomes_a_reserve');
check(latency_target(eligible, 'a', measured, {}, 0, { improvement_ms: 0 }).node.id == 'b',
    'excluded_fastest_server_cannot_win');
check(!length(automatic_candidates(nodes, { ids: ['a', 'b', 'c', 'd'] })), 'all_servers_may_be_excluded');
check(join('', map(automatic_candidates(nodes, {}), node => node.id)) == 'abcd', 'empty_exclusions_preserve_server_order');
let countries = [
    {id:'renewed-ru',name:'[ru] Москва'}, {id:'other-ru',name:'🇷🇺 Казань'},
    {id:'eu',name:'EU'}, {id:'ca',name:'[CA] Канада'}
];
let guard = {ids:['previous-ru'], ru:true};
check(join(',',map(automatic_candidates(countries,guard),node=>node.id))=='eu,ca',
    'country_exclusion_survives_provider_rotation');
check(allowed_runtime_selection(countries,'renewed-ru',{selected_id:'ca',preferred_id:'eu'},guard)=='ca',
    'cold_selector_default_restores_last_allowed_server');
check(allowed_runtime_selection(countries,'renewed-ru',{selected_id:'renewed-ru',preferred_id:'ca',origin:'boot_adopted_unknown'},guard)=='ca',
    'excluded_server_previously_adopted_at_boot_is_replaced');
check(allowed_runtime_selection(countries,'renewed-ru',{selected_id:'renewed-ru',preferred_id:'renewed-ru',origin:'manual'},guard)=='renewed-ru',
    'recorded_manual_excluded_selection_is_preserved');
check(allowed_runtime_selection(countries,'renewed-ru',{intent:{to:'renewed-ru',reason:'selected'}},guard)=='renewed-ru',
    'inflight_manual_excluded_selection_is_preserved');
check(allowed_runtime_selection(slice(countries,0,2),'renewed-ru',{},guard)==null,
    'no_allowed_startup_target_is_not_adopted');
let live_choice = {selected_id:'eu',preferred_id:'eu',origin:'manual'};
check(allowed_runtime_selection(countries,'renewed-ru',live_choice,guard,true,'renewed-ru')=='renewed-ru',
    'native_manual_choice_in_observed_runtime_is_kept_even_if_excluded');
check(allowed_runtime_selection(countries,'renewed-ru',live_choice,guard,false,'renewed-ru')=='eu',
    'same_id_on_a_new_runtime_is_cold_default_not_manual');
let last_manual = {selected_id:'renewed-ru',preferred_id:'renewed-ru',origin:'external'};
check(allowed_runtime_selection(countries,'eu',last_manual,guard,false,'eu')=='renewed-ru',
    'cold_default_restores_previously_observed_manual_excluded_selection');
check(allowed_runtime_selection(countries,'ca',last_manual,guard,false,'eu')=='ca',
    'nondefault_live_choice_is_not_overwritten_on_restart');
let automatic_intent = { ...live_choice, intent:{to:'renewed-ru',reason:'outage'} };
check(allowed_runtime_selection(countries,'renewed-ru',automatic_intent,guard,true,'renewed-ru')=='eu',
    'same_runtime_does_not_reclassify_an_automatic_intent_as_manual');
check(join('', map(rank_by_latency(nodes, { a: { delay: 0, speed: '100' }, b: { delay: 0 },
    c: { delay: '42' }, d: { delay: -1 } }), node => node.id)) == 'ab', 'invalid_measurements_and_stable_ties');
check(!length(rank_by_latency(nodes, {})), 'only_measured_nodes_ranked');
let partial = { a: { delay: 300 }, b: { delay: 500 } };
let discovery = latency_target(nodes, 'a', partial, {}, 0, {});
check(discovery.node.id == 'c' && discovery.cursor == 3, 'partial_measurements_discover_unmeasured_reserve');
check(latency_target(nodes, 'a', partial, { c: true }, 0, {}).node.id == 'd', 'deferred_reserve_does_not_block_discovery');
check(latency_target(nodes, 'a', { a: { delay: 300 }, b: { delay: 50 }, c: { delay: 100 }, d: { delay: 200 } }, { b: true }, 0, {}).node.id == 'c',
    'deferred_cached_winner_does_not_block_next_winner');
check(latency_target(nodes, 'a', partial, {}, discovery.cursor, {}).node.id == 'd', 'discovery_advances_round_robin');
check(latency_target(nodes, 'a', {a:{delay:500},b:{delay:300},c:{delay:200}}, {}, 0, {}).node.id=='d',
    'measure_last_unknown_before_committing_to_a_cached_winner');
check(policy.conservative_sample([100,300,120,110,400],false)==300 &&
    policy.conservative_sample([100,300,120,110,400],true)==110 &&
    policy.conservative_sample([20,70],false)==70 && policy.conservative_sample([20,70],true)==20,
    'conservative_quartiles_for_small_windows');
let ratings = { a:{delay:377,mbps:73.3}, b:{delay:263,mbps:64.1}, c:{delay:277,mbps:105.9}, d:{delay:32} };
// Every transfer here takes exactly 500 ms before latency and history.
let timed = (delay, latest) => ({delay, mbps:16.777216, raw:{delay:latest ?? delay, mbps:16.777216}});
let scores = {a:timed(500),b:timed(350),c:timed(200)}, weights = {a:20,b:0,c:25};
let pick = policy.survey_finalist(nodes, scores, 'a', {}, weights);
check(pick.winner.id == 'c' && !pick.reason && pick.bypassed == 1, 'raw_threshold_before_weekly_nomination');
scores.b = timed(50,450);
scores.d = timed(100,480);
pick = policy.survey_finalist(nodes, scores, 'a', {}, {});
check(pick.winner.id == 'c' && !pick.reason && pick.bypassed == 2, 'reject_stale_leaders_before_confirmation');
scores.c = timed(300,480);
pick = policy.survey_finalist(nodes, scores, 'a', {}, {});
check(pick.winner.id == 'b' && pick.reason == 'unstable', 'explain_first_rejection_if_nobody_qualifies');
check(policy.survey_finalist(nodes, {a:timed(100),b:timed(100)}, 'a', {}, {}).reason == 'active_best' &&
    policy.survey_finalist(nodes, {a:timed(100)}, 'a', {}, {}).reason == 'unavailable' &&
    policy.survey_finalist(nodes, {b:timed(100),c:timed(90)}, 'a', {}, {}).reason == 'unavailable',
    'no_switch_for_tie_or_incomplete_reference');
let weighted_delays = {a:{delay:1000},b:{delay:850},c:{delay:700},d:{delay:200}};
let plan = latency_target(nodes,'a',weighted_delays,{d:true},0,{},weights);
check(plan.node.id=='c' && policy.latency_finalist(nodes,'a',weighted_delays,{d:true},{},weights).id=='c',
    'latency_only_skip_higher_ranked_but_disqualified_candidate');
weighted_delays.c.delay=820;
check(!policy.latency_finalist(nodes,'a',weighted_delays,{d:true},{},weights),
    'recheck_all_latency_thresholds_before_switch');
check(policy.best_result(nodes, ratings, true, 'a').id=='c' &&
    policy.best_result(nodes, ratings, false, 'a').id=='d', 'rank_all_comparable_profiles_by_one_mib_or_delay');
check(policy.best_result(eligible, ratings, true, 'a').id=='b','ranking_respects_exclusions_and_missing_speed');
check(policy.best_result(nodes, {a:{delay:30},b:{delay:30}}, false, 'b').id=='b','prefer_active_on_tie');
check(!policy.best_result(nodes, {a:{delay:null},b:{delay:17,mbps:0}}, true, 'a'),'no_eligible_result');
let o=null;
for(let t in [0,60,120])o=observe(o,'signature',t,false,null,{});
check(o.confirmed && o.failures==3,'three_failures_over120');
o=observe(o,'signature',121,false,null,{});check(o.failures==3,'rapid_retry_no_vote');
let skipped=observe(o,'signature',241,false,null,{});check(skipped.failures==1,'missed_minute_resets_failure_window');
o=observe(o,'signature',500,false,null,{});check(!o.confirmed && o.failures==1,'gap_no_confirmation');
o=observe(o,'changed',560,false,null,{});check(o.failures==1,'profile_resets');
check(reserve_slot(nodes,'c','a',{cursor:0,preferred_at:0},600).id=='a','preferred_every5m');
check(reserve_slot(nodes,'c','a',{cursor:0,preferred_at:600},660).id=='b','other_reserves_progress');
check(!nonemergency_allowed({last_switch:500,transitions:[]},600,{}),'cooldown');
check(!nonemergency_allowed({last_switch:0,transitions:[100,200,300]},1000,{}),'nonemergency_rate');
let night = {year:2026, mon:12, mday:8, hour:4};
check(type(policy.auto_selection_window) == 'function' &&
    policy.auto_selection_window('4', night, null).allowed, 'daily_auto_selection_allowed_in_configured_hour');
check(!policy.auto_selection_window('4', {...night, hour:16}, null).allowed &&
    !policy.auto_selection_window('invalid', night, null).allowed, 'daily_auto_selection_rejects_daytime_and_bad_settings');
check(!policy.auto_selection_window('4', night, '2026-12-08').allowed &&
    policy.auto_selection_window('4', {...night, mday:9}, '2026-12-08').allowed, 'daily_auto_selection_allows_only_one_per_local_date');
check(policy.auto_selection_window('anytime', {...night, hour:16}, null).allowed, 'existing_unrestricted_mode_is_preserved');
check(policy.auto_selection_window('0', {...night, hour:0}, null).allowed &&
    !policy.auto_selection_window('0', night, null).allowed, 'midnight_is_a_valid_configured_hour');
check(latency_better(1500,800,{}) && !latency_better(1500,1400,{}),'fresh_comparison_margin');
check(latency_improves(1500,1100,{}) && !latency_better(1500,1100,{}), 'improvement_without_absolute_ceiling');
check(!latency_improves(200,160,{}) && !latency_improves(1000,850,{}) && !latency_improves(null,5,{}), 'both_margins_required');
check(!latency_improves(251,201,{}) && latency_improves(250,200,{}), 'fractional_percent_margin_not_rounded_down');
check(!latency_better(200, 200, {improvement_ms:0, improvement_percent:0}),
    'equal_recheck_cannot_trigger_latency_switch');
check(!latency_better(1500, -1, {}) && !latency_better(1500, null, {}),
    'unavailable_recheck_cannot_trigger_latency_switch');
check(type(policy.performance_better) == 'function' &&
    policy.performance_better({ delay: 200, mbps: 10 }, { delay: 300, mbps: 150 }, {}),
    'much_faster_transfer_can_justify_higher_latency');
check(!policy.performance_better({ delay: 200, mbps: 100 }, { delay: 300, mbps: 150 }, {}),
    'higher_speed_can_lose_to_latency');
check(!policy.performance_better({ delay: 200, mbps: 10 }, { delay: 210, mbps: 11 }, {}),
    'modest_performance_change_keeps_current_server');
check(!policy.performance_better({ delay: 200, mbps: 10 }, { delay: 300, mbps: 0 }, {}) &&
    !policy.performance_better({ delay: 200, mbps: 10 }, { delay: 300 }, {}) &&
    !policy.performance_better({ delay: 200, mbps: 10 }, { delay: -1, mbps: 150 }, {}),
    'invalid_performance_samples_cannot_switch_servers');
check(!policy.performance_better({ delay: 200, mbps: 100 }, { delay: 200, mbps: 100 },
    { improvement_percent: 0, improvement_ms: 0 }), 'equal_performance_does_not_switch_at_zero_thresholds');
let first_pair = policy.performance_target(nodes, 'd', 0);
let next_pair = policy.performance_target(nodes, 'a', first_pair.cursor);
check(first_pair.node.id == 'a' && next_pair.node.id == 'b', 'performance_rotation_survives_active_server_changes');
check(policy.performance_target(nodes, 'b', 1).node.id == 'c' &&
    !policy.performance_target([{ id: 'a' }], 'a', 0),
    'performance_candidates_skip_active_server');
let samples = { a:{delay:200,mbps:10}, b:{delay:500,mbps:200}, c:{delay:300,mbps:100}, d:{delay:1,mbps:0} };
let hinted = policy.performance_target(nodes, 'a', 0, samples);
check(hinted.node.id == 'c' && hinted.cursor == 0 && hinted.priority,
    'faster_mib_precedes_higher_peak_without_spending_discovery_turn');
check(policy.performance_target(eligible, 'a', 0, samples).node.id == 'b',
    'excluded_manual_winner_not_available_for_speed_comparison');
check(policy.performance_target(nodes, 'c', 0, samples).node.id == 'a',
    'worse_cached_candidates_do_not_override_discovery');
check(policy.performance_target(nodes, 'a', 2, samples).cursor == 3,
    'manual_leader_already_next_advances_discovery');
check(remaining(15,12,5,1)==2 && remaining(15,15,5,0)==0,'deadline_clamps_each_operation');
let s=selection_event({preferred_id:'a',selected_id:'b',intent:{from:'b',to:'c',reason:'outage'}},'c',100);
check(s.preferred_id=='a' && s.selected_id=='c' && s.reason=='outage','own_switch_not_manual');
s=selection_event(s,'d',160);check(s.preferred_id=='d' && s.origin=='external','external_switch_adopted');
s=selection_event({preferred_id:'a',selected_id:'b'},'c',200,true);
check(s.preferred_id=='c' && s.origin=='boot_adopted_unknown','boot_does_not_overwrite_live');
s=selection_event({preferred_id:'a',selected_id:'b',intent:{from:'b',to:'c',reason:'outage'}},'b',300,true);check(!s.intent && s.preferred_id=='a','unapplied_intent_cleared');
// The selector may accept or reject a manual request before a receipt is saved.
let manual_intent = { selected_id:'eu', preferred_id:'ca', origin:'best_latency', last_switch:100,
    intent:{from:'eu', to:'renewed-ru', reason:'selected'} };
for (let boot in [false, true]) {
    let denied = selection_event(manual_intent, 'eu', 300, boot);
    check(!denied.intent && denied.selected_id=='eu' && denied.preferred_id=='ca' &&
        denied.origin=='best_latency' && denied.last_switch==100, 'rejected_manual_pick_keeps_previous_preference');
    let confirmed = selection_event(manual_intent, 'renewed-ru', 300, boot);
    check(!confirmed.intent && confirmed.selected_id=='renewed-ru' && confirmed.preferred_id=='renewed-ru' &&
        confirmed.origin=='manual' && confirmed.reason=='selected', 'confirmed_manual_pick_sets_preference');
    check(allowed_runtime_selection(countries,'eu',confirmed,guard,false,'eu')=='renewed-ru',
        'confirmed_manual_pick_restores_excluded_server_after_restart');
}
s = selection_event({...manual_intent, intent:{from:'eu',to:'eu',reason:'selected'}},'eu',300);
check(!s.intent && s.preferred_id=='eu' && s.origin=='manual',
    'explicitly_selecting_current_reserve_makes_it_preferred');
check(allowed_runtime_selection(countries,'eu',manual_intent,guard,false,'eu')=='eu',
    'cold_start_does_not_replay_unconfirmed_manual_pick_of_excluded_server');
check(allowed_runtime_selection(countries,'eu',{...manual_intent,preferred_id:'renewed-ru'},guard,false,'eu')=='eu',
    'pending_pick_cannot_turn_an_automatic_preference_into_a_manual_restore');
let accepted_default = {...last_manual, intent:{from:'renewed-ru',to:'eu',reason:'selected'}};
check(allowed_runtime_selection(countries,'eu',accepted_default,guard,false,'eu')=='eu',
    'observed_manual_target_takes_precedence_over_previous_excluded_choice');
s = selection_event(accepted_default,'eu',300,true);
check(!s.intent && s.selected_id=='eu' && s.preferred_id=='eu' && s.origin=='manual',
    'confirmed_manual_default_replaces_excluded_choice');
let restore_intent = { selected_id:'renewed-ru', preferred_id:'other-ru', origin:'best_latency',
    intent:{from:'renewed-ru',to:'eu',reason:'restored_eligible',replace_preference:true} };
s = selection_event(restore_intent,'eu',300,true);
check(!s.intent && s.selected_id=='eu' && s.preferred_id=='eu' && s.origin=='restored_eligible',
    'confirmed_eligible_restore_replaces_excluded_preference');
s = selection_event(restore_intent,'renewed-ru',300,true);
check(!s.intent && s.selected_id=='renewed-ru' && s.preferred_id=='other-ru' && s.origin=='best_latency',
    'rejected_eligible_restore_preserves_original_preference');
let auto_intent = { preferred_id: 'a', selected_id: 'a', origin: 'manual', intent: { from: 'a', to: 'b', reason: 'best_latency' } };
s = selection_event(auto_intent, 'b', 360);
check(s.selected_id == 'b' && s.preferred_id == 'b' && s.origin == 'best_latency' && s.reason == 'best_latency' && !s.intent,
    'confirmed_auto_pick_sets_preference');
s = selection_event(auto_intent, 'a', 360, true);
check(s.selected_id == 'a' && s.preferred_id == 'a' && s.origin == 'manual' && !s.intent,
    'unapplied_auto_pick_keeps_preference');
let scheduled_intent = { ...auto_intent, auto_select_day: '2026-12-08' };
s = selection_event(scheduled_intent, 'b', 360, true);
check(s.auto_select_day == '2026-12-08' &&
    selection_event(s, 'd', 420).auto_select_day == '2026-12-08',
    'confirmed_nightly_switch_survives_reconciliation_and_external_selection');
check(selection_event(scheduled_intent, 'a', 360, true).auto_select_day == '2026-12-08',
    'nightly_switch_reservation_survives_uncertain_api_result');
// The selector accepted the switch but the process exited before saving its receipt.
let interrupted = { ...auto_intent, last_switch: 1300, transitions: [200, 700, 1300],
    intent: { ...auto_intent.intent, at: 1999 } };
for (let boot in [false, true]) {
    let restored = selection_event(interrupted, 'b', 2000, boot);
    check(restored.last_switch == 2000 && !nonemergency_allowed(restored, 2599, {}),
        'confirmed_intent_starts_cooldown');
    check(join(',', restored.transitions) == '700,1300,2000' &&
        !nonemergency_allowed(restored, 2001, {cooldown_seconds:0}), 'confirmed_intent_counts_once_in_window');
    let repeated = selection_event(restored, 'b', 2100, boot);
    check(repeated.last_switch == 2000 && length(repeated.transitions) == 3 &&
        nonemergency_allowed(repeated, 2600, {}), 'reconciliation_is_idempotent');
    let rejected = selection_event(interrupted, 'a', 2000, boot);
    check(rejected.last_switch == 1300 && nonemergency_allowed(rejected, 2000, {}),
        'unapplied_switch_spends_no_new_transition');
}
for (let reason in ['outage', 'recovered_from_saved_snapshot', 'selected']) {
    let event = selection_event({ ...interrupted, intent: { ...interrupted.intent, reason } }, 'b', 2000);
    check(event.last_switch == 2000 && join(',',event.transitions) == '700,1300',
        'manual_or_emergency_switch_does_not_consume_planned_quota');
}
let outside = selection_event(interrupted, 'd', 2000);
check(outside.origin == 'external' && outside.last_switch == 2000 && !length(outside.transitions),
    'unrelated_live_choice_remains_external');
let pin = { id: 'a', deadline: 300 };
check(journal.active_hold(pin, 'a', 299, 8700)?.until == 8701, 'hold_uses_remaining_uptime');
check(!journal.active_hold(pin, 'b', 299, 5000) && !journal.active_hold(pin, 'a', 300, 5000),
    'hold_ends_on_change_or_deadline');
check(!journal.active_hold(null, 'a', 1, 1) && !journal.active_hold({id:'a',deadline:86400},'a',1,1),
    'no_residual_hold_after_reboot_or_invalid_deadline');
let accepted = [
    { id: 'a', name: 'same', outbound: { server: 'secret' } },
    { id: 'b', name: 'same', outbound: {} },
    { id: 'c', name: 'old', outbound: {} },
    { id: 'd', name: 'untouched', outbound: { tls: {enabled:true, server_name:''} } }
];
let next = [
    { id: 'd', name: 'untouched', outbound: {tls: {enabled:true}} },
    { id: 'b', name: 'same', outbound: {port:123} },
    { id: 'c', name: 'new', outbound: {} },
    { id: 'e', name: 'same', outbound: {} }
];
let delta = journal.changes(accepted, next, 'a');
check(join(',', delta.added)=='same' && join(',', delta.removed)=='same' && delta.held_removed,
    'same_label_different_ids_and_held_profile_removed');
check(join(',', delta.changed)=='same,old → new' && index(sprintf('%J', delta), 'secret') < 0,
    'history_compares_profiles_and_does_not_store_connections');
check(!journal.changes(accepted, [accepted[3], accepted[2], accepted[1], accepted[0]], 'a'),
    'order_is_not_subscription_content');
let logbook = {};
for (let i=0; i<36; i++) logbook=journal.append(logbook, {at:i, from:'a', to:'b'}, {at:i, ...delta});
check(length(logbook.switches)==32 && length(logbook.changes)==8 &&
    logbook.switches[0].at==35 && logbook.changes[7].at==28, 'bounded_recent_first_history');
print(sprintf('%J\n',{passed:n}));

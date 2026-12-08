// SPDX-License-Identifier: GPL-2.0-only
import { automatic_candidates, allowed_runtime_selection, priority_order, rank_by_latency, latency_target, observe, reserve_slot, nonemergency_allowed, latency_better, latency_improves, remaining, selection_event } from '/usr/libexec/podkop-tools/policy.uc';
import * as policy from '/usr/libexec/podkop-tools/policy.uc';
let n=0;
function check(ok,label){if(!ok)die(label);n++;}
let nodes=[{id:'a'},{id:'b'},{id:'c'},{id:'d'}];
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
check(latency_target(nodes, 'a', { a: { delay: 300 }, b: { delay: 50 }, c: { delay: 100 } }, { b: true }, 0, {}).node.id == 'c',
    'deferred_cached_winner_does_not_block_next_winner');
check(latency_target(nodes, 'a', partial, {}, discovery.cursor, {}).node.id == 'd', 'discovery_advances_round_robin');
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
check(remaining(15,12,5,1)==2 && remaining(15,15,5,0)==0,'deadline_clamps_each_operation');
let s=selection_event({preferred_id:'a',selected_id:'b',intent:{from:'b',to:'c',reason:'outage'}},'c',100);
check(s.preferred_id=='a' && s.selected_id=='c' && s.reason=='outage','own_switch_not_manual');
s=selection_event(s,'d',160);check(s.preferred_id=='d' && s.origin=='external','external_switch_adopted');
s=selection_event({preferred_id:'a',selected_id:'b'},'c',200,true);
check(s.preferred_id=='c' && s.origin=='boot_adopted_unknown','boot_does_not_overwrite_live');
s=selection_event({preferred_id:'a',selected_id:'b',intent:{from:'b',to:'c',reason:'outage'}},'b',300,true);check(!s.intent && s.preferred_id=='a','unapplied_intent_cleared');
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
print(sprintf('%J\n',{passed:n}));

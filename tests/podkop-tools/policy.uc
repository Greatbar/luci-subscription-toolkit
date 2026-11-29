// SPDX-License-Identifier: GPL-2.0-only
import { priority_order, rank_by_latency, latency_target, observe, reserve_slot, nonemergency_allowed, latency_better, latency_improves, remaining, selection_event } from '/usr/libexec/podkop-tools/policy.uc';
let n=0;
function check(ok,label){if(!ok)die(label);n++;}
let nodes=[{id:'a'},{id:'b'},{id:'c'},{id:'d'}];
check(join('',map(priority_order(nodes,'b',['d','c']),x=>x.id))=='bdca','preferred_and_reserves');
let measured = { a: { delay: 57, speed: 100 }, b: { delay: 42.1, speed: 10 },
    c: { delay: 42.1, speed: 10.5 }, d: { delay: 42.2, speed: 200 } };
check(join('', map(rank_by_latency(nodes, measured), node => node.id)) == 'cbda', 'fractional_latency_and_speed_order');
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
check(latency_better(1500,800,{}) && !latency_better(1500,1400,{}),'fresh_comparison_margin');
check(latency_improves(1500,1100,{}) && !latency_better(1500,1100,{}), 'improvement_without_absolute_ceiling');
check(!latency_improves(200,160,{}) && !latency_improves(1000,850,{}) && !latency_improves(null,5,{}), 'both_margins_required');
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
print(sprintf('%J\n',{passed:n}));

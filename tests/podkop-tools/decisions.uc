// SPDX-License-Identifier: GPL-2.0-only
// Executed with backend.uc definitions. Use only a temporary virtual filesystem.
let tests = 0;
function expect(value, label) { if (!value) die(label); tests++; }
let a = replace(sprintf('%064d',0),'0','a'), b = replace(a,'a','b');
let prior = {id:a,name:'Before',outbound:{server:'a'}}, next = {id:b,name:'After',outbound:{server:'b'}};
let unsafeName = 'Location https://example.invalid/private';
let visible = journal.public_history({switches:[{from_name:'A',to_name:unsafeName}],
    changes:[{added:[unsafeName]}], preview:{removed:[unsafeName], changed:['A → ' + unsafeName]}});
expect(visible.switches[0].from_name == 'A' && visible.switches[0].to_name == 'Server' &&
    visible.changes[0].added[0] == 'Server' && visible.preview.removed[0] == 'Server' &&
    visible.preview.changed[0] == 'Server', 'old_and_pending_names_redacted');
let base = time(), rows = [];
for (let i=0; i<10; i++) push(rows,{at:base - i*86400, active_id:a, winner_id:b, reason:'margin', secret:'skip'});
let log = journal.decisions([{...rows[0], reason:'switched', assessment:'pending'}, ...rows],base);
expect(length(log)==7 && log[0].reason=='switched' && log[1].at==base-86400 &&
    log[6].at==base-6*86400 && !('secret' in log[0]), 'weekly_log_bounded_and_sanitized');
expect(!length(journal.decisions([rows[7], {...rows[1],at:base+2},{...rows[0],reason:'bad'},
    {...rows[0],winner_id:'bad'}],base)), 'weekly_log_drops_expired_future_and_unknown_fields');
function times(at, values) {
    return map(values, (delay,i) => [at - (length(values)-1-i)*60, delay]);
}
expect(journal.typical_delay(times(base,[160,1000,155]),base)==160 &&
    journal.typical_delay(times(base,[100,101]),base)==null &&
    journal.typical_delay(times(base-500,[100,101,102]),base)==null, 'median_needs_distinct_recent_samples');
let files, attempts, calls, state, meta, config, options, pause, behaviour, minutes;
fs.mkdir(TMP, 0700); fs.mkdir(JOB, 0700);
load = (path, fallback) => files[path] ?? fallback;
save = (path, value) => {
    files[path] = json(sprintf('%J', value));
    if (path == WATCH) fs.writefile(WATCH,'1');
};
let original_monotime = monotime;
monotime = () => original_monotime() + minutes * 60;
active_hold = () => pause;
committed_settings = () => ({ get: (name, section, key) => options[key] });
best_latency_enabled = () => true;
speed_probe_ready = () => true;
priority_waiting = () => false;
selector_runtime = () => 'run';
actual_selection = () => state.selected_id;
selection_state = () => meta;
selection_journal = () => meta;
expire_pending = () => null;
require_operation = () => {};
save_state = () => {};
record_history = () => {};
record_uptime = () => {};
journal_commit = () => {};
status_update = () => {};
api = (path, method, params) => {
    if (method == 'PUT') { attempts++; expect(params.name == 'main-1-out', 'returns_previous_only'); }
    return {now:'main-1-out'};
};
strict_measure = node => {
    calls++;
    if (behaviour == 'fail' && calls == 3) return {ok:false};
    if (behaviour == 'hold_late' && calls == 4) pause = true;
    if (behaviour == 'tied') return {ok:true, delay:300};
    return {ok:true,delay:node.id == b ? 380 : 140};
};
let hour = '' + localtime(base).hour;
let day = auto_selection_window(hour,localtime(base),null).day;
function fixture(test) {
    execution_deadline = null;
    files = {}; pause = false; behaviour = test; attempts = 0; calls = 0; minutes = 0;
    state = {nodes:[prior,next], selected_id:b, last_apply:1, managed_hash:'same'};
    meta = {selected_id:b, preferred_id:b, last_switch:base-901, reason:'best_latency',
        runtime_instance:'run', auto_select_day:day, transitions:[base-901]};
    options = {enabled:'1',verify_switch_enabled:test=='off'?'0':'1',auto_select_hour:hour};
    config = policy_config(committed_settings());
    files[TMP+'/health-v2.json'] = {active_id:a, samples:times(meta.last_switch,[130,155,160])};
    let rates;
    if (test=='lower_budget' || test=='speed_veto') {
        options.auto_speed_enabled='1';
        rates = {previous:test=='lower_budget'?90:1, winner:100};
        files[TMP+'/tests.json'] = {[a]:{mbps:999},[b]:{mbps:1}};
    }
    begin_watch(state,a,meta,rates);
    expect(files[WATCH]?.row?.before_ms == 155 && files[DECISIONS]?.[0]?.assessment == 'pending','watch_armed');
    minutes = 15;
    if (test=='manual') meta.reason='selected';
    if (test=='reboot') meta.runtime_instance='another';
    if (test=='clock') minutes=12;
    if (test=='profile') state.managed_hash='other';
    if (test=='apply') state.last_apply++;
    if (test=='hold') pause=true;
    if (test=='disabled') options.verify_switch_enabled='0';
    if (test=='excluded') options.automatic_excluded_ids=[a];
    if (test=='recent_outage') {
        options.stability_enabled='1';
        config.stability_enabled=true;
        files[RECENT_FAILURES]={[a]:base-950};
    }
    if (test=='closed') options.auto_select_hour=''+((int(hour)+1)%24);
    if (test=='anytime') options.auto_select_hour='anytime';
    if (test=='cooldown') config.cooldown_seconds=1800;
    if (test=='manual_same') meta.last_switch=base-60;
    if (test=='recent_speed_missing') options.auto_speed_enabled='1';
    let values = test=='sparse'?[400,430]:test=='improved'?[84,86,80]:test=='stable'?[150,170,155]:
        test=='spike'?[130,170,600]:test=='mixed'?[420,330,160]:[320,420,340];
    let actual = assess_switch(state,meta,next,times(base,values),config,base);
    let assessment=files[DECISIONS][0].assessment;
    if (test=='return' || test=='lower_budget') {
        expect(actual && attempts==1 && calls==4 && state.selected_id==a && assessment=='returned','verified_single_return');
        expect(files[BASE+'/selection.json'].auto_select_day==day && files[BASE+'/selection.json'].preferred_id==a,
            'return_consumes_window_and_restores_preference');
    } else {
        expect(!attempts && state.selected_id==b && !actual && assessment!='pending','guard_'+test);
        if (test=='off') expect(!calls && assessment=='degraded','disabled_observes_without_probes');
        if (test=='improved' || test=='stable') expect(assessment==test,'measurement_'+test);
        if (test=='sparse') expect(assessment=='insufficient','sparse_no_action');
    }
    let made=attempts;
    assess_switch(state,meta,next,times(base,values),config,base+60);
    expect(attempts==made && !fs.stat(WATCH), 'no_second_attempt');
}
for (let scenario in ['off','disabled','reboot','profile','apply','hold','hold_late','clock','manual','manual_same',
    'excluded','closed','anytime','cooldown','recent_speed_missing','improved','spike','sparse','mixed','stable','fail','tied',
    'lower_budget','speed_veto','recent_outage','return'])
    fixture(scenario);
files[RECENT_FAILURES] = {[a]:base};
for (let rules in [{stability_enabled:true},{quarantine_enabled:true},{fast_recovery:true}]) {
    let updated = {...state,selected_id:b,managed_hash:'updated'};
    expect(length(planned_candidates(updated,b,state.nodes,rules,base+3599))==1 &&
        planned_candidates(updated,b,state.nodes,rules,base+3599)[0].id==b,
        'confirmed_failure_survives_profile_refresh');
    expect(length(planned_candidates(updated,b,state.nodes,rules,base+3600))==2 &&
        length(planned_candidates(updated,b,state.nodes,rules,base-1))==2 &&
        length(planned_candidates(updated,a,state.nodes,rules,base+1))==2,
        'expired_future_and_active_baseline_allowed');
}
expect(length(planned_candidates(state,b,state.nodes,{},base+1))==2, 'opt_out_preserves_existing_choices');
let observations = {active_id:b,samples:times(base-60,[120,150,180])};
save(WATCH,{});
track_control(observations,b,{ok:false,confirmed:true,at:base},base,true);
expect(!fs.stat(WATCH) && !length(observations.samples), 'control_checkpoint_outage_cancels_watch');
track_control(observations,b,{ok:true,at:base,delay:121},base,true);
track_control(observations,b,{ok:true,at:base+60,delay:122},base+60,true);
expect(journal.typical_delay(observations.samples,base+60)==null, 'new_probe_does_not_restore_stale_samples');
track_control(observations,b,{ok:true,at:base+120,delay:123},base+120,true);
expect(journal.typical_delay(observations.samples,base+120)==122, 'shared_control_median');
// An intervening ordinary checkpoint can happen during a long manual batch.
// Neither its success nor an unknown observation may leave two failures armed.
ctx=committed_settings();
state_seed=()=>state;
meta.selected_id=state.selected_id;
let boot_id = trim(fs.readfile('/proc/sys/kernel/random/boot_id'));
for (let sample in [true,null]) {
    files={};
    observed=()=>sample ? {at:time(),ok:true,delay:125} : null;
    fs.writefile(FAST_FAILURES,'{}');
    fs.writefile(JOB + '/health.request','1');
    control_checkpoint(state);
    expect(!fs.stat(FAST_FAILURES) && files[TMP+'/health-v2.json']?.at != null,
        'batch_checkpoint_cancels_pending_fast_failure');
}
let progress_path=TMP+'/recovery-v2.json';
for (let id in [state.selected_id,b]) {
    files[progress_path]={selected_id:id,fast:true};
    fs.writefile(progress_path,'{}');
    fs.writefile(FAST_FAILURES,'{}');
    files[TMP+'/health-v2.json']={boot:boot_id,endpoint:health_endpoint(),at:time(),mono:monotime(),records:{}};
    recover_active=()=>die('stale_fast_progress_resumed');
    check_active(null,id == state.selected_id ? null : fs.readfile(SETTINGS));
    expect(!fs.stat(FAST_FAILURES) && !fs.stat(progress_path),'selector_or_mode_change_cancels_old_recovery');
}
print(sprintf('%J\n',{passed:tests}));

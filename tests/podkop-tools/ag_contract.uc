// SPDX-License-Identifier: GPL-2.0-only
// Appended to the real backend definitions by the unit runner (no network).
let passed=0;
function assert(ok,label) { if(!ok)die(label);passed++; }
function copy(value) {return json(sprintf('%J',value));}
function rejected(fn, label) {
    let error;
    try { fn(); } catch (e) { error = e.message; }
    assert(error == 'state_conflict', label);
}
// Exercise the real timeout wrapper but leave the native configuration untouched.
let original_run = run, generation_error;
// apply-prepared and recovery may call stage() without a fetch deadline.
// Simulate reaching the last fraction of the task's staging window.
let real_clock = monotime;
monotime = () => real_clock() + 269.7;
run = (args, staging) => original_run(['/bin/sh','-c','/bin/busybox sleep 1; exit 1'], staging);
try { native_generation(); } catch (e) { generation_error = e.message; }
monotime = real_clock;
subscription_started = null;
assert(generation_error == 'generation_timeout' && execution_deadline == null,
    'apply_staging_is_bounded_without_limiting_MAIN_writes');
generation_error = null;
execution_deadline = monotime() + 0.3;
run = args => original_run(['/bin/busybox','sleep','2']);
try { native_generation(); } catch (e) { generation_error = e.message; }
run = original_run;
execution_deadline = null;
assert(generation_error == 'generation_timeout', 'native_deadline_is_not_a_generator_rejection');
// A TERM-resistant generator must not outlive the task and write into a
// later job's staging directory. Use a private marker instead of generated.json.
let marker = '/tmp/late-generation-' + split(fs.readfile('/proc/self/stat'), ' ')[0];
generation_error = null;
execution_deadline = monotime() + 0.3;
run = (args, staging) => original_run(['/bin/sh','-c',
    "trap '' TERM; /bin/busybox sleep 2; echo late > " + q(marker)], staging);
try { native_generation(); } catch (e) { generation_error = e.message; }
run = original_run;
execution_deadline = null;
sleep(950);
let late_write = fs.stat(marker);
if (late_write) fs.unlink(marker);
assert(!late_write, 'unresponsive_generator_cannot_write_after_timeout');
assert(generation_error == 'generation_timeout', 'forced_generator_stop_is_a_timeout');
let fixture_node={id:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',name:'A',outbound:{type:'vless',server:'node.example',server_port:443,uuid:'00000000-0000-4000-8000-000000000001'}};
// The previous serializer emitted sni= for an empty field and sni=null for an
// absent field. Reconstruct its signed input independently of the current writer.
let original_hash = hash;
hash = text => text;
let saved_managed = managed_configuration, saved_api = api, saved_runtime = runtime;
let fixture_link, fixture_out;
managed_configuration = function(nodes, serialize, parse) {
    return { connection_type: 'proxy', proxy_config_type: 'selector',
        selector_proxy_links: map(nodes ? map(nodes, serialize ?? proxy_uri) : [fixture_link], parse ?? server_uri) };
};
api = () => ({ all: ['main-1-out'], now: 'main-1-out' });
runtime = () => ({ outbounds: [{ type: 'selector', tag: 'main-out', outbounds: ['main-1-out'] }, fixture_out] });
for (let missing in [false, true]) {
    let node = copy(fixture_node);
    node.outbound.tls = missing ? { enabled: true } : { enabled: true, server_name: '' };
    let old = { schema_version: 2, nodes: [node], selected_id: node.id };
    let managed = managed_configuration(old.nodes);
    managed.selector_proxy_links[0].query.sni = missing ? 'null' : '';
    old.managed_hash = hash(canonical(managed));
    old.state_hash = state_digest(old);
    let before = canonical(old);
    fixture_link = proxy_uri(node);
    fixture_out = { ...node.outbound, tls: { enabled: true }, tag: 'main-1-out' };
    assert(actual_selection(old) == node.id, 'accepted old signature with native omitted SNI');
    let interrupted = { before_managed: old.managed_hash, after_managed: 'different' };
    assert(transaction_owns_main(interrupted, old), 'interrupted 0.3.2 apply before write');
    fixture_link = replace(fixture_link, 'security=tls', 'security=tls&sni=');
    assert(actual_selection(old) == node.id, 'empty native SNI is equivalent');
    assert(canonical(old) == before, 'legacy SNI signature validated without resealing');
    fixture_link = replace(fixture_link, 'sni=', 'sni=null');
    rejected(() => actual_selection(old), 'literal null hostname is distinct');
    fixture_link = proxy_uri(node);
    fixture_out.tls.server_name = 'changed-sni';
    rejected(() => actual_selection(old), 'different runtime TLS hostname is distinct');
    fixture_link = replace(fixture_link, 'security=tls', 'security=tls&sni=changed-sni');
    assert(!transaction_owns_main(interrupted, old), 'foreign MAIN cannot satisfy old transaction');
    fixture_link = proxy_uri(node);
    assert(transaction_owns_main({ rollback_managed: hash(canonical(managed_configuration())) }, old),
        'normalized MAIN written during an interrupted rollback');
    old.nodes[0].outbound.server_port++;
    rejected(() => validate_state(old), 'changed old signed outbound');
    old.state_hash = state_digest(old);
    rejected(() => validate_state(old), 'legacy digest must match exact configuration');
}
managed_configuration = saved_managed; api = saved_api; runtime = saved_runtime;
hash = original_hash;
let skip_ru = { get: (config, section, key) => key == 'exclude_ru_automatic' ? '1' : null };
let alternate = { ...fixture_node, id: 'alternate', outbound: { ...fixture_node.outbound, server_port: 444 } };
let marked = { ...fixture_node, id: 'mirror', name: '[RU] Mirror' };
let exclusions = automatic_exclusions(skip_ru, [fixture_node, alternate], [marked]);
assert(!automatic_allowed(fixture_node, exclusions), 'fresh_RU_label_blocks_accepted_copy_of_same_profile');
assert(automatic_allowed(alternate, exclusions), 'fresh_RU_label_does_not_block_a_different_connection');
assert(automatic_allowed(fixture_node, automatic_exclusions({ get: () => null }, [fixture_node], [marked])),
    'pending_label_cannot_override_disabled_RU_filter');
let original_configuration = ctx, original_health = health;
ctx = skip_ru;
health = () => true;
exclusions = automatic_exclusions(ctx, [marked], [fixture_node, alternate]);
assert(healthy_fallback([fixture_node, alternate], null, exclusions) == alternate.id,
    'automatic_apply_skips_pending_copy_of_accepted_RU_profile');
ctx = original_configuration;
health = original_health;
// Replaced namesakes stage normally, without touching production files.
let duplicate_nodes = map(['a','b'], (label,i) => ({
    ...fixture_node, id:label, name:'Alpha', outbound:{...fixture_node.outbound,server:label+'.example'}
}));
let mem = {}, now = time(), disk_save = save, disk_load = load;
save = function(path, value) { mem[path] = value; };
load = (path, fallback) => mem[path] ?? fallback;
require_operation = () => true;
state_seed = () => mem[BASE + '/state.json'];
actual_selection = () => 'a';
mem[BASE + '/state.json'] = { nodes:duplicate_nodes, selected_id:'a' };
download_subscription = () => ({
    nodes:map(duplicate_nodes, n => ({name:n.name, outbound:{...n.outbound,server:'new-'+n.outbound.server}})),
    verified_at:now, used:'direct', skipped:[], source_order:{}
});
let saved_stage = stage, staged = 0;
stage = function(candidate) { staged++; };
hash = value => value;
mem[TMP + '/status.json'] = { fetch_stage_error:'prior_error', last_apply_error:'prior_error' };
fetch();
assert(!mem[TMP + '/status.json'].fetch_stage_error && !mem[TMP + '/status.json'].last_apply_error &&
    staged == 1 && mem[BASE+'/pending.json']?.fallback_used, 'namesakes_staged_after_validation');
let view = journal_report();
assert(view.preview_version && length(view.preview.added)==2 && length(view.preview.removed)==2 &&
    !length(view.preview.changed) && view.preview.preferred_removed == 1 &&
    index(canonical(view.preview),'.example')<0, 'replacement_preview_lists_labels_and_lost_preference');
assert(mem[BASE+'/state.json'].selected_id=='a','fetch_keeps_live_selection');
delete mem[BASE+'/pending.json'];
stage = saved_stage;
hash = original_hash;
// A manual check also needs an inner deadline so it can invalidate the
// previous preview before the 300-second task watchdog kills the worker.
let elapsed = monotime(), previous_clock = monotime;
monotime = () => elapsed;
state_seed = () => ({nodes:[fixture_node],selected_id:fixture_node.id});
download_subscription = () => ({nodes:[fixture_node],verified_at:time(),skipped:[],source_order:{}});
accept_snapshot = function() { elapsed += 260; budget(300); };
fetch();
assert(mem[TMP + '/status.json'].fetch_stage_error == 'generation_timeout' && execution_deadline == null,
    'manual_staging_timeout_reported_inside_task_watchdog');
monotime = previous_clock;
// The emergency search can run for another 20 s after the fetch has ended.
fs.mkdir(TMP, 0700);
let made_job = !fs.stat(JOB);
if (made_job) fs.mkdir(JOB, 0700);
let file = JOB + '/subscription.json', seen_progress, during_fetch, reserve_probed = false;
save = (path, value) => path == file ? disk_save(path, value) : null;
load = (path, fallback) => path == file ? disk_load(path, fallback) : fallback;
hash = value => value;
selection_state = () => ({selected_id:fixture_node.id, preferred_id:fixture_node.id});
record_uptime = () => {};
record_history = () => {};
fetch = function() { subscription_stage('prepare'); during_fetch = subscription_progress(); die('subscription_unavailable_or_invalid'); };
strict_probe = function(node) {
    if (node == alternate) { reserve_probed = true; seen_progress = subscription_progress(); }
    return false;
};
recover_active({nodes:[fixture_node,alternate]},fixture_node.id);
fs.unlink(file);
if (made_job) fs.rmdir(JOB);
assert(during_fetch?.stage == 'prepare' && reserve_probed && !seen_progress,'recovery_drops_failed_fetch_progress_before_reserve_search');
// Simulate a curl timeout immediately followed by the full port cleanup wait.
reserve_probed = false;
elapsed = 100;
monotime = () => elapsed;
fetch = function() {
    elapsed = execution_deadline - 0.2 + 2;
    die('subscription_unavailable_or_invalid');
};
recover_active({nodes:[fixture_node,alternate]},fixture_node.id);
assert(reserve_probed && execution_deadline == 145, 'slow_cleanup_keeps_first_reserve_probe_in_original_budget');
// A failed local probe must not pin the search to one profile.
let later = { ...alternate, id:'later', outbound:{...alternate.outbound,server_port:445} };
let last = { ...alternate, id:'last', outbound:{...alternate.outbound,server_port:446} };
let cluster = {nodes:[fixture_node,alternate,later,last]}, attempted=[], chosen=null;
mem={};
save = function(path,value) { mem[path]=copy(value); };
load = (path,fallback) => mem[path] ?? fallback;
actual_selection = () => fixture_node.id;
best_latency_enabled = () => false;
priorities = () => [];
expire_pending = () => null;
fetch = () => {};
activate_verified = function(state, selected, target) { chosen=target.id; };
strict_probe = function(node) {
    push(attempted,node.id);
    if (node == fixture_node) return false;
    return node == later ? true : null;
};
recover_active(cluster,fixture_node.id);
assert(chosen == later.id && length(attempted)==3, 'local_probe_error_must_not_hide_a_working_reserve');
mem={}; chosen=null; attempted=[];
strict_probe = function(node) {
    push(attempted,node.id);
    return node == fixture_node ? false : null;
};
recover_active(cluster,fixture_node.id);
assert(!chosen && length(attempted)==3, 'repeated_local_errors_are_bounded_and_never_switch');
elapsed+=61;
recover_active(cluster,fixture_node.id);
assert(!chosen && attempted[4]==last.id, 'next_pass_reaches_unvisited_reserve_after_local_errors');
elapsed+=61;
recover_active(cluster,fixture_node.id);
assert(!chosen && attempted[6]==alternate.id, 'unknown_profiles_can_be_retried_after_sweep');
mem={}; attempted=[];
strict_probe = function(node) { push(attempted,node.id); return node==fixture_node ? null : true; };
recover_active(cluster,fixture_node.id);
assert(!chosen && length(attempted)==1, 'unknown_active_result_does_not_authorize_recovery');
// An explicit reserve must not be overtaken by a faster unlisted server.
best_latency_enabled = () => true;
priorities = () => [later.id];
ranked_reserves = () => [alternate];
health = () => true;
assert(healthy_fallback(cluster.nodes,fixture_node.id) == later.id, 'apply_honors_explicit_reserve_before_ranking');
mem={}; chosen=null; attempted=[];
let rotated = { ...later, outbound:{...later.outbound,server_port:447} };
expire_pending = () => ({verified_at:time(),nodes:[rotated]});
strict_probe = function(node) {
    push(attempted,node.outbound.server_port);
    return node != fixture_node && node != rotated;
};
recover_active(cluster,fixture_node.id);
assert(chosen == later.id && join(',',attempted)=='443,447,445', 'recovery_checks_both_explicit_profiles_before_ranking');
mem={}; chosen=null;
strict_probe = node => node == alternate;
recover_active(cluster,fixture_node.id);
assert(chosen == alternate.id, 'unreachable_explicit_reserve_does_not_block_ranked_fallback');
mem={}; chosen=null;
selection_state = () => ({selected_id:fixture_node.id,preferred_id:last.id});
strict_probe = node => node != fixture_node;
recover_active(cluster,fixture_node.id);
assert(chosen == last.id, 'preferred_precedes_configured_reserves_and_ranking');
// Simulate provider delays and UCI changes around a saved-profile switch.
let options = {enabled:'1',fast_recovery:'1'}, downloads = 0;
ctx = {get:(pkg,section,key) => options[key]};
committed_settings = () => ctx;
let contents = fs.readfile(SETTINGS);
fetch = () => {downloads++;};
expire_pending = () => null;
outage_snapshot = () => ({});
selection_state = () => ({selected_id:fixture_node.id,preferred_id:fixture_node.id});
strict_probe = function(node) { push(attempted,node.id); return node != fixture_node; };
mem={}; chosen=null; attempted=[];
recover_active(cluster,fixture_node.id,ctx,time()-30,contents);
assert(!downloads && chosen == later.id && attempted[1] == later.id, 'fast_recovery_preserves_explicit_reserve');
mem={}; chosen=null; attempted=[];
options.automatic_excluded_ids = [later.id];
recover_active(cluster,fixture_node.id,ctx,time()-30,contents);
assert(!downloads && chosen == alternate.id && index(attempted,later.id)<0, 'fast_recovery_skips_excluded');
delete options.automatic_excluded_ids;
mem={}; chosen=null; attempted=[];
strict_probe = function(node) { push(attempted,node.id); return node == last; };
recover_active(cluster,fixture_node.id,ctx,time()-30,contents);
assert(downloads == 1 && chosen == last.id && length(attempted) == 4,
    'two_bad_saved_reserves_then_fetch_and_probe_remaining');
mem={}; chosen=null; attempted=[];
strict_probe = node => true;
recover_active(cluster,fixture_node.id,ctx,time()-30,contents);
assert(downloads == 1 && !chosen, 'independent_active_success_vetoes_fast_switch');
mem={}; chosen=null; attempted=[];
strict_probe = function(node) {
    if (node == fixture_node) return false;
    options.fast_recovery = '0';
    return true;
};
let interrupted;
try { recover_active(cluster,fixture_node.id,ctx,time()-30,contents); }
catch (e) { interrupted = e.message; }
assert(!chosen && interrupted == 'selection_changed', 'disabled_during_probe_cannot_switch');
options.fast_recovery = '1';
let failed_preferred = {...later,id:sprintf('%064x',7)};
mem={[RECENT_FAILURES]:{[failed_preferred.id]:time()}};
priorities = () => [failed_preferred.id];
ranked_reserves = () => [];
let backups = [failed_preferred,alternate];
health = () => true;
assert(healthy_fallback(backups,null) == alternate.id, 'apply_defers_recently_failed_reserve');
health = n => n.id == failed_preferred.id;
assert(healthy_fallback(backups,null) == failed_preferred.id, 'apply_keeps_last_resort');
monotime = previous_clock;
print(sprintf('%J\n',{passed}));

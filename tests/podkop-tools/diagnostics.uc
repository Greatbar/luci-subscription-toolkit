// SPDX-License-Identifier: GPL-2.0-only
// Executed with the unmodified backend function definitions, in disposable tmpfs.
let count = 0;
function check(condition, name) { if (!condition) die(name); count++; }
for (let pair in [[0,1],[32767,1],[32768,2],[40959,2],[40960,4],[65535,4],[65536,8]]) {
    check(light_probe_slots(pair[0], 24) == pair[1], 'adaptive_probe_slots_' + pair[0]);
    check(light_probe_slots(pair[0], 1) == 1, 'single_probe_no_idle_workers');
}
check(light_probe_slots(65536, 3) == 3, 'short_queue_bounds_workers');
let listeners = "  sl  local_address rem_address st\n" +
    "   0: 0100007F:4206 00000000:0000 01\n" +
    "   1: 00000000:421D 00000000:0000 0A\n";
check(!probe_ports_busy(listeners,16902,23) && probe_ports_busy(listeners,16902,24),
    'last_listener_blocks_full_range_only');
check(probe_ports_busy(listeners,16925,1) && !probe_ports_busy(listeners,16926,1),
    'single_listener_and_adjacent_port');
fs.mkdir(TMP, 0700);
let fake = {}, node = { id: 'one', name: 'A', outbound: { type:'vless', server:'node.example' } };
let settings = { get: (name, section, key) => fake[key] };
ctx = settings;
let calls = 0, checks = 0, versions = 0;
fake.connection_type='proxy'; fake.proxy_config_type='selector'; fake.config_path='/etc/sing-box/config.json';
runtime = () => ({outbounds:[{type:'selector',tag:'main-out',outbounds:['main-1-out']}],route:{final:'direct-out'}});
let actual_api = api;
api = () => { calls++; return {type:'Selector',all:['main-1-out'],now:'main-1-out'}; };
run = args => {
    if (args[0]=='/usr/bin/sing-box') versions++;
    if (args[0]=='/usr/libexec/podkop-tools/generate') checks++;
    return {out:'',code:0};
};
fs.unlink(TMP+'/capabilities.json');
public_status(); public_status();
check(calls==2,'one_selector_per_status');
check(versions==1 && checks==1,'repeat_status_reuses_binary_checks');
let release_info = fs.stat('/etc/openwrt_release');
let cached_info = json(load(TMP+'/capabilities.json').key);
check(release_info.inode != null && cached_info[4][0] === release_info.inode,
    'status_cache_tracks_binary_replacement_even_at_same_size_and_time');
try { generation_requirements(); } catch (_) {}
check(checks==2,'operation_rechecks_generator');
let value = {latency:14,latency_at:time(),at:time(),mbps:19,service:{ok:true,at:time()}};
let profile = canonical(node.outbound);
value.profile_signature = value.latency_profile_signature = value.service.profile_signature = profile;
write_latency_test(value,node,{ok:true,delay:14},'isolated',health_endpoint(),time());
value.speed_context=speed_context();
value.service.context=canonical(service_contract());
let visible = () => visible_test(node, value, health_endpoint(), speed_context(), service_context(), time());
check(!visible().speed_stale && !visible().service.stale && !visible().latency_stale,'same_context');
let original_quality = quality_context(node);
check(quality_context(node,true)!=original_quality,'direct_not_a_legacy_comparison');
let rotated = {outbound:{...node.outbound,server_port:443}};
let initial_failback = failback_context(rotated,node);
let ranked = () => best_latency_metrics([node],{}, {one:value},time(),'isolated',health_endpoint());
check(ranked().one.speed == 19 && !visible().latency_dns, 'current_probe_usable_and_resolver_private');
for (let key in ['bootstrap_dns','bootstrap_port']) {
    fake[key] = key == 'bootstrap_dns' ? '192.0.2.1' : '5454';
    let result = visible();
    check(failback_context(rotated,node) != initial_failback && failback_context(node,node) == profile,
        'resolver_change_resets_rotated_preferred_successes_only');
    check(result.speed_stale && result.service.stale && result.latency_stale &&
        original_quality != quality_context(node) && !ranked().one, 'resolver_change_invalidates_probe_results');
    delete fake[key];
}
delete value.latency_dns;
check(visible().latency_stale && !ranked().one,'legacy_isolated_probe_needs_refresh');
write_latency_test(value,node,{ok:true,delay:14},'clash',health_endpoint(),time());
fake.bootstrap_port='5454';
check(!visible().latency_stale && visible().speed_stale,'clash_latency_independent_of_probe_dns');
delete fake.bootstrap_port;
fake.service_url='https://service.example/token';
check(visible().service.stale && !visible().speed_stale,'service_contract_changed');
fake.speed_seconds='3';
check(visible().speed_stale,'speed_duration_changed');
fake.speed_seconds='6';
value.at=time()-1801;
check(visible().speed_expired && visible().speed_stale && !visible().latency_stale,'old_speed_only');
check(index(canonical(visible()),'node.example') < 0 && !visible().speed_context && !visible().service.context,'no_signatures_or_urls');
delete fake.service_url;
let older = time() - 3;
let cached = { ...value, latency_at:older, at:older, service:{ ...value.service, at:older } };
delete cached.latency_ok_at;
let view_cached = () => visible_test(node,cached,health_endpoint(),speed_context(),service_context(),time());
let legacy = view_cached();
check(legacy.latency_at == older && legacy.at == older && legacy.service.at == older &&
    !legacy.latency_ok_at && !legacy.speed_ok_at && !legacy.service_ok_at, 'success_timestamps_visible_once_as_in_r7');
for (let i = 0; i < 2; i++) {
    write_latency_test(cached,node,{ok:false},'clash',health_endpoint(),time());
    write_speed_test(cached,node,{error:'speed_failed'},time());
    write_service_test(cached,{ ...cached.service, at:time(), ok:false, error:'service_probe_failed' });
}
check(view_cached().latency_ok_at == older && view_cached().speed_ok_at == older &&
    view_cached().service_ok_at == older && cached.latency == null && cached.mbps == null && !cached.service.ok,
    'last_success_survives_subsequent_errors_without_reusing_old_metrics');
let shifted = visible_test(rotated,cached,health_endpoint(),speed_context(),service_context(),time());
check(!shifted.latency_ok_at && !shifted.speed_ok_at && !shifted.service_ok_at,'changed_profile_hides_old_success');
write_latency_test(cached,rotated,{ok:false},'clash',health_endpoint(),time());
write_speed_test(cached,rotated,{error:'speed_failed'},time());
write_service_test(cached,{...cached.service,profile_signature:canonical(rotated.outbound)});
check(!cached.latency_ok_at && !cached.speed_ok_at && !cached.service_ok_at,'changed_profile_failure_drops_old_success');
let series = {}, stamp = time() - 360;
let view_series = now => visible_test(node,series,health_endpoint(),speed_context(),service_context(),now);
for (let rate in [100, 4, 6, 9, 2, 45]) {
    write_speed_test(series,node,{mbps:rate,short_sample:rate>40},stamp);
    write_latency_test(series,node,{ok:true,delay:rate*2},'isolated',health_endpoint(),stamp);
    stamp += 60;
}
let summary = view_series(stamp);
check(summary.mbps == 45 && summary.short_sample && summary.latency == 90 &&
    summary.speed_summary.count == 5 && summary.speed_summary.median == 6 &&
    summary.speed_summary.min == 2 && summary.speed_summary.max == 45 &&
    summary.latency_summary.count == 5 && summary.latency_summary.median == 12 &&
    summary.latency_summary.min == 4 && summary.latency_summary.max == 90 &&
    !summary.speed_history && !summary.latency_history, 'bounded_summary_distinct_from_last_reading');
let half = view_series(stamp+780);
check(half.latency_summary.count == 2 && half.latency_summary.median == 47 &&
    half.speed_summary.count == 5 && !view_series(stamp+781).latency_summary &&
    !view_series(stamp+1681).speed_summary, 'summary_excludes_individually_expired_samples');
fake.probe_timeout_seconds='1';
check(!view_series(stamp).latency_summary && view_series(stamp).speed_summary &&
    !manual_performance_metrics([node],{[node.id]:series},stamp,health_endpoint())[node.id],
    'timeout_change_invalidates_latency_history_and_nomination');
delete fake.probe_timeout_seconds;
fake.bootstrap_port='5454';
check(!view_series(stamp).speed_summary && !view_series(stamp).latency_summary, 'summary_private_to_probe_settings');
write_speed_test(series,node,{mbps:9},stamp);
write_latency_test(series,node,{ok:true,delay:25},'isolated',health_endpoint(),stamp);
check(!view_series(stamp).speed_summary && !view_series(stamp).latency_summary,'resolver_change_clears_previous_samples');
delete fake.bootstrap_port;
for (let i in [1,2]) {
    write_speed_test(series,node,{mbps:i},stamp+i);
    write_latency_test(series,node,{ok:true,delay:i},'clash',health_endpoint(),stamp+i);
}
check(view_series(stamp+2).speed_summary.median == 1.5 && view_series(stamp+2).latency_summary.count == 2,
    'median_even_sample_count');
write_speed_test(series,node,{error:'transfer_timeout'},stamp+3);
write_latency_test(series,node,{ok:false,error:'tls_failed'},'clash',health_endpoint(),stamp+3);
check(!view_series(stamp+3).speed_summary && !view_series(stamp+3).latency_summary,
    'failure_cannot_expose_old_summary');
check(probe_unreachable(28,{http_code:0}) && probe_unreachable(35,{http_code:0}) &&
    !probe_unreachable(28,{http_code:200}) && !probe_unreachable(60,{http_code:0}) &&
    !probe_unreachable(0,{http_code:403}), 'only_transport_failures_before_http_count_as_unreachable');
let start = 1767225600; // 2026-01-01 00:00 UTC
let counters = maintenance.traffic_periods({since:start},start);
maintenance.account(counters,{size_download:131072.0});
maintenance.account(counters,{size_download:17,size_upload:524288},true);
check(counters.day.down == 131089 && counters.day.up == 524288 && counters.month.down == 131089 &&
    counters.month.up == 524288 && counters.day.key == 20260101 && !counters.month.partial,'payload_count_includes_partial_upload');
maintenance.account(counters,{size_upload:28},true);
check(counters.day.partial && counters.month.partial && counters.day.up == 524316 && counters.day.down == 131089,
    'missing_download_metrics_keep_upload');
let tomorrow = maintenance.traffic_periods(counters,start+86400);
check(tomorrow.day.down == 0 && !tomorrow.day.partial && tomorrow.month.down == 131089 && tomorrow.month.partial,
    'day_rollover_preserves_month');
let feb = maintenance.traffic_periods(counters,start+86400*31);
check(feb.day.down == 0 && feb.month.down == 0 && feb.month.key == 202602 && !feb.month.partial,'month_rollover');
check(maintenance.traffic_periods(counters,start-1).since == null,'clock_rewind_before_start');
// Crossing midnight backwards loses the previous bucket. Crossing it again
// also cannot reconstruct the bytes already observed after midnight.
for (let days in [2,31]) {
    let midnight = start + days * 86400;
    let totals = maintenance.traffic_periods({since:start},midnight-1);
    maintenance.account(totals,{size_download:1024});
    totals = maintenance.traffic_periods(totals,midnight);
    maintenance.account(totals,{size_download:500});
    totals = maintenance.traffic_periods(totals,midnight-1);
    maintenance.account(totals,{size_download:128});
    check(totals.day.partial && totals.month.partial == (days == 31) &&
        (days == 31 || totals.month.down == 1652), 'rewind_marks_only_lost_periods');
    totals = maintenance.traffic_periods(totals,midnight);
    check(totals.day.partial && totals.month.partial == (days == 31), 'rewound_period_stays_incomplete');
    check(!maintenance.traffic_periods(totals,midnight+86400).day.partial, 'new_day_after_rewind');
}
let first_of_month = start + 31 * 86400, shifted_totals = null;
for (let at in [first_of_month,first_of_month-1,first_of_month+1]) {
    shifted_totals = maintenance.traffic_periods(shifted_totals, at);
    shifted_totals.since ??= at;
    maintenance.account(shifted_totals, {size_download:500});
}
check(shifted_totals.day.partial && shifted_totals.month.partial, 'rewind_before_first_sample_marks_both_periods');
let process = maintenance.process_kind;
check(process(['/usr/bin/sing-box','run','-c','/etc/sing-box/config.json']) == 'main_kib' &&
    process(['/usr/bin/sing-box','run','-c',JOB+'/probe.json']) == 'probe_kib' &&
    !process(['/usr/bin/sing-box','run','-c','/tmp/other.json']) &&
    process(['/usr/bin/curl','--config',JOB+'/curl.cfg']) == 'toolkit_kib' &&
    !process(['/usr/bin/curl','--config','/tmp/external.cfg']), 'memory_classification');
// This suite runs inside disposable tmpfs. Restore existing caches after the
// reset scenario so the following integration fixtures see the original state.
let paths = ['tests.json','quality.json','status.json','auto-speed.json','traffic.json','batch-other.json'];
let original_files = {};
for (let file in paths) original_files[file] = fs.readfile(TMP+'/'+file);
fs.unlink(TRAFFIC);
account_transfer({size_download: +('262144')});
account_transfer({size_download: 15,size_upload: +('1048576')},true);
flush_traffic();
let accounted = current_traffic(time());
check(accounted.day.down == 262159 && accounted.month.up == 1048576 && accounted.since > 0,
    'curl_payload_accumulates_and_survives_reload');
let prev = time()-5, token_file = TMP+'/batch-'+sprintf('%064x',time())+'.json';
save(TMP+'/tests.json',{one:{at:prev,mbps:30},two:{speed_started_at:prev,latency:20},three:{at:prev-65}});
save(TMP+'/quality.json',{started_at:prev,data:{direct_only:true}});
save(TMP+'/status.json',{batch:{done:2},measurement:{sequence:42},pending:true,auto_speed:{reason:'short_sample_pending'}});
save(TMP+'/auto-speed.json',{at:12,cursor:1,ids:['one','two'],pending:'provisional-win'});
save(TMP+'/traffic.json',tomorrow);
save(TMP+'/batch-other.json',{unrelated:true});
save(token_file,{done:2});
reset_tests();
let kept = latency_tests(), quality_cache = load(TMP+'/quality.json'), state_cache = load(TMP+'/status.json');
let auto_guard = load(TMP+'/auto-speed.json');
check(!auto_guard.pending && !state_cache.auto_speed && auto_guard.cursor == 1 &&
    canonical(auto_guard.ids) == canonical(['one','two']), 'reset_discards_short_sample_confirmation_only');
check(manual_cooldown(kept.one,time()) && manual_cooldown(kept.two,time()) && !kept.three &&
    kept.one.mbps == null && kept.two.latency == null,'reset_keeps_recent_speed_guard_including_legacy');
check(quality_cache.started_at == prev && !quality_cache.data && load(TMP+'/auto-speed.json').at == 12 &&
    load(TMP+'/traffic.json').month.down == 131089 && !state_cache.batch && !state_cache.measurement && state_cache.pending &&
    !fs.stat(token_file) && load(TMP+'/batch-other.json').unrelated, 'reset_preserves_guard_counters_and_unrelated_files');
for (let file, data in original_files) {
    if (data == null) fs.unlink(TMP+'/'+file);
    else fs.writefile(TMP+'/'+file,data);
}
let oversized = TMP + '/size-check.json';
save(oversized, {ok:true});
let huge='abcdefgh';for(let i=0;i<19;i++) huge+=huge;
try { save(oversized, huge); } catch (_) {}
check(load(oversized).ok, 'oversize_preserves_previous');
fs.unlink(oversized);
// Inspect real API request arguments without sending a network request.
fs.mkdir(JOB, 0700);
runtime = () => ({experimental:{clash_api:{external_controller:'127.0.0.1:9090'}}});
let timeout_arg;
run = args => {
    timeout_arg = +args[index(args, '--max-time') + 1];
    return {out:index(args, '--write-out') < 0 ? '{}' : '{}\n200',code:0};
};
ARGV[0] = 'status';
actual_api('/proxies/main-out');
check(timeout_arg == 2, 'poll_does_not_wait_for_full_operation_timeout');
ARGV[0] = 'select';
actual_api('/proxies/main-out', 'PUT', {name:'fixture'});
check(timeout_arg == 8, 'selection_timeout_preserved');
actual_api('/proxies/main-out/delay', null, null, true);
check(timeout_arg == 6, 'control_timeout_preserved');
// Real workers run curl --version, without opening a socket. Force two
// slots, six initial jobs, then observe each refill decision in tmpfs.
batch_request = {token:sprintf('%064x', time())};
let cancel_file = TMP + '/cancel-' + batch_request.token;
fs.writefile(JOB + '/batch-token', batch_request.token + '\n');
fs.writefile(JOB + '/deadline', (int(monotime()) + 60) + '\n');
let pool_jobs = [];
for (let i = 0; i < 10; i++) {
    let key = i + '-latency';
    push(pool_jobs, { key });
    fs.writefile(JOB + '/' + key + '.cfg', 'version\n');
}
let real_priority = priority_waiting, real_memory = available_memory_kib;
for (let scenario in ['free','health','priority','pressure','cancel','speed']) {
    let seen = {}, speed = scenario == 'speed';
    available_memory_kib = () => scenario == 'pressure' ? 32000 : 33000;
    priority_waiting = () => scenario == 'priority';
    let take = job => {
        check(!seen[job.key], 'no_duplicate_claim');
        seen[job.key] = true;
        if (scenario == 'health') fs.writefile(JOB + '/health.request', '');
        if (scenario == 'cancel') fs.writefile(cancel_file, '');
    };
    let n = batch_pool(pool_jobs, 0, speed ? 1 : 2, speed, take);
    let issued = int(trim(fs.readfile(JOB + '/queue.total')));
    check(n == length(keys(seen)) && n <= issued, 'pool_counts_' + scenario);
    if (scenario == 'free') {
        check(issued > 6, 'refills_light_queue');
        while (n < length(pool_jobs)) {
            let processed = batch_pool(pool_jobs, n, 2, false, take);
            check(processed > 0, 'unclaimed_jobs_resume');
            n += processed;
        }
        check(length(keys(seen)) == length(pool_jobs), 'each_probe_once');
    } else if (scenario == 'cancel') {
        check(issued == 6 && batch_pool(pool_jobs, 0, 2, false, take) == 0, 'cancel_no_refill');
        fs.unlink(cancel_file);
    } else {
        check(issued == (speed ? 2 : 6) && n == issued, 'drain_window_' + scenario);
    }
    fs.unlink(JOB + '/health.request');
}
// A refill racing the last completion must not reopen a drained pool.
fs.writefile(JOB + '/queue.total', '3\n');
let late = fs.popen('/usr/libexec/podkop-tools/probe-worker', 'r');
let events = late.read('all');
check(late.close() == 0 && !events && trim(fs.readfile(JOB + '/queue.next')) == '2 closed',
    'late_refill_does_not_restart_retired_workers');
fs.writefile(JOB + '/deadline', '0\n');
check(batch_pool(pool_jobs, 0, 2, false, () => die('dispatched_after_deadline')) == 0,
    'deadline_no_dispatch');
available_memory_kib = real_memory;
priority_waiting = real_priority;
for (let name in fs.lsdir(JOB)) fs.unlink(JOB + '/' + name);
fs.rmdir(JOB);
print(sprintf('%J\n',{passed:count}));

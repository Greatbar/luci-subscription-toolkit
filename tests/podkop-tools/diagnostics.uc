// SPDX-License-Identifier: GPL-2.0-only
// Executed with the unmodified backend function definitions, in disposable tmpfs.
let count = 0;
function check(condition, name) { if (!condition) die(name); count++; }
// No network. Exercise a bounded HEAD check independently of
// the measurement service and ensure DNS cannot redirect it to a local IP.
let site_runner = run, dig_result = { out:'alias.example.\n198.18.1.1\n', code:0 };
run = () => ({out:'Tags: with_utls,with_clash_api\n',code:0});
check(!native_hy2_available(),'stock_generator_without_quic_cannot_import_hy2');
native_hy2 = null;
run = site_runner;
let head_result = { out:'405 0.500500', code:0 }, head_args, lookups = 0;
let site_replies = [], site_requests = [];
run = args => {
    if (args[0] == '/usr/bin/dig') {
        lookups++;
        check(index(args,'@127.0.0.1') >= 0 && args[-1] == 'A', 'site_local_dns_only');
        return dig_result;
    }
    check(args[0] == '/usr/bin/curl' && index(args,'--head') >= 0 &&
        index(args,'--location') < 0 && index(args,'--insecure') < 0 &&
        args[index(args,'--max-redirs') + 1] == '0', 'site_head_without_redirect');
    check(args[index(args,'--write-out') + 1] == '%{http_code} %{time_starttransfer}', 'site_uses_time_to_first_byte');
    head_args = args;
    push(site_requests, args);
    return length(site_replies) ? shift(site_replies) : head_result;
};
check(site_check('localhost').error == 'invalid_site' && !lookups, 'site_whitelist_before_dns');
for (let key in ['youtube','telegram','x','chatgpt','google','instagram','discord']) {
    let response = site_check(key);
    check(response.ok && response.site == key && response.dns == 'fakeip' && response.http_status == 405 &&
        response.delay_ms == 501 && response.error == null && index(canonical(response),'198.18.') < 0,
        'site_http_reply_is_not_service_status');
    if (key == 'google') check(head_args[-1] == 'https://www.google.com/', 'site_google_endpoint');
    let name = split(head_args[-1],'/')[2];
    check(head_args[index(head_args,'--resolve')+1] == name + ':443:198.18.1.1', 'site_pin_probed_address');
}
for (let pair in [['200 0.142490',142],['302 1.075901',1076],['503 0.012500',13],['200 invalid', null]]) {
    head_result = { out:pair[0], code:0 };
    let response = site_check('x');
    check(response.delay_ms === pair[1] && response.http_status == int(pair[0]) && !response.error,
        'site_http_timing_rounding');
}
head_result = { out:'000 0.000000', code:0 };
let absent_http = site_check('x');
check(absent_http.error == 'transfer_failed' && absent_http.delay_ms == null, 'site_no_http_no_duration');
head_args = null;
for (let ip in ['0.0.0.0','127.0.0.1','169.254.169.254','10.0.0.1','192.168.0.1','172.31.0.1']) {
    dig_result.out = ip + '\n';
    check(site_check('x').error == 'address_blocked' && !head_args, 'site_no_private_request');
}
dig_result.out = 'alias.example.\n999.0.0.1\n';
check(site_check('x').dns == 'no_answer' && !head_args, 'site_missing_address');
dig_result.code = 9;
check(site_check('x').dns == 'failed' && !head_args, 'site_dns_timeout');
dig_result = { out:'198.19.0.1\n', code:0 };
head_result = { out:'000 0.000000', code:60 };
let failed_site = site_check('x');
check(failed_site.dns == 'fakeip' && failed_site.error == 'tls_failed' && failed_site.http_status == null &&
    failed_site.delay_ms == null,
    'site_tls_error_not_http');
head_result = { out:'200 0.532100', code:28 };
let interrupted = site_check('x');
check(interrupted.error == 'transfer_timeout' && interrupted.delay_ms == null, 'site_timeout_omits_partial_timing');
let ok_head = {out:'200 0.120000',code:0}, slow_head = {out:'200 1.600000',code:0};
let timeout_head = {out:'000 0.000000',code:28};
for (let replies in [[slow_head,ok_head,ok_head],[ok_head,slow_head,ok_head]]) {
    site_requests = []; site_replies = replies;
    let response = site_check('x');
    check(response.delay_ms == 120 && response.attempts == 3 && response.samples == 3 &&
        response.min_ms == 120 && response.max_ms == 1600, 'site_median_resists_single_slow_reply');
}
site_requests = []; site_replies = [timeout_head,ok_head,ok_head];
dig_result.out = '198.19.0.1\n198.18.1.1\n';
let recovered_site = site_check('x');
check(recovered_site.delay_ms == 120 && recovered_site.samples == 2 && recovered_site.attempts == 3 &&
    recovered_site.retry_error == 'transfer_timeout' && !recovered_site.error &&
    index(site_requests[0],'x.com:443:198.19.0.1') >= 0 && index(site_requests[1],'x.com:443:198.18.1.1') >= 0 &&
    index(site_requests[2],'x.com:443:198.18.1.1') >= 0, 'site_recovers_on_another_validated_address');
site_requests = []; site_replies = [ok_head,{out:'200 0.140000',code:0},timeout_head];
let late_timeout = site_check('x');
check(late_timeout.samples == 2 && late_timeout.delay_ms == 130 && late_timeout.retry_error == 'transfer_timeout',
    'last_timeout_preserves_valid_samples');
let site_clock = monotime, ticks = [0,0,3,4];
monotime = () => shift(ticks);
site_requests = []; site_replies = [timeout_head,ok_head];
dig_result.out = '198.19.0.1\n8.8.8.8\n';
let bounded = site_check('x');
monotime = site_clock;
check(bounded.attempts == 2 && bounded.samples == 1 && bounded.delay_ms == 120 &&
    index(site_requests[1],'x.com:443:198.19.0.1') >= 0 &&
    +head_args[index(head_args,'--max-time')+1] == 1.5, 'site_retry_shares_deadline_without_bypassing_fakeip');
ticks = [0,0,1.6,3.2];
monotime = () => shift(ticks);
site_replies = [slow_head,slow_head,timeout_head];
let stable_slow = site_check('x');
monotime = site_clock;
check(stable_slow.attempts == 2 && stable_slow.delay_ms == 1600 && !stable_slow.retry_error,
    'no_artificial_timeout_from_short_final_budget');
site_replies = [timeout_head,{out:'403 0.081000',code:0}];
let refused_site = site_check('x');
check(refused_site.http_status == 403 && refused_site.delay_ms == 81 && refused_site.retry_error == 'transfer_timeout' &&
    refused_site.attempts == 2 && !refused_site.samples, 'site_refusal_ends_retries_and_keeps_timeout');
site_requests = []; site_replies = [timeout_head,timeout_head];
dig_result.out = '198.19.0.1\n127.0.0.1\n';
let lost_site = site_check('x');
check(lost_site.error == 'transfer_timeout' && lost_site.delay_ms == null && length(site_requests)==2 &&
    index(site_requests[1],'x.com:443:198.19.0.1') >= 0, 'site_retry_bounded_and_never_uses_private_address');
for (let reply in [{out:'403 0.081000',code:0},{out:'000 0.000000',code:60},head_result]) {
    site_requests = []; site_replies = [reply];
    let response = site_check('x');
    check(length(site_requests)==1 && response.curl_code==reply.code, 'site_never_retries_tls_http_or_partial_response');
}
let saved_load = load, saved_actual = actual_selection, saved_ready = speed_probe_ready;
let saved_start = start_probe, saved_stop = stop_probe, starts = 0, stops = 0, previous_dns = lookups;
load = path => ({nodes:[{id:'one',outbound:{type:'vless',server:'fixture'}}]});
actual_selection = state => 'other';
speed_probe_ready = () => true;
start_probe = outbound => {
    check(outbound.server === 'fixture', 'probe_uses_requested_node');
    starts++; return 'http://127.0.0.1:16902';
};
stop_probe = () => { stops++; };
let absent;
try { site_check('x','missing'); } catch (e) { absent = e.message; }
check(absent == 'unknown_node' && site_check('http','one').error == 'invalid_site' && !starts, 'via_requires_node_and_site');
for (let key in ['youtube','telegram','x','chatgpt','google','instagram','discord']) {
    head_result = { out:'200 0.145500', code:0 };
    let response = site_check(key,'one');
    check(response.delay_ms == 146 && !('dns' in response) && response.http_status == 200 &&
        head_args[index(head_args,'--proxy')+1] == 'http://127.0.0.1:16902' &&
        head_args[index(head_args,'--noproxy')+1] === '' && index(head_args,'--resolve') < 0,
        'via_proxy_without_local_dns');
}
head_result = { out:'000 0.000000', code:7 };
check(site_check('x','one').error && lookups == previous_dns && starts == 8 && stops == 8,
    'proxy_failure_never_goes_direct');
load = saved_load; actual_selection = saved_actual; speed_probe_ready = saved_ready;
start_probe = saved_start; stop_probe = saved_stop;
run = site_runner;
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
let measured_nodes = [], measured_tests = {}, elapsed = time();
let receipt = {state:'finished',total:27,token:sprintf('%064x',elapsed),ranking:{speed:true,service:true},finished_at:elapsed,errors:{}};
for (let i=0; i<27; i++) {
    let id='s'+i, latency=i==0 ? 359 : i==1 ? 351 : i==2 ? 369 : 600;
    let mbps=i==0 ? 47.8 : i==1 ? 114.7 : i==2 ? 87.3 : 55;
    let record = {latency,latency_at:elapsed,latency_method:'isolated',mbps,at:elapsed,
        batch_token:receipt.token,short_sample:i==1 || i==2,service:{ok:true}};
    if(i>=20 && i<25) {
        receipt.errors[id]={latency:'transfer_timeout',service:'service_timeout',speed:'speed_unreachable'};
        record.latency_error='transfer_timeout'; record.service.ok=false;
    }
    if(i==25) { record.mbps=59.5; record.latency_error='transfer_timeout'; }
    if(i==26) { record.latency=50; record.mbps=110; }
    measured_tests[id]=record;
    push(measured_nodes,{id,name:'node',test:record});
}
let exclusions_fixture={get:(c,s,k)=>k=='automatic_excluded_ids'?['s26']:null};
let result_now=()=>batch_recommendation(receipt,measured_nodes,measured_tests,'s0',measured_nodes,null,exclusions_fixture,elapsed);
let advice=result_now();
check(advice.id=='s1' && advice.runner_up_id=='s2' && advice.compared==20 && advice.total==27 &&
    advice.skipped.unreachable==5 && advice.skipped.latency==1 && advice.skipped.excluded==1 &&
    advice.speed_samples==1 && advice.short_sample && advice.active.mbps==47.8,'one_skip_per_server_in_full_batch');
measured_tests.s1.service.ok=false;
receipt.errors.s2={speed:'speed_cooldown'};
advice=result_now();
check(advice.compared==18 && advice.skipped.service==1 && advice.skipped.speed==1 &&
    advice.id=='s0','service_and_cooldown_explain_missing_candidates');
measured_tests.s0.batch_token=sprintf('%064x',elapsed+1);
check(!result_now(),'later_probe_invalidates_advice');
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
let rated = ranking_sample(series,stamp,true);
check(rated.mbps == 4 && !rated.short_sample && rated.speed_samples == 5,
    'short_flag_matches_ranked_speed_not_last_download');
let rate_series = {};
for (let rate in [101,102,103,104,10]) write_speed_test(rate_series,node,{mbps:rate,short_sample:rate>100},stamp);
let chosen_rate = ranking_sample(rate_series, stamp, true);
check(chosen_rate.mbps == 101 && chosen_rate.short_sample && chosen_rate.speed_samples == 5 &&
    chosen_rate.samples == 0, 'short_historical_speed_keeps_its_flag_and_own_count');
for (let cap in [1048576,4194304]) {
    fake.speed_bytes = '' + cap;
    for (let us in [499999,500000,500001]) {
        let prior = sample({http_code:200,size_download:cap,time_starttransfer:0,time_total:us/1e6},0,cap,262144,0.5);
        let from_history = ranking_sample({at:stamp,mbps:200,short_sample:true,speed_history:[[stamp-60,prior.mbps]]},stamp,true);
        check(from_history.short_sample === prior.short_sample, 'historical_short_flag_matches_transfer_at_boundary');
    }
}
delete fake.speed_bytes;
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
// A confirmed outage takes one bounded snapshot. Repeated recovery, polling
// and a switch on an unrelated server must not replace the first observation.
let prior_outages = fs.readfile(OUTAGES), prior_failures = fs.readfile(RECENT_FAILURES), prior_traffic = traffic, outage_runner = run;
let outage_id = sprintf('%064x', 123), outage_calls = 0, outage_url = health_endpoint() + '?fixture-only';
fake.health_url = outage_url;
let outage_response = { code:0, out:'{"http_code":204,"remote_ip":"private","url":"fixture-only"}' };
let wan_response = { code:0, out:'{"up":true,"device":"private"}' };
let outer_deadline = monotime() + 40, direct_request;
execution_deadline = outer_deadline;
run = args => {
    outage_calls++;
    if (args[0] == '/bin/ubus') return wan_response;
    direct_request = { args, cfg:fs.readfile(JOB + '/curl.cfg'), remaining:execution_deadline - monotime() };
    return outage_response;
};
fs.writefile(OUTAGES, '{');
outage_open(outage_id, 1000, 1030);
outage_open(outage_id, 1000, 1060);
outage_close(sprintf('%064x', 456), 1061, true);
let incident = journal_report().outages[0];
check(outage_calls == 2 && incident.id == outage_id && incident.first_failed == 1000 && incident.at == 1030 &&
    incident.wan && incident.dns && incident.direct && incident.vpn === false && !incident.ended_at &&
    incident.reason == 'vpn' && incident.http_status == 204, 'one_snapshot_per_confirmed_outage');
check(execution_deadline == outer_deadline && direct_request.remaining <= 2.81 &&
    +direct_request.args[index(direct_request.args, '--max-time')+1] <= 2 &&
    index(direct_request.cfg, 'noproxy = "*"') >= 0 && index(direct_request.cfg, outage_url) >= 0 &&
    index(canonical(direct_request.args), outage_url) < 0 && !match(fs.readfile(OUTAGES), /private|fixture-only/),
    'outage_bounded_no_explicit_proxy_or_private_data');
outage_close(outage_id, 1062, true);
outage_close(outage_id, 1063, false);
check(read_outages()[0].ended_at == 1062 && read_outages()[0].switched && outage_calls == 2,
    'outage_close_records_first_result_only');
for (let sample in [[6,'{}',true,'dns'], [28,'{}',false,'wan'], [28,'{"time_namelookup":0.1}',true,'control'],
    [0,'{"http_code":403}',true,'control'], [127,'{}',null,'unknown']]) {
    outage_response = {code:sample[0],out:sample[1]};
    wan_response = {code:0,out:sprintf('%J',{up:sample[2]})};
    outage_open(outage_id, 1100, 1130);
    incident = read_outages()[0];
    check(incident.reason == sample[3] && (sample[0] != 6 || (incident.dns === false && incident.direct === null)) &&
        (sample[0] != 127 || (incident.dns === null && incident.wan === null && incident.direct === null)),
        'outage_classification_' + sample[3]);
    outage_close(outage_id, 1131, false);
}
let extra = [];
for (let i=0; i<20; i++) push(extra, {...incident, reason:'private', wan:'private', url:'private'});
save(OUTAGES, extra);
check(length(read_outages()) == 16 && index(canonical(journal_report().outages), 'private') < 0,
    'outage_history_bounded_whitelisted_on_read');
check(recent_failures(1200)[outage_id] == 1130, 'return_guard_independent_of_truncated_history');
if (prior_failures == null) fs.unlink(RECENT_FAILURES);
else fs.writefile(RECENT_FAILURES, prior_failures);
if (prior_outages == null) fs.unlink(OUTAGES);
else fs.writefile(OUTAGES, prior_outages);
delete fake.health_url;
run = outage_runner; traffic = prior_traffic; execution_deadline = null;
// Scheduled health samples are the only source of quarantine events. A reserve
// is still monitored and stays eligible for emergency recovery and manual use.
let original_run = run, saved_probe = delay_probe, saved_history = record_history;
run = site_runner;
record_history = () => null;
let health_ok = false, q_records = {}, q_node = {id:'secondary',outbound:{server:node.outbound.server}};
let q_state = {managed_hash:'stable', selected_id:node.id, nodes:[node,q_node]};
let q_config = {quarantine_enabled:true};
delay_probe = () => health_ok == null ? null : {ok:health_ok,delay:1};
let visit = at => observed(q_state, q_node, at, q_records, q_config, node.id);
visit(100000); visit(101200);
health_ok = null; visit(102400);
check(!quarantine_deadlines(q_state,true,102400)[q_node.id], 'no_quarantine_for_missing_health_measurement');
health_ok = false; visit(103600);
check(quarantine_deadlines(q_state,true,103610)[q_node.id] == 125200, 'sparse_control_samples_start_quarantine');
health_ok = true; visit(104800);
check(length(planned_candidates(q_state,node.id,q_state.nodes,q_config,105000)) == 1 &&
    length(planned_candidates(q_state,q_node.id,q_state.nodes,q_config,105000)) == 2 &&
    length(automatic_candidates(q_state.nodes,{})) == 2, 'quarantined_candidate_not_active_or_recovery_affected');
check(length(planned_candidates(q_state,node.id,q_state.nodes,{},105000)) == 2 &&
    length(planned_candidates(q_state,node.id,q_state.nodes,q_config,125200)) == 2 &&
    !quarantine_deadlines({...q_state,managed_hash:'changed'},true,105000)[q_node.id],
    'quarantine_disabled_expired_or_profile_changed');
check(index(fs.readfile(QUARANTINE),node.outbound.server) < 0, 'quarantine_omits_profile_and_address');
fs.writefile(QUARANTINE,'{');
check(!length(keys(quarantine_deadlines(q_state,true,105000))), 'damaged_quarantine_cannot_block_health');
fs.unlink(QUARANTINE);
delay_probe = saved_probe; record_history = saved_history; run = original_run;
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

// SPDX-License-Identifier: GPL-2.0-only
import { download_cap, icmp_stats, download_stats, validate_quality, run_quality, survey_report } from '/usr/libexec/podkop-tools/quality.uc';
import { sample } from '/usr/libexec/podkop-tools/model.uc';
let count = 0;
function check(condition, name) { if (!condition) die(name); count++; }

let replies = '64 bytes from 127.0.0.1: seq=0 ttl=64 time=10.125 ms\n' +
    '64 bytes from 127.0.0.1: seq=2 ttl=64 time=20.125 ms\n' +
    '64 bytes from 127.0.0.1: seq=3 ttl=64 time=16.125 ms\n' +
    '4 packets transmitted, 3 packets received, 25% packet loss\n';
let ping = icmp_stats(replies);
check(ping.loss_pct == 25 && ping.jitter_ms == 7, 'loss_and_mean_absolute_difference_between_replies');
check(ping.avg_ms > 15.45 && ping.avg_ms < 15.46, 'fractional_average');
ping = icmp_stats('64 bytes from 127.0.0.1: seq=0 ttl=64 time=0.25 ms\n1 packets transmitted, 1 packets received, 0% packet loss\n');
check(ping.avg_ms == 0.25 && ping.jitter_ms == null, 'one_reply_has_no_jitter');
ping = icmp_stats('5 packets transmitted, 0 packets received, 100% packet loss\n');
check(ping.loss_pct == 100 && ping.avg_ms == null && ping.error == 'ping_no_reply', 'no_replies');
check(icmp_stats('').error == 'ping_failed', 'missing_ping_not_packet_loss');
let duplicates = '64 bytes from 127.0.0.1: seq=0 ttl=64 time=1.250 ms\n' +
    '64 bytes from 127.0.0.1: seq=0 ttl=64 time=90.000 ms (DUP!)\n' +
    '64 bytes from 127.0.0.1: seq=2 ttl=64 time=1.750 ms\n';
ping = icmp_stats(duplicates + '4 packets transmitted, 2 packets received, 1 duplicates, 50% packet loss\n');
check(ping.avg_ms == 1.5 && ping.jitter_ms == 0.5 && ping.loss_pct == 50, 'busybox_duplicate_ignored');
ping = icmp_stats(replace(duplicates, /seq=/g, 'icmp_seq=') +
    '4 packets transmitted, 2 received, +1 duplicates, 50% packet loss, time 3065ms\n');
check(ping.avg_ms == 1.5 && ping.jitter_ms == 0.5 && ping.loss_pct == 50, 'iputils_duplicate_ignored');
check(icmp_stats('5 packets transmitted, 0 received, 100% packet loss, time 4010ms\n').error == 'ping_no_reply',
    'iputils_no_replies');
check(icmp_stats(duplicates + '4 packets transmitted, 0 packets received, 100% packet loss\n').error == 'ping_failed',
    'inconsistent_ping_is_not_packet_loss');

let result = download_stats([{mbps: 120, short_sample: true}, {mbps: 3}, {mbps: 8}]);
check(result.mbps == 8 && result.min_mbps == 3 && result.max_mbps == 120, 'numeric_median_and_range');
check(result.samples == 3 && result.short_samples == 1, 'short_sample_reported');
result = download_stats([{error: 'transfer_failed'}, {mbps: 3}, {mbps: 8}]);
check(result.mbps == 5.5 && result.samples == 2 && result.error == 'transfer_failed', 'median_survives_partial_failure');
result = download_stats([{error: 'insufficient_sample'}]);
check(!result.samples && result.error == 'insufficient_sample' && result.mbps == null, 'no_synthetic_zero_speed');

result = download_stats([{mbps:8,bytes:1000000,seconds:1},{mbps:16,bytes:1000000,seconds:0.5},
    {error:'transfer_failed',bytes:1000000,seconds:2}]);
check(result.mbps==12 && result.total_bytes==2000000 && result.body_seconds==1.5 &&
    result.aggregate_mbps>10.66 && result.aggregate_mbps<10.67,'weighted_rate_counts_only_successes');
check(download_stats([{error:'transfer_failed'}]).aggregate_mbps==null,'no_rate_when_all_fail');
// A fast complete download and a valid time-limited partial response use body times only.
function attempt(status, code, bytes, elapsed) {
    return sample({http_code:status, size_download:bytes, time_starttransfer:1, time_total:1 + elapsed},
        code, 1000000, 262144, 0.5);
}
result = download_stats([attempt(200, 0, 1000000, 0.25), attempt(200, 28, 500000, 0.75),
    attempt(403, 0, 1000000, 1)]);
check(result.mbps == (32 + 4 / 0.75) / 2 && result.short_samples == 1 && result.samples == 2 &&
    result.total_bytes == 1500000 && result.aggregate_mbps == 12 && result.error == 'unexpected_http_status',
    'real_samples_exclude_error_pages_and_first_byte_latency');
check(result.wide_spread && result.time_limited_samples == 1, 'accepted_timeout_counted_once');
result = download_stats([attempt(200, 0, 1000000, 1), attempt(200, 0, 1000000, 1),
    attempt(200, 28, 100000, 2)]);
check(result.mbps == 8 && result.aggregate_mbps == 8 && !result.wide_spread && result.samples == 2 &&
    result.error == 'insufficient_sample' && result.time_limited_samples == 0, 'failed_timeout_excluded');
// 4 MiB / 1.56 s is exactly twice 3 MiB / 2.34 s, even with a partial response.
let faster = sample({http_code:200,size_download:4194304,time_starttransfer:0.1,time_total:1.66},0,4194304,262144,0.5);
let slower = sample({http_code:200,size_download:3145728,time_starttransfer:0.1,time_total:2.44},28,4194304,262144,0.5);
check(download_stats([faster,slower]).wide_spread, 'double_rate_boundary');
check(download_stats([{mbps:8},{mbps:15.999}]).wide_spread === false, 'below_double_rate');
check(!download_stats([{mbps:1}]).wide_spread, 'no_spread_with_one_result');
let options = {cap: 4194304, seconds: 6, ping_ip: '127.0.0.1', upload_url: '',
    speed_url: 'https://example.invalid/speed?bytes=4194304', control_url: 'https://example.invalid/health',
    outbound: {type: 'vless'}};
function invalid(overrides, error) {
    try { validate_quality({...options, ...overrides}); }
    catch (e) { return e.message == error; }
    return false;
}
validate_quality(options);
check(invalid({ping_ip: '127.0.0.1 -c 100'}, 'invalid_settings'), 'reject_ping_options');
check(invalid({ping_ip: '999.0.0.1'}, 'invalid_settings'), 'reject_invalid_octet');
check(invalid({ping_ip: '001.0.0.1'}, 'invalid_settings'), 'reject_octal_address');
check(invalid({ping_ip: '127.0.0.1\n'}, 'invalid_settings'), 'reject_trailing_newline');
check(invalid({cap: 4194305}, 'invalid_settings') && invalid({seconds: 7}, 'invalid_settings'), 'server_side_limits');
check(invalid({upload_url: 'http://example.invalid/test'}, 'invalid_url'), 'post_requires_tls');
check(invalid({upload_url: 'https://a@example.invalid/test'}, 'invalid_url'), 'reject_userinfo');
check(invalid({speed_url: 'https://example.invalid/\nurl=other'}, 'invalid_url'), 'reject_config_injection');
check(download_cap(16777216, false) == 4194304, 'default_cap_unchanged');
check(download_cap(524288, true) == 1572864, 'shorter_configured_budget');
check(download_cap(4194304, true) == 8388608 && download_cap(16777216, true) == 8388608, 'long_object_ceiling');
check(invalid({extended:'true'},'invalid_settings'),'extended_requires_explicit_boolean');
check(invalid({extended:true,cap:8388609},'invalid_settings'),'extended_cannot_exceed_budget');
validate_quality({...options,extended:true,cap:8388608});
let direct = {...options, direct_bytes:33554432, follow_url: options.speed_url + '&stage=2', ping_ip:''};
validate_quality(direct);
for (let override in [{direct_bytes:0},{direct_bytes:33554431},{direct_bytes:'33554432'},
        {extended:true},{cap:2097152},{ping_ip:'127.0.0.1'},{upload_url:options.control_url}])
    check(invalid({...direct,...override},'invalid_settings'),'reject_conflicting_direct_plan');
check(invalid({...direct,follow_url:'http://example.invalid/'},'invalid_url'),'direct_follow_requires_https');
let starts = [], stops = 0;
function start(outbound) { push(starts, outbound.type); die('private_error'); }
function stop() { stops++; }
let run = {...options, ping_ip: '', start, stop, cancelled: () => false};
let report = run_quality(run);
check(report.ping == null && report.direct.error == 'probe_start_failed' && report.proxy.error == 'probe_start_failed', 'route_failure_is_sanitized');
check(starts[0] == 'direct' && starts[1] == 'vless' && stops == 2, 'both_routes_cleaned_up');
check(index(sprintf('%J', report), 'private_error') < 0 && index(sprintf('%J', report), 'example.invalid') < 0, 'no_private_values');
let long = run_quality({...run, extended:true, cancelled:()=>true});
check(!report.extended && long.extended, 'report_exposes_selected_mode');
run_quality({...run, cancelled: () => true});
check(length(starts) == 2, 'cancel_stops_dispatch');
let direct_report = run_quality({...direct,start,stop,cancelled:()=>false});
check(direct_report.direct_only && direct_report.direct.error=='probe_start_failed' && !direct_report.proxy &&
    !direct_report.ping && starts[2]=='direct' && length(starts)==3 && stops==3,'direct_only_failure_cleanup');
run_quality({...direct,start,stop,cancelled:()=>true});
check(length(starts)==3,'cancel_direct_before_dispatch');
let active = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
let winner = 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';
let survey = {key:'private-key', context:'private-context', start:100, at:150, active_id:active, total:3, cursor:1,
    results:{}, improvement_ms:50, improvement_percent:20};
survey.results[active] = {delay:88,mbps:10,raw:{delay:77,mbps:8},private:'private-raw'};
let visible = survey_report(survey, false, false);
check(visible.reason=='pending' && visible.done==1 && visible.compared==1 && visible.total==3 &&
    visible.active.delay==88 && visible.raw_active.delay==77 && !visible.winner,'partial_survey_counts');
check(survey_report(survey, false, true).reason=='interrupted' &&
    survey_report(survey, true, false).reason=='interrupted','no_unfinished_result_outside_window_or_context');
survey.results[winner] = {delay:33,mbps:100,raw:{delay:22,mbps:99}};
survey.cursor = 3;
survey.winner_id = winner;
survey.confirm_active = {delay:70,mbps:6,sample:'private-history'};
survey.confirm_winner = {delay:30,mbps:90};
survey.reason = 'switched';
visible = survey_report(survey, true, true);
check(visible.stale && visible.reason=='switched' && visible.active_id==active && visible.winner_id==winner &&
    visible.done==3 && visible.compared==2 && visible.winner.delay==33 && visible.raw_winner.mbps==99 &&
    visible.confirm_active.delay==70 && visible.confirm_winner.mbps==90 &&
    visible.improvement_ms==50 && visible.improvement_percent==20,'historical_decision_survives_closed_window');
check(index(sprintf('%J',visible),'private')<0 && !visible.results,'survey_never_returns_context_or_raw_objects');
let third = 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';
let explained = survey_report({...survey,bypassed:1,results:{...survey.results,[third]:{delay:30,mbps:10}},
    confirm_winner:{...survey.confirm_winner,short_sample:true},
    confirm_active:{...survey.confirm_active,short_sample:'private'}},false,false);
check(explained.bypassed == 1 && explained.confirm_winner.short_sample === true &&
    !explained.confirm_active.short_sample && !survey_report({...survey,bypassed:1},false,false) &&
    !survey_report({...survey,bypassed:-1},false,false), 'bounded_skips_and_short_flag_only');
let weighted = survey_report({...survey,reason:'stability',quarantined:1,
        active_penalty_percent:0.0,winner_penalty_percent:50},false,false);
check(weighted?.reason=='stability' && weighted.quarantined==1 &&
    weighted.active_penalty_percent===0.0 && weighted.winner_penalty_percent==50, 'show_actual_ranking_adjustments');
check(survey_report({...survey,reason:'quarantine'}, false, false)?.reason=='quarantine',
    'quarantine_explains_no_available_alternatives');
check(!survey_report({...survey,quarantined:-1},false,false) &&
    !survey_report({...survey,active_penalty_percent:100},false,false) &&
    !survey_report({...survey,winner_penalty_percent:'private'},false,false), 'no_unvalidated_decision_details');
check(!survey_report({start:100},false,false) && !survey_report({...survey,reason:'private-error'},false,false) &&
    !survey_report({...survey,cursor:4},false,false),'legacy_and_malformed_survey_caches_ignored');
print(sprintf('%J\n', { passed: count }));

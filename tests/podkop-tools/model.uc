// SPDX-License-Identifier: GPL-2.0-only
// Copyright (C) 2026 LuCI Subscription Toolkit contributors
import { canonical, parse_provider, reconcile, plan, proxy_uri, sample, decode, encode } from '/usr/libexec/podkop-tools/model.uc';
import * as model from '/usr/libexec/podkop-tools/model.uc';
let count = 0;
function assert(ok, message) { if (!ok) die(message); count++; }
function rejected(fn, code) { let failed = false; try { fn(); } catch (e) { failed = e.message == code; } assert(failed, code); }
let incoming = [
    { name: 'Sweden', outbound: { type: 'vless', server: 'a.example', server_port: 443, uuid: 'a' } },
    { name: 'Latvia', outbound: { type: 'vless', server: 'b.example', server_port: 443, uuid: 'b' } },
    { name: 'Germany', outbound: { type: 'vless', server: 'c.example', server_port: 443, uuid: 'c' } }
];
// Inject a deterministic opaque-ID hash solely in the pure model tests.
function hash(v) { return v; }
let previous = reconcile([], incoming, hash), selected = previous[1].id;
let first = { ...incoming[0], source_key: 'first' };
let mirror = { ...first, name: '[RU] Sweden', source_key: 'second' };
let merged = model.merge_subscriptions([{ nodes: [{ ...first }], skipped: [] }, { nodes: [mirror], skipped: [] }]);
assert(length(merged.nodes) == 1 && merged.nodes[0].name == '[RU] Sweden' &&
    merged.skipped[0] == 'duplicate_connection', 'mirrored_profile_preserves_country_flag');
let scoped = reconcile([], [first], hash);
let hy2 = { ...first, outbound:{type:'hysteria2',server:first.outbound.server,server_port:443} };
let alternate = reconcile(scoped,[hy2],hash);
assert(alternate[0].id != scoped[0].id && reconcile(alternate,[first],hash)[0].id != alternate[0].id,
    'matching_labels_cannot_transfer_identity_between_protocols');
let mixedRotation = reconcile(scoped,[hy2,{...first,outbound:{...first.outbound,server_port:8443}}],hash);
assert(mixedRotation[0].id != scoped[0].id && mixedRotation[1].id == scoped[0].id,
    'new_protocol_does_not_disrupt_vless_rotation');
let rotated = { ...first, outbound: { ...first.outbound, server: incoming[1].outbound.server } };
assert(reconcile(scoped, [rotated], hash)[0].id == scoped[0].id, 'same_provider_rotation_keeps_id');
assert(reconcile(scoped, [{ ...rotated, source_key: 'second' }], hash)[0].id != scoped[0].id,
    'matching_names_from_different_providers_do_not_reuse_id');
let twins = map(slice(previous,0,2), n => ({...n, name:'Alpha', source_key:'one'}));
let moved = map(twins, (n,i) => ({ name:'Alpha', source_key:'one', outbound:{...n.outbound,server:'moved-'+i+'.example'} }));
let replaced = reconcile(twins, moved, hash);
let old_ids = map(twins, n => n.id);
assert(!length(filter(replaced, n => index(old_ids,n.id) >= 0)) && replaced[0].id != replaced[1].id,
    'namesakes_do_not_inherit_removed_ids');
let reversed = reconcile([twins[1],twins[0]], [moved[1],moved[0]], hash);
assert(reversed[0].id == replaced[1].id && reversed[1].id == replaced[0].id, 'replacement_ids_ignore_order');
assert(reconcile(replaced, moved, hash)[0].id == replaced[0].id, 'replacement_is_stable_after_apply');
assert(reconcile(twins, [moved[0]], hash)[0].id != twins[0].id, 'many_to_one_does_not_guess');
assert(!length(filter(reconcile([twins[0]], moved, hash), n => n.id == twins[0].id)), 'one_to_many_does_not_guess');
let exactTwin = reconcile(twins, [moved[0],twins[0]], hash);
assert(exactTwin[1].id == twins[0].id && index(old_ids,exactTwin[0].id)<0, 'only_exact_twins_keep_identity');
let splitGroup = reconcile([twins[0]], moved, hash);
let urgent = model.plan_resolved([twins[0]],[twins[0],splitGroup[0]],twins[0].id);
let afterUrgent = reconcile(urgent.nodes,moved,hash);
assert(afterUrgent[0].id == splitGroup[0].id && afterUrgent[1].id == splitGroup[1].id,
    'partial_emergency_update_never_turns_a_namesake_into_a_unique_match');
rejected(() => plan(twins,moved,twins[0].id,hash), 'fallback_not_verified');
rejected(() => reconcile(twins,moved,hash,null,[twins[0].id]), 'ambiguous_exclusion');
// 19 accepted -> 13 compatible, 4 new namesakes, 10 removed and one unique rotation.
let accepted19 = reconcile([], map(split('abcdefghijklmnopqrs',''), (c,i) => ({
    name:i < 12 ? 'WiFi' : c, outbound:{...incoming[0].outbound,server:c+'.example'}
})), hash);
let next13 = [...slice(accepted19,3,8),...slice(accepted19,12,16)];
next13[5] = {...next13[5],outbound:{...next13[5].outbound,server_port:8443}};
for (let i=0;i<4;i++) push(next13,{name:'WiFi',outbound:{...incoming[0].outbound,server:'new'+i+'.example'}});
let planned = plan(accepted19,next13,accepted19[4].id,hash);
let kept = filter(planned.nodes,n=>index(map(accepted19,old=>old.id),n.id)>=0);
assert(length(accepted19)==19 && length(planned.nodes)==13 && length(kept)==9 &&
    planned.nodes[4].id==accepted19[4].id && !planned.fallback_used &&
    index(map(kept,n=>n.id),accepted19[2].id)<0, 'rotation_preserves_fifth_but_drops_third');
let legacy_profile = previous[0];
let adopted = plan([legacy_profile], [{ ...first, name: legacy_profile.name }], legacy_profile.id, hash);
assert(adopted.sources_changed && !adopted.runtime_changed && !adopted.labels_changed,
    'source_assignment_is_a_metadata_change');
assert(!plan(scoped, scoped, scoped[0].id, hash).sources_changed, 'unchanged_sources');
assert(reconcile([legacy_profile], [rotated], hash, 'first')[0].id == legacy_profile.id,
    'known_primary_can_reconcile_a_rotated_legacy_profile');
assert(plan([legacy_profile], [rotated], legacy_profile.id, hash, null, 'first').selected_id == legacy_profile.id,
    'known_primary_preserves_legacy_selection_through_planning');
assert(reconcile([legacy_profile], [rotated], hash)[0].id != legacy_profile.id &&
    reconcile([legacy_profile], [{ ...rotated, source_key: 'second' }], hash, 'first')[0].id != legacy_profile.id,
    'legacy_names_do_not_cross_unproven_sources');
let unscoped_namesake = { ...legacy_profile, id: 'legacy-namesake', outbound: { ...first.outbound, server: 'legacy.example' } };
assert(reconcile([unscoped_namesake, scoped[0]], [rotated], hash, 'first')[0].id == scoped[0].id,
    'scoped_rotation_takes_precedence_over_legacy_namesake');
let rotated_active = reconcile(scoped, [rotated], hash);
let returned_alias = { name: 'Former address from another source', outbound: first.outbound, source_key: 'second' };
let with_alias = reconcile(rotated_active, [returned_alias, rotated], hash);
assert(with_alias[0].id != with_alias[1].id && with_alias[1].id == rotated_active[0].id,
    'former_address_cannot_reuse_the_stable_id_of_an_active_profile');
let alias_plan = plan(rotated_active, with_alias, rotated_active[0].id, hash);
assert(length(alias_plan.nodes) == 2 && alias_plan.nodes[0].outbound.server == rotated.outbound.server && !alias_plan.fallback_used,
    'prepared_candidate_keeps_the_active_profile_and_the_returned_alias');
let removed_active = reconcile(rotated_active, [returned_alias], hash);
assert(removed_active[0].id != rotated_active[0].id &&
    plan(rotated_active, removed_active, rotated_active[0].id, hash, removed_active[0].id).fallback_used,
    'former_address_does_not_masquerade_as_removed_active_profile');
// A preferred ID can outlive a removed node in the selection journal.
let after_removal = reconcile(rotated_active, [incoming[2]], hash);
let returned_after_gap = reconcile(after_removal, [returned_alias, incoming[2]], hash);
assert(returned_after_gap[0].id != rotated_active[0].id, 'other_source_cannot_claim_removed_id_after_snapshot_gap');
let legacy_after_rotation = reconcile([legacy_profile], [rotated], hash, 'first');
after_removal = reconcile(legacy_after_rotation, [incoming[2]], hash);
assert(reconcile(after_removal, [returned_alias], hash)[0].id != legacy_profile.id,
    'new_source_cannot_claim_legacy_removed_id_after_snapshot_gap');
let result = plan(previous, [incoming[2], incoming[0], incoming[1]], selected, hash);
assert(!result.runtime_changed && canonical(previous) == canonical(result.nodes), 'reorder_noop');
let changed = json(sprintf('%J', incoming)); changed[1].name = 'Латвия';
result = plan(previous, changed, selected, hash);
assert(result.labels_changed && !result.runtime_changed && result.selected_id == selected, 'rename_without_reload');
changed = json(sprintf('%J', incoming)); changed[1].outbound.server = 'new.example';
result = plan(previous, changed, selected, hash);
assert(result.runtime_changed && result.selected_id == selected, 'parameters_stable_id');
rejected(() => plan(previous, [incoming[0]], selected, hash), 'fallback_not_verified');
result = plan(previous, [incoming[0]], previous[2].id, hash, previous[0].id);
assert(result.fallback_used && result.selected_tag == 'main-1-out', 'removed_out_of_range');
result = plan(previous, [incoming[1], incoming[2]], selected, hash);
assert(result.nodes[1].id == selected && result.selected_tag == 'main-2-out', 'cached_position');
rejected(() => parse_provider('<html>PRIVATE_TOKEN</html>'), 'invalid_json');
rejected(() => parse_provider('[]'), 'invalid_root');
let profile = { remarks: '🇸🇪 Швеция', outbounds: [{ protocol: 'vless', tag: 'proxy', settings: { vnext: [{ address: 'localhost', port: 443, users: [{ id: '00000000-0000-4000-8000-000000000001' }] }] }, streamSettings: { network: 'tcp', security: 'none' } }] };
let parsed = parse_provider(sprintf('%J', [profile]));
assert(length(parsed.nodes) == 1 && parsed.nodes[0].name == profile.remarks, 'provider_names');
let ru_duplicate = { ...profile, remarks: '[RU] Russia' };
let primary_json = parse_provider(sprintf('%J', [profile, ru_duplicate]));
assert(length(primary_json.nodes) == 1 && primary_json.nodes[0].name == '[RU] ' + profile.remarks &&
    primary_json.skipped[0] == 'duplicate_connection', 'xray_duplicate_preserves_country_flag');
let reversed_json = parse_provider(sprintf('%J', [ru_duplicate, profile]));
assert(length(reversed_json.nodes) == 1 && reversed_json.nodes[0].name == ru_duplicate.remarks &&
    reversed_json.skipped[0] == 'duplicate_connection', 'xray_duplicate_keeps_first_flagged_name');

let raw_link = proxy_uri({name:'URI profile',outbound:{type:'vless',server:incoming[0].outbound.server,server_port:443,
    uuid:parsed.nodes[0].outbound.uuid,tls:{enabled:true,utls:{enabled:true,fingerprint:'chrome'}},
    transport:{type:'ws',path:'/socket'}}});
// The raw source and unique connection limits protect different resources.
let large = [], links = [];
for (let i = 0; i < 500; i++) {
    let entry = json(sprintf('%J', profile));
    entry.outbounds[0].settings.vnext[0].port = 10000 + i;
    push(large, entry);
    push(links, replace(raw_link, ':443?', ':' + (10000 + i) + '?'));
    if (i == 127) {
        assert(length(parse_provider(sprintf('%J', [...large, ...large])).nodes) == 128, 'duplicates_within_input_limit');
        assert(length(parse_provider(join('\n', links)).nodes) == 128, 'links_at_server_limit');
    }
    if (i == 128 || i == 199 || i == 499) {
        let code = i > 255 ? 'subscription_input_limit' : 'subscription_server_limit';
        rejected(() => parse_provider(sprintf('%J', large)), code);
        rejected(() => parse_provider(join('\n', links)), code);
        rejected(() => parse_provider(b64enc(join('\n', links))), code);
    }
}
assert(length(parse_provider("# ignored\n  " + raw_link + "\n").nodes) == 1, 'comments_and_whitespace');
rejected(() => parse_provider(join("\n", map(large, () => "<html>"))), 'invalid_json');
let other_link = replace(raw_link, '#', '&fm=masked#');
let uri_result = parse_provider(b64enc(raw_link + '\r\n' + other_link + '\n'));
assert(length(uri_result.nodes) == 1 && uri_result.nodes[0].name == 'URI profile' &&
       uri_result.nodes[0].outbound.transport.path == '/socket' &&
       uri_result.skipped[0] == 'unsupported_transport_options', 'base64_vless_preserves_ws_skips_finalmask');
assert(proxy_uri(parse_provider(raw_link).nodes[0]) == raw_link, 'plain_vless_round_trip');
rejected(() => parse_provider(raw_link + '%00'), 'empty_compatible_set');
rejected(() => parse_provider(replace(raw_link, '#', '&sni=a%3Db#')), 'empty_compatible_set');

let link_prefix = 'vless://' + parsed.nodes[0].outbound.uuid + '@';
let reality_key = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
let mixed_links = parse_provider(join('\n', [raw_link,
    link_prefix + 'a.example:443?type=grpc&security=tls#Default gRPC',
    link_prefix + 'b.example:443?type=grpc&security=tls&serviceName=rpc#Named gRPC',
    link_prefix + 'c.example:443?security=tls&alpn=h2%2Chttp%2F1.1&fp=360#TLS',
    link_prefix + 'd.example:443?security=reality&fp=chrome&pbk=' + reality_key + '#REALITY',
    link_prefix + '[2001:db8::1]:443?security=tls',
    link_prefix + 'e.example:443?security=tls&alpn=h2%22name',
    link_prefix + 'e.example:443?security=tls&alpn=h2%5Cname',
    link_prefix + 'e.example:443?security=tls&fp=unsafe',
    link_prefix + 'e.example:443?security=tls&fp=HelloChrome_106_Shuffle',
    link_prefix + 'e.example:443?security=reality&pbk=' + reality_key
]));
assert(length(mixed_links.nodes) == 5 &&
    canonical(mixed_links.skipped) == canonical(['unrepresentable_stock_uri', 'unrepresentable_stock_uri',
        'unrepresentable_stock_uri', 'unsupported_tls_fingerprint', 'unsupported_tls_fingerprint', 'unsupported_tls_fingerprint']),
    'incompatible_links_leave_healthy_profiles_and_keep_skip_reasons');
assert(canonical(mixed_links.nodes[1].outbound.transport) == canonical({ type: 'grpc' }) &&
    index(proxy_uri(mixed_links.nodes[1]), 'serviceName=') >= 0 &&
    mixed_links.nodes[2].outbound.transport.service_name == 'rpc', 'grpc_matches_native_default_and_preserves_named_service');
assert(canonical(mixed_links.nodes[3].outbound.tls.alpn) == canonical(['h2', 'http/1.1']) &&
    mixed_links.nodes[3].outbound.tls.utls.fingerprint == '360' &&
    mixed_links.nodes[4].outbound.tls.utls.fingerprint == 'chrome', 'supported_tls_options_preserved');

let incompatible_xray = json(sprintf('%J', profile));
incompatible_xray.outbounds[0].streamSettings = { security: 'tls', tlsSettings: { fingerprint: 'unsafe' } };
let xray_peers = parse_provider(sprintf('%J', [profile, incompatible_xray]));
assert(length(xray_peers.nodes) == 1 && xray_peers.skipped[0] == 'unsupported_tls_fingerprint',
    'incompatible_xray_fingerprint_keeps_other_profiles');
incompatible_xray.outbounds[0].streamSettings.tlsSettings = { alpn: ['h2', 'name\\quoted'] };
xray_peers = parse_provider(sprintf('%J', [profile, incompatible_xray]));
assert(length(xray_peers.nodes) == 1 && xray_peers.skipped[0] == 'unrepresentable_stock_uri',
    'unrepresentable_alpn_is_skipped_in_xray_json');

let uri = proxy_uri(parsed.nodes[0]);
assert(decode(split(uri, '#')[1]) == profile.remarks, 'utf8_fragment_roundtrip');
profile.outbounds[0].streamSettings = { network: 'grpc', security: 'tls',
    grpcSettings: { serviceName: 'test' }, tlsSettings: { serverName: '' } };
let empty_sni = parse_provider(sprintf('%J', [profile])).nodes[0];
assert(!('server_name' in empty_sni.outbound.tls), 'empty_sni_matches_native_outbound');
assert(index(proxy_uri(empty_sni), 'sni=') < 0, 'empty_sni_is_omitted_from_uri');
delete profile.outbounds[0].streamSettings.tlsSettings.serverName;
let default_sni = parse_provider(sprintf('%J', [profile])).nodes[0];
assert(canonical(empty_sni.outbound) == canonical(default_sni.outbound), 'absent_sni_uses_same_default');
let old_sni = json(sprintf('%J', empty_sni));
old_sni.id = hash('accepted');
old_sni.outbound.tls.server_name = '';
let renamed = { ...default_sni, name: 'Renamed' };
let migrated = plan([old_sni], [renamed], old_sni.id, hash);
assert(!migrated.runtime_changed && migrated.labels_changed && migrated.selected_id == old_sni.id &&
    migrated.nodes[0].id == old_sni.id, 'empty_sni_rename_keeps_accepted_id_without_reload');
profile.outbounds[0].streamSettings.tlsSettings.serverName = 'localhost';
let explicit_sni = parse_provider(sprintf('%J', [profile])).nodes[0];
assert(explicit_sni.outbound.tls.server_name == 'localhost' && index(proxy_uri(explicit_sni), 'sni=localhost') >= 0,
    'explicit_sni_is_preserved');
let ws = json(sprintf('%J', profile));
let stream = ws.outbounds[0].streamSettings = { network: 'ws', security: 'tls',
    tlsSettings: { serverName: 'a.example' },
    wsSettings: { path: '/edge/vless', headers: { Host: 'b.example' } } };
let ws_parsed = parse_provider(sprintf('%J', [ws, ws]));
assert(length(ws_parsed.nodes) == 1 && ws_parsed.skipped[0] == 'duplicate_connection', 'ws_deduplication');
let ws_node = ws_parsed.nodes[0];
assert(canonical(ws_node.outbound.transport) ==
    canonical({ type: 'ws', path: '/edge/vless', headers: { Host: 'b.example' } }), 'ws_transport');
let ws_uri = decode(proxy_uri(ws_node));
assert(index(ws_uri, 'path=/edge/vless&') >= 0 && index(ws_uri, 'host=b.example&') >= 0 &&
    index(ws_uri, 'sni=a.example&') >= 0 && index(ws_uri, 'type=ws#') >= 0, 'ws_selector_uri');
stream.wsSettings = { host: 'b.example', headers: { host: 'c.example' } };
let ws_default = parse_provider(sprintf('%J', [ws])).nodes[0];
assert(ws_default.outbound.transport.path == '/' && ws_default.outbound.transport.headers.Host == 'b.example',
    'ws_default_path_and_host_precedence');
for (let unsupported in [{ path: '/edge?ed=2048' }, { path: '/edge=1' }, { path: '/edge%20two' },
    { headers: { 'User-Agent': 'custom' } }, { heartbeatPeriod: 5 }, { path: false }]) {
    stream.wsSettings = unsupported;
    let mixed = parse_provider(sprintf('%J', [profile, ws]));
    assert(length(mixed.nodes) == 1 && mixed.skipped[0] == 'unsupported_transport_options', 'unsupported_ws_keeps_other_nodes');
}
stream.security = 'reality';
let unsupported_reality = parse_provider(sprintf('%J', [profile, ws]));
assert(length(unsupported_reality.nodes) == 1 && unsupported_reality.skipped[0] == 'unsupported_transport_options',
    'unsupported_ws_is_skipped_before_tls_validation');
stream.security = 'tls';
stream.wsSettings = { path: '/edge' };
ws.outbounds[0].settings.vnext[0].users[0].encryption = 'mlkem768x25519plus';
let encrypted = parse_provider(sprintf('%J', [profile, ws]));
assert(length(encrypted.nodes) == 1 && encrypted.skipped[0] == 'unsupported_vless_encryption', 'ws_encryption_is_still_required');
let metrics = { http_code: 200, size_download: 1048576, time_starttransfer: 1, time_total: 3 };
assert(sample(metrics, 28, 4194304, 262144, 0.5).mbps > 4, 'time_bound_partial_valid');
let edge = { ...metrics, time_total: 1.4, time_starttransfer: 0.9 };
let exact = sample(edge, 28, 4194304, 262144, 0.5);
assert(exact.seconds == 0.5 && exact.mbps == 16.777216 && !exact.short_sample, 'exact_half_second_after_first_byte');
assert(sample({...edge,time_total:1.399999}, 28, 4194304, 262144, 0.5).error == 'insufficient_sample',
    'one_microsecond_too_short');
for (let bad in [{time_starttransfer:null}, {time_starttransfer:-1}, {time_total:'broken'},
    {size_download:+'broken'}, {size_download:500000.5}])
    assert(sample({...metrics,...bad}, 0, 4194304, 262144, 0.5).error == 'invalid_sample', 'reject_invalid_curl_metrics');
metrics.size_download = 100;
assert(sample(metrics, 28, 4194304, 262144, 0.5).error == 'insufficient_sample', 'minimum_bytes');
metrics.size_download = 1048576; metrics.time_total = 1.1;
assert(sample(metrics, 0, 4194304, 262144, 0.5).error == 'insufficient_sample', 'minimum_duration');
metrics.size_download = 4194304;
let fast = sample(metrics, 0, 4194304, 262144, 0.5);
assert(fast.mbps > 0 && fast.short_sample, 'fast_complete_sample');
assert(sample(metrics, 28, 4194304, 262144, 0.5).error == 'insufficient_sample', 'short_timeout_still_rejected');
metrics.time_total = 1;
assert(sample(metrics, 0, 4194304, 262144, 0.5).error == 'invalid_sample', 'zero_duration');
metrics.time_total = 1.1; metrics.size_download = 4194305;
assert(sample(metrics, 0, 4194304, 262144, 0.5).error == 'invalid_sample', 'excess_bytes');
metrics.size_download = 1048576;
metrics.time_total = 3; metrics.http_code = 403;
assert(sample(metrics, 28, 4194304, 262144, 0.5).error == 'unexpected_http_status', 'reject_error_page');
metrics.http_code = 200;
assert(sample(metrics, 56, 4194304, 262144, 0.5).error == 'transfer_failed', 'reject_network_failure');
assert(type(model.deferred_gate) == 'function', 'bounded_series_gate_missing');
let now=200000;
assert(!model.deferred_gate({version_at:now-60}, {started_at:now-12*3600},now,6*3600,24*3600).ready, 'young_version_before_deadline');
assert(model.deferred_gate({version_at:now-7*3600}, {started_at:now-7*3600},now,6*3600,24*3600).trigger == 'stable_version', 'stable_version_normal_delay');
for (let step=0;step<=48;step++) {
    let instant=now+step*3600;
    assert(model.deferred_gate({version_at:instant}, {started_at:now},instant,6*3600,24*3600).ready == (step>=24), 'hourly_rotation_finite_bound');
}
assert(model.deferred_gate(null,{started_at:now-25*3600},now,6*3600,24*3600).trigger=='series_deadline','expired_candidate_still_demands_refetch');
assert(!model.deferred_gate(null,null,now,6*3600,24*3600).ready,'no_changes_no_apply');
for (let item in [[6,'dns_failed'],[7,'connect_failed'],[28,'transfer_timeout'],[35,'tls_failed'],[60,'tls_failed'],[56,'transfer_failed']]) {
    let failed = sample({ http_code: 0, size_download: 0, time_total: 1, time_starttransfer: 0 }, item[0], 4194304, 262144, 0.5);
    assert(failed.error == item[1] && failed.curl_code == item[0] && failed.http_status == 0, 'transport_error_without_HTTP_' + item[0]);
}
let denied = sample({ http_code: 429 }, 0, 4194304, 262144, 0.5);
assert(denied.error == 'unexpected_http_status' && denied.http_status == 429, 'preserve_http_status');
print(sprintf('%J\n', { passed: count }));

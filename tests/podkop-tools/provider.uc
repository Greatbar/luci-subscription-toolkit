// SPDX-License-Identifier: GPL-2.0-only
// Copyright (C) 2026 LuCI Subscription Toolkit contributors
// Offline validation of a synthetic provider fixture against an expected outbound fixture.
import * as fs from 'fs';
import { cursor } from 'uci';
import { parse_provider, merge_subscriptions, canonical, proxy_uri } from '/usr/libexec/podkop-tools/model.uc';
import * as model from '/usr/libexec/podkop-tools/model.uc';
let fixture = fs.readfile(ARGV[0]), parsed = parse_provider(fixture);
function check(ok, code) { if (!ok) die(code); }

// Flat Xray settings must produce the exact same Podkop connection as vnext.
let flat = json(fixture)[0], ob = flat.outbounds[0], peer = ob.settings.vnext[0];
ob.settings = { address:peer.address, port:peer.port, ...peer.users[0] };
ob.streamSettings.network = 'raw';
for (let value in [flat, [flat]]) {
    let updated = parse_provider(sprintf('%J', value));
    check(canonical(parsed.nodes) == canonical(updated.nodes) &&
        proxy_uri(parsed.nodes[0]) == proxy_uri(updated.nodes[0]), 'flat_vless_settings');
}
for (let label in ['[RU] ' + ob.settings.id, 'Location ' + uc(ob.settings.id), 'Feed ' + proxy_uri(parsed.nodes[0])]) {
    for (let profile in [{...flat,remarks:label}, {outbounds:[{...ob,tag:label}]},
                        {...json(fixture)[0],remarks:label}]) {
        let unsafe = parse_provider(canonical([flat,profile]),true);
        check(unsafe.report.accepted == 1 && unsafe.report.reasons.invalid_display_name == 1 &&
            index(canonical(unsafe.report),label) < 0, 'private_vless_label');
    }
}
ob.streamSettings.rawSettings = { header:{ type:'http' } };
check(parse_provider(sprintf('%J', [flat]), true).report.accepted == 0, 'flat_header_not_dropped');
delete ob.streamSettings.rawSettings;
ob.settings.encryption = 'fixture';
ob.streamSettings.finalmask = { tcp:[{ type:'fragment' }] };
check(parse_provider(sprintf('%J', [flat]), true).report.reasons.vless_encryption_fm == 1, 'flat_mask_encryption');
delete ob.streamSettings.finalmask;
ob.settings.vnext = [peer];
let ambiguous = false;
try { parse_provider(sprintf('%J', [flat])); } catch (e) { ambiguous = e.message == 'ambiguous_account'; }
check(ambiguous, 'reject_ambiguous_settings');

// Two independent feeds. Rejections are about provider records, not managed nodes.
let profiles = [], links = [], link = proxy_uri(parsed.nodes[0]);
for (let i = 0; i < 12; i++) {
    let profile = json(fixture)[0];
    profile.outbounds[0].settings.vnext[0].port += i;
    push(profiles, profile);
}
push(profiles, { outbounds: [{ protocol: 'freedom' }, { protocol: 'hysteria', settings: { version: 2 } }] });
for (let i = 0; i < 25; i++) {
    let value = replace(link, ':443?', ':' + (10000 + i) + '?');
    if (i >= 21) value = replace(value, 'encryption=none', 'encryption=fixture');
    if ((i >= 15 && i < 21) || i == 24) value = replace(value, '#', '&fm=fixture#');
    push(links, value);
}
let sources = [parse_provider(sprintf('%J', profiles)), parse_provider(b64enc(join('\n', links)))];
let merged = merge_subscriptions(sources);
check(length(merged.nodes) == 27 && length(merged.skipped) == 11, 'provider_totals');
let first = merged.reports[0], second = merged.reports[1];
check(first.profiles == 13 && first.total == 13 && first.accepted == 12 && first.format == 'json' &&
    canonical(first.rejected) == canonical([{ record: 13, outbound: 2, protocol: 'hysteria2', reason: 'unsupported_protocol' }]), 'json_report');
check(second.profiles == 25 && second.total == 25 && second.accepted == 15 && second.format == 'base64' &&
    canonical(second.reasons) == canonical({ vless_fm: 6, unsupported_vless_encryption: 3, vless_encryption_fm: 1 }) &&
    canonical(second.rejected[9]) == canonical({ record: 25, protocol: 'vless', reason: 'vless_encryption_fm' }), 'base64_report');

// Only an explicit local read of the original feed yields private parameters.
// The ordinal positions must match the redacted report including comments,
// ignored outbound types and otherwise unsupported profiles.
check(type(model.provider_record) == 'function', 'private_record_reader_missing');
let hy = profiles[12].outbounds[1];
hy.settings.address = '127.0.0.1';
hy.settings.port = 9443;
hy.streamSettings = { network:'hysteria', security:'tls', hysteriaSettings:{version:2,auth:'private-fixture'} };
let jsonFeed = sprintf('%J', profiles), hyPos = first.rejected[0];
check(canonical(model.provider_record(jsonFeed, hyPos.record, hyPos.outbound)) == canonical(hy) &&
    index(canonical(parse_provider(jsonFeed).report), 'private-fixture') < 0, 'keep_private_hysteria_parameters');

// Hysteria 2 is native only if both Podkop generation and QUIC were detected.
let native = json(canonical(hy));
native.streamSettings.tlsSettings = {serverName:'localhost'};
let nativeProfile = {remarks:'Lab HY2',outbounds:[native]};
let mixedFeed = canonical([profiles[0],nativeProfile]);
for (let disabled in [null,false,1,'true']) {
    let unchanged = parse_provider(mixedFeed,true,[],disabled);
    check(length(unchanged.nodes) == 1 && unchanged.report.reasons.unsupported_protocol == 1,
        'native_hysteria_requires_explicit_capability');
}
let enabled = parse_provider(mixedFeed,true,[],true);
let fullFeed = canonical([...slice(profiles,0,12),nativeProfile]);
let withQuic = merge_subscriptions([parse_provider(fullFeed,true,[],true),sources[1]]);
let withoutQuic = merge_subscriptions([parse_provider(fullFeed,true,[],false),sources[1]]);
check(length(withQuic.nodes) == 28 && length(withQuic.skipped) == 10 &&
    length(withoutQuic.nodes) == 27 && length(withoutQuic.skipped) == 11 &&
    canonical(withQuic.reports[1]) == canonical(withoutQuic.reports[1]),
    'quic_capability_changes_only_one_compatible_hysteria_record');
let expected = {type:'hysteria2',server:hy.settings.address,server_port:hy.settings.port,
    password:hy.streamSettings.hysteriaSettings.auth,tls:{enabled:true,server_name:'localhost'}};
check(enabled.report.accepted == 2 && !length(enabled.skipped) && canonical(enabled.nodes[1].outbound) == canonical(expected) &&
    canonical(enabled.nodes[0]) == canonical(parsed.nodes[0]), 'native_hysteria_exact_outbound');
check(model.valid_hysteria2(expected) && index(canonical(enabled.report),expected.password) < 0 &&
    proxy_uri(enabled.nodes[1]) === 'hysteria2://' + expected.password + '@' + expected.server + ':9443/?sni=localhost#' +
        model.encode(nativeProfile.remarks), 'native_hysteria_exact_uri');
let directUri = proxy_uri(enabled.nodes[1]);
check(!length(parse_provider(directUri,true,null,true).nodes), 'native_hysteria_is_json_only');
let labeled = parse_provider(canonical([{outbounds:[{...native,tag:nativeProfile.remarks}]},
    {...nativeProfile,remarks:'[RU] synthetic'}]),true,[],true);
check(labeled.report.accepted == 1 && labeled.report.reasons.duplicate_connection == 1 &&
    labeled.nodes[0].name == '[RU] ' + nativeProfile.remarks, 'native_hysteria_exact_duplicates');
let hs = native.streamSettings;
let oldLabel = peer.users[0].id;
check(index(proxy_uri({name:oldLabel,outbound:expected}), oldLabel) >= 0 &&
    model.public_label(oldLabel) == 'Server', 'private_hy2_state_remains_readable');
for (let label in ['', ' ', 'bad\nname', oldLabel, 'hy2://private', expected.password, '[RU] ' + expected.password, expected.password + ' #2']) {
    let refused = parse_provider(canonical({...nativeProfile,remarks:label}),true,[],true);
    check(!length(refused.nodes) && refused.report.reasons.unsupported_protocol == 1,
        'invalid_or_private_hysteria_label_is_not_exposed');
    let tagged = parse_provider(canonical({outbounds:[{...native, tag:label}]}),true,[],true);
    check(!length(tagged.nodes), 'unsafe_hysteria_tag_is_not_a_name');
}
for (let other in [
    {...native,protocol:'hy2'}, {...native,protocol:'hysteria2'}, {...native,proxySettings:{tag:'detour'}},
    {...native,settings:{...native.settings,version:1}}, {...native,settings:{...native.settings,port:65536}},
    {...native,settings:{...native.settings,auth:'second'}}, {...native,settings:{...native.settings,address:'localhost?test'}},
    {...native,streamSettings:{...hs,network:'tcp'}}, {...native,streamSettings:{...hs,security:'none'}},
    {...native,streamSettings:{...hs,tlsSettings:{serverName:'localhost',allowInsecure:true}}},
    {...native,streamSettings:{...hs,tlsSettings:{serverName:'localhost',fingerprint:'chrome'}}},
    {...native,streamSettings:{...hs,tlsSettings:{serverName:'localhost&insecure=1'}}},
    {...native,streamSettings:{...hs,finalmask:{tcp:[]}}},
    {...native,streamSettings:{...hs,hysteriaSettings:{...hs.hysteriaSettings,version:1}}},
    {...native,streamSettings:{...hs,hysteriaSettings:{...hs.hysteriaSettings,obfs:'salamander'}}},
    {...native,streamSettings:{...hs,hysteriaSettings:{...hs.hysteriaSettings,auth:'name:password'}}},
    {...native,streamSettings:{...hs,hysteriaSettings:{...hs.hysteriaSettings,auth:'before%26after'}}}
]) {
    let refusal = parse_provider(canonical([profiles[0],{...nativeProfile,outbounds:[other]}]),true,[],true);
    check(refusal.report.accepted == 1 && refusal.report.reasons.unsupported_protocol == 1 &&
        canonical(refusal.nodes[0]) == canonical(parsed.nodes[0]), 'native_hysteria_fail_closed');
}
for (let unsafe in [{...expected,tls:{...expected.tls,insecure:true}},{...expected,password:'x@host:1'},
    {...expected,server:'bad..host'}, {...expected,server:'[::1]'}, {...expected,server_port:'9443'},
    {...expected,detour:'other'}, {...expected,password:'x' + chr(0) + 'y'}]) {
    let rejected = false;
    try { proxy_uri({name:'invalid',outbound:unsafe}); } catch (e) { rejected = e.message == 'unrepresentable_stock_uri'; }
    check(!model.valid_hysteria2(unsafe) && rejected,'never_serialize_unsupported_hysteria');
}
let lineFeed = '# examples\r\n\n' + join('\r\n', links);
for (let pos in second.rejected)
    for (let input in [lineFeed, b64enc(lineFeed)])
        check(model.provider_record(input, pos.record) === links[pos.record-1], 'exact_private_uri_by_record');
for (let bad in [[jsonFeed,13], [jsonFeed,13,3], [jsonFeed,0,1], [lineFeed,1,1], [lineFeed,26], [lineFeed,-1]]) {
    let refused = false;
    try { model.provider_record(...bad); } catch (e) { refused = e.message == 'invalid_record'; }
    check(refused,'never_guess_an_ambiguous_or_missing_record');
}

let mask = json(fixture)[0].outbounds[0];
// Only an existing profile from the same feed can keep its pre-upgrade
// connection when the sole extra option is Xray TCP fragmentation.
let rotation = json(fixture)[0];
let priorName = rotation.remarks;
let fragment = { type:'fragment', settings:{ packets:'tlshello', length:'50-150', interval:'10-20' } };
let existing = json(sprintf('%J', profiles)), names = [];
for (let i = 0; i < 12; i++) {
    existing[i].remarks = 'known-' + i;
    push(names, existing[i].remarks);
    if (i >= 10) continue;
    let stream = existing[i].outbounds[0].streamSettings;
    stream.finalmask = { tcp:[fragment] };
    if (i % 2) stream.network = 'grpc';
}
let savedFeed = sprintf('%J', existing);
let upgraded = merge_subscriptions([parse_provider(savedFeed, true, names), sources[1]]);
check(length(upgraded.nodes) == 27 && upgraded.reports[0].without_fragment == 10 &&
    upgraded.reports[0].accepted == 12 && upgraded.reports[1].accepted == 15 &&
    parse_provider(savedFeed, true).report.accepted == 2, 'existing_feed_preserves_ten_fragment_connections');
rotation.outbounds[0].streamSettings.finalmask = { tcp:[fragment] };
let rotating = sprintf('%J', rotation);
let kept = parse_provider(rotating, true, [priorName]);
check(kept.report.accepted == 1 && kept.report.without_fragment == 1 &&
    canonical(kept.nodes) == canonical(parsed.nodes), 'known_fragment_preserves_connection_and_warns');
check(canonical(model.provider_record(rotating,1)) == canonical(rotation.outbounds[0]),
    'standalone_read_always_keeps_original_fragment');
let mixedFormat = json(rotating);
mixedFormat.outbounds[0].settings.encryption = 'private-fixture';
let mixedFormatReport = parse_provider(canonical(mixedFormat),true,[priorName]).report;
check(!mixedFormatReport.accepted && !mixedFormatReport.without_fragment && mixedFormatReport.reasons.vless_encryption_fm == 1,
    'legacy_fragment_must_not_hide_flat_encryption');
delete mixedFormat.outbounds[0].streamSettings.finalmask;
mixedFormatReport = parse_provider(canonical([mixedFormat,profiles[0]]),true).report;
check(mixedFormatReport.accepted == 1 && mixedFormatReport.reasons.unsupported_vless_encryption == 1 &&
    index(canonical(mixedFormatReport),'private-fixture') < 0, 'mixed_encryption_skipped_without_affecting_neighbors');
let blankMask = replace(link,'#','&fm=#');
let paddedEncryption = replace(blankMask,'encryption=none','encryption=fixture%3D');
let optionsReport = parse_provider(join('\n',[link,blankMask,paddedEncryption])).report;
check(optionsReport.accepted == 1 && optionsReport.reasons.vless_fm == 1 &&
    optionsReport.reasons.vless_encryption_fm == 1,'uri_fragment_never_treated_as_ordinary_vless');
for (let other in [[], ['other'], [priorName,priorName]])
    check(parse_provider(rotating, true, other).report.reasons.vless_fm == 1, 'unknown_or_ambiguous_fragment_rejected');
let extraPeer = json(rotating);
extraPeer.outbounds[0].settings.vnext[0].port++;
let ordinary = json(fixture)[0];
for (let collision in [[ordinary, extraPeer], [extraPeer, {...ordinary, remarks:' ' + priorName}],
         [{ ...ordinary, outbounds:[ordinary.outbounds[0], extraPeer.outbounds[0]] }]]) {
    let onlyOriginal = parse_provider(sprintf('%J', collision), true, [priorName]);
    check(onlyOriginal.report.accepted == 1 && onlyOriginal.report.without_fragment == 0 &&
        onlyOriginal.report.reasons.vless_fm == 1, 'extra_peer_cannot_use_an_existing_fragment_exception');
}
let changedPort = parse_provider(sprintf('%J', extraPeer), true, [priorName]);
check(changedPort.report.accepted == 1 && changedPort.report.without_fragment == 1, 'known_unique_feed_rotation');
let mirrored = merge_subscriptions([parsed, kept]).reports[1];
check(mirrored.accepted == 0 && mirrored.without_fragment == 0 &&
    mirrored.reasons.duplicate_connection == 1, 'duplicate_fragment_does_not_warn');
for (let extra in [{tcp:[fragment,fragment]}, {tcp:[fragment], udp:[{}]}, {tcp:[fragment], extra:1},
        {tcp:[{type:'other'}]}, {tcp:[{type:'fragment'}]}]) {
    rotation.outbounds[0].streamSettings.finalmask = extra;
    check(parse_provider(sprintf('%J', rotation), true, [priorName]).report.reasons.vless_fm == 1, 'other_masks_rejected');
}
rotation.outbounds[0].streamSettings.finalmask = {tcp:[fragment]};
rotation.outbounds[0].settings.vnext[0].users[0].encryption = 'fixture';
check(parse_provider(sprintf('%J', rotation), true, [priorName]).report.reasons.vless_encryption_fm == 1,
    'fragment_exception_never_removes_encryption');
for (let blank in [{}, {tcp:[],udp:[]}]) {
    mask.streamSettings.finalmask = blank;
    let unchanged = parse_provider(sprintf('%J', [{...profiles[0], outbounds:[mask]}]));
    check(length(unchanged.nodes) == 1 && !unchanged.report.rejected[0], 'empty_masks_preserve_compatible_profiles');
}
mask.streamSettings.finalmask = { tcp: [{ type: 'fragment' }] };
let encrypted = json(sprintf('%J', mask));
encrypted.settings.vnext[0].users[0].encryption = 'fixture';
let mixed = parse_provider(sprintf('%J', [{ ...profiles[0], outbounds: [mask, encrypted, profiles[0].outbounds[0], { protocol: 'fixture' }] }]));
check(mixed.report.profiles == 1 && mixed.report.total == 4 && mixed.report.accepted == 1 &&
    mixed.report.reasons.vless_fm == 1 && mixed.report.reasons.vless_encryption_fm == 1 &&
    mixed.report.rejected[2].protocol == 'other' && index(canonical(mixed.report), 'fixture') < 0, 'json_mask_and_redaction');
let duplicates = parse_provider(join('\n', ['# comment', links[0], link, link]));
let repeated = merge_subscriptions([mixed, duplicates]);
check(duplicates.report.accepted == 2 && repeated.reports[1].accepted == 1 && repeated.reports[1].reasons.duplicate_connection == 2 &&
    canonical(map(repeated.reports[1].rejected, r => r.record)) == '[2,3]' && length(repeated.nodes) == 2, 'per_source_duplicates');
check(canonical(merge_subscriptions([mixed, duplicates]).reports) == canonical(repeated.reports), 'report_is_repeatable');

let unsupported = 'hy2://fixture';
let empty = parse_provider(unsupported, true);
check(!length(empty.nodes) && empty.report.accepted == 0 && empty.report.rejected[0].protocol == 'hysteria2', 'unsupported_feed');
for (let input in [unsupported, links[15]]) {
    let failed = false;
    try { parse_provider(input); } catch (e) { failed = true; }
    check(failed, 'unsupported_feed_never_applied');
}
for (let input in ['<html>fixture</html>', 'fixture', 'fixture\n' + unsupported]) {
    let failed = false;
    try { parse_provider(input, true); } catch (e) { failed = e.message == 'invalid_json'; }
    check(failed, 'invalid_feed_is_not_an_empty_report');
}
let many = [];
for (let i = 0; i < 260; i++) push(many, { protocol: 'trojan' });
let bounded = parse_provider(sprintf('%J', [{ outbounds: many }]), true).report;
check(bounded.total == 260 && length(bounded.rejected) == 256 && bounded.reasons.unsupported_protocol == 260, 'bounded_report_exact_counts');

let saved = json(fs.readfile(ARGV[1]));
let existing = filter(saved.outbounds, o => o.type == 'vless');
if (length(existing) != length(parsed.nodes)) die('provider_count_mismatch');
for (let o in existing) {
    delete o.tag;
    if (!length(filter(parsed.nodes, n => canonical(n.outbound) == canonical(o)))) die('provider_parameters_mismatch');
}
let config = { log: { disabled: true }, inbounds: [], outbounds: map(parsed.nodes, (n, i) => {
    let o = n.outbound; o.tag = 'test-' + i; return o;
}), route: { final: 'test-0' } };
fs.writefile(ARGV[2], sprintf('%J', config)); fs.chmod(ARGV[2], 0600);
if (ARGV[3]) {
    let uci = cursor('/tmp/podkop-tools/job/uci', '/tmp/podkop-tools/job/delta', '');
    if (!uci.set('podkop', 'main', 'selector_proxy_links', map(parsed.nodes, proxy_uri)) ||
        !uci.set('podkop', 'settings', 'config_path', '/tmp/podkop-tools/job/generated.json') || !uci.commit('podkop')) die('offline_staging_failed');
}
print('PASS synthetic provider format and exact stock outbound parameters: ', length(parsed.nodes), ' nodes\n');

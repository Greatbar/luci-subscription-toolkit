// SPDX-License-Identifier: GPL-2.0-only
// Pure subscription/selection/measurement contracts. No routing policy here.
import { urlencode, urldecode } from 'lucihttp';
import { ru_name, nonnegative_measurement } from '/usr/libexec/podkop-tools/policy.uc';

function canonical(v) {
    if (type(v) == 'array') return '[' + join(',', map(v, canonical)) + ']';
    if (type(v) == 'object') {
        return '{' + join(',', map(sort(keys(v)), k => sprintf('%J', k) + ':' + canonical(v[k]))) + '}';
    }
    return sprintf('%J', v);
}

function require_value(ok, code) { if (!ok) die(code); }
function encode(v) { return urlencode('' + v, 1); }
function decode(v) { return urldecode(v, 0); }

function websocket_transport(settings) {
    let ws = settings ?? {};
    if (type(ws) != 'object' || ws.heartbeatPeriod || ws.acceptProxyProtocol ||
        length(filter(keys(ws), key => index(['path', 'host', 'headers', 'heartbeatPeriod', 'acceptProxyProtocol'], key) < 0))) return null;
    let headers = ws.headers ?? {};
    if (type(headers) != 'object') return null;
    let names = keys(headers);
    if (length(names) > 1 || (length(names) == 1 && lc(names[0]) != 'host')) return null;
    let header = length(names) ? headers[names[0]] : '';
    if (type(header) != 'string' || type(ws.host ?? '') != 'string' || type(ws.path ?? '') != 'string') return null;
    let host = ws.host || header, path = ws.path || '/';
    // Podkop decodes the whole link before splitting its query. These values
    // cannot carry delimiters or a path with Xray's early-data query.
    if (!match(path, /^\//) || match(path, /[&=?#%+[:space:][:cntrl:]]/) ||
        (host && !match(host, /^[][a-zA-Z0-9.:_-]+$/))) return null;
    let transport = { type: 'ws', path };
    if (host) transport.headers = { Host: host };
    return transport;
}

function normalized_outbound(out) {
    if (!out?.tls?.enabled || out.tls.server_name !== '') return out;
    let tls = { ...out.tls };
    delete tls.server_name;
    return { ...out, tls };
}

// Only known labels and ordinal positions may reach the public import report.
const import_protocols = ['vless', 'vmess', 'trojan', 'shadowsocks', 'shadowsocksr', 'hysteria', 'hysteria2',
    'tuic', 'wireguard', 'socks', 'http', 'anytls', 'other'];
const import_reasons = ['unsupported_protocol', 'unsupported_transport', 'unsupported_transport_options',
    'unsupported_vless_encryption', 'vless_fm', 'vless_encryption_fm', 'unsupported_security',
    'unsupported_tls_fingerprint', 'unrepresentable_stock_uri', 'invalid_vless_uri', 'unsupported_vless_uri_option',
    'invalid_peer', 'invalid_display_name', 'missing_reality_key', 'duplicate_connection', 'other'];

function protocol_label(protocol, version) {
    if (type(protocol) != 'string') return 'other';
    if (protocol == 'hy2' || (protocol == 'hysteria' && version == 2)) return 'hysteria2';
    if (protocol == 'ss') return 'shadowsocks';
    if (protocol == 'ssr') return 'shadowsocksr';
    if (protocol == 'wg') return 'wireguard';
    return index(import_protocols, protocol) >= 0 ? protocol : 'other';
}

function provider_result(format, profiles) {
    // Keep source positions separate from nodes and their stable identity.
    return { nodes: [], skipped: [], positions: [],
        report: { format, profiles, total: 0, accepted: 0, without_fragment: 0, reasons: {}, rejected: [] } };
}

function note_rejection(report, position, reason) {
    report.reasons[reason] = (report.reasons[reason] ?? 0) + 1;
    // One Xray profile may contain many outbounds. Always count all of them.
    if (length(report.rejected) < 256) push(report.rejected, { ...position, reason });
}

function reject_connection(result, position, reason) {
    // Preserve the private snapshot codes for older readers.
    push(result.skipped, reason == 'vless_fm' ? 'unsupported_transport_options' :
        reason == 'vless_encryption_fm' ? 'unsupported_vless_encryption' : reason);
    result.report.total++;
    note_rejection(result.report, position, reason);
}

function include_unique_profile(nodes, seen, node) {
    let signature = canonical(normalized_outbound(node.outbound));
    let duplicate = seen[signature];
    if (duplicate) {
        // Preserve the RU marker even if the preferred display name lacks it.
        if (ru_name(node.name) && !ru_name(duplicate.name)) duplicate.name = '[RU] ' + duplicate.name;
        return false;
    }
    require_value(length(nodes) < 128, 'subscription_server_limit');
    seen[signature] = node;
    push(nodes, node);
    return true;
}

function add_connection(result, seen, position, node) {
    if (!include_unique_profile(result.nodes, seen, node))
        return reject_connection(result, position, 'duplicate_connection');
    push(result.positions, position);
    result.report.total++;
    result.report.accepted++;
    if (position.without_fragment) result.report.without_fragment++;
}

// An exporter may serialize empty masks by default. Unknown settings and
// actual mask chains must never be silently discarded.
function needs_final_mask(mask) {
    if (mask == null) return false;
    if (type(mask) != 'object') return true;
    for (let k, v in mask)
        if ((k != 'tcp' && k != 'udp') || type(v) != 'array' || length(v)) return true;
    return false;
}

// Earlier versions used the regular VLESS connection for these Xray feeds.
// Only continue an unambiguous existing profile from the same subscription.
function existing_name_counts(configs, previous_names) {
    let counts = {};
    for (let name in previous_names ?? []) {
        if (type(name) != 'string' || !length(trim(name))) continue;
        name = trim(name);
        counts[name] = exists(counts, name) ? -1 : 0;
    }
    if (!length(keys(counts))) return counts;
    // Include ordinary outbounds too. An extra masked peer must not borrow
    // an existing name after its original connection has matched by address.
    for (let profile in configs) {
        if (type(profile?.outbounds) != 'array') continue;
        for (let ob in profile.outbounds) {
            if (ob?.protocol != 'vless') continue;
            let name = profile.remarks ?? ob.tag;
            if (type(name) != 'string') continue;
            name = trim(name);
            if (exists(counts, name) && counts[name] >= 0) counts[name]++;
        }
    }
    return counts;
}

function known_fragment(mask, name, counts) {
    if (type(mask) != 'object' || type(mask.tcp) != 'array' || length(mask.tcp) != 1 ||
        length(filter(keys(mask), k => k != 'tcp' && k != 'udp')) ||
        (exists(mask, 'udp') && (type(mask.udp) != 'array' || length(mask.udp)))) return false;
    let rule = mask.tcp[0];
    return type(rule) == 'object' && rule.type == 'fragment' && length(keys(rule)) == 2 &&
        type(rule.settings) == 'object' && length(keys(rule.settings)) > 0 &&
        type(name) == 'string' && counts[trim(name)] == 1;
}

function hy2_host(value) {
    if (type(value) != 'string' || !length(value) || length(value) > 253 ||
        index(value,chr(0)) >= 0 || match(value,/[^a-zA-Z0-9.-]/)) return false;
    let labels = split(value,'.'), numeric = match(value,/^[0-9.]+$/);
    if (numeric && length(labels) != 4) return false;
    for (let label in labels) {
        if (!length(label) || length(label) > 63 || match(label,/^-|-$/)) return false;
        if (numeric && (length(label) > 3 || match(label,/^0[0-9]/) || int(label) > 255)) return false;
    }
    return true;
}

// Exact untagged sing-box output. Podkop decodes the complete URI before
// splitting it and cannot safely represent delimiters in a password or SNI.
export function valid_hysteria2(out) {
    return type(out) == 'object' && length(keys(out)) == 5 && out.type === 'hysteria2' &&
        hy2_host(out.server) && type(out.server_port) == 'int' && out.server_port > 0 && out.server_port <= 65535 &&
        type(out.password) == 'string' && length(out.password) > 0 && length(out.password) <= 256 &&
        index(out.password,chr(0)) < 0 && !match(out.password,/[^a-zA-Z0-9._~-]/) &&
        type(out.tls) == 'object' && length(keys(out.tls)) == 2 && out.tls.enabled === true &&
        hy2_host(out.tls.server_name);
};

// A feed can copy a connection URI or a UUID into remarks, a tag or a link
// fragment. Older snapshots may already contain such names. Keep their private
// identity intact and redact the label on read-only surfaces.
export function public_label(name) {
    if (type(name) != 'string') return null;
    if (index(name, '://') >= 0 || match(name, /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/))
        return ru_name(name) ? '[RU] Server' : 'Server';
    return name;
};

export function safe_hy2_label(name, password) {
    return type(name) == 'string' && length(trim(name)) > 0 && length(name) <= 256 &&
        index(name,chr(0)) < 0 && !match(name,/[[:cntrl:]]/) && index(name,'://') < 0 &&
        type(password) == 'string' && index(name,password) < 0;
};

function native_hysteria2(ob, name) {
    let peer = ob.settings, stream = ob.streamSettings;
    if (ob.protocol !== 'hysteria' || length(keys(ob)) != (exists(ob,'tag') ? 4 : 3) ||
        (exists(ob,'tag') && type(ob.tag) != 'string') ||
        type(peer) != 'object' || length(keys(peer)) != 3 || peer.version !== 2 ||
        type(stream) != 'object' || length(keys(stream)) != 4 ||
        stream.network !== 'hysteria' || stream.security !== 'tls' ||
        type(stream.tlsSettings) != 'object' || length(keys(stream.tlsSettings)) != 1 ||
        type(stream.hysteriaSettings) != 'object' || length(keys(stream.hysteriaSettings)) != 2 ||
        stream.hysteriaSettings.version !== 2) return null;
    let outbound = {type:'hysteria2',server:peer.address,server_port:peer.port,password:stream.hysteriaSettings.auth,
        tls:{enabled:true,server_name:stream.tlsSettings.serverName}};
    // Apply the new label restriction on import only. Existing private
    // snapshots must still serialize to the same URI for validation.
    if (!valid_hysteria2(outbound) || !safe_hy2_label(name,outbound.password) || public_label(name) !== name) return null;
    return { name, outbound };
}

function parse_xray_configs(configs, allow_empty, previous_names, native_hy2) {
    require_value(type(configs) == 'array' && length(configs) > 0, 'invalid_root');
    require_value(length(configs) <= 256, 'subscription_input_limit');
    let names = existing_name_counts(configs, previous_names);
    let result = provider_result('json', length(configs)), connections = {};
    for (let i, profile in configs) {
        require_value(type(profile) == 'object' && type(profile.outbounds) == 'array', 'invalid_profile');
        for (let j, ob in profile.outbounds) {
            require_value(type(ob) == 'object', 'invalid_outbound');
            if (index(['freedom', 'blackhole', 'dns'], ob.protocol) >= 0) continue;
            let position = { record: i + 1, outbound: j + 1, protocol: protocol_label(ob.protocol, ob.settings?.version) };
            if (ob.protocol != 'vless') {
                let node = native_hy2 === true ? native_hysteria2(ob,profile.remarks ?? ob.tag) : null;
                if (node) add_connection(result,connections,position,node);
                else reject_connection(result,position,'unsupported_protocol');
                continue;
            }
            let stream = ob.streamSettings ?? {}, network = stream.network ?? 'tcp';
            // New Xray exports put the sole peer and account directly in settings.
            // Never guess which account wins if a provider mixes both encodings.
            let settings = ob.settings ?? {}, peers = settings.vnext;
            let flat = settings.address != null || settings.id != null || settings.port != null;
            if (flat && peers != null) die('ambiguous_account');
            let peer = flat ? settings : peers?.[0], users = peer?.users;
            let user = flat ? settings : users?.[0];
            let name = profile.remarks ?? ob.tag;
            // A mixed export can still declare encryption at the flat level.
            // Never drop that requirement when checking a legacy vnext user.
            let encrypted = (user?.encryption ?? 'none') != 'none' || (settings.encryption ?? 'none') != 'none';
            if (needs_final_mask(stream.finalmask) || needs_final_mask(stream.finalMask)) {
                if (encrypted || flat || stream.finalMask != null || index(['tcp','grpc'], network) < 0 ||
                    !known_fragment(stream.finalmask, name, names)) {
                    reject_connection(result, position, encrypted ? 'vless_encryption_fm' : 'vless_fm');
                    continue;
                }
                position.without_fragment = true;
            }
            if (network == 'raw') network = 'tcp';
            if (index(['tcp', 'grpc', 'ws'], network) < 0) { reject_connection(result, position, 'unsupported_transport'); continue; }
            let ws = network == 'ws' ? websocket_transport(stream.wsSettings) : null;
            if (ob.proxySettings?.tag || stream.sockopt?.dialerProxy || stream.grpcSettings?.multiMode ||
                (network == 'ws' && !ws) ||
                (network == 'tcp' && ((stream.tcpSettings?.header?.type ?? 'none') != 'none' ||
                    (stream.rawSettings?.header?.type ?? 'none') != 'none'))) {
                reject_connection(result, position, 'unsupported_transport_options'); continue;
            }
            if (flat) {
                require_value(users == null, 'ambiguous_account');
                require_value(type(settings.address) == 'string' && match(settings.address, /^[][a-zA-Z0-9._:-]+$/) &&
                    type(user.encryption) == 'string' && length(user.encryption) > 0, 'invalid_peer');
                if (settings.reverse || (user.flow && user.flow != 'xtls-rprx-vision')) {
                    reject_connection(result, position, 'unsupported_transport_options'); continue;
                }
            } else require_value(type(peers) == 'array' && length(peers) == 1 && type(users) == 'array' && length(users) == 1, 'ambiguous_account');
            require_value(type(peer.address) == 'string' && length(peer.address) > 0 && !match(peer.address, /[[:space:][:cntrl:]]/) &&
                type(peer.port) == 'int' && peer.port > 0 && peer.port < 65536 &&
                type(user.id) == 'string' && match(user.id, /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/), 'invalid_peer');
            // The stock Podkop selector splits the server and port at the first colon.
            if (index(peer.address, ':') >= 0) { reject_connection(result, position, 'unrepresentable_stock_uri'); continue; }
            if (encrypted) {
                reject_connection(result, position, 'unsupported_vless_encryption'); continue;
            }
            if (ws && user.flow) { reject_connection(result, position, 'unsupported_transport_options'); continue; }
            let out = { type: 'vless', server: peer.address, server_port: peer.port, uuid: lc(user.id) };
            if (user.flow) out.flow = user.flow;
            let security = stream.security ?? 'none';
            if (index(['none', 'tls', 'reality'], security) < 0) { reject_connection(result, position, 'unsupported_security'); continue; }
            if (security != 'none') {
                let tls = (security == 'reality' ? stream.realitySettings : stream.tlsSettings) ?? {};
                let fingerprint = tls.fingerprint ?? '';
                // REALITY requires uTLS. Keep only fingerprints accepted by stock sing-box.
                if ((security == 'reality' && !fingerprint) ||
                    (fingerprint !== '' && index(['chrome', 'firefox', 'edge', 'safari', '360', 'qq', 'ios', 'android',
                        'random', 'randomized', 'chrome_psk', 'chrome_psk_shuffle', 'chrome_padding_psk_shuffle',
                        'chrome_pq', 'chrome_pq_psk'], fingerprint) < 0)) {
                    reject_connection(result, position, 'unsupported_tls_fingerprint'); continue;
                }
                // Podkop splits ALPN on commas and interpolates each token into JSON.
                if (tls.alpn != null && (type(tls.alpn) != 'array' || length(filter(tls.alpn, value =>
                    type(value) != 'string' || !length(value) || length(value) > 255 || index(value, chr(0)) >= 0 ||
                    match(value, /[,"\\=&?#%+[:space:][:cntrl:]]/))))) {
                    reject_connection(result, position, 'unrepresentable_stock_uri'); continue;
                }
                out.tls = { enabled: true };
                // Podkop omits an empty SNI so sing-box can use the server address.
                if ((tls.serverName ?? '') !== '') out.tls.server_name = tls.serverName;
                if (fingerprint) out.tls.utls = { enabled: true, fingerprint };
                if (length(tls.alpn ?? [])) out.tls.alpn = tls.alpn;
                if (tls.allowInsecure) out.tls.insecure = true;
                if (security == 'reality') {
                    require_value(type(tls.publicKey) == 'string' && length(tls.publicKey) > 0, 'missing_reality_key');
                    out.tls.reality = { enabled: true, public_key: tls.publicKey, short_id: tls.shortId ?? '' };
                }
            }
            if (network == 'grpc') {
                let service_name = stream.grpcSettings?.serviceName ?? '';
                out.transport = { type: 'grpc', ...(service_name !== '' ? { service_name } : {}) };
            }
            if (ws) out.transport = ws;
            require_value(type(name) == 'string' && length(trim(name)) > 0 && length(name) <= 256 &&
                index(name, chr(0)) < 0 && !match(name, /[[:cntrl:]]/), 'invalid_display_name');
            if (public_label(name) !== name) {
                reject_connection(result, position, 'invalid_display_name');
                continue;
            }
            add_connection(result, connections, position, { name, outbound: out });
        }
    }
    require_value(allow_empty || length(result.nodes) > 0, 'empty_compatible_set');
    return result;
}

function subscription_urls(config) {
    let first = config.get('podkop_tools_subscription', 'main', 'url');
    let extra = config.get('podkop_tools_subscription', 'main', 'additional_urls');
    return [...(first ? [first] : []), ...(type(extra) == 'array' ? extra : extra ? [extra] : [])];
}

function merge_subscriptions(downloads) {
    let nodes = [], skipped = [], seen = {}, reports = [];
    for (let download in downloads) {
        for (let reason in download.skipped) push(skipped, reason);
        let source = download.report;
        let report = source ? { ...source, reasons: { ...source.reasons }, rejected: [...source.rejected] } : null;
        for (let i, node in download.nodes) {
            if (include_unique_profile(nodes, seen, node)) continue;
            push(skipped, 'duplicate_connection');
            if (report) {
                report.accepted--;
                if (download.positions[i].without_fragment) report.without_fragment--;
                note_rejection(report, download.positions[i], 'duplicate_connection');
            }
        }
        if (report) {
            sort(report.rejected, (a, b) => a.record == b.record ? a.outbound - b.outbound : a.record - b.record);
            push(reports, report);
        }
    }
    return { nodes, skipped, reports };
}

function reconcile(previous, incoming, hash, legacy_primary_source_key, excluded_ids) {
    let assigned = {}, consumed = {}, profiles = {}, replacements = {};
    for (let old in previous) {
        let key = canonical(normalized_outbound(old.outbound));
        push(profiles[key] ??= [], old);
    }
    for (let i = 0; i < length(incoming); i++) {
        let signature = canonical(normalized_outbound(incoming[i].outbound));
        let matches = filter(profiles[signature] ?? [], old => !consumed[old.id]);
        if (length(matches) == 1) { assigned[i] = matches[0].id; consumed[matches[0].id] = true; }
    }
    for (let i = 0; i < length(incoming); i++) {
        if (assigned[i]) continue;
        let current = incoming[i];
        let same_name = n => n.outbound.type == current.outbound.type && trim(n.name) == trim(current.name);
        // Count the whole group. An emergency insert may already have matched
        // one of two new namesakes, leaving a misleading one-to-one remainder.
        let group = filter(incoming, n => n.source_key == current.source_key && same_name(n));
        let prior = filter(previous, old => old.source_key == current.source_key && same_name(old));
        if (!length(prior) && legacy_primary_source_key && current.source_key == legacy_primary_source_key)
            prior = filter(previous, old => !old.source_key && same_name(old));
        let matches = filter(prior, old => !consumed[old.id]);
        if (length(matches) && length(prior) == 1 && length(group) == 1) {
            assigned[i] = matches[0].id;
            consumed[matches[0].id] = true;
        }
        else if (length(matches)) {
            // A name shared by several remaining connections cannot carry identity.
            // Never silently remove a user's explicit automatic-selection exclusion.
            let displaced = sort(map(matches, old => old.id));
            for (let id in displaced)
                if (index(excluded_ids ?? [], id) >= 0) die('ambiguous_exclusion');
            replacements[i] = displaced;
        }
    }
    // An old ID may be the hash of an address its owner has since rotated away from.
    // Reserve it even if that owner is absent, so reusing the address cannot adopt its selection.
    let reserved = {};
    for (let old in previous) reserved[old.id] = true;
    return map(incoming, (n, i) => {
        let id = assigned[i];
        if (!id) {
            // A new scoped profile cannot inherit a different source's ID
            // after its former owner has disappeared from the accepted snapshot.
            let signature = n.source_key ? canonical(['subscription_source', n.source_key, normalized_outbound(n.outbound)]) :
                canonical(n.outbound);
            if (replacements[i]) signature = canonical(['replacement', replacements[i], signature]);
            let retry = 0;
            id = hash(signature);
            while (reserved[id]) id = hash(canonical(['subscription_node', signature, ++retry]));
            reserved[id] = true;
        }
        return { name: n.name, outbound: n.outbound, id, ...(n.source_key ? { source_key: n.source_key } : {}) };
    });
}

// An emergency replacement combines accepted nodes with one already verified
// pending identity. Its peers from the full provider response are absent.
export function plan_resolved(previous, nodes, selected, fallback) {
    let by_id = {}, old = {}, current = {}, old_names = {}, names = {}, old_sources = {}, sources = {};
    for (let n in previous) {
        old[n.id] = normalized_outbound(n.outbound);
        old_names[n.id] = n.name;
        if (n.source_key) old_sources[n.id] = n.source_key;
    }
    for (let n in nodes) {
        by_id[n.id] = n;
        current[n.id] = normalized_outbound(n.outbound);
        names[n.id] = n.name;
        if (n.source_key) sources[n.id] = n.source_key;
    }
    let chosen = selected;
    if (!by_id[chosen]) {
        require_value(by_id[fallback] != null, 'fallback_not_verified');
        chosen = fallback;
    }
    let prior = map(previous, n => n.id), order = filter(prior, id => by_id[id] != null);
    for (let id in sort(keys(by_id))) if (index(order, id) < 0) push(order, id);
    let position = index(prior, selected);
    if (position < 0 || position >= length(order)) position = 0;
    order = filter(order, id => id != chosen);
    splice(order, position, 0, chosen);
    return { nodes: map(order, id => by_id[id]), selected_id: chosen, selected_tag: sprintf('main-%d-out', position + 1),
        runtime_changed: canonical(old) != canonical(current), labels_changed: canonical(old_names) != canonical(names),
        sources_changed: canonical(old_sources) != canonical(sources), fallback_used: selected != chosen };
};

function plan(previous, incoming, selected, hash, fallback, legacy_primary_source_key, excluded_ids) {
    let nodes = reconcile(previous, incoming, hash, legacy_primary_source_key, excluded_ids);
    return plan_resolved(previous, nodes, selected, fallback);
}

function render_proxy_uri(node, legacy_sni) {
    let o = node.outbound;
    if (o.type == 'hysteria2') {
        require_value(valid_hysteria2(o) && safe_hy2_label(node.name, o.password), 'unrepresentable_stock_uri');
        return 'hysteria2://' + o.password + '@' + o.server + ':' + o.server_port +
            '/?sni=' + o.tls.server_name + '#' + encode(node.name);
    }
    let query = { encryption: 'none', type: o.transport?.type ?? 'tcp', security: o.tls?.reality ? 'reality' : o.tls?.enabled ? 'tls' : 'none' };
    if (o.flow) query.flow = o.flow;
    if (o.tls?.enabled) {
        if (legacy_sni || (o.tls.server_name ?? '') !== '') query.sni = o.tls.server_name;
        if (o.tls.utls?.enabled) query.fp = o.tls.utls.fingerprint;
        if (o.tls.alpn) query.alpn = join(',', o.tls.alpn);
        if (o.tls.insecure) query.allowInsecure = '1';
        if (o.tls.reality) { query.pbk = o.tls.reality.public_key; query.sid = o.tls.reality.short_id; }
    }
    if (o.transport?.type == 'grpc') query.serviceName = o.transport.service_name ?? '';
    if (o.transport?.type == 'ws') {
        query.path = o.transport.path;
        if (o.transport.headers?.Host) query.host = o.transport.headers.Host;
    }
    // Stock 0.7.22 decodes the whole URI before parsing query parameters.
    for (let k, v in query) require_value(!match('' + v, /[&?#%+[:space:][:cntrl:]]/), 'unrepresentable_stock_uri');
    let host = index(o.server, ':') >= 0 ? '[' + o.server + ']' : o.server;
    return 'vless://' + o.uuid + '@' + host + ':' + o.server_port + '?' +
        join('&', map(sort(keys(query)), k => k + '=' + encode(query[k]))) + '#' + encode(node.name);
}
function proxy_uri(node) { return render_proxy_uri(node, false); }
// Reproduce signed snapshots and exact file hashes from releases through 0.3.2.
function legacy_proxy_uri(node) { return render_proxy_uri(node, true); }

function transfer_error(code, http) {
    if (code == 5 || code == 6) return 'dns_failed';
    if (code == 7) return 'connect_failed';
    if (code == 28) return 'transfer_timeout';
    if (index([35, 51, 58, 59, 60, 77, 83, 90, 91], code) >= 0) return 'tls_failed';
    return code || !http ? 'transfer_failed' : 'unexpected_http_status';
}

function sample_body(metrics, result, cap, min_bytes, min_seconds, http_status) {
    if (http_status != 200)
        return { error: http_status ? 'unexpected_http_status' : transfer_error(result, 0) };
    if (index([0, 28, 63], result) < 0) return { error: transfer_error(result, http_status) };
    let bytes = metrics.size_download, start = metrics.time_starttransfer, end = metrics.time_total;
    if (!nonnegative_measurement(bytes) || int(bytes) != bytes ||
        !nonnegative_measurement(start) || !nonnegative_measurement(end) || end < start)
        return { error: 'invalid_sample' };
    // curl reports microseconds. A floating subtraction such as 1.4 - 0.9
    // can otherwise reject an exact 500000 us sample at the minimum duration.
    let body_us = int((end - start) * 1000000.0 + 0.5);
    let body = body_us / 1000000.0;
    if (result == 28 && bytes < min_bytes) return { error: 'insufficient_sample', bytes, seconds: body };
    if (bytes > cap || body <= 0) return { error: 'invalid_sample' };
    let complete = result == 0 && bytes == cap;
    if (bytes < min_bytes || (body < min_seconds && !complete)) return { error: 'insufficient_sample', bytes, seconds: body };
    return { mbps: bytes * 8.0 / body_us, bytes, seconds: body,
        short_sample: body < min_seconds,
        limit: result == 28 ? 'time' : result == 63 || bytes == cap ? 'bytes' : 'complete' };
}
function sample(metrics, result, cap, min_bytes, min_seconds) {
    let http_status = int(metrics.http_code) ?? 0;
    let data = sample_body(metrics, result, cap, min_bytes, min_seconds, http_status);
    return { ...data, curl_code: result, http_status };
}



function check_service(metrics, result, body, expected, mime, markers) {
    let fail = code => ({ ok: false, error: code });
    if (expected < 200 || expected > 299 || type(markers) != 'array' || !length(markers)) return fail('service_invalid_contract');
    if (result == 60 || +metrics.ssl_verify_result != 0) return fail('service_tls_failed');
    if (result != 0) return fail(result == 28 ? 'service_timeout' : result == 63 ? 'service_response_too_large' : 'service_transfer_failed');
    if (+metrics.num_redirects != 0 || +metrics.http_code != expected) return fail('service_unexpected_http_status');
    if (length(body) > 524288) return fail('service_response_too_large');
    if (lc(trim(split(metrics.content_type ?? '', ';')[0])) != lc(mime)) return fail('service_content_type_mismatch');
    if (match(lc(body), /access denied|request blocked|access blocked|just a moment|attention required|captcha|доступ запрещен|доступ ограничен/)) return fail('service_block_page');
    for (let marker in markers) if (!length(marker) || index(body, marker) < 0) return fail('service_content_mismatch');
    return { ok: true, http_status: +metrics.http_code, bytes: length(body), tls_verified: true };
}
function service_sample(metrics, result, body, expected, mime, markers) {
    let outcome = check_service(metrics, result, body, expected, mime, markers);
    return { ...outcome, curl_code: result, http_status: int(metrics.http_code) ?? 0 };
}


// Decides only when to re-fetch/apply, never whether data is safe to activate.
function deferred_gate(candidate, series, now, delay, max_wait) {
    let version = candidate?.version_at ?? candidate?.first_seen ?? 0;
    let started = series?.started_at ?? 0;
    if (started > 0 && started <= now && now - started >= max_wait) return { ready: true, trigger: 'series_deadline' };
    if (version > 0 && version <= now && now - version >= delay) return { ready: true, trigger: 'stable_version' };
    return { ready: false, trigger: 'version_hold' };
}

function decode_component(value) {
    require_value(!match(value, /%00/) && !match(replace(value, /%[0-9a-fA-F]{2}/g, ''), /%/), 'invalid_vless_uri');
    let decoded = decode(value);
    require_value(type(decoded) == 'string' && index(decoded, chr(0)) < 0 && !match(decoded, /[[:cntrl:]]/), 'invalid_vless_uri');
    return decoded;
}

function link_profile(link) {
    let hashmark = index(link, '#'), head = hashmark < 0 ? link : substr(link, 0, hashmark);
    let parts = split(substr(head, 8), '?', 2);
    let address = match(parts[0], /^([^@]+)@(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+):([0-9]{1,5})$/);
    require_value(address != null, 'invalid_vless_uri');
    let options = {};
    for (let pair in split(parts[1] ?? '', '&')) {
        if (!pair) continue;
        let kv = split(pair, '=', 2);
        require_value(length(kv) == 2 && !(kv[0] in options), 'invalid_vless_uri');
        require_value(index(['type', 'security', 'encryption', 'flow', 'sni', 'fp', 'pbk', 'sid', 'alpn', 'allowInsecure',
            'path', 'host', 'headerType', 'serviceName', 'mode', 'fm'], kv[0]) >= 0, 'unsupported_vless_uri_option');
        let value = decode_component(kv[1]);
        // Stock Podkop decodes the URI before splitting query fields.
        require_value(index(value, '=') < 0 || kv[0] == 'fm' || kv[0] == 'encryption', 'unrepresentable_stock_uri');
        options[kv[0]] = value;
    }
    let network = options.type == 'raw' ? 'tcp' : options.type ?? 'tcp';
    let security = options.security ?? 'none', flow = options.flow ?? '';
    if (exists(options,'fm')) die((options.encryption ?? 'none') != 'none' ? 'vless_encryption_fm' : 'vless_fm');
    require_value(index(['tcp', 'ws', 'grpc'], network) >= 0, 'unsupported_transport');
    require_value(index(['none', 'tls', 'reality'], security) >= 0, 'unsupported_security');
    require_value((options.encryption ?? 'none') == 'none', 'unsupported_vless_encryption');
    require_value((!flow || flow == 'xtls-rprx-vision') &&
        (network != 'ws' || !flow) &&
        (network == 'ws' || !(options.path || options.host)) &&
        (network == 'grpc' ? index(['', 'gun'], options.mode ?? '') >= 0 : !(options.mode || options.serviceName)) &&
        (!options.headerType || options.headerType == 'none') &&
        (!options.allowInsecure || index(['0', '1', 'true', 'false'], options.allowInsecure) >= 0),
        'unsupported_transport_options');
    require_value((security != 'none' || !(options.sni || options.fp || options.alpn || options.allowInsecure)) &&
        (security == 'reality' || !(options.pbk || options.sid)), 'unsupported_security');
    let host = substr(address[2], 0, 1) == '[' ? substr(address[2], 1, length(address[2]) - 2) : address[2];
    let name = hashmark < 0 ? host : (decode_component(substr(link, hashmark + 1)) || host);
    let tls = { serverName: options.sni, fingerprint: options.fp, ...(options.alpn ? { alpn: split(options.alpn, ',') } : {}),
        allowInsecure: index(['1', 'true'], options.allowInsecure) >= 0 };
    return { remarks: name, outbounds: [{ protocol: 'vless',
        settings: { vnext: [{ address: host, port: int(address[3]), users: [{ id: address[1],
            encryption: options.encryption ?? 'none', flow }] }] },
        streamSettings: { network, security, tlsSettings: tls,
            realitySettings: { ...tls, publicKey: options.pbk, shortId: options.sid },
            wsSettings: { path: options.path ?? '/', host: options.host ?? '' },
            grpcSettings: { serviceName: options.serviceName ?? '' } } }] };
}

function provider_lines(raw, allow_empty) {
    let lines = [], has_vless = false, known = false, uri_list = allow_empty;
    for (let input in split(raw, '\n')) {
        let line = trim(input);
        if (!length(line) || substr(line, 0, 1) == '#') continue;
        if (substr(line, 0, 8) == 'vless://') has_vless = true;
        if (uri_list && !has_vless) {
            let scheme = match(line, /^([a-z0-9+.-]+):\/\/[^[:space:]]+/);
            if (!scheme) uri_list = false;
            else if (index(['other', 'http'], protocol_label(scheme[1])) < 0) known = true;
        }
        if (length(lines) < 257) push(lines, line);
        if (has_vless && length(lines) > 256) die('subscription_input_limit');
    }
    require_value(has_vless || (uri_list && known), 'invalid_json');
    require_value(length(lines) <= 256, 'subscription_input_limit');
    return lines;
}

function parse_links(lines, format, allow_empty) {
    let result = provider_result(format, length(lines)), seen = {};
    for (let i, line in lines) {
        let position = { record: i + 1, protocol: protocol_label(split(line, ':', 2)[0]) };
        if (!match(line, /^vless:\/\//)) {
            reject_connection(result, position, 'unsupported_protocol');
            continue;
        }
        let node;
        try {
            let parsed = parse_xray_configs([link_profile(line)], true);
            if (!length(parsed.nodes)) {
                reject_connection(result, position, parsed.report.rejected[0].reason);
                continue;
            }
            node = parsed.nodes[0];
            proxy_uri(node);
        } catch (e) {
            // Never disclose a native decoder exception or provider-supplied text.
            reject_connection(result, position, index(import_reasons, e.message) >= 0 ? e.message : 'invalid_vless_uri');
            continue;
        }
        // The global node limit must fail the whole import, not skip one line.
        add_connection(result, seen, position, node);
    }
    require_value(allow_empty || length(result.nodes) > 0, 'empty_compatible_set');
    return result;
}

function provider_document(raw, allow_empty) {
    require_value(length(raw) <= 2097152, 'body_too_large');
    let value = trim(raw), configs, json_input = true, format = 'uri';
    try { configs = json(value); } catch (e) { json_input = false; }
    if (json_input) {
        if (type(configs) == 'object' && type(configs.outbounds) == 'array') configs = [configs];
        return { format:'json', configs };
    }
    let compact = replace(value, /[[:space:]]/g, '');
    if (match(compact, /^[A-Za-z0-9+\/_-]+={0,2}$/)) {
        compact = replace(replace(compact, /-/g, '+'), /_/g, '/');
        while (length(compact) % 4) compact += '=';
        let decoded = b64dec(compact);
        require_value(type(decoded) == 'string', 'invalid_json');
        value = decoded;
        format = 'base64';
    }
    return { format, lines:provider_lines(value, allow_empty) };
}

function parse_provider(raw, allow_empty, previous_names, native_hy2) {
    let doc = provider_document(raw, allow_empty);
    return doc.lines ? parse_links(doc.lines, doc.format, allow_empty) :
        parse_xray_configs(doc.configs, allow_empty, previous_names, native_hy2);
}

// Private input for offline validation only. Never include a record in the
// public report, a managed node, the selector or an error. Read it again from
// the source so even a grandfathered fragment keeps its exact settings.
export function provider_record(raw, record, outbound) {
    require_value(type(record) == 'int' && record >= 1 && record <= 256, 'invalid_record');
    let doc = provider_document(raw, true);
    if (doc.lines) {
        require_value(outbound == null && record <= length(doc.lines), 'invalid_record');
        return doc.lines[record-1];
    }
    require_value(type(doc.configs) == 'array' && length(doc.configs) <= 256, 'invalid_record');
    let entries = doc.configs[record-1]?.outbounds;
    require_value(type(entries) == 'array', 'invalid_record');
    if (outbound == null && length(entries) == 1) outbound = 1;
    require_value(type(outbound) == 'int' && outbound >= 1 && outbound <= length(entries) &&
        type(entries[outbound-1]) == 'object', 'invalid_record');
    return entries[outbound-1];
};

export { transfer_error, canonical, encode, decode, parse_provider, import_protocols, import_reasons,
    reconcile, plan, proxy_uri, legacy_proxy_uri, normalized_outbound,
    subscription_urls, merge_subscriptions, sample, service_sample, deferred_gate };

// SPDX-License-Identifier: GPL-2.0-only
import * as fs from 'fs';
import * as quality from '/usr/libexec/podkop-tools/quality.uc';
import * as maintenance from '/usr/libexec/podkop-tools/maintenance.uc';
import * as sections from '/usr/libexec/podkop-tools/sections.uc';
import { queue_notification } from '/usr/libexec/podkop-tools/notify.uc';
import * as journal from '/usr/libexec/podkop-tools/journal.uc';
import { compatibility_report } from '/usr/libexec/podkop-tools/compatibility.uc';
import { best_result, conservative_sample, ru_name, automatic_allowed, automatic_candidates, explicit_manual_selection, allowed_runtime_selection, priority_order, rank_by_latency, latency_target, observe, reserve_slot, nonemergency_allowed, auto_selection_window, latency_better, latency_improves, performance_better, performance_target, remaining, selection_event, nonnegative_measurement } from '/usr/libexec/podkop-tools/policy.uc';
import { fast_failure, quarantine_step, stability_penalties, survey_finalist, latency_finalist } from '/usr/libexec/podkop-tools/policy.uc';
import { history_record, history_query, history_snapshot, history_restore, history_week } from '/usr/libexec/podkop-tools/statistics.uc';
import { uptime_event, uptime_report, uptime_snapshot } from '/usr/libexec/podkop-tools/uptime.uc';
import { cursor } from 'uci';
import { canonical, parse_provider, valid_hysteria2, safe_hy2_label, public_label, reconcile, plan_resolved, plan, proxy_uri, legacy_proxy_uri, normalized_outbound, encode, decode,
    subscription_urls, merge_subscriptions, import_protocols, import_reasons, transfer_error, sample, service_sample, deferred_gate } from '/usr/libexec/podkop-tools/model.uc';

const BASE = '/etc/podkop-tools', TMP = '/tmp/podkop-tools', JOB = TMP + '/job', SETTINGS = '/etc/config/podkop_tools';
const DECISIONS = BASE + '/decisions.json', WATCH = TMP + '/switch-watch.json';
const FAST_FAILURES = TMP + '/fast-failures.json';
let begin_watch, may_return;
const BEST_LATENCY_SETTING = BASE + '/best-latency.json';
const SPEED_MIN_SECONDS = 0.5;
const SUBSCRIPTION_CONFIG = 'podkop_tools_subscription', SOURCE_PAYLOAD_LIMIT = 65536;
// Version 2 could attach a rotated namesake to the last unmatched old ID.
const PENDING_IDENTITY_VERSION = 3;
let ctx = cursor(), probe_pid = null, batch_request = null;
let execution_deadline = null, runtime_cache = null;
function monotime() { return +split(trim(fs.readfile('/proc/uptime')), ' ')[0]; }
// Leave time for the worker to report a failed stage before task's 300 s
// watchdog. This bound applies only to the generator and its validation.
const staging_deadline = monotime() + 270;
function budget(cap, reserve) {
    let value = execution_deadline == null ? cap : remaining(execution_deadline, monotime(), cap, reserve ?? 0);
    if (value < 0.05) die('budget_exhausted');
    return value;
}
function q(v) { return "'" + replace('' + v, /'/g, "'\\''") + "'"; }
function run(args, staging) {
    if (staging) {
        let seconds = min(execution_deadline ?? staging_deadline, staging_deadline) - monotime();
        if (seconds < 0.05) die('generation_timeout');
        args = ['/usr/bin/timeout', '-s', 'TERM', '-k', '1', '' + seconds, ...args];
    } else if (execution_deadline != null && args[0] != '/bin/kill') {
        args = ['/usr/bin/timeout', '-s', 'TERM', '' + budget(300), ...args];
    }
    let proc = fs.popen(join(' ', map(args, q)) + ' 9>&- 2>/dev/null', 'r');
    if (!proc) die('process_failed');
    let out = proc.read('all') ?? '', code = proc.close();
    return { out, code };
}
function must(args, code) { let r = run(args); if (r.code) die(code); return r.out; }
function load(path, fallback) {
    let text = fs.readfile(path, 2097153);
    if (text == null) return fallback;
    if (length(text) > 2097152) die('body_too_large');
    try { return json(text); } catch (e) { die('invalid_state'); }
}
function save(path, value) {
    let text = sprintf('%J', value);
    if (length(text) > 2097152) die('body_too_large');
    let tmp = path + '.new-' + split(fs.readfile('/proc/self/stat'), ' ')[0];
    if (fs.writefile(tmp, text) != length(text) || !fs.chmod(tmp, 0600) || !fs.rename(tmp, path)) {
        fs.unlink(tmp);
        die('state_write_failed');
    }
}
function hash(text) {
    if (fs.writefile(JOB + '/hash', text) == null) die('state_write_failed');
    return substr(must(['/usr/bin/sha256sum', JOB + '/hash'], 'hash_failed'), 0, 64);
}
function filehash(path) { return substr(must(['/usr/bin/sha256sum', path], 'hash_failed'), 0, 64); }
function atomic_copy(source, target) {
    let data = fs.readfile(source);
    if (data == null || fs.writefile(target + '.podkop-tools-new', data) == null ||
        !fs.chmod(target + '.podkop-tools-new', 0600) || !fs.rename(target + '.podkop-tools-new', target)) die('apply_failed');
}
function cfg(key, fallback, settings) { return (settings ?? ctx).get('podkop_tools', 'main', key) ?? fallback; }
function committed_settings() {
    let settings = cursor();
    return settings.load(SETTINGS) == true ? settings : null;
}
function best_latency_enabled(settings) {
    let saved = fs.readfile(BEST_LATENCY_SETTING, 8);
    if (saved != null) return saved == 'true';
    // The former committed UCI flag is the default until the dashboard first saves a choice.
    return (settings ?? committed_settings())?.get('podkop_tools', 'main', 'best_latency_enabled') == '1';
}
function auto_speed_enabled(settings) {
    return settings?.get('podkop_tools', 'main', 'auto_speed_enabled') == '1';
}
function full_speed_enabled(settings) {
    return auto_speed_enabled(settings) && cfg('auto_speed_full', '0', settings) == '1';
}
function priorities() { let p=ctx.get('podkop_tools','main','priority_ids') ?? []; return type(p)=='array'?p:[p]; }
function automatic_exclusions(config, accepted, latest) {
    let stored = config.get('podkop_tools', 'main', 'automatic_excluded_ids') ?? [];
    let ids = type(stored) == 'array' ? [...stored] : [stored];
    let ru = config.get('podkop_tools', 'main', 'exclude_ru_automatic') == '1';
    if (ru && length(latest ?? [])) {
        // Recovery can see both a fresh candidate and an accepted copy of the
        // same connection. Never allow the unmarked copy to bypass a RU label.
        let nodes = [...(accepted ?? []), ...latest], marked = {};
        for (let node in nodes)
            if (ru_name(node.name ?? '')) marked[canonical(normalized_outbound(node.outbound))] = true;
        for (let node in nodes)
            if (marked[canonical(normalized_outbound(node.outbound))] && index(ids, node.id) < 0) push(ids, node.id);
    }
    return { ids, ru };
}

function number(key, fallback, min, max, settings) {
    let n = int(cfg(key, '' + fallback, settings));
    if (n == null || n < min || n > max) die('invalid_settings');
    return n;
}
function runtime() { if (runtime_cache) return runtime_cache; let r = load('/etc/sing-box/config.json'); if (!r) die('runtime_unavailable'); runtime_cache = r; return r; }
function status_update(values) {
    let status = load(TMP + '/status.json', {});
    for (let k, v in values) status[k] = v;
    save(TMP + '/status.json', status);
}
function curl_escape(v) { return '"' + replace(replace('' + v, /\\/g, '\\\\'), /"/g, '\\"') + '"'; }
function check_url(url) {
    if (type(url) != 'string' || !match(url, /^https:\/\/[^@\/]+\//) || match(url, /[[:space:][:cntrl:]]/)) die('invalid_url');
}
function validate_sources(urls) {
    if (type(urls) != 'array' || !length(urls) || length(urls) > 8) die('invalid_url');
    let seen = [];
    for (let url in urls) {
        check_url(url);
        if (length(url) > 4096 || index(seen, url) >= 0) die('invalid_url');
        push(seen, url);
    }
}
const TRAFFIC = TMP + '/traffic.json';
let traffic = null;
function current_traffic(now) {
    let previous = traffic;
    if (!previous) {
        try { previous = load(TRAFFIC); } catch (e) { /* Optional cache. */ }
    }
    return maintenance.traffic_periods(previous, now);
}
function account_transfer(metrics, upload) {
    let now = time();
    traffic = current_traffic(now);
    traffic.since ??= now;
    maintenance.account(traffic, metrics, upload);
}
function flush_traffic() {
    if (!traffic) return;
    // Keep diagnostics and recovery independent of optional accounting.
    try { save(TRAFFIC, traffic); traffic = null; } catch (e) {}
}
function curl_request(url, proxy, output, seconds, cap, method, payload, secret) {
    check_url(url);
    let content = 'url = ' + curl_escape(url) + '\n';
    if (proxy) content += 'proxy = ' + curl_escape(proxy) + '\nnoproxy = ""\n';
    else content += 'noproxy = "*"\n';
    if (method) content += 'request = ' + curl_escape(method) + '\n';
    if (payload) content += 'data = ' + curl_escape(payload) + '\nheader = "Content-Type: application/json"\n';
    if (secret) content += 'header = ' + curl_escape('Authorization: Bearer ' + secret) + '\n';
    fs.writefile(JOB + '/curl.cfg', content); fs.chmod(JOB + '/curl.cfg', 0600);
    let r = run(['/usr/bin/curl', '--disable', '--globoff', '--proto', '=https', '--proto-redir', '=https', '--max-redirs', '0', '--config', JOB + '/curl.cfg', '--silent', '--connect-timeout', '3', '--max-time', '' + budget(seconds, 0.2),
        '--max-filesize', '' + cap, '--output', output, '--write-out', '%{json}', '--header', 'Accept-Encoding: identity']);
    let metrics = {};
    try { metrics = json(r.out); } catch (e) { }
    fs.unlink(JOB + '/curl.cfg');
    if (output != JOB + '/response') account_transfer(metrics);
    return { code: r.code, metrics };
}
function api(path, method, payload, probe) {
    let api = runtime().experimental?.clash_api;
    let address = api?.external_controller;
    if (!match(address ?? '', /^([0-9]{1,3}\.){3}[0-9]{1,3}:[0-9]{1,5}$/)) die('api_unavailable');
    if (index(address, '0.0.0.0:') == 0) address = replace(address, '0.0.0.0:', '127.0.0.1:');
    let secret = api.secret ?? '';
    if (match(secret, /[\r\n]/)) die('api_unavailable');
    let content = 'url = ' + curl_escape('http://' + address + path) + '\nnoproxy = "*"\nheader = ' + curl_escape('Authorization: Bearer ' + secret) + '\n';
    if (method) content += 'request = ' + curl_escape(method) + '\n';
    if (payload) content += 'data = ' + curl_escape(sprintf('%J', payload)) + '\nheader = "Content-Type: application/json"\n';
    // A stalled controller must not block read-only polling for the full
    // duration of a switch. Status falls back to the last accepted selection.
    let polling = ARGV[0] == 'status' || ARGV[0] == 'history';
    let timeout = polling ? 2 : probe ? 6 : 8;
    let config_file = polling ? TMP + '/api-status-' + split(fs.readfile('/proc/self/stat'), ' ')[0] : JOB + '/api.cfg';
    fs.writefile(config_file, content); fs.chmod(config_file, 0600);
    let args = ['/usr/bin/curl', '--disable', probe ? '-sS' : '-fsS', '--config', config_file, '--connect-timeout', '2', '--max-time', '' + budget(timeout, 0.2), '--max-filesize', '262144'];
    if (probe) args = [...args, '--write-out', '\n%{http_code}'];
    let result = run(args);
    fs.unlink(config_file);
    if (result.code) die('api_unavailable');
    if (probe) {
        let parts = split(result.out, '\n'), code = int(pop(parts));
        if (code == 503 || code == 504) return { failed: true };
        if (code != 200) die('api_unavailable');
        result.out = join('\n', parts);
    }
    if (!length(result.out)) return {};
    try { return json(result.out); } catch (e) { die('api_unavailable'); }
}
function dependency(paths) {
    for (let path in paths) {
        let st = fs.stat(path);
        if (!st || st.type != 'file' || !(st.mode & 0111)) die('dependency_missing');
    }
}
function compatible(snapshot) {
    // Selector consumers do not depend on the native generator or other sections.
    if (ctx.get('podkop', 'main', 'proxy_config_type') != 'selector' ||
        ctx.get('podkop', 'settings', 'config_path') != '/etc/sing-box/config.json' ||
        ctx.get('podkop', 'main', 'connection_type') != 'proxy') die('unsupported_main');
    let r = runtime(), selector = filter(r.outbounds ?? [], o => o.tag == 'main-out' && o.type == 'selector');
    if (length(selector) != 1 || r.route?.final != 'direct-out') die('unsupported_runtime');
    let group = api('/proxies/main-out');
    if (snapshot) snapshot.group = group;
    if (group.type != 'Selector' || type(group.all) != 'array' || !length(group.all) ||
        index(group.all, group.now) < 0 || canonical(group.all) != canonical(selector[0].outbounds)) die('unsupported_runtime');
}
function measurement_requirements() {
    let st = fs.stat('/usr/bin/sing-box');
    if (!st || !(st.mode & 0111)) die('sing_box_unavailable');
    dependency(['/usr/bin/curl', '/usr/bin/timeout']);
}
function generation_requirements(cached) {
    if (ctx.get('podkop', 'main', 'proxy_config_type') != 'selector' ||
        ctx.get('podkop', 'main', 'connection_type') != 'proxy' ||
        ctx.get('podkop', 'settings', 'config_path') != '/etc/sing-box/config.json') die('unsupported_main');
    let code = cached ? cached.generator : run(['/usr/libexec/podkop-tools/generate', '--check']).code;
    if (code) die('generator_unavailable');
    measurement_requirements();
}
function require_operation(name) {
    if (name == 'source') return;
    if (name == 'fetch' || name == 'check') { dependency(['/usr/bin/curl', '/usr/bin/sha256sum']); return; }
    if (name == 'rollback') {
        generation_requirements(); dependency(['/etc/init.d/podkop', '/usr/bin/timeout', '/usr/bin/dig']);
        if (!fs.stat(BASE + '/rollback/podkop')) die('rollback_unavailable');
        return;
    }
    compatible();
    if (name == 'health') dependency(['/usr/bin/timeout']);
    if (index(['apply', 'due', 'apply-verified', 'apply-prepared'], name) >= 0) {
        generation_requirements(); dependency(['/etc/init.d/podkop', '/usr/bin/timeout', '/usr/bin/dig']);
    } else if (index(['speed', 'latency', 'service', 'site-via', 'batch', 'quality', 'recovery'], name) >= 0) measurement_requirements();
}
function failure_reason(fn) {
    try { fn(); return null; } catch (e) {
        return index(['unsupported_main', 'unsupported_runtime', 'api_unavailable', 'runtime_unavailable',
            'dependency_missing', 'sing_box_unavailable', 'generator_unavailable', 'rollback_unavailable'], e.message) >= 0 ? e.message : 'operation_failed';
    }
}
function detected_versions() {
    // Read metadata; do not execute Podkop just to discover its version.
    let release = fs.readfile('/etc/openwrt_release') ?? '';
    let constants = fs.readfile('/usr/lib/podkop/constants.sh') ?? '';
    let binary = run(['/usr/bin/sing-box', 'version']);
    return {
        openwrt: match(release, /DISTRIB_RELEASE=['"]?([0-9A-Za-z._+-]+)/)?.[1] ?? null,
        podkop: match(constants, /PODKOP_VERSION=['"]?([0-9]+\.[0-9]+\.[0-9A-Za-z._+-]+)/)?.[1] ?? null,
        sing_box: match(binary.out, /^sing-box version ([0-9A-Za-z._+-]+)/)?.[1] ?? null
    };
}
// Only read-only polling shares static checks. Mutating operations recheck their dependencies.
function static_checks() {
    let path = TMP + '/capabilities.json', now = monotime(), cached = null;
    let key = canonical(map(['/usr/bin/sing-box', '/usr/bin/podkop', '/usr/lib/podkop/constants.sh',
        '/usr/libexec/podkop-tools/generate', '/etc/openwrt_release'], file => {
        let st = fs.stat(file);
        return st ? [st.inode, st.size, st.mode, st.mtime, st.ctime] : null;
    }));
    try { cached = load(path); } catch (e) {}
    if (cached?.key == key && cached.at <= now && now - cached.at < 300 && cached.versions) return cached;
    cached = { key, at: now, generator: run(['/usr/libexec/podkop-tools/generate', '--check']).code,
        versions: detected_versions() };
    try { save(path, cached); } catch (e) { /* Cache misses cannot block status. */ }
    return cached;
}
function compatibility_status(snapshot) {
    let selector = failure_reason(() => compatible(snapshot)), cached = static_checks();
    let facts = {
        fetch: failure_reason(() => require_operation('fetch')), selector,
        monitoring: failure_reason(() => dependency(['/usr/bin/timeout'])),
        measurement: failure_reason(measurement_requirements),
        generation: failure_reason(() => generation_requirements(cached)),
        reload: failure_reason(() => dependency(['/etc/init.d/podkop', '/usr/bin/timeout', '/usr/bin/dig'])),
        backup: fs.stat(BASE + '/rollback/podkop') ? null : 'rollback_unavailable'
    };
    let report = compatibility_report(facts, cached.versions);
    if (fs.stat(BASE + '/transaction.json')) {
        for (let name in ['selector', 'monitoring', 'switch', 'apply', 'recovery', 'measurement'])
            report.capabilities[name] = { available: false, reason: 'recovery_required' };
    }
    return report;
}
// Ownership is the ordered MAIN server list, never unrelated routing/DNS options.
function server_uri(value) {
    // Stock Podkop decodes the whole URI first. Query order and fragment encoding
    // do not alter server ownership; unknown parameters remain in the signature.
    if (type(value) != 'string') die('state_conflict');
    let decoded = decode(value), fragment = split(decoded, '#'), parts = split(fragment[0], '?');
    if (length(parts) > 2 || !match(parts[0], /^(vless|hysteria2):\/\//)) die('state_conflict');
    let query = match(parts[0], /^hysteria2:/) ? {} : { encryption: 'none', type: 'tcp', security: 'none' };
    for (let pair in split(parts[1] ?? '', '&')) {
        if (!length(pair)) continue;
        let kv = split(pair, '='); if (length(kv) != 2 || !length(kv[0])) die('state_conflict');
        query[kv[0]] = kv[1];
    }
    return { peer: parts[0], query, name: length(fragment) > 1 ? substr(decoded, index(decoded, '#') + 1) : 'Server' };
}
function comparable_server_uri(value) {
    let parsed = server_uri(value);
    // A literal hostname "null" is distinct from an omitted or empty TLS SNI.
    if ((parsed.query.security == 'tls' || parsed.query.security == 'reality') && parsed.query.sni === '')
        delete parsed.query.sni;
    return parsed;
}
function main_profiles(config) { return sections.main_profiles(config); }
function managed_outbound(o) {
    return o?.type == 'vless' || (o?.type == 'hysteria2' && valid_hysteria2(o));
}
function proxy_signature(config) {
    return canonical(map(filter(config.outbounds, o => o.type == 'vless' || o.type == 'hysteria2'), normalized_outbound));
}
function managed_configuration(nodes, serialize, parse) {
    let fresh = cursor('/etc/config', JOB + '/read-delta', '');
    return { connection_type: fresh.get('podkop', 'main', 'connection_type'),
        proxy_config_type: fresh.get('podkop', 'main', 'proxy_config_type'),
        selector_proxy_links: map(nodes ? map(nodes, serialize ?? proxy_uri) : (fresh.get('podkop', 'main', 'selector_proxy_links') ?? []), parse ?? server_uri) };
}
function state_digest(state) {
    let value = json(sprintf('%J', state)); delete value.state_hash;
    return hash(canonical(value));
}
function seal_state(state) {
    state.schema_version = 2;
    state.managed_hash = hash(canonical(managed_configuration(state.nodes)));
    state.state_hash = state_digest(state);
}
function save_state(path, state) {
    seal_state(state);
    save(path, state);
}
function validate_state(state) {
    if (type(state?.nodes) != 'array' || !length(state.nodes) || length(state.nodes) > 128) die('state_conflict');
    let ids = {};
    for (let n in state.nodes) {
        if (!match(n.id ?? '', /^[a-f0-9]{64}$/) || ids[n.id] || type(n.name) != 'string' || !managed_outbound(n.outbound)) die('state_conflict');
        if (n.outbound.type == 'hysteria2' && !safe_hy2_label(n.name, n.outbound.password)) die('state_conflict');
        ids[n.id] = true;
    }
    if (!ids[state.selected_id]) die('state_conflict');
    if (state.schema_version == 2) {
        if (state.state_hash != state_digest(state)) die('state_conflict');
        if (state.managed_hash != hash(canonical(managed_configuration(state.nodes))) &&
            state.managed_hash != hash(canonical(managed_configuration(state.nodes, legacy_proxy_uri)))) die('state_conflict');
    }
    else if (state.schema_version != null || state.managed_hash != null || state.state_hash != null) die('state_conflict');
}
function server_selection(state) {
    validate_state(state);
    let live = managed_configuration(null, null, comparable_server_uri), expected = managed_configuration(state.nodes);
    if (live.connection_type != 'proxy' || live.proxy_config_type != 'selector' || canonical(live) != canonical(expected)) die('state_conflict');
    let group = api('/proxies/main-out'), r = runtime();
    if (canonical(group.all) != canonical(map(state.nodes, (n, i) => sprintf('main-%d-out', i + 1)))) die('state_conflict');
    let actual = main_profiles(r);
    if (length(actual) != length(state.nodes)) die('state_conflict');
    for (let i = 0; i < length(state.nodes); i++) {
        let o = filter(actual, x => x.tag == group.all[i])[0];
        if (!o) die('state_conflict');
        o = json(sprintf('%J', o)); delete o.tag;
        if (canonical(normalized_outbound(o)) != canonical(normalized_outbound(state.nodes[i].outbound))) die('state_conflict');
    }
    let node = state.nodes[index(group.all, group.now)];
    if (!node) die('state_conflict');
    return node.id;
}
function state_seed() {
    compatible();
    let state = load(BASE + '/state.json');
    if (state) return state;
    let r = runtime(), group = api('/proxies/main-out'), nodes = [], links = ctx.get('podkop', 'main', 'selector_proxy_links');
    if (type(links) != 'array' || length(links) != length(group.all)) die('state_conflict');
    if (length(links) > 128) die('subscription_server_limit');
    for (let i = 0; i < length(group.all); i++) {
        let out = filter(r.outbounds, o => o.tag == group.all[i])[0];
        if (!out) die('unsupported_main');
        out = json(sprintf('%J', out)); delete out.tag;
        if (!managed_outbound(out)) die('unsupported_main');
        let name = decode(split(links[i], '#')[1] ?? 'Server');
        push(nodes, { id: hash(canonical(out)), name, outbound: out });
    }
    let chosen = nodes[index(group.all, group.now)]?.id;
    if (!chosen) die('state_conflict');
    state = { nodes, selected_id: chosen, podkop_hash: filehash('/etc/config/podkop'), last_apply: 0 };
    validate_state(state);
    save_state(BASE + '/state.json', state);
    return state;
}
function actual_selection(state) {
    if (state.schema_version != 2 && filehash('/etc/config/podkop') != state.podkop_hash) die('state_conflict');
    return server_selection(state);
}
function migrate_state() {
    if (fs.stat(BASE + '/transaction.json')) die('recovery_required');
    let state = load(BASE + '/state.json');
    if (state?.schema_version == 2) { actual_selection(state); return; }
    server_selection(state);
    let before = filehash('/etc/config/podkop');
    if (before != state.podkop_hash) {
        // Prove the last accepted bytes from its checked predecessor. Never bless current MAIN.
        if (run(['/usr/bin/sha256sum', '-c', BASE + '/rollback/SHA256SUMS']).code) die('state_conflict');
        must(['/bin/mkdir', '-p', JOB + '/migration', JOB + '/migration-delta'], 'staging_failed');
        must(['/bin/cp', BASE + '/rollback/podkop', JOB + '/migration/podkop'], 'staging_failed');
        let staged = cursor(JOB + '/migration', JOB + '/migration-delta', '');
        for (let serialize in [proxy_uri, legacy_proxy_uri]) {
            staged.set('podkop', 'main', 'selector_proxy_links', map(state.nodes, serialize));
            staged.set('podkop', 'settings', 'config_path', JOB + '/generated.json'); staged.commit('podkop');
            staged.set('podkop', 'settings', 'config_path', '/etc/sing-box/config.json'); staged.commit('podkop');
            if (filehash(JOB + '/migration/podkop') == state.podkop_hash) break;
        }
        if (filehash(JOB + '/migration/podkop') != state.podkop_hash) die('state_conflict');
    }
    let selected = server_selection(state);
    if (before != filehash('/etc/config/podkop') || server_selection(state) != selected) die('uci_changed');
    must(['/bin/cp', BASE + '/state.json', BASE + '/state.v1.backup.json'], 'backup_failed');
    save_state(BASE + '/state.json', state);
    status_update({ state: 'state_migrated', error: null, fetch_error: null, last_apply_error: null });
}
// libuci uses flock on the config inode. Keep that inode for queued commit readers,
// and CAS the complete staged snapshot while holding the same native lock.
function write_main(source, expected) {
    if (length(fs.readfile('/tmp/.uci/podkop') ?? '')) die('uci_changed');
    let file = fs.open('/etc/config/podkop', 'r+');
    if (!file || !file.lock('xn')) { if (file) file.close(); die('uci_busy'); }
    try {
        let fdstat = fs.stat('/proc/self/fd/' + file.fileno()), pathstat = fs.stat('/etc/config/podkop');
        if (fdstat.inode != pathstat.inode || canonical(fdstat.dev) != canonical(pathstat.dev) || filehash('/etc/config/podkop') != expected ||
            length(fs.readfile('/tmp/.uci/podkop') ?? '')) die('uci_changed');
        let data = fs.readfile(source);
        if (data == null || file.seek(0) == null || file.write(data) != length(data) || !file.flush() || !file.truncate(length(data))) die('apply_failed');
        must(['/bin/sync'], 'apply_failed');
        if (filehash('/etc/config/podkop') != filehash(source)) die('uci_changed_after_write');
    } catch (e) { file.close(); die(e.message); }
    file.close();
}
function set_best_latency(value) {
    if (value != '0' && value != '1') die('invalid_settings');
    let enabled = value == '1';
    if (fs.readfile(BEST_LATENCY_SETTING, 8) != sprintf('%J', enabled)) save(BEST_LATENCY_SETTING, enabled);
    if (!enabled) fs.unlink(WATCH);
}
function probe_ports_busy(table, first, count) {
    let wanted = {};
    for (let i = 0; i < count; i++) wanted[sprintf(':%04X', first + i)] = true;
    for (let line in split(table, '\n')) {
        let fields = split(trim(line), /[[:space:]]+/);
        if (fields[3] == '0A' && wanted[substr(fields[1] ?? '', -5)]) return true;
    }
    return false;
}
function probe_port_open(port, count) {
    return probe_ports_busy(fs.readfile('/proc/net/tcp') ?? '', port, count ?? 1);
}
function stop_probe() {
    if (probe_pid) {
        // Only our deadline process; timeout forwards TERM to its own child.
        run(['/bin/kill', '-TERM', '' + probe_pid]); probe_pid = null;
        for (let i = 0; i < 80; i++) {
            if (!probe_port_open(16902)) break;
            sleep(25);
        }
    }
}
function start_probe_set(outbounds) {
    stop_probe();
    if (probe_port_open(16902, length(outbounds))) die('probe_start_failed');
    let bootstrap = cfg('bootstrap_dns', '77.88.8.8');
    if (!match(bootstrap, /^([0-9]{1,3}\.){3}[0-9]{1,3}$/)) die('invalid_settings');
    let outputs = [], inbounds = [], rules = [];
    for (let i = 0; i < length(outbounds); i++) {
        let out = json(sprintf('%J', outbounds[i]));
        if (out.detour || (!managed_outbound(out) && !(length(outbounds) == 1 && out.type == 'direct'))) die('invalid_settings');
        out.tag = 'probe-out-' + i; out.routing_mark = 2097152;
        push(outputs, out);
        push(inbounds, { type: 'mixed', tag: 'probe-in-' + i, listen: '127.0.0.1', listen_port: 16902 + i });
        push(rules, { inbound: ['probe-in-' + i], action: 'route', outbound: out.tag });
    }
    let config = { log: { disabled: true }, dns: { servers: [{ type: 'udp', tag: 'bootstrap', server: bootstrap, server_port: number('bootstrap_port', 53, 1, 65535) }], final: 'bootstrap' },
        inbounds, outbounds: outputs, route: { rules, final: outputs[0].tag, default_domain_resolver: 'bootstrap' } };
    save(JOB + '/probe.json', config);
    must(['/usr/bin/sing-box', 'check', '-c', JOB + '/probe.json'], 'validation_failed');
    let result = run(['/bin/sh', '-c', 'timeout -s TERM 240 /usr/bin/sing-box run -c /tmp/podkop-tools/job/probe.json >/dev/null 2>&1 & echo $!']);
    probe_pid = int(trim(result.out));
    if (!probe_pid || probe_pid < 2) die('probe_start_failed');
    fs.writefile(JOB + '/probe.pid', '' + probe_pid);
    for (let i = 0; i < 160; i++) {
        budget(5, 0.5);
        if (probe_port_open(16902 + length(outbounds) - 1)) return 'http://127.0.0.1:16902';
        if (!fs.stat('/proc/' + probe_pid)) die('probe_start_failed');
        sleep(25);
    }
    die('probe_start_failed');
}
function start_probe(outbound) { return start_probe_set([outbound]); }
function get_through(outbound, url, file, seconds, cap) {
    let proxy = start_probe(outbound);
    let result = curl_request(url, proxy, file, seconds, cap);
    stop_probe();
    return result;
}
function health(node) {
    // This is control-endpoint reachability, never an application-health verdict.
    try {
        let endpoint = cfg('health_url', 'https://www.gstatic.com/generate_204');
        let result = get_through(node.outbound, endpoint, '/dev/null', 5, 65536);
        return result.code == 0 && +result.metrics.http_code == 204;
    } catch (e) { stop_probe(); return false; }
}
function recent_sample(at, now, max_age) {
    return type(at) == 'int' && at > 0 && at <= now && now - at <= max_age;
}
function health_endpoint() { return cfg('health_url', 'https://www.gstatic.com/generate_204'); }
// Use the configured values without validating them here. A bad draft or
// invalid setting must not prevent status from showing earlier diagnostics.
function bootstrap_context() {
    return canonical([cfg('bootstrap_dns','77.88.8.8'),cfg('bootstrap_port','53')]);
}
function speed_context() {
    return canonical([cfg('speed_url','https://speed.cloudflare.com/__down?bytes={bytes}'),
        cfg('speed_bytes','4194304'),cfg('speed_seconds','6'),bootstrap_context()]);
}
function latency_tests() {
    // Optional benchmark data must not block periodic checks or recovery.
    try { return load(TMP + '/tests.json', {}) ?? {}; } catch (e) { return {}; }
}
function active_tests(nodes) {
    let saved = latency_tests(), filtered = {};
    for (let node in nodes) if (type(saved[node.id]) == 'object') filtered[node.id] = saved[node.id];
    return filtered;
}
function reset_tests() {
    // The task mutex excludes in-flight measurements. Preserve only the
    // cooldown markers (older caches only have the completion timestamp).
    let tests = load(TMP + '/tests.json', {}), retained = {}, now = time();
    let report = load(TMP + '/quality.json', {}), status = load(TMP + '/status.json', {});
    let auto_path = TMP + '/auto-speed.json', progress = load(auto_path);
    for (let id, item in tests) {
        let started = item?.speed_started_at ?? item?.at;
        if (recent_sample(started, now, 59)) retained[id] = { speed_started_at: started };
    }
    // A provisional win is a measurement. The budget timer, IDs and cursor
    // must survive even if the previous pair has not been confirmed yet.
    if (progress?.pending != null) {
        delete progress.pending;
        save(auto_path, progress);
    }
    if (index(['survey_pending','survey_complete','survey_unavailable','short_sample_pending', 'comparison_pending', 'candidate_unstable'], status.auto_speed?.reason) >= 0) delete status.auto_speed;
    save(TMP + '/tests.json', retained);
    save(TMP + '/quality.json', recent_sample(report?.started_at, now, 59) ? { started_at: report.started_at } : {});
    fs.unlink(TMP + '/survey.json');
    delete status.batch;
    delete status.measurement;
    save(TMP + '/status.json', status);
    for (let name in fs.lsdir(TMP) ?? [])
        if (match(name, /^batch-[a-f0-9]{64}\.json$/) && !fs.unlink(TMP + '/' + name) && fs.lstat(TMP + '/' + name))
            die('state_write_failed');
}
function same_latency_context(test, profile, endpoint) {
    return test?.latency_profile_signature == profile && test.latency_endpoint == endpoint &&
        (test.latency_basis == 'clash' || (test.latency_dns == bootstrap_context() &&
            (test.latency_timeout ?? 5) == int(cfg('probe_timeout_seconds', '5'))));
}
function best_latency_metrics(nodes, records, tests, now, basis, endpoint) {
    let metrics = {};
    for (let node in nodes) {
        let profile = canonical(node.outbound), record = records[node.id], test = tests[node.id];
        let fresh_record = basis == 'clash' && record?.profile_signature == profile && record.endpoint == endpoint &&
            recent_sample(record.at, now, 900);
        let fresh_test = test?.latency_basis == basis && same_latency_context(test, profile, endpoint) &&
            recent_sample(test.latency_at, now, 900);
        let delay = basis == 'clash' && fresh_record && (!fresh_test || record.at >= test.latency_at)
            ? (record.ok ? record.delay : null) : (fresh_test && !test.latency_error ? test.latency : null);
        if (delay == null) continue;
        let speed = test?.profile_signature == profile && test.speed_context == speed_context() &&
            recent_sample(test.at, now, 1800) && !test.error && !test.short_sample ? test.mbps : null;
        metrics[node.id] = { delay, speed };
    }
    return metrics;
}
// The latest reading keeps its original fields. Only four older successes
// survive in tmpfs, never across a failed probe or a change of context.
function measurement_window(item, kind, now) {
    let speed = kind == 'speed', ttl = speed ? 1800 : 900;
    let at = speed ? item.at : item.latency_at, value = speed ? item.mbps : item.latency;
    if ((speed ? item.error : item.latency_error) || !recent_sample(at,now,ttl) ||
        !nonnegative_measurement(value)) return [];
    let previous = item[kind + '_history'];
    let rows = type(previous) == 'array' ? filter(previous, row => type(row) == 'array' &&
        recent_sample(row[0],now,ttl) && row[0] <= at && nonnegative_measurement(row[1])) : [];
    push(rows,[at,value]);
    return rows;
}
function ranking_sample(item, now, speed) {
    let delays = map(measurement_window(item, 'latency', now), row => row[1]);
    let rates = speed ? map(measurement_window(item, 'speed', now), row => row[1]) : [];
    let mbps = conservative_sample(rates, true);
    // History stores rates, all with the same byte cap. Only a complete
    // download below the minimum duration can exceed this rate.
    let short = mbps != null && (mbps == item.mbps ? !!item.short_sample :
        mbps > int(cfg('speed_bytes','4194304')) * 8.0 / (SPEED_MIN_SECONDS * 1000000));
    return { delay: conservative_sample(delays, false), mbps,
        short_sample: short, samples: length(delays), speed_samples: length(rates) };
}
function remember_measurement(item, kind, at, comparable) {
    let rows = comparable ? measurement_window(item, kind, at) : [];
    if (length(rows)) item[kind + '_history'] = slice(rows, max(0, length(rows)-4));
    else delete item[kind + '_history'];
}
function sample_summary(values) {
    let count = length(values);
    sort(values, (a,b) => a < b ? -1 : a > b ? 1 : 0);
    return { count, min: values[0], max: values[count-1],
        median: (values[int((count-1)/2)] + values[int(count/2)]) * 0.5 };
}
function measurement_summary(item, kind, now) {
    let values = map(measurement_window(item, kind, now), row => row[1]);
    return length(values) >= 2 ? sample_summary(values) : null;
}
function write_latency_test(item, node, result, basis, endpoint, at) {
    delete item.batch_token;
    let profile = canonical(node.outbound);
    let comparable = same_latency_context(item, profile, endpoint) && item.latency_basis == basis;
    remember_measurement(item, 'latency', at, result.ok && comparable);
    if (result.ok) {
        // The current success already carries latency_at. Keep a second
        // timestamp only while a later failure hides the last success.
        delete item.latency_ok_at;
        item.latency = result.delay;
        delete item.latency_error;
    } else {
        if (!comparable) delete item.latency_ok_at;
        else if (!item.latency_error && item.latency != null) item.latency_ok_at = item.latency_at;
        delete item.latency;
        item.latency_error = result.error ?? 'latency_failed';
    }
    item.latency_profile_signature = profile;
    item.latency_endpoint = endpoint;
    if (basis == 'isolated') {
        item.latency_dns = bootstrap_context();
        item.latency_timeout = int(cfg('probe_timeout_seconds', '5'));
    } else {
        delete item.latency_dns;
        delete item.latency_timeout;
    }
    item.latency_at = at;
    item.latency_basis = basis;
    item.latency_curl_code = result.curl_code;
    item.latency_http_status = result.http_status;
}
function ranked_reserves(nodes, now) {
    let records = {};
    try { records = load(TMP + '/health-v2.json', {})?.records ?? {}; } catch (e) {}
    let tests = latency_tests(), endpoint = health_endpoint();
    let isolated = rank_by_latency(nodes, best_latency_metrics(nodes, records, tests, now, 'isolated', endpoint));
    let clash = rank_by_latency(nodes, best_latency_metrics(nodes, records, tests, now, 'clash', endpoint));
    return [...isolated, ...clash];
}
function selection_journal(fallback) {
    let meta = load(BASE + '/selection.json', fallback ?? {});
    // Older versions replaced the preference before sending the PUT. Until
    // reconciliation observes its target, retain the last confirmed server.
    let intent = meta.intent;
    if (intent?.reason == 'selected' && !intent.replace_preference && meta.origin == 'manual' &&
        intent.from && meta.selected_id == intent.from && meta.preferred_id == intent.to)
        meta.preferred_id = intent.from;
    return meta;
}
// Rank only unlisted servers. For an explicit ID,
// try both the provider revision and its saved profile before the next ID.
function reserve_order(nodes, preferred, now, incoming) {
    let reserves = priorities();
    let ranked = best_latency_enabled() ? ranked_reserves(nodes, now) : [];
    if (!length(incoming ?? []))
        return priority_order(nodes, preferred, [...reserves, ...map(ranked, n => n.id)]);
    let profiles = [...incoming, ...nodes], candidates = [];
    for (let id in [preferred, ...reserves])
        for (let node in profiles)
            if (node.id == id) push(candidates, node);
    // Recovery deduplicates by outbound, including aliases across IDs.
    return [...candidates, ...ranked, ...profiles];
}
let recovery_order;
function healthy_fallback(nodes, chosen, exclusions, state) {
    nodes = automatic_candidates(nodes, exclusions ?? automatic_exclusions(ctx));
    let order = recovery_order(state ?? {nodes}, selection_journal(), time(), null, nodes);
    let deadline = time() + 90;
    for (let node in order) {
        if (node.id == chosen) continue;
        if (time() >= deadline || (execution_deadline != null && monotime() >= execution_deadline)) break;
        if (health(node)) return node.id;
    }
    return null;
}
function pending_fresh(pending) {
    let age = number('pending_max_age_hours', 12, 1, 72) * 3600;
    return pending?.verified_at > 0 && pending.verified_at <= time() && time() - pending.verified_at < age;
}
function current_pending(pending) {
    return pending?.identity_version == PENDING_IDENTITY_VERSION && pending_fresh(pending);
}
function pending_confirmable(pending) {
    let at = pending?.verified_at, now = time();
    return pending?.identity_version == PENDING_IDENTITY_VERSION && type(at) == 'int' && at > 0 && at <= now && now - at <= 300 &&
        type(pending.source_hash) == 'string' && !!match(pending.source_hash, /^[a-f0-9]{64}$/);
}
function snapshot_version(nodes) {
    let signature = {};
    for (let node in nodes) {
        if (node.id in signature) die('state_conflict');
        signature[node.id] = { name: node.name, outbound: node.outbound, ...(node.source_key ? { source_key: node.source_key } : {}) };
    }
    return hash(canonical(signature));
}
function expire_pending() {
    let pending = load(BASE + '/pending.json');
    if (pending?.verified_at) {
        validate_state({ nodes: pending.nodes, selected_id: pending.selected_id });
        if (pending.source_hash != snapshot_version(pending.nodes)) die('state_conflict');
    }
    // Retain only history across expiration, never unverified endpoint eligibility.
    if (pending && !fs.stat(BASE + '/change-series.json')) {
        let started = pending.series_started_at ?? pending.first_seen;
        save(BASE + '/change-series.json', { started_at: started > 0 && started <= time() ? started : time() });
    }
    if (pending && !current_pending(pending)) {
        if (!pending.verified_at && !fs.stat(BASE + '/legacy-pending.json')) save(BASE + '/legacy-pending.json', pending);
        fs.unlink(BASE + '/pending.json');
        status_update({ state: 'pending_expired', pending: false });
        return null;
    }
    return pending;
}
function legacy_primary_key(state, source_order) {
    let previous = keys(state.source_order ?? {});
    return length(previous) == 1 && source_order?.[previous[0]] == 1 ? previous[0] : null;
}
function candidate_snapshot(state, nodes, selected, verified_at, skipped, source_order) {
    let eligible = automatic_candidates(nodes, automatic_exclusions(ctx, state.nodes, nodes));
    let fallback = filter(eligible, n => n.id == cfg('fallback_id', ''))[0]?.id ?? eligible[0]?.id;
    // Candidate planning never switches MAIN or verifies a recovery choice.
    let candidate = plan_resolved(state.nodes, nodes, selected, fallback);
    candidate.identity_version = PENDING_IDENTITY_VERSION;
    candidate.source_hash = snapshot_version(nodes);
    let previous = expire_pending();
    candidate.first_seen = previous?.source_hash == candidate.source_hash ? previous.first_seen : time();
    candidate.version_at = candidate.first_seen;
    let series = load(BASE + '/change-series.json');
    candidate.series_started_at = series?.started_at > 0 && series.started_at <= time() ? series.started_at : time();
    candidate.verified_at = verified_at;
    candidate.before_selected = selected; candidate.skipped = skipped ?? [];
    return candidate;
}
function independent_uci(config) {
    let value = config.get_all('podkop');
    if (value.main) delete value.main.selector_proxy_links;
    if (value.settings) delete value.settings.config_path;
    return canonical(value);
}
// The job directory belongs to the routing lock owner and disappears on exit.
// A lost progress update must never prevent an apply or its rollback.
const SUBSCRIPTION_STAGES = ['download', 'prepare', 'baseline', 'candidate', 'validate', 'apply'];
let subscription_started = null;
function subscription_stage(stage) {
    subscription_started ??= monotime();
    try { save(JOB + '/subscription.json', { stage, started: subscription_started }); }
    catch (e) { /* Optional display state. */ }
}
function subscription_progress() {
    try {
        let job = load(JOB + '/subscription.json'), now = monotime();
        if (index(SUBSCRIPTION_STAGES, job?.stage) >= 0 &&
            index(['int','double'], type(job.started)) >= 0 && job.started >= 0 && job.started <= now)
            return { stage: job.stage, elapsed_seconds: int(now - job.started) };
    } catch (e) { /* A concurrent job may have finished. */ }
    return null;
}
function native_generation(candidate) {
    subscription_stage(candidate ? 'candidate' : 'baseline');
    // Only the staging commands get a forced stop. Never kill a MAIN write.
    // timeout can itself be killed with the process group after the grace period.
    let timed_out = code => code == 124 || monotime() >= min(execution_deadline ?? staging_deadline, staging_deadline);
    let result = run(['/usr/libexec/podkop-tools/generate'], true);
    if (result.code) die(timed_out(result.code) ? 'generation_timeout' : 'generation_failed');
    if (candidate) subscription_stage('validate');
    result = run(['/usr/bin/sing-box', 'check', '-c', JOB + '/generated.json'], true);
    if (result.code) die(timed_out(result.code) ? 'generation_timeout' : 'validation_failed');
    let generated = load(JOB + '/generated.json');
    sections.validate_tags(generated);
    return generated;
}
function independent_snapshot(generated) { return sections.independent_snapshot(generated, filehash); }
function validate_generated_routes(generated, nodes) {
    sections.validate_tags(generated);
    let selectors = filter(generated.outbounds ?? [], o => o.tag == 'main-out');
    if (generated.route?.final != 'direct-out' || length(selectors) != 1 || selectors[0].type != 'selector' ||
        canonical(selectors[0].outbounds) != canonical(map(nodes, (n, i) => sprintf('main-%d-out', i + 1))) ||
        !length(filter(generated.outbounds ?? [], o => o.tag == 'direct-out' && o.type == 'direct'))) die('routing_changed');
}
function stage(candidate) {
    generation_requirements();
    candidate.staged_from = filehash('/etc/config/podkop');
    must(['/bin/cp', '/etc/config/podkop', JOB + '/uci/podkop'], 'staging_failed');
    let staged = cursor(JOB + '/uci', JOB + '/delta', '');
    let independent = independent_uci(staged);
    // Generate the current native UCI first, so valid new independent settings
    // are accepted even before their next native reload.
    staged.set('podkop', 'settings', 'config_path', JOB + '/generated.json'); staged.commit('podkop');
    let baseline = independent_snapshot(native_generation());
    if (!staged.set('podkop', 'main', 'selector_proxy_links', map(candidate.nodes, proxy_uri)) ||
        !staged.set('podkop', 'settings', 'config_path', JOB + '/generated.json') || !staged.commit('podkop')) die('staging_failed');
    let generated = native_generation(true);
    if (independent_uci(staged) != independent) die('routing_changed');
    sections.assert_preserved(baseline, independent_snapshot(generated));
    candidate.independent_snapshot = independent_snapshot(generated);
    validate_generated_routes(generated, candidate.nodes);
    let actual = main_profiles(generated);
    if (length(actual) != length(candidate.nodes)) die('generated_nodes_mismatch');
    for (let i = 0; i < length(actual); i++) {
        let expected = json(sprintf('%J', candidate.nodes[i].outbound)); expected.tag = sprintf('main-%d-out', i + 1);
        if (canonical(normalized_outbound(actual[i])) != canonical(normalized_outbound(expected))) die('generated_nodes_mismatch');
    }
    staged.set('podkop', 'settings', 'config_path', '/etc/sing-box/config.json'); staged.commit('podkop');
    if (filehash('/etc/config/podkop') != candidate.staged_from) die('uci_changed');
}
function save_source_metadata(state, candidate, selected) {
    if (!candidate.sources_changed && canonical(state.source_order ?? {}) == canonical(candidate.source_order ?? {})) return;
    if (actual_selection(state) != selected) die('selection_changed');
    state.nodes = candidate.nodes;
    state.source_order = candidate.source_order;
    save_state(BASE + '/state.json', state);
}
function accept_snapshot(state, nodes, selected, verified_at, skipped, source_order) {
    let candidate = candidate_snapshot(state, nodes, selected, verified_at, skipped, source_order);
    candidate.source_order = source_order;
    if (!candidate.runtime_changed && !candidate.labels_changed) {
        save_source_metadata(state, candidate, selected);
        fs.unlink(BASE + '/pending.json');
        fs.unlink(BASE + '/change-series.json');
        status_update({ state: 'unchanged', pending: false });
        return;
    }
    stage(candidate);
    // Version age changes; the series clock survives revision churn and TTL expiry.
    if (!fs.stat(BASE + '/change-series.json')) save(BASE + '/change-series.json', { started_at: candidate.series_started_at });
    save(BASE + '/pending.json', candidate);
    status_update({ state: 'pending', pending: true, pending_since: candidate.first_seen });
}
function record_uptime(node, at, ok) {
    try { uptime_event(node, at, ok, number('health_minutes', 1, 1, 5) * 60); } catch (e) { }
}
function record_history(id, ok, delay, reason) {
    if (fs.stat(BASE + '/history.json.gz') && !fs.stat(TMP + '/history-ready')) return;
    try { history_record(id, time(), ok, delay, reason); } catch (e) { }
}
const HOLD = TMP + '/hold.json', JOURNAL = TMP + '/journal.json';
function active_hold(selected) {
    try {
        let pin = load(HOLD);
        if (pin) return journal.active_hold(pin, selected, int(monotime()), time());
    } catch (e) { }
    return null;
}
function set_hold(id, hours) {
    if (!match(id ?? '', /^[a-f0-9]{64}$/) || index(['0','1','3','12'], hours) < 0) die('invalid_settings');
    if (fs.stat(BASE + '/transaction.json')) die('recovery_required');
    if (hours == '0') {
        if (fs.stat(HOLD)) {
            if (load(HOLD)?.id != id) die('selection_changed');
            if (!fs.unlink(HOLD)) die('state_write_failed');
        }
        return null;
    }
    require_operation('switch');
    let state = load(BASE + '/state.json');
    if (!state || actual_selection(state) != id) die('selection_changed');
    save(HOLD, { id, deadline: int(monotime()) + int(hours) * 3600 });
    fs.unlink(WATCH);
    return active_hold(id);
}
function read_journal() {
    let data;
    try { data = load(JOURNAL); } catch (e) { }
    if (type(data?.switches) == 'array' && type(data?.changes) == 'array') return data;
    return { switches: [], changes: [] };
}
const OUTAGES = TMP + '/outages.json';
const RECENT_FAILURES = TMP + '/recent-failures.json';
// Keep the one-hour guard independent of the 16-row diagnostic display.
function recent_failures(now) {
    let result = {};
    try {
        let failed = load(RECENT_FAILURES);
        if (type(failed) == 'object') for (let id, at in failed) {
            if (match(id, /^[a-f0-9]{64}$/) && type(at) == 'int' && at <= now && now - at < 3600)
                result[id] = at;
        }
    } catch (e) { }
    return result;
}
function read_outages() {
    try { return journal.outages(load(OUTAGES)); } catch (e) { return []; }
}
function outage_snapshot() {
    // One ordinary router request, with no explicit proxy. A transparent
    // routing rule can still apply. Unobserved steps stay unknown.
    let outer = execution_deadline, deadline = monotime() + 2.8, row = {};
    execution_deadline = min(outer ?? deadline, deadline);
    try {
        let wan = run(['/bin/ubus', '-t', '1', 'call', 'network.interface.wan', 'status']);
        if (!wan.code) row.wan = json(wan.out).up;
    } catch (e) { }
    try {
        let url = health_endpoint(), host = match(url, /^https:\/\/([^:\/]+)(:[0-9]+)?\//)?.[1];
        let response = curl_request(url, null, '/dev/null', 2, 65536), code = response.code, data = response.metrics;
        // A numeric address needs no DNS. A timeout before lookup completion
        // does not establish a resolver failure.
        if (host && !match(host, /^[0-9.]+$/)) {
            if (code == 6) row.dns = false;
            else if (!code || data.remote_ip || +data.time_namelookup > 0) row.dns = true;
        }
        row.http_status = +data.http_code;
        if (code < 124 && index([2,3,4,6,23,27,43,48], code) < 0)
            row.direct = !code && row.http_status == 204;
    } catch (e) { }
    execution_deadline = outer;
    return row;
}
function outage_open(selected, first_failed, checked_at) {
    try {
        let rows = read_outages(), last = rows[0];
        if (last?.id == selected && !last.ended_at && last.at <= checked_at) return;
        try { save(RECENT_FAILURES, {...recent_failures(checked_at), [selected]:checked_at}); } catch (e) { }
        let start = type(first_failed) == 'int' && first_failed > 0 && first_failed <= checked_at ? first_failed : checked_at;
        let row = { id:selected, first_failed:start, at:checked_at, vpn:false, ...outage_snapshot() };
        save(OUTAGES, journal.outages([row, ...rows]));
    } catch (e) { /* Optional diagnostics must never prevent recovery. */ }
}
function outage_close(selected, checked_at, switched) {
    try {
        let rows = read_outages(), last = rows[0];
        if (last?.id != selected || last.ended_at || last.at > checked_at) return;
        last.ended_at = checked_at;
        last.switched = switched;
        save(OUTAGES, rows);
    } catch (e) { }
}
function journal_report() {
    let state = load(BASE + '/state.json', {}), pending = load(BASE + '/pending.json');
    // Podkop can change MAIN between health ticks. Use the same live
    // selector as status before reporting a pause on a pending version.
    let selected = state.selected_id, snapshot = {};
    if (fs.stat(HOLD) && !failure_reason(() => compatible(snapshot)) && snapshot.group) {
        let group = snapshot.group;
        selected = (state.nodes ?? [])[index(group.all, group.now)]?.id ?? selected;
    }
    let hold = active_hold(selected), preview = null;
    let version = null;
    if (!fs.stat(BASE + '/transaction.json')) {
        if (current_pending(pending)) {
            preview = journal.changes(state.nodes ?? [], pending.nodes, hold?.id);
            version = pending.source_hash;
            let preferred = selection_journal().preferred_id ?? state.selected_id;
            if (preview && preferred && !length(filter(pending.nodes, n => n.id == preferred)))
                preview.preferred_removed = index(map(state.nodes, n => n.id), preferred) + 1;
        }
    }
    return journal.public_history({ ok: true, ...read_journal(), outages:read_outages(), hold, preview, preview_version: version });
}
// Only called under the task lock, after the selector or transaction was
// confirmed. Optional history failure must never trigger rollback.
function journal_commit(from, to, reason, nodes, previous, observed) {
    try {
        let at = time(), delta = null, event = null;
        if (from && (from != to || reason == 'profile_update')) outage_close(from, at, from != to);
        if (previous) delta = journal.changes(previous, nodes, active_hold(from)?.id);
        if (from && from != to) {
            // A delayed observation may follow an explicit hold on the new
            // server. A switch made by this job always ends the old hold.
            if (!observed || !active_hold(to)) fs.unlink(HOLD);
            queue_notification('switch');
            event = { at, from, to, reason: delta?.held_removed ? 'held_removed' : reason,
                from_name: filter(previous ?? nodes, n => n.id == from)[0]?.name,
                to_name: filter(nodes, n => n.id == to)[0]?.name };
        }
        if (event || delta) save(JOURNAL, journal.append(read_journal(), event, delta ? {at, ...delta} : null));
    } catch (e) { }
}
function selector_runtime() {
    let address = runtime().experimental?.clash_api?.external_controller ?? '';
    let bind = match(address, /^([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}):([0-9]{1,5})$/);
    if (!bind) return null;
    let bytes = split(bind[1], '.'), listeners = [];
    let ipv4 = sprintf('%02X%02X%02X%02X', int(bytes[3]), int(bytes[2]), int(bytes[1]), int(bytes[0]));
    let ipv6 = (ipv4 == '00000000' ? '000000000000000000000000' : '0000000000000000FFFF0000') + ipv4;
    let port = sprintf(':%04X', int(bind[2]));
    for (let path in ['/proc/net/tcp', '/proc/net/tcp6']) {
        let endpoint = (path == '/proc/net/tcp' ? ipv4 : ipv6) + port;
        for (let line in split(fs.readfile(path) ?? '', '\n')) {
            let fields = split(trim(line), /[[:space:]]+/);
            if (fields[3] == '0A' && fields[1] == endpoint && fields[9] != '0')
                push(listeners, fields[9]);
        }
    }
    // The listener socket is replaced on a sing-box restart, even in the same kernel boot.
    return length(listeners) ? trim(fs.readfile('/proc/sys/kernel/random/boot_id')) + ':' + join(',', sort(listeners)) : null;
}
function timed_selection(meta, settings, now) {
    if (!settings) return { allowed: false, day: null };
    return auto_selection_window(cfg('auto_select_hour', 'anytime', settings), localtime(now), meta.auto_select_day);
}
function select_node(state, id, reason, previous_id, settings, in_transaction, decision) {
    let watch = decision?.watch;
    require_operation('switch');
    let position = index(map(state.nodes, n => n.id), id);
    if (position < 0) die('unknown_node');
    let target = state.nodes[position], exclusions = automatic_exclusions(settings ?? cursor());
    let initial = in_transaction ? (previous_id ?? state.selected_id) : state.selected_id;
    let meta = selection_journal({ preferred_id: decision?.initial_preference ?? initial, selected_id: initial, version: 1 });
    let manual_restore = reason == 'restored_manual' && explicit_manual_selection(meta, id);
    if (reason != 'selected' && reason != 'rolled_back' && id != previous_id &&
        !manual_restore && !automatic_allowed(target, exclusions)) die('selection_changed');
    let from = meta.selected_id;
    if (reason == 'verified_return' && (!watch || id !== watch.row.active_id ||
        !may_return(watch, state, meta, time()) || selector_runtime() != watch.runtime))
        return false;
    let prior_reason = meta.intent?.to == previous_id ? meta.intent?.reason : 'external';
    meta.intent = { from, to: id, reason, profile: hash(canonical(state.nodes[position].outbound)), at: time() };
    if (reason == 'selected' || (reason == 'verified_return' && meta.preferred_id == from) ||
        (reason == 'restored_eligible' &&
        !automatic_allowed(filter(state.nodes, n => n.id == meta.preferred_id)[0], exclusions)))
        meta.intent.replace_preference = true;
    if (reason == 'best_latency' || reason == 'latency') {
        let schedule = timed_selection(meta, committed_settings(), time());
        if (!schedule.allowed) return false;
        // Reserve the night before the API write so an interrupted switch cannot repeat.
        if (schedule.day != null) meta.auto_select_day = schedule.day;
    }
    let instance = reason == 'selected' ? selector_runtime() : null;
    save(BASE + '/selection.json', meta);
    let name = sprintf('main-%d-out', position + 1);
    try {
        api('/proxies/main-out', 'PUT', { name });
        if (api('/proxies/main-out').now != name) die('selection_failed');
    } catch (e) {
        // A failed PUT may still have reached the controller. Never retry
        // the write. Discard a rejected request before a cold default could
        // be mistaken for confirmation, but keep an uncertain outcome.
        if (instance != null && previous_id != id && selector_runtime() == instance) {
            let actual = null;
            try { actual = actual_selection(state); } catch (_) {}
            if (actual == previous_id && selector_runtime() == instance) {
                delete meta.intent;
                save(BASE + '/selection.json', meta);
            }
        }
        die(e.message);
    }
    let switched_at = time();
    state.selected_id = id; save_state(BASE + '/state.json', state);
    meta = selection_event(meta, id, switched_at);
    meta.runtime_instance = selector_runtime();
    if (from != id) record_history(id, null, null, 'switch_' + reason);
    save(BASE + '/selection.json', meta);
    fs.unlink(WATCH);
    if (from != id && (reason == 'best_latency' || reason == 'latency')) begin_watch(state, from, meta, decision?.rates);
    fs.unlink(TMP + '/health.json');
    fs.unlink(TMP + '/health-v2.json');
    fs.unlink(FAST_FAILURES);
    fs.unlink(TMP + '/recovery-v2.json');
    if ((previous_id ?? from) != id || reason == 'profile_update' || reason == 'rolled_back')
        record_uptime(state.nodes[position], switched_at, null);
    status_update({ state: reason, selected_id: id, control: null });
    if (!in_transaction) {
        // A manual switch can beat the next health tick. Record the observed
        // selector before the confirmed manual transition, even on a return.
        if (reason == 'selected' && previous_id && previous_id != from)
            journal_commit(from, previous_id, prior_reason, state.nodes, null, true);
        journal_commit(previous_id ?? from, id, reason, state.nodes);
    }
    return true;
}
function selection_state(state, boot, settings) {
    let instance = selector_runtime(), actual = actual_selection(state), old = selection_journal();
    if (selector_runtime() != instance) die('selection_changed');
    if (old.intent?.profile && old.intent.profile != hash(canonical(filter(state.nodes,n=>n.id==old.intent.to)[0]?.outbound))) delete old.intent;
    // Health may run first. A known listener also distinguishes an external
    // manual choice from a cold default when the restore command runs again.
    let same_runtime = instance != null && instance == old.runtime_instance;
    let selector = filter(runtime().outbounds ?? [], out => out.tag == 'main-out')[0];
    let default_position = index(selector?.outbounds ?? [], selector?.default);
    let native_default = state.nodes[max(default_position, 0)]?.id;
    let exclusions = automatic_exclusions(settings ?? cursor());
    let allowed = allowed_runtime_selection(state.nodes, actual, old, exclusions, same_runtime, native_default);
    if (!allowed) die('no_automatic_server');
    if (allowed != actual) {
        // A saved allowed selection can be restored directly. A new fallback
        // must pass the same checks as a replacement during subscription apply.
        let target = filter(state.nodes, node => node.id == allowed)[0];
        let manual_restore = explicit_manual_selection(old, allowed) && !automatic_allowed(target, exclusions);
        if (!manual_restore && allowed != old.selected_id && allowed != old.preferred_id)
            allowed = healthy_fallback(state.nodes, actual, settings != null ? exclusions : null, state);
        if (!allowed) die('no_automatic_server');
        if (actual_selection(state) != actual || selector_runtime() != instance) die('selection_changed');
        select_node(state, allowed, manual_restore ? 'restored_manual' : 'restored_eligible', actual, settings);
        return load(BASE + '/selection.json', {});
    }
    let current = selection_event(old, actual, time(), !same_runtime);
    current.runtime_instance = instance;
    if (!old.preferred_id) {
        current.origin = boot ? 'boot_adopted_unknown' : 'migrated';
        current.version = 1;
        let fallback = cfg('fallback_id', '');
        if (fallback && !ctx.get('podkop_tools','main','priority_ids')) {
            ctx.set('podkop_tools','main','priority_ids',[fallback]); ctx.commit('podkop_tools');
        }
    }
    if (canonical(current) != canonical(old)) save(BASE + '/selection.json', current);
    if (boot || old.selected_id != actual)
        record_uptime(filter(state.nodes, node => node.id == actual)[0], time(), null);
    // Adopt only a validated runtime choice. Keep the signed snapshot in sync
    // before health revalidates it; legacy migration remains a separate task.
    if (state.schema_version == 2 && state.selected_id != actual) {
        state.selected_id = actual;
        save_state(BASE + '/state.json', state);
    }
    if (old.selected_id != actual) journal_commit(old.selected_id, actual, current.reason, state.nodes, null, true);
    return current;
}
function transaction_owns_main(tx, old) {
    let live = hash(canonical(managed_configuration()));
    if (live == tx.after_managed || live == tx.before_managed || live == tx.rollback_managed) return true;
    // Through 0.3.2 before_managed signed serialized nodes, even if native UCI omitted empty SNI.
    return tx.before_managed == hash(canonical(managed_configuration(old.nodes, legacy_proxy_uri))) &&
        canonical(managed_configuration(null, null, comparable_server_uri)) == canonical(managed_configuration(old.nodes));
}
function rollback() {
    require_operation('rollback');
    let backup = BASE + '/rollback', tx = load(BASE + '/transaction.json');
    // Old releases could write two sections in one transaction. Restoring MAIN
    // alone could confirm an unverified profile in the now-independent section.
    if (tx && (tx.antigravity_before != tx.antigravity_after ||
        (tx.antigravity_rollback != null && tx.antigravity_rollback != tx.antigravity_before)))
        die('legacy_transaction_requires_recovery');
    if (!fs.stat(backup + '/podkop')) die('rollback_unavailable');
    if (run(['/usr/bin/sha256sum', '-c', backup + '/SHA256SUMS']).code) die('rollback_failed');
    let old = load(backup + '/state.json'), current = load(BASE + '/state.json'), before_rollback = null;
    validate_state(old); validate_state(current);
    let preference = old.rollback_preference;
    delete old.rollback_preference;
    // A legacy interrupted transaction lacks a trustworthy post-write ownership record.
    if (tx && (tx.schema_version != 2 || !tx.after_managed || !tx.before_state)) die('recovery_conflict');
    if (tx) {
        if (filehash(backup + '/state.json') != tx.backup_state ||
            !transaction_owns_main(tx, old) ||
            (filehash(BASE + '/state.json') != tx.before_state && filehash(BASE + '/state.json') != tx.after_state &&
             filehash(BASE + '/state.json') != tx.rollback_state && filehash(BASE + '/state.json') != tx.rollback_previous_state)) die('recovery_conflict');
    } else {
        before_rollback = actual_selection(current);
    }
    // Only undo managed servers; retain the latest independent UCI settings.
    let expected = filehash('/etc/config/podkop');
    must(['/bin/cp', '/etc/config/podkop', JOB + '/uci/podkop'], 'staging_failed');
    let staged = cursor(JOB + '/uci', JOB + '/delta', '');
    let independent = independent_uci(staged);
    staged.set('podkop', 'main', 'selector_proxy_links', map(old.nodes, proxy_uri));
    staged.set('podkop', 'settings', 'config_path', JOB + '/generated.json'); staged.commit('podkop');
    must(['/usr/libexec/podkop-tools/generate'], 'generation_failed');
    must(['/usr/bin/sing-box', 'check', '-c', JOB + '/generated.json'], 'validation_failed');
    let rollback_generated = load(JOB + '/generated.json');
    if (independent_uci(staged) != independent) die('routing_changed');
    let rollback_independent = independent_snapshot(rollback_generated);
    validate_generated_routes(rollback_generated, old.nodes);
    let rollback_profiles = main_profiles(rollback_generated);
    if (length(rollback_profiles) != length(old.nodes)) die('generated_nodes_mismatch');
    for (let i = 0; i < length(old.nodes); i++) {
        let expected_node = { ...old.nodes[i].outbound, tag: sprintf('main-%d-out', i + 1) };
        if (canonical(normalized_outbound(rollback_profiles[i])) != canonical(normalized_outbound(expected_node))) die('generated_nodes_mismatch');
    }
    staged.set('podkop', 'settings', 'config_path', '/etc/sing-box/config.json'); staged.commit('podkop');
    if (tx) {
        tx.rollback_managed = hash(canonical(managed_configuration(old.nodes)));
        save(BASE + '/transaction.json', tx);
    }
    write_main(JOB + '/uci/podkop', expected);
    runtime_cache = null;
    must(['/usr/bin/timeout', '-s', 'TERM', '120', '/etc/init.d/podkop', 'reload'], 'rollback_failed');
    for (let i = 0; i < 30; i++) {
        try {
            old.podkop_hash = filehash('/etc/config/podkop');
            if (tx) {
                tx.rollback_previous_state = filehash(BASE + '/state.json');
                seal_state(old); tx.rollback_state = hash(sprintf('%J', old));
                save(BASE + '/transaction.json', tx);
            }
            select_node(old, old.selected_id, 'rolled_back', null, null, true);
            if (actual_selection(old) != old.selected_id ||
                run(['/usr/bin/dig', '+short', '+time=3', '+tries=1', '@127.0.0.42', 'openwrt.org', 'A']).out == '') die('rollback_failed');
            sections.assert_preserved(rollback_independent, independent_snapshot(runtime()));
            let selection = selection_journal();
            if (preference && selection.origin == 'applied' && selection.preferred_id == preference.replacement) {
                selection.preferred_id = preference.id;
                selection.origin = preference.origin;
                save(BASE + '/selection.json', selection);
            }
            if (!tx) journal_commit(before_rollback, old.selected_id, 'rolled_back', old.nodes, current.nodes);
            return;
        } catch (e) { run(['/bin/sleep', '2']); }
    }
    die('rollback_failed');
}
function apply_candidate(candidate, urgent, selection_reason, confirmed, planned_exclusions) {
    // Rollback must be able to validate the installed snapshot even if reload fails.
    if (length(candidate.nodes) > 128) die('subscription_server_limit');
    validate_state({ nodes: candidate.nodes, selected_id: candidate.selected_id });
    require_operation('apply');
    let accepted_from = filehash(BASE + '/state.json');
    let state = state_seed(), selected = actual_selection(state);
    if (selected != candidate.before_selected) die('selection_changed');
    planned_exclusions ??= automatic_exclusions(ctx);
    stage(candidate);
    subscription_stage('apply');
    if (filehash('/etc/config/podkop') != candidate.staged_from) die('uci_changed');
    if (actual_selection(state) != selected) die('state_conflict');
    let chosen = filter(candidate.nodes, n => n.id == candidate.selected_id)[0];
    if (!chosen || !health(chosen)) die('selected_endpoint_unreachable');
    if (actual_selection(state) != selected) die('selection_changed');
    if (filehash(BASE + '/state.json') != accepted_from) die('state_conflict');
    let config = cursor(), exclusions = automatic_exclusions(config, state.nodes, candidate.nodes);
    // A newly excluded old ID might already be absent from the staged list.
    if (canonical(automatic_exclusions(config)) != canonical(planned_exclusions)) die('uci_changed');
    let previous_nodes = state.nodes, current_profile = filter(state.nodes, n => n.id == selected)[0];
    if (!automatic_allowed(chosen, exclusions) &&
        (urgent || candidate.selected_id != selected || automatic_allowed(current_profile, automatic_exclusions(config))))
        die('automatic_target_excluded');
    if (confirmed && !pending_confirmable(confirmed)) die('pending_expired');
    must(['/bin/mkdir', '-p', BASE + '/rollback'], 'backup_failed');
    for (let file in ['podkop', 'dhcp', 'sing-box']) must(['/bin/cp', '/etc/config/' + file, BASE + '/rollback/' + file], 'backup_failed');
    let original = selection_journal({ preferred_id: state.selected_id });
    let replace_preference = original.preferred_id && length(filter(previous_nodes, n => n.id == original.preferred_id)) &&
        !length(filter(candidate.nodes, n => n.id == original.preferred_id));
    if (replace_preference)
        state.rollback_preference = { id:original.preferred_id, origin:original.origin, replacement:candidate.selected_id };
    state.selected_id = selected; save_state(BASE + '/rollback/state.json', state);
    let checksums = '';
    for (let file in ['podkop', 'dhcp', 'sing-box', 'state.json']) checksums += filehash(BASE + '/rollback/' + file) + '  ' + BASE + '/rollback/' + file + '\n';
    fs.writefile(BASE + '/rollback/SHA256SUMS', checksums); fs.chmod(BASE + '/rollback/SHA256SUMS', 0600);
    // A durable marker makes the next boot/task restore an interrupted apply.
    let transaction = { schema_version: 2, started: time(), before_state: filehash(BASE + '/state.json'), before_managed: hash(canonical(managed_configuration())), after_managed: hash(canonical(managed_configuration(candidate.nodes))), before_main: candidate.staged_from, after_main: filehash(JOB + '/uci/podkop') };
    // Backup state must be the exact pre-write accepted snapshot.
    transaction.backup_state = filehash(BASE + '/rollback/state.json');
    save(BASE + '/transaction.json', transaction);
    try {
        write_main(JOB + '/uci/podkop', candidate.staged_from);
        // Label-only changes are still explicit/deferred apply, but need no reload.
        if (candidate.runtime_changed) {
            runtime_cache = null;
            must(['/usr/bin/timeout', '-s', 'TERM', '120', '/etc/init.d/podkop', 'reload'], 'apply_failed');
        }
        let success = false;
        for (let i = 0; i < 30; i++) {
            try {
                let group = api('/proxies/main-out');
                if (length(group.all) == length(candidate.nodes) && proxy_signature(runtime()) == proxy_signature(load(JOB + '/generated.json'))) { success = true; break; }
            } catch (e) { }
            run(['/bin/sleep', '2']);
        }
        if (!success) die('apply_failed');
        state = { nodes: candidate.nodes, selected_id: candidate.selected_id, podkop_hash: filehash('/etc/config/podkop'),
            source_order: candidate.source_order ?? state.source_order, last_apply: time(),
            last_urgent: urgent ? time() : state.last_urgent, last_recovery: urgent ? time() : state.last_recovery };
        seal_state(state);
        transaction.after_state = hash(sprintf('%J', state)); save(BASE + '/transaction.json', transaction);
        save(BASE + '/state.json', state);
        let reason = selection_reason ?? (urgent ? 'recovered' : 'applied');
        // The live selector may have moved since seed, before the first journal entry.
        select_node(state, candidate.selected_id, reason, selected, null, true, { initial_preference: original.preferred_id });
        let live = runtime(), generated = load(JOB + '/generated.json');
        if (proxy_signature(live) != proxy_signature(generated)) die('apply_failed');
        actual_selection(state);
        sections.assert_preserved(candidate.independent_snapshot, independent_snapshot(live));
        // Actual DNS service check; does not treat site HTTP200 as application success.
        if (run(['/usr/bin/dig', '+short', '+time=3', '+tries=1', '@127.0.0.42', 'openwrt.org', 'A']).out == '') die('dns_failed');
        if (!health(chosen)) die('selected_endpoint_unreachable');
        let verified_at = time();
        if (filehash(BASE + '/state.json') != transaction.after_state || actual_selection(state) != candidate.selected_id) die('state_conflict');
        // A missing preference must not attach to an unrelated namesake.
        // Wait for the live selector, DNS and endpoint checks before replacing it.
        if (replace_preference) {
            let selection = selection_journal();
            selection.preferred_id = candidate.selected_id;
            selection.origin = 'applied';
            save(BASE + '/selection.json', selection);
        }
        fs.unlink(BASE + '/pending.json'); fs.unlink(BASE + '/transaction.json');
        if (!urgent) fs.unlink(BASE + '/change-series.json');
        record_uptime(chosen, verified_at, true);
        status_update({ state: urgent ? 'recovered' : 'applied', last_apply: time(), pending: false });
        journal_commit(selected, candidate.selected_id, reason, state.nodes, previous_nodes);
    } catch (e) {
        if (index(['uci_changed', 'uci_busy'], e.message) >= 0 && filehash('/etc/config/podkop') != transaction.after_main) { fs.unlink(BASE + '/transaction.json'); die(e.message); }
        rollback(); fs.unlink(BASE + '/transaction.json'); die('apply_rolled_back');
    }
}
function subscription_limit(code) {
    return code == 'subscription_server_limit' || code == 'subscription_input_limit' || code == 'body_too_large';
}
// Keep diagnostics outside accepted state and signed snapshots. Poll only the
// compact summary. A revision ties on-demand details to the same download.
function clear_import_report() {
    fs.unlink(TMP + '/import-summary.json');
    fs.unlink(TMP + '/import-details.json');
}
function save_import_report(reports, at, blocked) {
    try {
        let revision = hash(sprintf('%J', reports));
        let sources = map(reports, r => ({ format:r.format, profiles:r.profiles, total:r.total,
            accepted:r.accepted, without_fragment:r.without_fragment, reasons:r.reasons }));
        save(TMP + '/import-details.json', { revision, records:map(reports, r => r.rejected) });
        save(TMP + '/import-summary.json', { revision, at, blocked, sources });
    } catch (e) {
        // A missing report must never prevent recovery or replace MAIN.
        clear_import_report();
    }
}
function import_summary() {
    let data = load(TMP + '/import-summary.json');
    if (!data || !match(data.revision ?? '', /^[a-f0-9]{64}$/) || type(data.at) != 'int' ||
        type(data.blocked) != 'bool' || type(data.sources) != 'array' || !length(data.sources) ||
        length(data.sources) > 8) return null;
    let sources = [];
    for (let r in data.sources) {
        if (index(['json','base64','uri'],r.format) < 0 || type(r.reasons) != 'object' ||
            type(r.profiles) != 'int' || r.profiles < 1 || r.profiles > 256 || type(r.accepted) != 'int' ||
            r.accepted < 0 || r.accepted > 128 || type(r.total) != 'int' || r.total <= 0) return null;
        let total = r.accepted;
        for (let reason, n in r.reasons) {
            if (index(import_reasons,reason) < 0 || type(n) != 'int' || n < 1) return null;
            total += n;
        }
        if (total != r.total) return null;
        let without_fragment = r.without_fragment ?? 0;
        if (type(without_fragment) != 'int' || without_fragment < 0 || without_fragment > r.accepted) return null;
        push(sources, { format:r.format, profiles:r.profiles, total, accepted:r.accepted, without_fragment, reasons:r.reasons });
    }
    return { revision:data.revision, at:data.at, blocked:data.blocked, sources };
}
function import_details(source) {
    if (!match(source ?? '', /^[1-8]$/)) die('invalid_source');
    let data = load(TMP + '/import-details.json'), rows = data?.records?.[int(source)-1];
    if (!match(data?.revision ?? '', /^[a-f0-9]{64}$/) || type(rows) != 'array' || length(rows)>256)
        die('report_unavailable');
    let rejected = [];
    for (let row in rows) {
        if (type(row.record) != 'int' || row.record < 1 || row.record > 256 ||
            (row.outbound != null && (type(row.outbound) != 'int' || row.outbound < 1)) ||
            index(import_protocols,row.protocol) < 0 || index(import_reasons,row.reason) < 0) die('invalid_report');
        push(rejected, { record:row.record, outbound:row.outbound, protocol:row.protocol, reason:row.reason });
    }
    return { ok:true, revision:data.revision, source:int(source), rejected };
}
// Admission is conservative. Some OpenWrt builds ship a Podkop generator
// that understands hy2 and a sing-box without QUIC. Keep the existing feeds
// usable there. stage() still verifies exact native output before any apply.
let native_hy2;
function native_hy2_available() {
    if (native_hy2 != null) return native_hy2;
    native_hy2 = false;
    try {
        let version = run(['/usr/bin/sing-box', 'version']);
        if (version.code || !match(version.out, /(^|[ ,])with_quic([,[:space:]]|$)/)) return false;
        let facade = fs.readfile('/usr/lib/podkop/sing_box_config_facade.sh', 131072) ?? '';
        let manager = fs.readfile('/usr/lib/podkop/sing_box_config_manager.sh', 131072) ?? '';
        native_hy2 = index(facade, 'hysteria2') >= 0 && index(facade, 'sing_box_cm_add_hysteria2_outbound') >= 0 &&
            index(manager, 'sing_box_cm_add_hysteria2_outbound()') >= 0;
    } catch (e) { /* Optional protocol, preserve VLESS when unavailable. */ }
    return native_hy2;
}
function download_source(url, paths, started, previous_names) {
    let parsed = null, used = null;
    for (let path in paths) {
        if (monotime() - started >= 40 || (execution_deadline != null && execution_deadline - monotime() < 2)) break;
        let response;
        try {
            response = path.id == 'system' ? curl_request(url, null, JOB + '/response', 8, 2097152) :
                get_through(path.outbound, url, JOB + '/response', 8, 2097152);
        } catch (e) { stop_probe(); continue; }
        // curl enforces --max-filesize before the parser sees the body.
        // Keep trying other routes for non-200 responses from intermediaries.
        if (+response.metrics.http_code != 200) continue;
        if (response.code == 63) {
            fs.unlink(JOB + '/response');
            die('body_too_large');
        }
        if (response.code) continue;
        try {
            let result = parse_provider(fs.readfile(JOB + '/response', 2097153) ?? '', true, previous_names, native_hy2_available());
            if (!result.report.total) continue;
            parsed = result;
            used = path.id;
            // Retry malformed replies, not a valid list of unsupported protocols.
            // Other subscriptions share the same 40-second download budget.
            let reasons = result.report.reasons;
            if (length(result.nodes) || !(reasons.invalid_vless_uri || reasons.invalid_peer ||
                reasons.invalid_display_name || reasons.missing_reality_key)) break;
        }
        catch (e) {
            // A valid but oversized source must not trigger the same download
            // through every saved server. Keep transport fallbacks for bad replies.
            if (subscription_limit(e.message)) {
                fs.unlink(JOB + '/response');
                die(e.message);
            }
        }
    }
    fs.unlink(JOB + '/response');
    if (!parsed) die('subscription_unavailable_or_invalid');
    return { parsed, used };
}
function download_subscription(accepted) {
    subscription_stage('download');
    clear_import_report();
    let urls = subscription_urls(ctx);
    validate_sources(urls);
    let saved = accepted ?? load(BASE + '/state.json', {});
    // Bootstrap optional fallback profiles from a working MAIN on first use.
    // Failure to inspect MAIN must never prohibit a direct/system download.
    if (!accepted && !length(saved.nodes ?? [])) { try { saved = state_seed(); } catch (e) {} }
    let selected = saved.selected_id;
    let paths = [{ id: 'direct', outbound: { type: 'direct' } }];
    // Saved profiles are optional transport fallbacks, not fetch prerequisites.
    let alternatives = saved.nodes ?? [], last_path = load(TMP + '/fetch-path.json', ''), preferred = cfg('fallback_id', '');
    for (let wanted in [last_path, preferred]) {
        let node = filter(alternatives, n => n.id == wanted)[0];
        if (node && !length(filter(paths, n => n.id == wanted))) push(paths, node);
    }
    for (let n in alternatives) if (n.id != selected && !length(filter(paths, p => p.id == n.id))) push(paths, n);
    let active = filter(alternatives, n => n.id == selected)[0];
    if (active && !length(filter(paths, p => p.id == active.id))) push(paths, active);
    // Retain marked, bootstrap-resolved DIRECT first; ordinary curl is a last
    // fallback when no isolated sing-box transport is usable. It may follow
    // system DNS/routing, so report it separately rather than claiming DIRECT.
    push(paths, { id: 'system' });
    let started = monotime(), downloads = [], used = 'direct', source_order = {};
    let scoped = length(urls) > 1 || length(filter(alternatives, n => n.source_key));
    let previous_sources = saved.source_order ?? {}, has_known_source = length(keys(previous_sources)) > 0;
    try {
        for (let i, url in urls) {
            let key = hash(url);
            source_order[key] = i + 1;
            let legacy = legacy_primary_key(saved, source_order);
            let previous_names = map(filter(alternatives, n => n.outbound?.type == 'vless' &&
                (n.source_key == key || (!n.source_key && legacy == key))), n => n.name);
            let response = download_source(url, paths, started, previous_names);
            if (scoped || (has_known_source && !(key in previous_sources))) {
                for (let node in response.parsed.nodes) node.source_key = key;
            }
            push(downloads, response.parsed);
            // Prefer reporting a saved server whenever one was needed for any URL.
            if (response.used != 'direct' && (used == 'direct' || used == 'system')) used = response.used;
        }
        let merged = merge_subscriptions(downloads), verified_at = time();
        // A mirror with only cross-source duplicates is legitimate. A source
        // with no compatible connections must not erase previously working nodes.
        let blocked = length(filter(downloads, d => !length(d.nodes))) > 0;
        save_import_report(merged.reports, verified_at, blocked);
        if (blocked) {
            fs.unlink(BASE + '/pending.json');
            die('subscription_incompatible');
        }
        return { nodes:merged.nodes, skipped:merged.skipped, verified_at, used, source_order };
    } catch (e) {
        // A newer oversized response invalidates any earlier confirmation,
        // even for a single source. Keep transport outages distinct.
        if (length(urls) > 1 || subscription_limit(e.message)) fs.unlink(BASE + '/pending.json');
        die(e.message);
    }
}
function fetch() {
    require_operation('fetch');
    expire_pending();
    let downloaded = download_subscription(), verified_at = downloaded.verified_at, used = downloaded.used;
    subscription_stage('prepare');
    let incoming = downloaded.nodes, stage_error = null;
    // A successful download survives an unavailable Selector/native generator.
    // This private snapshot is never an approved pending transaction.
    save(BASE + '/download.json', { nodes: incoming, verified_at, skipped: downloaded.skipped, source_order: downloaded.source_order });
    // Finish staging inside the 300 s task watchdog even after a 40 s fetch.
    // Preserve the shorter limit supplied by health or emergency recovery.
    let outer = execution_deadline;
    execution_deadline ??= monotime() + 180;
    try {
        if (fs.stat(BASE + '/transaction.json')) die('recovery_required');
        let state = state_seed(), selected = actual_selection(state);
        incoming = reconcile(state.nodes, downloaded.nodes, hash, legacy_primary_key(state, downloaded.source_order), automatic_exclusions(ctx).ids);
        accept_snapshot(state, incoming, selected, verified_at, downloaded.skipped, downloaded.source_order);
    } catch (e) {
        let expired = e.message == 'budget_exhausted' || monotime() >= execution_deadline;
        let safe = ['generation_timeout', 'recovery_required', 'unsupported_main', 'unsupported_runtime', 'api_unavailable', 'runtime_unavailable', 'state_conflict',
            'generator_unavailable', 'dependency_missing', 'sing_box_unavailable', 'validation_failed', 'generation_failed', 'fallback_not_verified',
            'generated_nodes_mismatch', 'routing_changed', 'uci_changed', 'unrepresentable_stock_uri', 'ambiguous_exclusion'];
        stage_error = expired ? 'generation_timeout' : index(safe, e.message) >= 0 ? e.message : 'operation_failed';
        // Never allow an older staged candidate to masquerade as this download.
        fs.unlink(BASE + '/pending.json');
        status_update({ state: 'downloaded', pending: false });
    }
    execution_deadline = outer;
    if (stage_error) queue_notification('subscription');
    else {
        let prior = load(TMP + '/status.json', {});
        if (prior.fetch_stage_error && prior.last_apply_error == prior.fetch_stage_error)
            status_update({ last_apply_error: null, apply_blocked_reason: null });
    }
    save(TMP + '/fetch-path.json', used);
    status_update({ last_success: verified_at, downloaded_count: length(downloaded.nodes), skipped: length(downloaded.skipped),
        fetch_path: used == 'system' ? 'system' : used == 'direct' ? 'direct' : 'saved_server', error: null, fetch_error: null, fetch_stage_error: stage_error });
    return { nodes: incoming, verified_at, skipped: downloaded.skipped };
}
function apply_pending_candidate(state, pending, confirmed) {
    let selected = actual_selection(state), present = filter(pending.nodes, n => n.id == selected)[0], fallback = null;
    if (!present) fallback = healthy_fallback(pending.nodes, selected, automatic_exclusions(ctx, state.nodes, pending.nodes), state);
    let candidate = plan(state.nodes, pending.nodes, selected, hash, fallback, legacy_primary_key(state, pending.source_order), automatic_exclusions(ctx).ids);
    candidate.before_selected = selected;
    candidate.source_order = pending.source_order;
    if (confirmed && snapshot_version(candidate.nodes) != confirmed.source_hash) die('pending_changed');
    apply_candidate(candidate, false, null, confirmed);
}
function apply_pending(manual, approved_version) {
    let pending = expire_pending();
    let series = load(BASE + '/change-series.json');
    if (!pending && (!series || manual)) { status_update({ state: 'no_pending', apply_blocked_reason: null }); return; }
    if (manual && approved_version != pending.source_hash) die('pending_changed');
    let state = state_seed();
    let delay, limit;
    if (!manual) {
        if (cfg('apply_policy', 'manual') != 'window') { status_update({ apply_blocked_reason: 'manual_policy' }); return; }
        delay = number('defer_hours', 6, 1, 168) * 3600;
        limit = number('max_defer_hours', 24, 1, 168) * 3600;
        if (limit < delay) die('invalid_settings');
        let reason = localtime(time()).hour != number('apply_hour', 3, 0, 23) ? 'outside_window' :
            time() - state.last_apply < 86400 ? 'daily_cooldown' : null;
        let gate = deferred_gate(pending, series, time(), delay, limit);
        if (reason || !gate.ready) { status_update({ apply_blocked_reason: reason ?? gate.trigger }); return; }
    }
    // No apply from an old download, even if its TTL has not yet elapsed.
    let version = pending?.source_hash;
    status_update({ last_apply_attempt: time(), last_apply_error: null, apply_blocked_reason: null });
    fetch();
    let stage_error = load(TMP + '/status.json', {}).fetch_stage_error;
    if (stage_error) die(stage_error);
    pending = expire_pending();
    if (!pending) { status_update({ apply_blocked_reason: null }); return; }
    if (manual && pending.source_hash != version) die('pending_changed');
    let gate = manual ? null : deferred_gate(pending, load(BASE + '/change-series.json'), time(), delay, limit);
    if (!manual && !gate.ready) {
        status_update({ state: 'pending_revision_changed', apply_blocked_reason: gate.trigger }); return;
    }
    if (!pending_fresh(pending)) die('pending_expired');
    status_update({ apply_blocked_reason: null, apply_trigger: manual ? 'manual' : gate.trigger });
    apply_pending_candidate(state, pending);
}
function apply_prepared(approved_version) {
    subscription_stage('prepare');
    status_update({ last_apply_attempt: time(), last_apply_error: null, apply_blocked_reason: null });
    let pending = load(BASE + '/pending.json');
    if (!match(approved_version ?? '', /^[a-f0-9]{64}$/) || pending?.source_hash != approved_version) die('pending_changed');
    if (!pending_confirmable(pending)) die('pending_expired');
    validate_state({ nodes: pending.nodes, selected_id: pending.selected_id });
    if (snapshot_version(pending.nodes) != approved_version) die('state_conflict');
    status_update({ apply_trigger: 'manual_prepared' });
    apply_pending_candidate(state_seed(), pending, pending);
}
function apply_verified(approved_version) {
    if (!match(approved_version ?? '', /^[a-f0-9]{64}$/)) die('invalid_settings');
    let state = load(BASE + '/state.json');
    if (!state) die('state_conflict');
    let selected = actual_selection(state);
    let verification_deadline = monotime() + 110;
    status_update({ last_apply_attempt: time(), last_apply_error: null, apply_blocked_reason: null });
    // Keep the freshly fetched snapshot local to this job until it passes all probes.
    let downloaded = download_subscription(state), legacy_key = legacy_primary_key(state, downloaded.source_order);
    let nodes = reconcile(state.nodes, downloaded.nodes, hash, legacy_key);
    if (snapshot_version(nodes) != approved_version) die('pending_changed');
    let accepted_ids = sort(map(state.nodes, n => n.id));
    if (canonical(accepted_ids) != canonical(sort(map(nodes, n => n.id)))) die('pending_changed');

    let memory = match(fs.readfile('/proc/meminfo'), /MemAvailable:[[:space:]]+([0-9]+)/);
    if (!memory || +memory[1] < 32768) die('router_busy');
    let endpoint = cfg('health_url', 'https://www.gstatic.com/generate_204');
    let probe_error = null;
    subscription_stage('prepare');
    execution_deadline = verification_deadline;
    try {
        start_probe_set(map(nodes, n => n.outbound));
        for (let i = 0; i < length(nodes); i++) {
            let response = curl_request(endpoint, 'http://127.0.0.1:' + (16902 + i), '/dev/null', 5, 65536);
            if (response.code || +response.metrics.http_code != 204) die('candidate_endpoint_unreachable');
        }
    } catch (e) { probe_error = e.message; }
    execution_deadline = null;
    stop_probe();
    if (probe_error) die(probe_error);
    if (!pending_fresh(downloaded)) die('pending_expired');

    let candidate = plan(state.nodes, nodes, selected, hash, null, legacy_key);
    candidate.source_order = downloaded.source_order;
    if (!candidate.runtime_changed && !candidate.labels_changed) {
        save_source_metadata(state, candidate, selected);
        return;
    }
    candidate.before_selected = selected;
    status_update({ apply_trigger: 'manual_verified' });
    apply_candidate(candidate, false);
}
function fast_recovery_enabled(settings) {
    return settings?.get('podkop_tools','main','enabled') == '1' &&
        cfg('priority_recovery','1',settings) == '1' && cfg('fast_recovery','0',settings) == '1';
}
function planned_rules(settings) {
    return {
        fast_recovery: fast_recovery_enabled(settings),
        stability_enabled: settings?.get('podkop_tools', 'main', 'stability_enabled') == '1',
        quarantine_enabled: settings?.get('podkop_tools', 'main', 'quarantine_enabled') == '1'
    };
}
function policy_config(settings) {
    return { failure_seconds: number('failure_seconds',120,1,86400), failure_count: number('failure_count',3,1,100),
        ...planned_rules(settings ?? committed_settings()),
        best_latency: best_latency_enabled(settings),
        latency_threshold_ms: number('latency_threshold_ms',1000,1,60000), latency_duration_seconds: number('latency_duration_seconds',300,1,86400),
        improvement_percent: number('improvement_percent',20,0,100), improvement_ms: number('improvement_ms',50,0,60000),
        cooldown_seconds: number('cooldown_seconds',600,0,86400) };
}
function delay_probe(state,node) {
    let position=index(map(state.nodes,n=>n.id),node.id);
    if(position<0) return null;
    let milliseconds=int(budget(number('probe_timeout_seconds',5,1,5),1)*1000);
    if(milliseconds<100) return null;
    try {
        let result=api('/proxies/main-'+(position+1)+'-out/delay?timeout='+milliseconds+'&url='+encode(health_endpoint()),null,null,true);
        if(result.failed) return {ok:false,delay:null};
        if(type(result.delay)!='int' && type(result.delay)!='double')return null;
        return {ok:true,delay:result.delay};
    } catch(e) { return null; }
}
// A read-only poll cannot use hash(), which writes into the active job directory.
// Track UCI replacements and the same eligible profiles without storing URLs.
function planning_context(state, eligible) {
    let st = fs.stat(SETTINGS);
    return canonical([st?.inode, st?.size, st?.mtime, st?.ctime, state.managed_hash, map(eligible, n => n.id)]);
}
// The file lives in RAM and contains only server IDs and failure times.
// Invalidate it on a profile/config change, but retain it across selector switches.
const QUARANTINE = TMP + '/quarantine.json';
function quarantine_records(state) {
    try {
        let saved = load(QUARANTINE);
        if (type(saved?.records) == 'object' && saved.context == planning_context(state, []))
            return saved.records;
    } catch (e) { /* A damaged optional cache must not break recovery. */ }
    return {};
}
function record_quarantine(state, id, now, ok) {
    try {
        let records = quarantine_records(state), previous = records[id];
        if (!previous && ok) return;
        let next = quarantine_step(previous, now, ok);
        if (next) records[id] = next;
        else delete records[id];
        save(QUARANTINE, {context:planning_context(state, []), records});
    } catch (e) { /* Health and emergency recovery have priority. */ }
}
function quarantine_deadlines(state, enabled, now) {
    let blocked = {};
    if (enabled) {
        let records = quarantine_records(state);
        for (let node in state.nodes) {
            let item = quarantine_step(records[node.id], now, null);
            if (item?.until) blocked[node.id] = item.until;
        }
    }
    return blocked;
}
// The server ID survives subscription rotations. A recently failed server
// must not win a scheduled choice just because the profile list changed.
function return_deadlines(state, config, now) {
    let blocked = quarantine_deadlines(state, config.quarantine_enabled, now);
    if (config.stability_enabled || config.quarantine_enabled || config.fast_recovery) {
        for (let id, at in recent_failures(now))
            if (id != state.selected_id) blocked[id] = max(blocked[id] ?? 0, at + 3600);
    }
    return blocked;
}
// Never remove the current server from the comparison baseline.
function planned_candidates(state, active, eligible, config, now) {
    let blocked = return_deadlines(state, config, now);
    return filter(eligible, n => n.id == active || !blocked[n.id]);
}
function weekly_penalties(state, config, now, health_state) {
    if (!config.stability_enabled) return {};
    try {
        // Only latency mode can compare every minute. Reuse its last aggregate for 15 minutes.
        let cache = health_state?.weekly;
        if (cache && recent_sample(cache.at, now, 899) && cache.list == state.managed_hash &&
            type(cache.penalties) == 'object') return cache.penalties;
        let penalties = stability_penalties(history_week(map(state.nodes, n => n.id), now));
        if (health_state) health_state.weekly = {at:now, list:state.managed_hash, penalties};
        return penalties;
    } catch (e) { return {}; }
}
function observed(state,node,now,records,config,preferred) {
    let profile=canonical(node.outbound), key=hash(profile), sample=delay_probe(state,node);
    if(!sample){delete records[node.id];return null;}
    let old=records[node.id], gap=node.id==preferred && state.selected_id!=preferred?330:90;
    if(old && (now<old.at || now-old.at>gap))old=null;
    // Preferred is sampled every five minutes; use an explicit sparse success window.
    let observation=observe(old,key,now,sample.ok,sample.delay,config);
    if(config.best_latency) {
        observation.profile_signature=profile;
        observation.endpoint=health_endpoint();
    }
    if(node.id==preferred && state.selected_id!=preferred && sample.ok) {
        observation.successes=old?.ok && old.key==key?(old.successes ?? 0)+1:1;
        observation.success_since=old?.ok && old.key==key?old.success_since:now;
    }
    records[node.id]=observation;
    if (!old || observation.at != old.at) {
        record_history(node.id, sample.ok, sample.delay, null);
        if (config.quarantine_enabled) record_quarantine(state, node.id, now, sample.ok);
    }
    return observation;
}
function activate_verified(state,selected,chosen,reason,pending,settings,decision) {
    let config = settings ?? cursor();
    let exclusions = automatic_exclusions(config, state.nodes, expire_pending()?.nodes);
    if (!automatic_allowed(chosen, exclusions)) die('selection_changed');
    if(actual_selection(state)!=selected)die('selection_changed');
    let meta=selection_state(state, false, settings);
    if(meta.selected_id!=selected)die('selection_changed');
    // The short search deadline must never kill a started durable transaction.
    execution_deadline=null;
    let applied=filter(state.nodes,n=>n.id==chosen.id && canonical(n.outbound)==canonical(chosen.outbound))[0];
    if (applied) {
        if (!select_node(state, chosen.id, reason, selected, settings, false, decision)) return;
        record_uptime(chosen, time(), true);
    }
    else {
        if (reason == 'verified_return') die('selection_changed');
        // A manual exclusion may have been saved after the last download.
        let planned = automatic_exclusions(config);
        if (pending && length(planned.ids))
            reconcile(state.nodes, pending.nodes, hash, legacy_primary_key(state, pending.source_order),
                planned.ids);
        let nodes=map(state.nodes,n=>n.id==chosen.id?chosen:n);
        if (!length(filter(nodes, n => n.id == chosen.id))) {
            if (length(nodes) >= 128) die('subscription_server_limit');
            push(nodes, chosen);
        }
        let candidate=plan_resolved(state.nodes,nodes,selected,chosen.id);
        candidate.source_order=pending?.source_order;
        candidate.before_selected=selected;candidate.selected_id=chosen.id;
        let position=index(map(state.nodes,n=>n.id),selected), target=index(map(candidate.nodes,n=>n.id),chosen.id);
        if(position<0 || target<0)die('state_conflict');
        let temp=candidate.nodes[position];candidate.nodes[position]=candidate.nodes[target];candidate.nodes[target]=temp;
        candidate.selected_tag=sprintf('main-%d-out',position+1);
        status_update({state:'recovery_apply',recovery_stage:'apply'});
        apply_candidate(candidate,true,chosen.id==selected?'profile_update':reason,null,planned);
    }
    fs.unlink(TMP+'/recovery-v2.json');
}
function strict_measure(node, seconds, endpoint) {
    let outer=execution_deadline, result=null;
    execution_deadline=outer==null?monotime()+seconds:min(outer,monotime()+seconds);
    try {
        let response=get_through(node.outbound,endpoint ?? health_endpoint(),'/dev/null',seconds,65536);
        let ok=response.code==0 && +response.metrics.http_code==204;
        let delay=int(+response.metrics.time_total*1000);
        // Only the chooser needs to distinguish a missing measurement from
        // an actual negative result. Keep the existing recovery contract.
        if (endpoint != null && (response.code >= 124 || index([2,3,4,23,27,43,48], response.code) >= 0 ||
            (ok && !(+response.metrics.time_total > 0)))) result={ok:null,delay:null};
        else result={ok,delay};
    } catch(e) { stop_probe();result={ok:null,delay:null}; }
    execution_deadline=outer;return result;
}
function strict_probe(node, seconds) { return strict_measure(node,seconds).ok; }
function available_memory_kib() {
    let memory = match(fs.readfile('/proc/meminfo') ?? '', /MemAvailable:[[:space:]]+([0-9]+)/);
    return memory ? +memory[1] : 0;
}
function speed_probe_ready() {
    let loadavg = +split(fs.readfile('/proc/loadavg'), ' ')[0];
    return available_memory_kib() >= 32768 && loadavg <= 4;
}
// Re-evaluate after sing-box starts and between groups. Below the admission
// threshold, drain an already accepted light queue one request at a time.
function light_probe_slots(kib, remaining) {
    return min(remaining, kib >= 65536 ? 8 : kib >= 40960 ? 4 : kib >= 32768 ? 2 : 1);
}
function speed_endpoint(cap) {
    return replace(cfg('speed_url', 'https://speed.cloudflare.com/__down?bytes={bytes}'), '{bytes}', '' + cap);
}
function measure_speed(node, endpoint, seconds, cap) {
    try {
        let response = get_through(node.outbound, endpoint, '/dev/null', seconds, cap);
        return sample(response.metrics, response.code, cap, 262144, SPEED_MIN_SECONDS);
    } catch (e) { stop_probe(); return { error: 'speed_failed' }; }
}
function auto_speed_issue(reason, detail) {
    try {
        status_update({ auto_speed: reason == null ? null : { reason, detail, at: time() } });
    } catch (e) {
        // Optional diagnostics must not discard a successful control check.
    }
}
function manual_cooldown(test, now) {
    return recent_sample(test?.speed_started_at ?? test?.at, now, 59);
}
function auto_cooldown(id, progress) {
    return type(progress?.ids) == 'array' && index(progress.ids, id) >= 0 &&
        monotime() >= progress.at && monotime() - progress.at < 60;
}
function manual_performance_metrics(nodes, tests, now, endpoint) {
    let metrics = {}, key = speed_context();
    for (let node in nodes) {
        let test = tests[node.id];
        if (test?.latency_basis != 'isolated' || test.latency_error || test.error ||
            !recent_sample(test.at, now, 1800) || !recent_sample(test.latency_at, now, 900)) continue;
        let profile = canonical(node.outbound);
        if (test.profile_signature != profile || test.speed_context != key ||
            !same_latency_context(test, profile, endpoint)) continue;
        metrics[node.id] = {
            delay: measurement_summary(test, 'latency', now)?.median ?? test.latency,
            mbps: measurement_summary(test, 'speed', now)?.median ?? test.mbps
        };
    }
    return metrics;
}
// Re-evaluate the advantage using up to three recent manual downloads.
// Keep the freshly measured delays fixed so only throughput varies.
function repeated_slow_transfers(candidate, test, now, active, delay, config) {
    if (test?.profile_signature != canonical(candidate.outbound) || test.speed_context != speed_context())
        return false;
    let rows = measurement_window(test, 'speed', now);
    let slow = 0;
    for (let row in slice(rows, max(0, length(rows) - 3))) {
        if (!performance_better(active, { delay, mbps: row[1] }, config)) slow++;
    }
    return slow >= 2;
}
function priority_waiting() {
    for (let family in ['fetch','due']) {
        let marker = trim(fs.readfile(TMP + '/waiting-' + family) ?? '');
        if (!match(marker,/^[0-9]+ [0-9]+$/)) continue;
        let fields = split(marker,' ');
        let proc = fs.readfile('/proc/' + fields[0] + '/stat');
        if (proc && split(proc,' ')[21] == fields[1]) return true;
    }
    return false;
}
function write_speed_test(item, node, result, at) {
    delete item.batch_token;
    let profile = canonical(node.outbound), context = speed_context();
    let comparable = item.profile_signature == profile && item.speed_context == context;
    remember_measurement(item, 'speed', at, !result.error && comparable);
    if (!result.error || !comparable) delete item.speed_ok_at;
    else if (!item.error && item.mbps != null) item.speed_ok_at = item.at;
    for (let field in ['mbps', 'bytes', 'seconds', 'limit', 'short_sample', 'error', 'curl_code', 'http_status']) delete item[field];
    for (let field, value in result) item[field] = value;
    item.at = at; item.profile_signature = profile; item.speed_context = context;
}
// A compact weekly ledger. Only completed outcomes go to flash. A pending
// observation is boot-local and can never be resumed after a restart.
function decisions(now) {
    try {
        let rows = journal.decisions(load(DECISIONS, []), now);
        for (let row in rows) if (row.assessment == 'pending' &&
            (!recent_sample(row.at, now, 1200) || !fs.stat(WATCH))) row.assessment = 'cancelled';
        return rows;
    } catch (e) { return []; }
}
function remember_decision(row) {
    try {
        let now = time();
        save(DECISIONS, journal.decisions([row, ...decisions(now)], now));
    } catch (e) { /* Optional history must not interfere with a switch. */ }
}
function watch_context(state, meta) {
    let files = map([SETTINGS, BEST_LATENCY_SETTING, '/etc/config/podkop',
        '/etc/config/' + SUBSCRIPTION_CONFIG, BASE + '/pending.json', BASE + '/selection.json'], path => {
        let st = fs.stat(path);
        return [st?.inode, st?.size, st?.mtime, st?.ctime];
    });
    return canonical([state.managed_hash, state.last_apply, meta.runtime_instance, meta.preferred_id, files]);
}
begin_watch = (state, from, meta, rates) => {
    try {
        let settings = committed_settings();
        if (!meta.auto_select_day && !full_speed_enabled(settings)) return;
        let at = meta.last_switch, latest = load(TMP + '/health-v2.json');
        let before = latest?.active_id == from ? journal.typical_delay(latest.samples, at) : null;
        let row = {at, active_id:from, winner_id:meta.selected_id, reason:'switched', before_ms:before,
            assessment:before == null ? 'insufficient' : 'pending'};
        if (row.assessment == 'pending') {
            let config = cfg('verify_switch_enabled', '0', settings) == '1';
            save(WATCH, { row, context:watch_context(state, meta), mono:monotime(),
                reason:meta.reason, verify:config, runtime:meta.runtime_instance, rates });
        }
        // Limit durable decisions to scheduled choices or the daily full survey.
        remember_decision(row);
    } catch (e) { fs.unlink(WATCH); }
};
function watch_current(watch, state, meta, now) {
    let skew = now - meta.last_switch - (monotime() - watch.mono);
    return watch?.row?.winner_id === meta.selected_id && meta.selected_id === state.selected_id &&
        meta.last_switch === watch.row.at && meta.reason === watch.reason && !meta.intent &&
        watch.runtime && watch.runtime === meta.runtime_instance &&
        watch.context === watch_context(state, meta) && !active_hold(meta.selected_id) &&
        recent_sample(meta.last_switch, now, 1200) &&
        skew >= -5 && skew <= 5;
}
may_return = (watch, state, meta, now, config) => {
    let s = committed_settings();
    config ??= policy_config(s);
    if (!s || !watch.verify || cfg('enabled','0',s) != '1' || cfg('verify_switch_enabled','0',s) != '1' ||
        !watch_current(watch, state, meta, now) || now - watch.row.at < 900 ||
        !nonemergency_allowed(meta, now, config) || priority_waiting() || !speed_probe_ready() ||
        fs.stat(BASE + '/transaction.json') || fs.stat(TMP + '/recovery-v2.json') ||
        return_deadlines(state, config, now)[watch.row.active_id]) return false;
    if (watch.reason == 'best_latency' ? !best_latency_enabled(s) : cfg('latency_enabled','0',s) != '1') return false;
    // The nightly allowance was consumed by the outgoing choice. Never
    // grant a second regular choice, run outside that hour, or use "anytime".
    let window = auto_selection_window(cfg('auto_select_hour','anytime',s), localtime(now), null);
    return window.allowed && window.day != null && window.day == meta.auto_select_day;
};
function verify_return(watch, state, meta, active, config) {
    let previous = filter(state.nodes, n => n.id == watch.row.active_id)[0];
    if (!previous || !may_return(watch, state, meta, time(), config)) return 'degraded';
    let exclusions = automatic_exclusions(committed_settings(), state.nodes, expire_pending()?.nodes);
    if (!automatic_allowed(previous, exclusions)) return 'degraded';
    let penalties = weekly_penalties(state, config, time());
    let timeout = number('probe_timeout_seconds',5,1,5), endpoint = health_endpoint();
    execution_deadline = monotime() + 26;
    // Two independent rounds. Compare like with like and veto if the last
    // speed measurements still favour the new route for a one MiB transfer.
    // Keep the exact finalist measurements, even with a reduced traffic
    // budget. The user's manual speed tests must never influence a return.
    let rates = watch.rates;
    if (auto_speed_enabled(committed_settings()) && !rates) return 'degraded';
    for (let i = 0; i < 2; i++) {
        if (priority_waiting()) return 'degraded';
        let a = strict_measure(active, timeout, endpoint);
        if (!a?.ok) return 'degraded';
        let b = strict_measure(previous, timeout, endpoint);
        if (!b?.ok || !latency_better(a.delay, b.delay, config, penalties[active.id], penalties[previous.id]))
            return 'degraded';
        if (rates && !performance_better({delay:a.delay, mbps:rates.winner},
            {delay:b.delay, mbps:rates.previous}, config, penalties[active.id], penalties[previous.id]))
            return 'degraded';
    }
    if (!may_return(watch, state, meta, time(), config) || selector_runtime() != watch.runtime) return 'cancelled';
    activate_verified(state, active.id, previous, 'verified_return', null, committed_settings(), {watch});
    return state.selected_id == previous.id ? 'returned' : 'cancelled';
}
function assess_switch(state, meta, active, samples, config, now) {
    if (!fs.stat(WATCH)) return false;
    let watch, row, result;
    try {
        watch = load(WATCH);
        row = watch.row;
        if (!watch_current(watch, state, meta, now)) result = 'cancelled';
        else if (now - row.at < 900) return false;
        // Consume before any probes or writes. A killed worker cannot retry.
        if (!fs.unlink(WATCH)) return false;
        if (!result) {
            row.after_ms = journal.typical_delay(samples, now);
            if (row.after_ms == null || row.before_ms == null) result = 'insufficient';
            else if (latency_improves(row.before_ms, row.after_ms, config)) result = 'improved';
            else if (!latency_improves(row.after_ms, row.before_ms, config)) result = 'stable';
            else {
                result = 'degraded';
                let last = slice(samples, -3);
                if (watch.verify && length(last) == 3 &&
                    !length(filter(last, pair => !latency_improves(pair[1], row.before_ms, config))))
                    result = verify_return(watch, state, meta, active, config);
            }
        }
    } catch (e) {
        fs.unlink(WATCH);
        stop_probe();
        result = 'return_failed';
    }
    let prior = decisions(now)[0];
    if (prior && prior.at == row?.at && prior.winner_id == row.winner_id)
        remember_decision({...prior, after_ms:row.after_ms, assessment:result});
    return result == 'returned' || result == 'return_failed';
}

function visible_survey(state, pending, settings, status, now) {
    try {
        let survey = load(TMP + '/survey.json');
        if (!survey?.active_id || !settings) return null;
        let eligible = automatic_candidates(state.nodes, automatic_exclusions(settings, state.nodes, pending?.nodes));
        let stale = !status.enabled || !status.policy.auto_speed_full || !status.policy.best_latency_enabled ||
            survey.context != planning_context(state, eligible) || !recent_sample(survey.at, now, 86400);
        let local = localtime(now);
        let interrupted = !status.policy.auto_select_window_open || survey.active_id != status.selected_id ||
            !recent_sample(survey.start, now, 3600) || survey.day != sprintf('%04d-%02d-%02d', local.year, local.mon, local.mday) ||
            (!status.busy && (survey.running || survey.done));
        return quality.survey_report(survey, stale, interrupted);
    } catch (e) { return null; } // A missing or corrupt summary must never block status.
}
// One daily allowance survives reboot. The resumable survey itself stays in
// RAM, and an interrupted slice cannot spend its allowance a second time.
function daily_survey(state, active, eligible, config, contents) {
    if (length(eligible) < 2 || !length(filter(eligible, n => n.id == active.id)))
        return auto_speed_issue('no_candidate');
    let calendar = localtime(time()), day = sprintf('%04d-%02d-%02d', calendar.year, calendar.mon, calendar.mday);
    let marker = BASE + '/survey-day.json', path = TMP + '/survey.json';
    let reserved = load(marker), survey = load(path);
    if (reserved == day && survey?.day == day && survey.done) return;
    if (reserved != null && (type(reserved) != 'string' || reserved > day ||
        (reserved == day && (survey?.day != day || survey.running))))
        return auto_speed_issue('survey_interrupted');
    let started = monotime();
    if (!speed_probe_ready() || priority_waiting()) return auto_speed_issue('router_busy');
    let cap = min(number('speed_bytes',4194304,262144,16777216), number('auto_speed_mib',4,1,4) * 1048576);
    let seconds = min(number('speed_seconds',6,2,15),6), timeout = number('probe_timeout_seconds',5,1,5);
    let url = speed_endpoint(cap), endpoint = health_endpoint();
    check_url(url); check_url(endpoint);
    let same_config = () => fs.readfile(SETTINGS) == contents && best_latency_enabled(ctx);
    if (!same_config()) return auto_speed_issue('settings_changed');
    let key = hash(canonical([contents,active.id,map(eligible, n => [n.id,n.outbound])]));
    if (reserved != day) {
        survey = { day, key, cursor: 0, results: {}, start: time() };
        save(marker, day);
    }
    if (survey.key != key || !recent_sample(survey.start,time(),3600))
        return auto_speed_issue('survey_interrupted');
    survey.active_id = active.id;
    survey.context = planning_context(state, eligible);
    survey.total = length(eligible);
    survey.improvement_ms = config.improvement_ms;
    survey.improvement_percent = config.improvement_percent;
    let tests = active_tests(state.nodes), paired = load(TMP + '/auto-speed.json');
    let cooling = id => manual_cooldown(tests[id], time()) || auto_cooldown(id, paired);
    let comparable = cap == number('speed_bytes',4194304,262144,16777216) && seconds == number('speed_seconds',6,2,15);
    let open = () => {
        let local = localtime(time());
        return local.year == calendar.year && local.mon == calendar.mon && local.mday == calendar.mday &&
            auto_selection_window(cfg('auto_select_hour','anytime'), local, null).allowed;
    };
    let measure = node => {
        let probe = strict_measure(node, timeout, endpoint);
        if (!probe.ok || !open() || !same_config()) return null;
        let item = tests[node.id] ??= {};
        write_latency_test(item, node, probe, 'isolated', endpoint, time());
        item.speed_started_at = time();
        let rate = measure_speed(node, url, seconds, cap), at = time();
        if (comparable) write_speed_test(item, node, rate, at);
        if (rate.error || !nonnegative_measurement(rate.mbps) || !rate.mbps) return null;
        let sample = ranking_sample(item, at, comparable);
        if (!comparable) {
            sample.mbps = rate.mbps;
            sample.short_sample = rate.short_sample;
            sample.speed_samples = 1;
        }
        return { sample, delay: probe.delay, mbps: rate.mbps, short_sample:rate.short_sample };
    };
    execution_deadline = started + 32;
    // Keep the roster and cursor stable for the whole download pass. A server
    // can enter or leave quarantine between slices, so decide at nomination.
    let winner, decision, penalties;
    if (survey.cursor == length(eligible)) {
        let now = time();
        let candidates = planned_candidates(state, active.id, eligible, config, now);
        penalties = weekly_penalties(state, config, now);
        decision = survey_finalist(candidates, survey.results, active.id, config, penalties);
        winner = decision.winner;
        survey.bypassed = decision.bypassed;
        survey.quarantined = config.quarantine_enabled || length(eligible) != length(candidates)
            ? length(eligible) - length(candidates) : null;
        survey.active_penalty_percent = penalties[active.id];
        survey.winner_penalty_percent = winner ? penalties[winner.id] : null;
    }
    if (winner && !decision.reason && (cooling(active.id) || cooling(winner.id))) return;
    survey.at = time();
    survey.running = true;
    save(path, survey);
    if (survey.cursor < length(eligible)) {
        for (let i=0; i<8 && survey.cursor < length(eligible); i++) {
            if (execution_deadline - monotime() < timeout + seconds + 2 || priority_waiting() || !open() || !same_config()) break;
            let node = eligible[survey.cursor];
            if (cooling(node.id)) break;
            let result = measure(node);
            if (result) survey.results[node.id] = { ...result.sample,
                raw: { delay: result.delay, mbps: result.mbps, short_sample:result.short_sample } };
            survey.cursor++;
        }
        save(TMP + '/tests.json', tests);
        survey.running = false;
        survey.at = time();
        save(path, survey);
        status_update({ auto_speed:{reason:'survey_pending',done:survey.cursor,total:length(eligible),at:time()} });
        return;
    }
    survey.done = true;
    survey.running = false;
    survey.winner_id = winner?.id;
    save(path, survey);
    let finish = (reason, issue) => {
        survey.reason = reason;
        survey.at = time();
        try { save(path, survey); } catch (e) { /* Optional receipt, the attempt is already reserved. */ }
        if (reason != 'switched') remember_decision({at:survey.at, active_id:active.id, winner_id:survey.winner_id, reason});
        auto_speed_issue(issue);
    };
    if (decision.reason) {
        let issue = { quarantine:'no_candidate', unavailable:'survey_unavailable', unstable:'candidate_unstable' };
        return finish(decision.reason, issue[decision.reason] ?? 'survey_complete');
    }
    // Only the two finalists get another transfer. A short sample can
    // nominate the winner, but cannot by itself authorize a switch.
    if (!open() || !same_config()) return finish('interrupted','survey_interrupted');
    let current = measure(active);
    let next = current && open() && same_config() ? measure(winner) : null;
    save(TMP + '/tests.json', tests);
    survey.confirm_active = current;
    survey.confirm_winner = next;
    if (!current || !next) return finish(open() && same_config() ? 'confirmation_failed' : 'interrupted','survey_unavailable');
    if (!performance_better(current, next, config)) return finish('unconfirmed','candidate_unstable');
    if (!performance_better(current, next, config, penalties[active.id], penalties[winner.id]))
        return finish('stability','survey_complete');
    if (!same_config() || !open() || active_hold(active.id) || priority_waiting())
        return finish('interrupted','survey_interrupted');
    try { activate_verified(state, active.id, winner, 'best_latency', null, committed_settings(),
        {rates:{previous:current.mbps, winner:next.mbps}}); }
    catch (e) {
        stop_probe();
        return finish('switch_failed',e.message == 'invalid_settings' ? 'invalid_settings' : 'survey_interrupted');
    }
    // The final schedule check in select_node() can still decline a switch.
    finish(state.selected_id == winner.id ? 'switched' : 'interrupted', null);
}
function compare_auto_speed(state, active, eligible, config, settings_contents) {
    if (fs.readfile(SETTINGS) != settings_contents) return auto_speed_issue('settings_changed');
    let path = TMP + '/auto-speed.json', started = monotime(), progress;
    try { progress = load(path, {}); }
    catch (e) { return auto_speed_issue('state_unavailable'); }
    if (type(progress) != 'object' ||
        (progress.cursor != null && (type(progress.cursor) != 'int' || progress.cursor < 0)) ||
        (progress.at != null && index(['int', 'double'], type(progress.at)) < 0))
        return auto_speed_issue('state_unavailable');
    if (progress.at != null && started - progress.at < 1800) return;
    if (!speed_probe_ready()) return auto_speed_issue('router_busy');
    let cap, seconds, url, control;
    try {
        cap = min(number('speed_bytes', 4194304, 262144, 16777216), 4194304);
        seconds = min(number('speed_seconds', 6, 2, 15), 6);
        url = speed_endpoint(cap);
        control = health_endpoint();
        check_url(url);
        check_url(control);
    } catch (e) { return auto_speed_issue('invalid_settings'); }
    let tests = latency_tests(), now = time();
    eligible = planned_candidates(state, active.id, eligible, config, now);
    let penalties = weekly_penalties(state, config, now);
    let pair_key = node => canonical([active.id,active.outbound,node.id,node.outbound,url,control,cap,seconds,config,bootstrap_context()]);
    // Keep a provisional winner by ID, even if it moved or its manual samples expired.
    let candidate = null;
    if (progress.pending && progress.at != null && started - progress.at <= 172800 && progress.ids?.[0] == active.id)
        candidate = filter(eligible, n => n.id != active.id && n.id == progress.ids[1])[0];
    let confirmed = candidate && progress.pending == pair_key(candidate);
    if (!confirmed) {
        // Every priority challenge leaves the next ordinary turn to discovery.
        let hints = progress.priority ? null : manual_performance_metrics(eligible, tests, now, control);
        let slot = performance_target(eligible, active.id, progress.cursor ?? 0, hints, penalties);
        if (!slot) return auto_speed_issue('no_candidate');
        candidate = slot.node;
        progress.cursor = slot.cursor;
        progress.priority = !!slot.priority;
    }
    if (manual_cooldown(tests[active.id], now) || manual_cooldown(tests[candidate.id], now))
        return auto_speed_issue('speed_cooldown');
    // Consume a provisional win on the very next comparison, including failures.
    delete progress.pending;
    // HTTPS control uses only a small response. Advance past a failed candidate
    // without charging the separate download budget.
    try { save(path, progress); }
    catch (e) { return auto_speed_issue('state_unavailable'); }
    execution_deadline = started + 30;
    let next = strict_measure(candidate, 5, control);
    if (!next.ok) return auto_speed_issue('candidate_https_failed');
    let current = strict_measure(active, 5, control);
    if (!current.ok) return auto_speed_issue('active_https_failed');
    // Once downloads start, failures are subject to the same traffic limit.
    progress.at = monotime(); progress.ids = [active.id, candidate.id];
    try { save(path, progress); }
    catch (e) { return auto_speed_issue('state_unavailable'); }
    // Sequential downloads measure each server without the other sharing its link.
    let active_speed = measure_speed(active, url, seconds, cap);
    if (active_speed.error) return auto_speed_issue('active_speed_failed', active_speed.error);
    let candidate_speed = measure_speed(candidate, url, seconds, cap);
    if (candidate_speed.error) return auto_speed_issue('candidate_speed_failed', candidate_speed.error);
    let settings = committed_settings();
    if (!auto_speed_enabled(settings) || !best_latency_enabled(settings) ||
        cfg('enabled', '0', settings) != '1' || fs.readfile(SETTINGS) != settings_contents)
        return auto_speed_issue('settings_changed');
    let reference = { delay: current.delay, mbps: active_speed.mbps };
    if (performance_better(reference, { delay: next.delay, mbps: candidate_speed.mbps }, config,
        penalties[active.id], penalties[candidate.id])) {
        if (repeated_slow_transfers(candidate, tests[candidate.id], time(), reference, next.delay, config))
            return auto_speed_issue('candidate_unstable');
        if (!confirmed) {
            progress.pending = pair_key(candidate);
            try { save(path, progress); } catch (e) { return auto_speed_issue('state_unavailable'); }
            return auto_speed_issue(active_speed.short_sample || candidate_speed.short_sample ?
                'short_sample_pending' : 'comparison_pending');
        }
        try { activate_verified(state, active.id, candidate, 'best_latency', null, settings,
            {rates:{previous:active_speed.mbps, winner:candidate_speed.mbps}}); }
        catch (e) {
            if (e.message == 'selection_changed') return auto_speed_issue('selection_changed');
            die(e.message);
        }
    }
    auto_speed_issue(null);
}
function compare_best_latency(state, active, health_state, now, config, eligible) {
    let endpoint = health_endpoint(), tests = active_tests(state.nodes);
    let metrics = best_latency_metrics(state.nodes, health_state.records, tests, now, 'isolated', endpoint);
    let unavailable = {}, deferred = {};
    for (let node in state.nodes) {
        let profile = canonical(node.outbound), test = tests[node.id], previous = health_state.latency_unavailable?.[node.id];
        let same_test = test?.latency_basis == 'isolated' && same_latency_context(test, profile, endpoint);
        if (same_latency_context(previous, profile, endpoint) && recent_sample(previous.latency_at, now, 120) &&
            (!same_test || test.latency_at <= previous.latency_at)) {
            unavailable[node.id] = previous;
            deferred[node.id] = true;
        }
        if (same_test && test.latency_error && recent_sample(test.latency_at, now, 120)) deferred[node.id] = true;
    }
    // Finish discovery before nominating a winner. Spend at most one bounded
    // slice per health tick and keep a local probe failure separate from a failed HTTPS request.
    if (deferred[active.id] || !speed_probe_ready()) return;
    eligible = planned_candidates(state, active.id, eligible, config, now);
    let penalties = weekly_penalties(state, config, now, health_state);
    for (let id in deferred) delete metrics[id];
    for (let id, metric in metrics) metric.delay = ranking_sample(tests[id], now, false).delay;
    let seconds = number('probe_timeout_seconds', 5, 1, 5);
    execution_deadline = monotime() + 30;
    let dirty = false;
    let measure = node => {
        let result = strict_measure(node, seconds, endpoint), at = time();
        if (result.ok == null) {
            unavailable[node.id] = { latency_profile_signature: canonical(node.outbound), latency_endpoint: endpoint,
                latency_dns: bootstrap_context(), latency_timeout: seconds, latency_at: at };
        } else {
            write_latency_test(tests[node.id] ??= {}, node, result, 'isolated', endpoint, at);
            delete unavailable[node.id];
            dirty = true;
        }
        if (!result.ok) deferred[node.id] = true;
        else metrics[node.id] = { delay: ranking_sample(tests[node.id], at, false).delay, speed: metrics[node.id]?.speed };
        return result;
    };
    if (!metrics[active.id]) measure(active);
    let target, a, b;
    for (let count = 0; count <= 12 && !deferred[active.id]; count++) {
        let plan = latency_target(eligible, active.id, metrics, deferred, health_state.latency_cursor ?? 0, config, penalties);
        if (!plan || priority_waiting()) break;
        target = plan.node;
        if (metrics[target.id]) {
            if (execution_deadline - monotime() < 2 * seconds + 1) break;
            b = measure(target);
            if (b.ok) a = measure(active);
            break;
        }
        if (count == 12 || execution_deadline - monotime() < seconds + 1) break;
        health_state.latency_cursor = plan.cursor;
        measure(target);
    }
    if (dirty) save(TMP + '/tests.json', tests);
    health_state.latency_unavailable = unavailable;
    save(TMP + '/health-v2.json', health_state);
    if (a?.ok && b?.ok && latency_improves(a.delay, b.delay, config, penalties[active.id], penalties[target.id]) &&
        latency_finalist(eligible, active.id, metrics, deferred, config, penalties)?.id == target.id &&
        best_latency_enabled() && !auto_speed_enabled(committed_settings()))
        activate_verified(state, active.id, target, 'best_latency');
}
function recovery_fetch(progress, now, reserve_seconds) {
    let outer = execution_deadline;
    execution_deadline = outer - reserve_seconds;
    try {
        fetch();
        progress.fetch_error = null;
    } catch (e) {
        stop_probe();
        queue_notification('subscription');
        progress.fetch_error = 'subscription_unavailable_or_invalid';
    }
    execution_deadline = outer;
    progress.fetch_at = now;
    // The following reserve search is separate from preparing a subscription.
    fs.unlink(JOB + '/subscription.json');
    subscription_started = null;
}
// Preserve the configured order within each group. Recently failed servers
// remain available if every other allowed reserve fails its live probe.
recovery_order = (state, meta, now, incoming, nodes) => {
    let order = reserve_order(nodes ?? state.nodes, meta.preferred_id, now, incoming);
    let blocked = return_deadlines(state, planned_rules(committed_settings()), now);
    return [...filter(order, n => !blocked[n.id]), ...filter(order, n => blocked[n.id])];
};
function recover_active(state,selected,settings,first_failed,fast_settings) {
    let position = index(map(state.nodes, n => n.id), selected);
    let node = state.nodes[position], signature = hash(canonical(node.outbound));
    let progress=load(TMP+'/recovery-v2.json',{}), now=time();
    if(progress.selected_id!=selected || progress.signature!=signature)
        progress={selected_id:selected,signature,stage:'confirm',cursor:0,seen:{},fetch_at:0,
            first_failed,fast:fast_settings != null};
    let instant=monotime(), boot=trim(fs.readfile('/proc/sys/kernel/random/boot_id'));
    if(progress.boot==boot && progress.attempt_mono!=null && instant>=progress.attempt_mono && instant-progress.attempt_mono<60){status_update({state:'recovery_wait'});return;}
    progress.boot=boot;progress.attempt_mono=instant;save(TMP+'/recovery-v2.json',progress);
    execution_deadline=instant+45;
    // The active route can return while a long reserve scan is in progress.
    // Recheck it once per admitted pass without restarting the scan or fetch clock.
    let first = progress.stage == 'confirm', confirmation = strict_probe(node, 5), checked_at = time();
    let meta = selection_state(state, false, settings);
    if (meta.selected_id != selected) die('selection_changed');
    record_uptime(node, checked_at, confirmation);
    if (confirmation == null) {
        if (first && progress.fast) {
            fs.unlink(FAST_FAILURES);
            fs.unlink(TMP + '/recovery-v2.json');
        }
        status_update({ state: 'control_unknown', control: { selected_id: selected, ok: null,
            at: checked_at, basis: 'HTTPS_CONTROL_ENDPOINT' } });
        return;
    }
    // The initial failure is already counted by observed(). Continuing passes
    // skip that function, so account for their actual HTTPS observations here.
    if (!first || confirmation) record_history(selected, confirmation, null, null);
    if (confirmation) {
        outage_close(selected, checked_at, false);
        fs.unlink(FAST_FAILURES);
        let health_state = load(TMP + '/health-v2.json', { boot, records: {}, cursor: 0 });
        delete health_state.records[selected];
        health_state.at = checked_at;
        health_state.mono = monotime();
        save(TMP + '/health-v2.json', health_state);
        fs.unlink(TMP + '/recovery-v2.json');
        status_update({ state: 'control_recovered', error: null, recovery_fetch_error: null,
            control: { selected_id: selected, ok: true, at: checked_at, failures: 0, basis: 'HTTPS_CONTROL_ENDPOINT' } });
        return;
    }
    if (first) {
        progress.stage = 'fetch';
        fs.unlink(WATCH);
        record_history(selected, null, null, 'outage');
        queue_notification('outage');
        save(TMP + '/recovery-v2.json', progress);
        outage_open(selected, progress.first_failed, checked_at);
    } else {
        let last = load(TMP + '/status.json', {}).control;
        status_update({ control: { selected_id: selected, ok: false, at: checked_at, basis: 'HTTPS_CONTROL_ENDPOINT',
            failures: (last?.selected_id == selected ? (last.failures ?? 0) : 0) + 1 } });
    }
    let rules = planned_rules(settings ?? committed_settings());
    function switch_verified(candidate, pending) {
        if (actual_selection(state) != selected) die('selection_changed');
        let current = selection_state(state, false, settings);
        if (current.preferred_id != meta.preferred_id) die('selection_changed');
        let latest = settings != null ? committed_settings() : null;
        if (settings != null && latest == null) die('selection_changed');
        if (fast_settings != null && (!fast_recovery_enabled(latest) || fs.readfile(SETTINGS) != fast_settings))
            die('selection_changed');
        activate_verified(state, selected, candidate, 'outage', pending, latest);
    }
    // Give two already accepted profiles a short head start. No download,
    // generation or MAIN reload is needed for an ordinary selector switch.
    if (first && fast_settings != null && rules.fast_recovery) {
        let pending = expire_pending(), excluded = automatic_exclusions(ctx, state.nodes, pending?.nodes);
        let end = min(execution_deadline - 17, monotime() + 13), tried = 0;
        for (let candidate in recovery_order(state, meta, now)) {
            if (candidate.id == selected || !automatic_allowed(candidate, excluded)) continue;
            if (tried >= 2 || end - monotime() < 6) break;
            let key = hash(canonical(candidate.outbound));
            if (progress.seen[key]) continue;
            tried++;
            if (strict_probe(candidate, 5)) return switch_verified(candidate, null);
            progress.seen[key] = true;
        }
    }
    if(progress.stage=='fetch') {
        // Allow 2 s for probe cleanup, 2 s for bookkeeping, the 7 s
        // minimum search window and 2 s for the final selector checks.
        recovery_fetch(progress, now, 13);
        progress.stage='same';save(TMP+'/recovery-v2.json',progress);
    }
    let pending=expire_pending(), incoming=pending_fresh(pending)?pending.nodes:[];
    let candidates=[], seen={}, excluded = automatic_exclusions(ctx, state.nodes, incoming);
    let accepted_ids = map(state.nodes, n => n.id);
    function add(n) {
        if (!automatic_allowed(n, excluded)) return;
        // An urgent update preserves unrelated accepted profiles. A fresh ID
        // needs a free slot, while an updated accepted ID can replace its owner.
        if (length(accepted_ids) >= 128 && index(accepted_ids, n.id) < 0) return;
        let key = canonical(n.outbound);
        if (!seen[key]) { push(candidates, n); seen[key] = true; }
    }
    // Current stable ID with provider-rotated parameters precedes all reserves.
    let changed=filter(incoming,n=>n.id==selected && canonical(n.outbound)!=canonical(node.outbound))[0];
    add(changed);
    for (let n in recovery_order(state, meta, now, incoming))
        if (n.id != selected) add(n);
    let search_end=min(execution_deadline-2,monotime()+20), exhausted=true, local_errors=0;
    for(let candidate in candidates) {
        let key=hash(canonical(candidate.outbound));
        if(progress.seen[key])continue;
        if(local_errors>=2 || search_end-monotime()<7){exhausted=false;break;}
        progress.stage=candidate.id==selected?'same':'reserves';progress.cursor++;
        let ok=strict_probe(candidate,5);
        // 'seen' tracks attempts in this sweep, not negative health results.
        // Retry unknowns after the sweep and bound local startup failures per pass.
        progress.seen[key]=true;save(TMP+'/recovery-v2.json',progress);
        if(ok==null){local_errors++;continue;}
        if(ok){
            let from_pending=length(filter(incoming,n=>n.id==candidate.id && canonical(n.outbound)==canonical(candidate.outbound)));
            return switch_verified(candidate, from_pending ? pending : null);
        }
    }
    if(exhausted){progress.seen={};progress.cursor=0;progress.stage='reserves';}
    // A long reserve scan must not postpone provider updates for tens of minutes.
    // Continuing passes check reserves FIRST; the due fetch uses only its own
    // leftover slice and never resets the cursor or already examined profiles.
    if(now-progress.fetch_at>=300 && execution_deadline-monotime()>=17){
        recovery_fetch(progress, now, 2);
    }
    save(TMP+'/recovery-v2.json',progress);
    status_update({state:'recovery_no_verified_candidate',recovery_fetch_error:progress.fetch_error});
}
function failback_context(candidate, live) {
    let profile = canonical(candidate.outbound);
    // The live profile is checked via Clash. Only the replacement profile
    // uses the temporary sing-box instance with its own bootstrap resolver.
    return profile == canonical(live.outbound) ? profile : canonical([candidate.outbound,bootstrap_context()]);
}
function track_control(history, selected, current, now, recovery) {
    if (history.active_id != selected || !current?.ok || !nonnegative_measurement(current.delay))
        history.samples = [];
    history.active_id = selected;
    if (current?.ok && current.at == now && nonnegative_measurement(current.delay)) {
        outage_close(selected, now, false);
        let recent = filter(history.samples ?? [], pair => recent_sample(pair[0], now, 1200));
        history.samples = [...slice(recent, -4), [now, int(current.delay)]];
    }
    if (!current?.confirmed) return;
    fs.unlink(WATCH);
    if (!recovery && history.reported_failure != current.first_failed) {
        outage_open(selected, current.first_failed, now);
        queue_notification('outage');
        history.reported_failure = current.first_failed;
    }
}
// Extra probes share only the failure streak. They never add four samples
// per minute to the latency, uptime, quarantine or failback windows.
function fast_sample(state, active, ok, now, mono, contents) {
    if (ok !== false) {
        fs.unlink(FAST_FAILURES);
        if (ok) outage_close(active.id, now, false);
        return null;
    }
    let previous;
    try { previous = load(FAST_FAILURES); } catch (e) { }
    let key = hash(canonical([active.id, active.outbound, state.managed_hash, selector_runtime(), contents]));
    let record = fast_failure(previous, key, now, mono, ok);
    save(FAST_FAILURES, record);
    return record;
}
function check_active(speed_settings_contents, fast_settings, extra) {
    let settings = speed_settings_contents != null ? ctx : null;
    if (extra && (fast_settings == null || fs.stat(TMP + '/recovery-v2.json'))) return;
    let pending = expire_pending();
    let state=state_seed(), meta=extra ? selection_journal() : selection_state(state, false, settings);
    let selected=meta.selected_id;
    if (extra && (!selected || actual_selection(state) != selected)) {
        fs.unlink(FAST_FAILURES);
        return;
    }
    let config=policy_config(settings), recovery_enabled=cfg('priority_recovery','1')=='1';
    let now=time(), tick_mono=monotime(), boot=trim(fs.readfile('/proc/sys/kernel/random/boot_id'));
    state.selected_id=selected;
    let health_state=load(TMP+'/health-v2.json',{boot,records:{},cursor:0});
    let clock_delta=health_state.mono!=null ? (now-health_state.at)-(monotime()-health_state.mono) : 0;
    let clock_changed=clock_delta>5 || clock_delta < -5;
    if(health_state.boot!=boot || clock_changed || health_state.endpoint != health_endpoint()) {
        if (health_state.at != null) fs.unlink(WATCH);
        health_state={boot,records:{},cursor:0,endpoint:health_endpoint()};
        fs.unlink(TMP+'/recovery-v2.json');
    }
    let progress=load(TMP+'/recovery-v2.json');
    if (progress && (progress.selected_id != selected || !recovery_enabled || (progress.fast && fast_settings == null))) {
        fs.unlink(TMP + '/recovery-v2.json');
        fs.unlink(FAST_FAILURES);
        progress = null;
    }
    if(progress){
        recover_active(state,selected,fast_settings != null ? ctx : settings,null,fast_settings);
        return;
    }
    if(!extra && health_state.at!=null && now>=health_state.at && now-health_state.at<45)return;
    let active=filter(state.nodes,n=>n.id==selected)[0];
    let current=extra ? delay_probe(state,active) : observed(state,active,now,health_state.records,config,meta.preferred_id);
    if (fast_settings != null) {
        if (actual_selection(state) != selected || fs.readfile(SETTINGS) != fast_settings) die('selection_changed');
        let rapid = fast_sample(state, active, current?.ok, now, tick_mono, fast_settings);
        if (rapid?.confirmed) {
            if (extra) record_history(selected, false, null, null);
            else {
                health_state.at = now;
                health_state.mono = tick_mono;
            }
            save(TMP + '/health-v2.json', health_state);
            status_update({state:'control_checked',error:null,control:{selected_id:selected,ok:false,
                at:now,failures:rapid.failures,basis:'HTTPS_CONTROL_ENDPOINT'}});
            recover_active(state, selected, ctx, rapid.first_failed, fast_settings);
            return;
        }
        if (extra) return;
        if (current) current.confirmed = false;
    }
    let excluded=automatic_exclusions(ctx, state.nodes, pending?.nodes), eligible=automatic_candidates(state.nodes,excluded);
    let slot=reserve_slot(eligible,selected,meta.preferred_id,health_state,now), reserve=null;
    let pending_preferred=filter(pending?.nodes ?? [],n=>n.id==meta.preferred_id && automatic_allowed(n,excluded))[0];
    let on_reserve = selected != meta.preferred_id;
    let allow_failback = on_reserve && recovery_enabled && cfg('failback_enabled', '1') == '1' &&
        !return_deadlines(state, config, now)[meta.preferred_id];
    if(slot && execution_deadline-monotime()>2) {
        let node=filter(state.nodes,n=>n.id==slot.id)[0];
        if (allow_failback && slot.id==meta.preferred_id && pending_fresh(pending) && pending_preferred && canonical(pending_preferred.outbound)!=canonical(node.outbound)) {
            // Recovery of a provider-rotated preferred profile is exceptional work,
            // not a third normal probe or a permanent probe process.
            execution_deadline=monotime()+15;
            let key=hash(failback_context(pending_preferred,node)), old=health_state.records[node.id];
            if(old && (old.key!=key || now<old.at || now-old.at>330))old=null;
            let ok=strict_probe(pending_preferred,5);
            if(ok==null){delete health_state.records[node.id];} else {
            reserve=observe(old,key,now,ok,null,config);
            if(ok){reserve.successes=old?.ok?(old.successes ?? 0)+1:1;reserve.success_since=old?.ok?old.success_since:now;}
            health_state.records[node.id]=reserve;record_history(node.id,ok,null,null);
            }
        } else reserve=observed(state,node,now,health_state.records,config,meta.preferred_id);
        if(reserve){health_state.cursor=slot.cursor;health_state.preferred_at=slot.preferred_at;}
    }
    if(actual_selection(state)!=selected)die('selection_changed');
    record_uptime(active, now, current?.ok ?? null);
    track_control(health_state, selected, current, now, recovery_enabled);
    health_state.at=now;health_state.mono=tick_mono;save(TMP+'/health-v2.json',health_state);
    status_update({state:'control_checked',error:null,control:{selected_id:selected,ok:current?.ok,at:now,failures:current?.failures ?? 0,basis:'HTTPS_CONTROL_ENDPOINT',delay:current?.delay}});
    if(current?.confirmed && recovery_enabled){recover_active(state,selected,settings,current.first_failed);return;}
    if (assess_switch(state, meta, active, health_state.samples, config, time())) return;
    if(!recovery_enabled && !config.best_latency)return;
    if (!current?.ok) return;
    // Keep recovery on a reserve independent of the optional selection window.
    // A due fetch consumes this pass: old observations must not apply a replaced candidate.
    if (on_reserve && recovery_enabled) {
        let path = TMP + '/reserve-fetch.json', refresh = load(path);
        if (!refresh || refresh.at > now || (refresh.selected_id && refresh.selected_id != selected))
            save(path, { at: now, selected_id: selected });
        else if (now - refresh.at >= 900) {
            // Refresh on a working reserve: allow both native generations
            // while keeping the job shorter than the minute tick.
            execution_deadline = monotime() + 45;
            try { fetch(); } catch (e) { stop_probe(); queue_notification('subscription'); }
            save(path, { at: now, selected_id: selected });
            return;
        }
    }
    // Keep monitoring, fetching and emergency recovery independent of a pause.
    if (active_hold(selected) || !nonemergency_allowed(meta, now, config)) return;
    let target=null, reason=null, penalties;
    let preferred=health_state.records[meta.preferred_id];
    if(allow_failback && length(filter(eligible,n=>n.id==meta.preferred_id)) && preferred?.ok &&
        preferred.successes>=number('failback_successes',3,1,100) && now-preferred.success_since>=number('failback_seconds',600,1,86400) &&
        recent_sample(preferred.at, now, 360)) {
        let live_preferred = filter(eligible, n => n.id == meta.preferred_id)[0];
        let candidate = pending_fresh(pending) && pending_preferred ? pending_preferred : live_preferred;
        if (hash(failback_context(candidate,live_preferred)) == preferred.key) {
            target = candidate;
            reason = 'failback';
        }
    }
    if (!target && config.best_latency) {
        if (!timed_selection(meta, committed_settings(), time()).allowed) return;
        if (settings != null && full_speed_enabled(settings)) {
            try { daily_survey(state, active, eligible, config, speed_settings_contents); }
            catch (e) {
                stop_probe();
                auto_speed_issue(e.message == 'invalid_settings' ? 'invalid_settings' : 'survey_interrupted');
            }
        }
        else if (settings != null) compare_auto_speed(state, active, eligible, config, speed_settings_contents);
        else compare_best_latency(state, active, health_state, now, config, eligible);
        return;
    }
    if (!target && cfg('latency_enabled','0')=='1' && current.high && timed_selection(meta, committed_settings(), time()).allowed) {
        eligible = planned_candidates(state, selected, eligible, config, now);
        let cached_at = health_state.weekly?.at;
        penalties = weekly_penalties(state, config, now, health_state);
        if (health_state.weekly?.at != cached_at) save(TMP + '/health-v2.json', health_state);
        for (let node in priority_order(eligible, meta.preferred_id, priorities())) {
            let prior = health_state.records[node.id];
            if (node.id != selected && prior?.ok && !prior.latency_rejected && recent_sample(prior.at, now, 900) &&
                latency_better(current.delay, prior.delay, config, penalties[selected], penalties[node.id])) {
                target = node;
                reason = 'latency';
                break;
            }
        }
    }
    // Comparison and strict verification are a separate bounded exceptional phase.
    if(target){
        execution_deadline=monotime()+30;
        let a=delay_probe(state,active), live=filter(state.nodes,n=>n.id==target.id)[0];
        let changed=canonical(live?.outbound)!=canonical(target.outbound);
        let b=changed ? strict_measure(target,5) : delay_probe(state,target);
        let acceptable=reason=='failback'?(cfg('latency_enabled','0')!='1' || (b.delay!=null && b.delay<=config.latency_threshold_ms*0.8)):
            latency_better(a?.delay,b?.delay,config,penalties[selected],penalties[target.id]);
        if(a?.ok && b?.ok && acceptable && strict_probe(target,5)) {
            if(actual_selection(state)!=selected)die('selection_changed');
            activate_verified(state,selected,target,reason,target==pending_preferred?pending:null);
        } else if (reason == 'latency' && a?.ok) {
            // Suppress only this cached observation. The next ordinary probe
            // creates a new record and can qualify the candidate again.
            health_state.records[target.id].latency_rejected = true;
            save(TMP + '/health-v2.json', health_state);
        }
    }
}

function write_service_test(item, result) {
    delete item.batch_token;
    if (result.ok || item.service?.profile_signature != result.profile_signature || item.service?.context != result.context)
        delete item.service_ok_at;
    else if (item.service?.ok) item.service_ok_at = item.service.at;
    item.service = result;
}
function speed(id) {
    let state = state_seed(); actual_selection(state);
    let node = filter(state.nodes, n => n.id == id)[0]; if (!node) die('unknown_node');
    let results = active_tests(state.nodes);
    if (manual_cooldown(results[id],time()) || auto_cooldown(id,load(TMP + '/auto-speed.json'))) die('speed_cooldown');
    if (!speed_probe_ready()) die('router_busy');
    let cap = number('speed_bytes', 4194304, 262144, 16777216), seconds = number('speed_seconds', 6, 2, 15);
    let endpoint = speed_endpoint(cap); check_url(endpoint);
    // Rate-limit repeat attempts of this stable ID, including failed probes.
    // The task mutex serializes different IDs through probe cleanup.
    let old = results[id] ?? {};
    old.speed_started_at = time(); results[id] = old; save(TMP + '/tests.json', results);
    let result = measure_speed(node, endpoint, seconds, cap);
    write_speed_test(old, node, result, time());
    results[id] = old; save(TMP + '/tests.json', results);
    status_update({ state: 'speed_finished' });
}
function service_contract() {
    let endpoint = cfg('service_url', 'https://web.telegram.org/k/'); check_url(endpoint);
    let expected = number('service_status', 200, 200, 299), mime = cfg('service_content_type', 'text/html');
    let markers = cfg('service_markers', ['<title>Telegram Web</title>', 'content="https://web.telegram.org/k/"', '<script type="module"']);
    if (type(markers) != 'array' || !length(markers) || length(markers) > 8 ||
        !length(mime) || length(mime) > 128 || match(mime, /[[:space:][:cntrl:]]/)) die('invalid_settings');
    for (let marker in markers) if (type(marker) != 'string' || !length(marker) || length(marker) > 512) die('invalid_settings');
    return { endpoint, expected, mime, markers, dns: bootstrap_context() };
}
function service_context() {
    try { return canonical(service_contract()); } catch (e) { return null; }
}
function service(id) {
    let state = state_seed(); actual_selection(state);
    let node = filter(state.nodes, n => n.id == id)[0]; if (!node) die('unknown_node');
    // A probe has exactly one outbound. Never allow detours or MAIN as a substitute.
    if (!managed_outbound(node.outbound) || node.outbound.detour) die('invalid_settings');
    let contract = service_contract(), endpoint = contract.endpoint;
    let result;
    try {
        let response = get_through(node.outbound, endpoint, JOB + '/service-body', 8, 524288);
        let body = fs.readfile(JOB + '/service-body', 524289) ?? '';
        result = service_sample(response.metrics, response.code, body, contract.expected, contract.mime, contract.markers);
    } catch (e) { stop_probe(); result = { ok: false, error: 'service_probe_failed' }; }
    fs.unlink(JOB + '/service-body');
    result.at = time();
    result.context = canonical(contract);
    result.profile_signature = canonical(node.outbound);
    let tests = active_tests(state.nodes), item = tests[id] ?? {};
    write_service_test(item, result); tests[id] = item; save(TMP + '/tests.json', tests);
    status_update({ state: 'service_finished' });
}
function latency_result(metrics, code) {
    let http = int(metrics.http_code) ?? 0;
    let ok = !code && http == 204 && +metrics.time_total > 0;
    return { ok, delay: ok ? int(+metrics.time_total * 1000) : null, curl_code: code, http_status: http,
        error: ok ? null : transfer_error(code, http) };
}
function latency(id) {
    let state = state_seed(); actual_selection(state);
    let position = index(map(state.nodes, n => n.id), id); if (position < 0) die('unknown_node');
    let tests = active_tests(state.nodes), item = tests[id] ?? {};
    let endpoint = health_endpoint(), seconds = number('probe_timeout_seconds',5,1,5), result;
    check_url(endpoint);
    try {
        let r = get_through(state.nodes[position].outbound, endpoint, '/dev/null', seconds, 65536);
        result = latency_result(r.metrics, r.code);
    } catch (e) { stop_probe(); result = { ok: false, error: 'latency_failed' }; }
    write_latency_test(item, state.nodes[position], result, 'isolated', endpoint, time());
    tests[id] = item; save(TMP + '/tests.json', tests);
}
function batch_receipt(receipt) {
    save(TMP + '/batch-' + receipt.token + '.json', receipt);
    if (receipt.state == 'running' && receipt.started) return;
    if (receipt.state == 'running') receipt.started = true;
    status_update({ batch: receipt, state: 'batch_' + receipt.state, error: receipt.error ?? null });
}
function batch_curl(key, proxy, url, seconds, cap, body) {
    check_url(url);
    let content = 'url = ' + curl_escape(url) + '\nproxy = ' + curl_escape(proxy) + '\nnoproxy = ""\n' +
        'silent\ngloboff\nproto = "=https"\nproto-redir = "=https"\nmax-redirs = 0\nconnect-timeout = 3\n' +
        'max-time = ' + seconds + '\nmax-filesize = ' + cap + '\nheader = "Accept-Encoding: identity"\n' +
        'output = ' + curl_escape(body) + '\nwrite-out = "%{json}"\n';
    if (fs.writefile(JOB + '/' + key + '.cfg', content) == null || !fs.chmod(JOB + '/' + key + '.cfg', 0600)) die('state_write_failed');
}
// Publish only fully written queue entries. Workers read the limit under
// their claim lock, so the parent replaces the file instead of truncating it.
function publish_window(jobs, offset, first, end, by_key) {
    for (let i = first; i < end; i++) {
        let job = jobs[offset + i], entry = job.key + '\n';
        if (fs.writefile(JOB + '/queue-' + i, entry) != length(entry)) die('state_write_failed');
        by_key[job.key] = job;
    }
    let limit = end + '\n', tmp = JOB + '/queue.total.new';
    if (fs.writefile(tmp, limit) != length(limit) || !fs.rename(tmp, JOB + '/queue.total')) die('state_write_failed');
}
function batch_pool(jobs, offset, slots, speed, consume) {
    let cancel = TMP + '/cancel-' + batch_request.token;
    if (fs.stat(cancel)) return 0;
    let count = length(jobs) - offset, limit = min(count, speed ? 2 : 3 * slots);
    let by_key = {}, completed = 0, draining = speed || slots == 1;
    let deadline = int(trim(fs.readfile(JOB + '/deadline')));
    if (fs.writefile(JOB + '/queue.next', '0\n') != 2) die('state_write_failed');
    publish_window(jobs, offset, 0, limit, by_key);
    let command = 'set --; trap \'kill "$@" 2>/dev/null; wait; exit 1\' TERM INT; ';
    for (let i = 0; i < slots; i++) command += '/usr/libexec/podkop-tools/probe-worker & set -- "$@" "$!"; ';
    command += 'wait';
    let proc = fs.popen('/bin/sh -c ' + q(command) + ' 9>&- 2>/dev/null', 'r');
    if (!proc) die('process_failed');
    let line;
    try {
        while ((line = proc.read('line')) != null) {
            let key = trim(line);
            if (key == 'drained') { draining = true; continue; }
            let job = by_key[key]; if (!job) die('batch_failed');
            let metrics;
            try { metrics = load(JOB + '/' + job.key + '.metrics', {}); } catch (e) { metrics = {}; }
            consume(job, metrics, int(trim(fs.readfile(JOB + '/' + job.key + '.code') ?? '1')));
            delete by_key[job.key];
            completed++;
            // Refill one request per worker after each round. At most
            // three requests per worker can remain ahead of a checkpoint.
            if (!draining && limit < count && completed % slots == 0) {
                draining = fs.stat(cancel) || fs.stat(JOB + '/health.request') ||
                    monotime() >= deadline || priority_waiting() || light_probe_slots(available_memory_kib(), 8) != slots;
                if (!draining) {
                    let end = min(count, limit + slots);
                    publish_window(jobs, offset, limit, end, by_key);
                    limit = end;
                }
            }
        }
    } catch (e) {
        // Stop dispatch and reap active slots before task cleanup removes files.
        fs.writefile(TMP + '/cancel-' + batch_request.token, '');
        proc.read('all'); proc.close();
        die(e.message);
    }
    let code = proc.close();
    // A worker can retire just before a refill. Only advance past verified
    // completions, and restart unclaimed work after the control checkpoint.
    if (!fs.stat(cancel)) {
        let claimed = trim(fs.readfile(JOB + '/queue.next') ?? '');
        if (code || (monotime() < deadline && (!completed || claimed != completed + ' closed'))) die('batch_failed');
    }
    return completed;
}
// Only observe MAIN here. Recovery and selection stay with the scheduled health job.
function control_checkpoint(state) {
    if (!fs.unlink(JOB + '/health.request') || cfg('enabled','0') != '1' ||
        fs.stat(TMP + '/recovery-v2.json') || fs.stat(BASE + '/transaction.json')) return;
    let deadline = execution_deadline;
    try {
        let path = TMP + '/health-v2.json', boot = trim(fs.readfile('/proc/sys/kernel/random/boot_id'));
        let h = load(path,{}), now = time(), mono = monotime();
        let delta = (now-h.at) - (mono-h.mono);
        if (h.boot != boot || delta > 5 || delta < -5 || h.endpoint != health_endpoint()) {
            if (h.at != null) fs.unlink(WATCH);
            h = {boot,records:{},cursor:0,endpoint:health_endpoint()};
        }
        if (!recent_sample(h.at,now,44)) {
            // A checkpoint can run between two cron samples. Start a new
            // fast streak afterwards, even if this observation is unknown.
            fs.unlink(FAST_FAILURES);
            execution_deadline = mono + 12;
            let selected = actual_selection(state), active = filter(state.nodes,n=>n.id==selected)[0];
            let current = observed({...state,selected_id:selected},active,now,h.records,policy_config(),selected);
            if (actual_selection(state) == selected) {
                record_uptime(active,now,current?.ok ?? null);
                track_control(h, selected, current, now, cfg('priority_recovery','1') == '1');
                h.at = now; h.mono = mono;
                save(path,h);
                status_update({control:{selected_id:selected,ok:current?.ok,at:now,failures:current?.failures ?? 0,
                    basis:'HTTPS_CONTROL_ENDPOINT',delay:current?.delay}});
            }
        }
    } catch (e) { /* An unavailable control API must not corrupt manual results. */ }
    execution_deadline = deadline;
}
function quality_context(node, direct) {
    if (direct) return canonical(['direct-v1',speed_context()]);
    return canonical([node.outbound,health_endpoint(),speed_context(),cfg('upload_url',''),cfg('ping_ip','1.1.1.1')]);
}
function supports_long_download() {
    return speed_endpoint(4194304) != speed_endpoint(8388608);
}
function compare_channels(request) {
    let extended = request.extended ?? false;
    if (type(extended) != 'bool' || (extended && !supports_long_download())) die('invalid_settings');
    if (type(request.id) != 'string' || type(request.upload) != 'bool') die('invalid_settings');
    let state = state_seed(), selected = actual_selection(state);
    if (selected != request.id) die('selection_changed');
    let active = filter(state.nodes,n=>n.id==selected)[0];
    let limit = number('speed_bytes',4194304,262144,16777216);
    if (type(request.speed_bytes) != 'int' || request.speed_bytes != limit) die('speed_cap_changed');
    let direct = request.direct_bytes != null;
    if (direct && (request.direct_bytes !== quality.DIRECT_BUDGET || extended || request.upload ||
        limit < 4194304 || !supports_long_download())) die('invalid_settings');
    let cap = quality.download_cap(limit, extended);
    let path = TMP + '/quality.json', last = load(path,{}), tests = active_tests(state.nodes);
    if (recent_sample(last.started_at,time(),59) || manual_cooldown(tests[selected],time()) ||
        auto_cooldown(selected,load(TMP + '/auto-speed.json'))) die('speed_cooldown');
    if (!speed_probe_ready()) die('router_busy');
    let yielded = false;
    let cancelled = () => fs.stat(TMP + '/cancel-' + request.token) != null;
    let options = {extended,ping_ip:cfg('ping_ip','1.1.1.1'),control_url:health_endpoint(),speed_url:speed_endpoint(cap),
        upload_url:request.upload ? cfg('upload_url','') : '',cap,seconds:min(number('speed_seconds',6,2,15),6),
        outbound:active.outbound,start:start_probe,stop:stop_probe,account:account_transfer,
        cancelled:()=>{
            if (!cancelled()) control_checkpoint(state);
            if (priority_waiting()) yielded = true;
            return yielded || cancelled();
        }};
    if (direct) {
        options.direct_bytes = quality.DIRECT_BUDGET;
        options.follow_url = speed_endpoint(quality.DIRECT_BUDGET - cap);
        options.ping_ip = '';
    }
    if (request.upload && !options.upload_url) die('invalid_settings');
    quality.validate_quality(options);
    if (actual_selection(state) != selected) die('selection_changed');
    let receipt = {token:request.token,kind:'quality',state:'running',done:0,total:1,started_at:time()};
    fs.writefile(JOB + '/batch-token',request.token + '\n');
    batch_receipt(receipt);
    last.started_at = receipt.started_at;
    save(path,last);
    if (!direct) {
        tests[selected] ??= {};
        tests[selected].speed_started_at = receipt.started_at;
        save(TMP + '/tests.json',tests);
    }
    let result = quality.run_quality(options);
    control_checkpoint(state);
    if (cancelled()) receipt.state = 'cancelled';
    else if (yielded) { receipt.state = 'failed'; receipt.error = 'priority_waiting'; }
    else {
        if (actual_selection(state) != selected) die('selection_changed');
        receipt.state = 'finished'; receipt.done = 1;
        result.at = time(); result.id = selected;
        save(path,{started_at:receipt.started_at,context:quality_context(active,direct),data:result});
        receipt.quality = result;
    }
    receipt.finished_at = time(); batch_receipt(receipt);
}
function probe_unreachable(code, metrics) {
    // Transport failures before any HTTP response. A rejected certificate,
    // unexpected status or incomplete body does not imply a dead proxy.
    return !int(metrics.http_code) && index([5,6,7,28,35,52,55,56,97], code) >= 0;
}
function batch(request) {
    if (type(request.ids) != 'array' || !length(request.ids) || length(request.ids) > 128 ||
        type(request.kinds) != 'array' || !length(request.kinds) || length(request.kinds) > 3) die('invalid_settings');
    let seen = {};
    for (let id in request.ids) {
        if (type(id) != 'string' || !match(id, /^[a-f0-9]{64}$/) || seen[id]) die('invalid_settings');
        seen[id] = true;
    }
    seen = {};
    for (let kind in request.kinds) {
        if (index(['latency', 'service', 'speed'], kind) < 0 || seen[kind]) die('invalid_settings');
        seen[kind] = true;
    }
    let cap = number('speed_bytes', 4194304, 262144, 16777216);
    if (seen.speed && request.speed_bytes != cap) die('speed_cap_changed');
    let state = state_seed(); actual_selection(state);
    let nodes = map(request.ids, id => filter(state.nodes, n => n.id == id)[0]);
    for (let node in nodes) if (!node) die('unknown_node');
    if (!speed_probe_ready()) die('router_busy');
    let contract = seen.service ? service_contract() : null;
    let health_url = health_endpoint(); if (seen.latency) check_url(health_url);
    let speed_url = speed_endpoint(cap);
    if (seen.speed) check_url(speed_url);
    let service_key = seen.service ? canonical(contract) : null;
    let tests = active_tests(state.nodes), jobs = [], speed_jobs = [], completed = {}, errors = {};
    let receipt = { token: request.token, state: 'running', done: 0, total: length(nodes), started_at: time(), errors,
        successful:0, failed:0, skipped:0, remaining:length(nodes)*length(request.kinds) };
    if (seen.latency && length(nodes) > 1 && length(nodes) == length(state.nodes))
        receipt.ranking = { speed: !!seen.speed, service: !!seen.service };
    let auto_progress = seen.speed ? load(TMP + '/auto-speed.json') : null;
    if (seen.latency) receipt.latency = {};
    if (length(nodes) == 2) receipt.pair = {};
    fs.writefile(JOB + '/batch-token', request.token + '\n');
    let deadline = int(split(fs.readfile('/proc/uptime'), ' ')[0]) + 210;
    fs.writefile(JOB + '/deadline', deadline + '\n');
    batch_receipt(receipt);
    for (let i = 0; i < length(nodes); i++) {
        let node = nodes[i], proxy = 'http://127.0.0.1:' + (16902 + i);
        completed[node.id] = 0;
        for (let kind in request.kinds) {
            let job = { key: i + '-' + kind, kind, node };
            if (kind == 'speed') {
                if (manual_cooldown(tests[node.id],time()) || auto_cooldown(node.id,auto_progress)) {
                    receipt.skipped++; receipt.remaining--;
                    errors[node.id] ??= {}; errors[node.id].speed = 'speed_cooldown'; completed[node.id]++;
                    continue;
                }
                batch_curl(job.key, proxy, speed_url, number('speed_seconds', 6, 2, 15), cap, '/dev/null');
                push(speed_jobs, job);
            } else if (kind == 'service') {
                batch_curl(job.key, proxy, contract.endpoint, 8, 524288, JOB + '/' + job.key + '.body'); push(jobs, job);
            } else {
                batch_curl(job.key, proxy, health_url, number('probe_timeout_seconds',5,1,5), 65536, '/dev/null'); push(jobs, job);
            }
        }
    }
    receipt.done = length(filter(nodes, n => completed[n.id] == length(request.kinds)));
    let dirty = 0, last_flush = monotime(), unreachable = {};
    let flush = () => {
        if (!dirty) return;
        flush_traffic();
        save(TMP + '/tests.json', tests);
        dirty = 0; last_flush = monotime();
        batch_receipt(receipt);
    };
    let consume = (job, metrics, code) => {
        let node = job.node, item = tests[node.id] ?? {}, result;
        account_transfer(metrics);
        if (job.kind == 'latency') {
            write_latency_test(item, node, latency_result(metrics, code), 'isolated', health_url, time());
        } else if (job.kind == 'service') {
            result = service_sample(metrics, code, fs.readfile(JOB + '/' + job.key + '.body', 524289) ?? '', contract.expected, contract.mime, contract.markers);
            result.at = time(); result.context = service_key; result.profile_signature = canonical(node.outbound);
            write_service_test(item, result); fs.unlink(JOB + '/' + job.key + '.body');
        } else {
            result = sample(metrics, code, cap, 262144, SPEED_MIN_SECONDS);
            write_speed_test(item, node, result, time());
        }
        if (receipt.ranking) item.batch_token = receipt.token;
        tests[node.id] = item; dirty++;
        let failure = job.kind == 'latency' ? item.latency_error : result.error;
        if (failure) {
            errors[node.id] ??= {}; errors[node.id][job.kind] = failure;
            if (job.kind != 'speed' && probe_unreachable(code, metrics))
                unreachable[node.id] = (unreachable[node.id] ?? 0) + 1;
            receipt.failed++;
        } else receipt.successful++;
        receipt.remaining--;
        if (job.kind == 'latency') receipt.latency[node.id] = item.latency ?? null;
        // A two-node retest must only compare values from this exact job.
        // Another tab or a health task may already have updated tests.json.
        if (receipt.pair && !failure) {
            let pair = receipt.pair[node.id] ??= {};
            if (job.kind == 'latency') pair.delay = item.latency;
            else if (job.kind == 'service') pair.service_ok = result.ok;
            else { pair.mbps = result.mbps; pair.short_sample = !!result.short_sample; }
        }
        completed[node.id]++;
        if (completed[node.id] == length(request.kinds)) receipt.done++;
        if (dirty >= 8 || job.kind == 'speed' || monotime() - last_flush >= 0.4) flush();
    };
    let missing = 0, yielded = false;
    if (length(jobs) || length(speed_jobs)) {
        start_probe_set(map(nodes, n => n.outbound));
        let chunks = (queue, speed, handler) => {
            for (let i = 0; i < length(queue); ) {
                if (monotime() >= deadline || fs.stat(TMP + '/cancel-' + request.token)) break;
                if (yielded || priority_waiting()) { yielded = true; break; }
                let slots = speed ? 1 : light_probe_slots(available_memory_kib(), length(queue) - i);
                let processed = batch_pool(queue, i, slots, speed, handler);
                flush(); control_checkpoint(state);
                if (!processed) break;
                i += processed;
            }
        };
        chunks(jobs, false, consume);
        // Only this batch's two independent endpoints may suppress a download.
        // Leave the previous speed and cooldown intact when no worker ran.
        if (length(nodes) > 1 && seen.latency && seen.service && health_url != contract.endpoint &&
            !yielded && monotime() < deadline && !fs.stat(TMP + '/cancel-' + request.token)) {
            speed_jobs = filter(speed_jobs, job => {
                let id = job.node.id;
                if (unreachable[id] != 2) return true;
                errors[id].speed = 'speed_unreachable';
                receipt.skipped++; receipt.remaining--; completed[id]++; receipt.done++;
                return false;
            });
        }
        // Stamp only speed attempts that are actually dispatched, in the worker.
        chunks(speed_jobs, true, (job, metrics, code) => {
            let item = tests[job.node.id] ?? {};
            item.speed_started_at = int(trim(fs.readfile(JOB + '/' + job.key + '.started') ?? '' + time()));
            tests[job.node.id] = item; consume(job, metrics, code);
        });
        missing = receipt.remaining;
    }
    stop_probe();
    receipt.done = length(filter(nodes, n => completed[n.id] == length(request.kinds)));
    receipt.state = fs.stat(TMP + '/cancel-' + batch_request.token) ? 'cancelled' : missing ? 'failed' : 'finished';
    receipt.error = missing && receipt.state != 'cancelled' ? (yielded ? 'priority_waiting' : 'batch_timeout') : null;
    receipt.finished_at = time(); batch_receipt(receipt);
}
function visible_test(node, value, endpoint, speed_key, service_key, now) {
    let profile = canonical(node.outbound), test = type(value)=='object' ? { ...value } : {};
    let latency_current = same_latency_context(test, profile, endpoint);
    let speed_current = test.profile_signature == profile && test.speed_context == speed_key;
    if (!latency_current || !test.latency_error) delete test.latency_ok_at;
    if (!speed_current || !test.error) delete test.speed_ok_at;
    test.speed_next_at = (test.speed_started_at ?? test.at) ? (test.speed_started_at ?? test.at) + 60 : 0;
    test.latency_expired = latency_current && !recent_sample(test.latency_at, now, 900);
    test.speed_expired = speed_current && !recent_sample(test.at, now, 1800);
    test.latency_stale = !latency_current || test.latency_expired;
    test.speed_stale = !speed_current || test.speed_expired;
    for (let kind in ['speed','latency']) {
        let summary = !test[kind + '_stale'] && measurement_summary(test,kind,now);
        if (summary) test[kind + '_summary'] = summary;
        else delete test[kind + '_summary'];
        delete test[kind + '_history'];
    }
    test.latency_method = test.latency_basis;
    if (test.service && (service_key == null || test.service.context != service_key)) {
        // Keep the stale marker for older clients without reporting a different service's response.
        test.service = { stale: true, expired: false };
        delete test.service_ok_at;
    } else if (test.service) {
        test.service = { ...test.service };
        let current = test.service.profile_signature == profile;
        if (!current || test.service.ok) delete test.service_ok_at;
        test.service.expired = current && !recent_sample(test.service.at, now, 1800);
        test.service.stale = !current || test.service.expired;
        delete test.service.profile_signature; delete test.service.context; delete test.service.configuration_hash;
    }
    delete test.batch_token;
    delete test.latency_profile_signature; delete test.profile_signature; delete test.latency_basis;
    delete test.latency_endpoint; delete test.latency_dns; delete test.latency_timeout; delete test.speed_context;
    return test;
}
// A finished measurement is advice only. Never invoke the selector from a batch or a status poll.
function batch_recommendation(batch, nodes, tests, active, applied, pending, settings, now) {
    let kinds = batch?.ranking;
    if (!kinds || !settings || batch.state != 'finished' || batch.remaining || batch.total != length(nodes) ||
        !recent_sample(batch.finished_at, now, 900)) return null;
    let excluded = automatic_exclusions(settings, applied, pending), metrics = {};
    let skipped = { excluded:0, unreachable:0, latency:0, service:0, speed:0 };
    for (let node in nodes) {
        let id = node.id, test = node.test, raw = tests[id];
        // Do not mix a completed comparison with a different roster, probe context or a later test.
        if (raw?.batch_token != batch.token || test.latency_stale || test.latency_method != 'isolated') return null;
        // Count each omitted server once, even when multiple probes failed.
        let errors = batch.errors?.[id];
        if (!automatic_allowed(node, excluded)) skipped.excluded++;
        else if (errors?.speed == 'speed_unreachable') skipped.unreachable++;
        else if (errors?.latency || test.latency_error || !nonnegative_measurement(test.latency)) skipped.latency++;
        else if (kinds.service && (errors?.service || !test.service?.ok || test.service.stale)) skipped.service++;
        else if (errors || (kinds.speed && (test.speed_stale || test.error || !(test.mbps > 0)))) skipped.speed++;
        else metrics[id] = ranking_sample(raw, now, kinds.speed);
    }
    let winner = best_result(nodes, metrics, kinds.speed, active);
    if (!winner) return null;
    let runner = best_result(filter(nodes, n => n.id != winner.id), metrics, kinds.speed, active);
    return { id: winner.id, ...metrics[winner.id], compared: length(keys(metrics)), total: length(nodes), skipped,
        at: batch.finished_at, service: !!kinds.service, active_id: active, active: metrics[active],
        runner_up_id: runner?.id, runner_up: runner ? metrics[runner.id] : null };
}
function public_status() {
    // The worker writes its receipt after publishing the subscription state.
    // Read it first so an old snapshot can never be paired with a new receipt.
    let token = ARGV[1] ?? '', valid_token = match(token, /^[a-f0-9]{64}$/);
    let fetch_result = valid_token ? load(TMP + '/fetch-result-' + token + '.json', null) : null;
    let apply_result = valid_token ? load(TMP + '/apply-result-' + token + '.json', null) : null;
    let state = load(BASE + '/state.json', {}), pending = load(BASE + '/pending.json'), status = load(TMP + '/status.json', {});
    let snapshot = {};
    status.compatibility = compatibility_status(snapshot);
    status.progress_supported = true;
    // Legacy field describes Selector access only; never a global operation gate.
    status.compatible = status.compatibility.capabilities.selector.available;
    if (status.error == 'incompatible') delete status.error;
    status.subscription_configured = length(subscription_urls(ctx)) > 0;
    try { status.import_summary = import_summary(); }
    catch (e) { status.import_summary = null; }
    let service_url = cfg('service_url', 'https://web.telegram.org/k/');
    status.service_name = match(service_url, /^https:\/\/web\.telegram\.org\//) ? 'Telegram Web' : match(service_url, /^https:\/\/([^\/]+)/)?.[1] ?? 'Проверка HTTPS';
    status.fetch_result = fetch_result;
    status.apply_result = apply_result;
    let latest_batch = status.batch;
    if (valid_token) status.batch = load(TMP + '/batch-' + token + '.json');
    let tests = latency_tests();
    status.speed_next_at = 0; // Retained RPC field: there is no global speed cooldown.
    let selection = selection_journal();
    status.preferred_id = selection.preferred_id ?? state.selected_id;
    status.selection_origin = selection.origin ?? 'unmigrated';
    status.recovery = load(TMP + '/recovery-v2.json', {});
    let settings = committed_settings(), best_latency = best_latency_enabled(settings), auto_speed = auto_speed_enabled(settings);
    let compare_speed = best_latency && auto_speed, policy_settings = compare_speed ? settings : ctx;
    status.enabled = cfg('enabled', '0', policy_settings) == '1';
    // The high-latency rule only runs after recovery is enabled, outside best-server mode.
    let high_latency = status.enabled && !best_latency && cfg('priority_recovery', '1', policy_settings) == '1' &&
        cfg('latency_enabled', '0', policy_settings) == '1';
    status.policy = { ...planned_rules(settings), latency_enabled: high_latency, best_latency_enabled: best_latency,
        verify_switch_enabled: settings?.get('podkop_tools','main','verify_switch_enabled') == '1',
        auto_speed_enabled: auto_speed, auto_speed_full: full_speed_enabled(settings),
        auto_select_hour: cfg('auto_select_hour', 'anytime', settings),
        auto_select_window_open: timed_selection(selection, settings, time()).allowed,
        cooldown_until: (selection.last_switch ?? 0) + number('cooldown_seconds', 600, 0, 86400, policy_settings) };
    try { status.speed_bytes = number('speed_bytes', 4194304, 262144, 16777216); }
    catch (e) {
        if (!compare_speed || e.message != 'invalid_settings') die(e.message);
        // Keep the auto-speed diagnosis readable even if a download limit is invalid.
        status.speed_bytes = 4194304;
    }
    status.selected_id = state.selected_id; status.last_apply = state.last_apply;
    if (!compare_speed || !status.enabled) status.auto_speed = null;
    if (status.auto_speed?.reason == 'survey_pending' &&
        (!status.policy.auto_speed_full || !status.policy.auto_select_window_open ||
            !recent_sample(status.auto_speed.at, time(), 3600)))
        status.auto_speed = status.policy.auto_speed_full ? { reason: 'survey_interrupted' } : null;
    status.pending = pending != null; status.count = length(state.nodes ?? []); status.pending_count = length(pending?.nodes ?? []);
    let window_hour = cfg('apply_hour', '3', settings);
    status.pending_window_hour = pending && settings?.get('podkop_tools','main','enabled') == '1' &&
        cfg('apply_policy', 'manual', settings) == 'window' && match(window_hour, /^(0?[0-9]|1[0-9]|2[0-3])$/)
        ? int(window_hour) : null;
    status.pending_version = pending?.source_hash;
    status.pending_stale = pending != null && !current_pending(pending);
    status.pending_confirmable = pending_confirmable(pending);
    status.pending_version_at = pending?.first_seen;
    status.pending_verified_at = pending?.verified_at;
    let series = load(BASE + '/change-series.json');
    status.pending_series_started_at = series?.started_at;
    status.pending_deadline_at = series?.started_at && cfg('apply_policy', 'manual') == 'window' ?
        series.started_at + number('max_defer_hours', 24, 1, 168) * 3600 : null;
    let group = snapshot.group, chosen = null;
    if (status.compatible && group) {
        chosen = (state.nodes ?? [])[index(group.all, group.now)]?.id;
        if (chosen) status.selected_id = chosen;
    } else status.runtime_available = false;
    // The native selector can move before health has reconciled the journal.
    // The saved preference is independent of the last confirmed live choice.
    status.last_switch_reason = chosen && chosen === selection.selected_id ? selection.reason : null;
    let at = selection.last_switch, reason = status.last_switch_reason;
    status.last_switch_at = type(at) == 'int' && at > 0 && at <= time() &&
        index(['selected','best_latency','verified_return','latency','failback','outage','external','restored_manual',
               'restored_eligible','applied','profile_update','recovered','rolled_back'], reason) >= 0 ? at : null;
    if (status.control && status.control.selected_id != status.selected_id) status.control = null;
    status.hold = active_hold(status.selected_id);
    let endpoint = health_endpoint();
    if (status.control) {
        try {
            if (load(TMP + '/health-v2.json')?.endpoint != endpoint) status.control = null;
        } catch (e) { status.control = null; }
    }
    let service_key = service_context(), speed_key = speed_context(), now = time();
    let quarantines = return_deadlines(state, status.policy, now);
    let source_groups = {}, next_source_group = 1, source_order = state.source_order;
    status.nodes = map(state.nodes ?? [], n => {
        let test = visible_test(n, tests[n.id] ?? {}, endpoint, speed_key, service_key, now);
        // Expose only an ordinal. Older applied lists still group by first occurrence.
        let source_key = n.source_key;
        let source_group = null;
        if (type(source_key) == 'string' && match(source_key, /^[a-f0-9]{64}$/)) {
            if (type(source_order) == 'object') source_group = source_order[source_key] ?? null;
            else {
                if (!source_groups[source_key]) source_groups[source_key] = next_source_group++;
                source_group = source_groups[source_key];
            }
        }
        return { id: n.id, name: public_label(n.name), source_group, selected: n.id == status.selected_id,
            quarantine_until: quarantines[n.id], test };
    });
    status.recommendation = batch_recommendation(latest_batch, status.nodes, tests, status.selected_id,
        state.nodes ?? [], pending?.nodes, settings, now);
    status.quality_long_supported = supports_long_download();
    status.quality_direct_supported = status.quality_long_supported && status.speed_bytes >= 4194304;
    status.quality_upload_enabled = !!cfg('upload_url','');
    try {
        let report = load(TMP + '/quality.json');
        if (report?.data) {
            let node = filter(state.nodes ?? [],n=>n.id==status.selected_id)[0];
            status.quality = report.data;
            status.quality.stale = !status.compatible || !node || node.id != report.data.id ||
                report.context != quality_context(node,report.data.direct_only) || !recent_sample(report.data.at,now,1800);
        }
    } catch (e) { /* Optional cache. */ }
    let lock = fs.open(TMP + '/job.lock','r');
    status.busy = lock ? !lock.lock('xn') : false;
    if (lock) lock.close();
    status.survey = visible_survey(state, pending, settings, status, now);
    status.decisions = decisions(now);
    if (status.auto_speed?.reason == 'survey_pending' && status.survey?.reason == 'interrupted')
        status.auto_speed = { reason:'survey_interrupted' };
    status.subscription_progress = status.busy ? subscription_progress() : null;
    if (token && status.subscription_progress && trim(fs.readfile(JOB + '/subscription-token') ?? '') != token)
        status.subscription_progress = null;
    return status;
}
function task_log(result) {
    if (index(['check', 'health', 'due'], ARGV[0]) < 0) return;
    try {
        let s = load(TMP + '/status.json', {}), state = load(BASE + '/state.json', {});
        if (ARGV[0] == 'health' && result == 'ok' && s.state == 'control_checked') return;
        if (ARGV[0] == 'check' && result == 'ok' && s.fetch_stage_error) result = s.fetch_stage_error;
        run(['logger', '-t', 'podkop-tools', sprintf('task=%s result=%s state=%s servers=%d pending=%s',
            ARGV[0], result, s.state ?? 'unknown', length(state.nodes ?? []), fs.stat(BASE + '/pending.json') ? 'yes' : 'no')]);
    } catch (e) { /* Diagnostics cannot turn a committed operation into a failure. */ }
}

// A manual check describes the router, not the browser or a selected proxy.
// Only pin a public IPv4 address or Podkop's FakeIP range to the HTTPS request.
function site_address_kind(ip) {
    if (!match(ip, /^(0|[1-9][0-9]{0,2})(\.(0|[1-9][0-9]{0,2})){3}$/)) return null;
    let bytes = map(split(ip, '.'), part => int(part, 10));
    if (length(filter(bytes, byte => byte > 255))) return null;
    let a = bytes[0], b = bytes[1], c = bytes[2];
    if (a == 198 && (b == 18 || b == 19)) return 'fakeip';
    if (a == 0 || a == 10 || a == 127 || a >= 224 ||
        (a == 100 && b >= 64 && b < 128) || (a == 169 && b == 254) ||
        (a == 172 && b >= 16 && b < 32) || (a == 192 && b == 168) ||
        (a == 192 && b == 0 && (c == 0 || c == 2)) ||
        (a == 198 && b == 51 && c == 100) || (a == 203 && b == 0 && c == 113))
        return 'blocked';
    return 'address';
}
function site_head(site, host, route, seconds) {
    let url = 'https://' + host + (site == 'telegram' ? '/k/' : '/');
    let result = { ok:true, site, at:time(), http_status:null, delay_ms:null, error:null };
    let transfer = run(['/usr/bin/curl', '--disable', '--silent', '--head', '--globoff',
        '--proto', '=https', ...route, '--max-redirs', '0', '--connect-timeout', '2',
        '--max-time', sprintf('%.2f', seconds ?? 3), '--output', '/dev/null', '--write-out', '%{http_code} %{time_starttransfer}', url]);
    result.curl_code = transfer.code;
    let fields = split(transfer.out, ' ');
    if (match(fields[0], /^[1-5][0-9]{2}$/)) result.http_status = int(fields[0], 10);
    result.error = transfer.code || !result.http_status ? transfer_error(transfer.code, result.http_status) : null;
    // Round integer microseconds to avoid half-ms float errors.
    if (!result.error && match(fields[1] ?? '', /^[0-9]+\.[0-9]{6}$/)) {
        let micros = int(replace(fields[1], '.', ''), 10);
        result.delay_ms = int((micros + 500) / 1000);
    }
    return result;
}
// Shared by the site tile and "check all". Leave room for DNS and startup
// under the seven-second watchdog. Never retry an HTTP refusal or TLS error.
function router_site_samples(site, host, addresses) {
    let deadline = monotime() + 4.5, ip = addresses[0], attempts = 0;
    let delays = [], reply, success, retry_error, minimum = 1;
    while (attempts < 3) {
        let seconds = min(3, deadline - monotime());
        if (seconds < minimum) break;
        attempts++;
        reply = site_head(site, host, ['--noproxy', '*', '--resolve', host + ':443:' + ip], seconds);
        if (reply.error) {
            if (reply.http_status || index(['transfer_timeout','connect_failed'], reply.error) < 0)
                return { ...reply, attempts, samples:length(delays), retry_error };
            if (retry_error) break;
            retry_error = reply.error;
            if (!length(delays) && addresses[1]) ip = addresses[1];
            continue;
        }
        if (reply.http_status >= 400 || reply.delay_ms == null)
            return { ...reply, attempts, samples:length(delays), retry_error };
        success = reply;
        push(delays, reply.delay_ms);
        // Avoid creating a timeout by giving a slow site less time than it
        // just needed. Allow a little headroom for normal variation.
        minimum = max(minimum, reply.delay_ms / 1000.0 + 0.25);
    }
    if (!success) return { ...reply, attempts, samples:0, retry_error };
    let stats = sample_summary(delays);
    return { ...success, attempts, samples:stats.count, retry_error,
        delay_ms:int(stats.median + 0.5), min_ms:stats.min, max_ms:stats.max };
}
function site_check(site, via) {
    let hosts = { youtube: 'www.youtube.com', telegram: 'web.telegram.org', x: 'x.com',
        chatgpt: 'chatgpt.com', google: 'www.google.com', instagram: 'www.instagram.com', discord: 'discord.com' };
    if (type(site) != 'string' || !(site in hosts)) return { ok:false, error:'invalid_site' };
    let host = hosts[site];
    if (via != null) {
        let state = load(BASE + '/state.json');
        if (!state) die('state_conflict');
        actual_selection(state);
        let node = filter(state.nodes, n => n.id === via)[0];
        if (!node) die('unknown_node');
        if (!speed_probe_ready()) die('router_busy');
        // One forced HTTP CONNECT proxy, with name resolution at the exit.
        // Never allow an environment NO_PROXY entry to turn this into a direct test.
        let proxy = start_probe(node.outbound);
        if (proxy !== 'http://127.0.0.1:16902') die('probe_start_failed');
        let response = site_head(site, host, ['--proxy', proxy, '--noproxy', '']);
        stop_probe();
        return response;
    }
    let result = { ok:true, site, at:time(), dns:'failed', http_status:null, delay_ms:null, curl_code:null, error:'dns_failed' };
    let dns = run(['/usr/bin/dig', '-r', '+short', '+time=1', '+tries=1', '@127.0.0.1', host + '.', 'A']);
    if (dns.code) return result;
    result.dns = 'no_answer';
    let addresses = [];
    for (let ip in split(dns.out, '\n')) {
        let kind = site_address_kind(ip);
        if (!kind) continue; // dig +short can include CNAMEs
        if (!length(addresses)) {
            if (kind == 'blocked') return { ...result, dns:'address', error:'address_blocked' };
            result.dns = kind;
        }
        // A retry must stay on the original DNS path (FakeIP or public IPv4).
        if (kind == result.dns && ip != addresses[0]) push(addresses, ip);
        if (length(addresses) == 2) break;
    }
    if (!length(addresses)) return result;
    return { ...router_site_samples(site, host, addresses), dns:result.dns };
}

function measurement_finished(kind, id, error) {
    if (index(['latency', 'service', 'speed'], kind) < 0) return;
    let previous = load(TMP + '/status.json', {}).measurement;
    status_update({ measurement: { sequence: (previous?.sequence ?? 0) + 1, kind, id, ok: !error, error } });
}

let command = ARGV[0], id = ARGV[1];
// Read RPC stdin before spawning helpers, which otherwise inherit it.
let source_payload = command == 'source' ? fs.stdin.read(SOURCE_PAYLOAD_LIMIT + 1) : null;
try {
    if (command == 'import-report') {
        try { print(sprintf('%J\n', import_details(id))); }
        catch (e) { print('{"ok":false,"error":"report_unavailable"}\n'); }
        exit(0);
    }
    if (command == 'history-restore') { history_restore(); fs.writefile(TMP + '/history-ready','1'); print('{"ok":true}\n'); exit(0); }
    if (command == 'history') {
        try { print(sprintf('%J\n', journal_report())); }
        catch (e) { print('{"ok":false,"error":"history_unavailable"}\n'); }
        exit(0);
    }
    if (command == 'site-via') {
        if (fs.stat(BASE + '/transaction.json')) die('recovery_required');
        if (!match(id ?? '', /^[a-f0-9]{64}$/)) die('unknown_node');
        execution_deadline = monotime() + 10;
        require_operation(command);
        print(sprintf('%J\n', site_check(ARGV[2], id))); exit(0);
    }
    if (command == 'site-check') {
        try { print(sprintf('%J\n', site_check(id))); }
        catch (e) { print('{"ok":false,"error":"operation_failed"}\n'); }
        exit(0);
    }
    if (command == 'hold') {
        let hold = set_hold(id, ARGV[2]);
        print(sprintf('%J\n', { ok:true, hold })); exit(0);
    }
    if (command == 'uptime') {
        let report;
        try { report = uptime_report(ARGV[1], ARGV[2], time()); }
        catch (e) { report = { ok: false, error: 'history_unavailable' }; }
        print(sprintf('%J\n', report)); exit(0);
    }
    if (command == 'statistics') { try { history_restore(); fs.writefile(TMP + '/history-ready','1'); } catch(e) {} print(sprintf('%J\n', history_query(id, ARGV[2]))); exit(0); }
    if (command == 'history-save') {
        if (cfg('enabled','0') == '1') {
            let now = time();
            history_snapshot(now);
            if (!uptime_snapshot(now)) {
                print('{"ok":false,"error":"history_unavailable"}\n'); exit(1);
            }
        }
        print('{"ok":true}\n'); exit(0);
    }
    if (index(['status','quality','batch','latency','speed','service','health'],command) >= 0)
        ctx = committed_settings() ?? ctx;
    if (command == 'status') { print(sprintf('%J\n', public_status())); exit(0); }
    if (command == 'maintenance') {
        let at = time();
        print(sprintf('%J\n', { ok:true, at, traffic:current_traffic(at), memory:maintenance.memory_snapshot() }));
        exit(0);
    }
    if (command == 'reset-tests') {
        reset_tests();
        print('{"ok":true}\n'); exit(0);
    }
    if (command == 'best-latency-set') {
        set_best_latency(id);
        print(sprintf('%J\n', { ok: true, best_latency_enabled: id == '1' })); exit(0);
    }
    if (command == 'batch' || command == 'quality') {
        try { batch_request = json(id); } catch (e) { die('invalid_settings'); }
        if (type(batch_request?.token) != 'string' || !match(batch_request.token, /^[a-f0-9]{64}$/)) die('invalid_settings');
    }
    let speed_settings_contents = null, fast_settings = null;
    if (command == 'health') {
        let contents = fs.readfile(SETTINGS);
        let settings = committed_settings();
        // One applied config for probe endpoints, limits, thresholds and exclusions.
        // The cursor still loads other UCI packages from their normal locations.
        if (settings) ctx = settings;
        if (contents != null && fast_recovery_enabled(settings)) fast_settings = contents;
        else {
            fs.unlink(FAST_FAILURES);
            if (id == 'fast') { print('{"ok":true,"disabled":true}\n'); exit(0); }
        }
        if (auto_speed_enabled(settings) && best_latency_enabled(settings)) {
            speed_settings_contents = contents ?? '';
        }
    }
    if (index(['check', 'health', 'due'], command) >= 0 && cfg('enabled', '0') != '1') { print('{"ok":true,"disabled":true}\n'); exit(0); }
    if (index(['migrate', 'apply-verified', 'apply-prepared'], command) >= 0 && fs.stat(BASE + '/transaction.json')) die('recovery_required');
    if (fs.stat(BASE + '/transaction.json') && index(['source', 'fetch', 'check'], command) < 0) {
        rollback(); fs.unlink(BASE + '/transaction.json');
        if (command == 'rollback') { print('{"ok":true}\n'); exit(0); }
    }
    if (command == 'health') execution_deadline = monotime() + 15;
    require_operation(command);
    if (command == 'source') {
        if (!source_payload || length(source_payload) > SOURCE_PAYLOAD_LIMIT) die('invalid_url');
        let request; try { request = json(source_payload); } catch (e) { die('invalid_url'); }
        let previous = subscription_urls(ctx);
        let urls = request?.urls ?? [request?.url, ...slice(previous, 1)];
        validate_sources(urls);
        if (canonical(previous) != canonical(urls)) {
            if (!ctx.set(SUBSCRIPTION_CONFIG, 'main', 'url', urls[0])) die('state_write_failed');
            let extra = slice(urls, 1);
            if (length(extra)) {
                if (!ctx.set(SUBSCRIPTION_CONFIG, 'main', 'additional_urls', extra)) die('state_write_failed');
            } else if (length(previous) > 1 && !ctx.delete(SUBSCRIPTION_CONFIG, 'main', 'additional_urls')) die('state_write_failed');
            let pending = BASE + '/pending.json';
            if (fs.stat(pending) && !fs.unlink(pending)) die('state_write_failed');
            if (!ctx.commit(SUBSCRIPTION_CONFIG)) die('state_write_failed');
            fs.chmod('/etc/config/' + SUBSCRIPTION_CONFIG, 0600);
            clear_import_report();
            fs.unlink(BASE + '/change-series.json'); fs.unlink(BASE + '/download.json');
            status_update({ state: 'source_saved', error: null, last_success: null, downloaded_count: null, skipped: null,
                fetch_error: null, fetch_stage_error: null, fetch_path: null, pending: false,
                last_apply_attempt: null, last_apply_error: null, apply_blocked_reason: null, apply_trigger: null });
        }
    }
    else if (command == 'migrate') migrate_state();
    else if (command == 'seed') state_seed();
    else if (command == 'fetch' || command == 'check') fetch();
    else if (command == 'health') check_active(speed_settings_contents, fast_settings, id == 'fast');
    else if (command == 'apply') apply_pending(true, id);
    else if (command == 'apply-prepared') apply_prepared(id);
    else if (command == 'apply-verified') apply_verified(id);
    else if (command == 'due') apply_pending(false);
    else if (command == 'select') { let state = state_seed(); select_node(state, id, 'selected', actual_selection(state)); }
    else if (command == 'speed') speed(id);
    else if (command == 'latency') latency(id);
    else if (command == 'service') service(id);
    else if (command == 'batch') batch(batch_request);
    else if (command == 'quality') compare_channels(batch_request);
    else if (command == 'restore') {
        let state = load(BASE + '/state.json');
        if (state) { selection_state(state, true); }
    }
    else if (command == 'rollback') { rollback(); fs.unlink(BASE + '/transaction.json'); }
    else die('invalid_command');
    stop_probe();
    flush_traffic();
    measurement_finished(command, id, null);
    task_log('ok');
    print('{"ok":true}\n');
} catch (e) {
    stop_probe();
    flush_traffic();
    // Never serialize parser/native/curl exceptions or credentials into diagnostics.
    let known = ['generation_timeout','body_too_large','state_write_failed','budget_exhausted', 'generator_unavailable', 'dependency_missing', 'sing_box_unavailable', 'unsupported_main', 'unsupported_runtime', 'api_unavailable', 'runtime_unavailable', 'state_conflict',
        'uci_changed', 'uci_changed_after_write', 'uci_busy', 'recovery_conflict', 'recovery_required', 'legacy_transaction_requires_recovery', 'invalid_url', 'invalid_settings', 'unknown_node', 'validation_failed', 'generation_failed', 'generated_nodes_mismatch', 'routing_changed',
        'subscription_unavailable_or_invalid', 'subscription_incompatible', 'subscription_server_limit', 'subscription_input_limit', 'fallback_not_verified', 'ambiguous_exclusion', 'unrepresentable_stock_uri',
        'apply_rolled_back', 'rollback_failed', 'rollback_unavailable', 'selection_changed', 'speed_cooldown', 'router_busy', 'probe_start_failed',
        'pending_changed', 'pending_expired', 'selected_endpoint_unreachable', 'candidate_endpoint_unreachable', 'batch_failed', 'speed_cap_changed',
        'no_automatic_server', 'automatic_target_excluded'];
    if (command == 'health' && !fs.stat(BASE + '/transaction.json')) {
        fs.unlink(FAST_FAILURES);
        if (id != 'fast') fs.unlink(TMP + '/health-v2.json');
    }
    let code = index(known, e.message) >= 0 ? e.message : 'operation_failed';
    if (command == 'site-via') { print(sprintf('%J\n', {ok:false, error:code})); exit(0); }
    status_update({ state: 'error', error: code });
    if (batch_request?.token && match(batch_request.token, /^[a-f0-9]{64}$/)) batch_receipt({ token: batch_request.token, state: 'failed', done: 0, total: length(batch_request.ids ?? []), error: code });
    if (command == 'fetch' || command == 'check') status_update({ fetch_error: code, fetch_stage_error: null });
    if (index(['due', 'apply', 'apply-verified', 'apply-prepared'], command) >= 0) status_update({ apply_blocked_reason: code, last_apply_error: code });
    if (index(['fetch','check','due','apply','apply-prepared','apply-verified'], command) >= 0 &&
        index(['pending_expired','pending_changed','unknown_node','invalid_settings','uci_busy'], code) < 0)
        queue_notification('subscription');
    measurement_finished(command, id, code);
    task_log(code);
    print(sprintf('%J\n', { ok: false, error: code })); exit(1);
}

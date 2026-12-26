// SPDX-License-Identifier: GPL-2.0-only
// Manual comparison. Both HTTPS paths use the same local sing-box listener,
// one at a time. ICMP is a separate router observation, never a VLESS metric.
import * as fs from 'fs';
import { sample } from '/usr/libexec/podkop-tools/model.uc';
import { nonnegative_measurement } from '/usr/libexec/podkop-tools/policy.uc';

const JOB = '/tmp/podkop-tools/job';
const CONFIG = JOB + '/quality.cfg', METRICS = JOB + '/quality.metrics';

const NORMAL_MAX = 4194304, LONG_MAX = 8388608;
export const DIRECT_BUDGET = 33554432;

function survey_metric(item) {
    if (!nonnegative_measurement(item?.delay) || !nonnegative_measurement(item?.mbps) || !item.mbps) return null;
    let metric = { delay: item.delay, mbps: item.mbps };
    if (item.short_sample === true) metric.short_sample = true;
    return metric;
}

// Keep the worker's private context and all but the two finalists out of status.
// Closing the window ends a pending survey, never a previously recorded decision.
export function survey_report(survey, stale, interrupted) {
    if (type(survey?.results) != 'object' || !match(survey.active_id ?? '', /^[a-f0-9]{64}$/) ||
        (survey.winner_id != null && !match(survey.winner_id, /^[a-f0-9]{64}$/))) return null;
    for (let key in ['start','at','total','cursor','improvement_ms','improvement_percent'])
        if (type(survey[key]) != 'int' || survey[key] < 0) return null;
    let compared = length(keys(survey.results));
    if (survey.total > 128 || survey.cursor > survey.total || compared > survey.cursor) return null;
    if (survey.quarantined != null && (type(survey.quarantined) != 'int' ||
        survey.quarantined < 0 || survey.quarantined > survey.total)) return null;
    if (survey.bypassed != null && (type(survey.bypassed) != 'int' ||
        survey.bypassed < 0 || survey.bypassed > max(0, compared - 2))) return null;
    for (let value in [survey.active_penalty_percent, survey.winner_penalty_percent])
        if (value != null && (!nonnegative_measurement(value) || value > 50)) return null;
    let reason = survey.reason ?? ((stale || interrupted) ? 'interrupted' : 'pending');
    if (index(['pending','interrupted','unavailable','active_best','margin','unstable',
        'confirmation_failed','unconfirmed','switched','switch_failed','quarantine','stability'],reason) < 0) return null;
    let active = survey.results[survey.active_id], winner = survey.results[survey.winner_id];
    return {
        start: survey.start, at: survey.at, total: survey.total, done: survey.cursor, compared, reason, stale,
        improvement_ms: survey.improvement_ms, improvement_percent: survey.improvement_percent,
        quarantined: survey.quarantined, bypassed: survey.bypassed,
        active_penalty_percent: survey.active_penalty_percent,
        winner_penalty_percent: survey.winner_penalty_percent,
        active_id: survey.active_id, winner_id: survey.winner_id,
        active: survey_metric(active), winner: survey_metric(winner),
        raw_active: survey_metric(active?.raw), raw_winner: survey_metric(winner?.raw),
        confirm_active: survey_metric(survey.confirm_active), confirm_winner: survey_metric(survey.confirm_winner)
    };
};

export function download_cap(limit, extended) {
    return extended ? min(3 * limit, LONG_MAX) : min(limit, NORMAL_MAX);
};

export function validate_quality(options) {
    if (options.extended != null && type(options.extended) != 'bool') die('invalid_settings');
    if (options.direct_bytes != null &&
        (options.direct_bytes !== DIRECT_BUDGET || options.cap !== NORMAL_MAX || options.extended ||
         options.upload_url || options.ping_ip !== '')) die('invalid_settings');
    let maximum = options.extended ? LONG_MAX : NORMAL_MAX;
    if (type(options.cap) != 'int' || options.cap < 262144 || options.cap > maximum ||
        type(options.seconds) != 'int' || options.seconds < 2 || options.seconds > 6)
        die('invalid_settings');
    let ip = options.ping_ip ?? '1.1.1.1';
    if (type(ip) != 'string') die('invalid_settings');
    if (ip != '') {
        let octets = split(ip, '.');
        if (length(octets) != 4) die('invalid_settings');
        for (let n in octets)
            if (!match(n, /^[0-9]{1,3}$/) || int(n) > 255 || '' + int(n) != n) die('invalid_settings');
    }
    let urls = [options.direct_bytes ? options.follow_url : options.control_url, options.speed_url];
    if (options.upload_url != null && options.upload_url != '') push(urls, options.upload_url);
    for (let url in urls) {
        if (type(url) != 'string' || length(url) > 4096 ||
            !match(url, /^https:\/\/(\[[0-9a-fA-F:.]+\]|[a-zA-Z0-9.-]+)(:[0-9]+)?\//) ||
            match(url, /[[:space:][:cntrl:]"\\]/)) die('invalid_url');
    }
};

// BusyBox prints "packets received", iputils prints "received". Missing ping,
// permission errors and an unanswered series should not all look like 100% loss.
export function icmp_stats(text) {
    let summary = match(text, /([0-9]+) packets transmitted, ([0-9]+) (packets )?received/);
    if (!summary || !int(summary[1])) return { error: 'ping_failed' };
    let sent = int(summary[1]), received = int(summary[2]);
    let total = 0, delta = 0, last = null, count = 0;
    for (let line in split(text, '\n')) {
        let item = match(line, /time=([0-9]+(\.[0-9]+)?) ms/);
        if (!item || index(line, 'DUP!') >= 0) continue;
        let ms = +item[1];
        total += ms;
        if (last != null) delta += ms > last ? ms - last : last - ms;
        last = ms;
        count++;
    }
    if (count != received || received > sent) return { error: 'ping_failed' };
    if (!received) return { error: 'ping_no_reply', loss_pct: 100 };
    return { avg_ms: 1.0 * total / count, jitter_ms: count > 1 ? 1.0 * delta / (count - 1) : null,
        loss_pct: (sent - received) * 100.0 / sent };
};

export function download_stats(attempts) {
    let total_bytes = 0, body_seconds = 0.0, complete_metrics = true;
    let rates = [], short_samples = 0, time_limited_samples = 0, error = null;
    for (let item in attempts) {
        if (item.error) { error ??= item.error; continue; }
        push(rates, item.mbps);
        if (item.bytes > 0 && item.seconds > 0) {
            total_bytes += item.bytes;
            body_seconds += item.seconds;
        } else complete_metrics = false;
        if (item.short_sample) short_samples++;
        if (item.limit == 'time') time_limited_samples++;
    }
    sort(rates, (a, b) => a < b ? -1 : a > b ? 1 : 0);
    let samples = length(rates);
    let result = { samples, short_samples, time_limited_samples, error,
        wide_spread: samples > 1 && rates[samples - 1] >= 2 * rates[0] };
    if (samples) {
        // Sum body times only, including valid partial downloads but no failed attempts.
        if (complete_metrics && body_seconds > 0) {
            result.total_bytes = total_bytes;
            result.body_seconds = body_seconds;
            result.aggregate_mbps = total_bytes * 8.0 / body_seconds / 1000000.0;
        }
        result.min_mbps = rates[0];
        result.max_mbps = rates[samples - 1];
        result.mbps = (rates[int((samples - 1) / 2)] + rates[int(samples / 2)]) * 0.5;
    }
    return result;
};

function idle_ping(ip) {
    let proc = fs.popen('LC_ALL=C /bin/ping -4 -c 5 -i 1 -w 6 ' + ip + ' 9>&- 2>/dev/null', 'r');
    if (!proc) return { error: 'ping_failed' };
    let text = proc.read('all') ?? '';
    proc.close();
    return icmp_stats(text);
}

// The shell sees only fixed arguments and a validated IPv4. No endpoint, key
// or response body is passed via argv, persisted in metrics or returned to RPC.
function transfer(proxy, url, seconds, cap, upload, ping_ip, discard) {
    let cfg = 'url = "' + url + '"\nproxy = "' + proxy + '"\nnoproxy = ""\n' +
        'silent\ngloboff\nproto = "=https"\nmax-redirs = 0\nconnect-timeout = 3\n' +
        'max-time = ' + seconds + '\nmax-filesize = ' + cap + '\nheader = "Accept-Encoding: identity"\n';
    if (upload) cfg += 'data-binary = "@-"\nheader = "Content-Type: application/octet-stream"\nheader = "Expect:"\n';
    if (fs.writefile(CONFIG, cfg) != length(cfg) || !fs.chmod(CONFIG, 0600)) die('state_write_failed');
    let command = (upload ? '/usr/bin/head -c 1048576 /dev/urandom | ' : '') +
        '/usr/bin/curl --disable --config ' + CONFIG +
        " -w '%{stderr}%{exitcode} %{http_code} %{size_download} %{time_starttransfer} %{time_total} %{size_upload} %{time_pretransfer}' 2>" + METRICS;
    if (ping_ip) {
        // First bytes received -> send one echo while draining the body. Curl
        // writes the metrics file at transfer completion. Reject late replies.
        command += ' | ( /usr/bin/head -c 8192 >/dev/null; ' +
            '( [ ! -s ' + METRICS + ' ] && reply=$(LC_ALL=C /bin/ping -4 -c 1 -w 2 ' + ping_ip + ') && ' +
            '[ ! -s ' + METRICS + ' ] && echo "$reply" ) & /bin/cat >/dev/null; wait )';
    } else if (!discard && !upload && cap >= 262144) {
        // Drain downloads through the same pipeline on both routes.
        command += ' | ( /usr/bin/head -c 8192 >/dev/null; /bin/cat >/dev/null )';
    } else command += ' >/dev/null';
    let proc = fs.popen('( ' + command + ' ) 9>&- 2>/dev/null', 'r');
    if (!proc) die('process_failed');
    let ping = proc.read('all') ?? '';
    proc.close();
    let fields = split(trim(fs.readfile(METRICS, 256) ?? ''), ' ');
    fs.unlink(CONFIG);
    fs.unlink(METRICS);
    if (length(fields) != 7) return { code: 1, metrics: {} };
    return { code: int(fields[0]), loaded: ping ? icmp_stats(ping).avg_ms : null,
        metrics: { http_code: int(fields[1]), size_download: +fields[2], time_starttransfer: +fields[3],
            time_total: +fields[4], size_upload: +fields[5], time_pretransfer: +fields[6] } };
}

function measure_route(options, proxy, ip, loaded) {
    if (proxy != 'http://127.0.0.1:16902') die('probe_start_failed');
    if (options.cancelled()) return { error: 'cancelled' };
    let check = transfer(proxy, options.control_url, 5, 65536, false, null);
    if (options.account) options.account(check.metrics);
    let attempts = [], planned = options.extended ? 1 : 3;
    for (let i = 0; i < planned && !options.cancelled(); i++) {
        let response = transfer(proxy, options.speed_url, options.seconds, options.cap, false, ip);
        if (options.account) options.account(response.metrics);
        let item = sample(response.metrics, response.code, options.cap, 262144, 0.5);
        push(attempts, item);
        if (!item.error && response.loaded != null) push(loaded, response.loaded);
    }
    let result = download_stats(attempts);
    result.planned = planned;
    if (!check.code && check.metrics.http_code == 204 && check.metrics.time_total > 0)
        result.delay_ms = int(check.metrics.time_total * 1000);
    else result.control_error = 'latency_failed';
    if (options.upload_url && !options.cancelled()) {
        let response = transfer(proxy, options.upload_url, options.seconds, 65536, true, null);
        if (options.account) options.account(response.metrics, true);
        let m = response.metrics, elapsed = m.time_total - m.time_pretransfer;
        // Count only completed POSTs acknowledged by the receiver. This
        // includes response time, unlike time spent filling a local buffer.
        if (!response.code && m.http_code >= 200 && m.http_code < 300 && m.size_upload == 1048576 && elapsed > 0)
            result.upload_mbps = m.size_upload * 8.0 / elapsed / 1000000.0;
        else result.upload_error = 'upload_failed';
    }
    return result;
}

// The direct test has its own explicit budget. Discard curl output without
// a second reader. The two requests use separate connections.
function direct_test(options) {
    let attempts = [], proxy;
    if (options.cancelled()) return { error:'cancelled' };
    try {
        proxy = options.start({type:'direct'});
        if (proxy != 'http://127.0.0.1:16902') die('probe_start_failed');
        for (let url in [options.speed_url, options.follow_url]) {
            if (options.cancelled()) break;
            let cap = length(attempts) ? DIRECT_BUDGET - NORMAL_MAX : NORMAL_MAX;
            let response = transfer(proxy, url, options.seconds, cap, false, null, true);
            if (options.account) options.account(response.metrics);
            let item = sample(response.metrics, response.code, cap, 262144, 0.5);
            push(attempts, item);
            if (item.error || response.code || !item.short_sample || item.bytes != cap) break;
        }
    } catch (e) {
        push(attempts, {error:proxy ? 'speed_failed' : 'probe_start_failed'});
    }
    options.stop();
    return { ...download_stats(attempts), attempts };
}

export function run_quality(options) {
    validate_quality(options);
    if (options.direct_bytes) return { direct_only:true, direct:direct_test(options) };
    let ip = options.ping_ip ?? '1.1.1.1', loaded = [];
    let report = { extended: !!options.extended, ping: ip && !options.cancelled() ? idle_ping(ip) : null };
    for (let route in ['direct', 'proxy']) {
        if (options.cancelled()) break;
        let proxy;
        try {
            proxy = options.start(route == 'direct' ? { type: 'direct' } : options.outbound);
            report[route] = measure_route(options, proxy, route == 'direct' ? ip : null, loaded);
        } catch (e) {
            report[route] = { planned: options.extended ? 1 : 3, error: proxy ? 'speed_failed' : 'probe_start_failed' };
        }
        options.stop();
    }
    if (report.ping) {
        report.ping.loaded_samples = length(loaded);
        if (length(loaded)) {
            let sum = 0.0;
            for (let ms in loaded) sum += ms;
            report.ping.loaded_ms = sum / length(loaded);
        } else report.ping.loaded_error = 'insufficient_sample';
    }
    return report;
};

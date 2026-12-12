// SPDX-License-Identifier: GPL-2.0-only
// The only periods retained are the current UTC day and month. Never expose
// arbitrary fields from the optional RAM cache in the diagnostics response.
import * as fs from 'fs';

function period(previous, key, since, start) {
    let active = type(previous) == 'object' && previous.key === key;
    let valid = since != null && active && type(previous.down) == 'int' && previous.down >= 0 &&
        type(previous.up) == 'int' && previous.up >= 0;
    let result = valid ? { key, down: previous.down, up: previous.up, partial: previous.partial !== false }
        : { key, down: 0, up: 0, partial: !since || since > start || active };
    // After a backward date change we cannot restore either discarded
    // bucket. Remember only the latest affected key until the clock catches up.
    let latest = type(previous?.rewound_from) == 'int' ? previous.rewound_from : previous?.key;
    if (type(latest) == 'int' && latest > key) {
        result.rewound_from = latest;
        result.partial = true;
    } else if (latest == key && !active) result.partial = true;
    return result;
}

export function traffic_periods(saved, now) {
    let date = gmtime(now);
    let month = date.year * 100 + date.mon, day = month * 100 + date.mday;
    let since = type(saved?.since) == 'int' && saved.since > 0 && saved.since <= now ? saved.since : null;
    let midnight = now - now % 86400;
    return { since,
        day: period(saved?.day, day, since, midnight),
        month: period(saved?.month, month, since, midnight - (date.mday - 1) * 86400) };
};

// Use the measured payload, including partial transfers and error bodies.
// The two counters are independent: a failed POST may have no response.
export function account(usage, metrics, upload) {
    for (let key in ['down', 'up']) {
        let size = key == 'down' ? metrics?.size_download : upload ? metrics?.size_upload : 0;
        if ((type(size) == 'int' || type(size) == 'double') && size >= 0 && int(size) == size) {
            usage.day[key] += int(size);
            usage.month[key] += int(size);
        } else usage.day.partial = usage.month.partial = true;
    }
};

const BIN = '/usr/libexec/podkop-tools/', JOB = '/tmp/podkop-tools/job/';

export function process_kind(args) {
    let exe = args[0];
    if (exe == '/usr/bin/sing-box' || exe == 'sing-box') {
        if (args[1] == 'run' && args[2] == '-c') {
            if (args[3] == JOB + 'probe.json') return 'probe_kib';
            if (args[3] == '/etc/sing-box/config.json') return 'main_kib';
        }
        return null;
    }
    for (let arg in args) {
        if (arg == BIN + 'backend.uc' || arg == BIN + 'task' || arg == BIN + 'probe-worker' ||
            arg == BIN + 'generate' || arg == '/usr/libexec/rpcd/podkop-tools' ||
            (exe == '/usr/bin/curl' && index(arg, JOB) == 0)) return 'toolkit_kib';
    }
    return null;
};

// Only invoked on request. Sum PSS where supported, otherwise report RSS
// for the entire snapshot so shared pages aren't mixed across methods.
export function memory_snapshot() {
    let rss = { toolkit_kib: 0, probe_kib: 0, main_kib: 0 }, pss = { ...rss };
    let has_pss = true;
    for (let pid in fs.lsdir('/proc') ?? []) {
        if (!match(pid, /^[0-9]+$/)) continue;
        let proc = '/proc/' + pid + '/';
        let args = fs.readfile(proc + 'cmdline', 512);
        if (!args) continue;
        let kind = process_kind(split(args, '\x00'));
        if (!kind) continue;
        let resident = match(fs.readfile(proc + 'status', 4096) ?? '', /VmRSS:[[:space:]]+([0-9]+)/);
        if (!resident) continue;  // short-lived child has already exited
        rss[kind] += int(resident[1]);
        let shared = match(fs.readfile(proc + 'smaps_rollup', 1024) ?? '', /\nPss:[[:space:]]+([0-9]+)/);
        if (shared) pss[kind] += int(shared[1]);
        else has_pss = false;
    }
    if (!rss.toolkit_kib) return { method: 'unknown', toolkit_kib: null, probe_kib: null, main_kib: null };
    return has_pss ? { ...pss, method: 'pss' } : { ...rss, method: 'rss' };
};

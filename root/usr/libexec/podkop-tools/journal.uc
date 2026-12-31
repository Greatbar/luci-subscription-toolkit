// SPDX-License-Identifier: GPL-2.0-only
// Bounded, boot-local history. Never store outbounds or subscription URLs here.
import { canonical, normalized_outbound, public_label } from '/usr/libexec/podkop-tools/model.uc';

// Include old entries and pending changes created before label validation.
export function public_history(report) {
    for (let item in report.switches) {
        item.from_name = public_label(item.from_name);
        item.to_name = public_label(item.to_name);
    }
    for (let row in [...report.changes, report.preview]) {
        if (!row) continue;
        for (let key in ['added','removed','changed'])
            if (type(row[key]) == 'array') row[key] = map(row[key], public_label);
    }
    return report;
};

export function active_hold(pin, selected, uptime, now) {
    if (!selected || pin?.id !== selected || type(pin.deadline) != 'int') return null;
    let remaining = pin.deadline - uptime;
    if (remaining <= 0 || remaining > 43200) return null;
    return { id: selected, until: now + remaining };
};

// Use IDs assigned by reconciliation. Equal display names alone must not join
// profiles across providers or imply that a removed profile was renamed.
export function changes(previous, incoming, held) {
    let before = {}, after = {}, added = [], removed = [], changed = [];
    for (let node in previous) before[node.id] = node;
    for (let node in incoming) {
        after[node.id] = true;
        let old = before[node.id];
        if (!old) push(added, node.name);
        else if (old.name !== node.name) push(changed, old.name + ' → ' + node.name);
        else if (canonical(normalized_outbound(old.outbound)) != canonical(normalized_outbound(node.outbound)))
            push(changed, node.name);
    }
    for (let node in previous) if (!after[node.id]) push(removed, node.name);
    if (!length(added) && !length(removed) && !length(changed)) return null;
    return { added, removed, changed, held_removed: !!held && !!before[held] && !after[held] };
};

export function append(previous, event, delta) {
    let switches = previous?.switches ?? [], changes = previous?.changes ?? [];
    if (event) switches = [event, ...slice(switches, 0, 31)];
    if (delta) {
        changes = [delta, ...slice(changes, 0, 7)];
        // Keep the latest full change even for 128 long labels.
        while (length(changes) > 1 && length(sprintf('%J', changes)) > 65536) pop(changes);
    }
    return { switches, changes };
};

// Keep only the observations needed to explain a failed control request.
// Neither the endpoint nor curl/ubus output belongs in the journal or RPC.
export function outages(rows) {
    let result = [];
    if (type(rows) != 'array') return result;
    for (let r in slice(rows, 0, 16)) {
        if (type(r?.id) != 'string' || !match(r.id, /^[a-f0-9]{64}$/) ||
            type(r.at) != 'int' || type(r.first_failed) != 'int' || r.first_failed <= 0 ||
            r.first_failed > r.at || r.vpn !== false) continue;
        let row = { id:r.id, at:r.at, first_failed:r.first_failed, vpn:false };
        for (let key in ['wan','dns','direct']) row[key] = type(r[key]) == 'bool' ? r[key] : null;
        if (type(r.http_status) == 'int' && r.http_status >= 100 && r.http_status < 600)
            row.http_status = r.http_status;
        row.reason = row.direct ? 'vpn' : row.wan === false ? 'wan' : row.dns === false ? 'dns' :
            row.direct === false ? 'control' : 'unknown';
        if (type(r.ended_at) == 'int' && r.ended_at >= row.at && type(r.switched) == 'bool') {
            row.ended_at = r.ended_at;
            row.switched = r.switched;
        }
        push(result, row);
    }
    return result;
};

// Use a whitelist even on the private on-disk file: nothing else can be
// forwarded to the read-only status RPC. One row per local calendar day.
export function decisions(rows, now) {
    let result = [], days = {};
    if (type(rows) != 'array') return result;
    for (let r in slice(rows, 0, 8)) {
        if (type(r?.at) != 'int' || r.at <= 0 || r.at > now || now - r.at >= 7 * 86400 ||
            type(r.active_id) != 'string' || !match(r.active_id, /^[a-f0-9]{64}$/) ||
            (r.winner_id != null && (type(r.winner_id) != 'string' || !match(r.winner_id, /^[a-f0-9]{64}$/))) ||
            index(['interrupted','unavailable','active_best','margin','unstable','confirmation_failed',
                'unconfirmed','switched','switch_failed','quarantine','stability'], r.reason) < 0) continue;
        let t = localtime(r.at), day = sprintf('%04d-%02d-%02d', t.year, t.mon, t.mday);
        if (days[day]) continue;
        let row = {at:r.at, active_id:r.active_id, winner_id:r.winner_id, reason:r.reason, switched:r.reason == 'switched'};
        if (row.switched) {
            if (!row.winner_id || row.winner_id == row.active_id) continue;
            if (index(['pending','improved','stable','degraded','insufficient','cancelled','returned','return_failed'], r.assessment) >= 0)
                row.assessment = r.assessment;
            for (let key in ['before_ms','after_ms'])
                if (type(r[key]) == 'int' && r[key] >= 0 && r[key] <= 60000) row[key] = r[key];
        }
        days[day] = true;
        push(result, row);
        if (length(result) == 7) break;
    }
    return result;
};

// Median of recent, distinct control probes on the same connection.
export function typical_delay(samples, now) {
    if (type(samples) != 'array' || length(samples) < 3 || length(samples) > 5) return null;
    let values = [], previous = 0;
    for (let pair in samples) {
        if (type(pair) != 'array' || type(pair[0]) != 'int' || type(pair[1]) != 'int' ||
            pair[0] > now || now - pair[0] > 1200 || pair[0] - previous < 45 ||
            pair[1] < 0 || pair[1] > 60000) return null;
        previous = pair[0];
        push(values, pair[1]);
    }
    if (now - previous > 330) return null;
    sort(values, (a,b) => a - b);
    let i = int(length(values) / 2);
    return length(values) % 2 ? values[i] : int((values[i-1] + values[i]) / 2);
};

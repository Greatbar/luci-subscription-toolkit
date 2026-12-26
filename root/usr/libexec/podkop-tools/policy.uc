// SPDX-License-Identifier: GPL-2.0-only
// Pure decisions: no I/O, clocks or mutable router state.
export function remaining(deadline, now, cap, reserve) {
    let left = deadline - now - (reserve ?? 0);
    return left > 0 ? min(left, cap) : 0;
};
export function ru_name(name) {
    return !!match(name, /\[[Rr][Uu]\]/) || index(name, '🇷🇺') >= 0;
};
export function automatic_allowed(node, exclusions) {
    if (!node || index(exclusions.ids ?? [], node.id) >= 0) return false;
    return !exclusions.ru || !ru_name(node.name ?? '');
};
export function automatic_candidates(nodes, exclusions) {
    return filter(nodes, node => automatic_allowed(node, exclusions));
};
export function priority_order(nodes, preferred, priorities) {
    let result=[], seen={};
    for(let id in [preferred, ...(priorities ?? [])]) {
        let node=filter(nodes,n=>n.id==id)[0];
        if(node && !seen[id]){push(result,node);seen[id]=true;}
    }
    for(let node in nodes)if(!seen[node.id]){push(result,node);seen[node.id]=true;}
    return result;
};
export function explicit_manual_selection(journal, id) {
    return !!id && ((id == journal.intent?.to && index(['selected', 'restored_manual'], journal.intent?.reason) >= 0) ||
        (id == journal.selected_id && id == journal.preferred_id && index(['manual', 'external'], journal.origin) >= 0));
};
export function allowed_runtime_selection(nodes, actual, journal, exclusions, same_runtime, native_default) {
    let current = filter(nodes, node => node.id == actual)[0];
    if (!current) return null;
    // Seeing the target confirms an interrupted request. An intent alone
    // must never replay a failed PUT on a fresh selector.
    if (actual == journal.intent?.to && journal.intent?.reason == 'selected') return actual;
    let manual_id = journal.preferred_id;
    if (!same_runtime && actual == native_default && manual_id == journal.selected_id &&
        index(['manual', 'external'], journal.origin) >= 0) {
        let manual = filter(nodes, node => node.id == manual_id)[0];
        if (manual && !automatic_allowed(manual, exclusions)) return manual_id;
    }
    if (automatic_allowed(current, exclusions)) return actual;
    if (explicit_manual_selection(journal, actual)) return actual;
    if (same_runtime && journal.selected_id && actual != journal.selected_id && actual != journal.intent?.to) return actual;

    let eligible = automatic_candidates(nodes, exclusions);
    return priority_order(eligible, journal.selected_id, [journal.preferred_id])[0]?.id ?? null;
};
export function nonnegative_measurement(value) {
    return (type(value) == 'int' || type(value) == 'double') && value >= 0 && value - value == 0;
};
export function rank_by_latency(nodes, metrics) {
    let ranked = [];
    for (let i = 0; i < length(nodes); i++) {
        let node = nodes[i], sample = metrics[node.id];
        if (!nonnegative_measurement(sample?.delay)) continue;
        push(ranked, { node, delay: sample.delay, speed: nonnegative_measurement(sample.speed) ? sample.speed : 0, position: i });
    }
    return map(sort(ranked, (a, b) => {
        if (a.delay != b.delay) return a.delay < b.delay ? -1 : 1;
        if (a.speed != b.speed) return a.speed > b.speed ? -1 : 1;
        return a.position - b.position;
    }), item => item.node);
};
export function observe(previous, key, now, ok, delay, config) {
    let timeout=config.failure_seconds ?? 120, count=config.failure_count ?? 3;
    let contiguous=previous?.key==key && now>=previous.at && now-previous.at<=90;
    if(contiguous && now-previous.at<45)return previous;
    let o={key,at:now,ok,delay,failures:0,first_failed:null,high_since:null,successes:0,success_since:null};
    if(!ok){o.failures=contiguous?previous.failures+1:1;o.first_failed=contiguous && previous.failures?previous.first_failed:now;}
    else {
        o.successes=contiguous && previous.ok?previous.successes+1:1;
        o.success_since=contiguous && previous.ok?previous.success_since:now;
        if(delay!=null && delay>(config.latency_threshold_ms ?? 1000))o.high_since=contiguous && previous.high_since!=null?previous.high_since:now;
    }
    o.confirmed=!ok && o.failures>=count && now-o.first_failed>=timeout;
    o.high=ok && o.high_since!=null && now-o.high_since>=(config.latency_duration_seconds ?? 300);
    return o;
};
export function reserve_slot(nodes, active, preferred, progress, now) {
    let others=filter(nodes,n=>n.id!=active && n.id!=preferred);
    if(active!=preferred && now-(progress.preferred_at ?? 0)>=300){
        let p=filter(nodes,n=>n.id==preferred)[0];if(p)return {id:p.id,preferred_at:now,cursor:progress.cursor ?? 0};
    }
    if(active==preferred)others=filter(nodes,n=>n.id!=active);
    if(!length(others))return null;
    let cursor=(progress.cursor ?? 0)%length(others);
    return {id:others[cursor].id,cursor:(cursor+1)%length(others),preferred_at:progress.preferred_at ?? 0};
};
export function nonemergency_allowed(state,now,config) {
    if(now-(state.last_switch ?? 0)<(config.cooldown_seconds ?? 600))return false;
    return length(filter(state.transitions ?? [],t=>t<=now && now-t<1800))<3;
};
export function auto_selection_window(hour, local, last_day) {
    if (!hour || hour == 'anytime') return { allowed: true, day: null };
    if (!match(hour, /^([0-9]|1[0-9]|2[0-3])$/)) return { allowed: false, day: null };
    let day = sprintf('%04d-%02d-%02d', local.year, local.mon, local.mday);
    return { allowed: local.hour == int(hour) && (last_day == null || last_day < day), day };
};
export function latency_improves(active, candidate, config) {
    return nonnegative_measurement(active) && nonnegative_measurement(candidate) && candidate < active &&
        active - candidate >= max(config.improvement_ms ?? 50, active * (config.improvement_percent ?? 20) / 100.0);
};
function transfer_time(measurement) {
    if (!nonnegative_measurement(measurement?.delay) || !nonnegative_measurement(measurement?.mbps) ||
        measurement.mbps == 0) return null;
    // HTTPS delay plus the estimated download time of one MiB, in milliseconds.
    let estimate = measurement.delay + 1024 * 1024 * 8 / (measurement.mbps * 1000);
    return nonnegative_measurement(estimate) ? estimate : null;
}
// Nearest-rank upper quartile of delays or lower quartile of throughput.
// With just two readings the less optimistic one wins.
export function conservative_sample(values, speed) {
    if (!length(values)) return null;
    sort(values, (a,b) => a < b ? -1 : a > b ? 1 : 0);
    return values[int(((speed ? 1 : 3) * length(values) - 1) / 4)];
};
export function best_result(nodes, metrics, speed, active) {
    let best = null, fastest = null;
    for (let node in nodes) {
        let sample = metrics[node.id];
        if (!nonnegative_measurement(sample?.delay)) continue;
        let estimate = speed ? transfer_time(sample) : sample.delay;
        if (!nonnegative_measurement(estimate)) continue;
        if (!best || estimate < fastest || (estimate == fastest && node.id == active)) {
            best = node;
            fastest = estimate;
        }
    }
    return best;
};
export function performance_better(active, candidate, config) {
    let current = transfer_time(active), next = transfer_time(candidate);
    return current != null && next != null && next < current && latency_improves(current, next, config);
};
export function performance_target(nodes, active, cursor, metrics) {
    let count = length(nodes);
    if (!count) return null;
    let position = cursor % count;
    // Keep the cursor in the full list even as the active server changes.
    if (nodes[position].id == active) position = (position + 1) % count;
    let node = nodes[position];
    if (metrics) {
        // A manual result can nominate a challenger, never authorize a switch.
        let best = null, fastest = transfer_time(metrics[active]);
        for (let candidate in nodes) {
            if (candidate.id == active) continue;
            let estimate = transfer_time(metrics[candidate.id]);
            if (estimate != null && (fastest == null || estimate < fastest)) {
                best = candidate;
                fastest = estimate;
            }
        }
        if (best && best.id != node.id) return { node: best, cursor, priority: true };
    }
    return node.id == active ? null : { node, cursor: (position + 1) % count };
};
export function latency_target(nodes, active, metrics, deferred, cursor, config) {
    let candidates = filter(nodes, n => n.id != active && !deferred[n.id]);
    for (let offset = 0; offset < length(nodes); offset++) {
        let position = (cursor + offset) % length(nodes), node = nodes[position];
        if (node.id != active && !deferred[node.id] && !metrics[node.id])
            return { node, cursor: (position + 1) % length(nodes) };
    }

    let best = rank_by_latency(candidates, metrics)[0], current = metrics[active]?.delay;
    if (best && nonnegative_measurement(current) && metrics[best.id].delay < current &&
        latency_improves(current, metrics[best.id].delay, config)) return { node: best, cursor };

    return null;
};
export function latency_better(active, candidate, config) {
    return latency_improves(active, candidate, config) && candidate <= (config.latency_threshold_ms ?? 1000) * 0.8;
};
export function selection_event(state,actual,now,boot) {
    let s={...(state ?? {})};
    if (s.intent && actual == s.intent.to) {
        s.selected_id = actual;
        s.reason = s.intent.reason;
        // Account for a confirmed switch here, including when a later health
        // or boot pass is the first to observe that the selector accepted it.
        s.last_switch = now;
        s.transitions = filter(s.transitions ?? [], t => t <= now && now - t < 1800);
        if (s.intent.from != actual && index(['outage', 'recovered_from_saved_snapshot', 'selected'], s.reason) < 0)
            push(s.transitions, now);
        if (s.reason == 'best_latency' || s.reason == 'selected' || s.intent.replace_preference) {
            s.preferred_id = actual;
            s.origin = s.reason == 'selected' ? 'manual' : s.reason;
        }
        delete s.intent;
        return s;
    }
    if(s.intent && actual==s.intent.from){delete s.intent;return s;}
    if(!s.preferred_id || s.selected_id!=actual){s.preferred_id=actual;s.selected_id=actual;s.origin=boot?'boot_adopted_unknown':'external';s.reason=s.origin;s.last_switch=now;s.transitions=[];delete s.intent;}
    return s;
};

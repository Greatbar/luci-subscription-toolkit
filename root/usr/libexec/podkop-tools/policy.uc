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
// Reserve probes can be many minutes apart. Recovery's consecutive-failure
// counter deliberately has a different time scale.
export function quarantine_step(record, now, ok) {
    let span = 6 * 3600;
    let level = type(record?.level) == 'int' && record.level >= 1 && record.level <= 3 ? record.level : 1;
    let duration = [0, span, 2 * span, 4 * span];
    if (type(record?.until) == 'int' && record.until > now && record.until <= now + duration[level])
        return { until: record.until, level };
    // Keep an expired tier for one quiet day. No outstanding ban is exposed
    // during this period, and a success still clears the failure streak.
    let expired = record?.until ?? record?.expired;
    let prior = type(expired) == 'int' && expired > 0 && expired <= now && now - expired < 86400
        ? { expired, level } : null;
    if (ok === true) return prior;
    let failed = [];
    if (type(record?.failed) == 'array' && length(record.failed) <= 2) {
        for (let at in record.failed) {
            if (type(at) != 'int' || at > now || now - at > span ||
                (length(failed) && at - failed[0] < 45)) continue;
            push(failed, at);
        }
    }
    if (ok === false && (!length(failed) || now - failed[length(failed) - 1] >= 45)) push(failed, now);
    if (length(failed) == 3) {
        level = prior ? min(3, level + 1) : 1;
        return { until: now + duration[level], level };
    }
    return length(failed) ? { ...(prior ?? {}), failed } : prior;
};
export function stability_penalties(week) {
    let penalties = {};
    for (let id, data in week) {
        if (type(data?.attempts) != 'int' || type(data.successes) != 'int' || type(data.hours) != 'int' ||
            data.attempts < 20 || data.hours < 3 || data.hours > 168 || data.hours > data.attempts ||
            data.successes < 0 || data.successes > data.attempts) continue;
        let loss = (data.attempts - data.successes) * 100.0 / data.attempts, day = data.day;
        if (type(day?.attempts) == 'int' && type(day.successes) == 'int' && type(day.hours) == 'int' &&
            day.attempts >= 8 && day.hours >= 3 && day.hours <= min(24, data.hours, day.attempts) &&
            day.successes >= 0 && day.successes <= min(data.successes, day.attempts) &&
            day.attempts - day.successes <= data.attempts - data.successes)
            loss = (loss + (day.attempts - day.successes) * 100.0 / day.attempts) / 2;
        penalties[id] = min(50, loss);
    }
    return penalties;
};
function adjusted(ms, penalty) {
    return ms != null && nonnegative_measurement(penalty) && penalty > 0 && penalty <= 50 ?
        ms * (1.0 + penalty / 100.0) : ms;
}
export function rank_by_latency(nodes, metrics, penalties) {
    let ranked = [];
    for (let i = 0; i < length(nodes); i++) {
        let node = nodes[i], sample = metrics[node.id];
        if (!nonnegative_measurement(sample?.delay)) continue;
        push(ranked, { node, delay: adjusted(sample.delay, penalties?.[node.id]),
            speed: nonnegative_measurement(sample.speed) ? sample.speed : 0, position: i });
    }
    return map(sort(ranked, (a, b) => {
        if (a.delay != b.delay) return a.delay < b.delay ? -1 : 1;
        if (a.speed != b.speed) return a.speed > b.speed ? -1 : 1;
        return a.position - b.position;
    }), item => item.node);
};
// A 15 s cron cadence has second-level jitter. Never count rapid reruns,
// unknown outcomes, a different route, or a discontinuity in either clock.
export function fast_failure(previous, key, now, mono, ok) {
    if (ok !== false) return null;
    let gap = mono - previous?.mono, skew = now - previous?.at - gap;
    if (previous?.key != key || gap < 0 || gap > 90 || skew < -5 || skew > 5 ||
        type(previous?.failures) != 'int' || previous.failures < 1 ||
        !(previous.first_failed <= previous.at && previous.start <= previous.mono))
        return {key, at:now, mono, start:mono, failures:1, first_failed:now, confirmed:false};
    if (gap < 10) return previous;
    let failures = previous.failures + 1;
    return {...previous, at:now, mono, failures, confirmed:failures >= 3 && mono - previous.start >= 28};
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
function clears_threshold(active, candidate, config) {
    return nonnegative_measurement(active) && nonnegative_measurement(candidate) && candidate < active &&
        active - candidate >= max(config.improvement_ms ?? 50, active * (config.improvement_percent ?? 20) / 100.0);
}
export function latency_improves(active, candidate, config, current_penalty, next_penalty) {
    // History may veto an improvement. It never replaces a real improvement.
    return clears_threshold(active, candidate, config) &&
        ((!current_penalty && !next_penalty) ||
            clears_threshold(adjusted(active, current_penalty), adjusted(candidate, next_penalty), config));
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
export function best_result(nodes, metrics, speed, active, penalties) {
    let best = null, fastest = null;
    for (let node in nodes) {
        let sample = metrics[node.id];
        if (!nonnegative_measurement(sample?.delay)) continue;
        let estimate = adjusted(speed ? transfer_time(sample) : sample.delay, penalties?.[node.id]);
        if (!nonnegative_measurement(estimate)) continue;
        if (!best || estimate < fastest || (estimate == fastest && node.id == active)) {
            best = node;
            fastest = estimate;
        }
    }
    return best;
};
export function performance_better(active, candidate, config, current_penalty, next_penalty) {
    let current = transfer_time(active), next = transfer_time(candidate);
    return latency_improves(current, next, config, current_penalty, next_penalty);
};
// Use only existing measurements to pick the pair. A high score alone does
// not guarantee enough raw improvement or a good most recent measurement.
export function survey_finalist(nodes, results, active, config, penalties) {
    if (length(nodes) < 2) return { reason:'quarantine' };
    let reference = results[active], current = transfer_time(reference);
    if (current == null) return { reason:'unavailable' };
    let ranked = [];
    for (let node in nodes) {
        if (node.id == active) continue;
        let score = adjusted(transfer_time(results[node.id]), penalties[node.id]);
        if (score != null) push(ranked, { node, score, position:length(ranked) });
    }
    if (!length(ranked)) return { reason:'unavailable' };
    sort(ranked, (a,b) => a.score == b.score ? a.position - b.position : (a.score < b.score ? -1 : 1));
    if (ranked[0].score >= adjusted(current, penalties[active])) {
        let raw = best_result(nodes, results, true, active);
        return { winner:raw, reason:raw.id == active ? 'active_best' : 'stability' };
    }
    let first_reason;
    for (let i = 0; i < length(ranked); i++) {
        let node = ranked[i].node, candidate = results[node.id], reason;
        if (!performance_better(reference, candidate, config)) reason = 'margin';
        else if (!performance_better(reference.raw, candidate.raw, config)) reason = 'unstable';
        else if (!performance_better(reference, candidate, config, penalties[active], penalties[node.id]) ||
            !performance_better(reference.raw, candidate.raw, config, penalties[active], penalties[node.id]))
            reason = 'stability';
        else return { winner:node, bypassed:i };
        first_reason ??= reason;
    }
    return { winner:ranked[0].node, reason:first_reason };
};
export function performance_target(nodes, active, cursor, metrics, penalties) {
    let count = length(nodes);
    if (!count) return null;
    let position = cursor % count;
    // Keep the cursor in the full list even as the active server changes.
    if (nodes[position].id == active) position = (position + 1) % count;
    let node = nodes[position];
    if (metrics) {
        // A manual result can nominate a challenger, never authorize a switch.
        let best = null, fastest = adjusted(transfer_time(metrics[active]), penalties?.[active]);
        for (let candidate in nodes) {
            if (candidate.id == active) continue;
            let estimate = adjusted(transfer_time(metrics[candidate.id]), penalties?.[candidate.id]);
            if (estimate != null && (fastest == null || estimate < fastest)) {
                best = candidate;
                fastest = estimate;
            }
        }
        if (best && best.id != node.id) return { node: best, cursor, priority: true };
    }
    return node.id == active ? null : { node, cursor: (position + 1) % count };
};
export function latency_finalist(nodes, active, metrics, deferred, config, penalties) {
    let current = metrics[active]?.delay;
    let candidates = filter(nodes, n => n.id != active && !deferred[n.id] &&
        latency_improves(current, metrics[n.id]?.delay, config, penalties?.[active], penalties?.[n.id]));
    return rank_by_latency(candidates, metrics, penalties)[0];
};
export function latency_target(nodes, active, metrics, deferred, cursor, config, penalties) {
    for (let offset = 0; offset < length(nodes); offset++) {
        let position = (cursor + offset) % length(nodes), node = nodes[position];
        if (node.id != active && !deferred[node.id] && !metrics[node.id])
            return { node, cursor: (position + 1) % length(nodes) };
    }

    let best = latency_finalist(nodes, active, metrics, deferred, config, penalties);
    return best ? { node:best, cursor } : null;
};
export function latency_better(active, candidate, config, current_penalty, next_penalty) {
    return latency_improves(active, candidate, config, current_penalty, next_penalty) &&
        candidate <= (config.latency_threshold_ms ?? 1000) * 0.8;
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

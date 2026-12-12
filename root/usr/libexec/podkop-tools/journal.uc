// SPDX-License-Identifier: GPL-2.0-only
// Bounded, boot-local history. Never store outbounds or subscription URLs here.
import { canonical, normalized_outbound } from '/usr/libexec/podkop-tools/model.uc';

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

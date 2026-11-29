// SPDX-License-Identifier: GPL-2.0-only
import * as fs from 'fs';
const DIR = '/etc/podkop-tools/uptime';
const DAY = 86400, RETENTION = 180;

function read_json(path) {
    try { return json(fs.readfile(path) ?? ''); } catch (e) { return null; }
}

function uptime_event(node, at, ok, period) {
    if (!node?.id) return;
    let day = int(at / DAY);
    fs.mkdir(DIR, 0700);
    let log = fs.open(DIR + '/' + day, 'a');
    if (!log) return;
    log.write(sprintf('%J\n', { id: node.id, name: node.name, at, ok, period }));
    log.close();
    if (at % DAY < 900) {
        for (let filename in fs.lsdir(DIR) ?? [])
            if (match(filename, /^[0-9]+$/) && +filename < day - RETENTION - 1)
                fs.unlink(DIR + '/' + filename);
    }
}

function uptime_report(start_arg, end_arg, now) {
    let date = localtime(now);
    let month = timelocal({ year: date.year, mon: date.mon, mday: 1, hour: 0, min: 0, sec: 0, isdst: -1 });
    if ((start_arg && !match(start_arg, /^[0-9]{1,10}$/)) || (end_arg && !match(end_arg, /^[0-9]{1,10}$/)))
        return { ok: false, error: 'invalid_range' };
    let start = start_arg ? +start_arg : month, end = end_arg ? min(+end_arg, now) : now;
    if (start >= end || start < now - RETENTION * DAY)
        return { ok: false, error: 'invalid_range' };
    let rows = {}, previous = null;
    let meta = read_json('/etc/podkop-tools/selection.json');
    let state = read_json('/etc/podkop-tools/state.json');
    let preferred = filter(state?.nodes ?? [], node => node.id == meta?.preferred_id)[0];
    function close_interval(next_at) {
        if (!previous) return;
        let from = max(start, previous.at), to = min(end, next_at);
        if (from >= to) return;
        let row = rows[previous.id] ?? { id: previous.id, name: previous.name, used: 0, up: 0, down: 0, unknown: 0 };
        let known = previous.ok == null ? 0 : max(0, min(to, previous.at + previous.period + 30) - from);
        row.used += to - from;
        row.up += previous.ok == true ? known : 0;
        row.down += previous.ok == false ? known : 0;
        row.unknown += to - from - known;
        rows[previous.id] = row;
    }
    for (let day = int(start / DAY) - RETENTION - 1; day <= int(end / DAY); day++) {
        let log = fs.open(DIR + '/' + day, 'r');
        if (!log) continue;
        let line;
        while ((line = log.read('line')) != null) {
            let event;
            try { event = json(line); } catch (e) { continue; }
            if (!event?.id || (previous && event.at < previous.at)) continue;
            if (event.at >= end) break;
            close_interval(event.at);
            previous = event;
        }
        log.close();
    }
    close_interval(end);
    if (preferred && !rows[preferred.id])
        rows[preferred.id] = { id: preferred.id, name: preferred.name, used: 0, up: 0, down: 0, unknown: 0 };
    for (let id, row in rows) {
        row.preferred = id == preferred?.id;
        row.uptime = (row.up + row.down) ? 100.0 * row.up / (row.up + row.down) : null;
    }
    return { ok: true, start, end, timezone: 'router', rows: values(rows) };
}

export { uptime_event, uptime_report };

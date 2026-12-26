// SPDX-License-Identifier: GPL-2.0-only
import * as fs from 'fs';
import { public_label } from '/usr/libexec/podkop-tools/model.uc';

const RAM_PARENT = '/tmp/podkop-tools', DISK_PARENT = '/etc/podkop-tools';
const RAM = RAM_PARENT + '/uptime', DISK = DISK_PARENT + '/uptime';
const UID = fs.stat('/proc/self')?.uid;
const DAY = 86400, RETENTION = 180, SHARD = 768 * 1024, DISK_LIMIT = 2 * 1024 * 1024;
const SUMMARY_LIMIT = 128 * 1024, DICTIONARY_LIMIT = 128 * 1024, SUMMARY_BATCH = 4;
const BOOT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX = /^[0-9a-f]+$/;
const KEY = /^[0-9]{1,6}-[0-9]{1,10}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(-[0-9]{1,6})?$/;

function boot_id() {
    let id = trim(fs.readfile('/proc/sys/kernel/random/boot_id') ?? '');
    return match(id, BOOT_ID) ? id : null;
}

function boot_key(id) {
    let epoch = match(fs.readfile('/proc/stat') ?? '', /\nbtime ([0-9]+)\n/)?.[1];
    return id && epoch ? epoch + '-' + id : null;
}

function owned_dir(stat) {
    return stat?.type == 'directory' && stat.uid == UID && (stat.mode & 077) == 0;
}

function private_dir(path, create) {
    if (!owned_dir(fs.lstat(path == RAM ? RAM_PARENT : DISK_PARENT))) return false;
    let stat = fs.lstat(path);
    if (!stat && create) {
        fs.mkdir(path, 0700);
        stat = fs.lstat(path);
    }
    return owned_dir(stat);
}

function file_info(path, limit) {
    let stat = fs.lstat(path);
    return stat?.type == 'file' && stat.uid == UID && stat.nlink == 1 && (stat.mode & 077) == 0 && stat.size <= limit ? stat : null;
}

function shard_order(a, b) {
    return a.day - b.day || a.boot - b.boot || a.generation - b.generation || (a.uuid < b.uuid ? -1 : +(a.uuid != b.uuid));
}

function shards(dir, suffix, first, last) {
    if (!private_dir(dir, false)) return [];
    let out = [];
    for (let name in fs.lsdir(dir) ?? []) {
        if (suffix && substr(name, -length(suffix)) != suffix) continue;
        let key = suffix ? substr(name, 0, length(name) - length(suffix)) : name;
        if (!match(key, KEY)) continue;
        let parts = split(key, '-'), day = int(parts[0]);
        if ((first != null && day < first) || (last != null && day > last)) continue;
        let path = dir + '/' + name, stat = file_info(path, SHARD + (suffix ? 1024 : 0));
        if (!stat) continue;
        let uuid = substr(key, length(parts[0]) + length(parts[1]) + 2, 36);
        push(out, { key, path, day, boot: int(parts[1]), uuid,
                    generation: int(parts[7] ?? '0'), size: stat.size, packed: !!suffix });
    }
    return sort(out, shard_order);
}

function group_days(files) {
    let days = [];
    for (let shard in files) {
        let group = days[length(days) - 1];
        if (!group || group[0].day != shard.day) push(days, [shard]);
        else push(group, shard);
    }
    return days;
}

function valid_id(id) { return type(id) == 'string' && length(id) == 64 && !!match(id, HEX); }

function read_json(path, limit) {
    if (!file_info(path, limit)) return null;
    try { return json(fs.readfile(path, limit) ?? ''); } catch (e) { return null; }
}

function write_private(path, content) {
    let temp = path + '.new';
    fs.unlink(temp);
    let file = fs.open(temp, 'wx', 0600);
    if (!file) return false;
    let written = file.write(content) == length(content) && file.flush();
    file.close();
    if (written && fs.rename(temp, path)) return true;
    fs.unlink(temp);
    return false;
}

function append_line(path, line) {
    let log = fs.open(path, 'a', 0600);
    if (!log) return false;
    let written = log.write(line) == length(line) && log.flush();
    log.close();
    return written;
}

function uptime_event(node, at, ok, period) {
    if (!valid_id(node?.id) || !private_dir(RAM, true)) return false;
    let day = int(at / DAY), id = boot_id(), boot = boot_key(id);
    if (!boot) return false;
    let path = RAM + '/' + day + '-' + boot, stat = fs.lstat(path);
    if (!stat) {
        let live = shards(RAM, '');
        // Keep append order within the same boot and UTC day, even after an NTP step.
        let existing = filter(live, shard => shard.day == day && shard.uuid == id)[0];
        if (existing) {
            path = existing.path;
            stat = fs.lstat(path);
        } else {
            // A resumed RAM file must not overwrite an already archived prefix for this boot/day.
            let old = filter(shards(DISK, '.gz', day, day), shard => shard.uuid == id);
            let last = old[length(old) - 1];
            if (last) path = RAM + '/' + day + '-' + last.boot + '-' + id + '-' + (last.generation + 1);
            for (let i = 0; i < length(live); i++)
                if (live[i].day < day - 3 || i < length(live) - 3) {
                    fs.unlink(live[i].path);
                    fs.unlink(live[i].path + '.dict');
                    fs.unlink(live[i].path + '.dict.new');
                }
        }
    }
    if (stat && !file_info(path, SHARD)) return false;
    let name = node.name ?? 'Server';
    // A node imported from the running selector may predate provider name validation.
    if (length(name) > 256 || match(name, /[[:cntrl:]]/)) name = 'Server';
    let dictionary_path = path + '.dict';
    let dictionary = stat ? read_json(dictionary_path, DICTIONARY_LIMIT) : null;
    if (type(dictionary?.nodes) != 'object' || type(dictionary.next) != 'int' || dictionary.next < 0 || dictionary.next > 256)
        dictionary = { nodes: {}, next: 0 };
    if (dictionary.full) return false;
    let entry = dictionary.nodes[node.id], same = entry && entry[1] == name;
    let slot = same ? entry[0] : dictionary.next;
    let event = same ? [at, slot, ok, period] : [at, id, node.id, ok, period, name, slot];
    // A leading separator preserves the next definition after an interrupted append
    // and when several shard streams are concatenated by gzip.
    let line = sprintf('\n%J\n', event);
    if ((stat?.size ?? 0) + length(line) + 3 > SHARD) {
        // Reserve room for this marker, including when the dictionary cannot be saved.
        if ((stat?.size ?? 0) + 3 <= SHARD) append_line(path, '\n!\n');
        dictionary.full = true;
        write_private(dictionary_path, sprintf('%J', dictionary));
        return false;
    }
    if (!append_line(path, line)) return false;
    if (!same && slot < 256) {
        dictionary.nodes[node.id] = [slot, name];
        dictionary.next++;
        let encoded = sprintf('%J', dictionary);
        if (length(encoded) <= DICTIONARY_LIMIT) write_private(dictionary_path, encoded);
    }
    return true;
}

function prune_archive(now, reserve, keep) {
    let archives = shards(DISK, '.gz'), bytes = 0, count = length(archives);
    for (let archive in archives) {
        archive.summary_size = file_info(archive.path + '.sum', SUMMARY_LIMIT)?.size ?? 0;
        bytes += archive.size + archive.summary_size;
    }
    for (let archive in archives) {
        if (archive.key == keep) continue;
        if (archive.day >= int(now / DAY) - RETENTION - 1 && bytes + reserve <= DISK_LIMIT && count <= RETENTION + 4) continue;
        if (archive.summary_size && !fs.unlink(archive.path + '.sum')) break;
        bytes -= archive.summary_size;
        if (!fs.unlink(archive.path)) break;
        bytes -= archive.size;
        count--;
    }
    return bytes + reserve <= DISK_LIMIT && count <= RETENTION + 4;
}

function open_day(files) {
    let commands = [], args = [], tool = null;
    for (let shard in files) {
        let next = shard.packed ? '/bin/gzip -dc' : '/bin/cat';
        if (tool && tool != next) { push(commands, tool + ' ' + join(' ', args)); args = []; }
        tool = next;
        push(args, shard.path);
    }
    push(commands, tool + ' ' + join(' ', args));
    // Paths come from the fixed directories and validated shard names.
    return fs.popen(join(' && ', commands) + ' 2>/dev/null', 'r');
}

function read_days(files, now, consume) {
    let input = open_day(files);
    if (!input) return false;
    let line, events = [], slots = {}, known_ids = {}, boot = null, day = null;
    let truncated = false, stopped = false;
    while ((line = input.read('line')) != null) {
        if (line == '\n') continue;
        if (line == '!\n') { truncated = true; continue; }
        let event;
        try { event = json(line); } catch (e) { truncated = true; continue; }
        if (type(event) != 'array') continue;
        let count = length(event);
        if (type(event[0]) != 'int') continue;
        let date = int(event[0] / DAY);
        if (day != null && date < day) continue;
        if (count == 4) {
            let label = day == date && type(event[1]) == 'int' ? slots[event[1]] : null;
            if (!label) { truncated = true; continue; }
            event = [event[0], boot, label[0], event[2], event[3], label[1]];
        } else if (count != 6 && count != 7) continue;
        let at = event[0], id = event[2], ok = event[3], period = event[4], name = event[5];
        if (type(id) != 'string') continue;
        if (!known_ids[id]) {
            if (!valid_id(id)) continue;
            known_ids[id] = true;
        }
        if (type(event[1]) != 'string' || length(event[1]) != 36 ||
            (ok != null && type(ok) != 'bool') || type(period) != 'int' || period < 60 || period > 300 ||
            type(name) != 'string' || length(name) > 256) continue;
        if (day != date) {
            if (day != null && !consume(day, events, truncated)) { stopped = true; break; }
            day = date; events = []; slots = {}; truncated = false;
        }
        if (boot != event[1]) { boot = event[1]; slots = {}; }
        if (count == 7) {
            if (type(event[6]) != 'int' || event[6] < 0 || event[6] > 256) continue;
            slots[event[6]] = [id, name];
            pop(event);
        }
        if (at > now) continue;
        // For a repeated wall-clock range, keep the samples appended after the rewind.
        while (length(events) && events[length(events) - 1][0] >= at) pop(events);
        push(events, event);
    }
    // An early stop closes the pipe before the producer has finished writing.
    let result = input.close();
    if (stopped) return true;
    if (result != 0) return false;
    if (day != null) consume(day, events, truncated);
    return true;
}

function add_interval(rows, previous, next_at, next_boot, start, end) {
    if (!previous || previous[1] != next_boot) return 0;
    let at = previous[0], id = previous[2], ok = previous[3], period = previous[4], name = previous[5];
    let from = max(start, at), to = min(end, next_at, at + period + 30);
    if (from >= to) return 0;
    let row = rows[id] ?? { id, name, used: 0, up: 0, down: 0, unknown: 0 };
    let elapsed = to - from;
    row.name = name;
    row.used += elapsed;
    if (ok == null) row.unknown += elapsed;
    else if (ok) row.up += elapsed;
    else row.down += elapsed;
    rows[id] = row;
    return elapsed;
}

function archive_stamp(group) {
    let stamps = [];
    for (let archive in group) {
        let stat = file_info(archive.path, SHARD + 1024);
        if (!stat) return null;
        push(stamps, archive.key + ':' + stat.inode + ':' + stat.mtime + ':' + stat.ctime + ':' + stat.size);
    }
    return join(';', stamps);
}

function load_summary(group) {
    let summary = read_json(group[length(group) - 1].path + '.sum', SUMMARY_LIMIT);
    if (!summary || summary.version != 2 || type(summary.rows) != 'object' ||
        type(summary.tracked) != 'int' || summary.tracked < 0 || summary.tracked > DAY) return null;
    if (summary.first || summary.last) {
        if (type(summary.first) != 'array' || length(summary.first) != 6 ||
            type(summary.last) != 'array' || length(summary.last) != 6 ||
            int(summary.first[0] / DAY) != group[0].day || int(summary.last[0] / DAY) != group[0].day ||
            summary.first[0] > summary.last[0]) return null;
    } else if (summary.tracked || length(summary.rows)) return null;
    let stamp = archive_stamp(group);
    return stamp && stamp == summary.archives ? summary : null;
}

function save_summary(group, now) {
    let stamp = archive_stamp(group), events = [], truncated = false;
    if (!stamp || !read_days(group, now, (day, samples, partial) => {
        events = samples; truncated = partial; return true;
    })) return;
    let rows = {}, tracked = 0, last = group[length(group) - 1], from = last.day * DAY, to = from + DAY;
    for (let i = 1; i < length(events); i++)
        tracked += add_interval(rows, events[i - 1], events[i][0], events[i][1], from, to);
    let summary = sprintf('%J', {
        version: 2, archives: stamp, first: events[0], last: events[length(events) - 1], rows, tracked, truncated
    });
    if (length(summary) <= SUMMARY_LIMIT && prune_archive(now, length(summary), last.key) &&
        archive_stamp(group) == stamp && write_private(last.path + '.sum', summary))
        for (let i = 0; i + 1 < length(group); i++) fs.unlink(group[i].path + '.sum');
}

function summarize_archives(now) {
    let days = group_days(shards(DISK, '.gz')), remaining = SUMMARY_BATCH;
    for (let i = length(days) - 1; i >= 0 && remaining > 0; i--) {
        let group = days[i];
        if ((group[0].day + 1) * DAY > now || load_summary(group)) continue;
        save_summary(group, now);
        remaining--;
    }
}

function uptime_snapshot(now) {
    if (!private_dir(RAM, true) || !private_dir(DISK, true)) return false;
    let lock = fs.open(RAM + '/snapshot.lock', 'a', 0600);
    if (!lock || !lock.lock('xn')) { if (lock) lock.close(); return false; }
    let ok = true, temp = DISK + '/snapshot.new';
    try {
        fs.unlink(temp);
        for (let name in fs.lsdir(DISK) ?? []) {
            if ((substr(name, -11) == '.gz.sum.new' && match(substr(name, 0, length(name) - 11), KEY)) ||
                (substr(name, -7) == '.gz.sum' && match(substr(name, 0, length(name) - 7), KEY) &&
                 !fs.lstat(DISK + '/' + substr(name, 0, length(name) - 4))))
                fs.unlink(DISK + '/' + name);
        }
        prune_archive(now, 0, null);
        for (let live in shards(RAM, '')) {
            if (live.day < int(now / DAY) - RETENTION - 1) continue;
            let path = DISK + '/' + live.key + '.gz';
            let source = fs.popen('/bin/gzip -c ' + live.path + ' 2>/dev/null', 'r');
            if (!source) { ok = false; continue; }
            let packed = source.read(SHARD + 1025);
            if (source.close() != 0 || !packed || length(packed) > SHARD + 1024) { ok = false; continue; }
            if (file_info(path, SHARD + 1024) && fs.readfile(path, SHARD + 1024) == packed) continue;
            if (!prune_archive(now, length(packed), live.key)) { ok = false; continue; }
            let out = fs.open(temp, 'wx', 0600);
            if (!out) { ok = false; continue; }
            let written = out.write(packed);
            out.close();
            if (written != length(packed) || !fs.rename(temp, path)) { fs.unlink(temp); ok = false; }
        }
        summarize_archives(now);
        ok = prune_archive(now, 0, null) && ok;
    } catch (e) { ok = false; }
    lock.close();
    return ok;
}

function report(start_arg, end_arg, now) {
    let date = localtime(now);
    let month = timelocal({ year: date.year, mon: date.mon, mday: 1, hour: 0, min: 0, sec: 0, isdst: -1 });
    if ((start_arg && !match(start_arg, /^[0-9]{1,10}$/)) || (end_arg && !match(end_arg, /^[0-9]{1,10}$/)))
        return { ok: false, error: 'invalid_range' };
    let start = start_arg ? +start_arg : month, end = end_arg ? min(+end_arg, now) : now;
    if (start >= end || start < now - RETENTION * DAY)
        return { ok: false, error: 'invalid_range' };
    let rows = {}, previous = null, tracked = 0, truncated = false;
    let private = owned_dir(fs.lstat(DISK_PARENT));
    let meta = private ? read_json(DISK_PARENT + '/selection.json', 2097152) : null;
    let state = private ? read_json(DISK_PARENT + '/state.json', 2097152) : null;
    let preferred_id = meta?.preferred_id ?? state?.selected_id;
    let preferred = filter(state?.nodes ?? [], node => node.id == preferred_id)[0];
    let files = {}, first_day = int((start - 330) / DAY), last_day = int(min(end + 330, now) / DAY);
    for (let shard in [...shards(DISK, '.gz', first_day, last_day), ...shards(RAM, '', first_day, last_day)])
        files[shard.key] = shard;
    let groups = group_days(sort(values(files), shard_order));
    let closed = false, raw = [];
    function consume_day(day, events, partial) {
        truncated ||= partial && day * DAY < end && (day + 1) * DAY > start;
        for (let event in events) {
            tracked += add_interval(rows, previous, event[0], event[1], start, end);
            if (event[0] >= end) { previous = null; closed = true; return false; }
            previous = event;
        }
        return true;
    }
    for (let group in groups) {
        let day = group[0].day;
        // Summaries cover pairs within a complete day. Carry the boundary events across days.
        let summary = day * DAY >= start && (day + 1) * DAY <= end && !filter(group, shard => !shard.packed)[0]
            ? load_summary(group) : null;
        if (!summary) { for (let shard in group) push(raw, shard); continue; }
        if (length(raw)) {
            if (!read_days(raw, now, consume_day)) return { ok: false, error: 'history_unavailable' };
            raw = [];
            if (closed) break;
        }
        truncated ||= summary.truncated;
        if (!summary.first) continue;
        tracked += add_interval(rows, previous, summary.first[0], summary.first[1], start, end);
        for (let id, item in summary.rows) {
            let row = rows[id];
            if (!row) rows[id] = item;
            else {
                row.name = item.name;
                row.used += item.used; row.up += item.up; row.down += item.down; row.unknown += item.unknown;
            }
        }
        tracked += summary.tracked;
        previous = summary.last;
    }
    if (!closed && length(raw) && !read_days(raw, now, consume_day)) return { ok: false, error: 'history_unavailable' };
    tracked += add_interval(rows, previous, end, boot_id(), start, end);
    if (preferred && !rows[preferred.id])
        rows[preferred.id] = { id: preferred.id, name: preferred.name, used: 0, up: 0, down: 0, unknown: 0 };
    for (let id, row in rows) {
        row.preferred = id == preferred_id;
        row.name = public_label(row.preferred && preferred ? preferred.name : row.name);
        row.uptime = (row.up + row.down) ? 100.0 * row.up / (row.up + row.down) : null;
    }
    return { ok: true, start, end, untracked: end - start - tracked, rows: values(rows), truncated };
}

function uptime_report(start_arg, end_arg, now) {
    if (!fs.lstat(RAM_PARENT)) fs.mkdir(RAM_PARENT, 0700);
    if (!owned_dir(fs.lstat(RAM_PARENT))) return { ok: false, error: 'history_unavailable' };
    let path = RAM_PARENT + '/uptime-report.lock';
    if (fs.lstat(path) && !file_info(path, 64)) return { ok: false, error: 'history_unavailable' };
    let lock = fs.open(path, 'a', 0600);
    if (!lock) return { ok: false, error: 'history_unavailable' };
    if (!lock.lock('xn')) { lock.close(); return { ok: false, error: 'history_busy' }; }
    let result;
    try { result = report(start_arg, end_arg, now); }
    catch (e) { result = { ok: false, error: 'history_unavailable' }; }
    lock.close();
    return result;
}

export { uptime_event, uptime_snapshot, uptime_report };

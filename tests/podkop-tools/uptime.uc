// SPDX-License-Identifier: GPL-2.0-only
import * as fs from 'fs';
import { uptime_event, uptime_snapshot, uptime_report } from '/usr/libexec/podkop-tools/uptime.uc';
let count = 0;
function assert(ok, msg) { if (!ok) die(msg); count++; }
let day = int(time() / 86400), now = day * 86400 + 3600;
let a = { id: sprintf('%064x', 1), name: 'First node https://example.invalid/private' };
let b = { id: sprintf('%064x', 2), name: 'Second node' };
let start = now - 600;
uptime_event(a, start, true, 60);
uptime_event(b, start + 30, null, 60);
uptime_event(b, start + 60, false, 60);
uptime_event(b, start + 70, true, 60);
let report = uptime_report('' + start, '' + now, now);
let first = filter(report.rows, row => row.id == a.id)[0];
let second = filter(report.rows, row => row.id == b.id)[0];
assert(first.name == 'Server' && second.name == b.name, 'legacy_uptime_label_redacted');
assert(first.used == 30 && first.up == 30, 'confirmed_switch_closes_previous_interval');
assert(second.unknown == 30 && second.down == 10 && second.up == 90, 'measurement_and_confirmation_intervals');
assert(second.used == 130 && report.untracked == 440, 'long_gap_is_not_attributed_to_last_node');
assert(!fs.stat('/etc/podkop-tools/uptime'), 'health_never_writes_archive');
assert(!uptime_report('bad', '', now).ok, 'reject_invalid_range');
let live = '/tmp/podkop-tools/uptime', disk = '/etc/podkop-tools/uptime';
assert(uptime_snapshot(now), 'snapshot');
let data = filter(fs.lsdir(live), name => match(name, /^[0-9]+-[0-9]+-[0-9a-f-]+$/));
assert(length(data) == 1 && fs.stat(disk + '/' + data[0] + '.gz').size > 0, 'compressed_archive');
assert(uptime_report('' + start, '' + now, now).untracked == report.untracked, 'live_and_archive_not_double_counted');
// Only the persistent copy is available after tmpfs loss.
assert(fs.unlink(live + '/' + data[0]), 'simulate_tmpfs_loss');
assert(sprintf('%J', uptime_report('' + start, '' + now, now)) == sprintf('%J', report), 'persistent_report');
let boot = substr(data[0], index(data[0], '-') + 1);
assert(uptime_event(a, start + 2500, false, 60), 'pre_clock_jump_sample');
assert(uptime_event(b, start + 180, true, 60), 'post_clock_jump_sample');
report = uptime_report('' + start, '' + now, now);
assert(filter(report.rows, row => row.id == a.id)[0]?.up == 30 &&
       filter(report.rows, row => row.id == b.id)[0]?.up == 180, 'previous_future_sample_is_ignored');
let after_catchup = uptime_report('' + start, '' + now, start + 2800);
assert(sprintf('%J', after_catchup) == sprintf('%J', report), 'clock_catchup_cannot_restore_superseded_samples');

let stale = disk + '/' + (day - 185) + '-' + boot + '.gz';
fs.writefile(stale, 'expired'); fs.chmod(stale, 0600);
for (let i = 6; i > 2; i--) {
    let path = disk + '/' + (day - i) + '-' + boot + '.gz';
    fs.writefile(path, sprintf('%0600000d', 0)); fs.chmod(path, 0600);
}
assert(uptime_snapshot(now), 'daytime_rotation');
assert(!fs.stat(stale), 'daytime_expiry');
let bytes = 0;
for (let name in fs.lsdir(disk)) bytes += fs.stat(disk + '/' + name).size;
assert(bytes <= 2 * 1024 * 1024, 'archive_byte_cap');
let next_now = now + 86400, other_boot = sprintf('%08x-%04x-%04x-%04x-%012x', 0, 0, 0x4000, 0x8000, 1);
let other_log = live + '/' + (day + 1) + '-1-' + other_boot;
fs.writefile(other_log, sprintf('%J\n', [next_now - 120, other_boot, a.id, true, 60, a.name]));
fs.chmod(other_log, 0600);
assert(uptime_event(b, next_now - 60, true, 60), 'post_reboot_sample');
report = uptime_report('' + (next_now - 120), '' + next_now, next_now);
assert(report.untracked == 60 && length(report.rows) == 1 && report.rows[0].id == b.id,
       'not_inferred_across_reboot');
let sample_day = (day + 2) * 86400;
let long_a = { id: a.id, name: replace(sprintf('%0256d', 0), /0/g, '"') };
let long_b = { id: b.id, name: replace(sprintf('%0256d', 0), /0/g, '\\') };
for (let i = 0; i < 1440; i++)
    if (!uptime_event(i % 2 ? long_a : long_b, sample_day + i * 60, i % 2 == 0, 60)) die('all_long_labels_fit');
assert(true, 'all_long_labels_fit');
let bound = sample_day + 86400, end = bound + 60;
assert(uptime_event(a, bound + 30, true, 60), 'next_day_sample');
let exact = uptime_report('' + (sample_day + 30), '' + end, end);
let whole = uptime_report('' + sample_day, '' + end, end);
assert(exact.ok && !exact.truncated && exact.untracked == 0, 'partial_day_and_midnight_continuity');
let sample_log = filter(fs.lsdir(live), name => index(name, '' + (day + 2) + '-') == 0 && match(name, /^[0-9]+-[0-9]+-[0-9a-f-]+$/))[0];
assert(fs.stat(live + '/' + sample_log).size < 64 * 1024, 'compact_minute_records');
assert(uptime_snapshot(end), 'snapshot_completed_day');
assert(fs.stat(disk + '/' + sample_log + '.gz.sum')?.size > 0, 'completed_day_has_summary');
assert(fs.unlink(live + '/' + sample_log), 'read_completed_day_from_archive');
assert(sprintf('%J', uptime_report('' + sample_day, '' + end, end)) == sprintf('%J', whole), 'daily_summary_matches_exact');
assert(sprintf('%J', uptime_report('' + (sample_day + 30), '' + end, end)) == sprintf('%J', exact), 'partial_day_uses_exact_records');
let reader = fs.open('/tmp/podkop-tools/uptime-report.lock', 'a', 0600);
assert(reader.lock('xn'), 'one_report_lock');
assert(uptime_report('' + sample_day, '' + end, end).error == 'history_busy', 'one_report_in_flight');
reader.close();
let full_day = bound + 86400;
assert(uptime_event(a, full_day, true, 60), 'start_saturation_day');
let full_log = filter(fs.lsdir(live), name => index(name, '' + int(full_day / 86400) + '-') == 0 &&
                       match(name, /^[0-9]+-[0-9]+-[0-9a-f-]+$/))[0];
let file = fs.open(live + '/' + full_log, 'a');
let remaining = 768 * 1024 - fs.stat(live + '/' + full_log).size - 3;
file.write(sprintf('%0' + (remaining - 1) + 'd\n', 0)); file.close();
assert(!uptime_event(a, full_day + 60, true, 60), 'daily_journal_cannot_grow_past_limit');
assert(uptime_report('' + full_day, '' + (full_day + 90), full_day + 90).truncated, 'journal_saturation_is_visible');
let resumed = { id: sprintf('%064x', 3), name: 'Resumed shard' };
assert(uptime_event(resumed, bound - 30, false, 60), 'late_append_after_ram_loss');
let prefix = uptime_report('' + sample_day, '' + end, end);
assert(prefix.ok && filter(prefix.rows, row => row.id == resumed.id)[0]?.down == 60 &&
       filter(prefix.rows, row => row.id == long_a.id)[0]?.down > 40000, 'archive_prefix_survives_ram_restart');
assert(uptime_snapshot(full_day + 90), 'snapshot_resumed_shard');
let resumed_log = filter(fs.lsdir(live), name => index(name, sample_log + '-') == 0 && !match(name, /[.]/))[0];
assert(fs.unlink(live + '/' + resumed_log), 'read_multiple_archived_shards_for_one_day');
assert(sprintf('%J', prefix) == sprintf('%J', uptime_report('' + sample_day, '' + end, end)), 'combined_day_summary_matches_exact');
let broken_day = full_day + 86400, next_day = broken_day + 86400;
assert(uptime_event(a, next_day - 60, true, 60), 'write_history_before_interrupted_append');
let broken_log = filter(fs.lsdir(live), name => index(name, '' + int(broken_day / 86400) + '-') == 0 && !match(name, /[.]/))[0];
let broken = fs.open(live + '/' + broken_log, 'a');
broken.write('[1,2'); broken.close();
assert(uptime_event(b, next_day, true, 60) && uptime_event(b, next_day + 60, true, 60), 'write_following_day_dictionary');
let repaired = uptime_report('' + (next_day - 60), '' + (next_day + 120), next_day + 120);
assert(repaired.ok && repaired.truncated && filter(repaired.rows, row => row.id == b.id)[0]?.up == 120,
       'incomplete_line_cannot_hide_next_day_dictionary');
print(sprintf('%J\n', { passed: count }));

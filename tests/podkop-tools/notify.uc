// SPDX-License-Identifier: GPL-2.0-only
// Run a private copy of the real module and detached worker. The only transport
// is a local process reading stdin. Never use the router's UCI or credentials.
import * as fs from 'fs';
let checks = 0;
function check(ok, test) { if (!ok) die(test); checks++; }
const DIR = fs.mkdtemp('/tmp/toolkit-notify-XXXXXX'), LIB = '/usr/libexec/podkop-tools';
check(!!DIR, 'private_fixture');
const SECRET = DIR + '/telegram.json', PENDING = DIR + '/notify.pending', LAST = DIR + '/notify.last';
const RECEIPT = DIR + '/receipt', WORKER = DIR + '/worker.uc', STUB = DIR + '/transport.uc';
let source = fs.readfile(LIB + '/notify.uc');
source = replace(source, '/etc/config/podkop_tools', DIR + '/podkop_tools');
source = replace(source, '/etc/podkop-tools', DIR);
source = replace(source, '/tmp/podkop-tools', DIR);
source = replace(source, '/usr/bin/curl', '/usr/bin/ucode ' + STUB + ' ' + DIR);
let worker = replace(fs.readfile(LIB + '/notify-worker.uc'), LIB, DIR);
check(index(source, '/usr/bin/ucode ' + STUB) >= 0 && index(source, 'curl -q') < 0 &&
    index(source, '/etc/') < 0 && index(source, '/tmp/podkop-tools') < 0 &&
    index(worker, DIR + '/notify.uc') >= 0 && index(worker, LIB) < 0, 'isolated_worker');
fs.writefile(DIR + '/notify.uc', source);
fs.writefile(WORKER, worker);
let queue = loadstring("import { queue_notification } from '" + DIR + "/notify.uc'; return queue_notification;")();
fs.writefile(STUB, `
import * as fs from 'fs';
let dir = shift(ARGV);
fs.writefile(dir + '/attempt', '1');
let body = fs.stdin.read('all');
let secret = json(fs.readfile(dir + '/telegram.json'));
let args = join(' ', ARGV);
let parent = match(fs.readfile('/proc/self/status'), /PPid:[[:space:]]+([0-9]+)/)[1];
for (let cmd in [fs.readfile('/proc/self/cmdline'), fs.readfile('/proc/' + parent + '/cmdline'),
                 fs.readfile('/proc/self/environ')])
    if (!cmd || index(cmd, secret.token) >= 0 || index(cmd, '' + secret.chat_id) >= 0) exit(11);
if (args != '-q --proto =https --noproxy * --max-redirs 0 --connect-timeout 2 --max-time 3 --max-filesize 16384 --silent --fail --output /dev/null --config -') exit(12);
let lines = split(body, '\\n');
if (length(lines) != 4 || lines[0] !== 'url = "https://api.telegram.org/bot' + secret.token + '/sendMessage"' ||
    lines[1] !== 'data-urlencode = "chat_id=' + secret.chat_id + '"' || lines[3] !== '') exit(13);
let messages = ['Активный сервер не отвечает.', 'Активный сервер изменился.', 'Не удалось обновить подписку.'];
let rest = lines[2], seen = '';
for (let i, message in messages) {
    if (index(rest, message) < 0) continue;
    seen += i;
    rest = replace(rest, ' ' + message, '');
}
if (!length(seen) || rest != 'data-urlencode = "text=Subscription Toolkit."') exit(14);
fs.writefile(dir + '/receipt', (fs.readfile(dir + '/receipt') ?? '') + seen);
// Simulate a noisy transport. Both output streams must be discarded.
print(secret.token); warn('' + secret.chat_id);
if (fs.stat(dir + '/timeout')) sleep(9000);
if (fs.stat(dir + '/fail')) exit(22);
`);

let token = '123456789:' + sprintf('%035d', 42), chat = '-1009876543210';
function settings(flag) {
    fs.writefile(DIR + '/podkop_tools', "config tools 'main'\n option telegram_enabled '" + flag + "'\n");
}
function credentials(data) {
    fs.writefile(SECRET, sprintf('%J', data));
    fs.chmod(SECRET, 0600);
}
function run(expected) {
    fs.unlink(RECEIPT);
    fs.unlink(DIR + '/attempt');
    let pipe = fs.popen('ucode ' + WORKER + ' 2>&1', 'r');
    let output = pipe.read('all'), code = pipe.close();
    check(!code && !length(output), 'worker_suppresses_transport_and_parser_errors');
    check(!!fs.stat(DIR + '/attempt') == !!length(expected), 'process_only_for_valid_requests');
    check((fs.readfile(RECEIPT) ?? '') === expected, 'transport_receipt_' + checks);
    for (let path in [PENDING, LAST]) {
        let text = fs.readfile(path) ?? '';
        check(index(text, token) < 0 && index(text, chat) < 0, 'no_credentials_in_queue');
    }
}
function mono() { return int(+split(fs.readfile('/proc/uptime'), ' ')[0]); }

credentials({token, chat_id:chat});
check(!queue('switch') && !fs.stat(PENDING), 'disabled_by_default');
settings(0);
check(!queue('outage') && !fs.stat(LAST), 'disabled_no_queue_files');
settings(1);
check(!queue('switch\nother') && !queue('server name') && !queue(null) &&
      !queue('__proto__') && !fs.stat(PENDING), 'fixed_events_only');
fs.chmod(SECRET, 0640);
check(!queue('switch'), 'reject_readable_secret');
fs.chmod(SECRET, 0600);
check(fs.chown(SECRET, 65534, 65534) && !queue('switch'), 'reject_non_root_owner');
check(fs.chown(SECRET, 0, 0) && system(['ln', SECRET, DIR + '/hard']) === 0 &&
      !queue('switch'), 'reject_hard_link');
fs.unlink(DIR + '/hard');
fs.rename(SECRET, DIR + '/target');
fs.symlink(DIR + '/target', SECRET);
check(!queue('switch'), 'reject_symlink');
fs.unlink(SECRET);
check(!queue('switch'), 'reject_missing_secret');
fs.rename(DIR + '/target', SECRET);
check(queue('outage') && !queue('outage') && queue('switch') && queue('subscription'), 'deduplicate_pending');
check(!fs.stat(RECEIPT) && (fs.stat(PENDING).mode & 0777) == 0600, 'producer_does_not_dispatch');
settings(0);
run('');
settings(1);
run('');
check(queue('switch'), 'credentials_rechecked_by_worker');
fs.chmod(SECRET, 0644);
run('');
for (let data in [{token:token + '\noutput = bad', chat_id:chat}, {token, chat_id:chat + '"\n'},
                  {token:token + '\x00ignored', chat_id:chat}, {token, chat_id:chat + '\x00ignored'},
                  {token, chat_id:0}, {token, chat_id:{}}, {token:'bad', chat_id:chat}]) {
    credentials(data);
    check(queue('switch'), 'queue_never_parses_secret');
    run('');
}
fs.writefile(SECRET, '{');
check(queue('subscription'), 'malformed_file_queued');
run('');
credentials({token, chat_id:chat});
check(queue('outage') && queue('subscription') && queue('switch'), 'three_events_one_batch');
run('012');
check(!queue('outage') && !queue('switch') && !queue('subscription'), 'cooldown_per_type');
run('');
let last = json(fs.readfile(LAST));
last.switch = mono() - 900;
fs.writefile(LAST, sprintf('%J', last));
check(queue('switch') && !queue('outage'), 'only_expired_type_allowed');
fs.writefile(DIR + '/fail', '1');
run('1');
check(!queue('switch'), 'no_retries_on_error');
fs.unlink(DIR + '/fail');
fs.writefile(LAST, '{}');
fs.writefile(PENDING, sprintf('%J', { outage:mono() - 301, 'switch':mono() + 60, unknown:mono() }));
fs.chmod(PENDING, 0600);
run('');
fs.writefile(PENDING, '{');
fs.chmod(PENDING, 0600);
run('');
check(!fs.lstat(PENDING), 'corrupt_queue_does_not_restart_worker_forever');
let lock = fs.open(LAST, 'r+');
check(lock.lock('xn') && !queue('outage'), 'queue_never_waits_on_worker');
lock.close();
credentials({token, chat_id:123456789});
fs.writefile(DIR + '/timeout', '1');
check(queue('subscription'), 'integer_chat_id');
let start = mono();
run('2');
check(mono() - start < 7 && !queue('subscription'), 'bounded_timeout_and_cooldown');
for (let name in fs.lsdir(DIR)) fs.unlink(DIR + '/' + name);
fs.rmdir(DIR);
print(sprintf('PASS Telegram notifications (%d checks)\n', checks));

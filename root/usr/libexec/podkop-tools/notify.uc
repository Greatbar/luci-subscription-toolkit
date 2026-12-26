// SPDX-License-Identifier: GPL-2.0-only
// Only event codes and monotonic timestamps enter the tmpfs queue.
import * as fs from 'fs';
import { cursor } from 'uci';

const BASE = '/etc/podkop-tools', TMP = '/tmp/podkop-tools';
const SECRET = BASE + '/telegram.json', PENDING = TMP + '/notify.pending', LAST = TMP + '/notify.last';
const MESSAGES = {
    outage: 'Активный сервер не отвечает.',
    'switch': 'Активный сервер изменился.',
    subscription: 'Не удалось обновить подписку.'
};

function enabled() {
    let c = cursor();
    return c.load('/etc/config/podkop_tools') === true && c.get('podkop_tools', 'main', 'telegram_enabled') === '1';
}
function private_dir(path) {
    let s = fs.lstat(path);
    return s?.type == 'directory' && s.uid == 0 && !(s.mode & 077);
}
function private_file(s) {
    return s?.type == 'file' && s.uid == 0 && s.nlink == 1 && (s.mode & 07777) == 0600 && s.size <= 1024;
}
function credentials() {
    if (!private_dir(BASE)) return null;
    let s = fs.lstat(SECRET);
    if (!private_file(s)) return null;
    let f = fs.open(SECRET, 'r');
    if (!f) return null;
    let current = fs.stat('/proc/self/fd/' + f.fileno());
    let raw = private_file(current) && current.inode == s.inode ? f.read(1025) : null;
    f.close();
    if (!raw || length(raw) != s.size) return null;
    let data = json(raw);
    if (type(data?.token) != 'string' || (type(data.chat_id) != 'int' && type(data.chat_id) != 'string')) return null;
    let chat = '' + data.chat_id;
    if (match(data.token, /^[1-9][0-9]{0,19}:[a-zA-Z0-9_-]{20,128}$/)?.[0] !== data.token ||
        match(chat, /^-?[1-9][0-9]{0,15}$/)?.[0] !== chat) return null;
    return { token:data.token, chat };
}
function recent(at, now, seconds) {
    return type(at) == 'int' && at >= 0 && at <= now && now - at < seconds;
}
function times(raw) {
    let saved, result = {};
    try { saved = raw ? json(raw) : {}; } catch (e) { return {}; }
    for (let event in keys(MESSAGES))
        if (type(saved?.[event]) == 'int') result[event] = saved[event];
    return result;
}
// This independent, nonblocking lock covers only queue updates. Reserve the
// cooldown before dispatch, including on timeout, and never retry a send.
function locked(update) {
    if (!private_dir(TMP)) return false;
    let last = fs.lstat(LAST), pending = fs.lstat(PENDING);
    if ((last && !private_file(last)) || (pending && !private_file(pending))) return false;
    let f = fs.open(LAST, last ? 'r+' : 'wx+', 0600);
    if (!f) return false;
    let result = false;
    try {
        if (f.lock('xn')) {
            let now = int(+split(fs.readfile('/proc/uptime'), ' ')[0]);
            result = update(now, times(f.read(1024)), times(fs.readfile(PENDING, 1024)), f);
        }
    } catch (e) { /* A notification must never interfere with a routing job. */ }
    f.close();
    return result;
}
export function queue_notification(event) {
    try {
        if (type(event) != 'string' || index(keys(MESSAGES), event) < 0 || !enabled() ||
            !private_dir(BASE) || !private_file(fs.lstat(SECRET))) return false;
        return locked((now, last, pending) => {
            if (recent(last[event], now, 900) || recent(pending[event], now, 300)) return false;
            pending[event] = now;
            let f = fs.open(PENDING, 'w', 0600);
            if (!f) return false;
            let data = sprintf('%J', pending), ok = f.write(data) == length(data);
            f.close();
            return ok;
        });
    } catch (e) { return false; }
};

function claim(now, last, pending, file) {
    if (!fs.unlink(PENDING) || !enabled()) return null;
    let messages = [];
    for (let event in keys(MESSAGES)) {
        if (!recent(pending[event], now, 300) || recent(last[event], now, 900)) continue;
        push(messages, MESSAGES[event]);
        last[event] = now;
    }
    if (!length(messages)) return null;
    let auth = credentials(), data = sprintf('%J', last);
    if (!auth || file.seek(0) == null || file.write(data) != length(data) ||
        !file.flush() || !file.truncate(length(data))) return null;
    return 'url = "https://api.telegram.org/bot' + auth.token + '/sendMessage"\n' +
        'data-urlencode = "chat_id=' + auth.chat + '"\n' +
        'data-urlencode = "text=Subscription Toolkit. ' + join(' ', messages) + '"\n';
}

// Called only by the detached worker. No URL, chat, response or diagnostic
// appears in argv, the environment, a temporary curl config, or task output.
export function send_notifications() {
    try {
        if (!fs.lstat(PENDING)) return;
        let body = locked(claim);
        if (!body) return;
        let pipe = fs.popen('/usr/bin/timeout -s TERM -k 1 4 /usr/bin/curl -q --proto =https --noproxy "*" ' +
            '--max-redirs 0 --connect-timeout 2 --max-time 3 --max-filesize 16384 ' +
            '--silent --fail --output /dev/null --config - >/dev/null 2>&1', 'w');
        if (!pipe) return;
        pipe.write(body);
        pipe.close();
    } catch (e) { /* Best effort only. Never log transport errors. */ }
};

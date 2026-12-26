// SPDX-License-Identifier: GPL-2.0-only
// This entry point runs inside a disposable, offline OpenWrt container.
import * as fs from 'fs';
import { provider_record, parse_provider, canonical, encode, decode } from '/usr/libexec/podkop-tools/model.uc';

function check(ok) { if (!ok) die('invalid_profile'); }

function component(text) {
    check(!match(text, /%00/) && !match(replace(text, /%[0-9a-fA-F]{2}/g, ''), /%/));
    let value = decode(text);
    check(type(value) == 'string' && !match(value, /[[:cntrl:]]/));
    return value;
}

// Only map URI options with an exact client representation. Do not feed a
// converted link back through Podkop, which has a different query grammar.
function from_link(link) {
    let parts = split(split(link, '#', 2)[0], '?', 2);
    let m = match(parts[0], /^(vless|hy2|hysteria2):\/\/([^@]+)@(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9._-]+):([0-9]{1,5})\/?$/);
    check(m && int(m[4]) > 0 && int(m[4]) <= 65535);
    let account = component(m[2]), address = trim(m[3], '[]'), port = int(m[4]), params = {};
    for (let pair in split(parts[1] ?? '', '&')) {
        if (!pair) continue;
        let kv = split(pair, '=', 2);
        check(length(kv) == 2 && !exists(params, kv[0]));
        params[kv[0]] = component(kv[1]);
    }
    let take = (key, fallback) => {
        let value = params[key] ?? fallback;
        delete params[key];
        return value;
    };
    let sni = take('sni');
    if (m[1] != 'vless') {
        check(take('insecure','0') === '0');
        let out = { type:'hysteria2', server:address, server_port:port,
            password:account, tls:{enabled:true,...(sni ? {server_name:sni} : {})} };
        if (exists(params, 'obfs')) {
            check(take('obfs') == 'salamander' && params['obfs-password']);
            out.obfs = {type:'salamander',password:take('obfs-password')};
        }
        check(!length(keys(params)));
        return {core:'sing-box', out};
    }
    let settings = {address, port, id:account, encryption:take('encryption','none')};
    if (exists(params,'flow')) settings.flow = take('flow');
    let stream = {network:take('type','tcp'),security:take('security','none')};
    if (stream.network == 'grpc') {
        check(take('mode','gun') == 'gun');
        stream.grpcSettings = {serviceName:take('serviceName','')};
    } else if (stream.network == 'ws') {
        stream.wsSettings = {path:take('path','/'),host:take('host','')};
    } else check(index(['tcp','raw'],stream.network) >= 0 && take('headerType','none') == 'none');
    if (stream.security == 'none') check(!sni);
    else {
        let tls = sni ? {serverName:sni} : {};
        if (exists(params,'fp')) tls.fingerprint = take('fp');
        if (stream.security == 'reality') {
            check(params.pbk && tls.fingerprint);
            stream.realitySettings = {...tls,publicKey:take('pbk'),shortId:take('sid','')};
            if (exists(params,'spx')) stream.realitySettings.spiderX = take('spx');
        } else {
            check(stream.security == 'tls' && index(['0','false'],take('allowInsecure','0')) >= 0);
            if (params.alpn) tls.alpn = split(take('alpn'), ',');
            stream.tlsSettings = tls;
        }
    }
    if (exists(params,'fm')) stream.finalmask = json(take('fm'));
    check(!length(keys(params)));
    return {core:'xray',out:{protocol:'vless',settings,streamSettings:stream}};
}

function convert(record) {
    let parsed = type(record) == 'string' ? from_link(record) : {core:'xray',out:record};
    if (parsed.core == 'sing-box') return parsed;
    let out = parsed.out, settings = out.settings, stream = out.streamSettings;
    check(type(settings) == 'object' && type(stream) == 'object' &&
        !out.proxySettings && !stream.sockopt?.dialerProxy && !stream.tlsSettings?.allowInsecure);
    if (out.protocol == 'hysteria') {
        check(settings.version === 2 && stream.network == 'hysteria' && stream.security == 'tls' &&
            stream.hysteriaSettings?.version === 2 && stream.hysteriaSettings.auth);
    } else {
        check(out.protocol == 'vless');
        if (exists(settings,'vnext')) {
            // Xray 26.12.22 requires flat settings. Refuse ambiguous peers,
            // duplicate fields and additional options that would be discarded.
            check(length(keys(settings)) == 1 && type(settings.vnext) == 'array' && length(settings.vnext) == 1);
            let peer = settings.vnext[0];
            check(type(peer?.users) == 'array' && length(peer.users) == 1 && length(keys(peer)) == 3 &&
                peer.address && peer.port && type(peer.users[0]) == 'object' &&
                !exists(peer.users[0],'address') && !exists(peer.users[0],'port'));
            settings = {address:peer.address,port:peer.port,...peer.users[0]};
            parsed.out = {...out,settings};
        }
        check(settings.id && type(settings.encryption) == 'string' && length(settings.encryption) &&
            (settings.encryption != 'none' || index(['tls','reality'], stream.security) >= 0));
    }
    check(type(settings.address) == 'string' && length(settings.address) &&
        type(settings.port) == 'int' && settings.port > 0 && settings.port <= 65535);
    if (exists(stream, 'finalMask')) {
        check(!exists(stream,'finalmask'));
        stream = {...stream,finalmask:stream.finalMask};
        delete stream.finalMask;
        parsed.out = {...parsed.out,streamSettings:stream};
    }
    if (exists(stream,'finalmask')) {
        check(type(stream.finalmask) == 'object' && length(keys(stream.finalmask)));
        for (let key, value in stream.finalmask) {
            if (key == 'quicParams') check(type(value) == 'object');
            else {
                check(index(['tcp','udp'],key) >= 0 && type(value) == 'array');
                for (let rule in value) check(type(rule?.type) == 'string' && length(rule.type));
            }
        }
    }
    return parsed;
}

function conversion_tests() {
    let mask = {tcp:[{type:'fragment',settings:{packets:'tlshello',length:'50-150',interval:'10-20'}}]};
    let link = 'vless://00000000-0000-4000-8000-000000000001@127.0.0.1:9443?security=reality&fp=chrome' +
        '&sni=host.invalid&pbk=fixture&sid=1234&type=tcp&encryption=fixture%2Btest%3D&fm=' + encode(canonical(mask));
    let data = convert(link);
    check(data.core == 'xray' && data.out.settings.encryption === 'fixture+test=' &&
        canonical(data.out.streamSettings.finalmask) === canonical(mask) &&
        data.out.streamSettings.realitySettings.shortId === '1234');
    let classic = {protocol:'vless', settings:{vnext:[{address:'127.0.0.1',port:9443,
        users:[{id:data.out.settings.id,encryption:'fixture+test='}]}]},streamSettings:data.out.streamSettings};
    check(canonical(convert(classic).out) == canonical(data.out));
    let uri = 'hy2://test%3Afixture%40host@127.0.0.1:9444/?sni=localhost&obfs=salamander&obfs-password=test%26case';
    let hy = convert(uri);
    check(hy.core == 'sing-box' && hy.out.password === 'test:fixture@host' &&
        hy.out.tls.server_name == 'localhost' && hy.out.obfs.password === 'test&case');
    for (let bad in [link + '&fm=bad', link + '&unknown=1', link + '&allowInsecure=1',
        replace(link, /&fm=.*/, '&fm=' + encode('{"unexpected":[]}')),
        replace(link, /&fm=.*/, '&fm=' + encode('{"tcp":true}')),
        replace(link, /&fm=.*/, '&fm=not-json'), uri + '&insecure=1', uri + '&pinSHA256=test',
        {...classic,settings:{...classic.settings,id:'extra'}}, {...classic,proxySettings:{tag:'missing'}}]) {
        let failed = false;
        try { convert(bad); } catch (e) { failed = true; }
        check(failed);
    }
}

function write_config(name, value) {
    let text = sprintf('%J', value);
    let file = fs.open('/tmp/' + name + '.json','w',0600);
    check(file && file.write(text) == length(text));
    file.close();
}

function command(cmd) {
    check(system('(' + cmd + ') >/dev/null 2>&1') == 0);
}

// Only this mode accepts a caller's data. Do not copy the feed's routing,
// inbounds, DNS or log configuration. Never start a proxy for these records.
function check_file() {
    let source = fs.stdin.read(2097153);
    let profile = convert(provider_record(source, int(ARGV[1]), ARGV[2] ? int(ARGV[2]) : null));
    write_config('profile',{outbounds:[profile.out]});
    if (profile.core == 'xray') command('xray run -test -config /tmp/profile.json');
    else command('sing-box check -c /tmp/profile.json');
    print(profile.core, '\n');
}

// The demo sees only ephemeral generated profiles. All endpoints, including
// the sole HTTP destination, are loopback in an isolated network namespace.
function demo() {
    conversion_tests();
    command('mkdir /tmp/www && echo fixture >/tmp/www/health && chmod 644 /tmp/www/health && ' +
        'uhttpd -h /tmp/www -p 127.0.0.1:19851');
    command('openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost ' +
        '-addext subjectAltName=DNS:localhost,IP:127.0.0.1 -keyout /tmp/key -out /tmp/cert');
    let proc = fs.popen('xray vlessenc 2>/dev/null','r'), keys = proc.read('all');
    check(proc.close() == 0);
    let pair = match(keys, /"decryption": "([^"]+)"\n"encryption": "([^"]+)"/);
    check(pair && pair[1] && pair[2]);
    let address = '127.0.0.1', id = '00000000-0000-4000-8000-000000000001';
    let tls = {enabled:true,certificate_path:'/tmp/cert',key_path:'/tmp/key'};
    let stream = {network:'raw',security:'tls',tlsSettings:{certificates:[
        {certificateFile:'/tmp/cert',keyFile:'/tmp/key'}]}};
    write_config('hysteria',{inbounds:[{type:'hysteria2',listen:address,listen_port:19443,
        users:[{name:'fixture',password:'fixture'}],tls}]});
    let hy = [{remarks:'Lab HY2',outbounds:[{protocol:'hysteria',settings:{version:2,address,port:19443},
        streamSettings:{network:'hysteria',security:'tls',tlsSettings:{serverName:'localhost'},
            hysteriaSettings:{version:2,auth:'fixture'}}}]}];
    let mask = {tcp:[{type:'fragment',settings:{packets:'tlshello',length:'50-150',interval:'10-20'}}]};
    let uris = [], inbounds = [];
    for (let i=0; i<10; i++) {
        let encrypted = i >= 6, port = 18443+i;
        push(inbounds,{listen:address,port,protocol:'vless',streamSettings:stream,
            settings:{clients:[{id}],decryption:encrypted ? pair[1] : 'none'}});
        push(uris, 'vless://' + id + '@' + address + ':' + port +
            '?security=tls&sni=localhost&type=tcp&encryption=' + encode(encrypted ? pair[2] : 'none') +
            (i < 6 || i == 9 ? '&fm=' + encode(canonical(mask)) : '') + '#test-' + i);
    }
    write_config('exit',{inbounds,outbounds:[{protocol:'freedom',settings:{firewall:[
        {action:'allow',network:'tcp',ip:['127.0.0.1/32'],port:19851},{action:'block',delay:0}
    ]}}]});
    let feeds = [canonical(hy),b64enc(join('\n',uris))];
    let native = parse_provider(feeds[0],true,[],true);
    check(native.report.accepted == 1 && native.nodes[0].outbound.type == 'hysteria2');
    let node = native.nodes[0].outbound;
    write_config('native',{inbounds:[{type:'socks',listen:address,listen_port:19211}],
        outbounds:[{...node,tls:{...node.tls,certificate_path:'/tmp/cert'}}]});
    let client = {inbounds:[],outbounds:[{protocol:'blackhole',tag:'unmatched'}],routing:{rules:[]}};
    for (let source in feeds) {
        let parsed = parse_provider(source, true);
        check(!length(parsed.nodes) && !parsed.report.accepted);
        if (parsed.report.format == 'base64') check(parsed.report.reasons.vless_fm == 6 &&
            parsed.report.reasons.unsupported_vless_encryption == 3 && parsed.report.reasons.vless_encryption_fm == 1);
        for (let pos in parsed.report.rejected) {
            let profile = convert(provider_record(source,pos.record,pos.outbound));
            let i = length(client.inbounds), inbound = 'in-' + i, outbound = 'out-' + i;
            check(profile.core == 'xray');
            profile.out.streamSettings.tlsSettings.certificates = [{usage:'verify',certificateFile:'/tmp/cert'}];
            push(client.inbounds,{listen:address,port:19200+i,protocol:'socks',tag:inbound});
            push(client.outbounds,{...profile.out,tag:outbound});
            push(client.routing.rules,{type:'field',inboundTag:[inbound],outboundTag:outbound});
        }
    }
    check(length(client.inbounds) == 11);
    write_config('client',client);
    command('sing-box check -c /tmp/hysteria.json && sing-box check -c /tmp/native.json && ' +
        'xray run -test -config /tmp/exit.json && ' +
        'xray run -test -config /tmp/client.json');
    command('sing-box run -c /tmp/hysteria.json & sing-box run -c /tmp/native.json & echo $! >/tmp/native.pid; ' +
        'xray run -config /tmp/exit.json & ' +
        'xray run -config /tmp/client.json & echo $! >/tmp/client.pid');
    sleep(700);
    let probe = port => {
        let req = fs.popen('curl --disable --silent --fail --max-time 3 --noproxy "" ' +
            '--proxy socks5h://127.0.0.1:' + port + ' http://127.0.0.1:19851/health 2>/dev/null','r');
        let body = req.read('all');
        return req.close() == 0 && body == 'fixture\n';
    };
    for (let inbound in client.inbounds) check(probe(inbound.port));
    check(probe(19211));
    command('kill "$(cat /tmp/client.pid)" "$(cat /tmp/native.pid)"');
    sleep(250);
    for (let inbound in client.inbounds) check(!probe(inbound.port));
    check(!probe(19211));
    command('curl --disable --silent --fail --max-time 2 --noproxy "*" http://127.0.0.1:19851/health');
    print('demo\n');
}

if (ARGV[0] == 'demo') demo();
else if (ARGV[0] == 'check') check_file();
else die('invalid_mode');

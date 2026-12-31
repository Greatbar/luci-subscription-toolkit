#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-only
# Copyright (C) 2026 LuCI Subscription Toolkit contributors
"""Real OpenWrt userspace/APK/procd + stock sing-box, isolated Docker bridge.

No router access. Fixtures use generated credentials, an ephemeral CA and a
controlled HTTPS endpoint. No production subscription is contacted.
"""
import argparse, base64, concurrent.futures, copy, hashlib, http.server, json, os, pathlib, socket, ssl
import struct, subprocess, sys, tarfile, threading, time

ROOT = pathlib.Path(__file__).resolve().parents[2]
LAB = ROOT / '.build/lab'
SOURCES = ROOT / '.build'
NETWORK = 'subscription-toolkit-test'
IMAGE = 'subscription-toolkit-openwrt:25.12.5'
NATIVE = SOURCES / 'podkop-0.7.22/podkop/files'
APK = SOURCES / 'openwrt-imagebuilder-25.12.5-x86-64.Linux-x86_64/staging_dir/host/bin/.apk.bin'
MAIN, EXIT = 'subscription-toolkit-test-main', 'subscription-toolkit-test-exit'
UUID = '00000000-0000-4000-8000-000000000001'
TOKEN = 'PRIVATE_LAB_SUBSCRIPTION_TOKEN'
results = []

def command(args, check=True, text=True):
    r = subprocess.run(args, capture_output=True, text=text)
    if check and r.returncode:
        raise RuntimeError('command failed: ' + ' '.join(map(str,args[:4])) + '\n' + (r.stdout+r.stderr if text else ''))
    return r
def dex(*args, check=True): return command(['docker','exec',MAIN,*args],check=check)
def cp(source,target,container=MAIN):
    source=pathlib.Path(source)
    subprocess.run(['docker','exec','-i',container,'sh','-c','cat > "$1" && chmod "$2" "$1"','fixture-copy',target,oct(source.stat().st_mode & 0o777)[2:]],input=source.read_bytes(),check=True)
def write(target,data,container=MAIN):
    path=LAB/'write.tmp';path.write_text(data);path.chmod(0o600);cp(path,target,container);path.unlink()
def write_signed_state(state):
    """Test-only clock adjustment: retain r6 checksum validation in all real jobs."""
    dex('mkdir','-p','/tmp/podkop-tools/job','/tmp/podkop-tools/job/read-delta')
    prefix=(ROOT/'root/usr/libexec/podkop-tools/backend.uc').read_text().split('let command = ARGV')[0]
    write('/tmp/fixture-state.json',json.dumps(state))
    write('/tmp/fixture-state.uc',prefix+"\nsave_state(BASE+'/state.json',json(fs.readfile('/tmp/fixture-state.json')));\n")
    dex('ucode','/tmp/fixture-state.uc')
    dex('rm','-rf','/tmp/podkop-tools/job','/tmp/fixture-state.json','/tmp/fixture-state.uc')
def uci(key,value): dex('uci','set',key+'='+str(value));dex('uci','commit')
def task(name,*args,check=True):
    if name=='apply' and not args:args=(public()['pending_version'],)
    r=dex('/usr/libexec/podkop-tools/task',name,*args,check=check)
    assert TOKEN not in r.stdout+r.stderr, 'secret in task output'
    try:return json.loads(r.stdout)
    except ValueError:raise RuntimeError('non-JSON task result: '+r.stdout+r.stderr)
def record(name,condition):
    assert condition,name
    results.append(name);print('PASS',name,flush=True)
def public():return task('status')
def main_connected(endpoint):
    reply=dex('curl','-fsS','--max-time','3','--proxy','http://127.0.0.1:2080',
              '--noproxy','','--output','/dev/null','--write-out','%{http_code}',endpoint+'/health',check=False)
    return not reply.returncode and reply.stdout=='204'

def sources(state, endpoint, start_exit):
    # A size error is final. No retries through the active or reserve servers.
    original = state['profiles']
    before, old_pid, active = fingerprint(), pid(), public()['selected_id']

    # Two independent native generations take about 9 s each on an AX6S.
    # Delay only the fixture generator, leaving its contract check and output intact.
    journal = '/etc/podkop-tools/selection.json'
    generator = '/usr/libexec/podkop-tools/generate'
    meta = dex('cat', journal, check=False).stdout
    preferred = next(n['id'] for n in public()['nodes'] if n['id'] != active)
    write(journal, json.dumps({**json.loads(meta or '{}'), 'selected_id': active, 'preferred_id': preferred}))
    write('/tmp/podkop-tools/reserve-fetch.json', json.dumps({'at': int(time.time()) - 901, 'selected_id': active}))
    state['profiles'] = copy.deepcopy(original)
    state['profiles'][0]['remarks'] = 'reserve refresh'
    dex('mv', generator, generator+'.native')
    try:
        write(generator, '#!/bin/sh\n[ "$1" = --check ] || /bin/busybox sleep 8\nexec "$0.native" "$@"\n')
        dex('chmod', '755', generator)
        stages = {}
        with concurrent.futures.ThreadPoolExecutor(1) as pool:
            refresh = pool.submit(task, 'health')
            while not refresh.done():
                view = public()
                progress = view.get('subscription_progress')
                if progress:
                    assert view['busy'] and set(progress) == {'stage','elapsed_seconds'}
                    stages[progress['stage']] = progress['elapsed_seconds']
                time.sleep(.4)
            refresh.result()
        view = public()
        record('reserve_refresh_allows_two_slow_generations',
               view['pending_confirmable'] and not view.get('fetch_stage_error') and
               view['selected_id']==active and pid()==old_pid and fingerprint()==before)
        record('progress_tracks_both_generations_and_clears',
               stages.get('candidate', -1) > stages.get('baseline', -1) >= 0 and not view.get('subscription_progress'))
        write(generator, '#!/bin/sh\n[ "$1" = --check ] || { /bin/busybox sleep 2; exit 1; }\n')
        dex('chmod', '755', generator)
        token, other = os.urandom(32).hex(), os.urandom(32).hex()
        def subscription_rpc(method, key):
            output = dex('ubus', 'call', 'podkop-tools', method, json.dumps({'token':key})).stdout
            assert TOKEN not in output and endpoint not in output
            return json.loads(output)
        queued = subscription_rpc('fetch', token)
        record('fetch_rpc_acknowledges_token', queued == {'ok':True, 'queued':True, 'token':token})
        limit = time.monotonic() + 30
        observed = False
        while time.monotonic() < limit:
            view = subscription_rpc('status', token)
            if view.get('fetch_result'):
                break
            if view.get('subscription_progress') and not observed:
                assert not subscription_rpc('status', other).get('subscription_progress')
                observed = True
            time.sleep(.1)
        record('fetch_progress_and_receipt_belong_to_request', observed and
               view.get('fetch_result') == {'ok':True,'token':token,'error':None} and
               not subscription_rpc('status', other).get('fetch_result') and not public().get('fetch_result'))
        record('generator_failure_not_timeout_clears_preview',
               view['fetch_stage_error']=='generation_failed' and not view['pending'] and not view.get('subscription_progress'))
    finally:
        dex('mv', generator+'.native', generator)
        if meta: write(journal, meta)
        else: dex('rm', '-f', journal)
        dex('rm', '-f', '/tmp/podkop-tools/reserve-fetch.json', '/tmp/podkop-tools/health-v2.json')
        state['profiles'] = original

    def prepare_rename():
        state['profiles'] = copy.deepcopy(original)
        state['profiles'][0]['remarks'] = 'renamed'
        task('fetch')
        ready = public()
        assert ready['pending_confirmable']
        return ready['pending_version']

    def reject_oversized(case, expected, version):
        requests = sum(state['counts'].values())
        result = task('fetch', check=False)
        view = public()
        blocked = task('apply-prepared', version, check=False)
        record(f'oversized_{case}_single_request_preserves_MAIN',
               result.get('error') == view.get('fetch_error') == expected and
               not view['pending'] and not view['pending_confirmable'] and
               blocked.get('error') == 'pending_changed' and
               sum(state['counts'].values()) == requests + 1 and
               view['selected_id'] == active and view['count'] == len(original) and
               pid() == old_pid and fingerprint() == before and
               dex('test', '!', '-e', '/tmp/podkop-tools/job/response', check=False).returncode == 0)

    try:
        for size in (129, 200, 500):
            version = prepare_rename()
            profiles = [copy.deepcopy(original[0]) for _ in range(size)]
            for i, entry in enumerate(profiles):
                entry['outbounds'][0]['settings']['vnext'][0]['port'] = 10000 + i
            state['profiles'] = profiles
            expected = 'subscription_input_limit' if size > 256 else 'subscription_server_limit'
            reject_oversized(size, expected, version)

        # A truncated prefix is still valid JSON. It must never be treated as a full download.
        limit = 2 * 1024 * 1024
        for case, advertise in [('content_length', True), ('stream', False)]:
            state['subscription_size'] = (limit, advertise)
            version = prepare_rename()
            state['subscription_size'] = (limit + 1, advertise)
            reject_oversized(case, 'body_too_large', version)
    finally:
        state.pop('subscription_size', None)
        state['profiles'] = original

    def save_sources(payload):
        response=subprocess.run(['docker','exec','-i',MAIN,'/usr/libexec/rpcd/podkop-tools','call','source'],
                                input=json.dumps(payload),capture_output=True,text=True)
        assert TOKEN not in response.stdout+response.stderr
        return json.loads(response.stdout)

    def stored():
        return json.loads(dex('/usr/libexec/rpcd/podkop-tools','call','source_get').stdout)

    def read(path):
        return json.loads(dex('cat',path).stdout)

    primary=endpoint+'/sub?token='+TOKEN
    secondary=endpoint+'/sub-extra?token='+TOKEN
    third=endpoint+'/sub-third?token='+TOKEN
    before=fingerprint();old_pid=pid();selected=public()['selected_id']
    record('legacy_url_read_without_migration',stored()=={'url':primary,'urls':[primary]})
    task('fetch')
    good=copy.deepcopy(state['profiles'])
    alternate=copy.deepcopy(good)
    old_name=next(n['name'] for n in public()['nodes'] if n['id']==selected)
    different=next(profile for profile in alternate if profile['remarks']==old_name)
    different['outbounds'][0]['settings']['vnext'][0]['port']=14504
    state['extra_sources']={'/sub-third':alternate}
    assert save_sources({'urls':[third]})['ok']
    task('fetch')
    view=public()
    assert view['pending_confirmable'], (view['state'],view.get('fetch_error'),view.get('fetch_stage_error'))
    replacement=read('/etc/podkop-tools/pending.json')
    record('changing_single_source_does_not_transfer_an_active_id_by_name',
           replacement['fallback_used'] and all(n['id']!=selected for n in replacement['nodes']) and
           public()['selected_id']==selected and fingerprint()==before and pid()==old_pid)
    old_pending=dict(replacement)
    old_pending.pop('identity_version')
    write('/etc/podkop-tools/pending.json',json.dumps(old_pending))
    legacy_status=public()
    rejected=task('apply-prepared',old_pending['source_hash'],check=False)
    record('legacy_pending_snapshot_requires_refetch_without_switching',
           legacy_status['pending_stale'] and not legacy_status['pending_confirmable'] and
           rejected=={'ok':False,'error':'pending_expired'} and fingerprint()==before and pid()==old_pid)
    task('fetch')
    record('refetch_prepares_candidate_with_current_identity',
           public()['pending_confirmable'] and public()['selected_id']==selected)
    assert save_sources({'urls':[primary]})['ok']
    task('fetch')
    state['extra_sources']={'/sub-third':copy.deepcopy(good)}
    assert save_sources({'urls':[primary,third]})['ok']
    selected_name=next(n['name'] for n in public()['nodes'] if n['id']==selected)
    active=next(p for p in state['profiles'] if p['remarks']==selected_name)
    active['outbounds'][0]['settings']['vnext'][0]['port']=14504
    state['extra_sources']['/sub-third']=copy.deepcopy(state['profiles'])
    task('fetch')
    snapshot=read('/etc/podkop-tools/pending.json')
    record('known_primary_keeps_legacy_active_id_during_first_multi_fetch',
           snapshot['selected_id']==selected and not snapshot['fallback_used'] and pid()==old_pid)
    prefix=(ROOT/'root/usr/libexec/podkop-tools/backend.uc').read_text().split('let command = ARGV',1)[0]
    dex('mkdir','-p','/tmp/podkop-tools/job')
    write('/tmp/source-recovery-check.uc',prefix+"""
let accepted=state_seed(), current=actual_selection(accepted), pending=load(BASE+'/pending.json');
let target=filter(pending.nodes,n=>n.id==current)[0];
apply_candidate=function(candidate,urgent,reason){
    print(sprintf('%J',{same_id:candidate.selected_id==current,
        order_kept:canonical(candidate.source_order)==canonical(pending.source_order),urgent,reason}));
};
activate_verified(accepted,current,target,'outage',pending);
""")
    recovery=json.loads(dex('ucode','/tmp/source-recovery-check.uc').stdout)
    record('urgent_apply_uses_verified_source_metadata',
           recovery=={'same_id':True,'order_kept':True,'urgent':True,'reason':'profile_update'} and
           fingerprint()==before and pid()==old_pid)
    dex('rm','-f','/tmp/source-recovery-check.uc','/tmp/podkop-tools/job/hash')
    state['profiles']=copy.deepcopy(good)
    state['extra_sources']['/sub-third']=copy.deepcopy(good)
    task('fetch')
    record('mirror_only_refresh_records_origin_without_apply_or_reload',
           not public()['pending'] and fingerprint()==before and pid()==old_pid and
           all(n['source_group']==1 for n in public()['nodes']))
    rotated=next(p for p in state['profiles'] if p['remarks']==selected_name)
    rotated['outbounds'][0]['settings']['vnext'][0]['port']=14504
    state['extra_sources']['/sub-third']=copy.deepcopy(state['profiles'])
    task('fetch')
    snapshot=read('/etc/podkop-tools/pending.json')
    record('rotation_after_mirror_refresh_keeps_active_identity',
           snapshot['selected_id']==selected and not snapshot['fallback_used'] and fingerprint()==before and pid()==old_pid)
    state['profiles']=good
    state['extra_sources']={'/sub-extra':[copy.deepcopy(state['profiles'][0]),copy.deepcopy(state['profiles'][1])],
                            '/sub-third':[copy.deepcopy(state['profiles'][2])]}
    for path, number in [('/sub-extra',14504),('/sub-third',14505)]:
        profile=state['extra_sources'][path][-1]
        profile['remarks']=path
        profile['outbounds'][0]['settings']['vnext'][0]['port']=number
    start_exit((14501,14502,14503,14504,14505))
    combined=[primary,secondary,third]
    record('three_sources_saved_privately',save_sources({'urls':combined})['ok'] and stored()['urls']==combined and
           dex('ls','-l','/etc/config/podkop_tools_subscription').stdout.startswith('-rw-------'))
    task('fetch');version=public()['pending_version']
    status=public()
    record('mixed_formats_stage_union_with_one_duplicate',version and status['pending_count']==5 and status['skipped']==1 and
           TOKEN not in json.dumps(status) and fingerprint()==before and pid()==old_pid)
    def report(source):
        response=dex('ubus','call','podkop-tools','import_report',json.dumps({'source':source})).stdout
        assert TOKEN not in response and endpoint not in response and UUID not in response
        return json.loads(response)
    summary=status['import_summary']
    details=report(2)
    record('import_counts_cross_source_duplicates_without_leaking_profiles',
           [(r['format'],r['total'],r['accepted']) for r in summary['sources']]==
           [('json',3,3),('base64',2,1),('json',1,1)] and not summary['blocked'] and
           details['revision']==summary['revision'] and details['rejected']==[
             {'record':1,'outbound':None,'protocol':'vless','reason':'duplicate_connection'}] and
           not report(4)['ok'] and 'rejected' not in json.dumps(summary))
    record('identical_save_and_invalid_urls_preserve_pending',save_sources({'urls':combined})['ok'] and
           not save_sources({'urls':[primary,secondary.replace('https:', 'http:', 1)]})['ok'] and
           not save_sources({'urls':[primary,primary]})['ok'] and stored()['urls']==combined and public()['pending_version']==version)
    state['extra_sources']['/sub-extra']=None
    failed=task('fetch',check=False)
    record('partial_failure_invalidates_pending_but_keeps_working_MAIN',failed['error']=='subscription_unavailable_or_invalid' and
           not public()['pending'] and fingerprint()==before and pid()==old_pid and public()['selected_id']==selected)
    record('failed_download_clears_previous_import_report',not public()['import_summary'] and not report(2)['ok'])
    blocked=task('apply-prepared',version,check=False)
    record('partial_failure_blocks_prepared_apply',not blocked['ok'] and fingerprint()==before and pid()==old_pid and public()['count']==3)
    assert save_sources({'urls':combined})['ok']
    failed_status=public()
    assert failed_status['fetch_error']==failed['error'] and failed_status['last_apply_error']==blocked['error']
    assert save_sources({'urls':[primary,third]})['ok']
    updated=public()
    record('changing_only_extra_sources_resets_previous_errors',
           not any(updated.get(key) for key in ('fetch_error','fetch_stage_error','last_apply_error','last_apply_attempt',
                                               'apply_blocked_reason','apply_trigger','skipped','downloaded_count')) and
           stored()['urls']==[primary,third] and fingerprint()==before and pid()==old_pid)
    good_third=state['extra_sources']['/sub-third']
    state['extra_sources']['/sub-third']=[{'remarks':TOKEN,'outbounds':[
        {'protocol':'hysteria','settings':{'version':2}}, {'protocol':TOKEN}]}]
    requests=sum(state['counts'].values())
    blocked=task('fetch',check=False)
    record('incompatible_source_does_not_exhaust_fallback_budget',sum(state['counts'].values())==requests+2)
    rejected=report(2)
    view=public()
    record('incompatible_source_explains_block_and_preserves_MAIN',
           blocked.get('error')=='subscription_incompatible' and view['import_summary']['blocked'] and
           not view['pending'] and view['import_summary']['sources'][1]['accepted']==0 and
           [row['protocol'] for row in rejected['rejected']]==['hysteria2','other'] and
           TOKEN not in json.dumps(view) and pid()==old_pid and fingerprint()==before and view['selected_id']==selected)
    # Reproduce an Xray JSON feed plus a Base64 feed, without any real endpoints.
    main=copy.deepcopy(good)
    host=main[0]['outbounds'][0]['settings']['vnext'][0]['address']
    fragment={'tcp':[{'type':'fragment','settings':{'packets':'tlshello','length':'50-150','interval':'10-20'}}]}
    main[0]['outbounds'][0].setdefault('streamSettings',{})['finalmask']=fragment
    for i in range(9):
        main.append({'remarks':f'flat-{i}', 'outbounds':[{'protocol':'vless',
            'settings':{'address':host,'port':15100+i,'id':UUID,'encryption':'none'},
            'streamSettings':{'network':'raw'}}]})
    main.append({'remarks':TOKEN,'outbounds':[{'protocol':'hysteria','settings':{'version':2}}]})
    links=[]
    for i in range(25):
        encryption='none' if i < 21 else 'fixture'
        extra='&fm=fixture' if 15 <= i < 21 or i == 24 else ''
        links.append(f'vless://{UUID}@{host}:{15200+i}?type=tcp&encryption={encryption}{extra}#link-{i}')
    state['profiles']=main
    state['extra_sources']['/sub-third']=base64.b64encode('\n'.join(links).encode())
    task('fetch')
    view=public()
    summary=view['import_summary']
    rejected=report(2)
    record('all_38_records_accounted_for_without_activation',
           [(r['total'],r['accepted']) for r in summary['sources']]==[(13,12),(25,15)] and
           [r['without_fragment'] for r in summary['sources']]==[1,0] and
           summary['sources'][1]['reasons']=={'vless_fm':6,'unsupported_vless_encryption':3,'vless_encryption_fm':1} and
           report(1)['rejected'][0]['protocol']=='hysteria2' and len(rejected['rejected'])==10 and
           view['pending_count']==27 and view['skipped']==11 and view['pending_confirmable'] and
           not summary['blocked'] and TOKEN not in json.dumps(view) and
           view['count']==len(good) and fingerprint()==before and pid()==old_pid)
    state['extra_sources']['/sub-third']=[copy.deepcopy(main[0])]
    task('fetch',check=False)
    other=public()['import_summary']
    record('known_fragment_kept_only_for_its_own_subscription',
           other['blocked'] and other['sources'][1]['reasons']=={'vless_fm':1} and
           other['sources'][1]['without_fragment']==0 and fingerprint()==before and pid()==old_pid)
    state['profiles']=good
    state['extra_sources']['/sub-third']=good_third
    assert save_sources({'urls':combined})['ok']
    record('changed_sources_drop_import_details',not public()['import_summary'] and not report(2)['ok'])
    state['extra_sources']['/sub-extra']=[copy.deepcopy(state['extra_sources']['/sub-third'][0])]
    profile=state['extra_sources']['/sub-extra'][0]
    profile['remarks']='/sub-extra'
    profile['outbounds'][0]['settings']['vnext'][0]['port']=14504
    task('fetch');task('apply')
    record('merged_apply_preserves_active_id',public()['count']==5 and public()['selected_id']==selected and pid()!=old_pid)
    groups=public()['nodes']
    record('public_status_groups_by_source_without_exposing_private_keys',
           sorted(n['source_group'] for n in groups)==[1,1,1,2,3] and
           not any('source_key' in n for n in groups))
    order_fingerprint=fingerprint();order_pid=pid()
    assert save_sources({'urls':[third,secondary,primary]})['ok']
    task('fetch')
    reordered={n['name']:n['source_group'] for n in public()['nodes']}
    record('source_groups_follow_confirmed_url_order',
           reordered['/sub-third']==1 and reordered['/sub-extra']==2 and
           reordered[selected_name]==3 and not public()['pending'] and
           fingerprint()==order_fingerprint and pid()==order_pid)
    before=fingerprint();old_pid=pid()
    record('removing_additional_sources_only_changes_private_configuration',save_sources({'urls':[primary]})['ok'] and
           stored()['urls']==[primary] and fingerprint()==before and pid()==old_pid)
    task('fetch')
    record('single_source_still_stages_after_removal',public()['pending_count']==3 and public()['count']==5)
def pid():return dex('pgrep','-f',r'^/usr/bin/sing-box run -c /etc/sing-box/config.json').stdout.strip()
def fingerprint():return dex('sha256sum','/etc/config/podkop','/etc/sing-box/config.json').stdout

def mixed_profiles(state, server, start_exit):
    # Real stock Podkop generation, TLS/QUIC loopback and rollback. The
    # example password is generated for one test and never printed.
    secret = os.urandom(18).hex()
    start_exit([14501,14502,14503], secret)
    original = public()['selected_id']
    state['profiles'].append({'remarks':'QUIC test','outbounds':[{
        'protocol':'hysteria','settings':{'version':2,'address':server,'port':19443},
        'streamSettings':{'network':'hysteria','security':'tls','tlsSettings':{'serverName':server},
                          'hysteriaSettings':{'version':2,'auth':secret}}}]})
    before, initial_pid = fingerprint(), pid()
    task('fetch')
    preview = public()
    record('mixed_subscription_stages_four_native_nodes',
           preview['pending_count'] == 4 and not preview.get('fetch_stage_error') and
           secret not in json.dumps(preview) and fingerprint()==before and pid()==initial_pid)
    task('apply')
    status = public()
    node = next(n for n in status['nodes'] if n['name']=='QUIC test')
    live = json.loads(dex('cat','/etc/sing-box/config.json').stdout)
    outbound = next(o for o in live['outbounds'] if o['type']=='hysteria2')
    record('native_hysteria_preserves_credentials_and_tls',
           outbound['password']==secret and outbound['tls']=={'enabled':True,'server_name':server} and
           secret not in json.dumps(status) and status['selected_id']==original)
    stable, running = fingerprint(), pid()
    task('latency',node['id'])
    sample = next(n['test'] for n in public()['nodes'] if n['id']==node['id'])
    record('isolated_quic_latency_preserves_main', sample.get('latency') is not None and
           not sample.get('latency_error') and stable==fingerprint() and running==pid())
    task('select',node['id'])
    task('health')
    check = public()
    record('mixed_selector_control_selected', check['selected_id']==node['id'])
    record('mixed_selector_control_privacy', secret not in json.dumps(check))
    record('mixed_selector_no_reload', stable==fingerprint() and running==pid())
    record('mixed_selector_control_reaches_endpoint', check['control']['ok'])
    task('select',original)
    task('rollback')
    record('mixed_selector_rolls_back_to_vless', public()['selected_id']==original and
           public()['count']==3 and secret not in dex('cat','/etc/config/podkop').stdout)

def performance_scenarios(endpoint):
    backend = '/usr/libexec/podkop-tools/backend.uc'
    budget = '/tmp/podkop-tools/auto-speed.json'
    survey_day = '/etc/podkop-tools/survey-day.json'
    survey_cache = (budget, '/tmp/podkop-tools/survey.json', '/tmp/podkop-tools/tests.json',
                    '/tmp/podkop-tools/health-v2.json')
    trace = '/tmp/fixture-performance-trace'
    fail = '/tmp/fixture-performance-failure'
    control_fail = '/tmp/fixture-performance-control-failure'
    draft_requested = '/tmp/fixture-performance-draft-requested'
    close_result = '/tmp/fixture-performance-close'
    settings_change = '/tmp/fixture-performance-settings-change'
    seed = '/tmp/fixture-performance-policy.uc'
    quarantine = '/tmp/podkop-tools/quarantine.json'
    statistics = '/usr/libexec/podkop-tools/statistics.uc'
    isolated_statistics = '/tmp/fixture-performance-statistics.uc'
    history = '/tmp/fixture-performance-history'
    original = dex('cat', backend).stdout
    # Keep real VLESS transport, the HTTPS response checks, speed sampling and
    # selector writes. Remove timing noise from the local network fixture.
    compared = original.replace('let command = ARGV[0]', r'''
// The container sees the host's load average, including unrelated test jobs.
if (type(speed_probe_ready) == 'function') speed_probe_ready = function() { return true; };
let actual_strict_measure = strict_measure;
strict_measure = function(node, seconds, endpoint) {
    let result = actual_strict_measure(node, seconds, endpoint);
    if (result?.ok) result.delay = node.name == 'Латвия' ? 200 : 300;
    return result;
};
let actual_get_through = get_through;
get_through = function(outbound, url, file, seconds, cap) {
    let response = actual_get_through(outbound, url, file, seconds, cap);
    if (outbound.server_port == 14501 && index(url, '/health') >= 0 &&
        fs.stat('/tmp/fixture-performance-control-failure')) response.metrics.http_code = 503;
    if (index(url, '/performance?') < 0) return response;
    if (index(url, 'draft=1') >= 0) fs.writefile('/tmp/fixture-performance-draft-requested', '1');
    fs.writefile('/tmp/fixture-performance-trace', (fs.readfile('/tmp/fixture-performance-trace') ?? '') +
        sprintf('%d %d\n', outbound.server_port, cap));
    if (outbound.server_port == 14501 && fs.stat('/tmp/fixture-performance-failure'))
        response.metrics.http_code = 503;
    if (response.code == 0 && +response.metrics.http_code == 200) {
        let rate = outbound.server_port == 14502 ? 10 : outbound.server_port == 14503 ? 50 :
            +(fs.readfile('/tmp/fixture-performance-close') ?? '150');
        response.metrics.time_total = +response.metrics.time_starttransfer +
            +response.metrics.size_download * 8.0 / (rate * 1000000.0);
        if (outbound.server_port == 14501 && fs.stat('/tmp/fixture-performance-settings-change')) {
            // Same timing as an operator saving settings while the download runs.
            must(['uci', 'set', 'podkop_tools.main.improvement_percent=99'], 'fixture_uci_failed');
            must(['uci', 'commit', 'podkop_tools'], 'fixture_uci_failed');
        }
    }
    return response;
};
let command = ARGV[0]''', 1)
    assert compared != original
    by_name = {node['name']: node['id'] for node in public()['nodes']}
    active, candidate = by_name['Латвия'], by_name['Швеция']
    uci('podkop_tools.main.automatic_excluded_ids', by_name['Германия'])
    uci('podkop_tools.main.auto_speed_enabled', 1)
    uci('podkop_tools.main.speed_bytes', 8388608)
    uci('podkop_tools.main.improvement_percent', 20)
    task('select', active)
    task('best-latency-set', '1')
    before, old_pid = fingerprint(), pid()
    journal = '/etc/podkop-tools/selection.json'
    selection = json.loads(dex('cat', journal).stdout)
    selection['last_switch'] -= 601
    write(journal, json.dumps(selection))

    def next_health():
        path = '/tmp/podkop-tools/health-v2.json'
        observation = json.loads(dex('cat', path).stdout)
        observation['at'] -= 60
        observation['mono'] -= 60
        write(path, json.dumps(observation))
        assert task('health')['ok']

    def allow_next_comparison():
        cooldown = json.loads(dex('cat', budget).stdout)
        # /proc/uptime has centisecond precision. Keep this synthetic timestamp
        # exactly representable after the ucode JSON round trip across 2**18.
        cooldown['at'] = round(cooldown['at'] - 1801, 2)
        write(budget, json.dumps(cooldown))

    def bandwidth_attempt_at():
        payload = dex('cat', budget, check=False)
        return json.loads(payload.stdout).get('at') if payload.returncode == 0 else None

    def clear_survey_limits():
        # Leave the persistent daily budget intact while removing all shorter guards.
        dex('rm', '-f', *survey_cache)
        meta = json.loads(dex('cat', journal).stdout)
        meta.update(last_switch=int(time.time()) - 601, transitions=[])
        meta.pop('auto_select_day', None)
        write(journal, json.dumps(meta))

    def expire_probe_cooldown():
        results = json.loads(dex('cat','/tmp/podkop-tools/tests.json').stdout)
        for test in results.values():
            if 'speed_started_at' in test:
                test['speed_started_at'] -= 61
        write('/tmp/podkop-tools/tests.json', json.dumps(results))

    def run_survey():
        clear_survey_limits()
        dex('rm', '-f', trace, survey_day)
        assert task('health')['ok']
        expire_probe_cooldown()
        next_health()
        assert fingerprint() == before and pid() == old_pid
        return public()

    def policy_survey():
        status = run_survey()
        assert status['selected_id'] == status['preferred_id'] == active
        assert sorted(dex('cat', trace).stdout.splitlines()) == pair
        assert status['survey']['done'] == status['survey']['total'] == 2
        return status

    try:
        write(backend, compared)
        uci('podkop_tools.main.speed_url', endpoint.replace('https://', 'http://', 1) + '/performance?bytes={bytes}')
        assert task('health')['ok']
        status = public()
        record('auto_speed_invalid_endpoint_keeps_healthy_control_observation',
               status['state'] == 'control_checked' and status['control']['ok'] and status['selected_id'] == active and
               status.get('auto_speed', {}).get('reason') == 'invalid_settings' and
               dex('test', '-s', '/tmp/podkop-tools/health-v2.json', check=False).returncode == 0 and
               dex('test', '!', '-e', trace, check=False).returncode == 0 and fingerprint() == before and pid() == old_pid)
        uci('podkop_tools.main.speed_url', endpoint + '/performance?bytes={bytes}')
        write(control_fail, '1')
        next_health()
        status = public()
        record('auto_speed_rejected_https_preserves_available_bandwidth_budget',
               status['control']['ok'] and status['selected_id'] == active and
               status.get('auto_speed', {}).get('reason') == 'candidate_https_failed' and
               bandwidth_attempt_at() is None and dex('test', '!', '-e', trace, check=False).returncode == 0 and
               fingerprint() == before and pid() == old_pid)
        dex('rm', '-f', control_fail)
        write(fail, '1')
        dex('uci', 'set', 'podkop_tools.main.speed_url=' + endpoint + '/performance?draft=1&bytes={bytes}')
        dex('uci', 'set', 'podkop_tools.main.enabled=0')
        try:
            next_health()
            changes = dex('uci', 'changes', 'podkop_tools').stdout
            record('auto_speed_uses_committed_endpoint_with_uci_draft_pending',
                   bandwidth_attempt_at() is not None and dex('test', '-s', trace, check=False).returncode == 0 and
                   dex('test', '!', '-e', draft_requested, check=False).returncode == 0 and
                   'draft=1' in changes and "podkop_tools.main.enabled='0'" in changes)
            record('auto_speed_status_shows_applied_schedule_despite_disabled_draft', public()['enabled'] is True)
        finally:
            dex('uci', 'revert', 'podkop_tools.main.speed_url')
            dex('uci', 'revert', 'podkop_tools.main.enabled')
        status = public()
        record('auto_speed_unavailable_sample_preserves_active', status['selected_id'] == active and
               status.get('auto_speed', {}).get('reason') == 'candidate_speed_failed' and
               fingerprint() == before and pid() == old_pid)
        first_downloads = dex('cat', trace, check=False).stdout
        record('auto_speed_checks_a_single_eligible_candidate_with_capped_downloads',
               '14501 4194304' in first_downloads.splitlines() and len(first_downloads.splitlines()) <= 2 and
               all(line in ('14501 4194304', '14502 4194304') for line in first_downloads.splitlines()))
        dex('rm', '-f', fail)
        next_health()
        record('auto_speed_does_not_repeat_downloads_during_budget_window',
               dex('cat', trace).stdout == first_downloads and public()['selected_id'] == active)
        allow_next_comparison()
        previous_attempt = bandwidth_attempt_at()
        write(control_fail, '1')
        next_health()
        record('auto_speed_rejected_https_does_not_reset_previous_bandwidth_timestamp',
               bandwidth_attempt_at() == previous_attempt and dex('cat', trace).stdout == first_downloads and
               public().get('auto_speed', {}).get('reason') == 'candidate_https_failed')
        dex('rm', '-f', control_fail)
        write(close_result, '11.5')
        next_health()
        close_downloads = dex('cat', trace).stdout[len(first_downloads):].splitlines()
        record('auto_speed_small_improvement_does_not_switch',
               sorted(close_downloads) == ['14501 4194304', '14502 4194304'] and
               public()['selected_id'] == active and fingerprint() == before and pid() == old_pid)
        dex('rm', '-f', close_result)
        allow_next_comparison()
        write(settings_change, '1')
        try:
            next_health()
            status = public()
            record('auto_speed_cancels_switch_when_operator_commits_new_threshold_during_download',
                   dex('uci', 'get', 'podkop_tools.main.improvement_percent').stdout.strip() == '99' and
                   status['state'] == 'control_checked' and status['control']['ok'] and status['selected_id'] == active and
                   status.get('auto_speed', {}).get('reason') == 'settings_changed' and
                   fingerprint() == before and pid() == old_pid)
        finally:
            dex('rm', '-f', settings_change)
            uci('podkop_tools.main.improvement_percent', 20)
        allow_next_comparison()
        next_health()
        status = public()
        record('auto_speed_waits_for_a_second_short_comparison',
               status['selected_id'] == active and status.get('auto_speed',{}).get('reason') == 'short_sample_pending')
        # These fixture nodes and endpoints use IP literals. Changing only
        # the resolver should reset confirmation without affecting transport.
        original_port = dex('uci', 'get', 'podkop_tools.main.bootstrap_port').stdout.strip()
        uci('podkop_tools.main.bootstrap_port', 5454 if original_port != '5454' else 5455)
        allow_next_comparison()
        next_health()
        status = public()
        record('auto_speed_requires_fresh_confirmation_after_dns_change',
               status['selected_id'] == active and status.get('auto_speed',{}).get('reason') == 'short_sample_pending')
        allow_next_comparison()
        next_health()
        status = public()
        record('auto_speed_prefers_300ms_150Mbps_to_200ms_10Mbps_without_reload',
               status['selected_id'] == candidate and status['preferred_id'] == candidate and
               status['selection_origin'] == 'best_latency' and status['last_switch_reason'] == 'best_latency' and
               fingerprint() == before and pid() == old_pid)
        uci('podkop_tools.main.bootstrap_port', original_port)

        # Germany remains excluded. Only the two eligible profiles may spend the nightly budget.
        task('select', active)
        clear_survey_limits()
        dex('rm', '-f', trace, survey_day)
        uci('podkop_tools.main.speed_bytes', 4194304)
        uci('podkop_tools.main.speed_seconds', 6)
        hour = int(dex('date', '+%H').stdout)
        uci('podkop_tools.main.auto_select_hour', (hour - 1) % 24)
        uci('podkop_tools.main.auto_speed_full', 1)
        task('health')
        record('nightly_survey_waits_for_window', public()['selected_id'] == active and
               dex('test', '!', '-e', trace, check=False).returncode == 0 and
               dex('test', '!', '-e', survey_day, check=False).returncode == 0)
        uci('podkop_tools.main.auto_select_hour', int(dex('date', '+%H').stdout))
        next_health()
        pair = ['14501 4194304', '14502 4194304']
        record('nightly_survey_measures_every_eligible_server_before_switching',
               sorted(dex('cat', trace).stdout.splitlines()) == pair and public()['selected_id'] == active)
        interim = public()['survey']
        record('nightly_survey_reports_progress_without_a_premature_winner',
               interim['reason'] == 'pending' and interim['active_id'] == active and interim['winner_id'] is None and
               interim['done'] == interim['total'] == interim['compared'] == 2 and not interim['stale'])
        survey_file='/tmp/podkop-tools/survey.json'
        partial=dex('cat',survey_file).stdout
        write(survey_file,json.dumps({**json.loads(partial),'active_id':candidate}))
        interrupted=public()
        record('interrupted_survey_has_consistent_summary_and_progress',
               interrupted['survey']['reason']=='interrupted' and interrupted['auto_speed']['reason']=='survey_interrupted')
        write(survey_file,partial)
        next_health()
        record('nightly_survey_obeys_per_server_download_cooldown', sorted(dex('cat', trace).stdout.splitlines()) == pair)
        expire_probe_cooldown()
        next_health()
        downloads = dex('cat', trace).stdout.splitlines()
        status = public()
        record('nightly_survey_confirms_winner_against_active_within_budget',
               sorted(downloads[2:]) == pair and status['selected_id'] == status['preferred_id'] == candidate and
               status['selection_origin'] == 'best_latency' and fingerprint() == before and pid() == old_pid and
               endpoint not in json.dumps(status) and UUID not in json.dumps(status))
        report = status['survey']
        record('nightly_survey_explains_confirmation_after_window_consumed',
               report['reason'] == 'switched' and not report['stale'] and report['active_id'] == active and
               report['winner_id'] == candidate and report['improvement_percent'] == 20 and
               report['active']['delay'] == 200 and report['winner']['delay'] == 300 and
               report['confirm_active']['mbps'] < report['confirm_winner']['mbps'] and
               report['confirm_winner']['short_sample'] is True and
               report['start'] <= report['at'] and 'context' not in report and 'results' not in report)
        decision = status['decisions'][0]
        record('nightly_history_stores_confirmed_switch', decision['reason'] == 'switched' and
               decision['active_id'] == active and decision['winner_id'] == candidate and
               decision['switched'] and decision['assessment'] in ('pending', 'insufficient'))
        uci('podkop_tools.main.improvement_percent', 21)
        record('nightly_survey_marks_previous_policy_stale', public()['survey']['stale'])
        uci('podkop_tools.main.improvement_percent', 20)
        clear_survey_limits()
        assert public()['survey'] is None
        assert dex('test', '-s', survey_day).returncode == 0
        task('health')
        record('nightly_survey_daily_budget_survives_cache_cleanup',
               dex('cat', trace).stdout.splitlines() == downloads and public()['selected_id'] == candidate)
        defaults = public()['policy']
        record('optional_ranking_policies_default_off',
               not defaults['quarantine_enabled'] and not defaults['stability_enabled'])
        task('select', active)
        uci('podkop_tools.main.auto_select_hour', int(dex('date', '+%H').stdout))
        uci('podkop_tools.main.quarantine_enabled', 1)
        write(seed, original.split('let command = ARGV[0]', 1)[0] + """
let state = load(BASE + '/state.json'), now = time();
for (let seconds in [180, 120, 60]) record_quarantine(state, ARGV[0], now - seconds, false);
print(now - 60 + 6 * 3600);
""")
        until = int(dex('ucode', seed, candidate).stdout)
        status = policy_survey()
        reserve = next(n for n in status['nodes'] if n['id'] == candidate)
        record('nightly_survey_measures_but_does_not_select_quarantined_reserve',
               status['survey']['reason'] == 'quarantine' and status['survey']['quarantined'] == 1 and
               reserve['quarantine_until'] == until and until > time.time())
        assert task('select', candidate)['ok']
        record('manual_selection_allows_quarantined_reserve', public()['selected_id'] == candidate)

        # Isolate the actual hourly store from all observations in earlier scenarios.
        task('select', active)
        uci('podkop_tools.main.quarantine_enabled', 0)
        uci('podkop_tools.main.stability_enabled', 1)
        uci('podkop_tools.main.improvement_percent', 60)
        module = dex('cat', statistics).stdout.replace("BASE + '/history'", repr(history), 1)
        assert repr(history) in module and statistics in compared
        write(isolated_statistics, module)
        write(backend, compared.replace(statistics, isolated_statistics))
        write(seed, f"import {{ history_record }} from '{isolated_statistics}';\n" + """
let now = time();
for (let i = 0; i < 20; i++)
    if (!history_record(ARGV[0], now - (1 + i % 3) * 3600 - i, false, null, null)) die('history_seed');
""")
        dex('ucode', seed, candidate)
        report = policy_survey()['survey']
        record('nightly_survey_requires_threshold_after_weekly_stability_penalty',
               report['reason'] == 'stability' and report['winner_id'] == candidate and
               report['improvement_percent'] == 60 and report['winner_penalty_percent'] == 50)
        # The unadjusted winner is faster, but its adjusted time exceeds the active one.
        uci('podkop_tools.main.improvement_percent', 20)
        uci('podkop_tools.main.quarantine_enabled', 1)
        write(close_result, '20')
        report = policy_survey()['survey']
        # Body time is rounded to whole microseconds, so compare the actual
        # transfer times rather than assuming exact floating point rates.
        def transfer_ms(item):
            return item['delay'] + 8 * 1024 * 1024 / (1000 * item['mbps'])
        record('nightly_survey_shows_displaced_challenger_and_its_penalty',
               report['reason'] == 'stability' and report['quarantined'] == 0 and
               report['winner_id'] == candidate and report['winner_penalty_percent'] == 50 and
               transfer_ms(report['winner']) < 0.8 * transfer_ms(report['active']) and
               transfer_ms(report['winner']) * 1.5 > transfer_ms(report['active']))

        # Both Latvia and Sweden now have a 50% penalty. Germany leads on
        # adjusted time (468 vs 534 ms) but misses the raw 60% cutoff (416 ms).
        # Only Sweden clears both thresholds and merits a confirmation.
        dex('uci', 'delete', 'podkop_tools.main.automatic_excluded_ids')
        uci('podkop_tools.main.quarantine_enabled', 0)
        uci('podkop_tools.main.improvement_percent', 60)
        uci('podkop_tools.main.auto_select_hour', int(dex('date', '+%H').stdout))
        dex('rm', '-f', close_result)
        dex('ucode', seed, active)
        status = run_survey()
        report = status['survey']
        downloads = dex('cat', trace).stdout.splitlines()
        record('nightly_survey_skips_adjusted_leader_that_misses_raw_threshold',
               sorted(downloads[:3]) == pair + ['14503 4194304'] and sorted(downloads[3:]) == pair and
               report['done'] == report['total'] == report['compared'] == 3 and
               report['reason'] == 'switched' and report['bypassed'] == 1 and
               report['active_penalty_percent'] == report['winner_penalty_percent'] == 50 and
               report['active_id'] == active and report['winner_id'] == candidate and
               transfer_ms(report['confirm_winner']) < 0.4 * transfer_ms(report['confirm_active']) and
               status['selected_id'] == status['preferred_id'] == candidate and
               status['selection_origin'] == 'best_latency')
        task('select', active)
    finally:
        write(backend, original)
        dex('rm', '-f', trace, fail, control_fail, draft_requested, close_result, settings_change,
            survey_day, *survey_cache, quarantine, seed, isolated_statistics)
        dex('rm', '-rf', history)

def diagnostics_scenarios(state, endpoint, start_exit, direct_ip, proxy_ip):
    before, initial_pid, status = fingerprint(), pid(), public()
    active = status['selected_id']
    other, down = [node for node in status['nodes'] if node['id'] != active]
    cap = 524288
    uci('podkop_tools.main.speed_bytes', cap)
    uci('podkop_tools.main.ping_ip', '127.0.0.1')
    uci('podkop_tools.main.upload_url', endpoint + '/upload')
    uci('podkop_tools.main.service_url', endpoint + '/service')

    def request(**overrides):
        return dict({'token': os.urandom(32).hex(), 'id': active, 'speed_bytes': cap, 'upload': True}, **overrides)

    def rpc(method, args):
        response = dex('ubus', 'call', 'podkop-tools', method, json.dumps(args)).stdout
        assert TOKEN not in response and endpoint not in response, 'private data in diagnostic RPC'
        return json.loads(response)

    acl = json.loads(dex('cat', '/usr/share/rpcd/acl.d/luci-app-subscription-toolkit.json').stdout)['luci-app-podkop-tools']
    read, write_methods = (acl[role]['ubus']['podkop-tools'] for role in ('read', 'write'))
    record('site_check_write_acl', 'site_check' in write_methods and 'site_check' not in read and 'import_report' in read)
    record('site_via_write_acl', 'site_via' in write_methods and 'site_via' not in read)
    assert rpc('site_via', {'site':'unknown','id':active}) == {'ok':False, 'error':'invalid_site'}
    assert rpc('site_via', {'site':'youtube','id':'0'*64}) == {'ok':False, 'error':'unknown_node'}
    via = rpc('site_via', {'site':'youtube','id':active})
    record('isolated_site_failure_keeps_selector', via['ok'] and via['error'] and 'dns' not in via and
           via['delay_ms'] is None and public()['selected_id'] == active and pid() == initial_pid and fingerprint() == before)
    assert rpc('site_check', {'site':'unknown'}) == {'ok':False, 'error':'invalid_site'}
    # The isolated lab has no public DNS. Its only A fixture is TEST-NET-3.
    for key in ('x', 'google'):
        site = rpc('site_check', {'site':key})
        record('site_rpc_no_public_destination_' + key, site['ok'] and site['site'] == key and site['delay_ms'] is None and
               site['error'] in ('dns_failed','address_blocked') and site['curl_code'] is None and
               site['http_status'] is None and public()['selected_id'] == active and pid() == initial_pid and fingerprint() == before)

    marker = '/tmp/podkop-tools/cancel-' + os.urandom(32).hex()
    write(marker, '')
    write(marker + '.other', 'keep')
    assert rpc('hold', {'id': active, 'hours': 1})['ok']
    record('cleanup_only_orphan_token', dex('test','-e',marker,check=False).returncode != 0 and
           dex('cat',marker + '.other').stdout == 'keep')
    dex('rm','-f',marker + '.other')
    pin = public()['hold']
    record('hold_on_active', pin['id'] == active and 3500 < pin['until'] - time.time() <= 3602)
    assert rpc('history', {})['hold']['id'] == active
    write('/tmp/podkop-tools/hold.json', json.dumps(dict(id=active, deadline=0)))
    record('expired_hold', not public().get('hold'))
    assert rpc('hold', {'id': active, 'hours': 3})['ok']
    assert rpc('hold', {'id': active, 'hours': 0})['ok'] and not public().get('hold')
    for method, params in [('site_check', dict(site='x\n')), ('site_check', dict(site='host/path')),
                           ('site_via', dict(id=active,site='x\n')), ('site_via', dict(id=active+'\n',site='x')),
                           ('import_report', dict(source=0)), ('import_report', dict(source=9)),
                           ('import_report', dict(source='1')), ('import_report', dict(source=1.5)),
                           ('hold', dict(id=active, hours=2)), ('reset_tests', dict(confirm=False)),
                           ('reset_tests', dict(confirm='true')), ('reset_tests', {})]:
        rejected = subprocess.run(
            ['docker','exec','-i',MAIN,'/usr/libexec/rpcd/podkop-tools','call',method],
            input=json.dumps(params),text=True,capture_output=True)
        assert rejected.returncode == 2

    def wait_for(token, target):
        deadline = time.monotonic() + 80
        while time.monotonic() < deadline:
            receipt = task('progress', token)['batch']
            if receipt:
                assert receipt['token'] == token
                if receipt['state'] == target:
                    if target == 'running' or dex('test', '-d', '/tmp/podkop-tools/lock', check=False).returncode:
                        return receipt
                elif receipt['state'] != 'running':
                    raise AssertionError((target, receipt['state'], receipt.get('error')))
            time.sleep(.25)
        raise AssertionError(('diagnostic timeout', target))

    def batch(ids, kinds):
        token = os.urandom(32).hex()
        task('batch', json.dumps(dict(ids=ids, kinds=kinds, token=token, speed_bytes=cap)))
        return task('progress', token)['batch']

    def counts(receipt):
        return tuple(receipt[key] for key in ('successful', 'failed', 'skipped', 'remaining'))

    state['downloads'], state['uploads'] = [], []
    for key, invalid in [('active', request(id=other['id'])), ('limit', request(speed_bytes=cap * 2))]:
        outcome = task('quality', json.dumps(invalid), check=False)
        record('quality_rejects_changed_' + key, not outcome['ok'] and not state['downloads'] and not state['uploads'])

    launch = request()
    token = launch['token']
    dex('uci','set','podkop_tools.main.upload_url=' + endpoint + '/draft')
    assert rpc('quality', launch)['ok']
    wait_for(token, 'running')
    progress = rpc('progress', {'token': token})
    record('quality_compact_progress', set(progress) == {'batch'} and progress['batch']['token'] == token)
    scheduled = int(dex('date', '+%s').stdout)
    busy = task('health', check=False)
    record('scheduled_health_during_quality_is_serialized', busy.get('error') == 'busy')
    receipt = wait_for(token, 'finished')
    dex('uci','revert','podkop_tools.main.upload_url')
    report = receipt['quality']
    assert report['id'] == active and not report['extended']
    record('quality_series_uses_all_valid_body_times',
           all(report[path]['planned'] == 3 and report[path]['total_bytes'] == cap * 3 and
               abs(report[path]['aggregate_mbps'] * report[path]['body_seconds'] - cap * 3 * 8 / 1e6) < 1e-5
               for path in ('direct', 'proxy')))
    record('quality_exposes_spread_and_timeout_counts',
           all(report[path]['wide_spread'] == (report[path]['max_mbps'] >= 2 * report[path]['min_mbps']) and
               report[path]['time_limited_samples'] == 0 for path in ('direct', 'proxy')))
    record('quality_receipt_and_HTTPS_both_routes', receipt['kind'] == 'quality' and
           all(report[path]['delay_ms'] >= 0 and report[path]['samples'] == 3 and
               0 < report[path]['min_mbps'] <= report[path]['mbps'] <= report[path]['max_mbps'] and
               report[path]['upload_mbps'] > 0 for path in ('direct', 'proxy')))
    record('quality_download_and_upload_budgets',
           state['downloads'] == [(direct_ip, cap)] * 3 + [(proxy_ip, cap)] * 3 and
           state['uploads'] == [(direct_ip, 1048576), (proxy_ip, 1048576)])
    ping = report['ping']
    record('quality_idle_and_loaded_loopback_ping', ping['loss_pct'] == 0 and ping['avg_ms'] >= 0 and
           ping['jitter_ms'] >= 0 and 1 <= ping['loaded_samples'] <= 3 and ping['loaded_ms'] >= 0)
    status = public()
    record('quality_services_health_request', status['control']['ok'] and status['control']['at'] >= scheduled)
    record('quality_available_to_status', not status['quality']['stale'] and status['quality']['direct']['mbps'] == report['direct']['mbps'])
    rejected = task('quality', json.dumps(request()), check=False)
    record('quality_prevents_repeat_download', rejected.get('error') == 'speed_cooldown' and len(state['downloads']) == 6)

    # Move only the test receipt clocks. Keep the actual limiter and job lock.
    def advance_cooldown():
        now = int(time.time()) - 61
        for filename in ['tests.json', 'quality.json']:
            path = '/tmp/podkop-tools/' + filename
            saved = json.loads(dex('cat', path).stdout)
            if filename == 'tests.json':
                saved[active]['speed_started_at'] = now
            else:
                saved['started_at'] = now
            write(path, json.dumps(saved))

    advance_cooldown()
    launch = request(upload=False)
    assert rpc('quality', launch)['ok']
    wait_for(launch['token'], 'running')
    assert rpc('cancel', {'token': launch['token']})['ok']
    wait_for(launch['token'], 'cancelled')
    record('quality_cancel_stops_dispatch', len(state['uploads']) == 2 and len(state['downloads']) == 6)

    advance_cooldown()
    uci('podkop_tools.main.speed_url', endpoint + '/download?bytes=524288')
    assert public()['quality_long_supported'] is False
    rejected = task('quality',json.dumps(request(extended=True,upload=False)),check=False)
    record('long_download_requires_scalable_endpoint',rejected.get('error') == 'invalid_settings' and len(state['downloads'])==6)
    uci('podkop_tools.main.speed_url', endpoint + '/download?bytes={bytes}')
    assert public()['quality_long_supported'] is True
    launch = request(upload=False,extended=True)
    assert rpc('quality', launch)['ok']
    single = wait_for(launch['token'],'finished')['quality']
    record('long_download_uses_same_budget_and_preserves_consent',
           single['extended'] and len(state['downloads']) == 8 and
           state['downloads'][6:] == [(direct_ip,cap*3),(proxy_ip,cap*3)] and len(state['uploads']) == 2 and
           all(single[path]['planned'] == single[path]['samples'] == 1 and
               single[path]['total_bytes'] == 3*cap and single[path]['body_seconds'] >= 0.5 and
               abs(single[path]['aggregate_mbps'] - single[path]['mbps']) < 1e-5
               for path in ('direct','proxy')) and public()['quality']['extended'])

    # The larger direct budget is opt-in. The regular comparison keeps its own caps.
    assert not public()['quality_direct_supported']
    advance_cooldown()
    direct_bytes = 32 * 1048576
    quick = dict(id=active, token=os.urandom(32).hex(), speed_bytes=4194304, direct_bytes=direct_bytes)
    uci('podkop_tools.main.speed_bytes',4194304)
    uci('podkop_tools.main.speed_url', endpoint + '/direct-fast?bytes={bytes}')
    assert public()['quality_direct_supported']
    for changes in [dict(direct_bytes=direct_bytes-1),dict(upload=True),dict(extended=True)]:
        invalid = dict(quick,upload=False,token=os.urandom(32).hex())
        invalid.update(changes)
        assert task('quality',json.dumps(invalid),check=False).get('error') == 'invalid_settings'
    record('direct_rejects_changed_plan_before_traffic',len(state['downloads'])==8 and len(state['uploads'])==2)
    assert rpc('quality_direct',quick)['ok']
    data = wait_for(quick['token'],'finished')['quality']
    direct = data['direct']
    record('direct_fast_two_requests_and_no_upload',
           data['direct_only'] and 'proxy' not in data and not data.get('ping') and direct['samples']==2 and
           direct['total_bytes']==direct_bytes and direct['attempts'][0]['short_sample'] and
           state['downloads'][8:]==[(direct_ip,4194304),(direct_ip,29360128)] and len(state['uploads'])==2)
    status=public()
    record('direct_no_proxy_sample_or_repeat',
           status['quality']['direct_only'] and not status['quality']['stale'] and
           next(n['test'] for n in status['nodes'] if n['id']==active)['speed_next_at']<=time.time() and
           task('quality',json.dumps(dict(quick,token=os.urandom(32).hex(),upload=False)),check=False).get('error')=='speed_cooldown')
    advance_cooldown()
    uci('podkop_tools.main.speed_url',endpoint+'/direct-slow?bytes={bytes}')
    assert public()['quality']['stale']
    quick['token']=os.urandom(32).hex()
    assert rpc('quality_direct',quick)['ok']
    direct=wait_for(quick['token'],'finished')['quality']['direct']
    record('direct_stops_after_sufficient_sample',
           direct['samples']==1 and direct['body_seconds']>=0.5 and direct['total_bytes']==4194304 and
           state['downloads'][10:]==[(direct_ip,4194304)] and len(state['uploads'])==2)
    uci('podkop_tools.main.speed_bytes',cap)
    uci('podkop_tools.main.speed_url',endpoint+'/download?bytes={bytes}')
    # Close one exit while leaving the active server and a second profile live.
    ports = [p['outbounds'][0]['settings']['vnext'][0]['port']
             for p in state['profiles'] if p['remarks'] != down['name']]
    start_exit(ports)
    ids = [other['id'], active, down['id']]
    tests_path = '/tmp/podkop-tools/tests.json'
    saved_tests = dex('cat', tests_path).stdout

    def full_latency():
        assert counts(batch(ids, ['latency'])) == (2, 1, 0, 0)
        view = public()
        pick = view['recommendation']
        assert pick['id'] in (active, other['id']) and pick['compared'] == 2 and pick['total'] == len(ids)
        assert view['selected_id'] == active and view['preferred_id'] == status['preferred_id']

    task('best-latency-set', '1')
    try:
        # With one fresh measurement per live server the score is the estimated time for one MiB.
        # Speed jobs are sequential. Make the first (non-active) server distinctly faster.
        state['fast_first'] = True
        uci('podkop_tools.main.speed_url', endpoint + '/ranking?bytes={bytes}')
        assert counts(batch(ids, ['speed', 'service', 'latency'])) == (6, 2, 1, 0)
        view = public()
        live = {n['id']: n['test'] for n in view['nodes'] if n['id'] != down['id']}
        winner = min(live, key=lambda i: live[i]['latency'] + 8 * 1048576 / (1000 * live[i]['mbps']))
        pick = view['recommendation']
        record('mixed_full_batch_recommends_without_selecting',
               view['policy']['best_latency_enabled'] and view['selected_id'] == active and
               view['preferred_id'] == status['preferred_id'] and pick['id'] == winner == other['id'] and
               pick['delay'] == live[winner]['latency'] and pick['mbps'] == live[winner]['mbps'] and
               pick['short_sample'] and live[winner]['short_sample'] and pick['samples'] == 1 and
               pick['compared'] == 2 and pick['total'] == len(ids))
        uci('podkop_tools.main.speed_url', endpoint + '/download?bytes={bytes}')
        record('changed_speed_endpoint_invalidates_recommendation', public().get('recommendation') is None)
        full_latency()
        task('latency', active)
        record('new_measurement_invalidates_recommendation', public().get('recommendation') is None)
        full_latency()
        # Keep the local HTTPS replies pending until the worker has received the cancellation.
        token = os.urandom(32).hex()
        state['health_gate'] = threading.Event()
        try:
            assert rpc('batch', dict(token=token, ids=ids, kinds=['latency'], speed_bytes=0))['ok']
            wait_for(token, 'running')
            assert rpc('cancel', {'token': token})['ok']
        finally:
            state.pop('health_gate').set()
        wait_for(token, 'cancelled')
        record('cancelled_batch_invalidates_recommendation', public().get('recommendation') is None)
        full_latency()
        receipt = batch([other['id'], down['id']], ['latency'])
        record('partial_batch_invalidates_recommendation', public().get('recommendation') is None)
    finally:
        state.pop('fast_first', None)
        write(tests_path, saved_tests)
        task('best-latency-set', str(int(status['policy']['best_latency_enabled'])))
    waiting = '/tmp/podkop-tools/waiting-due'
    try:
        # Simulate the scheduler marker of a still-live process in the namespace.
        write(waiting, '1 ' + dex('cat','/proc/1/stat').stdout.split()[21] + '\n')
        paused = batch([other['id']], ['latency'])
        record('batch_yields_to_pending_due', paused['error'] == 'priority_waiting' and counts(paused) == (0,0,0,1))
    finally:
        dex('rm','-f',waiting)
    record('batch_distinguishes_unreachable_profile', counts(receipt) == (1, 1, 0, 0))
    mixed = batch([active, down['id']], ['speed', 'service', 'latency'])
    pair = mixed['pair']
    record('pair_uses_only_fresh_successes', set(pair) == {active} and pair[active]['mbps'] > 0 and
           pair[active]['delay'] >= 0 and pair[active]['service_ok'] and 'short_sample' in pair[active])
    inaccessible = next(n['test'] for n in public()['nodes'] if n['id'] == down['id'])
    record('batch_skips_speed_only_after_two_transport_failures',
           counts(mixed) == (3, 2, 1, 0) and mixed['done'] == 2 and
           mixed['errors'][down['id']]['speed'] == 'speed_unreachable' and
           inaccessible['speed_next_at'] <= time.time())
    record('batch_single_speed_attempts_even_after_two_failures',
           counts(batch([down['id']], ['speed'])) == (0, 1, 0, 0))
    record('batch_valid_service_and_speed', counts(batch([other['id']], ['speed', 'service'])) == (2, 0, 0, 0))
    record('batch_cooldown_is_not_success', counts(batch([other['id']], ['speed'])) == (0, 0, 1, 0))

    def sample():
        return next(n['test'] for n in public()['nodes'] if n['id'] == other['id'])

    measured = sample()
    assert measured['mbps'] > 0 and measured['service']['ok'] and not measured['speed_stale'] and not measured['service']['stale']
    uci('podkop_tools.main.speed_url', endpoint + '/performance?bytes={bytes}')
    changed = sample()
    assert public()['quality']['stale']
    record('speed_change_invalidates_only_speed', changed['speed_stale'] and not changed['service']['stale'])
    uci('podkop_tools.main.service_url', endpoint + '/service?new')
    changed = sample()
    record('service_change_invalidates_old_success', changed['service'] == {'stale': True, 'expired': False} and
           'service_ok_at' not in changed)
    uci('podkop_tools.main.health_url', endpoint + '/service')
    assert not public().get('control')
    task('latency', other['id'])
    record('latency_single_requires_GET_204', bool(sample().get('latency_error')))
    record('latency_batch_requires_GET_204', counts(batch([other['id']], ['latency'])) == (0, 1, 0, 0))
    original = dex('cat','/etc/podkop-tools/state.json').stdout
    edited = json.loads(original)
    edited['nodes'][0]['outbound']['server_port'] += 1
    try:
        write('/etc/podkop-tools/state.json',json.dumps(edited))
        record('latency_rejects_mismatched_state',task('latency',other['id'],check=False).get('error') == 'state_conflict')
    finally:
        write('/etc/podkop-tools/state.json',original)
    resources = rpc('maintenance', {})
    record('traffic_and_memory', resources['ok'] and resources['memory']['toolkit_kib'] > 0 and
           resources['traffic']['day']['down'] >= 32 * 1048576 and resources['traffic']['day']['up'] >= 2 * 1048576)
    assert rpc('reset_tests', dict(confirm=True))['ok']
    cleared = sample()
    record('reset_preserves_cooldown_and_traffic', not cleared.get('latency') and not cleared.get('mbps') and
           not cleared.get('service') and not (public().get('quality') or {}).get('direct') and
           rpc('maintenance', {})['traffic'] == resources['traffic'] and
           counts(batch([other['id']], ['speed'])) == (0, 0, 1, 0))
    record('diagnostics_preserve_MAIN_pid_and_selector', fingerprint() == before and pid() == initial_pid and
           public()['selected_id'] == active and not public()['busy'])


def recovery_scenarios(state,start_exit,endpoint):
    """Real VLESS port failures; only observation timestamps are advanced in tmpfs.

    Each assertion names a wrong production decision, rather than mocking recovery.
    """
    baseline=dex('cat','/etc/config/podkop').stdout
    provider=copy.deepcopy(state['profiles'])
    def read(path):return json.loads(dex('cat',path).stdout)
    def reset(ports=(14501,14502,14503),main=baseline):
        state.update(profiles=copy.deepcopy(provider),mode='valid',direct=True,service_mode='ok')
        start_exit(ports)
        write('/etc/config/podkop',main)
        dex('rm','-rf','/etc/podkop-tools','/tmp/podkop-tools')
        dex('/etc/init.d/podkop','reload');task('seed')
        selected=next(n['id'] for n in public()['nodes'] if n['name']=='Латвия')
        task('select',selected)
        uci('podkop_tools.main.apply_policy','manual')
        return selected
    def change(name,port):
        next(p for p in state['profiles'] if p['remarks']==name)['outbounds'][0]['settings']['vnext'][0]['port']=port
    def age_observation(seconds=901):
        h=read('/tmp/podkop-tools/health.json')
        h['checked_at']=int(time.time())-seconds;h['first_failed_at']=int(time.time())-seconds
        write('/tmp/podkop-tools/health.json',json.dumps(h))
    def fail_once(selected,spacing=901):
        before=fingerprint();old_pid=pid();task('health')
        record('one_failed_control_probe_never_switches',public()['selected_id']==selected and fingerprint()==before and pid()==old_pid)
        task('health')
        record('rapid_retry_cannot_confirm_failure',read('/tmp/podkop-tools/health.json')['failures']==1 and public()['selected_id']==selected and fingerprint()==before)
        age_observation(spacing)
    def window():
        uci('podkop_tools.main.apply_policy','window');uci('podkop_tools.main.defer_hours',1)
    def due_in_window(check=True):
        # A stock reload can span a wall-clock hour boundary between simulated nights.
        hour=int(dex('date','+%H').stdout)
        if dex('uci','-q','get','podkop_tools.main.apply_hour',check=False).stdout.strip()!=str(hour):
            uci('podkop_tools.main.apply_hour',hour)
        return task('due',check=check)
    def age_pending(hours=2,verified_age=0):
        p=read('/etc/podkop-tools/pending.json');p['first_seen']=int(time.time())-hours*3600
        p['version_at']=p['first_seen'];p['verified_at']=int(time.time())-verified_age*3600
        write('/etc/podkop-tools/pending.json',json.dumps(p));return p

    if '--rotation' in sys.argv:
        # All three VLESS profiles share a label. Only an exact connection can
        # retain its ID when two other connections rotate together.
        same_name=baseline.replace('#Швеция','#Латвия').replace('#Германия','#Латвия')
        def ids_by_port(snapshot):
            assert {n['name'] for n in snapshot['nodes']}=={'Латвия'}
            return {n['outbound']['server_port']:n['id'] for n in snapshot['nodes']}
        config_path='/etc/config/podkop_tools'
        saved_config=dex('cat',config_path).stdout
        try:
            for keep_active in (True,False):
                case='exact' if keep_active else 'removed'
                ports=(14501,14502,14503)
                selected=reset(ports+(14504,14505) if keep_active else ports,same_name)
                old=ids_by_port(read('/etc/podkop-tools/state.json'))
                assert selected==old[14501]
                # The selector is on a reserve. Its former preference also rotates.
                journal='/etc/podkop-tools/selection.json'
                write(journal,json.dumps(dict(read(journal),preferred_id=old[14502],reason='outage')))
                change('Латвия',14504);change('Германия',14505)
                if not keep_active:state['profiles']=[p for p in state['profiles'] if p['remarks']!='Швеция']
                for profile in state['profiles']:profile['remarks']='Латвия'
                before=fingerprint();old_pid=pid()
                task('check');view=public()
                record('same_name_check_preserves_MAIN_'+case,
                       view['pending_confirmable'] and view['pending_count']==len(state['profiles']) and
                       not view.get('fetch_stage_error') and
                       view['selected_id']==selected and view['preferred_id']==old[14502] and
                       fingerprint()==before and pid()==old_pid)
                if keep_active:
                    path='/etc/podkop-tools/pending.json'
                    legacy=dict(read(path),identity_version=2)
                    write(path,json.dumps(legacy))
                    stale=public()
                    rejected=task('apply-prepared',legacy['source_hash'],check=False)
                    task('fetch')
                    fresh=read(path)
                    record('version_two_pending_requires_refetch_and_retains_series',
                           stale['pending_stale'] and not stale['pending_confirmable'] and
                           rejected.get('error')=='pending_expired' and fresh['identity_version']==3 and
                           fresh['series_started_at']==legacy['series_started_at'] and
                           fingerprint()==before and pid()==old_pid)
                pending=age_pending();incoming=ids_by_port(pending)
                record('same_name_rotation_assigns_fresh_ids_'+case,
                       pending['fallback_used']==(not keep_active) and
                       (not keep_active or incoming[14501]==pending['selected_id']==selected) and
                       len({incoming[14504],incoming[14505]}-set(old.values()))==2)
                window()
                if not keep_active:
                    blocked=due_in_window(check=False);view=public()
                    record('same_name_rotation_requires_a_live_fallback',
                           blocked.get('error')=='fallback_not_verified' and view['pending_version']==pending['source_hash'] and
                           view['selected_id']==selected and view['preferred_id']==old[14502] and
                           fingerprint()==before and pid()==old_pid and main_connected(endpoint))
                    start_exit((14501,14505))
                    # A newly seeded router may not have a selection journal yet.
                    dex('rm',journal)
                state['on_sub']=state['profiles'].reverse
                due_in_window();view=public()
                record('same_name_reordered_refetch_applies_'+case,
                       'on_sub' not in state and not view['pending'] and pid()!=old_pid and fingerprint()!=before and
                       ids_by_port(read('/etc/podkop-tools/state.json'))==incoming and
                       view['preferred_id']==view['selected_id']==(selected if keep_active else incoming[14505]) and
                       main_connected(endpoint))
                task('rollback')
                restored=public()
                record('same_name_rollback_restores_preference_and_selection_'+case,
                       restored['preferred_id']==(old[14502] if keep_active else selected) and
                       restored['selected_id']==selected and
                       ids_by_port(read('/etc/podkop-tools/state.json'))==old and main_connected(endpoint))
        finally:
            state.pop('on_sub',None)
            write(config_path,saved_config)

        selected=reset()
        backend='/usr/libexec/podkop-tools/backend.uc'
        original=dex('cat',backend).stdout
        # Keep the real endpoint checks and selector. Set comparable delays in the local lab.
        instrumented=original.replace('let command = ARGV[0]', '''
let actual_delay_probe = delay_probe;
delay_probe = function(state,node) {
    let result = actual_delay_probe(state,node);
    if (result?.ok) result.delay = ({ 'Швеция': 150, 'Латвия': 120, 'Германия': 190 })[node.name] ?? result.delay;
    return result;
};
let actual_strict_measure = strict_measure;
strict_measure = function(node, seconds, endpoint) {
    let trace = '/tmp/fixture-latency-trace';
    fs.writefile(trace, (fs.readfile(trace) ?? '') + node.name + '\\n');
    if (node.name == 'Швеция' && fs.stat('/tmp/fixture-unknown-sweden')) return { ok: null, delay: null };
    let result = actual_strict_measure(node, seconds, endpoint);
    if (result?.ok) result.delay = ({ 'Швеция': fs.stat('/tmp/fixture-slow-sweden') ? 450 : 180,
        'Латвия': 500, 'Германия': 280 })[node.name] ?? result.delay;
    return result;
};
let command = ARGV[0]''',1)
        assert instrumented!=original
        before=fingerprint();old_pid=pid()
        health_endpoint=dex('uci','get','podkop_tools.main.health_url').stdout.strip()
        bootstrap_dns=dex('uci','get','podkop_tools.main.bootstrap_dns').stdout.strip()
        bootstrap_port=dex('uci','get','podkop_tools.main.bootstrap_port').stdout.strip()
        tests_path='/tmp/podkop-tools/tests.json'
        nodes=read('/etc/podkop-tools/state.json')['nodes']
        sweden=next(n['id'] for n in nodes if n['name']=='Швеция')
        measured={'Швеция':180,'Латвия':500,'Германия':280}
        def seed_latency(names, old_endpoint=None):
            cached={node['id']:{'latency':measured[node['name']], 'latency_at':int(time.time()), 'latency_basis':'isolated',
                                'latency_endpoint':old_endpoint if node['id']==sweden and old_endpoint else health_endpoint,
                                'latency_dns':json.dumps([bootstrap_dns,bootstrap_port],separators=(',',':')),
                                'latency_profile_signature':json.dumps(node['outbound'],sort_keys=True,separators=(',',':'))}
                    for node in nodes if node['name'] in names}
            write(tests_path,json.dumps(cached))
            return cached
        def allow_auto_switch():
            meta=read('/etc/podkop-tools/selection.json');meta['last_switch']-=601
            write('/etc/podkop-tools/selection.json',json.dumps(meta))
        def next_health():
            health=read('/tmp/podkop-tools/health-v2.json');health['at']-=60;health['mono']-=60
            write('/tmp/podkop-tools/health-v2.json',json.dumps(health))
            task('health')
        def auto_picked_germany():
            status=public();winner=next(n for n in status['nodes'] if n['selected'])
            return (winner['name']=='Германия' and status['preferred_id']==winner['id'] and
                    status['selection_origin']=='best_latency' and status['policy']['best_latency_enabled'] and
                    fingerprint()==before and pid()==old_pid)
        task('best-latency-set','1')
        try:
            denied=original.replace('let command = ARGV[0]', """
let native_api = api;
api = (path, method, payload, probe) => {
    if (method == 'PUT') die('api_unavailable');
    return native_api(path, method, payload, probe);
};
let command = ARGV[0]""",1)
            assert denied != original and selected != sweden
            write(backend,denied)
            rejected=task('select',sweden,check=False)
            status=public()
            record('rejected_manual_switch_does_not_change_preferred_server',
                   rejected.get('error')=='api_unavailable' and status['selected_id']==selected and
                   status['preferred_id']==selected and not read('/etc/podkop-tools/selection.json').get('intent') and
                   fingerprint()==before and pid()==old_pid)
            journal=read('/etc/podkop-tools/selection.json')
            journal.update(preferred_id=sweden,origin='manual',
                           intent={'from':selected,'to':sweden,'reason':'selected'})
            write('/etc/podkop-tools/selection.json',json.dumps(journal))
            record('legacy_unconfirmed_preference_not_reported',public()['preferred_id']==selected)
            write(backend,instrumented)
            seed_latency(measured)
            task('health')
            record('auto_latency_respects_manual_switch_cooldown',public()['selected_id']==selected and
                   public()['preferred_id']==selected and fingerprint()==before and pid()==old_pid)
            allow_auto_switch()
            task('hold',selected,'1')
            next_health()
            record('planned_selection_paused', public()['selected_id']==selected and public()['hold']['id']==selected)
            task('hold',selected,'0')
            write('/tmp/fixture-slow-sweden','1')
            next_health()
            record('auto_latency_rejects_cached_winner_if_new_probe_is_slow',public()['selected_id']==selected and fingerprint()==before)
            next_health()
            record('auto_latency_promotes_verified_winner_without_reload',auto_picked_germany())

            task('select',selected);allow_auto_switch()
            cached=seed_latency(('Латвия','Швеция'))
            write('/tmp/fixture-unknown-sweden','1')
            task('health')
            record('auto_latency_unknown_preserves_last_sample',
                   read(tests_path)[sweden]==cached[sweden] and public()['selected_id']==selected)
            next_health()
            record('auto_latency_discovers_unmeasured_reserve_after_local_unknown',auto_picked_germany())

            task('select',selected);allow_auto_switch()
            seed_latency(measured,old_endpoint=health_endpoint+'?previous=1')
            dex('rm','-f','/tmp/podkop-tools/health-v2.json','/tmp/fixture-unknown-sweden','/tmp/fixture-latency-trace')
            task('health')
            trace=dex('cat','/tmp/fixture-latency-trace').stdout.splitlines()
            fresh=next(n['test'] for n in public()['nodes'] if n['id']==sweden)
            record('auto_latency_ignores_measurements_from_previous_endpoint',
                   auto_picked_germany() and trace==['Швеция','Германия','Латвия'] and
                   not fresh['latency_stale'] and fresh['latency']==450 and
                   'latency_endpoint' not in fresh and 'latency_dns' not in fresh)

            task('select',selected);allow_auto_switch()
            dex('rm','-f','/tmp/podkop-tools/health-v2.json','/tmp/fixture-slow-sweden','/tmp/fixture-latency-trace')
            meta=read('/etc/podkop-tools/selection.json')
            meta['transitions']=[]
            write('/etc/podkop-tools/selection.json',json.dumps(meta))
            # Germany already beats Latvia, but the unmeasured server is faster than both.
            seed_latency(('Латвия','Германия'))
            task('health')
            trace=dex('cat','/tmp/fixture-latency-trace').stdout.splitlines()
            status=public()
            record('auto_latency_checks_unmeasured_server_before_selecting_cached_candidate',
                   trace==['Швеция','Швеция','Латвия'] and status['selected_id']==sweden and
                   status['preferred_id']==sweden and status['selection_origin']=='best_latency' and
                   fingerprint()==before and pid()==old_pid)
            task('select',selected);allow_auto_switch()
            dex('rm','-f','/tmp/fixture-latency-trace')
            seed_latency(measured)
            dex('uci','add_list','podkop_tools.main.automatic_excluded_ids='+sweden)
            dex('uci','commit','podkop_tools')
            task('health')
            trace=dex('cat','/tmp/fixture-latency-trace').stdout.splitlines()
            record('excluded_fastest_profile_is_not_selected_or_probed',auto_picked_germany() and 'Швеция' not in trace)
            task('select',sweden)
            record('excluded_profile_remains_available_to_manual_selection',
                   public()['selected_id']==sweden and public()['preferred_id']==sweden and fingerprint()==before and pid()==old_pid)
            task('restore')
            record('boot_preserves_an_explicitly_selected_excluded_profile',public()['selected_id']==sweden)
            task('select',selected)
            journal='/etc/podkop-tools/selection.json'
            meta=read(journal)
            status=public()
            record('status_reports_confirmed_manual_selection_time',
                   status['last_switch_reason']=='selected' and status['last_switch_at']==meta['last_switch']>0)
            try:
                for invalid in (0, str(meta['last_switch']), int(time.time())+3600):
                    write(journal,json.dumps(dict(meta,last_switch=invalid)))
                    assert public()['last_switch_at'] is None
                write(journal,json.dumps(dict(meta,reason='boot_adopted_unknown')))
                record('status_omits_unknown_selection_time',public()['last_switch_at'] is None)
            finally:
                write(journal,json.dumps(meta))
            prefix=original.split('let command = ARGV',1)[0]
            cold_default='/tmp/fixture-cold-default.uc'
            write(cold_default,prefix+"\napi('/proxies/main-out','PUT',{name:'main-1-out'});\n")
            try:
                dex('mkdir','-p','/tmp/podkop-tools/job')
                dex('ucode',cold_default)
                status=public()
                record('status_hides_previous_selection_before_reconciliation',
                       status['selected_id']==sweden and status['preferred_id']==selected and
                       status['last_switch_reason'] is None and status['last_switch_at'] is None and read(journal)==meta)
                task('health')
                status=public()
                record('health_respects_excluded_native_manual_choice_in_observed_runtime',
                       status['selected_id']==sweden and status['preferred_id']==sweden and status['selection_origin']=='external' and
                       status['last_switch_reason']=='external' and status['last_switch_at']==read(journal)['last_switch'] and
                       fingerprint()==before and pid()==old_pid)
                task('select',selected)
                dex('mkdir','-p','/tmp/podkop-tools/job')
                dex('ucode',cold_default)
                meta=read(journal)
                assert meta.pop('runtime_instance')
                write(journal,json.dumps(meta))
                task('restore')
                status=public()
                record('boot_does_not_promote_the_native_excluded_default',
                       status['selected_id']==selected and status['preferred_id']==selected and fingerprint()==before and pid()==old_pid)

                dex('uci','set','podkop_tools.main.automatic_excluded_ids='+selected)
                dex('uci','commit','podkop_tools')
                task('select',selected)
                dex('mkdir','-p','/tmp/podkop-tools/job')
                dex('ucode',cold_default)
                meta=read(journal)
                # The same kernel boot can have a new sing-box listener and a cold selector.
                instance=meta['runtime_instance']
                meta['runtime_instance']=instance.split(':',1)[0]+':0'
                write(journal,json.dumps(meta))
                task('health')
                task('restore')
                status=public()
                record('health_before_boot_job_restores_explicit_excluded_selection',
                       status['selected_id']==selected and status['preferred_id']==selected and status['selection_origin']=='manual' and
                       fingerprint()==before and pid()==old_pid)
            finally:
                dex('rm','-f',cold_default)
        finally:
            write(backend,original)
            task('best-latency-set','0')
            dex('uci','-q','delete','podkop_tools.main.automatic_excluded_ids',check=False)
            dex('uci','commit','podkop_tools')
            dex('rm','-f','/tmp/fixture-slow-sweden','/tmp/fixture-unknown-sweden','/tmp/fixture-latency-trace')
        selected=reset((14501,14502,14503,14504))
        marker='/etc/podkop-tools/transaction.json'
        write(marker,'{}');before=fingerprint();old_pid=pid();before_status=read('/tmp/podkop-tools/status.json')
        blocked=task('apply-verified','a'*64,check=False)
        record('verified_apply_leaves_existing_recovery_alone',not blocked['ok'] and
               blocked['error']=='recovery_required' and read(marker)=={} and fingerprint()==before and pid()==old_pid and
               read('/tmp/podkop-tools/status.json')==before_status)
        dex('rm','-f',marker)
        change('Швеция',14504);task('fetch')
        approved=public()['pending_version'];assert approved
        age_pending(verified_age=13)
        shared_paths=('/etc/podkop-tools/pending.json','/etc/podkop-tools/change-series.json',
                      '/etc/podkop-tools/download.json','/tmp/podkop-tools/fetch-path.json')
        def shared_snapshot():
            return [dex('cat',path,check=False).stdout for path in shared_paths]
        def provider_version():
            # Calculate the exact version of a fixture without publishing it through fetch.
            prefix=original.split('let command = ARGV',1)[0]
            dex('mkdir','-p','/tmp/podkop-tools/job')
            write('/tmp/fixture-verified-source.json',json.dumps(state['profiles']))
            write('/tmp/fixture-verified-version.uc',prefix+"""
let accepted = load(BASE + '/state.json');
let parsed = parse_provider(fs.readfile('/tmp/fixture-verified-source.json'));
print(snapshot_version(reconcile(accepted.nodes, parsed.nodes, hash)));
""")
            try:return dex('ucode','/tmp/fixture-verified-version.uc').stdout.strip()
            finally:dex('rm','-f','/tmp/podkop-tools/job/hash','/tmp/fixture-verified-source.json','/tmp/fixture-verified-version.uc')
        assert provider_version()==approved
        previous=shared_snapshot();assert all(previous)
        change('Швеция',14505);before=fingerprint();old_pid=pid()
        rotated=task('apply-verified',approved,check=False)
        record('verified_apply_rejects_rotated_version_without_publishing',not rotated['ok'] and
               rotated['error']=='pending_changed' and shared_snapshot()==previous and fingerprint()==before and pid()==old_pid)
        rejected_version=provider_version();assert rejected_version!=approved
        failed=task('apply-verified',rejected_version,check=False)
        record('verified_apply_preserves_MAIN_when_any_profile_fails',not failed['ok'] and
               failed['error']=='candidate_endpoint_unreachable' and shared_snapshot()==previous and fingerprint()==before and pid()==old_pid)
        state['profiles']=[p for p in state['profiles'] if p['remarks']!='Швеция']
        changed=task('apply-verified',provider_version(),check=False)
        record('verified_apply_preserves_MAIN_when_server_set_changes',not changed['ok'] and
               changed['error']=='pending_changed' and shared_snapshot()==previous and fingerprint()==before and pid()==old_pid)
        state['profiles']=copy.deepcopy(provider);change('Швеция',14504)
        def fail_next_download():
            state['on_sub']=lambda: state.update(mode='unavailable')
        state['on_sub']=fail_next_download
        assert task('apply-verified',approved)['ok']
        assert state.pop('on_sub',None) is not None and state['mode']=='valid'
        record('verified_apply_uses_a_single_fresh_candidate_and_preserves_selection',
               not public()['pending'] and public()['selected_id']==selected and pid()!=old_pid and
               next(n['outbound']['server_port'] for n in read('/etc/podkop-tools/state.json')['nodes'] if n['name']=='Швеция')==14504)

        selected=reset((14501,14502,14503,14504,14505))
        change('Швеция',14504);task('fetch');approved=public()['pending_version']
        change('Швеция',14505);task('fetch');ready=public();version=ready['pending_version']
        before=fingerprint();old_pid=pid()
        record('prepared_apply_displays_fresh_version_for_confirmation',ready['pending_confirmable'] and version!=approved)
        missing=dex('/usr/libexec/podkop-tools/task','apply-prepared',check=False)
        changed=task('apply-prepared',approved,check=False)
        record('prepared_apply_requires_exact_explicit_approval',missing.returncode!=0 and not changed['ok'] and
               changed['error']=='pending_changed' and public()['last_apply_error']=='pending_changed' and
               public()['pending_version']==version and fingerprint()==before and pid()==old_pid)
        pending_path='/etc/podkop-tools/pending.json'
        original_pending=read(pending_path)
        expired={**original_pending,'verified_at':int(time.time())-301}
        write(pending_path,json.dumps(expired));ready=public();rejected=task('apply-prepared',version,check=False)
        record('prepared_apply_rejects_candidate_older_than_five_minutes',not ready['pending_confirmable'] and
               not ready['pending_stale'] and rejected['error']=='pending_expired' and
               read(pending_path)==expired and fingerprint()==before and pid()==old_pid)
        tampered=copy.deepcopy(original_pending)
        next(n for n in tampered['nodes'] if n['name']=='Швеция')['outbound']['server_port']=14504
        write(pending_path,json.dumps(tampered));rejected=task('apply-prepared',version,check=False)
        record('prepared_apply_recomputes_the_staged_version',rejected['error']=='state_conflict' and
               read(pending_path)==tampered and fingerprint()==before and pid()==old_pid)
        write(pending_path,json.dumps(original_pending))
        busy_token=os.urandom(32).hex();apply_token=os.urandom(32).hex()
        rejected=dex('flock','/tmp/podkop-tools/job.lock','/usr/libexec/podkop-tools/task','apply-prepared',version,busy_token,check=False)
        record('prepared_apply_reports_early_busy_only_for_the_requested_token',rejected.returncode==1 and
               task('status',busy_token)['apply_result']=={'token':busy_token,'ok':False,'error':'busy'} and
               task('status',apply_token)['apply_result'] is None and public()['apply_result'] is None and
               read(pending_path)==original_pending and fingerprint()==before and pid()==old_pid)
        change('Швеция',14504)
        unexpected_download=lambda:change('Швеция',14501)
        state['on_sub']=unexpected_download
        assert task('apply-prepared',version,apply_token)['ok']
        record('prepared_apply_uses_confirmed_version_without_refetch',state.pop('on_sub',None) is unexpected_download and
               task('status',apply_token)['apply_result']=={'token':apply_token,'ok':True,'error':None} and
               not public()['pending'] and public()['selected_id']==selected and pid()!=old_pid and
               next(n['outbound']['server_port'] for n in read('/etc/podkop-tools/state.json')['nodes'] if n['name']=='Швеция')==14505)

        # Keep series age independent from every newly downloaded revision.
        selected=reset((14501,14502,14503,14504,14505));change('Латвия',14504);task('fetch')
        series_start=int(time.time())-12*3600
        write('/etc/podkop-tools/change-series.json',json.dumps({'started_at':series_start}))
        change('Латвия',14505);task('fetch')
        p=read('/etc/podkop-tools/pending.json')
        record('rotating_candidate_preserves_series_age_not_version_age',p.get('series_started_at')==series_start and p['first_seen']>=int(time.time())-10)
        window();uci('podkop_tools.main.defer_hours',6);uci('podkop_tools.main.max_defer_hours',24)
        old_pid=pid();before=fingerprint();due_in_window()
        record('rotation_under_deadline_does_not_apply_young_version',pid()==old_pid and fingerprint()==before and public()['pending'])
        for age in [25,49]:
            write('/etc/podkop-tools/change-series.json',json.dumps({'started_at':int(time.time())-age*3600}))
            saved=read('/etc/podkop-tools/state.json');saved['last_apply']=int(time.time())-90000;write_signed_state(saved)
            # Provider rotates again in the mandatory pre-apply fetch.
            change('Латвия',14504 if age==25 else 14505)
            old_pid=pid();due_in_window()
            record('daily_or_frequent_rotation_applies_fresh_revision_at_deadline_'+str(age),not public()['pending'] and public()['selected_id']==selected and pid()!=old_pid)
            change('Латвия',14505 if age==25 else 14504);task('fetch')
        write('/etc/podkop-tools/change-series.json',json.dumps({'started_at':int(time.time())-49*3600}))
        saved=read('/etc/podkop-tools/state.json');saved['last_apply']=int(time.time())-90000;write_signed_state(saved)
        state['mode']='unavailable';before=fingerprint();old_pid=pid();due_in_window(check=False)
        record('deadline_never_applies_without_fresh_subscription',fingerprint()==before and pid()==old_pid and public()['apply_blocked_reason']=='subscription_unavailable_or_invalid')
        state['mode']='valid';start_exit((14501,14503));due_in_window(check=False)
        record('deadline_never_activates_unreachable_selected_endpoint',fingerprint()==before and pid()==old_pid and public()['apply_blocked_reason']=='selected_endpoint_unreachable')
        start_exit((14501,14502,14503,14504,14505));due_in_window()
        record('blocked_deadline_retries_fresh_and_recovers_apply',not public()['pending'] and public()['selected_id']==selected)
        # TTL expiration retains only the series clock, never the old endpoint data.
        change('Латвия',14505);task('fetch');age_pending(30,30)
        write('/etc/podkop-tools/change-series.json',json.dumps({'started_at':int(time.time())-30*3600}))
        saved=read('/etc/podkop-tools/state.json');saved['last_apply']=int(time.time())-90000;write_signed_state(saved)
        change('Латвия',14502);due_in_window()
        record('stale_pending_is_refetched_at_preserved_deadline',not public()['pending'] and next(n['outbound']['server_port'] for n in read('/etc/podkop-tools/state.json')['nodes'] if n['id']==selected)==14502)
        # A legacy r3 pending has no verification; preserve history, demand fresh data.
        change('Латвия',14504);task('fetch');p=age_pending(30,0);p.pop('verified_at',None);p.pop('series_started_at',None);p.pop('version_at',None)
        write('/etc/podkop-tools/pending.json',json.dumps(p));dex('rm','-f','/etc/podkop-tools/change-series.json')
        state['mode']='unavailable';before=fingerprint();task('fetch',check=False)
        record('legacy_pending_migrates_series_without_unverified_activation',not public()['pending'] and read('/etc/podkop-tools/change-series.json')['started_at']==p['first_seen'] and fingerprint()==before)
        state['mode']='valid'
        if '--rotation' in sys.argv:
            (LAB/'rotation-results.json').write_text(json.dumps({'passed':results},indent=2)+'\n')
            return

    selected=reset();change('Швеция',14504);task('fetch');age_pending()
    change('Швеция',14505);before=fingerprint();task('fetch')
    p=read('/etc/podkop-tools/pending.json')
    record('changed_subscription_resets_candidate_version_age',p['first_seen']>=int(time.time())-10 and fingerprint()==before)

    selected=reset((14502,));state['direct']=False;before=fingerprint();old_pid=pid();task('check')
    record('periodic_fetch_last_path_uses_working_active_without_MAIN_switch',public()['fetch_path']=='saved_server' and public()['selected_id']==selected and fingerprint()==before and pid()==old_pid)

    selected=reset((14501,14503,14504));change('Латвия',14504);change('Швеция',14505);old_pid=pid();fail_once(selected,885);task('health')
    accepted=read('/etc/podkop-tools/state.json')
    record('blocked_old_Latvia_recovers_new_address_same_ID_first',public()['selected_id']==selected and next(n['outbound']['server_port'] for n in accepted['nodes'] if n['id']==selected)==14504 and pid()!=old_pid)
    record('recovery_changes_only_verified_active_profile_keeps_other_updates_pending',public()['pending'] and next(n['outbound']['server_port'] for n in accepted['nodes'] if n['name']=='Швеция')==14501)
    after=fingerprint();after_pid=pid();task('health')
    record('recovery_no_repeat_reload_or_switch',fingerprint()==after and pid()==after_pid and public()['selected_id']==selected)

    selected=reset((14501,14503));change('Латвия',14504);old_pid=pid();before=fingerprint();fail_once(selected);task('health')
    record('blocked_new_address_uses_verified_saved_other_without_reload',public()['selected_id']!=selected and pid()==old_pid and fingerprint()==before)
    recovered=public()['selected_id'];start_exit((14503,));fail_once(recovered);task('health')
    record('confirmed_second_outage_waits_recovery_cooldown',public()['state']=='recovery_cooldown' and public()['selected_id']==recovered and pid()==old_pid and fingerprint()==before)

    selected=reset((14501,14503));change('Латвия',14504)
    write('/tmp/podkop-tools/recovery.json',json.dumps({'selected_id':selected,'cursor':1,'last_attempt':0}))
    fail_once(selected);task('health')
    record('budget_limited_scan_resumes_later_saved_candidate',next(n['name'] for n in public()['nodes'] if n['selected'])=='Германия')
    task('select',selected)
    saved=read('/etc/podkop-tools/state.json');saved['last_recovery']=int(time.time())-1801;write_signed_state(saved)
    progress=read('/tmp/podkop-tools/recovery.json');progress['last_attempt']=int(time.time())-1801;write('/tmp/podkop-tools/recovery.json',json.dumps(progress))
    fail_once(selected);task('health')
    record('subsequent_recovery_scan_advances_instead_of_repeating_same_reserve',next(n['name'] for n in public()['nodes'] if n['selected'])=='Швеция')

    selected=reset((14506,));change('Латвия',14504)
    for i in range(5):
        extra=copy.deepcopy(provider[0]);extra['remarks']='Резерв '+str(i+1)
        extra['outbounds'][0]['settings']['vnext'][0]['port']=14506 if i==4 else 14510+i
        state['profiles'].append(extra)
    fail_once(selected);task('health')
    record('recovery_checks_working_candidate_beyond_first_four',next(n['name'] for n in public()['nodes'] if n['selected'])=='Резерв 5')

    selected=reset(());change('Латвия',14504);before=fingerprint();old_pid=pid();fail_once(selected);task('health',check=False)
    record('all_servers_down_preserves_MAIN_no_DIRECT_fallback',fingerprint()==before and pid()==old_pid and public()['selected_id']==selected)

    selected=reset((14501,14503));state['mode']='unavailable';before=fingerprint();old_pid=pid();fail_once(selected);task('health')
    record('fetch_unavailable_recovers_verified_applied_snapshot',public()['selected_id']!=selected and fingerprint()==before and pid()==old_pid)

    selected=reset((14501,14503,14504));change('Латвия',14504);task('fetch');state['mode']='unavailable'
    old_pid=pid();fail_once(selected);task('health')
    record('fetch_unavailable_recent_pending_same_ID_is_reprobed',public()['selected_id']==selected and next(n['outbound']['server_port'] for n in read('/etc/podkop-tools/state.json')['nodes'] if n['id']==selected)==14504 and pid()!=old_pid)

    selected=reset((14501,14503,14504));change('Латвия',14504);task('fetch');age_pending(20,20);state['mode']='unavailable'
    old_pid=pid();before=fingerprint();fail_once(selected);task('health')
    record('expired_pending_not_used_for_recovery',not public()['pending'] and public()['selected_id']!=selected and fingerprint()==before and pid()==old_pid)

    selected=reset((14501,));fail_once(selected)
    other=next(n['id'] for n in public()['nodes'] if n['name']=='Германия');task('select',other)
    before=fingerprint();old_pid=pid();task('health')
    record('manual_selection_resets_failure_confirmation',public()['selected_id']==other and fingerprint()==before and pid()==old_pid)

    selected=reset((14501,14503,14504));change('Латвия',14504);fail_once(selected)
    prefix=(ROOT/'root/usr/libexec/podkop-tools/backend.uc').read_text().split('let command = ARGV')[0]
    write('/tmp/manual-choice.uc',prefix+"\napi('/proxies/main-out','PUT',{name:'main-3-out'});\n")
    state['on_sub']=lambda:dex('ucode','/tmp/manual-choice.uc','status')
    before=fingerprint();old_pid=pid();out=task('health',check=False)
    other=next(n['id'] for n in public()['nodes'] if n['name']=='Германия')
    record('manual_change_during_recovery_fetch_cancels_switch',not out['ok'] and out['error']=='selection_changed' and public()['selected_id']==other and fingerprint()==before and pid()==old_pid)

    selected=reset();uci('podkop_tools.main.service_url',endpoint+'/service');state['service_mode']='forbidden'
    task('service',selected);before=fingerprint();old_pid=pid();task('health')
    tests=next(n['test'] for n in public()['nodes'] if n['id']==selected)
    record('application_error_separate_from_control_health_no_switch',not tests['service']['ok'] and public()['selected_id']==selected and fingerprint()==before and pid()==old_pid)

    selected=reset();change('Швеция',14504);task('fetch');age_pending();window()
    change('Швеция',14505);before=fingerprint();old_pid=pid();due_in_window()
    record('ordinary_apply_refetch_new_version_defers_again',public()['pending'] and read('/etc/podkop-tools/pending.json')['first_seen']>=int(time.time())-10 and fingerprint()==before and pid()==old_pid)

    p=age_pending();state['mode']='unavailable';before=fingerprint();due_in_window(check=False)
    record('ordinary_apply_requires_successful_fresh_fetch',fingerprint()==before and pid()==old_pid and public()['pending'])
    age_pending(20,20);due_in_window(check=False)
    record('stale_pending_expired_without_MAIN_apply',not public()['pending'] and fingerprint()==before and pid()==old_pid)

    selected=reset();change('Швеция',14504);task('fetch');version=public()['pending_version'];change('Швеция',14505)
    before=fingerprint();old_pid=pid();out=task('apply',version,check=False)
    record('manual_confirmation_bound_to_exact_candidate_version',not out['ok'] and out['error']=='pending_changed' and fingerprint()==before and pid()==old_pid)

    selected=reset((14501,14502,14503,14504));change('Латвия',14504);task('fetch');age_pending();window();old_pid=pid();due_in_window()
    record('fresh_unchanged_version_applies_verified_Latvia_once',not public()['pending'] and public()['selected_id']==selected and pid()!=old_pid)
    old_pid=pid();before=fingerprint();task('check');due_in_window()
    record('unchanged_fetch_no_reload_after_recovery_changes',not public()['pending'] and fingerprint()==before and pid()==old_pid)
    (LAB/'recovery-results.json').write_text(json.dumps({'passed':results,'environment':'isolated OpenWrt userspace, real VLESS endpoints and sing-box 1.14.2; no router changes'},ensure_ascii=False,indent=2)+'\n')

def setup_packages():
    payload=LAB/'stock-payload'
    import shutil
    if payload.exists(): shutil.rmtree(payload)
    payload.mkdir()
    for relative in ['usr/bin/podkop','usr/lib/podkop']:
        source=NATIVE/('usr/lib' if relative=='usr/lib/podkop' else relative);dest=payload/relative;dest.parent.mkdir(parents=True,exist_ok=True)
        import shutil
        if source.is_dir():shutil.copytree(source,dest,dirs_exist_ok=True)
        else:shutil.copy2(source,dest);dest.chmod(0o755)
    for relative, source in [('etc/init.d/podkop', NATIVE/'etc/init.d/podkop')]:
        path=payload/relative;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(source.read_bytes());path.chmod(0o755)
    constants=payload/'usr/lib/podkop/constants.sh'
    constants.write_text(constants.read_text().replace('__COMPILED_VERSION_VARIABLE__','0.7.22'))
    package=LAB/'stock-podkop-0.7.22.apk'
    command(['fakeroot','sh','-c','set -e; chown -R 0:0 "$1"; shift; exec "$@"','fixture-build',str(payload),str(APK),'mkpkg','--info','name:podkop','--info','version:0.7.22-r1','--info','arch:noarch','--files',str(payload),'--output',str(package)])
    cp(package,'/tmp/podkop.apk');dex('apk','add','--allow-untrusted','--no-network','--force-reinstall','/tmp/podkop.apk')
    # Existing official binary payload, local package metadata for dependency solving.
    sb=LAB/'sb-payload'
    if sb.exists(): shutil.rmtree(sb)
    (sb/'usr/bin').mkdir(parents=True,exist_ok=True)
    (sb/'etc/init.d').mkdir(parents=True)
    shutil.copy2(SOURCES/'sing-box.init',sb/'etc/init.d/sing-box');(sb/'etc/init.d/sing-box').chmod(0o755)
    import shutil
    shutil.copy2(SOURCES/'sing-box-1.14.2-linux-amd64-musl/sing-box',sb/'usr/bin/sing-box')
    package=LAB/'stock-sing-box-1.14.2.apk'
    command(['fakeroot','sh','-c','set -e; chown -R 0:0 "$1"; shift; exec "$@"','fixture-build',str(sb),str(APK),'mkpkg','--info','name:sing-box','--info','version:1.14.2-r1','--info','arch:x86_64','--files',str(sb),'--output',str(package)])
    cp(package,'/tmp/sing-box.apk');dex('apk','add','--allow-untrusted','--no-network','--force-reinstall','/tmp/sing-box.apk')
    command(['python3',str(ROOT/'tools/build-podkop-tools.py'),'--apk',str(APK),'--output',str(LAB/'dist')])
    package=max((LAB/'dist').glob('luci-app-subscription-toolkit-*.apk'),key=lambda p:p.stat().st_mtime);cp(package,'/tmp/tools.apk')
    dex('apk','add','--allow-untrusted','--no-network','--force-reinstall','/tmp/tools.apk')

def main():
    LAB.mkdir(parents=True,exist_ok=True)
    shared=os.environ.get('TOOLKIT_SHARED_NAMESPACE')=='1'
    gateway='127.0.0.1' if shared else command(['docker','network','inspect',NETWORK,'--format','{{(index .IPAM.Config 0).Gateway}}']).stdout.strip()
    client_ip='127.0.0.1' if shared else command(['docker','inspect',MAIN,'--format','{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}']).stdout.strip()
    command(['docker','run','--name',EXIT,'-d','--network',('container:'+MAIN if shared else NETWORK),IMAGE,'sleep','86400'])
    exit_ip='127.0.0.1' if shared else command(['docker','inspect',EXIT,'--format','{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}']).stdout.strip()
    binary=SOURCES/'sing-box-1.14.2-linux-amd64-musl/sing-box'
    cp(binary,'/usr/bin/sing-box',EXIT)
    def start_exit(ports, hy2=None):
        command(['docker','exec',EXIT,'killall','sing-box'],check=False)
        config={'log':{'disabled':True},'inbounds':[{'type':'vless','tag':'vless-'+str(p),'listen':'0.0.0.0','listen_port':p,'users':[{'uuid':UUID}]} for p in ports],
                'outbounds':[{'type':'direct','tag':'direct',**({'inet4_bind_address':'127.0.0.2'} if shared else {})}], 'route':{'final':'direct'}}
        if hy2:
            cp(cert,'/tmp/test.crt',EXIT)
            cp(LAB/'fixture.key','/tmp/test.key',EXIT)
            config['inbounds'].append(dict(type='hysteria2',tag='quic',listen=exit_ip,listen_port=19443,
                users=[dict(name='test',password=hy2)],
                tls=dict(enabled=True,certificate_path='/tmp/test.crt',key_path='/tmp/test.key')))
        write('/tmp/exit.json',json.dumps(config),EXIT)
        command(['docker','exec',EXIT,'/usr/bin/sing-box','check','-c','/tmp/exit.json'])
        command(['docker','exec','-d',EXIT,'/usr/bin/sing-box','run','-c','/tmp/exit.json']);time.sleep(.3)
    start_exit([14501,14502,14503])
    def profiles():
        return [{'remarks':name,'outbounds':[{'tag':'proxy','protocol':'vless','settings':{'vnext':[{'address':exit_ip,'port':port,'users':[{'id':UUID}]}]},'streamSettings':{'network':'tcp','security':'none'}}]} for name,port in [('Швеция',14501),('Латвия',14502),('Германия',14503)]]
    state={'profiles':profiles(),'mode':'valid','direct':True,'counts':{},'service_mode':'ok'}
    cert,key=LAB/'fixture.crt',LAB/'fixture.key'
    if not shared: command(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',str(key),'-out',str(cert),'-days','1',
             '-subj','/CN=podkop-tools-test','-addext','subjectAltName=IP:'+gateway+',IP:'+exit_ip])
    key.chmod(0o600)
    class Handler(http.server.BaseHTTPRequestHandler):
        # A QUIC stream can be cancelled by the peer immediately after an
        # HTTP/1.0 HEAD. Use a persistent HTTP/1.1 connection in this fixture
        # so the control client reads the complete response before teardown.
        protocol_version = 'HTTP/1.1' if '--profiles' in sys.argv else 'HTTP/1.0'
        def log_message(self,*args):pass
        def do_HEAD(self):
            if self.path.startswith('/hang'):time.sleep(20)
            try:self.send_response(204);self.end_headers()
            except (BrokenPipeError,ConnectionResetError,ssl.SSLError):pass
        def do_POST(self):
            if self.path != '/upload' or 'uploads' not in state:
                self.send_error(404);return
            size = int(self.headers.get('Content-Length', 0))
            if size != 1048576 or self.headers.get('Content-Type') != 'application/octet-stream':
                self.send_error(400);return
            if len(self.rfile.read(size)) != size:
                self.send_error(400);return
            state['uploads'].append((self.client_address[0], size))
            self.send_response(204);self.end_headers()
        def do_GET(self):
            state['counts'][self.client_address[0]]=state['counts'].get(self.client_address[0],0)+1
            path=self.path.split('?')[0]; extra_sources=state.get('extra_sources',{})
            if path in extra_sources:
                profiles=extra_sources[path]
                if profiles is None:
                    self.send_response(503);self.end_headers();return
                if isinstance(profiles,bytes):
                    body=profiles
                elif path == '/sub-extra':
                    links=[]
                    for profile in profiles:
                        peer=profile['outbounds'][0]['settings']['vnext'][0]
                        links.append(f"vless://{UUID}@{peer['address']}:{peer['port']}?type=tcp#{profile['remarks']}")
                    body=base64.b64encode('\n'.join(links).encode())
                else:
                    body=json.dumps(profiles).encode()
                self.send_response(200);self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body);return
            if self.path.startswith('/sub'):
                callback=state.pop('on_sub',None)
                if callback:callback()
                if state['mode']=='hang':
                    time.sleep(20)
                    try:self.send_response(503);self.end_headers()
                    except (BrokenPipeError,ConnectionResetError,ssl.SSLError):pass
                    return
                if state['mode'] in ('unavailable','hang') or (not state['direct'] and self.client_address[0]==client_ip):
                    self.send_response(503);self.end_headers();return
                body=b'[]' if state['mode']=='empty' else b'{broken' if state['mode']=='broken' else json.dumps(state['profiles'],ensure_ascii=False).encode()
                if 'subscription_size' in state:
                    size, advertise = state['subscription_size']
                    body = body.ljust(size)
                    # A TLS close without close_notify is a transfer error for
                    # mbedTLS. Frame unknown-size responses with a final chunk.
                    if not advertise:
                        self.protocol_version = 'HTTP/1.1'
                    self.send_response(200)
                    if advertise:
                        self.send_header('Content-Length', str(len(body)))
                    else:
                        self.send_header('Transfer-Encoding', 'chunked')
                        self.send_header('Connection', 'close')
                        body = b'%x\r\n' % len(body) + body + b'\r\n0\r\n\r\n'
                    self.end_headers()
                    try: self.wfile.write(body)
                    except (BrokenPipeError, ConnectionResetError, ssl.SSLError): pass
                    return
                self.send_response(200);self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body);return
            if self.path.startswith('/health'):
                gate=state.get('health_gate')
                if gate is not None:gate.wait(5)
                self.send_response(204);self.end_headers();return
            if self.path.startswith('/service'):
                mode=state['service_mode'];body=b'<html><title>Telegram Web</title><meta content="https://web.telegram.org/k/"><script type="module"></script></html>'
                status=302 if mode=='redirect' else 403 if mode=='forbidden' else 200
                if mode=='generic':body=b'<html>Generic homepage</html>'
                if mode=='blocked':body+=b'Access denied'
                self.send_response(status);self.send_header('Content-Type','text/html')
                if mode=='redirect':self.send_header('Location',endpoint+'/service')
                self.send_header('Content-Length',str(524289 if mode=='oversized' else len(body)));self.end_headers()
                try:self.wfile.write(body)
                except (BrokenPipeError,ConnectionResetError,ssl.SSLError):pass
                return
            size=int(self.path.split('bytes=')[-1])
            if 'downloads' in state:
                state['downloads'].append((self.client_address[0], size))
            self.send_response(200);self.send_header('Content-Length',str(size));self.end_headers()
            try:
                if path in ('/direct-fast','/direct-slow'):
                    block = b'x' * 65536
                    for _ in range(size // len(block)):
                        if path == '/direct-slow':
                            time.sleep(.015625)
                        self.wfile.write(block)
                    return
                if path == '/performance' or (path == '/ranking' and state.pop('fast_first', False)):
                    self.wfile.write(os.urandom(size));return
                # Deliberately slow enough to hit the TIME cap with a valid sample.
                for _ in range(size//16384):
                    time.sleep(.03125);self.wfile.write(os.urandom(16384));self.wfile.flush()
            except (BrokenPipeError,ConnectionResetError,ssl.SSLError):pass
    httpd=http.server.ThreadingHTTPServer((gateway,0),Handler)
    context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);context.load_cert_chain(cert,key);httpd.socket=context.wrap_socket(httpd.socket,server_side=True)
    threading.Thread(target=httpd.serve_forever,daemon=True).start();endpoint=f'https://{gateway}:{httpd.server_address[1]}'
    dns=socket.socket(socket.AF_INET,socket.SOCK_DGRAM);dns.bind((gateway,0));dns_port=dns.getsockname()[1]
    def dns_loop():
        while True:
            try:
                data,addr=dns.recvfrom(2048);i=12
                while data[i]:i+=data[i]+1
                end=i+5;question=data[12:end];kind=struct.unpack('!H',data[i+1:i+3])[0]
                answer=b'\xc0\x0c'+struct.pack('!HHIH',1,1,60,4)+socket.inet_aton('203.0.113.10') if kind==1 else b''
                dns.sendto(data[:2]+struct.pack('!HHHHH',0x8180,1,bool(answer),0,0)+question+answer,addr)
            except (OSError,IndexError):return
    threading.Thread(target=dns_loop,daemon=True).start()
    try:
        if not shared: setup_packages()
        dex('mv','/bin/sleep','/bin/sleep-integer-test-original')
        write('/bin/sleep', '#!/bin/sh\ncase "$*" in *.*) touch /tmp/rejected-fractional-sleep; exit 1;; esac\nexec /bin/busybox sleep "$@"\n')
        dex('chmod','755','/bin/sleep')
        dex('sh','-c',"if pgrep -f '^/usr/bin/sing-box run -c /etc/sing-box/config.json' >/dev/null; then /etc/init.d/podkop stop >/dev/null 2>&1; fi; rm -rf /etc/podkop-tools /tmp/podkop-tools; rm -f /tmp/sing-box/cache.db*")
        cp(cert,'/tmp/fixture.crt');dex('sh','-c','cat /tmp/fixture.crt >> /etc/ssl/cert.pem')
        command(['docker','exec',EXIT,'sh','-c','mkdir -p /etc/ssl']);cp(cert,'/etc/ssl/cert.pem',EXIT)
        dex('mkdir','-p','/etc/config','/etc/iproute2','/etc/sing-box','/tmp/sing-box')
        write('/etc/iproute2/rt_tables','255 local\n254 main\n253 default\n105 podkop\n')
        # NTP/sysclock is not part of these tests and must not touch the host clock.
        dex('rm','-f','/usr/sbin/ntpd');write('/usr/sbin/ntpd','#!/bin/sh\nexit 0\n');dex('chmod','755','/usr/sbin/ntpd')
        pairs=[('Швеция',14501),('Латвия',14502),('Германия',14503)]
        if '--baseline' in sys.argv:
            pairs += [(name,14510+i) for i,name in enumerate(['Нидерланды','Финляндия','Франция','США','Великобритания','Польша','Эстония','Литва'])]
        links=[f'vless://{UUID}@{exit_ip}:{port}?encryption=none&type=tcp&security=none#{name}' for name,port in pairs]
        podkop="config settings 'settings'\n"
        for key,value in {'dns_type':'udp','dns_server':gateway+':'+str(dns_port),'bootstrap_dns_server':gateway,'service_listen_address':'127.0.0.1','dont_touch_dhcp':'1','config_path':'/etc/sing-box/config.json','cache_path':'/tmp/sing-box/cache.db','enable_yacd':'0','update_interval':'1d','log_level':'warn'}.items():podkop+=f" option {key} '{value}'\n"
        podkop+="config section 'main'\n option connection_type 'proxy'\n option proxy_config_type 'selector'\n option mixed_proxy_enabled '1'\n option mixed_proxy_port '2080'\n option user_domain_list_type 'dynamic'\n list user_domains 'chatgpt.com'\n"
        for link in links:podkop+=" list selector_proxy_links '"+link+"'\n"
        write('/etc/config/podkop',podkop)
        write('/etc/config/dhcp',"config dnsmasq\n list server '127.0.0.42'\n option noresolv '1'\n")
        write('/etc/config/sing-box',"config sing-box 'main'\n option enabled '1'\n option user 'root'\n option conffile '/etc/sing-box/config.json'\n option workdir '/tmp/sing-box'\n")
        dex('sh','-c','/usr/bin/podkop start >/tmp/toolkit-native-start.log 2>&1');time.sleep(.5)
        assert pid(),'native baseline failed'
        uci('podkop_tools.main.enabled',1)
        uci('podkop_tools_subscription.main.url',endpoint+'/sub?token='+TOKEN)
        uci('podkop_tools.main.health_url',endpoint+'/health')
        uci('podkop_tools.main.speed_url',endpoint+'/download?bytes={bytes}')
        uci('podkop_tools.main.bootstrap_dns',gateway);uci('podkop_tools.main.bootstrap_port',dns_port)
        task('seed');initial_pid=pid();initial_hash=fingerprint()
        record('native_stock_MAIN_seeded',public()['count']==len(pairs))
        if '--profiles' in sys.argv:
            mixed_profiles(state,exit_ip,start_exit)
            return
        if '--diagnostics' in sys.argv:
            # The next suite reuses this container and depends on the package's
            # normal 4 MiB cap. Never leak our smaller cap or POST receiver.
            config_path = '/etc/config/podkop_tools'
            saved_config = dex('cat', config_path).stdout
            try:
                diagnostics_scenarios(state, endpoint, start_exit, client_ip, '127.0.0.2' if shared else exit_ip)
            finally:
                dex('uci', 'revert', 'podkop_tools', check=False)
                write(config_path, saved_config)
            record('diagnostics_restore_test_configuration',dex('cat', config_path).stdout == saved_config)
            return
        if '--sources' in sys.argv:
            sources(state,endpoint,start_exit)
            return
        if '--uptime' in sys.argv:
            def uptime(start=None, end=None):
                args = {key: str(value) for key, value in (('start', start), ('end', end)) if value is not None}
                return json.loads(dex('ubus', 'call', 'podkop-tools', 'uptime', json.dumps(args)).stdout)

            selected = public()['selected_id']
            selected_name = next(node['name'] for node in public()['nodes'] if node['id'] == selected)
            seeded = uptime()
            record('uptime_prefers_seeded_selection_without_observations',
                   seeded['ok'] and any(row['id'] == selected and row['preferred'] for row in seeded['rows']))
            uci('podkop_tools.main.enabled', 0)
            state['profiles'] = [profile for profile in state['profiles'] if profile['remarks'] != selected_name]
            task('fetch')
            before_apply = int(dex('date', '+%s').stdout)
            task('apply')
            fallback = public()['selected_id']
            assert fallback != selected
            dex('sleep', '1')
            task('rollback')
            dex('sleep', '1')
            end = int(dex('date', '+%s').stdout)
            report = uptime(before_apply, end)
            rows = {row['id']: row for row in report['rows']}
            record('uptime_tracks_apply_and_rollback_without_cron',
                   report['ok'] and public()['selected_id'] == selected and
                   rows[fallback]['up'] > 0 and rows[selected]['unknown'] > 0)
            uci('podkop_tools.main.enabled', 1)
            task('history-save')
            record('uptime_snapshot_saved_by_maintenance',
                   dex('test', '-d', '/etc/podkop-tools/uptime').returncode == 0 and
                   uptime(before_apply, end) == report)
            record('uptime_rejects_invalid_rpc_date', uptime('invalid')['error'] == 'invalid_range')
            return
        if '--sections' in sys.argv:
            import antigravity as native_sections
            native_sections.l = sys.modules[__name__]
            native_sections.custom(state,start_exit,endpoint)
            return
        if '--baseline' in sys.argv:
            task('select',next(n['id'] for n in public()['nodes'] if n['name']=='Латвия'))
            switched=json.loads(dex('cat','/etc/podkop-tools/selection.json').stdout)['last_switch']
            for pause in (0,30,59,60,600):
                uci('podkop_tools.main.cooldown_seconds',pause)
                assert public()['policy']['cooldown_until']==switched+pause
            uci('podkop_tools.main.latency_enabled',1)
            uci('podkop_tools.main.priority_recovery',0)
            assert not public()['policy']['latency_enabled']
            uci('podkop_tools.main.priority_recovery',1)
            record('latency_policy_requires_recovery',public()['policy']['latency_enabled'])
            uci('podkop_tools.main.latency_enabled',0)
            nodes=public()['nodes']
            token=os.urandom(32).hex()
            start=time.monotonic()
            task('batch',json.dumps({'ids':[n['id'] for n in nodes],'kinds':['latency'],'speed_bytes':0,'token':token}))
            elapsed=time.monotonic()-start
            view=task('status',token)
            receipt=view['batch']
            live_names={name for name,_ in pairs[:3]}
            record('latency_batch_keeps_successful_and_failed_measurements',
                   receipt['state']=='finished' and receipt['done']==len(nodes) and
                   (receipt['successful'],receipt['failed'],receipt['skipped'],receipt['remaining'])==(3,len(nodes)-3,0,0) and
                   set(receipt['latency'])=={n['id'] for n in nodes} and all(
                       type(receipt['latency'][n['id']]) is int if n['name'] in live_names else receipt['latency'][n['id']] is None
                       for n in nodes))
            pick=view['recommendation']
            fastest=min(value for value in receipt['latency'].values() if value is not None)
            record('full_latency_recommends_fastest_live_server',
                   pick['delay']==receipt['latency'][pick['id']]==fastest and pick['samples']==1 and
                   pick['total']==len(nodes) and pick['compared']==len(live_names) and not pick.get('mbps'))
            print(f'PASS real latency batch: {len(nodes)} local profiles in {elapsed:.2f} seconds',flush=True)
            return
        if '--ownership' in sys.argv:
            import ownership
            ownership.l = sys.modules[__name__]
            ownership.custom(state,start_exit,endpoint)
            return
        if '--recovery' in sys.argv:
            import v020
            v020.l = sys.modules[__name__]
            v020.custom(state,start_exit,endpoint)
            return
        if '--rotation' in sys.argv:
            recovery_scenarios(state,start_exit,endpoint)
            return
        if '--performance' in sys.argv:
            path = '/etc/config/podkop_tools'
            saved_config = dex('cat', path).stdout
            try:
                performance_scenarios(endpoint)
            finally:
                dex('uci', 'revert', 'podkop_tools', check=False)
                write(path, saved_config)
            record('performance_restores_test_configuration', dex('cat', path).stdout == saved_config)
            return
        def set_source(url):
            r=subprocess.run(['docker','exec','-i',MAIN,'/usr/libexec/rpcd/podkop-tools','call','source'],input=json.dumps({'url':url}),capture_output=True,text=True)
            assert url not in r.stdout+r.stderr
            return json.loads(r.stdout)
        before=fingerprint();assert set_source('https://subscription.invalid/sub?token=GENERATED_SOURCE_TEST')['ok']
        assert public()['subscription_configured']
        secret_hash=dex('sha256sum','/etc/config/podkop_tools_subscription').stdout
        invalid=set_source('http://subscription.invalid/sub')
        record('private_source_RPC_and_invalid_URL_preserve_MAIN',not invalid['ok'] and fingerprint()==before and dex('sha256sum','/etc/config/podkop_tools_subscription').stdout==secret_hash and 'subscription_url' not in dex('cat','/etc/config/podkop_tools').stdout)
        assert set_source(endpoint+'/sub?token='+TOKEN)['ok']
        task('fetch');record('DIRECT_fetch_no_reload',public()['fetch_path']=='direct' and pid()==initial_pid)
        # Initial English URI labels differ from provider names: labels only, no reload.
        initial_hash=fingerprint()
        state['profiles'].reverse();task('fetch');record('unchanged_reordered_subscription_no_write_no_reload',fingerprint()==initial_hash and pid()==initial_pid)
        chosen=public()['selected_id'];state['direct']=False;start_exit([14502,14503])
        task('fetch');record('blocked_active_fetch_via_saved_server_MAIN_unchanged',public()['fetch_path']=='saved_server' and public()['selected_id']==chosen and pid()==initial_pid)
        # Invalid/unavailable bodies must preserve both accepted config and pending state.
        for mode in ['unavailable','empty','broken']:
            state['mode']=mode;before=fingerprint();out=task('fetch',check=False)
            record(mode+'_keeps_working_configuration',out['ok'] is False and fingerprint()==before and pid()==initial_pid)
        state['mode']='unavailable';out=task('check',check=False)
        record('periodic_fetch_never_switches_on_failure',not out['ok'] and public()['selected_id']==chosen and pid()==initial_pid)
        task('health');record('first_health_failure_preserves_manual_choice',public()['selected_id']==chosen and pid()==initial_pid)
        import v020
        v020.l=sys.modules[__name__];v020.prime(chosen)
        task('health');record('unavailable_subscription_recovers_from_saved_snapshot',public()['selected_id']!=chosen and pid()==initial_pid)
        state['mode']='valid';task('check');record('priority_recovery_without_reload',public()['selected_id']!=chosen and pid()==initial_pid)
        state['direct']=True
        # Change a nonactive server and retain selected identity.
        selected=public()['selected_id'];selected_name=next(n['name'] for n in public()['nodes'] if n['id']==selected)
        changed_profile=next(p for p in state['profiles'] if p['remarks']!=selected_name)
        changed_profile['outbounds'][0]['settings']['vnext'][0]['port']=14504
        task('fetch');before=fingerprint();record('nonactive_change_deferred',public()['pending'] and pid()==initial_pid)
        task('due');record('manual_policy_prevents_scheduled_apply',fingerprint()==before and pid()==initial_pid)
        # The actual cron entrypoints, not a manual apply, must complete deferred updates.
        uci('podkop_tools.main.apply_policy','window');uci('podkop_tools.main.defer_hours',1)
        hour=int(dex('date','+%H').stdout.strip());uci('podkop_tools.main.apply_hour',hour)
        task('due');record('scheduled_apply_waits_for_defer_age',fingerprint()==before and pid()==initial_pid)
        pending=json.loads(dex('cat','/etc/podkop-tools/pending.json').stdout)
        pending['first_seen']=int(time.time())-7200;pending['version_at']=pending['first_seen'];write('/etc/podkop-tools/pending.json',json.dumps(pending))
        uci('podkop_tools.main.apply_hour',(hour+1)%24)
        task('due');record('scheduled_apply_waits_for_window',fingerprint()==before and pid()==initial_pid)
        uci('podkop_tools.main.apply_hour',hour)
        task('check');task('due')
        record('automatic_fetch_deferred_apply_updates_MAIN',not public()['pending'] and fingerprint()!=before and pid()!=initial_pid and public()['selected_id']==selected)
        scheduled_pid=pid();scheduled_hash=fingerprint();task('check');task('due')
        record('scheduled_unchanged_poll_no_write_no_reload',pid()==scheduled_pid and fingerprint()==scheduled_hash)
        # Names alone cannot bypass the apply gate and do not require a restart.
        renamed=next(p for p in state['profiles'] if p['remarks']!=selected_name)
        renamed['remarks']+=' renamed'
        task('fetch');record('labels_only_fetch_deferred_without_MAIN_write',public()['pending'] and fingerprint()==scheduled_hash and pid()==scheduled_pid)
        pending=json.loads(dex('cat','/etc/podkop-tools/pending.json').stdout)
        pending['first_seen']=int(time.time())-7200;pending['version_at']=pending['first_seen'];write('/etc/podkop-tools/pending.json',json.dumps(pending))
        task('due');record('scheduled_apply_daily_cooldown',public()['pending'] and fingerprint()==scheduled_hash and pid()==scheduled_pid)
        accepted=json.loads(dex('cat','/etc/podkop-tools/state.json').stdout)
        accepted['last_apply']=int(time.time())-90000;write_signed_state(accepted)
        task('due');record('scheduled_labels_apply_no_reload',not public()['pending'] and fingerprint()!=scheduled_hash and pid()==scheduled_pid and public()['selected_id']==selected)
        # Retain the independent explicit runtime-apply test after scheduled apply.
        renamed['outbounds'][0]['settings']['vnext'][0]['port']=14505
        task('fetch')
        uci('podkop_tools.main.defer_hours',73)
        record('window_rejects_conflicting_delays',task('due',check=False).get('error')=='invalid_settings')
        uci('podkop_tools.main.apply_policy','manual')
        task('due')
        manual=public()
        record('manual_policy_ignores_hidden_delays',manual['apply_blocked_reason']=='manual_policy' and not manual.get('pending_deadline_at'))
        task('apply')
        record('explicit_apply_preserves_selected_ID',public()['selected_id']==selected and not public()['pending'] and pid()!=scheduled_pid)
        uci('podkop_tools.main.defer_hours',1)
        task('latency',selected);record('native_latency_retained',any(n['test'].get('latency') is not None for n in public()['nodes'] if n['id']==selected))
        start_exit([14501,14502,14503,14504,14505])
        service_before=fingerprint();service_pid=pid()
        uci('podkop_tools.main.service_url',endpoint+'/service')
        service_id=next(n['id'] for n in public()['nodes'] if n['id']!=selected)
        def service_result():
            task('service',service_id)
            return next(n['test']['service'] for n in public()['nodes'] if n['id']==service_id)
        exit_source='127.0.0.2' if shared else exit_ip
        exit_count=state['counts'].get(exit_source,0);direct_count=state['counts'].get(client_ip,0)
        record('service_specific_VLESS_TLS_status_content',service_result()['ok'] and state['counts'].get(exit_source,0)==exit_count+1 and state['counts'].get(client_ip,0)==direct_count)
        uci('podkop_tools.main.service_status',201)
        changed=next(n['test'] for n in public()['nodes'] if n['id']==service_id)
        record('changed_service_status_hides_single_measurement',
               changed['service']=={'stale':True,'expired':False} and 'service_ok_at' not in changed)
        uci('podkop_tools.main.service_status',200)
        for mode,error in [('redirect','service_unexpected_http_status'),('forbidden','service_unexpected_http_status'),('generic','service_content_mismatch'),('blocked','service_block_page'),('oversized','service_response_too_large')]:
            state['service_mode']=mode;r=service_result();record('service_rejects_'+mode,not r['ok'] and r['error']==error)
        state['service_mode']='ok'
        # Removing trust must reject TLS even though status/content would otherwise match.
        certs=dex('cat','/etc/ssl/cert.pem').stdout
        write('/etc/ssl/cert.pem',certs.replace(cert.read_text(),''))
        try:r=service_result();record('service_rejects_untrusted_TLS',not r['ok'] and r['error']=='service_tls_failed')
        finally:write('/etc/ssl/cert.pem',certs)
        accepted=json.loads(dex('cat','/etc/podkop-tools/state.json').stdout)
        tested=next(n for n in accepted['nodes'] if n['id']==service_id)
        tested_port=tested['outbound']['server_port'];start_exit([p for p in [14501,14502,14503,14504,14505] if p!=tested_port])
        count=sum(state['counts'].values());r=service_result()
        record('service_blocked_VLESS_no_DIRECT_or_MAIN_fallback',not r['ok'] and sum(state['counts'].values())==count)
        start_exit([14501,14502,14503,14504,14505])
        record('service_preserves_MAIN_PID_selection',fingerprint()==service_before and pid()==service_pid and public()['selected_id']==selected)
        before_pid=pid();uci('podkop_tools.main.speed_seconds',2)
        pool=concurrent.futures.ThreadPoolExecutor(max_workers=1)
        ongoing=pool.submit(dex,'curl','-fsS','--max-time','25','--proxy','http://127.0.0.1:2080','--noproxy','','--output','/dev/null','--write-out','%{size_download}',endpoint+'/download?bytes=8388608')
        time.sleep(.3);task('speed',selected)
        test=next(n['test'] for n in public()['nodes'] if n['id']==selected)
        record('time_limited_partial_throughput',test.get('mbps',0)>0 and test['bytes']<4194304 and test['limit']=='time')
        record('speed_preserves_MAIN_and_process',public()['selected_id']==selected and pid()==before_pid)
        record('speed_preserves_ongoing_client_transfer',float(ongoing.result().stdout)==8388608 and pid()==before_pid);pool.shutdown()
        samples=json.loads(dex('cat','/tmp/podkop-tools/tests.json').stdout)
        samples[selected]['speed_started_at']=int(time.time())-61
        write('/tmp/podkop-tools/tests.json',json.dumps(samples))
        uci('podkop_tools.main.speed_bytes',1048576);uci('podkop_tools.main.speed_seconds',6)
        task('speed',selected);test=next(n['test'] for n in public()['nodes'] if n['id']==selected)
        record('byte_limit_independent_of_time_limit',test.get('mbps',0)>0 and test['bytes']==1048576 and test['seconds']<6 and test['limit']=='bytes')
        speed_before=fingerprint();speed_pid=pid();started=time.monotonic()
        for node in public()['nodes']:
            if node['id']==selected:continue
            outcome=task('speed',node['id'],check=False)
            measured=next(n['test'] for n in public()['nodes'] if n['id']==node['id'])
            record('distinct_speed_without_global_cooldown_'+node['name'],outcome['ok'] and measured.get('mbps',0)>0 and measured['bytes']==1048576)
            record('speed_cleanup_before_next_'+node['name'],dex('sh','-c',"test ! -e /tmp/podkop-tools/job && test ! -e /tmp/podkop-tools/lock && ! pgrep -f '^/usr/bin/sing-box run -c /tmp/podkop-tools/job/probe.json'").returncode==0)
        current=public()
        record('sequential_speed_queue_under_60_seconds',time.monotonic()-started<60)
        record('independent_speed_retry_deadlines',current['speed_next_at']==0 and all(n['test'].get('speed_next_at',0)>time.time() for n in current['nodes']))
        record('speed_queue_preserves_MAIN_PID_Selector',fingerprint()==speed_before and pid()==speed_pid and current['selected_id']==selected)
        samples=json.loads(dex('cat','/tmp/podkop-tools/tests.json').stdout)
        samples[selected]['speed_started_at']=int(time.time())-61
        write('/tmp/podkop-tools/tests.json',json.dumps(samples))
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            running=pool.submit(task,'speed',selected)
            deadline=time.monotonic()+10
            while dex('test','-f','/tmp/podkop-tools/job/probe.pid',check=False).returncode and time.monotonic()<deadline:time.sleep(.1)
            assert time.monotonic()<deadline,'speed probe did not start'
            record('single_speed_probe_process',len(dex('pgrep','-f',r'^/usr/bin/sing-box run -c /tmp/podkop-tools/job/probe.json').stdout.splitlines())==1)
            rejected=task('speed',service_id,check=False)
            record('mutex_rejects_concurrent_speed',not rejected['ok'] and rejected['error']=='busy')
            record('mutex_rejects_concurrent_cron_health',task('health',check=False).get('error')=='busy')
            record('speed_worker_completes_and_cleans',running.result()['ok'] and dex('test','!','-e','/tmp/podkop-tools/job').returncode==0)
        # Diagnostics bind each metric to the accepted profile, despite stable ID reuse.
        task('latency',selected);task('service',selected)
        current=public();record('diagnostic_receipt_and_configured_budget',current['measurement']['kind']=='service' and current['measurement']['id']==selected and current['speed_bytes']==1048576 and next(n['test']['speed_next_at'] for n in current['nodes'] if n['id']==selected)>time.time())
        original=json.loads(dex('cat','/etc/podkop-tools/state.json').stdout);mutated=copy.deepcopy(original)
        next(n for n in mutated['nodes'] if n['id']==selected)['outbound']['server_port']=14999
        before=fingerprint();old_pid=pid();write_signed_state(mutated)
        measured=next(n['test'] for n in public()['nodes'] if n['id']==selected)
        record('same_ID_changed_profile_marks_all_metrics_stale',measured['latency_stale'] and measured['speed_stale'] and measured['service']['stale'])
        write_signed_state(original)
        measured=next(n['test'] for n in public()['nodes'] if n['id']==selected)
        record('unchanged_profile_metrics_current_without_reload',not measured['latency_stale'] and not measured['speed_stale'] and not measured['service']['stale'] and fingerprint()==before and pid()==old_pid)
        seq=public()['measurement']['sequence'];out=task('speed',selected,check=False)
        receipt=public()['measurement'];record('cooldown_failure_has_completion_receipt',not out['ok'] and receipt['sequence']==seq+1 and receipt['error']=='speed_cooldown')
        task('restore');record('boot_restore_keeps_selected_ID',public()['selected_id']==selected)
        record('public_status_no_subscription_credentials',TOKEN not in json.dumps(public()) and UUID not in json.dumps(public()) and 'profile_signature' not in json.dumps(public()) and 'subscription_url' not in public())
        # Durable transaction recovery uses the actual previous snapshot/native reload.
        task('rollback');record('explicit_rollback_restores_previous_MAIN',public()['selected_id']==selected and public()['count']==3)
        # Inject one native reload failure after commit; subsequent rollback is real.
        baseline_uci=dex('sha256sum','/etc/config/podkop').stdout
        baseline_out=json.loads(dex('cat','/etc/sing-box/config.json').stdout)['outbounds']
        changed_profile['outbounds'][0]['settings']['vnext'][0]['port']=14505
        task('fetch');assert public()['pending']
        dex('mv','/usr/bin/timeout','/usr/bin/timeout-podkop-test-original')
        write('/usr/bin/timeout', '#!/bin/sh\nif [ "$*" = "-s TERM 120 /etc/init.d/podkop reload" ] && [ ! -e /tmp/injected-reload-failure ]; then touch /tmp/injected-reload-failure; exit 1; fi\nexec /usr/bin/timeout-podkop-test-original "$@"\n')
        dex('chmod','755','/usr/bin/timeout')
        try:
            out=task('apply',check=False)
            record('failed_apply_automatically_rolls_back',not out['ok'] and out['error']=='apply_rolled_back' and dex('sha256sum','/etc/config/podkop').stdout==baseline_uci and public()['selected_id']==selected and json.loads(dex('cat','/etc/sing-box/config.json').stdout)['outbounds']==baseline_out)
        finally:
            dex('rm','/usr/bin/timeout');dex('mv','/usr/bin/timeout-podkop-test-original','/usr/bin/timeout');dex('rm','-f','/tmp/injected-reload-failure')
        # r6 refuses an unproven legacy marker; it never restores MAIN blindly.
        write('/etc/podkop-tools/transaction.json','{"started":1}')
        marker_pid=pid();marker_hash=fingerprint();metric=task('service',selected,check=False)
        record('service_never_recovers_or_reloads_MAIN',not metric['ok'] and metric['error']=='recovery_required' and pid()==marker_pid and fingerprint()==marker_hash and dex('test','-f','/etc/podkop-tools/transaction.json',check=False).returncode==0)
        out=task('restore',check=False)
        record('unproven_interrupted_marker_fails_closed',not out['ok'] and out['error']=='recovery_conflict' and fingerprint()==marker_hash and pid()==marker_pid)
        dex('rm','/etc/podkop-tools/transaction.json')
        # Own cron lines are idempotent and unrelated crontab entries survive.
        dex('sh','-c',"echo '1 1 * * * echo preserved # external' | crontab -")
        dex('/etc/init.d/podkop-tools','reload');dex('/etc/init.d/podkop-tools','reload')
        cron=dex('crontab','-l').stdout
        record('cron_idempotent_preserves_other_jobs',cron.count('# podkop-tools')==4 and '# external' in cron and 'task health' in cron)
        uci('podkop_tools.main.enabled',0);dex('/etc/init.d/podkop-tools','reload')
        record('disabled_cron_and_stale_job_are_inert','# podkop-tools' not in dex('crontab','-l').stdout and task('check').get('disabled'))
        command(['docker','cp',MAIN+':/usr/share/podkop-tools/compat.sha256',str(LAB/'compat.original')])
        write('/usr/share/podkop-tools/compat.sha256','0'*64+'  /usr/bin/podkop\n')
        before=fingerprint();old_pid=pid();out=task('fetch',check=False);record('implementation_hash_does_not_gate_operations',out['ok'] and fingerprint()==before and pid()==old_pid and public()['compatibility']['capabilities']['fetch']['available'])
        cp(LAB/'compat.original','/usr/share/podkop-tools/compat.sha256')
        # Active removal requires a verified fallback; current choice stays until apply.
        state['profiles']=[p for p in state['profiles'] if p['remarks']!=selected_name]
        # The nonactive fixture changed earlier must be reachable for this scenario.
        start_exit([14501,14502,14503,14504,14505])
        old_selected=public()['selected_id'];task('fetch')
        record('removed_selected_deferred_until_verified_apply',public()['selected_id']==old_selected and public()['pending'])
        task('apply');record('removed_selected_uses_verified_fallback',public()['count']==2 and public()['selected_id']!=old_selected)
        # Legacy schema migrations are covered by ownership.py with synthetic state.
        # Historical private APKs are deliberately not a public test dependency.
        # Reinstallation cannot rewrite native files, restart MAIN or lose private settings.
        package_before=fingerprint();package_pid=pid();private_config=dex('sha256sum','/etc/config/podkop_tools','/etc/config/podkop_tools_subscription').stdout
        native_files=dex('sha256sum','-c','/usr/share/podkop-tools/compat.sha256').stdout
        dex('apk','add','--allow-untrusted','--no-network','--force-reinstall','/tmp/tools.apk')
        record('APK_reinstall_preserves_config_and_dataplane',fingerprint()==package_before and pid()==package_pid and dex('sha256sum','/etc/config/podkop_tools','/etc/config/podkop_tools_subscription').stdout==private_config and dex('sha256sum','-c','/usr/share/podkop-tools/compat.sha256').stdout==native_files)
        owners=dex('ls','-ln','/usr/libexec/podkop-tools/task').stdout.split()
        record('APK_executable_owned_by_root',owners[2:4]==['0','0'])
        record('real_ubus_status_registered',json.loads(dex('ubus','call','podkop-tools','status').stdout)['count']==2)
        # Real BusyBox cannot wait with flock -w. The addon must still serialize removal.
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            holding=pool.submit(dex,'sh','-c','exec 9>/tmp/podkop-tools/job.lock; flock -n 9; touch /tmp/held-addon-lock; sleep 3; rm /tmp/held-addon-lock')
            deadline=time.monotonic()+5
            while dex('test','-e','/tmp/held-addon-lock',check=False).returncode and time.monotonic()<deadline:time.sleep(.1)
            assert time.monotonic()<deadline,'lock holder did not start'
            started=time.monotonic();dex('/usr/share/podkop-tools/pre-deinstall')
            record('BusyBox_safe_deinstall_waits_for_running_task',time.monotonic()-started>=1 and holding.result().returncode==0 and fingerprint()==package_before and pid()==package_pid)
        state_before=dex('sha256sum','/etc/podkop-tools/state.json').stdout
        dex('apk','del','luci-app-subscription-toolkit')
        record('APK_removal_preserves_native_dataplane_and_backups',fingerprint()==package_before and pid()==package_pid and dex('sha256sum','/etc/podkop-tools/state.json').stdout==state_before and dex('sha256sum','/etc/config/podkop_tools','/etc/config/podkop_tools_subscription').stdout==private_config)
        luci_index='/tmp/luci-indexcache.ffffffff.json'
        write(luci_index,'{}')
        dex('apk','add','--allow-untrusted','--no-network','/tmp/tools.apk')
        record('APK_install_clears_hashed_LuCI_index',dex('test','!','-e',luci_index,check=False).returncode==0)
        record('all_jobs_use_integer_only_BusyBox_sleep',dex('test','!','-e','/tmp/rejected-fractional-sleep',check=False).returncode==0)
        (LAB/'integration-results.json').write_text(json.dumps({'passed':results,'environment':'OpenWrt 25.12.5 x86_64 Docker userspace; stock 0.7.22 source payload and official sing-box1.14.2; host kernel; not router validation'},ensure_ascii=False,indent=2)+'\n')
    finally:
        if dex('test','-e','/bin/sleep-integer-test-original',check=False).returncode==0:
            dex('rm','/bin/sleep');dex('mv','/bin/sleep-integer-test-original','/bin/sleep')
        httpd.shutdown();dns.close();command(['docker','rm','-f',EXIT],check=False)

if __name__=='__main__':main()

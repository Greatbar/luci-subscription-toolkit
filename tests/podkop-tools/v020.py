#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-only
"""v0.2 real API/VLESS/DNS/recovery tests in the exclusively owned OpenWrt fixture."""
import json,time,subprocess
import integration as l
passed=[]
def check(name,value):
 assert value,name
 passed.append(name);print('PASS v020',name,flush=True)
def read(path):return json.loads(l.dex('cat',path).stdout)
def driver(body):
 prefix=(l.ROOT/'root/usr/libexec/podkop-tools/backend.uc').read_text().split('let command = ARGV')[0]
 l.dex('mkdir','-p','/tmp/podkop-tools/job/uci','/tmp/podkop-tools/job/delta','/tmp/podkop-tools/job/rulesets')
 l.write('/tmp/v020-driver.uc',prefix+'\n'+body)
 r=l.dex('ucode','/tmp/v020-driver.uc',check=False)
 l.dex('rm','-rf','/tmp/podkop-tools/job','/tmp/v020-driver.uc')
 if r.returncode:raise AssertionError(r.stdout+r.stderr)
 return json.loads(r.stdout)
def prime(selected):
 # Advance only observation clocks in synthetic tmpfs, never production time.
 driver("let st=state_seed(), id="+json.dumps(selected)+", node=filter(st.nodes,n=>n.id==id)[0], now=time();let key=hash(canonical(node.outbound));save(TMP+'/health-v2.json',{endpoint:health_endpoint(),boot:trim(fs.readfile('/proc/sys/kernel/random/boot_id')),at:now-60,cursor:0,records:{[id]:{key,at:now-60,ok:false,failures:2,first_failed:now-121}}});print('{}');")
def routing_contracts():
 # Drive the backend in memory for cases that would require writing 129 real
 # profiles, changing the router clock, or tuning delays on the public Internet.
 result=driver("""
 let checks={}, active=sprintf('%064x',1), slow=sprintf('%064x',2), fast=sprintf('%064x',3);
 let nodes=[];
 for (let i=1;i<=128;i++) push(nodes,{id:sprintf('%064x',i),name:'node'+i,outbound:{type:'vless',server_port:i}});
 let extra={id:sprintf('%064x',129),name:'new',outbound:{type:'vless',server_port:129}};
 let st={nodes,selected_id:active}, meta={preferred_id:active,selected_id:active,last_switch:0,transitions:[]};
 let saved=0;
 ctx={get:()=>[...nodes,extra]};compatible=()=>{};runtime=()=>({});api=()=>({all:[...nodes,extra]});
 load=()=>null;save_state=()=>{saved++;};
 try{state_seed();}catch(e){checks.seed=e.message;}
 checks.seed_writes=saved;
 ctx={get:()=>null};actual_selection=()=>active;selection_state=()=>meta;
 expire_pending=()=>null;automatic_exclusions=()=>({});require_operation=()=>{};
 filehash=()=>'';hash=value=>sprintf('%064x',json(value).server_port);
 state_seed=()=>st;stage=()=>die('reached_stage');status_update=()=>{};
 try {apply_candidate({nodes:[...nodes,extra],selected_id:active,before_selected:active});}
 catch(e){checks.guard=e.message;}
 let applied=0;
 apply_candidate=c=>{applied=length(c.nodes);};
 try{activate_verified(st,active,extra,'outage');}catch(e){checks.error=e.message;}
 checks.overflow=applied;
 st.nodes=slice(nodes,0,127);
 activate_verified(st,active,extra,'outage');
 checks.boundary=applied;
 let winner=null,now=time(),refreshes=0;
 st.nodes=slice(nodes,0,3);
 let observed_state={boot:trim(fs.readfile('/proc/sys/kernel/random/boot_id')),at:now-60,cursor:0,
     records:{[slow]:{ok:true,delay:1400,at:now},[fast]:{ok:true,delay:100,at:now}}};
 let settings={latency_enabled:'1'}, best=false;
 ctx={get:(c,s,k)=>settings[k]};observed_state.endpoint=health_endpoint();policy_config=()=>({best_latency:best});
 load=(p,d)=>p==TMP+'/health-v2.json'?observed_state:p==TMP+'/reserve-fetch.json'?{at:now-901,selected_id:active}:d;
 save=()=>{};record_uptime=()=>{};record_history=()=>{};fetch=()=>{refreshes++;};
 observed=(s,node)=>({ok:true,high:node.id==active,delay:node.id==active?1500:1400});
 delay_probe=(s,node)=>({ok:true,delay:node.id==active?1500:(node.id==slow?1400:100)});
 strict_probe=()=>true;activate_verified=(s,id,n,reason)=>{winner=reason+'-'+n.name;};
 timed_selection=()=>({allowed:!best});execution_deadline=monotime()+15;
 check_active();checks.winner=winner;
 // Rechecking a deceptively fast cached result must let the next tick
 // examine another qualifying candidate if the first is now too slow.
 observed_state.records[slow].delay=50;
 observed_state.at=now-60;observed_state.mono=monotime()-60;winner=null;check_active();
 observed_state.at=now-60;observed_state.mono=monotime()-60;check_active();checks.recheck_winner=winner;
 // Without a challenger the weekly aggregate must still survive until the next health tick.
 let last_week=null;
 save=(path,value)=>{if(path==TMP+'/health-v2.json') last_week=value.weekly?.at;};
 policy_config=()=>({best_latency:best,stability_enabled:true});
 observed_state.records={};
 observed_state.at=now-60;observed_state.mono=monotime()-60;check_active();
 checks.cached=last_week!=null;
 best=true;winner=null;meta.preferred_id=fast;meta.reason='outage';
 observed_state.at=now-60;observed_state.mono=monotime()-60;observed_state.preferred_at=now;
 check_active();checks.refresh=refreshes;
 print(sprintf('%J',checks));
 """)
 check('seed_rejects_129_profiles_without_saving',result.get('seed')=='subscription_server_limit' and result['seed_writes']==0)
 check('reject_129_profiles_before_native_stage',result.get('guard')=='subscription_server_limit')
 check('recovery_never_appends_129th_profile',result['overflow']==0 and result['boundary']==128)
 check('first_slow_reserve_does_not_hide_eligible_fast_reserve',result['winner']=='latency-node3')
 check('fresh_recheck_rejection_allows_next_eligible_reserve',result['recheck_winner']=='latency-node3')
 check('high_latency_without_candidate_saves_weekly_cache',result['cached'])
 check('reserve_refresh_runs_outside_selection_window',result['refresh']==1)

def speed_selection_contracts():
 result=driver("""
 let a={id:'a',outbound:{server_port:1}}, b={id:'b',outbound:{server_port:2}}, c={id:'c',outbound:{server_port:3}};
 let nodes=[a,b,c], clock=10000, now=time(), choice=null, progress={}, probes=[], issue=null;
 let contents=fs.readfile(SETTINGS), options={enabled:'1',auto_speed_enabled:'1'};
 ctx={get:(pkg,section,key)=>options[key]};
 committed_settings=()=>ctx;best_latency_enabled=()=>true;
 monotime=()=>clock;speed_probe_ready=()=>true;
 load=(path,fallback)=>path==TMP+'/auto-speed.json'?progress:fallback;
 save=(path,value)=>{progress=value;};
 auto_speed_issue=reason=>{issue=reason;};
 strict_measure=node=>({ok:true,delay:200});
 measure_speed=node=>{push(probes,node.id);return {mbps:node==a?5:30};};
 activate_verified=(st,active,node)=>{choice=node.id;};
 function test(node, mbps) {
     let profile=canonical(node.outbound);
     return {at:now-80,mbps,speed_context:speed_context(),profile_signature:profile,
         latency_at:now-75,latency:200,latency_endpoint:health_endpoint(),latency_basis:'isolated',
         latency_profile_signature:profile,latency_dns:bootstrap_context()};
 }
 let tests={a:test(a,5),b:test(b,100),c:test(c,30)};
 tests.b.speed_history=[[now-300,3],[now-180,4]];
 latency_tests=()=>tests;
 function compare() {compare_auto_speed({nodes},a,nodes,{},contents);}
 compare();
 let first={choice,issue,probes:join('',probes)};
 compare();
 let cooldown=length(probes);
 // New ranking, same profiles. Recheck the winner even when the hints expire.
 tests={};clock+=1801;compare();
 let confirmed={choice,probes:join('',probes)};
 tests.c=test(c,90);clock+=1801;compare();
 let after_rotation=join('',probes);
 // A changed profile cannot reuse the first win on the same ID.
 choice=null;nodes=[a,b];b.outbound.server_port=4;clock+=1801;compare();
 let changed={choice,issue};
 nodes=[a,b,c];
 let ignored=[];
 for (let invalid in [{at:now-1801},{latency_at:now-901},{profile_signature:'old'},
                      {latency_dns:'old'},{speed_context:'old'},{error:'transfer_timeout'}]) {
     progress={};tests={c:{...test(c,90),...invalid}};probes=[];clock+=1801;compare();
     push(ignored,join('',probes));
 }
 // A second fast automatic sample must not mask repeated slow transfers.
 let results=[];
 for (let manual in [
     {speed_history:[[now-240,1],[now-160,2]]},
     {speed_history:[[now-240,1],[now-160,28]]},
     {speed_history:[[now-1900,1],[now-160,2]]},
     {speed_history:[[now-240,1],[now-160,2]],profile_signature:'previous'},
     {speed_history:[[now-240,1],[now-160,2]],speed_context:'different'},
     {speed_history:[[now-400,1],[now-320,2],[now-240,27],[now-160,26]]},
     {speed_history:[[now-200,1]],mbps:2}
 ]) {
     progress={};tests={};probes=[];choice=null;clock+=1801;compare();
     tests.b={...test(b,30),...manual};clock+=1801;compare();
     push(results,{choice,issue,probes:join('',probes),pending:!!progress.pending});
 }
 print(sprintf('%J',{first,cooldown,confirmed,after_rotation,changed,ignored,results}));
 """)
 check('manual_median_guides_first_pair_without_immediate_switch',
       result['first']==dict(choice=None,issue='comparison_pending',probes='ac'))
 check('next_budget_confirms_the_same_candidate_without_cached_hints',
       result['cooldown']==2 and result['confirmed']==dict(choice='c',probes='acac'))
 check('manual_leader_cannot_starve_round_robin',result['after_rotation']=='acacab')
 check('changed_profile_requires_new_pair',result['changed']==dict(choice=None,issue='comparison_pending'))
 check('stale_failed_or_unrelated_manual_samples_cannot_prioritize',result['ignored']==['ab']*6)
 for n, comparison in enumerate(result['results']):
  veto=n in (0,6)
  check('repeat_slow_transfers_guard_'+str(n),comparison==dict(
      choice=None if veto else 'b',issue='candidate_unstable' if veto else None,probes='abab',pending=False))

def recovered_main(port,selected,start_exit):
 # Only the accepted active profile comes back after the first failed sweep.
 before=l.fingerprint();pid=l.pid()
 start_exit([14509]);prime(selected)
 l.task('health')
 path='/tmp/podkop-tools/recovery-v2.json'
 progress=read(path)
 check('all_offline_retains_active_for_retry',progress['stage']=='reserves' and l.public()['selected_id']==selected)
 prior_samples=l.task('statistics',selected,'24h')['totals']['attempts']
 start_exit([port])
 progress['attempt_mono']-=61
 l.write(path,json.dumps(progress))
 l.task('health')
 status=l.public()
 check('resumed_recovery_counts_restored_main',l.task('statistics',selected,'24h')['totals']['attempts']==prior_samples+1)
 check('resumed_recovery_detects_restored_main',status['state']=='control_recovered' and not status.get('recovery') and
       status['control']['ok'] and status['control']['failures']==0 and status['selected_id']==selected and
       l.pid()==pid and l.fingerprint()==before)
 start_exit([14501,14502,14503])

def continuing_scan():
 result=driver("""
 let clock=monotime(),events=[],st=state_seed(),selected=actual_selection(st),node=filter(st.nodes,n=>n.id==selected)[0];
 monotime=()=>clock;
 strict_probe=function(candidate,seconds){
     let active=candidate.id==selected;
     push(events,active?'active':'reserve');
     clock+=active?5:14;
     return false;
 };
 fetch=function(){push(events,'fetch');die('subscription_unavailable_or_invalid');};
 save(TMP+'/recovery-v2.json',{selected_id:selected,signature:hash(canonical(node.outbound)),stage:'reserves',cursor:0,seen:{},fetch_at:time()-301});
 recover_active(st,selected);
 let progress=load(TMP+'/recovery-v2.json');
 fs.unlink(TMP+'/recovery-v2.json');
 print(sprintf('%J',{events,cursor:progress.cursor,seen:length(keys(progress.seen))}));
 """)
 check('continuing_scan_checks_active_and_reserve_before_due_fetch',
       result['events']==['active','reserve','fetch'] and result['cursor']==1 and result['seen']==1)
def fast_recovery(state, start_exit, endpoint, main):
 # Use wall time and the same two task invocations as cron. Also make a
 # separate HTTPS request through the real mixed listener before and after.
 check('stale_fast_tick_disabled',l.task('health','fast').get('disabled'))
 l.uci('podkop_tools.main.fast_recovery',1)
 samples=[]
 state['mode']='hang'
 try:
  for run in range(3):
   l.task('select',main)
   before=l.fingerprint();pid=l.pid()
   assert l.main_connected(endpoint)
   state['on_sub']=lambda:None
   began=time.monotonic()
   start_exit([14501,14503])
   assert not l.main_connected(endpoint), 'the active route must actually fail'
   for offset,args in [(10,['fast']),(25,[]),(40,['fast'])]:
    time.sleep(max(0,began+offset-time.monotonic()))
    assert l.task('health',*args)['ok']
    if offset<40:
     assert l.public()['selected_id']==main and 'on_sub' in state
   assert l.main_connected(endpoint)
   elapsed=time.monotonic()-began
   print('FAST recovery seconds',round(elapsed,3),flush=True)
   samples.append(round(elapsed,3))
   view=l.public();outage=l.task('history')['outages'][0]
   check('saved_reserve_without_fetch_'+str(run),30<=elapsed<=60 and 'on_sub' in state and
         view['selected_id']!=main and view['preferred_id']==main and l.pid()==pid and l.fingerprint()==before)
   check('outage_identifies_failed_route_'+str(run),outage['id']==main and outage['reason']=='vpn' and
         outage['direct'] and not outage['vpn'] and outage['switched'] and outage['ended_at']>=outage['at'] and
         outage['at']-outage['first_failed']>=28 and outage['dns'] is None)
   check('recent_failure_blocks_return_'+str(run),
         next(n for n in view['nodes'] if n['id']==main)['quarantine_until']==outage['at']+3600)
   start_exit([14501,14502,14503])
  # Let the usual failback conditions pass while the failed server is back.
  driver("""
  let st=state_seed(),m=selection_journal(),id=m.preferred_id,now=time(),n=filter(st.nodes,n=>n.id==id)[0];
  m.last_switch=now-901;m.transitions=[];save(BASE+'/selection.json',m);
  save(TMP+'/health-v2.json',{endpoint:health_endpoint(),boot:trim(fs.readfile('/proc/sys/kernel/random/boot_id')),
      at:now-60,preferred_at:now-60,cursor:0,records:{[id]:{key:hash(canonical(n.outbound)),ok:true,
      at:now-60,successes:4,success_since:now-900}}});
  print('{}');
  """)
  l.task('health')
  check('recently_failed_preferred_cannot_bypass_quarantine',l.public()['selected_id']!=main)
  l.task('select',main)
  check('manual_return_remains_available',l.public()['selected_id']==main)
 finally:
  state.pop('on_sub',None);state['mode']='valid'
  l.uci('podkop_tools.main.fast_recovery',0)
 return samples

def custom(state,start_exit,endpoint):
 nodes=l.public()['nodes'];main=nodes[1]['id'];other=nodes[0]['id']
 check('local_probe_error_is_unknown',driver("get_through=function(out,url,path,seconds,cap){die('probe_start_failed');};print(sprintf('%J',{ok:strict_probe({outbound:{type:'direct'}},5)}));")['ok'] is None)
 result=driver("let probes=0;strict_probe=function(node,seconds){probes++;return false;};fetch=function(){die('subscription_unavailable_or_invalid');};let st=state_seed(),selected=actual_selection(st);recover_active(st,selected);let first=probes;recover_active(st,selected);fs.unlink(TMP+'/recovery-v2.json');print(sprintf('%J',{first,probes}));")
 check('emergency_attempts_rate_limited_not_server_choices',result['first']>0 and result['first']==result['probes'])
 continuing_scan()
 routing_contracts()
 speed_selection_contracts()
 l.task('select',main)
 recovered_main(14502,main,start_exit)
 rapid=fast_recovery(state,start_exit,endpoint,main)
 l.task('select',main);before=l.fingerprint();pid=l.pid();t=time.monotonic();l.task('health')
 check('ordinary_two_probes_no_reload',l.fingerprint()==before and l.pid()==pid and time.monotonic()-t<15)
 check('ordinary_records_two_samples',sum(len(read('/tmp/podkop-tools/history/'+f)) for f in l.dex('ls','/tmp/podkop-tools/history').stdout.split() if f.endswith('.json'))>=2)
 # A repeat with saved monotonic state must keep evidence, even when probes are skipped.
 previous_health=read('/tmp/podkop-tools/health-v2.json');l.task('health')
 check('repeated_health_keeps_monotonic_state',read('/tmp/podkop-tools/health-v2.json')==previous_health and l.pid()==pid)
 # Two API delay requests hang in the controlled HTTPS endpoint until their deadlines.
 l.uci('podkop_tools.main.health_url',endpoint+'/hang');l.dex('rm','-f','/tmp/podkop-tools/health-v2.json')
 t=time.monotonic();out=l.task('health',check=False);elapsed=time.monotonic()-t
 hung_elapsed=elapsed
 check('two_hung_probes_total_under15',elapsed<=15.5 and l.pid()==pid and l.public()['selected_id']==main)
 check('single_failed_tick_not_outage',not l.public().get('recovery',{}).get('stage'))
 l.uci('podkop_tools.main.health_url',endpoint+'/health')
 # The unavailable subscription must not consume the entire pass or prevent reserve use.
 state['mode']='hang';start_exit((14501,14503));prime(main)
 assert l.task('hold',main,'12')['hold']['id']==main
 t=time.monotonic();l.task('health');elapsed=time.monotonic()-t
 check('unavailable_subscription_reaches_saved_reserve',l.public()['selected_id']!=main and elapsed<46 and l.pid()==pid)
 journal=l.task('history')
 check('outage_clears_hold_and_records_transition',not l.public().get('hold') and journal['switches'][0]['from']==main and journal['switches'][0]['to']==l.public()['selected_id'])
 check('failover_preserves_preferred',l.public()['preferred_id']==main)
 # External Podkop selection is adopted; restore must not put the old choice back.
 selected=l.public()['selected_id'];target=next(n for n in nodes if n['id']!=selected)
 external_switch="api('/proxies/main-out','PUT',{name:'main-"+str(nodes.index(target)+1)+"-out'});print('{}');"
 l.task('hold',selected,'12')
 driver(external_switch)
 l.task('select',selected)
 switches=l.task('history')['switches']
 check('manual_return_after_external_choice_clears_old_hold',not l.public().get('hold') and
       [(s['from'],s['to'],s['reason']) for s in switches[:2]]==
       [(target['id'],selected,'selected'),(selected,target['id'],'external')])
 driver(external_switch)
 l.task('hold',target['id'],'1')
 l.task('restore');check('boot_adopts_unobserved_external_choice',l.public()['preferred_id']==target['id'] and l.public()['selected_id']==target['id'])
 check('adopting_external_choice_preserves_new_hold',l.public()['hold']['id']==target['id'])
 l.task('hold',target['id'],'0')
 # Own unacknowledged intent must never turn a reserve into preferred.
 driver("let m=load(BASE+'/selection.json');m.preferred_id="+json.dumps(main)+";m.selected_id="+json.dumps(main)+";m.intent={from:m.selected_id,to:"+json.dumps(target['id'])+",reason:'outage'};save(BASE+'/selection.json',m);print('{}');")
 l.task('restore');check('boot_completes_own_intent_without_new_preference',l.public()['preferred_id']==main)
 # Even after three recent non-emergency transitions, hard failure may use another reserve.
 state['mode']='valid';start_exit((14501,14503));l.task('select',main)
 l.uci('podkop_tools.main.stability_enabled',1)
 l.uci('podkop_tools.main.quarantine_enabled',1)
 driver("""
 let state=state_seed(), active=actual_selection(state), now=time();
 for(let node in state.nodes) if(node.id!=active)
     for(let age in [180,120,60]) record_quarantine(state,node.id,now-age,false);
 print('{}');
 """)
 blocked={n['id'] for n in l.public()['nodes'] if (n.get('quarantine_until') or 0)>time.time()}
 check('all_reserves_under_quarantine',blocked=={n['id'] for n in nodes if n['id']!=main})
 driver("let m=load(BASE+'/selection.json');m.transitions=[time()-3,time()-2,time()-1];m.last_switch=time();save(BASE+'/selection.json',m);print('{}');")
 prime(main);l.task('health');check('emergency_not_blocked_by_nonemergency_limit',l.public()['selected_id']!=main and l.public()['preferred_id']==main)
 check('emergency_can_use_quarantined_reserve',l.public()['selected_id'] in blocked)
 l.uci('podkop_tools.main.quarantine_enabled',0)
 l.uci('podkop_tools.main.stability_enabled',0)
 # Provider rotates the preferred/current ID: update same ID before reserve.
 start_exit((14501,14503,14504));l.task('select',main)
 next(p for p in state['profiles'] if p['remarks']=='Латвия')['outbounds'][0]['settings']['vnext'][0]['port']=14504
 prime(main);l.task('health');accepted=read('/etc/podkop-tools/state.json')
 check('fresh_subscription_updates_same_ID_first',l.public()['selected_id']==main and next(n for n in accepted['nodes'] if n['id']==main)['outbound']['server_port']==14504)
 # Updated preferred profile while on reserve: sparse recovery samples survive 5m gaps.
 driver("let st=state_seed();select_node(st,"+json.dumps(other)+",'outage');print('{}');")
 next(p for p in state['profiles'] if p['remarks']=='Латвия')['outbounds'][0]['settings']['vnext'][0]['port']=14505
 start_exit((14501,14503,14505));l.task('fetch')
 driver("let now=time(),p=load(BASE+'/pending.json'),n=filter(p.nodes,n=>n.id=="+json.dumps(main)+")[0],id=n.id,key=hash(canonical(n.outbound)),m=load(BASE+'/selection.json');m.last_switch=now-601;m.transitions=[];save(BASE+'/selection.json',m);save(TMP+'/health-v2.json',{endpoint:health_endpoint(),boot:trim(fs.readfile('/proc/sys/kernel/random/boot_id')),at:now-60,preferred_at:now-301,cursor:0,records:{[id]:{key,at:now-300,ok:true,successes:2,success_since:now-601,failures:0}}});print('{}');")
 # Failback after an outage is independent of scheduled improvements.
 l.task('best-latency-set','1')
 l.uci('podkop_tools.main.auto_select_hour',(int(l.dex('date','+%H').stdout)+12)%24)
 l.task('health')
 # The seeded profile-only key predates resolver tracking. Two old
 # successes must not validate the replacement via a new resolver.
 for count in (1,2):
  path='/tmp/podkop-tools/health-v2.json'
  health=read(path)
  sample=health['records'][main]
  check('rotated_preferred_requires_new_success_'+str(count),
        sample['ok'] and sample['successes']==count and l.public()['selected_id']==other)
  # Age actual observations in tmpfs. The third real probe must restore
  # the preferred server even outside the automatic selection window.
  for field in ('at','mono','preferred_at'):health[field]-=300
  sample['at']-=300
  sample['success_since']-=300
  l.write(path,json.dumps(health))
  l.task('health')
 l.task('best-latency-set','0')
 l.uci('podkop_tools.main.auto_select_hour','anytime')
 check('rotated_preferred_recovers_after_stable_samples',l.public()['selected_id']==main and l.public()['preferred_id']==main and l.public()['last_switch_reason']=='failback')
 # Real generation must preserve DNS and DIRECT precedence, not just UCI text.
 l.dex('uci','set','podkop.steam_direct=section');l.dex('uci','set','podkop.steam_direct.connection_type=exclusion')
 l.dex('uci','set','podkop.steam_direct.user_domain_list_type=dynamic');l.dex('uci','add_list','podkop.steam_direct.user_domains=steam.test')
 l.dex('uci','add_list','podkop.main.user_domains=steam.test');l.dex('uci','add_list','podkop.main.user_domains=discord.test');l.dex('uci','commit','podkop')
 l.dex('/etc/init.d/podkop','reload');l.task('fetch')
 runtime=read('/etc/sing-box/config.json');rules=runtime['route']['rules']
 direct=next(i for i,r in enumerate(rules) if r.get('outbound')=='direct-out')
 proxy=next(i for i,r in enumerate(rules) if r.get('outbound')=='main-out' and 'rule_set' in r)
 check('exclusion_DIRECT_precedes_proxy',direct<proxy and 'steam_direct-user-domains-ruleset' in str(rules[direct]))
 dns=runtime['dns'];check('exclusion_DNS_generated',any('steam_direct-user-domains-ruleset' in str(r) for r in dns['rules']))
 check('proxy_domain_semantics_preserved','discord.test' in l.dex('cat','/tmp/sing-box/rulesets/main-user-domains-ruleset.json').stdout)
 # A second provider update exercises staging/apply and native rollback with exclusions.
 next(p for p in state['profiles'] if p['remarks']=='Швеция')['outbounds'][0]['settings']['vnext'][0]['port']=14503
 l.task('fetch');l.task('apply')
 restored=read('/etc/podkop-tools/rollback/state.json')['selected_id']
 position,external=next((i,n['id']) for i,n in enumerate(l.public()['nodes'],1) if n['id']!=restored)
 driver("api('/proxies/main-out','PUT',{name:'main-"+str(position)+"-out'});print('{}');")
 l.task('rollback')
 event=l.task('history')['switches'][0]
 check('rollback_logs_live_selection',event['reason']=='rolled_back' and event['from']==external and event['to']==restored)
 rules=read('/etc/sing-box/config.json')['route']['rules'];check('apply_rollback_preserve_effective_exclusion',any(r.get('outbound')=='direct-out' and 'steam_direct' in str(r) for r in rules))
 # Back-to-back restores do not reload or change the adopted choice.
 before=l.fingerprint();pid=l.pid();l.task('restore');l.task('restore');check('boot_restore_never_reloads_healthy_runtime',before==l.fingerprint() and pid==l.pid())
 (l.LAB/'v020-results.json').write_text(json.dumps({'passed':passed,'hung_probe_seconds':hung_elapsed,
     'unavailable_subscription_recovery_seconds':elapsed,'fast_recovery_seconds':rapid},indent=2)+'\n')

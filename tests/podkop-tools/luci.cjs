// SPDX-License-Identifier: GPL-2.0-only
// Copyright (C) 2026 LuCI Subscription Toolkit contributors
// Executes the shipped LuCI views with their actual rpc declarations and DOM calls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../htdocs/luci-static/resources/view/podkop-tools');
function E(tag, attrs={}, children=[]) {
  const node={tag,attrs,textNodes:Array.isArray(children),children:Array.isArray(children)?children:[children],disabled:!!attrs.disabled,
    setAttribute(k,v){this.attrs[k]=String(v);}};
  if(tag==='dialog')Object.assign(node,{showModal(){this.open=true;},close(){this.open=false;attrs.close();}});
  return node;
}
function walk(n) { return !n || typeof n !== 'object' ? [] : [n,...n.children.flatMap(walk)]; }
function text(n) { return n == null ? '' : typeof n !== 'object' ? String(n) : n.children.map(text).join(' '); }
function button(n,label) { return walk(n).find(n=>n.tag==='button' && text(n)===label); }
function openInfo(card) {
  const heading=walk(card).find(n=>['h4','h5','strong'].includes(n.tag));
  const trigger=walk(heading).find(n=>n.tag==='button');
  assert.equal(trigger?.attrs['aria-haspopup'],'dialog','the server name opens the dialog');
  const panel=card.attrs.click({detail:0,target:{matches:selector=>selector==='.'+trigger.attrs.class},
    currentTarget:{dataset:{server:card.attrs['data-server']}}});
  assert.ok(panel.open && panel.tag==='dialog');
  return panel;
}
function env(write=true,localStorage) {
  const requests=[], polls=[], modal={}, options=[];const hooks={};
  let clock=1000000;
  const state={policy:{best_latency_enabled:false},speed_bytes:4194304,speed_next_at:0,count:2,busy:false,pending:true,pending_version:'c'.repeat(64),pending_confirmable:true,pending_verified_at:1000,pending_count:3,nodes:[{id:'a'.repeat(64),name:'Швеция',selected:true,test:{speed_next_at:0,mbps:4.5,bytes:1048576,seconds:2,at:1,latency:45}},
     {id:'b'.repeat(64),name:'<img src=x onerror=alert(1)>',test:{speed_next_at:0,error:'speed_failed',at:1,service:{ok:false,error:'service_content_mismatch',at:2}}}]};
  const rpc={declare:spec=>async (...args)=>{const request={method:spec.method,args};if(spec.nobatch)request.nobatch=true;requests.push(request);if(hooks.time)hooks.time(spec.method,clock);if(hooks.request)hooks.request(spec.method,args);
    if(['latency','service','speed'].includes(spec.method)) {state.measurement={sequence:(state.measurement?.sequence||0)+1,id:args[0],kind:spec.method,ok:args[0]!==state.failId||!!state.failKind&&spec.method!==state.failKind,error:'router_busy'};if(spec.method==='speed'){state.speed_next_at=clock/1000+60;state.nodes.find(n=>n.id===args[0]).test.speed_next_at=state.speed_next_at;}}
    if(spec.method==='batch') { const [ids,kinds,cap,token]=args; state.batch={token,state:'finished',done:ids.length,total:ids.length,errors:state.failId?{[state.failId]:{latency:'router_busy'}}:{}}; }
    if(spec.method==='fetch'&&hooks.fetch)return hooks.fetch(...args);
    if(spec.method==='statistics'&&hooks.stats)return hooks.stats(...args);
    if(spec.method==='import_report')return hooks.report(...args);
    if(spec.method==='site_check')return hooks.site(...args);
    if(spec.method==='site_via')return hooks.via(...args);
    if(spec.method==='history')return hooks.history?.() ?? {ok:true,preview_version:state.pending_version,
      preview:{added:['Новый узел'],removed:['Старый узел'],changed:[]}};
    if(spec.method==='progress'&&hooks.progress)return hooks.progress(...args);
    if(spec.method==='status'&&hooks.status)return hooks.status(...args);
    if(spec.method==='uptime'&&hooks.uptime)return hooks.uptime(...args);
    if(spec.method==='source_get')return hooks.sourceResult ?? {url:hooks.sourceUrl};
    if(spec.method==='best_latency_set') {
      if(hooks.saveError) return {ok:false,error:'state_write_failed'};
      state.policy.best_latency_enabled=args[0];
      return {ok:true,best_latency_enabled:args[0]};
    }
    return spec.method==='status'?state:{ok:true,queued:true};}};
  const form={NamedSection:0,Flag:1,Value:2,ListValue:3,DynamicList:4,TextValue:5,
    Map:class {section(){return {option(type,name){const o={name,type,values:[],value(k,v){this.values.push([k,v]);},load(){return hooks.uci?.[name];},depends(){}};options.push(o);return o;}};} render(){return E('form');}}};
  const args={E,localStorage,view:{extend:x=>x},dom:{content:(n,c)=>{n.children=Array.isArray(c)?c:[c];if(hooks.content)hooks.content(n);}},rpc,poll:{add:f=>polls.push(f)},
    ui:{showModal:(title,children)=>{modal.tree=E('div',{},children);},hideModal:()=>{modal.tree=null;},addNotification(_,node){modal.notification=text(node);}},
    setTimeout:(resolve,ms)=>{clock+=ms;resolve();},Date:class extends Date {static now(){return clock;}},L:{hasViewPermission:()=>write},
    document:{addEventListener(){},createElementNS(ns,tag){return Object.assign(E(tag),{
      setAttribute(k,v){this.attrs[k]=v;}, appendChild(el){this.children.push(el);}
    });}},form};
  function load(name){return new Function(...Object.keys(args),fs.readFileSync(path.join(root,name+'.js'),'utf8'))(...Object.values(args));}
  return {requests,polls,modal,options,state,load,hooks};
}
async function decisionHistory(){
  const h=env(false),view=h.load('dashboard'),[current,prior]=h.state.nodes;
  const removed='f'.repeat(64),at=1700000000;
  prior.name='Резерв';
  h.state.decisions=[];
  const tree=view.render(await view.load());
  const show=async()=>{
    await button(tree,'Почему выбран?').attrs.click();
    return text(h.modal.tree);
  };
  assert.match(await show(),/За 7 дней решений пока нет/);
  h.state.decisions=[
    {at,active_id:prior.id,winner_id:current.id,reason:'switched',switched:true,assessment:'improved',before_ms:170,after_ms:93},
    {at:at-86400,active_id:removed,winner_id:prior.id,reason:'margin',switched:false},
    {at:at-172800,active_id:prior.id,winner_id:removed,reason:'switched',switched:true,assessment:'return_failed',before_ms:0,after_ms:null}
  ];
  await h.polls[0]();
  assert.doesNotMatch(text(tree),/Решения за 7 дней/);
  const report=await show();
  assert.match(report,/Решения за 7 дней.*Резерв → Швеция.*улучшил.*170 мс.*93 мс/i);
  assert.match(report,/Сервер вне списка.*кандидат.*Резерв.*меньше порога.*Резерв → Сервер вне списка.*вернуться не удалось.*0 мс/i);
  assert.ok(!report.includes(removed)&&!report.includes('null'));
  assert.equal(walk(h.modal.tree).filter(el=>el.tag==='details').length,1);
  assert.equal(h.requests.filter(r=>r.method==='statistics').length,2);
  h.state.last_switch_reason='verified_return';
  await h.polls[0]();
  assert.match(text(tree),/Возврат после перепроверки/);
}
async function repeatFinalists(){
  const h=env(),view=h.load('dashboard'),[a,b]=h.state.nodes;
  b.name='Второй';
  h.state.last_apply=100;
  h.state.recommendation={id:b.id,runner_up_id:a.id,at:990,total:2,compared:2,delay:1,mbps:480,
    runner_up:{delay:2,mbps:250},samples:4,active_id:a.id,active:{delay:2,mbps:250}};
  const tree=view.render(await view.load());
  const compare=async()=>{
    view.redraw(h.state);
    await button(tree,'Сравнить результаты').attrs.click();
    return button(h.modal.tree,'Повторить топ-2');
  };
  const jobs=()=>h.requests.filter(r=>r.method==='batch').map(r=>r.args.slice(0,3));
  const results=()=>walk(tree).find(el=>el.attrs['aria-label']==='Повтор двух лидеров');
  assert.ok(await compare(),'a full recommendation offers a repeat');
  h.state.busy=true;
  assert.equal((await compare()).disabled,true);
  h.state.busy=false;
  h.state.recommendation.runner_up_id=b.id;
  assert.equal(await compare(),undefined);
  h.state.recommendation.runner_up_id=a.id;
  view.tests={latency:true,speed:true,service:true};
  view.picks.add(b.id);
  view.scope='chosen';
  h.state.speed_bytes=0;
  assert.equal((await compare()).disabled,true);
  h.state.speed_bytes=4194304;
  const trigger=await compare();
  assert.match(text(h.modal.tree),/8 МиБ/);
  h.hooks.status=()=>({...h.state,nodes:[b]});
  await trigger.attrs.click();
  assert.deepEqual(jobs(),[],'a missing finalist must never fall back to another server');
  h.hooks.status=()=>({...h.state,speed_bytes:8388608});
  await (await compare()).attrs.click();
  assert.deepEqual(jobs(),[],'the granted budget cannot increase');
  h.hooks.status=()=>({...h.state,busy:true});
  await (await compare()).attrs.click();
  assert.deepEqual(jobs(),[]);
  h.hooks.status=()=>({...h.state,recommendation:null});
  await (await compare()).attrs.click();
  assert.deepEqual(jobs(),[],'the report expired before dispatch');
  h.hooks.status=()=>({...h.state,nodes:[a,{...b,test:{speed_next_at:1020}}]});
  await (await compare()).attrs.click();
  assert.deepEqual(jobs(),[],'one cooling finalist pauses a two-server speed comparison');
  assert.match(text(tree),/подождите 20 с/i);
  h.hooks.status=token=>{
    if(token)Object.assign(h.state.batch,{pair:{
      [a.id]:{delay:60,mbps:100,service_ok:true},[b.id]:{delay:80,mbps:50,service_ok:true,short_sample:true}}});
    return h.state;
  };
  await (await compare()).attrs.click();
  assert.deepEqual(jobs(),[[[b.id,a.id],['latency','service','speed'],4194304]]);
  assert.match(text(results()),/Второй.*Швеция.*80 мс.*60 мс.*Доступен.*≈ 50 Мбит.*100 Мбит.*247,8 мс.*143,9 мс/);
  assert.doesNotMatch(text(results()),/480 Мбит|4,5 Мбит/);
  assert.equal(view.scope,'chosen');assert.deepEqual([...view.picks],[b.id]);
  view.tests={speed:true};
  h.hooks.status=token=>{
    if(token)Object.assign(h.state.batch,{pair:{[b.id]:{mbps:80}},skipped:1,errors:{[a.id]:{speed:'speed_cooldown'}}});
    return h.state;
  };
  await (await compare()).attrs.click();
  assert.deepEqual(jobs()[1],[[b.id,a.id],['speed'],4194304]);
  assert.match(text(results()),/80 Мбит.*пауза в минуту/);
  assert.doesNotMatch(text(results()),/1 МиБ| мс|4,5 Мбит|Telegram Web/);
  h.state.last_apply++;
  await h.polls[0]();
  assert.equal(results(),undefined,'a receipt cannot describe a replacement profile');
  assert.ok(!h.requests.some(r=>r.method==='select'));
}
async function serverDialog(){
  const h=env(),view=h.load('dashboard'),[a,b]=h.state.nodes;
  a.test={latency_stale:true,speed_stale:true};
  const root=view.render(await view.load());
  const panel=openInfo(walk(root).find(n=>n.attrs['data-server']===a.id));
  assert.match(text(panel),/Задержка Нет замера.*Скорость Нет замера/);
  assert.doesNotMatch(text(panel),/Устарела/);
  const run=kind=>walk(panel).find(n=>n.attrs['data-measure']===kind).attrs.click();
  const control=name=>walk(panel).find(n=>n.attrs['aria-label']===name);
  assert.ok(control('Переименовать сервер'),'edit next to server name');
  assert.equal(walk(panel).filter(n=>n.tag==='details').length,0);
  control('Переименовать сервер').attrs.click();
  const input=walk(panel).find(n=>n.attrs.id==='stk-server-alias');
  input.value='Черновик';
  h.hooks.status=()=>({...h.state,last_apply:2});
  await run('latency');
  assert.equal(input.value,'Черновик');
  control('Отменить переименование').attrs.click();
  assert.ok(!view.marks.get(a.id)?.alias);
  assert.equal(h.requests.filter(r=>r.method==='batch').length,0,'changed profile must be reviewed before dispatch');
  h.hooks.status=()=>({...h.state,last_apply:2,service_name:'Почта'});
  await run('service');
  assert.equal(h.requests.filter(r=>r.method==='batch').length,0,'changed service must be reviewed before dispatch');
  assert.match(text(panel),/Почта/);
  h.hooks.status=()=>({...h.state,last_apply:2,nodes:[b]});
  await run('speed');
  assert.equal(panel.open,false,'close when the server has disappeared');
  assert.equal(h.requests.filter(r=>r.method==='batch').length,0,'removed server cannot receive a measurement');
}
async function siteThroughServer(){
  const h=env(),view=h.load('dashboard'),[a,b]=h.state.nodes;
  const root=view.render(await view.load());
  const panel=()=>openInfo(walk(root).find(n=>n.attrs['data-server']===b.id));
  const choice=()=>walk(panel()).find(n=>n.attrs['aria-label']==='Сайт через этот сервер');
  const probe=()=>button(panel(),'Проверить сайт');
  const calls=()=>h.requests.filter(r=>r.method==='site_via');
  assert.ok(choice(),'a server offers an isolated site check');
  assert.match(text(panel()),/Через этот сервер без переключения/);
  assert.deepEqual(choice().children.map(n=>n.attrs.value),['youtube','telegram','x','chatgpt','google','instagram','discord']);
  choice().attrs.change({target:{value:'chatgpt'}});
  assert.equal(calls().length,0,'selecting a site should not probe it');
  let release;
  h.hooks.via=()=>new Promise(resolve=>{release=resolve;});
  const pending=probe().attrs.click();
  assert.equal(probe().disabled,true);
  assert.equal(button(root,'Запустить проверку').disabled,true);
  release({ok:true,site:'chatgpt',http_status:403,delay_ms:0});
  await pending;
  assert.deepEqual(calls(),[{method:'site_via',args:[b.id,'chatgpt'],nobatch:true}]);
  assert.match(text(panel()),/HTTP 403.*0 мс.*доступ не подтверждён/i);
  assert.doesNotMatch(text(panel()),/FakeIP|DNS/);
  assert.doesNotMatch(text(walk(root).find(n=>n.attrs['data-server']===a.id)),/403/);
  assert.ok(!walk(root).some(n=>n.attrs.id==='stk-site-report'),'the router probes remain separate');
  choice().attrs.change({target:{value:'x'}});
  assert.doesNotMatch(text(panel()),/403/);
  h.hooks.via=()=>({ok:true,site:'wrong',http_status:200});
  await probe().attrs.click();
  assert.doesNotMatch(text(panel()),/HTTP 200/);
  h.hooks.via=()=>({ok:false,error:'private_provider_error'});
  await probe().attrs.click();
  assert.doesNotMatch(text(panel()),/private_provider_error/);
  h.hooks.via=()=>({ok:true,site:'x',http_status:200,delay_ms:55});
  await probe().attrs.click();
  assert.match(text(panel()),/HTTP 200.*55 мс/);
  h.hooks.status=token=>({...h.state,last_apply:11,apply_result:{ok:true,token}});
  await view.operation('apply_prepared',h.state.pending_version);
  await h.polls[0]();
  assert.doesNotMatch(text(panel()),/HTTP 200/,'apply with unchanged ID must discard the previous site result');
  choice().attrs.change({target:{value:'x'}});
  await probe().attrs.click();
  assert.match(text(panel()),/HTTP 200.*55 мс/);
  h.hooks.status=()=>({...h.state,last_apply:2});
  await h.polls[0]();
  assert.doesNotMatch(text(panel()),/HTTP 200/);
  h.hooks.status=()=>({...h.state,last_apply:3});
  await probe().attrs.click();
  assert.doesNotMatch(text(panel()),/HTTP 200/,'a late result cannot describe a replacement profile');
  h.hooks.status=()=>{throw Error('offline');};
  await probe().attrs.click();
  assert.equal(choice().value,'x');
  assert.match(text(panel()),/Не удалось подтвердить профиль сервера/);
  assert.doesNotMatch(text(panel()),/HTTP 200/);
  assert.ok(!h.requests.some(r=>['select','site_check','batch'].includes(r.method)));
}
async function reportsAndDiagnostics(){
  await serverDialog();
  await decisionHistory();
  await repeatFinalists();
  await siteThroughServer();
  const reports=env(false),ro=reports.load('dashboard'), viewState=reports.state;
  const [first,second]=viewState.nodes;
  const revision='e'.repeat(64),at=1700000000;
  viewState.import_summary={at,revision,sources:[
    {format:'json',profiles:13,total:13,accepted:12,without_fragment:10,reasons:{unsupported_protocol:1}},
    {format:'base64',profiles:25,total:25,accepted:15,reasons:{vless_fm:6,unsupported_vless_encryption:3,vless_encryption_fm:1}}]};
  viewState.survey={at,reason:'unconfirmed',stale:true,active_id:first.id,winner_id:second.id,
    total:26,done:26,compared:21,active:{delay:200,mbps:50},winner:{delay:100,mbps:100},
    confirm_active:{delay:120,mbps:80},confirm_winner:{delay:180,mbps:70},improvement_ms:50,improvement_percent:20};
  viewState.recommendation={id:first.id,delay:0,mbps:null,at,active_id:first.id,active:{delay:0},runner_up_id:second.id,
    runner_up:{delay:50},total:2,compared:2,samples:1};
  const reportRoot=ro.render(await ro.load());
  assert.equal(button(openInfo(walk(reportRoot).find(n=>n.tag==='article')),'Проверить сайт'),undefined);
  assert.ok(!walk(reportRoot).some(n=>n.attrs['data-site'] || n.attrs.id==='stk-site-all'),'read-only users cannot probe sites');
  assert.ok(!reports.requests.some(r=>r.method==='import_report'),'details are loaded only on demand');
  button(reportRoot,'Подходит 27 из 38').attrs.click();
  assert.match(text(reports.modal.tree),/Подходит 15 из 25 · Пропущено 10/);
  assert.match(text(reports.modal.tree),/Без TCP-фрагментации Xray — 10/);
  reports.hooks.report=source=>({ok:true,source,revision:source===1?'old':revision,
    rejected:[{record:25,protocol:'vless',reason:'vless_encryption_fm'}]});
  const sections=walk(reports.modal.tree).filter(el=>el.tag==='details');
  await sections[0].attrs.toggle({target:{open:true}});
  assert.match(text(sections[0]),/Отчёт изменился/);
  await sections[1].attrs.toggle({target:{open:true}});
  assert.match(text(sections[1]),/Требуются FinalMask и шифрование VLESS.*№ 25/);
  assert.deepEqual(reports.requests.at(-1),{method:'import_report',args:[2],nobatch:true});
  assert.ok(!reports.requests.some(r=>r.method==='statistics'));
  reports.hooks.stats=id=>({id,period:'7d',rows:[
    {hour:0,attempts:5,successes:4,failures:1,switches:0},
    {hour:3600,attempts:5,successes:0,failures:5,switches:0}
  ]});
  await button(reportRoot,'Почему выбран?').attrs.click();
  assert.deepEqual(reports.requests.at(-1),{method:'statistics',args:[first.id,'7d']});
  assert.match(text(reports.modal.tree),/4 из 5.*80 %.*неполная/);
  assert.match(text(reports.modal.tree),/Архивный отчёт.*Повторный замер не подтвердил.*367,8 мс.*183,9 мс.*Перепроверка/);
  assert.doesNotMatch(text(reports.modal.tree),/Пропущено до перепроверки|короткий замер|≈/i);
  button(reportRoot,'Сравнить результаты').attrs.click();
  assert.match(text(reports.modal.tree),/Наименьшая задержка.*0 мс.*Второе место/);
  assert.equal(button(reports.modal.tree,'Повторить топ-2'),undefined,'read-only reports cannot launch probes');
  assert.doesNotMatch(text(reports.modal.tree),/Мбит|Замеров скорости|Короткий замер|≈/);
  const requestCount=reports.requests.length;
  Object.assign(viewState.recommendation,{total:17,samples:4,speed_samples:2,short_sample:true,
    mbps:120,service:true,runner_up:{delay:50,mbps:60},
    skipped:{excluded:1,unreachable:2,latency:3,service:4,speed:5}});
  ro.redraw(viewState);
  assert.doesNotMatch(text(reportRoot),/Исключены настройками|Короткий замер/);
  await button(reportRoot,'Сравнить результаты').attrs.click();
  const comparison=text(reports.modal.tree);
  assert.match(comparison,/Сравнили 2 из 17.*Активный лидер.*Замеров задержки 4.*Замеров скорости 2.*Второе место/);
  assert.match(comparison,/Исключены настройками — 1.*Не ответили на обе пробы — 2.*Нет замера задержки — 3/);
  assert.match(comparison,/Не прошли проверку сервиса — 4.*Нет замера скорости — 5/);
  assert.match(comparison,/Активный лидер.*≈ 120 Мбит.*Короткий замер.*0,5 с.*предварительн/);
  Object.assign(viewState.recommendation,{total:3,short_sample:false,speed_samples:1,
    skipped:{excluded:0,unreachable:0,latency:0,service:0,speed:1}});
  ro.redraw(viewState);
  await button(reportRoot,'Сравнить результаты').attrs.click();
  assert.match(text(reports.modal.tree),/Нет замера скорости — 1.*Замеров скорости 1/);
  assert.doesNotMatch(text(reports.modal.tree),/— 0|Короткий замер|≈|предварительн/);
  assert.equal(reports.requests.length,requestCount,'comparison uses the current status without extra requests');
  Object.assign(viewState.survey,{bypassed:2,raw_active:{delay:200,mbps:70},raw_winner:{delay:170,mbps:75}});
  for(const key of ['active','winner','raw_active','raw_winner','confirm_active','confirm_winner'])
    viewState.survey[key].short_sample=true;
  ro.redraw(viewState);
  await button(reportRoot,'Почему выбран?').attrs.click();
  const overnight=text(reports.modal.tree);
  assert.match(overnight,/Пропущено до перепроверки — 2.*выше в рейтинге.*пороги/);
  assert.equal(overnight.match(/≈ [\d,]+ Мбит/g)?.length,6);
  assert.equal(overnight.match(/0,5 с/g)?.length,1,'one explanation covers all short samples');
  assert.doesNotMatch(overnight,/Нет замера скорости|Замеров скорости/);
  viewState.survey.bypassed=0;
  Object.assign(viewState.survey,{stale:false,reason:'stability',quarantined:0,
    active_penalty_percent:0,winner_penalty_percent:12.5});
  ro.redraw(viewState);
  await button(reportRoot,'Почему выбран?').attrs.click();
  assert.match(text(reports.modal.tree),/поправк.*преимуществ.*В карантине 0/i);
  assert.doesNotMatch(text(reports.modal.tree),/Пропущено до перепроверки/);
  assert.match(text(reports.modal.tree),/на старте \+0 %.*у лидера \+12,5 %.*без поправки.*367,8 мс.*183,9 мс/i);
  button(reportRoot,'Сравнить результаты').attrs.click();
  assert.doesNotMatch(text(reports.modal.tree),/карантин|поправк/i,'manual ranking is independent of scheduled selection');
  Object.assign(viewState.survey,{reason:'quarantine',quarantined:2,active_penalty_percent:null,
    winner_penalty_percent:null,winner_id:null,winner:null,confirm_active:null,confirm_winner:null});
  ro.redraw(viewState);
  await button(reportRoot,'Почему выбран?').attrs.click();
  assert.match(text(reports.modal.tree),/Все остальные серверы в карантине.*В карантине 2/);
  assert.doesNotMatch(text(reports.modal.tree),/поправк/i);
  const current = env(), dashboard = current.load('dashboard'), currentState = current.state;
  const [active, prior] = currentState.nodes;
  currentState.preferred_id=active.id;
  currentState.last_switch_reason='best_latency';
  currentState.last_switch_at=980;
  currentState.survey={...viewState.survey, start:900,at:990,stale:false,reason:'switched',
    active_id:prior.id,winner_id:active.id,confirm_active:{delay:200,mbps:50},confirm_winner:{delay:100,mbps:100}};
  const tree=dashboard.render(await dashboard.load());
  const summary=()=>walk(tree).find(n=>n.attrs['aria-label']==='Сводка');
  assert.match(text(summary()), /Выбран автоматически.*На 50 % меньше времени на 1 МиБ/);
  assert.equal(button(walk(tree).find(n=>n.tag==='article'),'Переключиться'),undefined);
  for(const [field,mutate] of [['last_switch_at',998],['last_switch_reason','selected'],['last_switch_at',null],
      ['survey',{...currentState.survey,stale:true}],['survey',{...currentState.survey,reason:'unconfirmed'}]]){
    const original=currentState[field];
    currentState[field]=mutate;
    dashboard.redraw(currentState);
    assert.doesNotMatch(text(summary()),/меньше времени на 1 МиБ/);
    currentState[field]=original;
  }
  let finishStats;
  current.hooks.stats=()=>new Promise(resolve=>{finishStats=resolve;});
  const pendingStats=button(summary(),'Почему выбран?').attrs.click();
  prior.selected=true;active.selected=false;
  dashboard.redraw(currentState);
  finishStats(reports.hooks.stats(active.id));
  await pendingStats;
  assert.doesNotMatch(text(summary()),/80 %/,'a late reply cannot describe a different active server');
  current.hooks.stats=id=>({id,period:'7d',rows:[]});
  await button(summary(),'Почему выбран?').attrs.click();
  assert.match(text(current.modal.tree),/нет контрольных проб/);
  assert.doesNotMatch(text(summary()),/0 %/);
  current.hooks.stats=()=>{throw new Error('RPC')};
  await button(summary(),'Почему выбран?').attrs.click();
  assert.match(text(current.modal.tree),/Не удалось загрузить статистику/);
  await button(summary(),'Проверить').attrs.click();
  assert.deepEqual(current.requests.find(r=>r.method==='batch').args.slice(0,2),[[prior.id],['latency','service']]);
  Object.assign(viewState,{pending:false,last_success:1,fetch_error:null,fetch_stage_error:'generation_failed'});
  viewState.import_summary.blocked=true;
  ro.redraw(viewState);
  assert.match(text(reportRoot),/Импорт остановлен/);
  assert.doesNotMatch(text(reportRoot),/Нет изменений|Подписка скачана, подготовка не удалась/);
  const sites=env(),siteView=sites.load('dashboard'),siteRoot=siteView.render(await siteView.load());
  const ids=['youtube','telegram','x','chatgpt','google','instagram','discord'];
  const tile=key=>walk(siteRoot).find(n=>n.attrs['data-site']===key);
  const all=()=>walk(siteRoot).find(n=>n.attrs.id==='stk-site-all');
  const report=()=>walk(siteRoot).find(n=>n.attrs.id==='stk-site-report');
  assert.deepEqual(walk(siteRoot).filter(n=>n.attrs['data-site']).map(n=>n.attrs['data-site']),ids);
  await sites.polls[0]();
  assert.ok(!sites.requests.some(r=>r.method==='site_check'));
  sites.hooks.site=site=>({ok:true,site,at,dns:'fakeip',http_status:405,delay_ms:201});
  await tile('youtube').attrs.click();
  assert.match(text(tile('youtube')), /HTTP 405/);
  report().attrs.click();
  assert.match(text(sites.modal.tree),/FakeIP.*HTTP 405.*201 мс.*отклонил запрос/);
  assert.deepEqual(sites.requests.filter(r=>r.method==='site_check'),[{method:'site_check',args:['youtube'],nobatch:true}]);
  sites.hooks.site=site=>({ok:true,site,at,http_status:403,dns:'address',delay_ms:81,attempts:2,samples:1});
  await tile('google').attrs.click();
  report().attrs.click();
  assert.match(text(sites.modal.tree),/HTTP 403 · ответ с ошибкой за 81 мс.*Успешных замеров 1 из 2/);
  sites.hooks.site=site=>({ok:true,site,at,dns:'no_answer',error:'dns_failed'});
  await tile('x').attrs.click();
  report().attrs.click();
  assert.match(text(sites.modal.tree),/Нет адреса IPv4.*Не проверялся/);
  assert.match(text(tile('youtube')),/HTTP 405/);
  const order=[]; let release;
  sites.hooks.site=async site=>{
    order.push(site);
    if(site==='youtube')await new Promise(r=>release=r);
    if(site==='telegram')throw Error('offline');
    if(site==='instagram')return {ok:true,site,at,error:'transfer_timeout'};
    return {ok:true,site,at,http_status:200,dns:'address',delay_ms:site==='x'?0:146,
      ...(site==='discord'?{attempts:3,samples:2,min_ms:142,max_ms:150,retry_error:'transfer_timeout'}:{})};
  };
  const run=all().attrs.click();
  assert.ok(all().disabled && tile('google').disabled);
  await tile('google').attrs.click();
  await sites.polls[0]();
  assert.deepEqual(order,['youtube'],'one connection at a time');
  release(); await run;
  assert.deepEqual(order,ids);
  assert.match(text(tile('x')),/0 мс/);
  assert.match(text(tile('telegram')),/Сбой/);
  assert.match(text(tile('instagram')),/Тайм-аут/);
  assert.match(text(tile('discord')),/146 мс/);
  assert.match(tile('discord').attrs.class,/stk-site-warning/);
  report().attrs.click();
  assert.match(text(sites.modal.tree),/Успешных замеров 2 из 3.*142–150 мс.*Истекло время/);
  await tile('discord').attrs.click();
  assert.match(text(tile('discord')),/146 мс/,'same sample set shown identically for individual and group checks');
  assert.ok(!sites.requests.some(r=>['select','apply','fetch','batch'].includes(r.method)));
  sites.state.nodes.forEach(n=>n.selected=!n.selected);
  await sites.polls[0]();
  assert.doesNotMatch(text(tile('discord')),/146 мс/);
  assert.ok(!report(),'do not carry results across server changes');
  sites.hooks.site=site=>({ok:true,site,at,http_status:200,dns:'fakeip',delay_ms:245});
  await tile('telegram').attrs.click();
  siteView.siteResults.telegram.received-=300001;
  await sites.polls[0]();
  assert.ok(!report(),'expired results must disappear even with unchanged router status');
  sites.hooks.site=site=>{
    if(site==='chatgpt')sites.state.nodes.forEach(n=>n.selected=!n.selected);
    return {ok:true,site,at,http_status:200,dns:'address',delay_ms:234};
  };
  await all().attrs.click();
  assert.ok(!report(),'a server change during a series invalidates its results immediately');
  sites.hooks.status=()=>{throw Error('offline');};
  await tile('google').attrs.click();
  assert.ok(!report() && sites.modal.notification.includes('сервер'),'never attribute results to an unconfirmed route');
}
(async()=>{
  await reportsAndDiagnostics();
  const interaction=env(), dashboard=interaction.load('dashboard'), root=dashboard.render(await dashboard.load());
  const picker={tagName:'SELECT'}, viewport={scrollX:20,scrollY:640,scrollTo({left,top}){this.scrollX=left;this.scrollY=top;}};
  root.ownerDocument={activeElement:picker,defaultView:viewport};root.contains=element=>element===picker;
  interaction.hooks.content=node=>{if(node===root){viewport.scrollX=0;viewport.scrollY=0;}};
  const original=dashboard.dashboard.children[0];
  interaction.state.nodes[0].test.latency=154;await interaction.polls[0]();
  assert.equal(dashboard.dashboard.children[0],original,'a changed status must not replace an active picker');
  assert.equal(dashboard.state.nodes[0].test.latency,154,'poll still reads status while interaction is active');
  root.ownerDocument.activeElement=null;await interaction.polls[0]();
  assert.ok(text(root).includes('154 мс'),'deferred state becomes visible after closing the picker');
  assert.deepEqual([viewport.scrollX,viewport.scrollY],[20,640],'redraw preserves both scroll axes');
  const updated=dashboard.dashboard.children[0];await interaction.polls[0]();
  assert.equal(dashboard.dashboard.children[0],updated,'an unchanged status leaves the DOM in place');
  interaction.state.nodes[0].selected=false;await interaction.polls[0]();
  const scope=walk(root).find(node=>node.tag==='select'&&node.children.some(option=>option.attrs.value==='active'));
  const start=button(root,'Запустить проверку');assert.equal(start.disabled,false);
  scope.attrs.change({target:{value:'active'}});assert.equal(start.disabled,true,'the active scope requires an active server');
  scope.attrs.change({target:{value:'all'}});assert.equal(start.disabled,false,'changing scope works without a new status');
  // The status can advance while a native picker keeps the old cost on screen.
  const deferred=env(), budgetView=deferred.load('dashboard'), budgetRoot=budgetView.render(await budgetView.load());
  budgetView.tests={speed:true};budgetView.redraw();
  budgetRoot.ownerDocument={activeElement:picker};budgetRoot.contains=el=>el===picker;
  deferred.state.speed_bytes=16777216;
  deferred.state.nodes.push({id:'c'.repeat(64),name:'Третий',test:{}});
  await deferred.polls[0]();
  budgetRoot.ownerDocument.activeElement=null;
  assert.match(text(budgetRoot), /всего до 8 МиБ/);
  await button(budgetRoot,'Запустить проверку').attrs.click();
  assert.ok(!deferred.requests.some(r=>r.method==='batch'),'a stale budget cannot authorize a larger download');
  assert.match(text(budgetRoot), /всего до 48 МиБ/);
  await button(budgetRoot,'Запустить проверку').attrs.click();
  assert.equal(deferred.requests.filter(r=>r.method==='batch').length,1);
  const automatic=env(), autoView=automatic.load('dashboard'), autoTree=autoView.render(await autoView.load());
  const autoCheckbox=tree=>walk(tree).find(n=>n.tag==='label'&&text(n).trim()==='Автоматический выбор сервера')?.children[0];
  assert.ok(autoCheckbox(autoTree),'the server dashboard has a checkbox for automatic selection');
  assert.equal(!!autoCheckbox(autoTree).attrs.checked,false);
  await autoCheckbox(autoTree).attrs.change({target:{checked:true}});
  assert.equal(autoCheckbox(autoTree).attrs.checked,true);
  automatic.hooks.saveError=true;
  await autoCheckbox(autoTree).attrs.change({target:{checked:false}});
  assert.equal(autoCheckbox(autoTree).attrs.checked,true,'failure restores the last saved selection mode');
  delete automatic.hooks.saveError;
  await autoCheckbox(autoTree).attrs.change({target:{checked:false}});
  assert.equal(!!autoCheckbox(autoTree).attrs.checked,false);
  assert.deepEqual(automatic.requests.filter(r=>r.method!=='status').map(r=>[r.method,...r.args]),
    [['best_latency_set',true],['best_latency_set',false],['best_latency_set',false]]);
  button(autoTree,'?').attrs.click();
  assert.match(text(automatic.modal.tree),/внешний IP.*стран/);
  assert.doesNotMatch(text(automatic.modal.tree),/20 проб|карантин/i);
  automatic.state.policy.stability_enabled=true;
  await automatic.polls[0]();
  button(autoTree,'?').attrs.click();
  assert.match(text(automatic.modal.tree),/за 7 дней.*20 проб.*3 разн.*50 %/);
  assert.match(text(automatic.modal.tree),/сутки.*неделю.*поровну/);
  assert.match(text(automatic.modal.tree),/15 минут.*возврат выключен/i);
  assert.doesNotMatch(text(automatic.modal.tree),/карантин/i);
  automatic.state.policy.quarantine_enabled=true;
  automatic.state.policy.verify_switch_enabled=true;
  await automatic.polls[0]();
  button(autoTree,'?').attrs.click();
  assert.match(text(automatic.modal.tree),/3 неудачн.*подряд.*6 ч.*карантин.*6 ч/i);
  assert.match(text(automatic.modal.tree),/12.*24 ч.*15 минут.*после перепроверки обоих серверов/i);
  const [normal,quarantined]=automatic.state.nodes;
  normal.quarantine_until=1000;
  quarantined.quarantine_until=20000;
  const slowServer={id:'d'.repeat(64),name:'Третий',test:{latency:460}};
  automatic.state.nodes.push(slowServer);
  quarantined.test={latency:5};
  for(const compact of [false,true]){
    autoView.compact=compact;
    autoView.sortMode=compact?'latency':'subscription';
    autoView.redraw();
    const row=id=>walk(autoTree).find(n=>n.attrs['data-server']===id);
    assert.doesNotMatch(text(row(normal.id)),/Карантин/,'the expiry instant is not quarantined');
    assert.match(text(row(quarantined.id)),/Карантин до /);
    assert.equal(button(row(quarantined.id),'Переключиться').disabled,false);
    assert.equal(button(row(quarantined.id),'Проверить').disabled,false);
    const displayed=()=>walk(autoTree).filter(el=>el.attrs['data-server']).map(el=>el.attrs['data-server']);
    assert.deepEqual(displayed(),compact?[quarantined.id,normal.id,slowServer.id]:[normal.id,slowServer.id,quarantined.id],'quarantine affects subscription order only');
    const hide=()=>walk(autoTree).find(n=>n.attrs.id==='stk-hide-quarantine');
    hide().attrs.change({target:{checked:true}});
    assert.deepEqual(displayed(),[normal.id,slowServer.id]);
    assert.match(text(autoTree),/К проверке 2 из 3/);
    normal.quarantine_until=20000;
    autoView.pin=false;
    autoView.redraw();
    assert.ok(displayed().includes(normal.id),'the active server is available even with pin disabled');
    normal.quarantine_until=1000;
    autoView.pin=true;
    button(autoTree,'Сбросить фильтры').attrs.click();
    assert.equal(displayed().length,3);
  }
  {
    const job=env(), view=job.load('dashboard'), s=job.state, [active,other]=s.nodes;
    s.policy.auto_select_hour='4';
    const page=view.render(await view.load());
    const result=(tree=page)=>walk(tree).find(n=>n.attrs.class==='stk-recommendation');
    const change=()=>button(result(),'Переключиться');
    const selections=()=>job.requests.filter(r=>r.method==='select');
    const winner={id:other.id,delay:36,mbps:21.5,short_sample:true,compared:2,total:2,samples:3};
    assert.equal(result(),undefined);
    job.hooks.request=method=>{if(method==='batch') s.recommendation=winner;};
    await button(page,'Запустить проверку').attrs.click();
    assert.ok(result(),'a full batch can recommend a server');
    assert.ok(text(result()).includes(other.name),'the server name is rendered as text');
    assert.match(text(result()),/36 мс.*21,5 Мбит\/с.*короткая выборка.*Сравнили 2 из 2.*Замеров задержки 3/);
    assert.equal(selections().length,0,'a recommendation never switches servers automatically');
    view.marks.set(other.id,{alias:active.name});
    view.redraw();
    assert.ok(text(result()).includes('№2 '+active.name),'aliases use the same duplicate numbering as cards');
    const old=change();
    page.ownerDocument={activeElement:picker};page.contains=el=>el===picker;
    s.recommendation={...winner,id:active.id,mbps:null};
    await job.polls[0]();
    assert.equal(change(),undefined);
    assert.match(text(result()),/Активный сервер в лидерах/);
    assert.doesNotMatch(text(result()),/Рекомендуем|Уже активен/);
    assert.doesNotMatch(text(result()),/Мбит|выборка/);
    await old.attrs.click();
    assert.equal(selections().length,0,'a stale button cannot switch to an earlier winner');
    page.ownerDocument.activeElement=null;
    s.recommendation={...winner,id:'f'.repeat(64)};
    await job.polls[0]();
    assert.equal(result(),undefined,'removed servers cannot be recommended');
    s.recommendation=winner;
    s.busy=true;
    await job.polls[0]();
    assert.ok(change().disabled);
    s.busy=false;
    s.compatibility={capabilities:{switch:{available:false}}};
    await job.polls[0]();
    assert.ok(change().disabled);
    await change().attrs.click();
    assert.equal(selections().length,0);
    delete s.compatibility;
    const readOnly=env(false).load('dashboard');
    assert.ok(button(result(readOnly.render(s)),'Переключиться').disabled);
    await job.polls[0]();
    const testing=button(page,'Запустить проверку').attrs.click();
    assert.equal(result(),undefined,'the next measurement immediately hides the old recommendation');
    await testing;
    await change().attrs.click();
    assert.deepEqual(selections().map(r=>r.args),[[other.id]]);
    assert.ok(!job.requests.some(r=>r.method==='best_latency_set'));
    button(page,'?').attrs.click();
    assert.match(text(job.modal.tree),/04:00–04:59/);
    assert.match(text(job.modal.tree),/небольшими группами/);
    assert.match(text(job.modal.tree),/Все серверы.*Задержка.*1 МиБ.*только успешные ответы/);
    assert.match(text(job.modal.tree),/верхний квартиль задержки.*нижний квартиль скорости/);
    assert.match(text(job.modal.tree),/Переключиться/);
    s.recommendation=null;
    await job.polls[0]();
    assert.equal(result(),undefined);
  }
  const h=env(), v=h.load('dashboard'), tree=v.render(await v.load());
  assert.ok(text(tree).includes('Активный сервер'));
  h.state.enabled=false;
  await h.polls[0]();
  assert.ok(walk(tree).some(n=>n.attrs.role==='status' && text(n)==='Автоматизация выключена'));
  delete h.state.enabled;
  await h.polls[0]();
  const toggle = () => walk(tree).find(n=>n.attrs?.id==='stk-test-toggle');
  assert.equal(toggle().attrs['aria-expanded'], 'false');
  toggle().attrs.click();
  assert.equal(toggle().attrs['aria-expanded'], 'true');
  toggle().attrs.click();
  const restored=env(), restoredView=restored.load('dashboard');
  restored.state.preferred_id=restored.state.nodes[0].id;
  restored.state.selection_origin='manual';
  restored.state.last_switch_reason='restored_manual';
  assert.ok(text(restoredView.render(await restoredView.load())).includes('Восстановлен ручной выбор'),
    'restoring the preferred manual server names the reason in the combined summary');
  assert.ok(walk(tree).some(n=>n.attrs?.role==='group'&&n.attrs['aria-label']==='Параметры проверки'));
  assert.ok(!text(tree).includes('ID сервера'));
  const cards=walk(tree).filter(n=>n.tag==='article');
  assert.equal(cards.length,2);
  assert.match(cards[0].attrs.class,/\bstk-server-active\b/);
  assert.ok(text(cards[0]).includes('Задержка  45 мс'));
  assert.ok(walk(tree).find(n=>n.tag==='input'&&n.attrs.type==='checkbox'&&n.attrs.checked));
  assert.ok(!text(cards[1]).includes('Не удалось измерить скорость'),'technical details are built lazily');
  openInfo(cards[1]);
  assert.ok(text(tree).includes('4,5 Мбит/с')); assert.ok(text(tree).includes('Швеция'));assert.ok(text(tree).includes('Не удалось измерить скорость'));
  assert.ok(text(tree).includes('<img src=x onerror=alert(1)>'));assert.ok(!JSON.stringify(tree).includes('innerHTML'));
  await button(tree,'Проверить подписку').attrs.click();assert.equal(h.requests.filter(r=>r.method!=='status').at(-1).method,'fetch');
  {
    const job=env(), view=job.load('dashboard');
    const running={...job.state,busy:true,subscription_progress:{stage:'baseline',elapsed_seconds:12}};
    const page=view.render({...job.state,pending:false,fetch_stage_error:'generation_failed'});
    const progress=()=>walk(page).find(n=>n.tag==='progress'&&n.attrs['aria-label']==='Обновление подписки');
    let polls=0;
    job.hooks.status=()=>{
      if(++polls===1)return running;
      if(polls===2)return {...running,subscription_progress:{stage:'candidate',elapsed_seconds:19}};
      // The first idle poll may have read the state just before lock release.
      if(polls===3)return {};
      if(polls===4)return {...job.state,pending:false,busy:false};
      return {...job.state,pending:false,fetch_stage_error:'generation_timeout'};
    };
    const seen=[];
    job.hooks.content=()=>seen.push(text(page));
    const checking=button(page,'Проверить подписку').attrs.click();
    assert.ok(progress(),'checking shows immediate feedback before the first status');
    assert.equal(progress().attrs.value,undefined,'there is no server-side percentage');
    assert.doesNotMatch(text(page),/подготовка не удалась/);
    await checking;
    assert.ok(seen.some(s=>/текущую конфигурацию.*12 с/.test(s)));
    assert.ok(seen.some(s=>/новую конфигурацию.*19 с/.test(s)));
    assert.equal(progress(),undefined);
    assert.match(text(page),/не успел подготовить конфигурацию/);
    assert.equal(button(page,'Проверить подписку').disabled,false);
    const focused=env(), tabWithPicker=focused.load('dashboard'), holder=tabWithPicker.render(focused.state);
    focused.hooks.status=()=>{holder.ownerDocument={activeElement:picker};holder.contains=el=>el===picker;return focused.state;};
    await button(holder,'Проверить подписку').attrs.click();
    assert.ok(!walk(holder).some(n=>n.tag==='progress'),'completion clears progress with a focused sort control');
    const background=env(false), monitor=background.load('dashboard'), reopened=monitor.render(running);
    assert.match(text(reopened),/текущую конфигурацию.*12 с/);
    const sort=walk(reopened).find(n=>n.attrs.id==='stk-server-sort');
    sort.tagName='SELECT';
    reopened.ownerDocument={activeElement:sort};
    reopened.contains=el=>el===sort;
    background.hooks.status=()=>({...running,subscription_progress:{stage:'candidate',elapsed_seconds:14}});
    await background.polls[0]();
    assert.match(text(reopened),/новую конфигурацию.*14 с/);
    background.hooks.status=()=>({...background.state,pending:false,fetch_stage_error:'generation_timeout'});
    await background.polls[0]();
    assert.ok(walk(reopened).includes(sort),'the focused sort control stays mounted');
    assert.match(text(reopened),/не успел подготовить конфигурацию/);
    assert.ok(!walk(reopened).some(n=>n.tag==='progress'),'completion removes the indicator after navigation');
    const detached=env(), tab=detached.load('dashboard'), screen=tab.render(await tab.load());
    detached.hooks.status=()=>{screen.isConnected=false;return running;};
    await button(screen,'Проверить подписку').attrs.click();
    await detached.polls[0]();
    assert.equal(detached.requests.filter(r=>r.method==='status').length,2,'no new requests after leaving');
  }
  {
    const queue=env(), view=queue.load('dashboard'), page=view.render(queue.state);
    queue.state.pending_confirmable=false;
    queue.hooks.fetch=token=>({ok:true,queued:true,token});
    let round=0;
    queue.hooks.status=token=>{
      ++round;
      if(round===1)return {...queue.state,busy:true};
      if(round===2)return queue.state;
      const other = (token[0] === '0' ? '1' : '0') + token.slice(1);
      if(round===3)return {...queue.state,fetch_result:{token:other,ok:true},apply_result:{token,ok:true}};
      if(round===4)return {...queue.state,busy:true,subscription_progress:{stage:'download',elapsed_seconds:0}};
      return {...queue.state,pending_confirmable:true,fetch_result:{token,ok:true}};
    };
    await button(page,'Применить изменения').attrs.click();
    assert.equal(round,5,'idle and unrelated receipts do not finish a queued fetch');
    const token=queue.requests.find(r=>r.method==='fetch').args[0];
    assert.match(token,/^[a-f0-9]{64}$/);
    assert.ok(queue.requests.filter(r=>r.method==='status').every(r=>r.args[0]===token));
    assert.ok(queue.modal.tree,'preview available after the matching result');
    for(const [error,description] of [['duplicate',/уже/],['lock_timeout',/очеред/],['fetch_timeout',/врем/i]]){
      const job=env(), ui=job.load('dashboard'), tree=ui.render(job.state);
      job.hooks.fetch=queue.hooks.fetch;
      job.hooks.status=key=>({...job.state,fetch_result:{token:key,ok:false,error}});
      await button(tree,'Проверить подписку').attrs.click();
      assert.match(job.modal.notification,description);
      assert.ok(!walk(tree).some(n=>n.tag==='progress'));
    }
    const lost=env(), tab=lost.load('dashboard'), screen=tab.render(lost.state);
    lost.hooks.fetch=queue.hooks.fetch;
    await button(screen,'Проверить подписку').attrs.click();
    const polls=lost.requests.filter(r=>r.method==='status').length;
    assert.ok(polls>=390&&polls<=420,'wait for both the lock timeout and the task watchdog');
    assert.match(lost.modal.notification,/не удалось подтвердить результат/i);
  }
  {
    const job=env(), view=job.load('dashboard');
    const policy={best_latency_enabled:true,auto_speed_enabled:true,auto_speed_full:true,auto_select_hour:'4'};
    Object.assign(job.state,{enabled:true,policy,auto_speed:{reason:'survey_pending',done:0,total:11}});
    const page=view.render(await view.load());
    const message=()=>text(walk(page).find(n=>n.attrs.id==='stk-auto-speed-status'));
    assert.equal(message(),'Ночной замер · проверено 0 из 11');
    button(page,'?').attrs.click();
    assert.match(text(job.modal.tree),/04:00–04:59/);
    assert.match(text(job.modal.tree),/раз в сутки.*все разрешённые серверы.*задержк.*скорост/i);
    assert.match(text(job.modal.tree),/победител.*активн.*4 МиБ/);
    assert.doesNotMatch(text(job.modal.tree),/двух пар|8 МиБ|небольшими группами/);
    for (const [reason,label] of [
      ['survey_pending','Ночной замер · проверено 3 из 11'],
      ['survey_complete','Проверка завершена. Активный сервер сохранён.'],
      ['survey_interrupted','Полный замер прерван. Следующая попытка завтра.'],
      ['survey_unavailable','Недостаточно данных для сравнения.']
    ]) {
      job.state.auto_speed={reason,done:3,total:11};
      await job.polls[0]();
      assert.equal(message(),label);
    }
    policy.auto_select_hour='anytime';
    button(page,'?').attrs.click();
    assert.doesNotMatch(text(job.modal.tree),/04:00|в пределах часа|двух пар/);
    policy.auto_speed_full=false;
    policy.auto_select_hour='4';
    button(page,'?').attrs.click();
    assert.match(text(job.modal.tree),/двух пар.*небольшими группами.*8 МиБ/);
  }
  {
    const series=env(), dashboard=series.load('dashboard'), first=series.state.nodes[0];
    Object.assign(first.test,{speed_summary:{median:7.5,min:4.5,max:11,count:3},
      latency_summary:{median:45,min:30,max:92,count:3}});
    Object.assign(series.state,{enabled:true,policy:{best_latency_enabled:true,auto_speed_enabled:true},
      auto_speed:{reason:'comparison_pending'}});
    const page=dashboard.render(await dashboard.load());
    assert.match(text(page),/нужно повторное сравнение/);
    series.state.auto_speed.reason='candidate_unstable';
    await series.polls[0]();
    assert.match(text(page),/дважды.*скорость.*переключение отложено/i);
    assert.match(text(page),/Медиана 7,5 Мбит.с.*4,5–11/);
    assert.match(text(page),/Медиана 45 мс.*30–92/);
    series.hooks.status=token=>{
      if(token)series.state.batch.errors={[first.id]:{latency:'tls_failed',service:'service_tls_failed',speed:'speed_unreachable'}};
      return series.state;
    };
    await dashboard.runTests(series.state.nodes.map(n=>n.id),['latency','service','speed']);
    assert.match(text(page),/Пропущен.*обе проверки/);
    assert.doesNotMatch(text(page),/speed_unreachable/);
    assert.deepEqual(dashboard.retryGroups.map(g=>g.kind),['latency','service']);
    series.hooks.status=()=>({...series.state,nodes:[{...first,test:{mbps:71,at:999,latency:50,
      latency_at:999,service:{ok:true,at:999}}},series.state.nodes[1]]});
    await series.polls[0]();
    assert.equal(series.requests.at(-1).args[0],'','background status is not scoped to the previous batch');
    const card=walk(page).find(n=>n.tag==='article');
    openInfo(card);
    assert.match(text(card),/71 Мбит.с/);
    assert.doesNotMatch(text(card),/Пропущен|обе проверки|Ошибка соединения TLS|проверить TLS/);
    assert.equal(button(page,'Повторить неудачные замеры'),undefined,
      'another tab has already retried both failed measurements successfully');
  }
  const searchEnv=env(),searchView=searchEnv.load('dashboard');
  searchEnv.state.nodes.forEach(node=>node.name+=' #');
  const searchTree=searchView.render(await searchView.load());
  const input=walk(searchTree).find(n=>n.attrs.id==='stk-search');
  const allOption=()=>walk(searchTree).find(n=>n.tag==='option'&&n.attrs.value==='all');
  for(const query of ['#','']) {
    input.attrs.input({target:{value:query}});
    assert.ok(walk(searchTree).includes(input),'equal search results preserve the input and cards');
    assert.equal(text(allOption()),query?'По фильтру':'Все серверы');
    assert.equal(button(searchTree,'Сбросить фильтры').hidden,!query);
  }
  assert.equal(searchEnv.requests.length,1);
  const mismatch=env(), mv=mismatch.load('dashboard');
  const mismatchTree=mv.render(await mv.load());
  mismatch.hooks.history=()=>({ok:true,preview_version:'f'.repeat(64),preview:{added:['Другая версия']}});
  await mv.confirmApply();
  assert.ok(!mismatch.modal.tree && /изменилась/i.test(mismatch.modal.notification),'never confirm a mismatched preview');
  mismatch.hooks.history=()=>({ok:false});
  await mv.confirmApply();
  assert.ok(!mismatch.modal.tree && /состав/i.test(mismatch.modal.notification));
  mismatch.hooks.history=()=>({ok:true,preview_version:mismatch.state.pending_version,
    preview:{added:['Одинаковое'],removed:['Одинаковое'],changed:[],preferred_removed:3}});
  mismatch.state.pending_window_hour=0;
  await mismatch.polls[0]();
  assert.match(text(mismatchTree),/Автообновление с 00:00 по времени роутера/);
  await mv.inspect(true);
  assert.match(text(mismatch.modal.tree),/Предпочтительный сервер №3.*Добавлены.*Одинаковое.*Удалены.*Одинаковое/i);
  assert.equal(button(mismatch.modal.tree,'Применить'),undefined);
  await mv.confirmApply();
  assert.match(text(mismatch.modal.tree),/Предпочтительный сервер №3/);
  assert.equal(mismatch.requests.some(r=>r.method==='apply_prepared'),false);
  mismatch.state.pending_window_hour=null;
  await mismatch.polls[0]();
  assert.match(text(mismatchTree),/Ожидает применения/);
  const beforeHistory=mismatch.requests.length;
  mismatch.hooks.history=()=>({ok:true,outages:[
    {id:mismatch.state.nodes[0].id,first_failed:1000,at:1030,ended_at:1038,switched:true,
      wan:true,dns:true,direct:true,vpn:false,reason:'vpn',http_status:204},
    {id:'e'.repeat(64),first_failed:900,at:930,ended_at:942,switched:false,wan:true,dns:false,direct:null,vpn:false,reason:'dns'},
    {id:'e'.repeat(64),first_failed:800,at:830,wan:null,dns:null,direct:null,vpn:false,reason:'unknown'}
  ]});
  await mv.inspect(true);
  const outages=text(mismatch.modal.tree);
  assert.match(outages,/Обрывы.*Швеция.*Сервер сменился через 38 с.*WAN.*DNS.*204.*VPN/);
  assert.match(outages,/Не удалось разрешить имя.*Связь восстановилась через 42 с/);
  assert.match(outages,/Причина не определена.*Нет данных о восстановлении/);
  assert.doesNotMatch(outages,/[a-f0-9]{64}/);
  assert.deepEqual(mismatch.requests.slice(beforeHistory).map(r=>r.method),['history']);
  const beforeConfirm=h.requests.length;
  await button(tree,'Применить изменения').attrs.click();assert.ok(h.modal.tree);
  assert.deepEqual(h.requests.slice(beforeConfirm).map(r=>r.method),['history'],'preview uses the local candidate without downloading');
  assert.match(text(h.modal.tree),/Добавлены.*Новый узел.*Удалены.*Старый узел/);
  assert.ok(!text(h.modal.tree).includes(h.state.pending_version));
  assert.ok(text(h.modal.tree).includes('Серверов 3')&&text(h.modal.tree).includes(new Date(1000000).toLocaleString('ru-RU')));
  h.state.pending_version='d'.repeat(64);await h.polls[0]();
  let applyRequestId, receiptPolls=0;
  h.hooks.request=(kind,args)=>{
    if(kind==='apply_prepared'){
      applyRequestId=args[1];assert.match(applyRequestId,/^[0-9a-f]{64}$/);
      Object.assign(h.state,{state:'applied',last_apply_error:'pending_changed',apply_result:{token:h.state.pending_version,ok:true}});
    } else if(kind==='status'&&args[0]===applyRequestId&&++receiptPolls===2)
      h.state.apply_result={token:applyRequestId,ok:false,error:'busy'};
  };
  await button(h.modal.tree,'Применить').attrs.click();assert.equal(h.requests.filter(r=>r.method!=='status').at(-1).method,'apply_prepared');
  assert.deepEqual(h.requests.filter(r=>r.method==='apply_prepared').at(-1).args,['c'.repeat(64),applyRequestId],'confirmation stays bound to the version shown before a poll');
  assert.equal(receiptPolls,2);assert.match(h.modal.notification,/роутер занят/i,'an early busy receipt wins over global state and another token');
  const applyNotice=walk(tree).find(n=>n.attrs.class==='stk-notice');
  assert.ok(text(applyNotice).includes('Подписка изменилась во время проверки'));
  assert.equal(button(tree,'Применить изменения').disabled,false,'the new revision still needs confirmation');
  assert.equal(h.requests.filter(r=>r.method==='apply_prepared').length,1,'a new revision never applies on its own');
  h.state.pending_confirmable=false;h.state.pending_stale=true;
  h.state.last_apply_error='pending_expired';await h.polls[0]();
  assert.ok(text(tree).includes('Срок подтверждения истёк'));
  assert.equal(button(tree,'Применить изменения').disabled,false,'an expired candidate can be refreshed');
  const refreshed='e'.repeat(64);
  h.hooks.request=kind=>{if(kind==='fetch')Object.assign(h.state,{pending_stale:false,pending_confirmable:true,pending_version:refreshed,pending_count:4,pending_verified_at:1100});};
  const beforeRefresh=h.requests.length;
  await button(tree,'Применить изменения').attrs.click();
  assert.deepEqual(h.requests.slice(beforeRefresh).filter(r=>r.method!=='status').map(r=>r.method),['fetch','history']);
  assert.match(text(h.modal.tree),/версия подписки изменилась/i);
  assert.match(text(h.modal.tree),/Новый узел/);
  assert.ok(text(h.modal.tree).includes('Серверов 4')&&text(h.modal.tree).includes(new Date(1100000).toLocaleString('ru-RU')));
  h.hooks.request=(kind,args)=>{if(kind==='apply_prepared'){
    assert.notEqual(args[1],applyRequestId);
    h.state.apply_result={token:args[1],ok:false,error:'selected_endpoint_unreachable'};
  }};
  await button(h.modal.tree,'Применить').attrs.click();
  assert.equal(h.requests.filter(r=>r.method==='apply_prepared').at(-1).args[0],refreshed);
  assert.match(h.modal.notification,/выбранный сервер не ответил/i);
  h.hooks.request=(kind,args)=>{if(kind==='apply_prepared')
    h.state.apply_result={token:args[1],ok:false,error:'apply_timeout'};};
  await button(tree,'Применить изменения').attrs.click();await button(h.modal.tree,'Применить').attrs.click();
  assert.match(h.modal.notification,/не завершил применение вовремя/i);
  h.hooks.request=(kind,args)=>{if(kind==='apply_prepared'){
    h.state.last_apply_error='apply_rolled_back';
    h.state.apply_result={token:args[1],ok:true,error:null};
  }};
  await button(tree,'Применить изменения').attrs.click();await button(h.modal.tree,'Применить').attrs.click();
  assert.equal(h.modal.notification,'Изменения применены.','success belongs to the confirmed operation');
  const race=env(), raceView=race.load('dashboard'), raceTree=raceView.render(await raceView.load());
  let finishOldStatus, finishApplyStatus;
  race.hooks.status=token=>new Promise(resolve=>{
    if(token)finishApplyStatus=()=>resolve({...race.state,pending:false,apply_result:{token,ok:true,error:null}});
    else if(!finishOldStatus)finishOldStatus=()=>resolve({...race.state});
    else resolve({...race.state});
  });
  const oldStatus=race.polls[0]();
  await button(raceTree,'Применить изменения').attrs.click();
  const applying=button(race.modal.tree,'Применить').attrs.click();
  await Promise.resolve();
  assert.equal(typeof finishApplyStatus,'function');
  assert.ok(walk(raceTree).some(n=>n.tag==='progress'),'apply shows progress while waiting for the receipt');
  const statusesWhileApplying=race.requests.length;
  const competingPoll=race.polls[0]();
  const extraStatus=race.requests.length!==statusesWhileApplying;
  await competingPoll;
  finishApplyStatus();await applying;
  assert.ok(!walk(raceTree).some(n=>n.tag==='progress'));
  assert.equal(button(raceTree,'Применить изменения'),undefined);
  finishOldStatus();await oldStatus;
  assert.equal(button(raceTree,'Применить изменения'),undefined,'a poll sent before apply must not redraw the old candidate');
  assert.equal(extraStatus,false,'apply already polls status, so the background poll must stay idle');
  const lost=env(), lostView=lost.load('dashboard'), lostTree=lostView.render(await lostView.load());
  lost.state.state='applied';
  await button(lostTree,'Применить изменения').attrs.click();
  await button(lost.modal.tree,'Применить').attrs.click();
  const lostPolls=lost.requests.filter(r=>r.method==='status'&&r.args[0]);
  assert.ok(lostPolls.length>=300&&lostPolls.length<=320,'wait for a bounded interval beyond the task timeout');
  assert.match(lost.modal.notification,/не удалось подтвердить результат/i);
  await button(tree,'Применить изменения').attrs.click();await button(h.modal.tree,'Отмена').attrs.click();assert.equal(h.modal.tree,null);
  h.state.pending_confirmable=false;
  h.hooks.request=kind=>{if(kind==='fetch')h.state.fetch_error='subscription_unavailable_or_invalid';};
  await button(tree,'Применить изменения').attrs.click();assert.equal(h.modal.tree,null);assert.match(h.modal.notification,/скачать|загрузить/i);
  for (const [error,description] of [['subscription_server_limit',/128 уникальных серверов/],
                                     ['subscription_input_limit',/256 исходных записей/],
                                     ['body_too_large',/2 МиБ/]]) {
    h.hooks.request=kind=>{if(kind==='fetch')h.state.fetch_error=error;};
    await button(tree,'Применить изменения').attrs.click();
    assert.equal(h.modal.tree,null);
    assert.match(h.modal.notification,description);
    assert.match(text(tree),description);
  }
  h.hooks.request=kind=>{if(kind==='fetch')Object.assign(h.state,{fetch_error:null,pending:false});};
  await button(tree,'Применить изменения').attrs.click();assert.equal(h.modal.tree,null);assert.match(h.modal.notification,/нет изменений/i);
  h.state.pending=false;await h.polls[0]();
  assert.ok(!text(tree).includes('Подписка изменилась во время проверки'),'hide the notice after the candidate disappears');
  h.hooks.request=kind=>{if(kind==='fetch')h.state.fetch_error='body_too_large';};
  await button(tree,'Проверить подписку').attrs.click();
  const summary=()=>text(walk(tree).find(n=>n.attrs?.['aria-label']==='Сводка'));
  assert.match(summary(),/Ошибка загрузки.*2 МиБ/);
  assert.doesNotMatch(summary(),/Нет изменений/);
  h.state.fetch_error=null;await h.polls[0]();
  delete h.hooks.request;
  // A whole list uses one backend request and keeps independent metrics.
  h.requests.length=0;h.state.failId='a'.repeat(64);
  await button(tree,'Запустить проверку').attrs.click();
  let batches=h.requests.filter(r=>r.method==='batch');
  assert.equal(batches.length,1,'one batch RPC per list');
  assert.deepEqual(batches[0].args.slice(0,2),[h.state.nodes.map(n=>n.id),['latency','service']]);
  assert.ok(text(tree).includes('Telegram Web'));assert.ok(text(tree).includes('Проверено 2 из 2'));
  openInfo(walk(tree).find(n=>n.tag==='article'));
  assert.ok(text(tree).includes('Роутер выполняет другое задание'));assert.ok(text(tree).includes('4,5 Мбит/с'));
  assert.ok(!h.requests.some(r=>['select','apply','fetch','seed','latency','service'].includes(r.method)));
  h.state.failId=null;
  // The shared controls can run a latency-only batch and render partial receipts.
  const quick=env(), qv=quick.load('dashboard'), qt=qv.render(await qv.load());
  const quickLabel='Запустить проверку';
  const [first,second]=quick.state.nodes;
  const third={id:'e'.repeat(64),name:'Япония',test:{latency:300}};
  quick.state.nodes.push(third);
  qv.scope='all';qv.tests={latency:true};
  let quickReads=0, partial;
  quick.hooks.request=(kind,args)=>{
    if(kind!=='status'||!args[0])return;
    if(++quickReads===1) {
      quick.state.batch={...quick.state.batch,state:'running',done:2,latency:{[first.id]:247,[second.id]:null}};
    } else {
      partial=qv.dashboard.children[0];
      quick.state.batch={...quick.state.batch,state:'finished',done:3,latency:{[first.id]:247,[second.id]:null,[third.id]:380}};
      first.test.latency=247;third.test.latency=380;
      Object.assign(second.test,{latency_error:'latency_failed',latency_at:1,latency_stale:false});
    }
  };
  await button(qt,quickLabel).attrs.click();
  const quickBatches=quick.requests.filter(r=>r.method==='batch');
  assert.equal(quickBatches.length,1);
  assert.deepEqual(quickBatches[0].args.slice(0,3),[[first.id,second.id,third.id],['latency'],0]);
  assert.ok(text(partial).includes('Проверено 2 из 3'));
  const partialCards=walk(partial).filter(n=>n.tag==='article');
  assert.ok(text(partialCards[0]).includes('247 мс'));
  assert.ok(text(partialCards[1]).includes('Замер не удался'));
  assert.ok(text(partialCards[2]).includes('Проверяется…'));
  assert.ok(!text(partialCards[2]).includes('300 мс'));
  assert.equal(button(partial,quickLabel),undefined);assert.ok(button(partial,'Остановить'));
  assert.equal(walk(partial).find(n=>n.tag==='progress').attrs.value,2);
  assert.ok(text(qt).includes('Замер не удался'));
  assert.ok(text(qt).includes('380 мс'));
  assert.ok(!walk(qt).some(n=>n.tag==='progress'));
  assert.equal(quick.modal.tree,undefined);
  // Never increase the traffic cap beyond the amount displayed before a click.
  v.tests={speed:true};h.requests.length=0;
  h.hooks.request=kind=>{if(kind==='status')h.state.speed_bytes=5000000;};
  await button(tree,'Запустить проверку').attrs.click();
  assert.equal(h.modal.tree,null);
  assert.equal(h.requests.filter(r=>r.method==='batch').length,0);
  assert.match(text(tree), /Лимит трафика увеличился/);
  await button(tree,'Запустить проверку').attrs.click();
  assert.equal(h.requests.filter(r=>r.method==='batch').length,1);
  assert.equal(h.requests.find(r=>r.method==='batch').args[2],5000000);
  // Missing cap still blocks speed at dispatch.
  h.requests.length=0;
  h.hooks.request=kind=>{if(kind==='status')h.state.speed_bytes=null;};
  await button(tree,'Запустить проверку').attrs.click();
  assert.ok(!h.requests.some(r=>r.method==='batch'));
  assert.ok(text(tree).includes('Лимит трафика неизвестен'));
  delete h.hooks.request;
  h.state.speed_bytes=4194304;
  // Short complete samples remain numeric and are labelled.
  h.state.nodes[0].test.short_sample=true;await h.polls[0]();
  assert.ok(text(tree).includes('4,5 Мбит/с'));assert.ok(text(tree).includes('короткая выборка'));
  h.state.nodes[0].test.speed_stale=true;h.state.nodes[0].test.latency_stale=true;h.state.nodes[0].test.latency_at=1;
  await h.polls[0]();assert.ok(!text(tree).includes('4,5 Мбит/с'));assert.ok(text(tree).includes('Устарела'));
  const writeButtons=tree=>walk(tree).filter(n=>n.tag==='button' && n.attrs['aria-label']!=='Закрыть' &&
    n.attrs.class!=='stk-open-server' &&
    !['Обновить список','Показать аптайм','?','Фильтры и вид','Замеры','Замеры · скорость','Почему выбран?','История','Ресурсы и отчёт'].includes(text(n).trim()));
  h.state.busy=true;await h.polls[0]();assert.ok(writeButtons(tree).every(n=>n.disabled));
  const ro=env(false),rv=ro.load('dashboard'),rt=rv.render(await rv.load());
  assert.ok(writeButtons(rt).every(n=>n.disabled));
  const readPanel=openInfo(walk(rt).find(n=>n.tag==='article'));
  assert.equal(writeButtons(readPanel).length,0);
  readPanel.close();
  assert.equal(autoCheckbox(rt).disabled,true,'read-only users cannot change the selection mode');
  const reports=[];
  ro.hooks.uptime=(start,end)=>new Promise((resolve,reject)=>reports.push({start,end,resolve,reject}));
  const reportPanel=walk(rt).find(n=>n.tag==='details'&&text(n.children[0])==='Аптайм серверов');
  const dates=walk(reportPanel).filter(n=>n.attrs.type==='date');
  const showReport=button(reportPanel,'Показать аптайм');
  dates[0].value='2026-10-01';dates[1].value='2026-10-02';
  const initialReport=showReport.attrs.click();
  showReport.attrs.click();
  assert.equal(reports.length,1,'duplicate clicks must reuse the active uptime request');
  dates[0].value='2026-10-02';
  showReport.attrs.click();
  dates[1].value='2026-10-03';
  showReport.attrs.click();
  showReport.attrs.click();
  assert.equal(reports.length,1,'only one uptime request may be active');
  reports[0].reject(new Error('timeout'));
  await new Promise(setImmediate);
  assert.equal(reports.length,2,'only the latest requested range is sent');
  assert.equal(+reports[1].start,new Date(2026,9,2).getTime()/1000);
  assert.equal(+reports[1].end,new Date(2026,9,4).getTime()/1000);
  assert.ok(text(reportPanel).includes('Загрузка…'),'the obsolete failure must not replace loading');
  assert.ok(ro.requests.filter(r=>r.method==='uptime').every(r=>r.nobatch===true),'uptime must not delay batched status calls');
  const literalName='<b>Метка</b>';
  reports[1].resolve({ok:true,start:+reports[1].start,end:+reports[1].end,untracked:743,truncated:true,
    rows:[{name:literalName,used:120,up:95,down:10,unknown:15,uptime:90.48}]});
  await initialReport;
  const cell=walk(reportPanel).find(n=>n.tag==='td'&&text(n)===literalName);
  assert.ok(cell?.textNodes,'LuCI must receive untrusted names as text nodes');
  assert.ok(text(reportPanel).includes('За часть периода нет данных.'));
  const busyReport=showReport.attrs.click();
  dates[1].value='2026-10-04';
  showReport.attrs.click();
  dates[1].value='2026-10-03';
  showReport.attrs.click();
  reports[2].resolve({ok:false,error:'history_busy'});
  await busyReport;
  assert.equal(reports.length,3,'choosing the in-flight range clears the queued range');
  assert.ok(text(reportPanel).includes('Отчёт уже рассчитывается'));
  const retryReport=showReport.attrs.click();
  reports[3].resolve({ok:false,error:'invalid_range'});
  await retryReport;
  assert.ok(text(reportPanel).includes('Проверьте даты отчёта'));
  const empty=env(),ev=empty.load('dashboard');empty.state.nodes=[];
  assert.ok(button(ev.render(await ev.load()),quickLabel).disabled);
  // Busy failure belongs to this token, and old receipts cannot finish a new job.
  const busy=env(),bv=busy.load('dashboard');bv.render(await bv.load());
  busy.hooks.request=kind=>{if(kind==='status'&&busy.state.batch)busy.state.batch={...busy.state.batch,state:'failed',error:'busy',done:0};};
  await bv.runTests(busy.state.nodes.map(n=>n.id),['latency']);
  assert.ok(bv.progress.message.includes('busy'));assert.equal(bv.running,false);
  const cancel=env(),cv=cancel.load('dashboard');cv.render(await cv.load());let reads=0;
  cancel.hooks.request=kind=>{
    if(kind==='status'&&cancel.state.batch) {
      if(++reads===1) {cancel.state.batch.state='running';cv.stopTests();}
      else cancel.state.batch.state='cancelled';
    }
  };
  await cv.runTests(cancel.state.nodes.map(n=>n.id),['latency','service']);
  assert.equal(cancel.requests.filter(r=>r.method==='cancel').length,1);
  assert.equal(cancel.requests.filter(r=>r.method==='batch').length,1);
  assert.ok(cv.progress.message.includes('остановлена'));
  // The token still controls a running batch after a transient RPC failure.
  const interrupted=env(), iv=interrupted.load('dashboard'), it=iv.render(await iv.load());
  let misses=0;
  interrupted.hooks.status=token=>{
    if(!token)return interrupted.state;
    if(++misses===1)throw new Error('timeout');
    if(misses===2)return {};
    if(misses===3){
      assert.ok(button(it,'Остановить'),'stop control survives lost status');
      button(it,'Остановить').attrs.click();
      interrupted.state.batch.state='running';
    } else interrupted.state.batch.state='cancelled';
    return interrupted.state;
  };
  await button(it,'Запустить проверку').attrs.click();
  const dispatched=interrupted.requests.filter(r=>r.method==='batch');
  assert.equal(dispatched.length,1);
  assert.deepEqual(interrupted.requests.filter(r=>r.method==='cancel').map(r=>r.args),[[dispatched[0].args[3]]],
    'transient failure must preserve cancellation for the original token');
  assert.match(text(it),/остановлена/);
  const lostReply=env(), launchReplyView=lostReply.load('dashboard');launchReplyView.render(await launchReplyView.load());
  lostReply.hooks.request=(kind,args)=>{
    if(kind==='batch'){
      lostReply.state.batch={token:args[3],state:'finished',done:2,total:2};
      throw new Error('RPC connection lostReply');
    }
  };
  await launchReplyView.runTests(lostReply.state.nodes.map(n=>n.id),['latency']);
  assert.equal(lostReply.requests.filter(r=>r.method==='batch').length,1);
  assert.match(launchReplyView.progress.message,/завершена/);
  // Compact polling must not rebuild every server card for a progress counter.
  const compact=env(), compactView=compact.load('dashboard');
  compact.state.progress_supported=true;
  const compactTree=compactView.render(await compactView.load());
  let runs=0, firstCard, midway, repeated;
  compact.hooks.progress=token=>{
    runs++;
    const card=walk(compactTree).find(n=>n.tag==='article');
    if(runs===1)firstCard=card;
    if(runs===2)midway={card,label:text(compactTree),bar:walk(compactTree).find(n=>n.tag==='progress')};
    if(runs===3)repeated=walk(compactTree).find(n=>n.tag==='progress');
    return {batch:{token,state:runs<3?'running':'finished',done:runs<3?1:2,total:2}};
  };
  await compactView.runTests(compact.state.nodes.map(n=>n.id),['speed']);
  assert.match(midway.label,/Проверено 1 из 2/);
  assert.equal(midway.bar.attrs.value,1);
  assert.equal(midway.card,firstCard,'compact speed updates preserve server cards');
  assert.equal(repeated,midway.bar,'an identical receipt leaves the progress bar untouched');
  assert.match(text(compactTree),/Проверено 2 из 2/);
  // A latency result may arrive before the first server finishes its other tests.
  const live=env(), liveView=live.load('dashboard');
  live.state.progress_supported=true;
  const liveTree=liveView.render(await liveView.load()), seen=[];
  const pollTimes=[];
  live.hooks.time=(kind,at)=>{if(kind==='progress')pollTimes.push(at);};
  live.hooks.progress=token=>{
    seen.push(walk(liveTree).find(n=>n.tag==='article'));
    const latency=seen.length>1 ? {[live.state.nodes[0].id]:123} : {};
    return {batch:{token,state:seen.length<4?'running':'finished',done:0,total:2,latency}};
  };
  await liveView.runTests(live.state.nodes.map(n=>n.id),['latency','service']);
  assert.deepEqual(pollTimes.map(t=>t-pollTimes[0]),[0,600,1000,2000],'extra compact latency poll before the normal cadence');
  assert.match(text(seen[1]),/Проверяется/);
  assert.match(text(seen[2]),/123 мс/);
  assert.equal(seen[3],seen[2],'identical compact latency results do not replace the cards');
  const receipts=env(), receiptsView=receipts.load('dashboard'), receiptsTree=receiptsView.render(await receiptsView.load());
  receipts.state.progress_supported=true;
  receipts.hooks.progress=token=>({batch:{token,state:'finished',done:2,total:2}});
  receipts.hooks.status=token=>{
    if(token)Object.assign(receipts.state.batch,{successful:0,skipped:2,failed:0,remaining:0,
      errors:Object.fromEntries(receipts.state.nodes.map(n=>[n.id,{speed:'speed_cooldown'}]))});
    return receipts.state;
  };
  await receiptsView.runTests(receipts.state.nodes.map(n=>n.id),['speed']);
  const receiptCalls=receipts.requests.filter(r=>r.method==='progress'||r.method==='status'&&r.args[0]);
  assert.deepEqual(receiptCalls.map(r=>r.method),['progress','status'],'a full refresh follows a terminal receipt');
  assert.match(text(receiptsTree),/Пропущено: 2/);
  assert.doesNotMatch(text(receiptsTree),/Проверено 2 из 2/,'skipped probes cannot be reported as measured');
  const previous=walk(receiptsTree).find(n=>n.tag==='article');
  assert.match(text(previous),/Пропущен.*4,5 Мбит\/с/,'previous speed is not a new sample');
  const receiptTest = receipts.state.nodes[0].test;
  receiptTest.speed_stale = true;
  await receipts.polls[0]();
  const skipPanel=openInfo(walk(receiptsTree).find(n=>n.tag==='article'));
  assert.doesNotMatch(text(skipPanel),/1 МиБ за 2 с/,'skipped download has no new sample');
  assert.match(text(receiptsTree),/Между замерами нужна пауза в минуту/,'cooldown follows the node across a profile change');
  Object.assign(receiptTest,{speed_stale:false,at:990,mbps:71});
  await receipts.polls[0]();
  assert.doesNotMatch(text(walk(receiptsTree).find(n=>n.tag==='article')),/пауза в минуту|Пропущен/,'a new download replaces the skip');
  receipts.hooks.status=token=>{
    if(token)Object.assign(receipts.state.batch,{successful:1,skipped:0,failed:1,remaining:2,state:'failed',error:'batch_timeout'});
    return receipts.state;
  };
  await receiptsView.runTests(receipts.state.nodes.map(n=>n.id),['latency','service']);
  assert.match(text(receiptsTree),/Всего замеров 4.*Успешно: 1.*Ошибок: 1.*Не запущено: 2/);
  assert.doesNotMatch(text(receiptsTree),/batch_timeout/);
  const retry=env(), retryView=retry.load('dashboard'), retryTree=retryView.render(await retryView.load());
  const retryIds=retry.state.nodes.map(n=>n.id), firstId=retryIds[0];
  retry.hooks.status=token=>{
    if(token)retry.state.batch.errors={[firstId]:{latency:'transfer_timeout'}};
    return retry.state;
  };
  await retryView.runTests(retryIds,['latency']);
  openInfo(walk(retryTree).find(n=>n.tag==='article'));
  assert.match(text(retryTree),/Истекло время ожидания данных/);
  retry.hooks.status=token=>{
    if(token){
      Object.assign(retry.state.nodes[0].test,{latency:55,latency_http_status:204});
      Object.assign(retry.state.batch,{state:'failed',error:'batch_timeout',done:1,successful:1,
        remaining:1,latency:{[firstId]:55},errors:{}});
    }
    return retry.state;
  };
  await retryView.runTests(retryIds,['latency']);
  assert.match(text(retryTree),/55 мс.*HTTP\s204/);
  assert.doesNotMatch(text(retryTree),/Истекло время ожидания данных/,'new success in a partial batch replaces the old failure');
  const details=env(),dv=details.load('dashboard');
  details.state.service_name='Рабочая почта';
  const sample=details.state.nodes[0].test;
  Object.assign(sample,{latency_method:'isolated',latency_at:300,at:400,speed_stale:true,speed_expired:true,
    service_ok_at:460,service:{ok:false,error:'tls_failed',curl_code:35,http_status:0,at:500}});
  details.state.control={ok:true,at:600,delay:127};
  details.state.policy.auto_select_hour='4';
  const detailsTree=dv.render(await dv.load());
  const info=walk(detailsTree).find(n=>n.tag==='article');
  assert.deepEqual(walk(info).filter(n=>n.tag==='dt').map(text),['Задержка','Скорость']);
  assert.doesNotMatch(text(info),/Рабочая почта|Недоступен|9 мин назад/);
  const serviceDetails=openInfo(info);
  assert.match(text(serviceDetails),/Рабочая почта Недоступен.*TLS.*curl 35.*Успех · 9 мин назад/);
  const stamp=seconds=>new Date(seconds*1000).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
  for(const time of [300,400,500])assert.ok(text(serviceDetails).includes(stamp(time)), 'each test has its own timestamp');
  assert.match(text(serviceDetails),/HTTPS GET/); assert.match(text(serviceDetails),/TLS/); assert.match(text(serviceDetails),/curl 35/);
  assert.doesNotMatch(text(serviceDetails),/HTTP 0/);
  assert.match(text(serviceDetails),/4,5 Мбит\/с.*устарел/);
  assert.ok(text(detailsTree).includes('127 мс'));
  await button(detailsTree,'Почему выбран?').attrs.click();
  assert.ok(text(details.modal.tree).includes(new Date(600000).toLocaleString('ru-RU')));
  assert.doesNotMatch(text(serviceDetails),/127 мс/,'control observation must stay separate');
  button(detailsTree,'?').attrs.click();
  assert.match(text(details.modal.tree),/04:00–04:59/);
  await walk(serviceDetails).find(n=>n.attrs['data-measure']==='service').attrs.click();
  assert.deepEqual(details.requests.find(r=>r.method==='batch').args.slice(0,2),[[details.state.nodes[0].id],['service']]);
  dv.picks=new Set(details.state.nodes.map(n=>n.id));
  dv.compact=true;
  dv.redraw();
  const serviceCell=walk(detailsTree).find(n=>n.attrs['data-title']==='Рабочая почта');
  assert.match(text(serviceCell),/Недоступен Успех · 9 мин назад/);
  assert.match(text(walk(detailsTree).find(n=>n.attrs.class==='stk-compare')),/Рабочая почта Недоступен Успех · 9 мин назад/);
  const quality=env(), q=quality.load('dashboard');
  quality.state.speed_bytes=16777216;
  quality.state.quality_upload_enabled=true;
  const qualityTree=q.render(await q.load());
  walk(qualityTree).find(n=>n.attrs.id==='stk-search').attrs.input({target:{value:'no matching servers'}});
  assert.match(text(qualityTree),/К проверке 0 из 2/,'server filter excludes all batch targets');
  const startQuality=()=>button(qualityTree,'Сравнить каналы').attrs.click();
  startQuality();
  assert.match(text(quality.modal.tree),/24 МиБ/);assert.match(text(quality.modal.tree),/2 МиБ/);
  assert.equal(quality.requests.filter(r=>r.method==='quality').length,0,'opening the panel does not start a transfer');
  button(quality.modal.tree,'Отмена').attrs.click();
  assert.equal(quality.modal.tree,null);
  startQuality();
  quality.state.nodes[0].selected=false;quality.state.nodes[1].selected=true;
  await button(quality.modal.tree,'Начать диагностику').attrs.click();
  assert.equal(quality.requests.filter(r=>r.method==='quality').length,0,'a new active server needs new consent');
  startQuality();
  assert.doesNotMatch(text(quality.modal.tree),/длинная загрузка/,'legacy backend');
  const uploadChoice=walk(quality.modal.tree).find(n=>n.attrs.type==='checkbox');
  assert.ok(!uploadChoice.attrs.checked,'upload is opt-in');
  uploadChoice.checked=true;
  quality.hooks.request=(kind,args)=>{
    if(kind==='quality'){
      const data={at:700,ping:{avg_ms:32,jitter_ms:3,loss_pct:0,loaded_ms:86,loaded_samples:2},
        direct:{delay_ms:81,mbps:72,samples:3,min_mbps:62,max_mbps:74,short_samples:1,upload_mbps:9},
        proxy:{delay_ms:145,samples:0,error:'connect_failed',upload_error:'upload_failed'}};
      quality.state.batch={kind,token:args[1],state:'finished',done:1,total:1,quality:data};
      quality.state.quality=data;
    }
  };
  await button(quality.modal.tree,'Начать диагностику').attrs.click();
  const qualityRPC=quality.requests.filter(r=>r.method==='quality');
  assert.equal(qualityRPC.length,1);assert.match(qualityRPC[0].args[1],/^[a-f0-9]{64}$/);
  assert.deepEqual(qualityRPC[0].args,[quality.state.nodes[1].id,quality.state.batch.token,16777216,true]);
  assert.match(text(qualityTree),/72 Мбит\/с/);assert.match(text(qualityTree),/9 Мбит\/с/);
  assert.match(text(qualityTree),/86 мс/);assert.match(text(qualityTree),/0 %/);assert.match(text(qualityTree),/3 мс/);
  assert.doesNotMatch(text(qualityTree),/connect_failed|upload_failed|NaN/);
  assert.doesNotMatch(text(qualityTree),/Серия неполная|По одному замеру|различалась вдвое|с тайм-аутом/);
  quality.state.quality.proxy={samples:2,planned:3,mbps:12,min_mbps:8,max_mbps:16,wide_spread:true,
    time_limited_samples:1,error:'transfer_timeout'};
  await quality.polls[0]();
  assert.match(text(qualityTree),/8–16 Мбит\/с.*2 из 3.*Учтено загрузок с тайм-аутом 1/);
  assert.match(text(qualityTree),/Серия неполная.*Скорость различалась вдвое или больше/);
  assert.doesNotMatch(text(qualityTree),/По одному замеру/);
  quality.state.quality.proxy={samples:1,planned:3,mbps:8,aggregate_mbps:8,wide_spread:false,
    time_limited_samples:0,error:'connect_failed'};
  await quality.polls[0]();
  assert.match(text(qualityTree),/Загрузка 8 Мбит\/с.*1 из 3.*Серия неполная.*По одному замеру нельзя оценить разброс/);
  assert.doesNotMatch(text(qualityTree),/различалась вдвое|с тайм-аутом|По сумме байтов/);
  quality.state.quality.stale=true; await quality.polls[0]();
  assert.doesNotMatch(text(qualityTree),/72 Мбит\/с/,'old result cannot be attributed to another profile');
  assert.ok(button(rt,'Сравнить каналы').disabled);
  quality.state.quality_long_supported=true;
  const longChoice=()=>walk(quality.modal.tree).find(n=>n.tag==='label'&&text(n).includes('Одна длинная')).children[0];
  const chooseLong=()=>{
    const choice=longChoice();
    assert.ok(!choice.checked,'long transfers require fresh consent');
    choice.checked=true;choice.attrs.change({target:choice});
  };
  startQuality();
  assert.match(text(quality.modal.tree),/три загрузки по 4 МиБ/);
  chooseLong();
  assert.match(text(quality.modal.tree),/одну загрузку до 8 МиБ/);
  assert.match(text(quality.modal.tree),/16 МиБ/);
  quality.state.quality_long_supported=false;
  await button(quality.modal.tree,'Начать диагностику').attrs.click();
  assert.equal(quality.requests.filter(r=>r.method==='quality').length,1,'never silently revert the plan');
  quality.state.quality_long_supported=true;
  quality.state.speed_bytes=1048576;
  startQuality();chooseLong();
  assert.match(text(quality.modal.tree),/одну загрузку до 3 МиБ/);
  assert.match(text(quality.modal.tree),/6 МиБ/);
  quality.state.speed_bytes=4194304;
  await button(quality.modal.tree,'Начать диагностику').attrs.click();
  assert.equal(quality.requests.filter(r=>r.method==='quality').length,1,'changed cap must block dispatch');
  quality.hooks.request=(kind,args)=>{
    if(kind!=='quality')return;
    const direct=args[4] ? {mbps:280,samples:1,planned:1,short_samples:1,aggregate_mbps:280,total_bytes:8388608,body_seconds:0.24}
      : {mbps:182.6,samples:3,planned:3,short_samples:3,aggregate_mbps:153.4,total_bytes:12582912,body_seconds:0.656};
    const data={at:701,extended:args[4],direct,proxy:{error:'connect_failed',samples:0},ping:{loaded_samples:1}};
    quality.state.batch={kind,token:args[1],state:'finished',done:1,total:1,quality:data};
    quality.state.quality=data;
  };
  startQuality();chooseLong();
  await button(quality.modal.tree,'Начать диагностику').attrs.click();
  assert.deepEqual(quality.requests.filter(r=>r.method==='quality').at(-1).args.slice(2),[4194304,false,true]);
  assert.match(text(qualityTree),/280 Мбит\/с/);
  assert.match(text(qualityTree),/1 из 1/);
  assert.match(text(qualityTree),/По одному замеру нельзя оценить разброс/);
  assert.doesNotMatch(text(qualityTree),/Серия неполная/);
  assert.doesNotMatch(text(qualityTree),/медиана|из 3|сумм/);
  assert.match(text(qualityTree),/короче 0,5 с/);
  startQuality();
  assert.ok(!longChoice().checked);
  await button(quality.modal.tree,'Начать диагностику').attrs.click();
  assert.deepEqual(quality.requests.filter(r=>r.method==='quality').at(-1).args.slice(2),[4194304,false,false]);
  assert.match(text(qualityTree),/медиана.*182,6 Мбит\/с.*153,4 Мбит\/с/);
  assert.match(text(qualityTree),/короче 0,5 с/);
  assert.match(text(qualityTree),/3 из 3/);
  const directButton='Измерить скорость без прокси';
  assert.ok(!button(qualityTree,directButton),'legacy backend has no direct probe');
  const raw=env(), directView=raw.load('dashboard');
  raw.state.quality_direct_supported=true;
  const directTree=directView.render(await directView.load());
  walk(directTree).find(n=>n.attrs.id==='stk-search').attrs.input({target:{value:'no matching servers'}});
  assert.match(text(directTree),/К проверке 0 из 2/,'filter excludes active from batch scope only');
  const openDirect=()=>button(directTree,directButton).attrs.click();
  const confirmDirect=()=>button(raw.modal.tree,'Начать замер').attrs.click();
  const launches=()=>raw.requests.filter(r=>r.method==='quality_direct'||r.method==='quality');
  openDirect();
  assert.match(text(raw.modal.tree),/4 МиБ.*0,5 с.*28 МиБ.*32 МиБ/);
  assert.equal(launches().length,0);
  button(raw.modal.tree,'Отмена').attrs.click();
  assert.equal(launches().length,0);
  for(const field of ['quality_direct_supported','speed_bytes','selection']){
    openDirect();
    if(field==='selection')raw.state.nodes.forEach(n=>n.selected=!n.selected);
    else raw.state[field]=field==='speed_bytes'?8388608:false;
    await confirmDirect();
    assert.equal(launches().length,0,'changed '+field+' blocks direct transfer');
    raw.state.quality_direct_supported=true;raw.state.speed_bytes=4194304;
    raw.state.nodes.forEach((n,i)=>n.selected=i===0);
    await raw.polls[0]();
  }
  const firstAttempt={bytes:4194304,seconds:0.1,mbps:335.54,short_sample:true,limit:'bytes'};
  raw.hooks.request=(kind,args)=>{
    if(kind!=='quality_direct')return;
    const data={at:702,direct_only:true,id:args[0],direct:{samples:2,attempts:[firstAttempt,
      {bytes:29360128,seconds:0.3,mbps:782.94,short_sample:true,limit:'bytes'}],aggregate_mbps:671.09,wide_spread:true}};
    raw.state.batch={kind:'quality',token:args[1],state:'finished',done:1,total:1,quality:data};
    raw.state.quality=data;
    throw new Error('lost reply');
  };
  openDirect();await confirmDirect();
  assert.equal(launches().length,1,'no retry after lost reply');
  assert.equal(launches()[0].method,'quality_direct');
  assert.deepEqual(launches()[0].args,[raw.state.nodes[0].id,raw.state.batch.token,4194304,33554432]);
  assert.match(text(directTree),/335,5 Мбит\/с.*4 МиБ за 100 мс.*782,9 Мбит\/с.*28 МиБ за 300 мс/);
  assert.match(text(directTree),/671,1 Мбит\/с/);
  assert.match(text(directTree),/короче 0,5 с/);
  assert.match(text(directTree),/вдвое или больше/);
  raw.state.quality.direct={samples:1,attempts:[firstAttempt,{error:'transfer_timeout'}],error:'transfer_timeout'};
  await raw.polls[0]();
  assert.match(text(directTree),/335,5 Мбит\/с.*Истекло время ожидания данных/);
  assert.doesNotMatch(text(directTree),/671,1 Мбит|transfer_timeout|NaN/);
  raw.state.quality.direct={samples:1,attempts:[{bytes:3145728,seconds:6,mbps:4.19,limit:'time'}]};
  await raw.polls[0]();
  assert.match(text(directTree),/3 МиБ за 6.?000 мс.*тайм-аут/);
  assert.doesNotMatch(text(directTree),/Загрузка 2|короче 0,5 с/);
  raw.state.quality.direct={error:'probe_start_failed'};
  await raw.polls[0]();
  assert.match(text(directTree),/Не удалось запустить проверку/);
  // Compatibility is per operation: an unknown version or unavailable generator
  // must not disable subscription fetch, Selector switching or measurements.
  const compatibility=env(), compatibilityView=compatibility.load('dashboard');
  compatibility.state.compatible=false;
  compatibility.state.compatibility={versions:{openwrt:'25.12.2',podkop:'0.7.14',sing_box:'1.12.17'},warnings:['untested_versions'],capabilities:{
    fetch:{available:true},monitoring:{available:true},selector:{available:true},switch:{available:true},
    apply:{available:false,reason:'generator_unavailable'},rollback:{available:false,reason:'rollback_unavailable'},
    recovery:{available:false,reason:'generator_unavailable'},measurement:{available:true}}};
  compatibility.state.preferred_id=compatibility.state.nodes[1].id;
  const compatibilityTree=compatibilityView.render(await compatibilityView.load());
  const byClass=(tree,key)=>walk(tree).filter(n=>n.attrs?.class?.split(' ').includes('stk-'+key));
  const servers=byClass(compatibilityTree,'server');
  assert.equal(button(servers[0],'Сделать предпочтительным').disabled,false);
  assert.equal(button(servers[1],'Переключиться').disabled,false);
  assert.ok(!walk(compatibilityTree).some(n=>n.tag==='summary'&&text(n)==='Совместимость'));
  assert.ok(!text(compatibilityTree).includes('Эта связка версий не проверена'));
  assert.ok(!walk(compatibilityTree).some(n=>n.tag==='summary'&&text(n)==='Диагностика'));
  assert.ok(!walk(compatibilityTree).some(n=>n.tag==='dt'&&text(n)==='Проверено'));
  assert.equal(button(compatibilityTree,'Проверить подписку').disabled,false);
  assert.equal(button(compatibilityTree,'Загрузить серверы из MAIN'),undefined);
  assert.equal(button(compatibilityTree,'Применить изменения').disabled,true);
  assert.equal(button(compatibilityTree,'Запустить проверку').disabled,false);
  await button(compatibilityTree,'Проверить подписку').attrs.click();
  assert.ok(compatibility.requests.some(r=>r.method==='fetch'));
  const applyCount=compatibility.requests.filter(r=>r.method==='apply_prepared').length;
  await compatibilityView.operation('apply_prepared','c'.repeat(64));
  assert.equal(compatibility.requests.filter(r=>r.method==='apply_prepared').length,applyCount);
  await compatibilityView.runTests(compatibility.state.nodes.map(n=>n.id),['latency']);
  assert.ok(compatibility.requests.some(r=>r.method==='batch'));
  compatibility.state.compatibility.capabilities.switch={available:false,reason:'api_unavailable'};
  compatibility.state.compatibility.capabilities.measurement={available:false,reason:'sing_box_unavailable'};
  await compatibility.polls[0]();
  assert.equal(button(compatibilityTree,'Переключиться').disabled,true);
  assert.equal(button(compatibilityTree,'Сделать предпочтительным').disabled,true);
  assert.equal(button(compatibilityTree,'Запустить проверку').disabled,true);
  assert.equal(button(compatibilityTree,'Проверить подписку').disabled,false);
  const batchesBefore=compatibility.requests.filter(r=>r.method==='batch').length;
  await compatibilityView.startTests(compatibility.state.nodes.map(n=>n.id),['latency']);
  await compatibilityView.runTests(compatibility.state.nodes.map(n=>n.id),['latency']);
  assert.equal(compatibility.requests.filter(r=>r.method==='batch').length,batchesBefore);
  const selectsBefore=compatibility.requests.filter(r=>r.method==='select').length;
  await compatibilityView.operation('select',compatibility.state.nodes[1].id);
  assert.equal(compatibility.requests.filter(r=>r.method==='select').length,selectsBefore);
  compatibility.state.downloaded_count=3;
  compatibility.state.fetch_path='system';
  const stageReasons={validation_failed:'sing-box отклонил подготовленную конфигурацию',
    generation_failed:'Не удалось подготовить конфигурацию Podkop',
    generated_nodes_mismatch:'Генератор изменил список серверов',routing_changed:'Подготовленная конфигурация меняет защищённые маршруты',
    state_conflict:'Состояние Toolkit расходится с конфигурацией Podkop',operation_failed:'Не удалось выполнить операцию'};
  for (const [reason,label] of Object.entries(stageReasons)) {
    compatibility.state.fetch_stage_error=reason;
    await compatibility.polls[0]();
    const notice=walk(compatibilityTree).find(n=>n.attrs.class==='stk-notice');
    assert.ok(text(notice).includes('Серверов в новой подписке: 3. В текущем списке: 2.'));
    assert.ok(text(notice).includes(label));
    assert.equal(button(compatibilityTree,'Проверить подписку').disabled,false);
  }
  compatibility.state.pending=false;
  await compatibility.polls[0]();
  assert.ok(!text(compatibilityTree).includes('Нет готового обновления'));
  assert.ok(!text(compatibilityTree).includes('Кандидат Нет'));
  assert.ok(!text(compatibilityTree).includes('Путь загрузки'));
  assert.ok(!JSON.stringify(compatibilityTree).includes('innerHTML'));
  const groups=env();
  groups.state.nodes[0].source_group=1;
  groups.state.nodes[1].source_group=2;
  const groupedView=groups.load('dashboard');
  const groupedTree=groupedView.render(await groupedView.load());
  const sections=walk(groupedTree).filter(node=>node.tag==='section'&&node.attrs.class==='stk-source');
  assert.equal(sections.length,2,'two imported subscriptions have their own sections');
  assert.ok(text(sections[0]).includes('Подписка 1')&&text(sections[0]).includes(groups.state.nodes[0].name));
  assert.ok(text(sections[1]).includes('Подписка 2')&&text(sections[1]).includes(groups.state.nodes[1].name));
  const groupRequests=[];
  groupedView.runTests=(ids,kinds)=>groupRequests.push({ids:[...ids],kinds:[...kinds]});
  const groupScope=walk(groupedTree).find(node=>node.attrs.id==='stk-test-scope');
  assert.ok(groupScope,'a single measurement panel can select the subscription');
  assert.deepEqual(groupScope.children.map(o=>text(o)),['Все серверы','Только активный','Подписка 1','Подписка 2']);
  assert.ok(!button(groupedTree,'Проверить задержку всех серверов'));
  assert.ok(!walk(groupedTree).some(node=>node.attrs.class?.includes('stk-source-actions')));
  const launchGroup=button(groupedTree,'Запустить проверку');
  groupScope.attrs.change({target:{value:'source-1'}});
  groupedView.tests={latency:true};
  launchGroup.attrs.click();
  groupScope.attrs.change({target:{value:'source-2'}});
  groupedView.tests={latency:true,speed:true};
  launchGroup.attrs.click();
  assert.deepEqual(groupRequests,[
    {ids:[groups.state.nodes[0].id],kinds:['latency']},
    {ids:[groups.state.nodes[1].id],kinds:['latency','speed']}
  ]);
  const sorter=env();
  sorter.state.nodes=[
    {id:'a'.repeat(64),name:'Лучший сервер',source_group:2,test:{latency:50,mbps:120}},
    {id:'b'.repeat(64),name:'Лучший сервер',source_group:1,selected:true,test:{latency:400,mbps:80}},
    {id:'c'.repeat(64),name:'Лучший сервер',source_group:1,test:{latency:200,mbps:20}},
    {id:'d'.repeat(64),name:'Устаревший',source_group:1,test:{latency:10,latency_stale:true,mbps:100,speed_stale:true}}
  ];
  const sorterView=sorter.load('dashboard'), sorterTree=sorterView.render(await sorterView.load());
  const cardNames=()=>walk(sorterTree).filter(node=>node.tag==='article'&&node.attrs.class?.includes('stk-server'))
    .map(node=>text(node.children[0]));
  const chooseSort=value=>{
    const select=walk(sorterTree).find(n=>n.attrs.id==='stk-server-sort');
    assert.ok(select,'the server dashboard offers a sort selector');
    select.attrs.change({target:{value}});
  };
  sorter.state.nodes[2].quarantine_until=2000;
  Object.assign(sorter.state.nodes[3].test,{latency_expired:true,speed_expired:true});
  chooseSort('latency');
  assert.ok(walk(sorterTree).find(n=>n.attrs.id==='stk-pin').attrs.disabled);
  assert.deepEqual(cardNames(),['Устаревший','№1 Лучший сервер','№3 Лучший сервер','№2 Лучший сервер'],
    'visible latencies sort globally across groups, pin and quarantine');
  chooseSort('speed');
  assert.deepEqual(cardNames(),['№1 Лучший сервер','Устаревший','№2 Лучший сервер','№3 Лучший сервер']);
  Object.assign(sorter.state.nodes[3].test,{latency_expired:false,speed_expired:false});
  chooseSort('speed');
  assert.equal(cardNames().at(-1),'Устаревший','hidden metrics cannot win');
  chooseSort('subscription');
  assert.equal(cardNames()[0],'№2 Лучший сервер');
  walk(sorterTree).find(n=>n.attrs.id==='stk-pin').attrs.change({target:{checked:false}});
  assert.deepEqual(sorter.state.nodes.map(node=>node.id),['a','b','c','d'].map(char=>char.repeat(64)),
    'display sort never changes original order');
  chooseSort('subscription');
  const defaultSort=walk(sorterTree).find(node=>node.tag==='option'&&node.attrs.value==='subscription');
  assert.equal(text(defaultSort),'Текущий порядок');
  const sorterSettings=sorter.load('settings');
  sorterSettings.render(await sorterSettings.load());
  const exclusionLabels=new Map(sorter.options.find(o=>o.name==='automatic_excluded_ids').values);
  assert.deepEqual(cardNames().filter(label=>label.includes('Лучший сервер')),
    [1,2,0].map(index=>exclusionLabels.get(sorter.state.nodes[index].id)),
    'dashboard and exclusions use the same visible labels for identical names');
  const unknown=structuredClone(groups.state.nodes[0]);unknown.source_group=null;unknown.name='Старый профиль';
  groups.state.nodes.push(unknown);await groups.polls[0]();
  assert.ok(text(groupedTree).includes('Без указания подписки'));
  groups.state.nodes=groups.state.nodes.filter(n=>n.source_group!==2);
  groups.state.nodes.find(n=>n.source_group===1).source_group=2;
  await groups.polls[0]();
  launchGroup.attrs.click(); // Simulate a click before a deferred redraw updates the old DOM.
  assert.equal(groupRequests.length,2,'old controls cannot dispatch a different subscription');
  assert.equal(button(groupedTree,'Запустить проверку').disabled,true,'a reused source number never silently measures another subscription');

  const mirror=env();
  const [a,b]=mirror.state.nodes;
  const shared={id:'d'.repeat(64),name:'Зеркало',source_group:1};
  a.source_group=1;b.source_group=2;
  mirror.state.nodes.push(shared);
  const mirrorView=mirror.load('dashboard'), mirrorTree=mirrorView.render(await mirrorView.load());
  const mirrorScope=walk(mirrorTree).find(node=>node.attrs.id==='stk-test-scope');
  mirrorScope.attrs.change({target:{value:'source-1'}});
  mirror.state.nodes=[b,shared];b.source_group=1;
  await mirror.polls[0]();
  assert.ok(button(mirrorTree,'Запустить проверку').disabled,'a shared mirror never validates a recycled source number');
  // Browser-local preferences and selection survive redraws, unlike transient DOM checkboxes.
  const savedMarks=new Map(), storage={getItem:k=>savedMarks.get(k),setItem:(k,v)=>savedMarks.set(k,v)};
  const list=env(true,storage);
  const local=(letter,name,latency,test={})=>({id:letter.repeat(64),name,source_group:1,
    test:{latency_method:'isolated',latency,latency_at:900,latency_stale:false,...test}});
  const alpha={...local('1','[SE] Альфа',60),selected:true};
  const beta={...local('2','🇱🇻 Бета',20,{short_sample:true,mbps:480,at:990}),source_group:2};
  const activeError=local('3','[DE] Гамма',null,{latency_error:'tls_failed',latency_ok_at:700,
    error:'unexpected_http_status',http_status:403});
  const inactive=local('4','Дельта',1,{latency_stale:true,latency_expired:true});
  const clash=local('5','Эпсилон',2,{latency_method:'clash'});
  const spare=local('6','[SE] Зета',36),skip=local('7','[SE] Тета',3);
  list.state.nodes=[inactive,beta,activeError,alpha,clash,spare,skip];
  const lv=list.load('dashboard'), lt=lv.render(await lv.load());
  const selectControl=(key,value)=>walk(lt).find(n=>n.attrs.id==='stk-'+key).attrs.change({target:{value}});
  const check=(node,checked)=>node.attrs.change({target:{checked}});
  const forServer=(key,name)=>byClass(lt,key).find(n=>n.attrs['aria-label'].includes(name));
  const pick=name=>check(forServer('pick',name),true);
  const card=name=>byClass(lt,'server').find(n=>text(n).includes(name));
  const batchesOf=run=>run.requests.filter(r=>r.method==='batch').map(r=>r.args.slice(0,3));
  // The source filter and the scope picker use the same ordinal. Neither may
  // silently follow a different set of IDs when subscription order changes.
  for (const partial of [false,true]) {
    const filter=env(), view=filter.load('dashboard');
    filter.state.nodes=[alpha,beta,spare];
    const tree=view.render(await view.load());
    const choose=()=>walk(tree).find(n=>n.attrs.id==='stk-source-filter').attrs.change({target:{value:'1'}});
    view.tests={speed:true};choose();
    const launch=button(tree,'Запустить проверку');
    assert.match(text(tree),/всего до 8 МиБ/);
    filter.state.nodes=partial?[alpha,beta,skip]:[...filter.state.nodes].map(n=>({...n,source_group:3-n.source_group}));
    await filter.polls[0]();
    assert.ok(button(tree,'Запустить проверку').disabled,'recycled source filter requires reselection');
    assert.ok(button(tree,'Выбрать тройку для замера скорости').disabled);
    await launch.attrs.click();
    assert.equal(batchesOf(filter).length,0);
    choose();
    await button(tree,'Запустить проверку').attrs.click();
    assert.deepEqual(batchesOf(filter)[0][0],partial?[alpha.id,skip.id]:[beta.id]);
  }
  {
    const h=env(), view=h.load('dashboard');
    h.state.nodes=[alpha,beta,spare];
    const tree=view.render(await view.load());
    const source=()=>walk(tree).find(n=>n.attrs.id==='stk-test-scope');
    source().attrs.change({target:{value:'source-1'}});
    h.state.nodes=[alpha,beta,skip];
    await h.polls[0]();
    assert.ok(button(tree,'Выбрать тройку для замера скорости').disabled,'changed membership disables shortlist too');
    source().attrs.change({target:{value:'source-1'}});
    assert.ok(!button(tree,'Выбрать тройку для замера скорости').disabled);
    button(tree,'Выбрать тройку для замера скорости').attrs.click();
    assert.deepEqual([...view.picks],[skip.id,alpha.id],'shortlist respects the chosen subscription');
  }
  // Two open tabs can edit different fields of the same mark before either
  // receives the other's storage event. The final preflight also rereads marks.
  {
    const events=new EventTarget(),saved=new Map(),api={getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)};
    const tabs=env(true,api), first=tabs.load('dashboard'),second=tabs.load('dashboard');
    const originalWindow=globalThis.window;
    globalThis.window=events;
    try {
      first.render(await first.load());
      const tree=second.render(await second.load());
      const [one,two]=tabs.state.nodes;
      first.setMark(one,'exclude',true);
      second.setMark(one,'favorite',true);
      second.setMark(two,'alias','Вторая вкладка');
      const reopened=tabs.load('dashboard');
      reopened.render(await reopened.load());
      assert.equal(reopened.marks.get(one.id).exclude,true,'star must not erase a concurrent exclusion');
      assert.equal(reopened.marks.get(one.id).favorite,true);
      first.setMark(two,'exclude',true);
      assert.equal(first.serverName(two),'Вторая вкладка');
      await button(tree,'Запустить проверку').attrs.click();
      assert.equal(batchesOf(tabs).length,0,'exclusion before dispatch requires a new review');
      assert.ok(button(tree,'Запустить проверку').disabled);
      first.setMark(one,'exclude',false);
      events.dispatchEvent(Object.assign(new Event('storage'),{key:[...saved.keys()][0]}));
      assert.match(text(tree),/К проверке 1 из 2/);
      await button(tree,'Запустить проверку').attrs.click();
      assert.deepEqual(batchesOf(tabs)[0][0],[one.id]);
    } finally {
      if(originalWindow===undefined)delete globalThis.window;
      else globalThis.window=originalWindow;
    }
  }
  assert.equal(byClass(lt,'server').length,7);
  assert.match(text(byClass(lt,'server')[0]),/Альфа/,'pin also brings the active subscription first');
  assert.match(text(card('Гамма')),/Сбой TLS.*Успех · 5 мин назад.*HTTP 403/);
  assert.match(text(card('Бета')),/короткая выборка.*Успех · только что/);
  forServer('star','Бета').attrs.click();
  const betaPanel=openInfo(card('Бета'));
  walk(betaPanel).find(n=>n.attrs['aria-label']==='Переименовать сервер').attrs.click();
  const alias=walk(betaPanel).find(n=>n.attrs.id==='stk-server-alias');
  alias.value='  <b>Другой</b>  ';
  walk(betaPanel).find(n=>n.attrs['aria-label']==='Сохранить название').attrs.click();
  assert.ok(walk(lt).some(n=>n.tag==='h5'&&text(n)==='<b>Другой</b>'&&n.textNodes));
  assert.match(text(betaPanel),/В подписке · 🇱🇻 Бета/);
  betaPanel.close();
  check(byClass(openInfo(card('Тета')),'exclude')[0],true);
  const restoredList=list.load('dashboard'),fresh=restoredList.render(await restoredList.load());
  assert.equal(byClass(fresh,'star').filter(n=>n.attrs['aria-pressed']==='true').length,1);
  assert.match(text(fresh),/Другой/);
  assert.match(text(fresh),/Вне групповых замеров/);
  selectControl('source-filter','2');
  assert.equal(byClass(lt,'server').length,2);
  assert.match(text(card('Альфа')),/Вне фильтра/);
  assert.match(text(lt),/К проверке 1 из 7/);
  selectControl('source-filter','');
  selectControl('country','LV');
  assert.match(text(lt),/К проверке 1 из 7/);
  selectControl('country','SE');
  assert.match(text(lt),/К проверке 2 из 7/,'excluded profiles are omitted from bulk checks');
  selectControl('country','');
  selectControl('availability','error');
  assert.match(text(lt),/К проверке 1 из 7/);
  assert.ok(card('Гамма'));
  selectControl('availability','unknown');
  assert.ok(card('Дельта')&&!card('Гамма'));
  selectControl('availability','');
  const search=value=>walk(lt).find(n=>n.attrs.id==='stk-search').attrs.input({target:{value}});
  search('ДРУГОЙ');assert.match(text(lt),/К проверке 1 из 7/);
  search('Бета');assert.match(text(lt),/К проверке 1 из 7/);
  search('');
  pick('Гамма');pick('Другой');
  selectControl('view','table');
  assert.equal(byClass(lt,'list').length,2);
  assert.match(text(byClass(lt,'compare')[0]),/короткая выборка/);
  check(walk(lt).find(n=>n.attrs.id==='stk-favorites'),true);
  assert.match(text(lt),/Отмечено 2 · вне фильтра 1/);
  selectControl('server-sort','latency');
  await list.polls[0]();
  assert.equal(byClass(lt,'compare').length,1);
  assert.equal(list.requests.filter(r=>r.method!=='status').length,0);
  await button(lt,'Запустить проверку').attrs.click();
  assert.deepEqual(batchesOf(list),[[[beta.id,activeError.id],['latency','service'],0]]);
  button(lt,'Снять отметки').attrs.click();
  await button(lt,'Запустить проверку').attrs.click();
  assert.deepEqual(batchesOf(list).at(-1)[0],[beta.id],'pinned active outside the filter is not implicitly tested');
  button(lt,'Сбросить фильтры').attrs.click();
  button(lt,'Выбрать тройку для замера скорости').attrs.click();
  assert.equal(batchesOf(list).length,2,'a proposed shortlist does not download anything');
  assert.deepEqual(new Set(lv.picks),new Set([beta.id,spare.id,alpha.id]));
  assert.match(text(lt),/всего до 12 МиБ/);
  check(forServer('pick','Зета'),false);
  assert.match(text(lt),/всего до 8 МиБ/);
  await button(lt,'Запустить проверку').attrs.click();
  assert.deepEqual(batchesOf(list).at(-1),[[beta.id,alpha.id],['speed'],4194304]);
  selectControl('view','cards');
  await button(card('Тета'),'Проверить').attrs.click();
  assert.deepEqual(batchesOf(list).at(-1)[0],[skip.id],'individual checks remain available for excluded profiles');
  list.state.nodes=list.state.nodes.filter(n=>n!==beta);
  list.state.nodes.push(local('8',beta.name,40));
  await list.polls[0]();
  assert.equal(button(lt,'Запустить проверку').disabled,true,'a removed selection cannot silently shrink or switch scope');
  assert.equal(lv.picks.size,0);
  assert.ok(!text(lt).includes('Другой'),'name reuse does not transfer an alias');
  assert.equal(byClass(lt,'star').filter(n=>n.attrs['aria-pressed']==='true').length,0);
  // A sparse failure set must not cross-product successful tasks on retry.
  const sparse=env(),sv=sparse.load('dashboard'),st=sv.render(await sv.load());
  const [sa,sb]=sparse.state.nodes;
  sparse.hooks.status=token=>{
    if(token&&batchesOf(sparse).length===1) sparse.state.batch.errors={
      [sa.id]:{speed:'speed_cooldown',service:'service_timeout'},[sb.id]:{latency:'tls_failed',speed:'speed_failed'}};
    return sparse.state;
  };
  await sv.runTests([sa.id,sb.id],['latency','service','speed']);
  button(st,'Повторить неудачные замеры').attrs.click();
  assert.match(text(sparse.modal.tree),/На замер скорости уйдёт до 4 МиБ/);
  assert.equal(batchesOf(sparse).length,1);
  await button(sparse.modal.tree,'Повторить замеры').attrs.click();
  assert.deepEqual(batchesOf(sparse).slice(1),[[[sb.id],['latency'],0],[[sa.id],['service'],0],[[sb.id],['speed'],4194304]]);
  assert.equal(button(st,'Повторить неудачные замеры'),undefined);
  {
    const cooldown=env(), view=cooldown.load('dashboard'), tree=view.render(await view.load());
    const [one,two]=cooldown.state.nodes;
    cooldown.hooks.status=token=>{
      if(token){
        const n=batchesOf(cooldown).length;
        if(n===1) cooldown.state.batch.errors={[one.id]:{speed:'speed_failed'},[two.id]:{speed:'speed_failed'}};
        if(n===2) Object.assign(cooldown.state.batch,{successful:1,skipped:1,failed:0,errors:{[one.id]:{speed:'speed_cooldown'}}});
        one.test.speed_next_at=n<3?1060:0;
      }
      return cooldown.state;
    };
    const repeat=async()=>{
      button(tree,'Повторить неудачные замеры').attrs.click();
      await button(cooldown.modal.tree,'Повторить замеры').attrs.click();
    };
    await view.runTests([one.id,two.id],['speed']);
    await repeat();
    assert.deepEqual(view.retryGroups,[{kind:'speed',ids:[one.id]}],'skipped retry keeps only the outstanding error');
    assert.match(text(tree),/Пропущено: 1/);
    assert.match(text(tree),/минут/);
    one.test.speed_next_at=0;await cooldown.polls[0]();
    assert.equal(batchesOf(cooldown).length,2,'no automatic download after cooldown');
    await repeat();
    assert.deepEqual(batchesOf(cooldown)[2][0],[one.id]);
    assert.equal(button(tree,'Повторить неудачные замеры'),undefined);
  }
  // Receipts can precede job.lock release. A short hold should not lose the next group.
  const resume=env(),resumeView=resume.load('dashboard'),resumeTree=resumeView.render(await resumeView.load());
  const pendingRetry=[{kind:'latency',ids:[resume.state.nodes[0].id]},{kind:'speed',ids:[resume.state.nodes[1].id]}];
  resumeView.retryGroups=pendingRetry;resumeView.redraw();
  let holdReads=0;
  resume.hooks.status=token=>{
    resume.state.busy=!token&&batchesOf(resume).length===1&&++holdReads<3;
    return resume.state;
  };
  const again=async()=>{
    button(resumeTree,'Повторить неудачные замеры').attrs.click();
    await button(resume.modal.tree,'Повторить замеры').attrs.click();
  };
  await again();
  assert.equal(holdReads,3);
  assert.deepEqual(batchesOf(resume).map(row=>row[1]),[['latency'],['speed']]);
  resumeView.retryGroups=pendingRetry;resumeView.redraw();resume.requests.length=0;
  resume.hooks.status=token=>{
    resume.state.busy=!token&&batchesOf(resume).length===1;
    return resume.state;
  };
  await again();
  assert.equal(batchesOf(resume).length,1);
  assert.deepEqual(resumeView.retryGroups,pendingRetry.slice(1),'long busy lock preserves undispatched groups');
  resume.state.busy=false;resumeView.retryGroups=pendingRetry;resumeView.redraw();resume.requests.length=0;
  resume.hooks.status=token=>{
    if(token) resume.state.speed_bytes=8388608;
    return resume.state;
  };
  await again();
  assert.equal(batchesOf(resume).length,1);
  assert.deepEqual(resumeView.retryGroups,pendingRetry.slice(1),'speed cap change does not lose pending downloads');
  resumeView.retryGroups=pendingRetry;resumeView.redraw();resume.requests.length=0;
  resume.hooks.status=token=>{
    if(token) resume.state.batch.state='cancelled';
    return resume.state;
  };
  await again();
  assert.equal(batchesOf(resume).length,1);
  assert.deepEqual(resumeView.retryGroups,pendingRetry.slice(1),'cancellation never starts the next group');
  const stale=env(), staleView=stale.load('dashboard');
  const oldSample={latency_at:900,latency:5,latency_stale:true,at:900,mbps:10,speed_stale:true,service:{ok:true,at:900,stale:true}};
  stale.state.nodes[0].test=oldSample;
  const staleTree=staleView.render(await staleView.load());
  const ages=()=>byClass(byClass(staleTree,'server')[0],'when').map(text);
  assert.deepEqual(ages(),[],'context changes hide past successes on a different profile');
  assert.doesNotMatch(text(byClass(staleTree,'server')[0]),/Успех/);
  oldSample.latency_expired=oldSample.speed_expired=oldSample.service.expired=true;
  await stale.polls[0]();
  assert.deepEqual(ages(),['Успех · 1 мин назад'],'expired successes remain attributable to the same context');
  oldSample.service={stale:true,expired:false};
  await stale.polls[0]();
  assert.deepEqual(ages(),['Успех · 1 мин назад'],'only latency and speed share the common card timestamp');
  const staleInfo=openInfo(byClass(staleTree,'server')[0]);
  assert.match(text(staleInfo),/Telegram Web Не проверен/,'a previous service has no result for the new contract');
  assert.doesNotMatch(text(staleInfo),/Успех/);
  oldSample.service={ok:true,at:700,stale:false};
  await stale.polls[0]();
  assert.deepEqual(ages(),['Успех · 1 мин назад'],'service data stays in the dialog');
  assert.ok(text(staleInfo).includes('Telegram Web Доступен '+stamp(700)),'the service has its own timestamp');
  console.log('PASS LuCI: private marks, filtered scope, shortlist, explicit picks, comparison, aliases, exclusions and selective retries');
  const readOnlySettings=ro.load('settings');readOnlySettings.render(await readOnlySettings.load());
  assert.ok(!ro.requests.some(request=>request.method==='source_get'));
  h.hooks.sourceUrl='https://provider.invalid/sub?token=PRIVATE';
  const settings=h.load('settings');settings.render(await settings.load());
  const url=h.options.find(o=>o.name==='subscription_url');
  assert.equal(url.type,5,'subscription settings accept multiple lines');
  assert.equal(url.cfgvalue(),h.hooks.sourceUrl);
  assert.ok(h.requests.some(request=>request.method==='source_get'&&request.nobatch));
  const sources=[h.hooks.sourceUrl,...['/second','/third'].map(path=>new URL(path,h.hooks.sourceUrl).href)];
  const requestCount=h.requests.length;await url.write('main',sources[0]);assert.equal(h.requests.length,requestCount);
  await url.write('main',sources.join('\r\n'));
  assert.deepEqual(JSON.parse(JSON.stringify(h.requests.at(-1))),{method:'source',args:[sources]});
  assert.equal(url.cfgvalue(),sources.join('\n'));
  assert.equal(url.validate('',sources.join('\n')),true);
  assert.notEqual(url.validate('',sources.concat(sources[0]).join('\n')),true);
  assert.notEqual(url.validate('',sources.concat('http://provider.invalid/sub').join('\n')),true);
  await url.write('main',sources[0]);
  assert.deepEqual(JSON.parse(JSON.stringify(h.requests.at(-1))),{method:'source',args:[[sources[0]]]});
  const reloaded=env();reloaded.hooks.sourceResult={url:sources[0],urls:sources};
  const reloadedSettings=reloaded.load('settings');reloadedSettings.render(await reloadedSettings.load());
  assert.equal(reloaded.options.find(o=>o.name==='subscription_url').cfgvalue(),sources.join('\n'));
  const staleId='e'.repeat(64), known=h.state.nodes[0].id;
  h.hooks.uci={priority_ids:[staleId,known],automatic_excluded_ids:staleId};
  for(const key of ['priority_ids','automatic_excluded_ids']){
    const option=h.options.find(o=>o.name===key);
    assert.deepEqual(await option.load('main'),h.hooks.uci[key]);
    assert.deepEqual(option.values.filter(([id])=>id===staleId),[[staleId,'Нет в текущем списке №1']]);
    assert.ok(option.values.some(([id,label])=>id===known&&label.includes(h.state.nodes[0].name)));
  }
  assert.ok(!text(tree).includes('subscription_url'));assert.ok(h.options.some(o=>o.name==='apply_policy'&&o.values.some(v=>v[0]==='manual')));
  console.log('PASS LuCI: batch request, independent results, token receipts, cancel, refreshed speed cap, short sample, permissions, stale metrics, uptime queue');
})().catch(e=>{console.error(e);process.exitCode=1;});

// SPDX-License-Identifier: GPL-2.0-only
// Copyright (C) 2026 LuCI Subscription Toolkit contributors
// Executes the shipped LuCI views with their actual rpc declarations and DOM calls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../htdocs/luci-static/resources/view/podkop-tools');
function E(tag, attrs={}, children=[]) {
  return {tag,attrs,textNodes:Array.isArray(children),children:Array.isArray(children)?children:[children],disabled:!!attrs.disabled};
}
function walk(n) { return !n || typeof n !== 'object' ? [] : [n,...n.children.flatMap(walk)]; }
function text(n) { return n == null ? '' : typeof n !== 'object' ? String(n) : n.children.map(text).join(' '); }
function button(n,label) { return walk(n).find(n=>n.tag==='button' && text(n)===label); }
function env(write=true) {
  const requests=[], polls=[], modal={}, options=[];const hooks={};
  let clock=1000000;
  const state={policy:{best_latency_enabled:false},speed_bytes:4194304,speed_next_at:0,count:2,pending:true,pending_version:'c'.repeat(64),pending_confirmable:true,pending_verified_at:1000,pending_count:3,nodes:[{id:'a'.repeat(64),name:'Швеция',selected:true,test:{speed_next_at:0,mbps:4.5,bytes:1048576,seconds:2,at:1,latency:45}},
     {id:'b'.repeat(64),name:'<img src=x onerror=alert(1)>',test:{speed_next_at:0,error:'speed_failed',at:1,service:{ok:false,error:'service_content_mismatch',at:2}}}]};
  const rpc={declare:spec=>async (...args)=>{const request={method:spec.method,args};if(spec.nobatch)request.nobatch=true;requests.push(request);if(hooks.time)hooks.time(spec.method,clock);if(hooks.request)hooks.request(spec.method,args);
    if(['latency','service','speed'].includes(spec.method)) {state.measurement={sequence:(state.measurement?.sequence||0)+1,id:args[0],kind:spec.method,ok:args[0]!==state.failId||!!state.failKind&&spec.method!==state.failKind,error:'router_busy'};if(spec.method==='speed'){state.speed_next_at=clock/1000+60;state.nodes.find(n=>n.id===args[0]).test.speed_next_at=state.speed_next_at;}}
    if(spec.method==='batch') { const [ids,kinds,cap,token]=args; state.batch={token,state:'finished',done:ids.length,total:ids.length,errors:state.failId?{[state.failId]:{latency:'router_busy'}}:{}}; }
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
  const args={E,view:{extend:x=>x},dom:{content:(n,c)=>{n.children=Array.isArray(c)?c:[c];if(hooks.content)hooks.content(n);}},rpc,poll:{add:f=>polls.push(f)},
    ui:{showModal:(title,children)=>{modal.tree=E('div',{},children);},hideModal:()=>{modal.tree=null;},addNotification(_,node){modal.notification=text(node);}},
    setTimeout:(resolve,ms)=>{clock+=ms;resolve();},Date:class extends Date {static now(){return clock;}},L:{hasViewPermission:()=>write},document:{addEventListener(){}},form};
  function load(name){return new Function(...Object.keys(args),fs.readFileSync(path.join(root,name+'.js'),'utf8'))(...Object.values(args));}
  return {requests,polls,modal,options,state,load,hooks};
}
(async()=>{
  const interaction=env(), dashboard=interaction.load('dashboard'), root=dashboard.render(await dashboard.load());
  const picker={tagName:'SELECT'}, viewport={scrollX:20,scrollY:640,scrollTo({left,top}){this.scrollX=left;this.scrollY=top;}};
  root.ownerDocument={activeElement:picker,defaultView:viewport};root.contains=element=>element===picker;
  interaction.hooks.content=node=>{if(node===root){viewport.scrollX=0;viewport.scrollY=0;}};
  const original=root.children[0];
  interaction.state.nodes[0].test.latency=154;await interaction.polls[0]();
  assert.equal(root.children[0],original,'a changed status must not replace an active picker');
  assert.equal(dashboard.state.nodes[0].test.latency,154,'poll still reads status while interaction is active');
  root.ownerDocument.activeElement=null;await interaction.polls[0]();
  assert.ok(text(root).includes('154 мс'),'deferred state becomes visible after closing the picker');
  assert.deepEqual([viewport.scrollX,viewport.scrollY],[20,640],'redraw preserves both scroll axes');
  const updated=root.children[0];await interaction.polls[0]();
  assert.equal(root.children[0],updated,'an unchanged status leaves the DOM in place');
  interaction.state.nodes[0].selected=false;await interaction.polls[0]();
  const scope=walk(root).find(node=>node.tag==='select'&&node.children.some(option=>option.attrs.value==='active'));
  const start=button(root,'Запустить проверку');assert.equal(start.disabled,false);
  scope.attrs.change({target:{value:'active'}});assert.equal(start.disabled,true,'the active scope requires an active server');
  scope.attrs.change({target:{value:'all'}});assert.equal(start.disabled,false,'changing scope works without a new status');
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
  const h=env(), v=h.load('dashboard'), tree=v.render(await v.load());
  assert.ok(text(tree).includes('Серверы и подписка'));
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
  assert.ok(text(tree).includes('4,5 Мбит/с')); assert.ok(text(tree).includes('Швеция'));assert.ok(text(tree).includes('Не удалось измерить скорость'));
  assert.ok(text(tree).includes('<img src=x onerror=alert(1)>'));assert.ok(!JSON.stringify(tree).includes('innerHTML'));
  await button(tree,'Проверить подписку').attrs.click();assert.equal(h.requests.filter(r=>r.method!=='status').at(-1).method,'fetch');
  const beforeConfirm=h.requests.length;
  await button(tree,'Применить изменения').attrs.click();assert.ok(h.modal.tree);assert.equal(h.requests.length,beforeConfirm,'fresh candidate needs no further download');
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
  assert.deepEqual(h.requests.slice(beforeRefresh).filter(r=>r.method!=='status').map(r=>r.method),['fetch']);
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
  const statusesWhileApplying=race.requests.length;
  const competingPoll=race.polls[0]();
  const extraStatus=race.requests.length!==statusesWhileApplying;
  await competingPoll;
  finishApplyStatus();await applying;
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
  h.hooks.request=kind=>{if(kind==='fetch')Object.assign(h.state,{fetch_error:null,pending:false});};
  await button(tree,'Применить изменения').attrs.click();assert.equal(h.modal.tree,null);assert.match(h.modal.notification,/нет изменений/i);
  h.state.pending=false;await h.polls[0]();
  assert.ok(!text(tree).includes('Подписка изменилась во время проверки'),'hide the notice after the candidate disappears');
  delete h.hooks.request;
  // A whole list uses one backend request and keeps independent metrics.
  h.requests.length=0;h.state.failId='a'.repeat(64);
  await button(tree,'Запустить проверку').attrs.click();
  let batches=h.requests.filter(r=>r.method==='batch');
  assert.equal(batches.length,1,'one batch RPC per list');
  assert.deepEqual(batches[0].args.slice(0,2),[h.state.nodes.map(n=>n.id),['latency','service']]);
  assert.ok(text(tree).includes('Telegram Web'));assert.ok(text(tree).includes('Проверено 2 из 2'));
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
      partial=qt.children[0];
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
  // A click starts one speed batch with the refreshed traffic cap.
  v.tests={speed:true};h.requests.length=0;
  h.hooks.request=kind=>{if(kind==='status')h.state.speed_bytes=5000000;};
  await button(tree,'Запустить проверку').attrs.click();
  assert.equal(h.modal.tree,null);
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
  h.state.busy=true;await h.polls[0]();assert.ok(walk(tree).filter(n=>n.tag==='button'&&!['Обновить список','Показать аптайм','?'].includes(text(n))).every(n=>n.disabled));
  const ro=env(false),rv=ro.load('dashboard'),rt=rv.render(await rv.load());assert.ok(walk(rt).filter(n=>n.tag==='button'&&!['Обновить список','Показать аптайм','?'].includes(text(n))).every(n=>n.disabled));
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
  // Compatibility is per operation: an unknown version or unavailable generator
  // must not disable subscription fetch, Selector switching or measurements.
  const compatibility=env(), compatibilityView=compatibility.load('dashboard');
  compatibility.state.compatible=false;
  compatibility.state.compatibility={versions:{openwrt:'25.12.2',podkop:'0.7.14',sing_box:'1.12.17'},warnings:['untested_versions'],capabilities:{
    fetch:{available:true},monitoring:{available:true},selector:{available:true},switch:{available:true},
    apply:{available:false,reason:'generator_unavailable'},rollback:{available:false,reason:'rollback_unavailable'},
    recovery:{available:false,reason:'generator_unavailable'},measurement:{available:true}}};
  const compatibilityTree=compatibilityView.render(await compatibilityView.load());
  assert.ok(!walk(compatibilityTree).some(n=>n.tag==='summary'&&text(n)==='Совместимость'));
  assert.ok(!text(compatibilityTree).includes('Эта связка версий не проверена'));
  assert.ok(walk(compatibilityTree).some(n=>n.tag==='summary'&&text(n)==='Диагностика'));
  assert.ok(!walk(compatibilityTree).some(n=>n.tag==='dt'&&text(n)==='Проверено'));
  assert.equal(button(compatibilityTree,'Проверить подписку').disabled,false);
  assert.equal(button(compatibilityTree,'Прочитать текущий MAIN'),undefined);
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
  assert.ok(walk(compatibilityTree).filter(n=>n.tag==='button'&&text(n)==='Выбрать').every(n=>n.disabled));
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
    assert.ok(text(notice).includes('Скачано серверов: 3. В списке серверов: 2.'));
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
  chooseSort('latency');
  assert.deepEqual(cardNames(),['№3 Лучший сервер','№2 Лучший сервер','Устаревший','№1 Лучший сервер'],
    'duplicate server labels retain their MAIN numbers when sorted within groups');
  chooseSort('speed');
  assert.deepEqual(cardNames(),['№2 Лучший сервер','№3 Лучший сервер','Устаревший','№1 Лучший сервер']);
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

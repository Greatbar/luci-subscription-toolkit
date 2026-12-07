// SPDX-License-Identifier: GPL-2.0-only
// Copyright (C) 2026 LuCI Subscription Toolkit contributors
// Stock Bootstrap in disposable OpenWrt. Real RPC first, controlled edge cases after.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async()=>{
 const browser=await chromium.launch({headless:true});
 try {
 const page=await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1440,height:1000}});
 const methods=[],batchTokens=[],errors=[];
 let serversModuleLoaded=false;
 page.on('pageerror',e=>errors.push(e.message));
 page.on('response',response=>{
   if(new URL(response.url()).pathname.endsWith('/view/podkop-tools/servers-v10.js')&&response.ok())serversModuleLoaded=true;
 });
 page.on('request',r=>{
   if(!r.url().includes('/ubus'))return;
   try {
     const data=r.postDataJSON();
     for(const item of (Array.isArray(data)?data:[data])) {
       if(item.params?.[1]!=='podkop-tools')continue;
       methods.push(item.params[2]);
       if(item.params[2]==='batch')batchTokens.push(item.params[3].token);
     }
   } catch(_) {}
 });
 const base=process.env.TOOLKIT_LAB_URL;
 assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(base),'isolated Docker fixture only');
 await page.goto(base+'/cgi-bin/luci/admin/services/podkop_tools/dashboard');
 await page.locator('[name=luci_username]').fill('root');
 await page.locator('[name=luci_password]').fill('PodkopLabOnly123');
 await page.locator('button.cbi-button-positive').click();
 await page.getByRole('heading',{name:'Серверы и подписка',exact:true}).waitFor();
 assert.ok(serversModuleLoaded,'the Servers tab loads the current module at its new URL');
 errors.length=0;
 const read=(token='')=>page.evaluate(async token=>{const rpc=await L.require('rpc');return rpc.declare({object:'podkop-tools',method:'status',params:['token'],expect:{}})(token);},token);
 const baseline=await read();assert.equal(baseline.nodes.length,11);assert.equal(baseline.nodes.find(n=>n.selected).name,'Латвия');
 const cards=page.locator('.stk-server'), firstCard=cards.first();
 assert.equal(await cards.count(),11);
 assert.equal(await page.locator('.stk-server-active').count(),1);
 assert.equal(await page.locator('.stk-server-active > h4').innerText(),baseline.nodes.find(n=>n.selected).name);
 const automatic=page.getByRole('checkbox',{name:'Автоматический выбор сервера',exact:true});
 assert.equal(await automatic.isChecked(),baseline.policy.best_latency_enabled);
 if (baseline.policy.best_latency_enabled) await automatic.uncheck();
 else await automatic.check();
 await page.waitForFunction(async expected=>{
   const rpc=await L.require('rpc');
   const state=await rpc.declare({object:'podkop-tools',method:'status',expect:{}})();
   return state.policy.best_latency_enabled===expected;
 },!baseline.policy.best_latency_enabled);
 await page.reload();
 await automatic.waitFor();
 assert.equal(await automatic.isChecked(),!baseline.policy.best_latency_enabled,'the setting is persisted across reload');
 if (baseline.policy.best_latency_enabled) await automatic.check();
 else await automatic.uncheck();
 await page.waitForFunction(async expected=>{
   const rpc=await L.require('rpc');
   const state=await rpc.declare({object:'podkop-tools',method:'status',expect:{}})();
   return state.policy.best_latency_enabled===expected;
 },baseline.policy.best_latency_enabled);
 assert.equal((await read()).selected_id,baseline.selected_id,'toggling the setting preserves the active server');
 assert.equal(await cards.nth(1).evaluate(el=>el.offsetTop),await firstCard.evaluate(el=>el.offsetTop),'desktop shows several cards per row');
 assert.equal(await page.getByRole('group',{name:'Параметры проверки'}).isVisible(),true);
 assert.equal(await page.getByRole('checkbox',{name:'Задержка',exact:true}).isChecked(),true);
 assert.equal(await page.getByRole('checkbox',{name:'Telegram Web',exact:true}).isChecked(),true);
 assert.equal(await page.getByRole('checkbox',{name:'Скорость',exact:true}).isChecked(),false);
 assert.equal(await page.getByRole('button',{name:'Применить изменения',exact:true}).count(),0);
 assert.ok(!(await page.locator('body').innerText()).includes('MTProto'));
 assert.ok(!(await page.locator('body').innerText()).includes('PRIVATE_LAB_SUBSCRIPTION_TOKEN'));
 const dir='test-results';fs.mkdirSync(dir,{recursive:true});
 await page.screenshot({path:dir+'/servers-desktop.png',fullPage:true});
 await page.evaluate(()=>document.documentElement.setAttribute('data-darkmode','true'));
 await page.screenshot({path:dir+'/servers-dark.png',fullPage:true});
 await page.evaluate(()=>document.documentElement.removeAttribute('data-darkmode'));
 await page.setViewportSize({width:390,height:844});
 await page.getByRole('button',{name:'Как работает автоматический выбор сервера'}).click();
 await page.getByText(/могут измениться внешний IP и страна/).waitFor();
 await page.getByRole('button',{name:'Закрыть',exact:true}).click();
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'controls must fit mobile width');
 assert.ok(await cards.nth(1).evaluate(el=>el.offsetTop)>await firstCard.evaluate(el=>el.offsetTop),'mobile stacks cards');
 assert.equal(await firstCard.locator('dt').filter({hasText:'Telegram Web'}).isVisible(),true);
 await page.screenshot({path:dir+'/servers-mobile.png',fullPage:true});
 await page.getByText('Диагностика',{exact:true}).click();
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'page details fit mobile width');
 await page.getByText('Диагностика',{exact:true}).click();
 await firstCard.scrollIntoViewIfNeeded();
 await page.screenshot({path:dir+'/servers-mobile-actions.png',fullPage:true});
 assert.equal(await firstCard.evaluate(el=>{
   const [first,second]=Array.from(el.querySelectorAll('.stk-server-actions .cbi-button'),button=>button.getBoundingClientRect());
   return first.right<=second.left || first.bottom<=second.top;
 }),true,'mobile actions overlap');
 await page.setViewportSize({width:1440,height:1000});
 // Real single-server probes: no fixture endpoint survives baseline setup.
 await firstCard.getByRole('button',{name:'Проверить',exact:true}).click();
 await page.getByRole('status').filter({hasText:'Проверка завершена'}).waitFor({timeout:60000});
 assert.ok(methods.includes('batch'));
 let actual=await read();assert.equal(actual.selected_id,baseline.selected_id);
 assert.ok(actual.nodes[0].test.latency_at);assert.ok(actual.nodes[0].test.service.at);
 assert.equal(actual.nodes[0].test.latency_stale,false);assert.equal(actual.nodes[0].test.service.stale,false);
 assert.ok(!methods.some(m=>['select','apply','apply_prepared','seed'].includes(m)));
 console.log('PASS real RPC: latency/service, cleanup, unchanged Selector');
 const start=Date.now();
 const startTests=page.getByRole('button',{name:'Запустить проверку',exact:true});
 const testScope=page.getByRole('combobox',{name:'Серверы для замера'});
 await page.getByRole('checkbox',{name:'Telegram Web',exact:true}).uncheck();
 await startTests.click();
 await page.getByRole('status').filter({hasText:'Проверено 11 из 11. Проверка завершена'}).waitFor({timeout:60000});
 assert.equal(batchTokens.length,2);
 actual=await read(batchTokens.at(-1));
 assert.equal(actual.selected_id,baseline.selected_id);
 assert.deepEqual(Object.keys(actual.batch.latency).sort(),baseline.nodes.map(n=>n.id).sort());
 // The baseline driver has shut down its HTTPS endpoint and VLESS listeners.
 assert.ok(Object.values(actual.batch.latency).every(value=>value===null));
 assert.equal(await page.locator('.stk-server > .stk-metrics').getByText('Замер не удался',{exact:true}).count(),11);
 assert.equal(await page.locator('.stk-progress progress').count(),0);
 await page.getByRole('checkbox',{name:'Telegram Web',exact:true}).check();
 console.log('PASS real RPC: latency results for all 11 servers in '+(Date.now()-start)+' ms');
 // Controlled batch receipts exercise UI behavior without extra speed traffic.
 const fixture=structuredClone(actual);fixture.busy=false;fixture.last_success=1700000000;
 fixture.fetch_stage_error='generated_nodes_mismatch';fixture.downloaded_count=9;
 fixture.fetch_path='direct';fixture.control={ok:true,at:1700000000,failures:0};
 fixture.compatibility.warnings=['untested_versions'];
 fixture.compatibility.versions={openwrt:'25.12.5',podkop:'0.7.24',sing_box:'1.14.4'};
 let failId=fixture.nodes[0].id,delay=0;
 const batches=[],preparedVersions=[];
 await page.route('**/ubus/**',async route=>{
   const input=route.request().postDataJSON(),items=Array.isArray(input)?input:[input];
   if(!items.every(item=>item.params?.[1]==='podkop-tools'))return route.continue();
   const replies=[];
   for(const item of items){const kind=item.params[2],params=item.params[3]||{};
     if(kind==='status') {
       const snapshot=structuredClone(fixture);
       if(params.token&&snapshot.batch?.token!==params.token)snapshot.batch=null;
       if(snapshot.apply_result?.token!==params.token)delete snapshot.apply_result;
       replies.push({jsonrpc:'2.0',id:item.id,result:[0,snapshot]});
     } else if(kind==='batch') {
       assert.equal(fixture.busy,false);fixture.busy=true;batches.push(params);
       const receipt={token:params.token,state:'running',done:0,total:params.ids.length,errors:{}};fixture.batch=receipt;
       if(params.kinds.includes('latency'))receipt.latency={};
       setTimeout(()=>{
         if(receipt.state!=='running')return;
         const at=Math.floor(Date.now()/1000);
         for(const id of params.ids){const n=fixture.nodes.find(n=>n.id===id);
           for(const metric of params.kinds){
             if(metric==='latency'){n.test.latency=154;n.test.latency_at=at;n.test.latency_stale=false;receipt.latency[id]=154;}
             if(metric==='service')n.test.service={at,ok:id!==failId,error:id===failId?'service_tls_failed':null,stale:false};
             if(metric==='speed'){
               if(n.test.speed_next_at>at){receipt.errors[id]={speed:'speed_cooldown'};continue;}
               Object.assign(n.test,{mbps:60.5,at,speed_stale:false,speed_next_at:at+60,short_sample:true});
             }
           }
         }
         receipt.done=params.ids.length;receipt.state='finished';fixture.busy=false;
       },delay);
       replies.push({jsonrpc:'2.0',id:item.id,result:[0,{ok:true,queued:true}]});
     } else if(kind==='statistics') {
       const hour=Math.floor(Date.now()/3600000)*3600;
       replies.push({jsonrpc:'2.0',id:item.id,result:[0,{id:params.id,period:params.period,rows:[
         {hour:hour-7200,attempts:4,successes:3,delay_sum:300,delay_count:3,delay_min:80,delay_max:120,failures:1,switches:0},
         {hour,attempts:2,successes:2,delay_sum:160,delay_count:2,delay_min:70,delay_max:90,failures:0,switches:1}
       ],truncated:false}]});
     } else if(kind==='cancel') {
       assert.equal(params.token,fixture.batch.token);fixture.batch.state='cancelled';fixture.busy=false;
       replies.push({jsonrpc:'2.0',id:item.id,result:[0,{ok:true}]});
     } else if(kind==='apply_prepared') {
       assert.match(params.token,/^[0-9a-f]{64}$/);
       preparedVersions.push(params.version);
       fixture.apply_result={token:params.token,ok:false,error:'busy'};
       replies.push({jsonrpc:'2.0',id:item.id,result:[0,{ok:true,queued:true}]});
     } else {assert.equal(kind,'fetch');replies.push({jsonrpc:'2.0',id:item.id,result:[0,{ok:true,queued:true}]});}
   }
   await route.fulfill({contentType:'application/json',body:JSON.stringify(Array.isArray(input)?replies:replies[0])});
 });
 fixture.nodes.forEach((node,i)=>{node.source_group=i<6?1:2;});
 const primaryGroup=page.getByRole('region',{name:'Подписка 1',exact:true});
 const secondGroup=page.getByRole('region',{name:'Подписка 2',exact:true});
 await primaryGroup.waitFor();
 assert.equal(await primaryGroup.locator('.stk-server').count(),6);
 assert.equal(await page.getByRole('region',{name:'Замеры',exact:true}).count(),1);
 assert.equal(await primaryGroup.locator('.stk-source-actions').count(),0);
 assert.equal(await secondGroup.locator('.stk-server').count(),5);
 assert.equal(await page.locator('.stk-server-active').count(),1);
 await page.setViewportSize({width:390,height:844});
 assert.ok(await primaryGroup.locator('.stk-server').nth(1).evaluate((card)=>card.offsetTop>card.previousElementSibling.offsetTop));
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
 await page.setViewportSize({width:1440,height:1000});
 console.log('PASS provider sections and active card, desktop and mobile');
 const notice=page.locator('.stk-notice');
 await notice.getByText('Генератор изменил список серверов',{exact:true}).waitFor();
 assert.ok((await notice.innerText()).includes('Скачано серверов: 9. В списке серверов: ' + fixture.nodes.length + '.'));
 assert.equal(await page.getByText('Нет готового обновления',{exact:true}).count(),0);
 const routing=page.getByText('Диагностика',{exact:true});
 assert.equal(await page.locator('.stk-dashboard').getByText('Совместимость',{exact:true}).count(),0);
 await routing.click();
 const diagnostics=page.locator('.stk-dashboard details').filter({has:routing}).first();
 await diagnostics.getByText('Проверка связи по HTTPS',{exact:true}).waitFor();
 assert.equal(await diagnostics.getByText('Неудачные пробы',{exact:true}).isVisible(),false);
 assert.equal(await diagnostics.getByText('Пауза до',{exact:true}).isVisible(),false);
 await page.setViewportSize({width:997,height:900});
 await page.evaluate(()=>document.documentElement.setAttribute('data-darkmode','true'));
 await page.screenshot({path:dir+'/diagnostics-dark.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'expanded diagnostics fit mobile');
 await page.screenshot({path:dir+'/diagnostics-mobile.png',fullPage:true});
 await page.evaluate(()=>document.documentElement.removeAttribute('data-darkmode'));
 await routing.click();
 const originalPending=fixture.pending, originalVersion=fixture.pending_version, originalApplyError=fixture.last_apply_error;
 fixture.fetch_stage_error=null;
 const shownVersion='d'.repeat(64);
 Object.assign(fixture,{pending:true,pending_confirmable:true,pending_stale:false,pending_version:shownVersion,pending_count:3,
   pending_verified_at:Math.floor(Date.now()/1000),last_apply_error:'pending_changed'});
 const rotatedNotice=notice.getByText('Подписка изменилась во время проверки',{exact:true});
 await rotatedNotice.waitFor();
 assert.equal(await page.getByRole('button',{name:'Применить изменения',exact:true}).isEnabled(),true);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'apply notice fits mobile width');
 await page.getByRole('button',{name:'Применить изменения',exact:true}).click();
 const confirmation=page.getByRole('dialog');
 await confirmation.getByText('Серверов',{exact:true}).waitFor();
 assert.equal(await confirmation.getByText('3',{exact:true}).count(),1);
 assert.ok(!(await confirmation.innerText()).includes(shownVersion),'the hash is internal to this confirmation');
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'confirmation fits mobile width');
 fixture.pending_version='e'.repeat(64);fixture.last_apply_error=null;
 await rotatedNotice.waitFor({state:'hidden'});
 await Promise.all([
   page.waitForResponse(response=>response.url().includes('/ubus')&&response.request().postData()?.includes('"apply_prepared"')),
   confirmation.getByRole('button',{name:'Применить',exact:true}).click()
 ]);
 assert.deepEqual(preparedVersions,[shownVersion]);
 await page.getByText('Роутер занят. Повторите применение после завершения задания.',{exact:true}).waitFor();
 fixture.pending=originalPending;fixture.pending_version=originalVersion;fixture.last_apply_error=originalApplyError;
 await rotatedNotice.waitFor({state:'hidden'});
 await page.setViewportSize({width:1440,height:1000});
 await page.getByText('Статистика HTTPS',{exact:true}).click();
 await page.locator('.stk-dashboard svg[role=img]').first().waitFor();
 assert.equal(await page.locator('.stk-dashboard svg[role=img]').count(),3,'native SVG charts');
 await page.setViewportSize({width:390,height:844});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'statistics charts fit mobile');
 const statsServer=page.getByRole('combobox',{name:'Сервер статистики'});
 await statsServer.focus();
 const focusedPicker=await statsServer.elementHandle(), previousEnabled=fixture.enabled;
 const pollResponse=page.waitForResponse(async response=>{
   if(!response.url().includes('/ubus/')||response.request().method()!=='POST')return false;
   const input=response.request().postDataJSON();
   const request=(Array.isArray(input)?input:[input]).find(item=>item.params?.[1]==='podkop-tools'&&item.params?.[2]==='status');
   if(!request)return false;
   const reply=await response.json();
   return (Array.isArray(reply)?reply:[reply]).some(item=>item.id===request.id&&item.result?.[1]?.enabled===false);
 });
 fixture.enabled=false;
 await pollResponse;
 await page.evaluate(()=>new Promise(requestAnimationFrame));
 assert.ok(await focusedPicker.evaluate(element=>element.isConnected&&document.activeElement===element),'status refresh keeps the native picker');
 await statsServer.blur();
 await page.getByText('Выключена',{exact:true}).waitFor();
 fixture.enabled=previousEnabled;
 await page.screenshot({path:dir+'/statistics-mobile.png',fullPage:true});
 await page.setViewportSize({width:1440,height:1000});
 await page.getByText('Статистика HTTPS',{exact:true}).click();
 console.log('PASS lazy statistics SVG graphs and mobile gaps');
 await page.getByRole('button',{name:'Запустить проверку',exact:true}).click();
 await page.getByRole('status').filter({hasText:'Проверено 11 из 11'}).waitFor({timeout:10000});
 assert.equal(batches.length,1);assert.equal(batches[0].ids.length,11);assert.deepEqual(batches[0].kinds,['latency','service']);
 assert.equal(await page.locator('.stk-latency-medium').filter({hasText:'154 мс'}).count(),11);
 assert.ok((await page.locator('.stk-servers').allInnerTexts()).some(grid=>grid.includes('Недоступен')));
 delay=5000;
 await page.getByRole('button',{name:'Запустить проверку',exact:true}).click();
 await page.getByRole('button',{name:'Остановить',exact:true}).waitFor();
 await page.getByRole('button',{name:'Остановить',exact:true}).click();
 await page.getByRole('status').filter({hasText:'Проверка остановлена'}).waitFor({timeout:10000});
 assert.equal(batches.length,2);assert.equal(fixture.busy,false);
 delay=0;failId=null;
 await page.getByRole('checkbox',{name:'Скорость',exact:true}).check();
 await page.getByRole('checkbox',{name:'Задержка',exact:true}).uncheck();
 await page.getByRole('checkbox',{name:'Telegram Web',exact:true}).uncheck();
 fixture.nodes.forEach(n=>n.test.speed_next_at=0);
 await page.getByRole('button',{name:'Запустить проверку',exact:true}).click();
 assert.equal(await page.getByRole('heading',{name:'Запустить проверку скорости?'}).isVisible(),false);
 await page.getByRole('status').filter({hasText:'Проверено 11 из 11'}).waitFor({timeout:10000});
 assert.equal(batches.length,3);assert.deepEqual(batches.at(-1).kinds,['speed']);
 assert.equal(batches.at(-1).speed_bytes,fixture.speed_bytes);
 assert.ok((await page.locator('.stk-servers').allInnerTexts()).some(grid=>grid.includes('60,5 Мбит/с')));
 assert.ok((await page.locator('.stk-servers').allInnerTexts()).some(grid=>grid.includes('короткая выборка')));
 // Repeats return a cooldown receipt instead of sleeping in the browser.
 await page.getByRole('button',{name:'Запустить проверку',exact:true}).click();
 assert.equal(await page.getByRole('heading',{name:'Запустить проверку скорости?'}).isVisible(),false);
 await page.getByRole('status').filter({hasText:'Проверено 11 из 11'}).waitFor({timeout:10000});
 assert.equal(Object.keys(fixture.batch.errors).length,11);
 fixture.nodes.forEach(n=>n.test.speed_next_at=0);
 await testScope.selectOption('active');
 await page.getByRole('button',{name:'Запустить проверку',exact:true}).click();
 assert.equal(await page.getByRole('heading',{name:'Запустить проверку скорости?'}).isVisible(),false);
 await page.getByRole('status').filter({hasText:'Проверено 1 из 1'}).waitFor({timeout:10000});
 assert.deepEqual(batches.at(-1).ids,[baseline.selected_id]);
 assert.equal(await firstCard.locator('details').count(),1);
 assert.equal(await firstCard.getByRole('button',{name:'Задержка',exact:true}).isVisible(),false);
 await firstCard.getByText('Подробности',{exact:true}).click();
 await firstCard.getByRole('button',{name:'Задержка',exact:true}).click();
 await page.getByRole('status').filter({hasText:'Проверка завершена'}).waitFor({timeout:10000});
 assert.deepEqual(batches.at(-1).kinds,['latency']);
 fixture.nodes[0].test={latency:154,latency_at:1700000000,latency_stale:true,mbps:60.5,at:1700000000,speed_stale:true,service:{at:1700000000,ok:true,stale:true}};
 await firstCard.getByText('Устарела',{exact:true}).first().waitFor();assert.ok((await firstCard.innerText()).includes('Устарела'));assert.ok(!(await firstCard.innerText()).includes('60,5'));
 assert.equal(await firstCard.getByText('ID сервера',{exact:true}).count(),0);
 await firstCard.getByText('Устарел',{exact:true}).waitFor();
 await firstCard.getByText('Между замерами нужна пауза в минуту',{exact:true}).waitFor();
 await page.waitForTimeout(3200);
 assert.equal(await firstCard.locator('details').first().evaluate(el=>el.open),true,'poll preserves details');
 await page.setViewportSize({width:390,height:844});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'server panels fit mobile');
 await page.screenshot({path:dir+'/server-details-mobile.png',fullPage:true});
 await page.setViewportSize({width:1440,height:1000});
 await testScope.selectOption('source-1');
 await page.getByRole('checkbox',{name:'Скорость',exact:true}).uncheck();
 await page.getByRole('checkbox',{name:'Задержка',exact:true}).check();
 await startTests.click();
 await page.getByRole('status').filter({hasText:'Проверено 6 из 6. Проверка завершена'}).waitFor({timeout:10000});
 assert.deepEqual(batches.at(-1).ids,fixture.nodes.slice(0,6).map(node=>node.id));
 assert.deepEqual(batches.at(-1).kinds,['latency']);
 fixture.nodes.forEach(node=>node.test.speed_next_at=0);
 await testScope.selectOption('source-2');
 await page.getByRole('checkbox',{name:'Скорость',exact:true}).check();
 await startTests.click();
 await page.getByRole('status').filter({hasText:'Проверено 5 из 5. Проверка завершена'}).waitFor({timeout:10000});
 assert.deepEqual(batches.at(-1).ids,fixture.nodes.slice(6).map(node=>node.id));
 assert.deepEqual(batches.at(-1).kinds,['latency','speed']);
 const names=fixture.nodes.slice(0,3).map(node=>node.name);
 for(let i=0;i<3;i++){
   const node=fixture.nodes[i];node.test={latency:[400,200,10][i],mbps:[80,20,100][i],latency_stale:i===2,speed_stale:i===2};
 }
 const sort=page.getByRole('combobox',{name:'Сортировка'});
 await sort.selectOption('latency');
 await primaryGroup.locator('.stk-server h5').first().filter({hasText:names[1]}).waitFor();
 await sort.selectOption('speed');
 await primaryGroup.locator('.stk-server h5').first().filter({hasText:names[0]}).waitFor();
 assert.equal(await secondGroup.locator('.stk-server').count(),5);
 fixture.nodes=[];await page.getByText('Серверов пока нет.',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Прочитать текущий MAIN',exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Запустить проверку',exact:true}).isDisabled(),true);
 await page.unroute('**/ubus/**');
 // Settings load the saved source and allow multiple lines.
 await page.goto(base+'/cgi-bin/luci/admin/services/podkop_tools/settings');
 await page.getByText('URL подписок',{exact:true}).waitFor();
 await page.getByText('Обязательные фрагменты ответа',{exact:true}).waitFor();
 assert.equal(await page.locator('input[id$="service_status"]').inputValue(),'200');
 const field=page.locator('textarea[id$="subscription_url"]');
 assert.ok(await field.evaluate(async input=>{
   const rpc=await L.require('rpc');
   const source=await rpc.declare({object:'podkop-tools',method:'source_get',expect:{},nobatch:true})();
   return !!input.value&&input.value===source.url;
 }),'the saved subscription fills the text field');
 const primary='https://subscription.invalid/sub?token=GENERATED_BROWSER_TEST';
 const sources=[primary,new URL('/reserve',primary).href];
 await field.fill(sources.join('\n'));
 await page.getByRole('button',{name:'Save',exact:true}).click();
 await page.waitForFunction(async urls=>{
   const rpc=await L.require('rpc');
   const saved=await rpc.declare({object:'podkop-tools',method:'source_get',expect:{},nobatch:true})();
   return JSON.stringify(saved.urls)===JSON.stringify(urls);
 },sources);
 const changes=await page.evaluate(async()=>{const uci=await L.require('uci');return uci.changes();});assert.ok(!JSON.stringify(changes).includes('GENERATED_BROWSER_TEST'));
 await page.evaluate(()=>document.dispatchEvent(new CustomEvent('uci-applied')));await page.waitForTimeout(500);
 assert.ok(methods.includes('source')&&methods.includes('schedule'));
 assert.equal(errors.length,0,'uncaught errors: '+errors.join('; '));
 assert.ok(!methods.includes('apply')&&!methods.includes('select'));
 console.log('PASS Bootstrap desktop/mobile: 11 cards, batch/errors/stop, speed cap/cooldown, stale/empty, settings; no page errors');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

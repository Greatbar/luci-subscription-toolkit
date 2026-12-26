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
 let serversModuleLoaded=false,settingsModuleLoaded=false;
 page.on('pageerror',e=>errors.push(e.message));
 page.on('response',response=>{
   if(!response.ok())return;
   const path=new URL(response.url()).pathname;
   if(path.endsWith('/view/podkop-tools/servers-v24.js'))serversModuleLoaded=true;
   if(path.endsWith('/view/podkop-tools/settings-v9.js'))settingsModuleLoaded=true;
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
 await page.setViewportSize({width:320,height:680});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'narrow mobile width');
 assert.ok(await page.locator('#stk-view').isHidden());
 await page.locator('#stk-filter-toggle').click();
 await page.locator('#stk-view').waitFor();
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'expanded mobile filters');
 await page.locator('#stk-filter-toggle').click();
 await page.setViewportSize({width:390,height:844});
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
 const action=name=>page.getByRole('button',{name,exact:true});
 const modal=page.getByRole('dialog');
 assert.ok(!methods.some(m=>['hold','history','maintenance','reset_tests'].includes(m)));
 await action('Пауза переключений').click();
 await action('На 1 ч').click();
 await action('Возобновить переключения').waitFor();
 assert.equal((await read()).hold.id,baseline.selected_id);
 await action('Возобновить переключения').click();
 await action('Пауза переключений').waitFor();
 assert.ok(!(await read()).hold);
 await action('История изменений').click();
 await modal.getByText('Переключения',{exact:true}).waitFor();
 await action('Закрыть').click();
 await firstCard.locator('.stk-star').click();
 await page.locator('#stk-favorites').check();
 assert.equal(await cards.count(),1);
 await page.locator('#stk-favorites').uncheck();
 await firstCard.locator('.stk-star').click();
 await firstCard.locator('summary').click();
 await firstCard.locator('.stk-alias').click();
 await modal.getByLabel('Своё название',{exact:true}).fill('Только в браузере');
 await action('Сохранить название').click();
 await firstCard.getByText('Только в браузере',{exact:true}).first().waitFor();
 await page.locator('#stk-search').fill('только в браузере');
 assert.equal(await cards.count(),1);
 const stableInput=await page.locator('#stk-search').elementHandle();
 await page.locator('#stk-search').press('Backspace');
 assert.ok(await stableInput.evaluate(n=>n.isConnected && document.activeElement===n));
 await page.locator('#stk-search').fill('');
 assert.ok(await action('Сбросить фильтры').isHidden());
 await firstCard.locator('summary').click();
 await page.locator('.stk-pick').nth(0).check();
 await page.locator('.stk-pick').nth(1).check();
 await page.locator('.stk-compare').waitFor();
 await page.locator('#stk-view').selectOption('table');
 assert.equal(await page.locator('.stk-list tbody tr').count(),11);
 assert.equal(await page.locator('.stk-pick:checked').count(),2);
 await page.evaluate(()=>window.scrollTo(0,0));
 await page.screenshot({path:dir+'/table-comparison.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'table and comparison fit mobile');
 await page.screenshot({path:dir+'/table-mobile.png',fullPage:true});
 await action('Снять отметки').click();
 await page.locator('#stk-filter-toggle').click();
 await page.locator('#stk-view').selectOption('cards');
 await page.getByText('Обслуживание роутера',{exact:true}).click();
 await action('Ресурсы и отчёт').click();
 await modal.getByText('Предпросмотр обезличенного отчёта').click();
 const preview=await modal.locator('pre').innerText();
 assert.equal(JSON.parse(preview).servers,11);
 assert.ok(!preview.includes(baseline.selected_id)&&!preview.includes('Латвия')&&!preview.includes('Только в браузере'));
 const [download]=await Promise.all([page.waitForEvent('download'),action('Скачать JSON').click()]);
 assert.deepEqual(JSON.parse(fs.readFileSync(await download.path(),'utf8')),JSON.parse(preview));
 await action('Закрыть').click();
 await action('Очистить результаты замеров').click();
 await modal.getByRole('button',{name:'Отмена',exact:true}).click();
 assert.ok(!methods.includes('reset_tests'));
 await action('Очистить результаты замеров').click();
 const [resetResponse]=await Promise.all([
   page.waitForResponse(r=>r.url().includes('/ubus')&&r.request().postData()?.includes('"reset_tests"')),
   action('Очистить результаты').click()
 ]);
 const resetJson=await resetResponse.json();
 assert.equal((Array.isArray(resetJson)?resetJson[0]:resetJson).result?.[1]?.ok,true,'reset confirmed by RPC');
 assert.ok((await read()).nodes.every(n=>!n.test?.latency_at && !n.test?.at && !n.test?.service));
 await page.getByText('Результаты замеров очищены.',{exact:true}).waitFor();
 assert.equal(methods.filter(m=>m==='reset_tests').length,1);
 await page.setViewportSize({width:1440,height:1000});
 await page.reload();
 await firstCard.getByText('Только в браузере',{exact:true}).first().waitFor();
 await firstCard.locator('summary').click();
 await firstCard.locator('.stk-alias').click();
 await modal.getByLabel('Своё название',{exact:true}).fill('');
 await action('Сохранить название').click();
 await firstCard.locator('summary').click();
 await page.locator('#stk-pin').uncheck();
 console.log('PASS real LuCI: pause, history, favorites, alias, search, pair, table, resources, export and reset');
 // Real single-server probes: no fixture endpoint survives baseline setup.
 const firstProbe=firstCard.getByRole('button',{name:'Проверить',exact:true});
 await firstProbe.focus();
 await page.keyboard.press('Enter');
 await page.getByRole('status').filter({hasText:'Проверка завершена'}).waitFor({timeout:60000});
 await page.waitForFunction(()=>document.activeElement?.textContent==='Проверить' &&
   document.activeElement.closest('.stk-server')===document.querySelector('.stk-server'));
 await page.keyboard.press('Tab');
 assert.ok(await firstCard.locator('summary').evaluate(el=>el===document.activeElement));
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
 await action('Повторить неудачные замеры').click();
 await modal.getByText('Повторить неудачные замеры?',{exact:true}).waitFor();
 await modal.getByText('Задержка · серверов 11',{exact:true}).waitFor();
 assert.equal(await modal.getByRole('button',{name:'Повторить замеры',exact:true}).isVisible(),true);
 await action('Отмена').click();
 assert.equal(batchTokens.length,2,'opening and cancelling a retry must not run a batch');
 assert.equal(await page.locator('.stk-progress progress').count(),0);
 await page.getByRole('checkbox',{name:'Telegram Web',exact:true}).check();
 console.log('PASS real RPC: latency results for all 11 servers in '+(Date.now()-start)+' ms');
 // Controlled batch receipts exercise UI behavior without extra speed traffic.
 const fixture=structuredClone(actual);fixture.busy=false;fixture.last_success=1700000000;
 fixture.fetch_stage_error='generated_nodes_mismatch';fixture.downloaded_count=9;
 fixture.fetch_path='direct';fixture.control={ok:true,at:1700000000,failures:0};
 fixture.compatibility.warnings=['untested_versions'];
 fixture.compatibility.versions={openwrt:'25.12.5',podkop:'0.7.24',sing_box:'1.14.4'};
 let failId=fixture.nodes[0].id,delay=0,fetchToken;
 fixture.quality_upload_enabled=true;
 fixture.quality_long_supported=true;
 fixture.quality_direct_supported=true;
 const batches=[],preparedVersions=[],comparisons=[];
 await page.route('**/ubus/**',async route=>{
   const input=route.request().postDataJSON(),items=Array.isArray(input)?input:[input];
   if(!items.every(item=>item.params?.[1]==='podkop-tools'))return route.continue();
   const replies=[];
   for(const item of items){const kind=item.params[2],params=item.params[3]||{};
     if(kind==='status') {
       const snapshot=structuredClone(fixture);
       if(params.token&&snapshot.batch?.token!==params.token)snapshot.batch=null;
       if(snapshot.apply_result?.token!==params.token)delete snapshot.apply_result;
       if(snapshot.fetch_result?.token!==params.token)delete snapshot.fetch_result;
       replies.push({jsonrpc:'2.0',id:item.id,result:[0,snapshot]});
     } else if(kind==='history') {
       replies.push({jsonrpc:'2.0',id:item.id,result:[0,{ok:true,preview_version:fixture.pending_version,
         preview:{added:['Новый профиль'],removed:['Старый профиль'],changed:[]}}]});
     } else if(kind==='progress') {
       const batch=fixture.batch?.token===params.token?fixture.batch:null;
       replies.push({jsonrpc:'2.0',id:item.id,result:[0,{batch}]});
     } else if(kind==='quality_direct') {
       assert.equal(fixture.busy,false);comparisons.push(params);
       fixture.quality={at:1700000002,stale:false,direct_only:true,id:params.id,
         direct:{samples:2,aggregate_mbps:479.35,attempts:[
           {bytes:4194304,seconds:0.1,mbps:335.54,short_sample:true,limit:'bytes'},
           {bytes:29360128,seconds:0.46,mbps:510.61,short_sample:true,limit:'bytes'}
         ]}};
       fixture.batch={kind:'quality',token:params.token,state:'finished',done:1,total:1,quality:fixture.quality};
       replies.push({jsonrpc:'2.0',id:item.id,result:[0,{ok:true,queued:true}]});
     } else if(kind==='quality') {
       assert.equal(fixture.busy,false);comparisons.push(params);
       fixture.quality=params.extended ? {at:1700000001,stale:false,extended:true,
         direct:{delay_ms:50,mbps:280,samples:1,planned:1,short_samples:1,total_bytes:8388608,body_seconds:0.24,aggregate_mbps:280},
         proxy:{delay_ms:102,mbps:100,samples:1,planned:1,short_samples:0,total_bytes:8388608,body_seconds:0.671,aggregate_mbps:100},
         ping:{avg_ms:31,jitter_ms:5,loaded_ms:111,loss_pct:0,loaded_samples:1}}
       : {at:1700000000,stale:false,extended:false,
         direct:{delay_ms:50,mbps:78.5,min_mbps:71,max_mbps:81,samples:3,planned:3,aggregate_mbps:76.6,upload_mbps:4.7},
         proxy:{delay_ms:102,mbps:55.5,min_mbps:20,max_mbps:91,samples:2,short_samples:1,wide_spread:true,time_limited_samples:1,upload_error:'upload_failed'},
         ping:{avg_ms:31,jitter_ms:5,loaded_ms:111,loss_pct:0,loaded_samples:2}};
       fixture.batch={kind,token:params.token,state:'finished',done:1,total:1,quality:fixture.quality};
       replies.push({jsonrpc:'2.0',id:item.id,result:[0,{ok:true,queued:true}]});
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
         receipt.skipped=Object.keys(receipt.errors).length;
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
     } else {
       assert.equal(kind,'fetch');
       assert.match(params.token,/^[0-9a-f]{64}$/);
       fetchToken=params.token;
       Object.assign(fixture,{busy:true,subscription_progress:{stage:'baseline',elapsed_seconds:11}});
       replies.push({jsonrpc:'2.0',id:item.id,result:[0,{ok:true,queued:true,token:fetchToken}]});
     }
   }
   await route.fulfill({contentType:'application/json',body:JSON.stringify(Array.isArray(input)?replies:replies[0])});
 });
 const recommended=fixture.nodes.find(n=>!n.selected);
 fixture.recommendation={id:recommended.id,delay:277,mbps:105.9,short_sample:true,compared:3,total:11,samples:2};
 fixture.nodes.forEach((node,i)=>{node.source_group=i<6?1:2;});
 const primaryGroup=page.getByRole('region',{name:'Подписка 1',exact:true});
 const secondGroup=page.getByRole('region',{name:'Подписка 2',exact:true});
 await primaryGroup.waitFor();
 const recommendation=page.locator('.stk-recommendation');
 await recommendation.getByRole('button',{name:'Переключиться',exact:true}).waitFor();
 assert.ok((await recommendation.innerText()).includes(recommended.name));
 assert.match(await recommendation.innerText(),/277 мс.*105,9 Мбит.*короткая выборка/);
 assert.ok(!methods.includes('select'),'recommendations must never select automatically');
 assert.equal(await primaryGroup.locator('.stk-server').count(),6);
 assert.equal(await page.getByRole('region',{name:'Замеры',exact:true}).count(),1);
 assert.equal(await primaryGroup.locator('.stk-source-actions').count(),0);
 assert.equal(await secondGroup.locator('.stk-server').count(),5);
 assert.equal(await page.locator('.stk-server-active').count(),1);
 await page.setViewportSize({width:390,height:844});
 assert.ok(await primaryGroup.locator('.stk-server').nth(1).evaluate((card)=>card.offsetTop>card.previousElementSibling.offsetTop));
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
 await page.setViewportSize({width:1440,height:1000});
 fixture.recommendation=null;
 await recommendation.waitFor({state:'hidden'});
 console.log('PASS provider sections, advisory winner and active card, desktop and mobile');
 const notice=page.locator('.stk-notice');
 await notice.getByText('Генератор изменил список серверов',{exact:true}).waitFor();
 assert.ok((await notice.innerText()).includes('Серверов в новой подписке: 9. В текущем списке: ' + fixture.nodes.length + '.'));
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
 const checkSubscription=page.getByRole('button',{name:'Проверить подписку',exact:true});
 const subscriptionBar=page.getByRole('progressbar',{name:'Обновление подписки',exact:true});
 await checkSubscription.click();
 await page.getByText('Готовим текущую конфигурацию',{exact:true}).waitFor();
 assert.equal(await subscriptionBar.getAttribute('value'),null);
 assert.ok(await subscriptionBar.evaluate(el=>el.getAnimations().some(a=>a.playState==='running')),'activity is visible without a percentage');
 await page.emulateMedia({reducedMotion:'reduce'});
 assert.equal(await subscriptionBar.evaluate(el=>el.getAnimations().length),0,'honor reduced motion');
 await page.emulateMedia({reducedMotion:'no-preference'});
 assert.ok(await checkSubscription.isDisabled());
 assert.equal(await notice.count(),0,'old failure is hidden while fetching');
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'progress fits mobile');
 await page.screenshot({path:dir+'/subscription-mobile.png'});
 await page.setViewportSize({width:1440,height:1000});
 fixture.subscription_progress={stage:'candidate',elapsed_seconds:19};
 await page.getByText('Готовим новую конфигурацию',{exact:true}).waitFor();
 await page.screenshot({path:dir+'/subscription-desktop.png'});
 Object.assign(fixture,{busy:false,subscription_progress:null,fetch_stage_error:'generation_timeout',fetch_result:{token:fetchToken,ok:true}});
 await notice.getByText(/не успел подготовить конфигурацию/).waitFor();
 assert.ok(await checkSubscription.isEnabled());
 assert.equal(await subscriptionBar.count(),0);
 // A background job must update the summary without replacing an open selector.
 const sortControl=page.locator('#stk-server-sort');
 await sortControl.focus();
 Object.assign(fixture,{busy:true,subscription_progress:{stage:'download',elapsed_seconds:2}});
 await page.getByText('Скачиваем подписку',{exact:true}).waitFor();
 Object.assign(fixture,{busy:false,subscription_progress:null});
 await notice.getByText(/не успел подготовить конфигурацию/).waitFor();
 assert.equal(await subscriptionBar.count(),0);
 assert.ok(await sortControl.evaluate(el=>document.activeElement===el),'background updates preserve picker focus');
 await sortControl.blur();
 await page.setViewportSize({width:390,height:844});
 console.log('PASS subscription progress, stage updates and timeout, mobile and desktop');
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
 assert.match(await confirmation.innerText(),/Новый профиль[\s\S]*Старый профиль/);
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
 await page.getByRole('status').filter({hasText:'Пропущено: 11'}).waitFor({timeout:10000});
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
 // A different profile must not show a previous success or an empty caption.
 const staleFields=firstCard.locator('.stk-metrics dd');
 await staleFields.filter({hasText:/^Устарела/}).first().waitFor();
 assert.deepEqual(await staleFields.evaluateAll(rows=>rows.map(row=>row.firstChild.textContent)),['Устарела','Устарел','Устарела']);
 assert.equal(await staleFields.locator('.stk-when').count(),0);
 assert.doesNotMatch(await firstCard.innerText(),/Успех ·/);
 assert.ok(!(await firstCard.innerText()).includes('60,5'));
 assert.equal(await firstCard.getByText('ID сервера',{exact:true}).count(),0);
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
 const quality=page.locator('.stk-test-panel details');
 await quality.getByText('Диагностика канала',{exact:true}).click();
 await quality.getByRole('button',{name:'Сравнить каналы'}).click();
 const consent=page.getByRole('checkbox',{name:/Проверить отдачу/});
 const longChoice=page.getByRole('checkbox',{name:'Одна длинная загрузка на маршрут',exact:true});
 assert.equal(await longChoice.isChecked(),false);
 assert.equal(await consent.isChecked(),false);
 assert.equal(comparisons.length,0);
 await consent.check();
 await page.getByRole('button',{name:'Начать диагностику'}).click();
 await quality.getByText('78,5 Мбит/с',{exact:true}).waitFor();
 assert.equal(comparisons.length,1);
 assert.equal(comparisons[0].speed_bytes,fixture.speed_bytes);
 assert.equal(comparisons[0].id,fixture.selected_id);
 assert.equal(comparisons[0].upload,true);
 assert.equal(comparisons[0].extended,false);
 assert.ok((await quality.innerText()).includes('76,6 Мбит/с'));
 assert.match(await quality.innerText(),/Серия неполная.*вдвое или больше/);
 assert.match(await quality.innerText(),/Учтено загрузок с тайм-аутом/);
 assert.ok((await quality.innerText()).includes('111 мс'));
 assert.ok((await quality.innerText()).includes('Не удалось измерить отдачу'));
 await page.setViewportSize({width:390,height:844});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'channel comparison fits mobile');
 await quality.screenshot({path:dir+'/quality-mobile.png'});
 await quality.getByRole('button',{name:'Сравнить каналы'}).click();
 assert.equal(await consent.isChecked(),false);
 await longChoice.check();
 await page.getByText(/одну загрузку до .* на каждом маршруте/).waitFor();
 assert.equal(await consent.isChecked(),false);
 await page.getByRole('button',{name:'Начать диагностику'}).click();
 await quality.getByText('280 Мбит/с',{exact:true}).waitFor();
 assert.equal(comparisons.length,2);
 assert.equal(comparisons[1].extended,true);
 assert.equal(comparisons[1].upload,false);
 assert.equal(comparisons[1].speed_bytes,fixture.speed_bytes);
 assert.match(await quality.innerText(),/короче 0,5 с/);
 assert.match(await quality.innerText(),/По одному замеру нельзя оценить разброс/);
 assert.doesNotMatch(await quality.innerText(),/медиана|из 3/);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'long download fits mobile');
 await quality.screenshot({path:dir+'/quality-long-mobile.png'});
 const directButton=quality.getByRole('button',{name:'Измерить скорость без прокси'});
 await directButton.click();
 await page.getByText(/Всего до 32 МиБ/).waitFor();
 assert.equal(comparisons.length,2);
 await page.getByRole('button',{name:'Начать замер',exact:true}).click();
 await quality.getByText('479,4 Мбит/с',{exact:true}).waitFor();
 assert.equal(comparisons.length,3);
 assert.deepEqual(comparisons[2],{id:fixture.selected_id,token:comparisons[2].token,speed_bytes:fixture.speed_bytes,direct_bytes:33554432});
 assert.match(await quality.innerText(),/4 МиБ за 100 мс/);
 assert.match(await quality.innerText(),/28 МиБ за 460 мс/);
 assert.match(await quality.innerText(),/Обе загрузки короче 0,5 с/);
 assert.doesNotMatch(await quality.innerText(),/медиана|ICMP|Через Латвия|Отдача/);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'direct download fits mobile');
 await quality.screenshot({path:dir+'/quality-direct-mobile.png'});
 await page.setViewportSize({width:1440,height:1000});
 await quality.getByText('Диагностика канала',{exact:true}).click();
 const names=fixture.nodes.slice(0,3).map(node=>node.name);
 for(let i=0;i<3;i++){
   const node=fixture.nodes[i];node.test={latency:[400,200,10][i],mbps:[80,20,100][i],latency_stale:i===2,speed_stale:i===2};
 }
 const sort=page.getByRole('combobox',{name:'Сортировка'});
 await page.locator('#stk-pin').uncheck();
 await sort.selectOption('latency');
 await primaryGroup.locator('.stk-server h5').first().filter({hasText:names[1]}).waitFor();
 await sort.selectOption('speed');
 await primaryGroup.locator('.stk-server h5').first().filter({hasText:names[0]}).waitFor();
 assert.equal(await secondGroup.locator('.stk-server').count(),5);
 fixture.nodes=[];await page.getByText('Серверов пока нет.',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Загрузить серверы из MAIN',exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Запустить проверку',exact:true}).isDisabled(),true);
 await page.unroute('**/ubus/**');
 // Settings load the saved source and allow multiple lines.
 await page.goto(base+'/cgi-bin/luci/admin/services/podkop_tools/settings');
 await page.getByText('URL подписок',{exact:true}).waitFor();
 assert.equal(await page.locator('select[id$="apply_hour"] option').count(),24);
 assert.equal(await page.locator('select[id$="auto_select_hour"] option').count(),25);
 const speedFlag=page.locator('[data-name=auto_speed_enabled] input[type=checkbox]');
 const fullFlag=page.locator('[data-name=auto_speed_full] input[type=checkbox]');
 const speedLimit=page.locator('select[id$="auto_speed_mib"]');
 const previousSpeed=await speedFlag.isChecked();
 await speedFlag.check();
 const previousFull=await fullFlag.isChecked();
 await fullFlag.check();
 assert.equal(await speedLimit.inputValue(),'4');
 await speedLimit.selectOption('1');
 await speedFlag.uncheck();
 await speedLimit.waitFor({state:'hidden'});
 await speedFlag.check();
 assert.equal(await speedLimit.inputValue(),'1');
 await speedLimit.selectOption('4');
 await fullFlag.setChecked(previousFull);
 await speedFlag.setChecked(previousSpeed);
 assert.ok(settingsModuleLoaded,'the Settings tab loads the current module at its new URL');
 await page.getByText('Обязательные фрагменты ответа',{exact:true}).waitFor();
 await page.getByText('Срок хранения ожидающей версии, ч',{exact:true}).waitFor();
 await page.getByText(/без повторной загрузки можно в течение 5 минут/).waitFor();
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

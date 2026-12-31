// SPDX-License-Identifier: GPL-2.0-only
// Copyright (C) 2026 LuCI Subscription Toolkit contributors
// Stock Bootstrap in disposable OpenWrt. Real RPC first, controlled edge cases after.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async()=>{
 const browser=await chromium.launch({headless:true});
 try {
 const page=await browser.newPage({ignoreHTTPSErrors:true,hasTouch:true,viewport:{width:1440,height:1000}});
 const methods=[],batchTokens=[],errors=[];
 let serversModuleLoaded=false,settingsModuleLoaded=false;
 page.on('pageerror',e=>errors.push(e.message));
 page.on('response',response=>{
   if(!response.ok())return;
   const path=new URL(response.url()).pathname;
   if(path.endsWith('/view/podkop-tools/servers-v39.js'))serversModuleLoaded=true;
   if(path.endsWith('/view/podkop-tools/settings-v12.js'))settingsModuleLoaded=true;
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
 await page.locator('.stk-summary h2').waitFor();
 assert.ok(serversModuleLoaded,'the Servers tab loads the current module at its new URL');
 errors.length=0;
 const read=(token='')=>page.evaluate(async token=>{const rpc=await L.require('rpc');return rpc.declare({object:'podkop-tools',method:'status',params:['token'],expect:{}})(token);},token);
 const baseline=await read();assert.equal(baseline.nodes.length,11);assert.equal(baseline.nodes.find(n=>n.selected).name,'Латвия');
 const cards=page.locator('.stk-server'), firstCard=cards.first();
 const info=page.locator('dialog.stk-server-dialog[open]');
 const trigger=card=>card.locator('button.stk-open-server[aria-haspopup="dialog"]');
 const positions=()=>cards.evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().top+scrollY));
 const focused=locator=>locator.evaluate(el=>el===document.activeElement);
 const openInfo=async card=>{
   const before=await positions();
   await trigger(card).click();
   await info.waitFor();
   assert.deepEqual(await positions(),before,'the dialog never stretches a card or table row');
   assert.equal(await info.locator('h3').innerText(),await card.locator('h4,h5,td:first-child > strong').first().innerText());
   assert.ok(await focused(info.getByRole('button',{name:'Закрыть'})));
 };
 const assertInfoClosed=async card=>{
   await info.waitFor({state:'hidden'});
   // The native close event runs after the dialog loses its open attribute.
   await page.locator('dialog.stk-server-dialog #stk-server-name').waitFor({state:'detached'});
   assert.ok(await focused(trigger(card)),'focus returns to the same server after a status poll');
 };
 const closeInfo=async(card,esc=false)=>{
   if(esc)await page.keyboard.press('Escape');
   else await info.getByRole('button',{name:'Закрыть'}).click();
   await assertInfoClosed(card);
 };
 const aliasInput=info.getByLabel('Своё название',{exact:true});
 const pencil=info.getByRole('button',{name:'Переименовать сервер',exact:true});
 const saveName=info.getByRole('button',{name:'Сохранить название',exact:true});
 const editName=async()=>{
   assert.ok(await aliasInput.isHidden());
   assert.equal(await info.locator('details').count(),0);
   assert.ok(await pencil.evaluate(el=>{
     const title=el.previousElementSibling;
     const gap=el.getBoundingClientRect().left-title.getBoundingClientRect().right;
     return title.tagName==='H3' && gap>=0 && gap<=10;
   }),'pencil next to the server title');
   await pencil.click();
   assert.ok(await focused(aliasInput));
   assert.ok(await saveName.isVisible());
 };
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
 const measures=page.locator('#stk-test-toggle');
 const measureGroup=page.getByRole('group',{name:'Параметры проверки'});
 assert.ok(await measureGroup.isHidden());
 assert.equal(await measures.getAttribute('aria-expanded'),'false');
 assert.equal(await page.getByText('Диагностика',{exact:true}).count(),0);
 assert.equal(await page.getByText('Проверка связи по HTTPS',{exact:true}).count(),0);
 assert.ok(!methods.includes('statistics'));
 assert.ok(await page.locator('.stk-server-active').getByRole('button',{name:'Переключиться',exact:true}).count()===0);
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
 assert.deepEqual(await firstCard.locator('.stk-metrics dt').allTextContents(),['Задержка','Скорость']);
 assert.doesNotMatch(await firstCard.innerText(),/Telegram Web/);
 assert.equal(await firstCard.getByRole('button',{name:'Латвия',exact:true}).count(),1);
 assert.equal(await cards.getByText('Подробности',{exact:true}).count(),0);
 const touch=await page.context().newCDPSession(page);
 const metric=firstCard.locator('.stk-metrics dd').first();
 const swipe=async start=>{
   await firstCard.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
   const before=await page.evaluate(()=>scrollY);
   const {x,y,width,height}=await start.boundingBox();
   const send=(type,dy)=>touch.send('Input.dispatchTouchEvent',{type,
     touchPoints:type==='touchEnd'?[]:[{x:Math.round(x+width/2),y:Math.round(y+height/2)-dy}]
   });
   await send('touchStart',0);
   for(let dy=20;dy<=160;dy+=20)await send('touchMove',dy);
   // Finish the drag with the finger still to avoid a momentum scroll during the next tap.
   await page.waitForFunction(pos=>scrollY>pos+60,before,{timeout:3000});
   await page.waitForTimeout(100);
   await send('touchEnd');
   assert.equal(await info.count(),0,'scrolling over the card must not open it');
 };
 await swipe(metric);
 await swipe(firstCard.locator('.stk-pick'));
 await touch.detach();
 assert.equal(await page.locator('.stk-pick:checked').count(),0);
 await metric.tap();
 await info.waitFor();
 assert.equal(await info.locator('h3').innerText(),'Латвия');
 await closeInfo(firstCard);
 // A drag returning to its origin can still generate a native click.
 const point=await metric.boundingBox();
 await page.mouse.move(point.x+2,point.y+2);
 await page.mouse.down();
 await page.mouse.move(point.x-36,point.y+2);
 await page.mouse.move(point.x+2,point.y+2);
 await page.mouse.up();
 assert.equal(await info.count(),0,'dragging must not open the card');
 console.log('PASS mobile cards: native scroll over metrics and checkbox, single tap for details');
 await page.evaluate(()=>window.scrollTo(0,0));
 await page.screenshot({path:dir+'/servers-mobile.png'});
 assert.ok(await firstCard.evaluate(el=>el.getBoundingClientRect().top<innerHeight),'first server visible on mobile');
 await page.setViewportSize({width:320,height:680});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'narrow mobile width');
 await page.screenshot({path:dir+'/servers-narrow.png'});
 assert.ok(await page.locator('#stk-view').isHidden());
 await page.locator('#stk-filter-toggle').click();
 await page.locator('#stk-view').waitFor();
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'expanded mobile filters');
 await page.locator('#stk-filter-toggle').click();
 await page.setViewportSize({width:390,height:844});
 await measures.click();
 assert.ok(await measureGroup.isVisible());
 assert.equal(await measures.getAttribute('aria-expanded'),'true');
 assert.equal(await page.getByRole('checkbox',{name:'Задержка',exact:true}).isChecked(),true);
 assert.equal(await page.getByRole('checkbox',{name:'Telegram Web',exact:true}).isChecked(),true);
 assert.equal(await page.getByRole('checkbox',{name:'Скорость',exact:true}).isChecked(),false);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'measurement controls fit mobile');
 await measures.click();
 await firstCard.scrollIntoViewIfNeeded();
 await page.screenshot({path:dir+'/servers-mobile-actions.png',fullPage:true});
 assert.equal(await page.locator('.stk-server:not(.stk-server-active)').first().evaluate(el=>{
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
 assert.equal(await info.count(),0);
 assert.ok(await page.locator('#stk-favorites').isHidden());
 assert.ok(await page.locator('#stk-search').isVisible());
 await page.locator('#stk-filter-toggle').click();
 await page.locator('#stk-favorites').check();
 assert.equal(await cards.count(),1);
 await page.locator('#stk-favorites').uncheck();
 await firstCard.locator('.stk-star').click();
 await openInfo(firstCard);
 const heading=await info.locator('h3').boundingBox();
 const headingY=heading.y+heading.height/2;
 await page.mouse.click(heading.x+5,headingY);
 assert.ok(await info.isVisible(),'click inside leaves details open');
 await page.mouse.down();
 await page.mouse.move(4,headingY,{steps:5});
 await page.mouse.up();
 assert.ok(await info.isVisible(),'dragging from the title onto the backdrop leaves details open');
 await page.mouse.click(4,headingY);
 await assertInfoClosed(firstCard);
 await openInfo(firstCard);
 const subscriptionName=await info.locator('h3').innerText();
 await editName();
 await aliasInput.fill('Только в браузере');
 await aliasInput.press('Enter');
 await info.locator('h3').filter({hasText:'Только в браузере'}).waitFor();
 assert.ok(await focused(pencil));
 await closeInfo(firstCard,true);
 await firstCard.getByText('Только в браузере',{exact:true}).first().waitFor();
 await page.locator('#stk-search').fill('только в браузере');
 assert.equal(await cards.count(),1);
 const stableInput=await page.locator('#stk-search').elementHandle();
 await page.locator('#stk-search').press('Backspace');
 assert.ok(await stableInput.evaluate(n=>n.isConnected && document.activeElement===n));
 await page.locator('#stk-search').fill('');
 assert.ok(await action('Сбросить фильтры').isHidden());
 await page.locator('.stk-pick').nth(0).check();
 assert.equal(await info.count(),0);
 assert.ok(await measureGroup.isVisible(),'checking a server opens group measurements');
 await page.locator('.stk-pick').nth(1).check();
 await page.locator('.stk-compare').waitFor();
 assert.ok(await page.locator('.stk-compare th').filter({hasText:'Telegram Web'}).isVisible());
 await page.locator('#stk-view').selectOption('table');
 await page.locator('#stk-filter-toggle').click();
 assert.equal(await page.locator('.stk-list tbody tr').count(),11);
 assert.equal(await page.locator('.stk-list td[data-title="Telegram Web"]').count(),11);
 assert.equal(await page.locator('.stk-pick:checked').count(),2);
 await page.evaluate(()=>window.scrollTo(0,0));
 await page.screenshot({path:dir+'/table-comparison.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'table and comparison fit mobile');
 await page.screenshot({path:dir+'/table-mobile.png',fullPage:true});
 await openInfo(firstCard);
 await info.getByText(/В подписке · /).waitFor();
 assert.equal(await info.locator('.stk-reading').count(),3);
 await editName();
 assert.equal(await aliasInput.inputValue(),'Только в браузере');
 await aliasInput.fill('Отмена');
 await info.getByRole('button',{name:'Отменить переименование'}).click();
 assert.equal(await info.locator('h3').innerText(),'Только в браузере');
 assert.ok(await focused(pencil));
 const skipGroup=info.getByLabel('Пропускать в групповых замерах');
 await skipGroup.check();
 await skipGroup.uncheck();
 await editName();
 await aliasInput.fill('Не сохранять');
 await page.touchscreen.tap(195,10);
 await assertInfoClosed(firstCard);
 assert.equal(await firstCard.locator('td:first-child > strong').innerText(),'Только в браузере');
 console.log('PASS dialog backdrop: mouse, text selection, touch, discard draft and restore focus');
 await action('Снять отметки').click();
 await page.locator('#stk-filter-toggle').click();
 await page.locator('#stk-view').selectOption('cards');
 await page.getByText('Обслуживание роутера',{exact:true}).click();
 await action('Ресурсы и отчёт').click();
 await modal.getByText('Предпросмотр обезличенного отчёта').click();
 const preview=await modal.locator('pre').innerText();
 assert.equal(JSON.parse(preview).servers,11);
 assert.equal(JSON.parse(preview).toolkit,'0.8.5-r2');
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
 await openInfo(firstCard);
 await editName();
 assert.equal(await aliasInput.inputValue(),'Только в браузере');
 await aliasInput.fill('');
 await saveName.click();
 assert.equal(await info.locator('h3').innerText(),subscriptionName);
 await closeInfo(firstCard);
 await page.locator('#stk-filter-toggle').click();
 await page.locator('#stk-pin').uncheck();
 await page.locator('#stk-filter-toggle').click();
 console.log('PASS real LuCI: pause, history, favorites, alias, search, pair, table, resources, export and reset');
 // Real single-server probes: no fixture endpoint survives baseline setup.
 const firstProbe=firstCard.getByRole('button',{name:'Проверить',exact:true});
 await firstProbe.focus();
 await page.keyboard.press('Enter');
 await page.getByRole('status').filter({hasText:'Проверка завершена'}).waitFor({timeout:60000});
 await page.waitForFunction(()=>document.activeElement?.textContent==='Проверить' &&
   document.activeElement.closest('.stk-server')===document.querySelector('.stk-server'));
 await page.keyboard.press('Tab');
 assert.ok(await focused(trigger(cards.nth(1))),'next card starts with its server name');
 await page.keyboard.press('Enter');
 await info.waitFor();
 await closeInfo(cards.nth(1),true);
 assert.ok(methods.includes('batch'));
 let actual=await read();assert.equal(actual.selected_id,baseline.selected_id);
 assert.ok(actual.nodes[0].test.latency_at);assert.ok(actual.nodes[0].test.service.at);
 assert.equal(actual.nodes[0].test.latency_stale,false);assert.equal(actual.nodes[0].test.service.stale,false);
 assert.ok(!methods.some(m=>['select','apply','apply_prepared','seed'].includes(m)));
 console.log('PASS real RPC: latency/service, cleanup, unchanged Selector');
 const start=Date.now();
 assert.ok(await measureGroup.isHidden());
 await measures.click();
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
 for (const n of actual.nodes) {
   const error=n.test.latency_error;
   assert.ok(error,'unreachable endpoint has a latency error');
   const label={transfer_timeout:'Тайм-аут',tls_failed:'Сбой TLS',dns_failed:'Сбой DNS',connect_failed:'Нет соединения'}[error] || 'Замер не удался';
   assert.equal((await page.locator('[data-server="'+n.id+'"] .stk-metrics dd').first().innerText()).split('\n')[0],label);
 }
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
 let waitStats;
 const fixture=structuredClone(actual);fixture.busy=false;fixture.last_success=1700000000;
 fixture.fetch_stage_error='generated_nodes_mismatch';fixture.downloaded_count=9;
 fixture.fetch_path='direct';fixture.control={ok:true,at:Math.floor(Date.now()/1000),failures:0,delay:171};
 fixture.compatibility.warnings=['untested_versions'];
 fixture.compatibility.versions={openwrt:'25.12.5',podkop:'0.7.24',sing_box:'1.14.4'};
 let failId=fixture.nodes[0].id,delay=0,fetchToken;
 fixture.quality_upload_enabled=true;
 fixture.quality_long_supported=true;
 fixture.quality_direct_supported=true;
 const batches=[],preparedVersions=[],comparisons=[],viaChecks=[],finalistChecks=[];
 const sites=['youtube','telegram','x','chatgpt','google','instagram','discord'], requestsBySite=[];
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
     } else if(kind==='import_report') {
       assert.equal(params.source,2);
       const rejected=Array.from({length:10},(_,i)=>({record:i+16,protocol:'vless',
         reason:i<6?'vless_fm':i<9?'unsupported_vless_encryption':'vless_encryption_fm'}));
       replies.push({jsonrpc:'2.0',id:item.id,result:[0,{ok:true,source:2,revision:fixture.import_summary.revision,rejected}]});
     } else if(kind==='site_via') {
       viaChecks.push(params);
       replies.push({jsonrpc:'2.0',id:item.id,result:[0,{ok:true,site:params.site,at:1700000000,http_status:403,delay_ms:182}]});
     } else if(kind==='site_check') {
       const key=params.site;
       assert.ok(sites.includes(key));
       requestsBySite.push(key);
       const failed=key==='discord';
       replies.push({jsonrpc:'2.0',id:item.id,result:[0,{ok:true,site:key,at:1700000000,dns:'fakeip',
         ...(key==='youtube'?{attempts:3,samples:3,min_ms:121,max_ms:720}:{}),
         http_status:failed?null:key==='chatgpt'?403:200,error:failed?'transfer_timeout':null,
         delay_ms:failed?null:[142,221,167,235,65,1128,0][sites.indexOf(key)]}]});
     } else if(kind==='history') {
       replies.push({jsonrpc:'2.0',id:item.id,result:[0,{ok:true,preview_version:fixture.pending_version,
         outages:[{id:fixture.nodes[0].id,first_failed:1700000000,at:1700000030,ended_at:1700000036,
                   switched:true,wan:true,dns:true,direct:true,vpn:false,reason:'vpn',http_status:204}],
         preview:{added:['Новый профиль'],removed:['Старый профиль'],changed:[],preferred_removed:3}}]});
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
     } else if(kind==='batch'&&fixture.recommendation&&params.ids.length===2) {
       finalistChecks.push(params);
       fixture.batch={token:params.token,state:'finished',done:2,total:2,remaining:0,successful:4,errors:{},
          pair:{[params.ids[0]]:{delay:71,service_ok:true},[params.ids[1]]:{delay:49,service_ok:true}}};
       fixture.recommendation=null;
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
             if(metric==='latency'){
               // Match write_latency_test: a successful retry replaces a previous TLS error.
               delete n.test.latency_error;
               delete n.test.latency_ok_at;
               Object.assign(n.test,{latency:154,latency_at:at,latency_stale:false,latency_expired:false,
                 latency_curl_code:0,latency_http_status:204});
               receipt.latency[id]=154;
             }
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
       const slow=waitStats && params.period==='7d';
       if(slow)await waitStats;
       const hour=Math.floor(Date.now()/3600000)*3600;
       replies.push({jsonrpc:'2.0',id:item.id,result:[0,{id:params.id,period:params.period,rows:[
         {hour:hour-7200,attempts:4,successes:slow?1:3,delay_sum:300,delay_count:3,delay_min:80,delay_max:120,failures:1,switches:0},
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
 const activeId=fixture.nodes.find(n=>n.selected).id;
 Object.assign(fixture.policy,{stability_enabled:true,quarantine_enabled:true});
 recommended.quarantine_until=Math.floor(Date.now()/1000)+3600;
 fixture.decisions=[
   {at:1700000000,active_id:activeId,winner_id:recommended.id,switched:false,reason:'margin'},
   {at:1699913600,active_id:'f'.repeat(64),winner_id:activeId,switched:true,reason:'switched',assessment:'improved',before_ms:182,after_ms:109}
 ];
 fixture.recommendation={id:recommended.id,delay:277,mbps:105.9,short_sample:true,compared:3,total:11,samples:2,
   speed_samples:1,service:true,skipped:{excluded:1,unreachable:2,latency:0,service:3,speed:2},
   at:1700000000,active_id:activeId,active:{delay:377,mbps:73.3},runner_up_id:activeId,runner_up:{delay:377,mbps:73.3}};
 fixture.survey={active_id:activeId,winner_id:recommended.id,at:1700000000,done:11,total:11,compared:8,
   active:{delay:377,mbps:73.3},winner:{delay:277,mbps:105.9,short_sample:true},raw_active:{delay:372,mbps:73.3},
   raw_winner:{delay:277,mbps:105.9,short_sample:true},bypassed:2,
   confirm_active:{delay:301,mbps:70,short_sample:true},confirm_winner:{delay:310,mbps:72},improvement_ms:50,improvement_percent:20,
   reason:'unconfirmed',stale:false,quarantined:1,active_penalty_percent:0,winner_penalty_percent:12.5};
 fixture.import_summary={at:1700000000,revision:'a'.repeat(64),sources:[
   {format:'json',profiles:13,total:13,accepted:12,without_fragment:10,reasons:{unsupported_protocol:1}},
   {format:'base64',profiles:25,total:25,accepted:15,reasons:{vless_fm:6,unsupported_vless_encryption:3,vless_encryption_fm:1}}]};
 fixture.fetch_stage_error=null;
 fixture.pending=true;
 fixture.pending_count=27;
 fixture.last_switch_at=Math.floor(Date.now()/1000)-7200;
 fixture.last_switch_reason='best_latency';
 await measures.click();
 assert.ok(await measureGroup.isHidden());
 fixture.nodes.forEach((node,i)=>{node.source_group=i<6?1:2;});
 const primaryGroup=page.getByRole('region',{name:'Подписка 1',exact:true});
 const secondGroup=page.getByRole('region',{name:'Подписка 2',exact:true});
 await primaryGroup.waitFor();
 const recommendation=page.locator('.stk-recommendation');
 await recommendation.getByRole('button',{name:'Переключиться',exact:true}).waitFor();
 const quarantinedCard=page.locator('.stk-server[data-server="'+recommended.id+'"]');
 await quarantinedCard.getByText(/Карантин до /).waitFor();
 assert.ok(await quarantinedCard.getByRole('button',{name:'Переключиться',exact:true}).isEnabled());
 assert.ok((await recommendation.innerText()).includes(recommended.name));
 assert.match(await recommendation.innerText(),/277 мс.*105,9 Мбит.*короткая выборка/);
 assert.doesNotMatch(await recommendation.innerText(),/Исключены настройками|Короткий замер|Пропущено до перепроверки/);
 assert.ok(!methods.includes('select'),'recommendations must never select automatically');
 assert.ok(!methods.includes('import_report')&&!methods.includes('site_check'),'no automatic diagnostic requests');
 assert.ok((await page.locator('.stk-summary').innerText()).includes('В списке 11 · Подготовлено 27'));
 await page.evaluate(()=>window.scrollTo(0,0));
 await page.screenshot({path:dir+'/report-summary.png'});
 await action('Сравнить результаты').click();
 await modal.getByText('Лучшее расчётное время загрузки 1 МиБ').waitFor();
 const manualComparison=await modal.innerText();
 assert.match(manualComparison,/356,2 мс.*≈ 105,9 Мбит.*Короткий замер.*0,5 с/s);
 assert.match(manualComparison,/Замеров задержки 2.*Замеров скорости 1/s);
 assert.match(manualComparison,/Исключены настройками — 1.*Не ответили на обе пробы — 2.*Не прошли проверку сервиса — 3.*Нет замера скорости — 2/s);
 assert.doesNotMatch(manualComparison,/карантин|поправк|Нет замера задержки|Пропущено до перепроверки/i);
 await page.screenshot({path:dir+'/comparison-desktop.png',animations:'disabled'});
 await page.setViewportSize({width:390,height:844});
 assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'manual recommendation fits mobile');
 await page.screenshot({path:dir+'/comparison-mobile.png',animations:'disabled'});
 await action('Закрыть').click();
 await action('Почему выбран?').click();
 await modal.getByText(/5 из 6 .*83,33 %/).waitFor();
 assert.match(await modal.innerText(),/Выбран автоматически · .*Итоги автовыбора/s);
 await modal.getByText('Перепроверка',{exact:true}).waitFor();
 assert.match(await modal.innerText(),/Повторный замер не подтвердил/);
 assert.match(await modal.innerText(),/В карантине 1.*на старте \+0 %.*у лидера \+12,5 %/s);
 const surveyReport=await modal.innerText();
 assert.match(surveyReport,/Пропущено до перепроверки — 2.*выше в рейтинге.*пороги/s);
 assert.equal(surveyReport.match(/≈ [\d,]+ Мбит/g)?.length,3);
 assert.equal(surveyReport.match(/Короткий замер/g)?.length,1);
 assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'scheduled selection fits mobile');
 await page.screenshot({path:dir+'/survey-report-mobile.png',animations:'disabled'});
 await modal.getByText('Решения за 7 дней',{exact:true}).click();
 assert.match(await modal.innerText(),/меньше порога.*Сервер вне списка.*улучшил.*182 мс.*109 мс/is);
 assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'decision history fits mobile');
 await action('Закрыть').click();
 assert.ok(await action('Почему выбран?').evaluate(el=>document.activeElement===el));
 await action('История изменений').click();
 await modal.locator('summary').filter({hasText:'С роутера контроль прошёл'}).click();
 assert.match(await modal.innerText(),/Сервер сменился через 36 с.*DNS.*Имя разрешено.*HTTP 204.*HTTPS через VPN.*Ошибка/s);
 assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'outage report fits mobile');
 await page.screenshot({path:dir+'/outage-mobile.png',animations:'disabled'});
 await action('Закрыть').click();
 assert.match(await page.locator('.stk-current').innerText(),/HTTPS за 7 дней · 83,33 %/);
 let sendStats;
 waitStats=new Promise(resolve=>{sendStats=resolve;});
 await action('Почему выбран?').click();
 await modal.getByText('Загружаем статистику HTTPS…',{exact:true}).waitFor();
 await action('Закрыть').click();
 sendStats();
 await page.locator('.stk-current').getByText(/HTTPS за 7 дней · 50 %/).waitFor();
 waitStats=null;
 assert.ok(await action('Почему выбран?').evaluate(el=>document.activeElement===el),'late statistics keep focus');
 await action('Подходит 27 из 38').click();
 await modal.getByText('Какие записи пропущены?',{exact:true}).nth(1).click();
 await modal.getByText('№ 25',{exact:true}).waitFor();
 assert.ok((await modal.innerText()).includes('Подходит 15 из 25'));
 assert.ok((await modal.innerText()).includes('Без TCP-фрагментации Xray — 10'));
 for (const width of [320,390,768,1440]) {
   await page.setViewportSize({width,height:844});
   assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth),'report overflow '+width);
   if (width===390||width===1440) await page.screenshot({path:dir+'/import-report-'+width+'.png',animations:'disabled'});
 }
 await action('Закрыть').click();
 assert.ok(!methods.includes('select'),'reports are read-only');
 delete fixture.import_summary;
 delete fixture.survey;
 fixture.fetch_stage_error='generated_nodes_mismatch';
 fixture.pending=false;
 assert.equal(await primaryGroup.locator('.stk-server').count(),6);
 assert.ok(await measureGroup.isHidden());
 assert.equal(await primaryGroup.locator('.stk-source-actions').count(),0);
 assert.equal(await secondGroup.locator('.stk-server').count(),5);
 assert.equal(await page.locator('.stk-server-active').count(),1);
 assert.equal(await primaryGroup.locator('.stk-server').last().getAttribute('data-server'),recommended.id);
 await page.locator('#stk-filter-toggle').click();
 const hideQuarantine=page.getByRole('checkbox',{name:'Скрыть серверы в карантине'});
 for(const [width,view] of [[1440,'cards'],[1440,'table'],[390,'table'],[390,'cards']]){
   await page.setViewportSize({width,height:844});
   await page.locator('#stk-view').selectOption(view);
   await hideQuarantine.check();
   assert.equal(await quarantinedCard.count(),0);
   assert.equal(await cards.count(),10);
   assert.equal(await page.locator('.stk-server-active').count(),1);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'quarantine filter fits '+width);
   await hideQuarantine.uncheck();
   assert.equal(await cards.count(),11);
 }
 await page.locator('#stk-filter-toggle').click();
 await openInfo(quarantinedCard);
 await info.getByText(/Карантин до/).waitFor();
 const viaChoice=info.getByRole('combobox',{name:'Сайт через этот сервер'});
 await viaChoice.selectOption('chatgpt');
 assert.equal(viaChecks.length,0);
 const viaButton=info.getByRole('button',{name:'Проверить сайт',exact:true});
 await viaButton.focus();
 await page.keyboard.press('Enter');
 await info.getByText(/HTTP 403.*182 мс/).waitFor();
 assert.ok(await focused(viaButton),'restore focus after the site check');
 assert.deepEqual(viaChecks,[{id:recommended.id,site:'chatgpt'}]);
 assert.deepEqual(requestsBySite,[]);
 assert.equal(await page.locator('.stk-server-active').getAttribute('data-server'),activeId);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'isolated checks fit mobile');
 await closeInfo(quarantinedCard,true);
 await page.setViewportSize({width:390,height:844});
 assert.ok(await primaryGroup.locator('.stk-server').nth(1).evaluate((card)=>card.offsetTop>card.previousElementSibling.offsetTop));
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
 await action('Сравнить результаты').click();
 await action('Повторить топ-2').click();
 const repeatedPair=page.getByRole('table',{name:'Повтор двух лидеров'});
 await repeatedPair.waitFor();
 assert.match(await repeatedPair.innerText(),/71 мс.*49 мс.*Доступен/s);
 assert.doesNotMatch(await repeatedPair.innerText(),/105,9|277 мс/);
 assert.equal(finalistChecks.length,1);
 assert.deepEqual(finalistChecks[0].ids,[recommended.id,activeId]);
 assert.deepEqual(finalistChecks[0].kinds,['latency','service']);
 assert.ok(!methods.includes('select'),'neither a site check nor a repeat changes the route');
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'fresh comparison fits mobile');
 await page.setViewportSize({width:1440,height:1000});
 delete recommended.quarantine_until;
 await quarantinedCard.getByText(/Карантин до /).waitFor({state:'hidden'});
 await recommendation.waitFor({state:'hidden'});
 console.log('PASS provider sections, advisory winner and active card, desktop and mobile');
 const notice=page.locator('.stk-notice');
 await notice.getByText('Генератор изменил список серверов',{exact:true}).waitFor();
 assert.ok((await notice.innerText()).includes('Серверов в новой подписке: 9. В текущем списке: ' + fixture.nodes.length + '.'));
 assert.equal(await page.getByText('Нет готового обновления',{exact:true}).count(),0);
 assert.equal(await page.locator('.stk-dashboard').getByText('Совместимость',{exact:true}).count(),0);
 assert.equal(await page.getByText('Диагностика',{exact:true}).count(),0);
 assert.match(await page.locator('.stk-current').innerText(),/HTTPS · 171 мс/);
 const siteRow=page.locator('.stk-sites');
 await action('Проверить YouTube').focus();
 await page.keyboard.press('Enter');
 await siteRow.getByText('142 мс',{exact:true}).waitFor();
 assert.ok(await action('Проверить YouTube').evaluate(el=>document.activeElement===el),'site test restores focus');
 assert.deepEqual(requestsBySite,['youtube']);
 await action('Проверить все').click();
 await siteRow.getByText('Тайм-аут',{exact:true}).waitFor();
 await action('Проверить все').waitFor();
 assert.deepEqual(requestsBySite,['youtube',...sites]);
 await siteRow.getByText('HTTP 403',{exact:true}).waitFor();
 assert.ok(!methods.includes('select'));
 for (const width of [1440,1200,1024,768,390,320]) {
   await page.setViewportSize({width,height:900});
   assert.ok(await siteRow.evaluate(el=>Array.from(el.querySelectorAll('button')).every(b=>
     b.scrollWidth<=b.clientWidth+1&&b.offsetHeight>=28)&&el.scrollWidth<=el.clientWidth+1),'site widths '+width);
   assert.equal(await siteRow.locator('.stk-site').evaluateAll(cards=>new Set(cards.map(n=>n.offsetTop)).size),
     width>=1200?1:2,'compact grid on '+width);
   assert.ok(await page.locator('#stk-site-all > span').evaluate(s=>{
     const word=document.createRange();word.setStart(s.firstChild,0);word.setEnd(s.firstChild,9);
     return word.getClientRects().length===1;
   }),'keep the action word intact at '+width);
   if(width===1440||width===390||width===320)await siteRow.screenshot({path:dir+'/sites-'+width+'.png'});
 }
 await action('Подробности проверки сайтов').click();
 assert.match(await modal.innerText(),/Ответ Podkop.*HTTP 200.*142 мс/);
 assert.match(await modal.innerText(),/Успешных замеров 3 из 3.*121–720 мс/);
 assert.match(await modal.innerText(),/HTTP 403.*235 мс/);
 assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
 await action('Закрыть').click();
 assert.ok(await action('Подробности проверки сайтов').evaluate(el=>el===document.activeElement));
 console.log('PASS report details, decision, comparison and site diagnostics without switching');
 const error=page.getByRole('status').filter({hasText:'Нет ответа по HTTPS'});
 assert.ok(await error.isHidden());
 fixture.recovery={fast:true,stage:'fetch'};
 fixture.control={ok:false,at:Math.floor(Date.now()/1000),failures:2};
 await error.waitFor();
 assert.match(await error.innerText(),/Неудачные пробы · 2/);
 assert.match(await error.innerText(),/Поиск рабочего резерва/);
 assert.equal(await page.locator('.stk-connected').count(),0);
 await page.setViewportSize({width:997,height:900});
 await page.evaluate(()=>document.documentElement.setAttribute('data-darkmode','true'));
 await page.screenshot({path:dir+'/failure-dark.png'});
 await page.setViewportSize({width:390,height:844});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'failure fits mobile');
 await page.screenshot({path:dir+'/failure-mobile.png'});
 await page.evaluate(()=>document.documentElement.removeAttribute('data-darkmode'));
 delete fixture.recovery;
 fixture.control={ok:true,at:Math.floor(Date.now()/1000),failures:0,delay:172};
 await error.waitFor({state:'hidden'});
 await page.locator('.stk-connected').waitFor();
 await measures.click();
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
 await page.locator('#stk-filter-toggle').click();
 await sortControl.focus();
 Object.assign(fixture,{busy:true,subscription_progress:{stage:'download',elapsed_seconds:2}});
 await page.getByText('Скачиваем подписку',{exact:true}).waitFor();
 Object.assign(fixture,{busy:false,subscription_progress:null});
 await notice.getByText(/не успел подготовить конфигурацию/).waitFor();
 assert.equal(await subscriptionBar.count(),0);
 assert.ok(await sortControl.evaluate(el=>document.activeElement===el),'background updates preserve picker focus');
 await sortControl.blur();
 await page.locator('#stk-filter-toggle').click();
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
 assert.match(await confirmation.innerText(),/Предпочтительный сервер №3/);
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
 await page.getByRole('status').filter({hasText:/^Автоматизация выключена$/}).waitFor();
 fixture.enabled=previousEnabled;
 await page.screenshot({path:dir+'/statistics-mobile.png',fullPage:true});
 await page.setViewportSize({width:1440,height:1000});
 await page.getByText('Статистика HTTPS',{exact:true}).click();
 console.log('PASS lazy statistics SVG graphs and mobile gaps');
 await page.getByRole('button',{name:'Запустить проверку',exact:true}).click();
 await page.getByRole('status').filter({hasText:'Проверено 11 из 11'}).waitFor({timeout:10000});
 assert.equal(batches.length,1);assert.equal(batches[0].ids.length,11);assert.deepEqual(batches[0].kinds,['latency','service']);
 assert.equal(await page.locator('.stk-latency-medium').filter({hasText:'154 мс'}).count(),11);
 const failedCard=page.locator('.stk-server[data-server="'+failId+'"]');
 assert.doesNotMatch(await failedCard.innerText(),/Telegram Web|Недоступен/);
 await openInfo(failedCard);
 const serviceReading=info.locator('.stk-reading').filter({hasText:'Telegram Web'});
 await serviceReading.getByText('Не удалось проверить TLS').waitFor();
 assert.match(await serviceReading.innerText(),/Telegram Web\s+Недоступен/);
 await closeInfo(failedCard);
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
 assert.equal(await firstCard.locator('details').count(),0);
 assert.equal(await info.count(),0);
 await openInfo(firstCard);
 const ping=info.getByRole('button',{name:'Измерить задержку',exact:true});
 await ping.click();
 await info.locator('.stk-reading').filter({hasText:'Задержка'}).getByText('154 мс',{exact:true}).waitFor({timeout:10000});
 assert.doesNotMatch(await info.locator('.stk-reading').filter({hasText:'Задержка'}).innerText(),/Ошибка|TLS|curl 35/);
 assert.ok(await focused(ping),'focus after an individual measurement');
 assert.deepEqual(batches.at(-1).kinds,['latency']);
 await editName();
 await aliasInput.fill('Несохранённое название');
 fixture.nodes[0].test={latency:154,latency_at:1700000000,latency_stale:true,mbps:60.5,at:1700000000,speed_stale:true,service:{at:1700000000,ok:true,stale:true}};
 // A different profile must not show a previous success or an empty caption.
 const staleFields=firstCard.locator('.stk-metrics dd');
 await staleFields.filter({hasText:/^Устарела/}).first().waitFor();
 assert.deepEqual(await staleFields.evaluateAll(rows=>rows.map(row=>row.firstChild.textContent)),['Устарела','Устарела']);
 assert.match(await info.innerText(),/Telegram Web\s+Устарел/);
 assert.doesNotMatch(await info.innerText(),/60,5|154 мс/);
 assert.equal(await staleFields.locator('.stk-when').count(),0);
 assert.doesNotMatch(await firstCard.innerText(),/Успех ·/);
 assert.ok(!(await firstCard.innerText()).includes('60,5'));
 assert.equal(await firstCard.getByText('ID сервера',{exact:true}).count(),0);
 await info.getByText('Между замерами нужна пауза в минуту',{exact:true}).waitFor();
 await page.waitForTimeout(3200);
 assert.equal(await aliasInput.inputValue(),'Несохранённое название','poll preserves the alias draft');
 assert.ok(await focused(aliasInput));
 for (const width of [1440,768,390,320]) {
   await page.setViewportSize({width,height:844});
   assert.ok(await info.evaluate(el=>el.scrollWidth<=el.clientWidth),'server panel fits '+width);
   assert.ok(await saveName.evaluate(el=>el.scrollWidth<=el.clientWidth));
   await info.screenshot({path:dir+'/server-rename-'+width+'.png'});
 }
 await aliasInput.press('Escape');
 await pencil.waitFor();
 assert.ok(await focused(pencil));
 assert.doesNotMatch(await info.locator('h3').innerText(),/Несохранённое название/);
 await info.screenshot({path:dir+'/server-details-320.png'});
 await closeInfo(firstCard,true);
 assert.doesNotMatch(await firstCard.innerText(),/Несохранённое название/);
 console.log('PASS server dialog: no grid shift, table, local draft, single probes, keyboard focus, 320–1440 px');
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
 // Interleave both subscriptions. Only the expired values remain visible.
 fixture.nodes.forEach((node,i)=>{
   node.test={latency:[400,200,10,520,760,null,320,100,710,800,550][i],
     mbps:[80,20,100,45,38,12,22,110,41,52,36][i],latency_stale:i===2||i===7,speed_stale:i===2||i===7,
     latency_expired:i===7,speed_expired:i===7};
   if(i===5)node.test.latency_error='tls_failed';
 });
 const sortedRows=page.locator('.stk-server[data-server]');
 await sortedRows.filter({hasText:'100 мс (устарела)'}).first().waitFor();
 await page.locator('#stk-filter-toggle').click();
 for(const [mode,indices] of [['latency',[7,1,6,0,3,10,8,4,9,2,5]],['speed',[7,0,9,3,8,4,10,6,1,5,2]]]){
   await sortControl.selectOption(mode);
   assert.deepEqual(await sortedRows.evaluateAll(rows=>rows.map(r=>r.dataset.server)),indices.map(i=>fixture.nodes[i].id));
 }
 await sortControl.selectOption('subscription');
 assert.equal(await secondGroup.locator('.stk-server').count(),5);
 console.log('PASS global metric order, expired and hidden measurements');
 fixture.nodes=[];await page.getByText('Серверов пока нет.',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Загрузить серверы из MAIN',exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Запустить проверку',exact:true}).isDisabled(),true);
 await page.unroute('**/ubus/**');
 // Settings load the saved source and allow multiple lines.
 await page.goto(base+'/cgi-bin/luci/admin/services/podkop_tools/settings');
 await page.getByText('URL подписок',{exact:true}).waitFor();
 assert.equal(await page.locator('select[id$="apply_hour"] option').count(),24);
 assert.equal(await page.locator('select[id$="auto_select_hour"] option').count(),25);
 for(const id of ['stability_enabled','quarantine_enabled','fast_recovery']){
   const flag=page.locator('[data-name="'+id+'"] input[type=checkbox]');
   assert.equal(await flag.count(),1);
   assert.equal(await flag.isChecked(),false,id+' is opt-in');
 }
 const fastFlag=page.locator('[data-name=fast_recovery] input[type=checkbox]');
 const seconds=page.locator('input[id$="failure_seconds"]');
 const failures=page.locator('input[id$="failure_count"]');
 const defaults=[await seconds.inputValue(),await failures.inputValue()];
 await seconds.fill('150');
 await failures.fill('4');
 await fastFlag.check();
 await seconds.waitFor({state:'hidden'});
 await failures.waitFor({state:'hidden'});
 await fastFlag.uncheck();
 await seconds.waitFor({state:'visible'});
 await failures.waitFor({state:'visible'});
 assert.deepEqual([await seconds.inputValue(),await failures.inputValue()],['150','4']);
 await seconds.fill(defaults[0]);
 await failures.fill(defaults[1]);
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

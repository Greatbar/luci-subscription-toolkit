// SPDX-License-Identifier: GPL-2.0-only
// Runs actual LuCI views; statistics are loaded only by explicit panel interactions.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../htdocs/luci-static/resources/view/podkop-tools');
function E(tag, attrs = {}, children = []) { return { tag, attrs, children: Array.isArray(children) ? children : [children] }; }
function walk(n) { return n && typeof n === 'object' ? [n, ...n.children.flatMap(walk)] : []; }
function text(n) { return n == null ? '' : typeof n === 'object' ? n.children.map(text).join(' ') : String(n); }
function harness() {
  const requests = [], polls = [], options = [];
  const a = 'a'.repeat(64), b = 'b'.repeat(64), hour = Math.floor(Date.now() / 3600000) * 3600;
  const state = { preferred_id: a, selection_origin: 'failure', last_switch_reason: 'active_unavailable', recovery: { stage: 'reserves', cursor: 2 },
    policy: { latency_enabled: true, cooldown_until: hour + 600 }, nodes: [{ id: a, name: 'Предпочтение' }, { id: b, name: '<script>bad</script>', selected: true }] };
  let response = { basis: 'HTTPS_CONTROL_ENDPOINT', coverage_start: hour - 10800, rows: [
    { hour: hour - 10800, attempts: 2, successes: 1, delay_sum: 40, delay_min: 40, delay_max: 40, failures: 1, switches: 0 },
    { hour: hour - 3600, attempts: 2, successes: 2, delay_sum: 100, delay_min: 40, delay_max: 60, failures: 0, switches: 1 },
    { hour, attempts: 0, successes: 0, delay_sum: 0, delay_min: null, delay_max: null, failures: 0, switches: 0 }
  ], totals: { attempts: 4, successes: 3, failures: 1, switches: 1 } };
  const rpc = { declare: spec => async (...args) => { requests.push({ method: spec.method, args }); return spec.method === 'status' ? state : spec.method === 'statistics' ? response : { ok: true }; } };
  const document = { addEventListener() {}, createElementNS(ns, tag) { const el = E(tag); el.ns = ns; el.setAttribute = (k, v) => { el.attrs[k] = String(v); }; el.appendChild = c => el.children.push(c); return el; } };
  const form = { NamedSection: 0, Flag: 1, Value: 2, ListValue: 3, DynamicList: 4, Map: class { section() { return { option(type, name, label, description) { const o = { name, type, label, description, values: [], value(k,v) { this.values.push([k,v]); }, dependencies: [], depends(key,v) { this.dependencies.push(typeof key === 'object' ? key : { [key]: v }); }, checkDepends() { return false; } }; options.push(o); return o; } }; } render() { return E('form'); } } };
  const globals = { E, rpc, document, form, view: { extend: v => v }, dom: { content: (n, c) => { n.children = [c]; } }, poll: { add: f => polls.push(f) }, ui: { addNotification() {} }, L: { hasViewPermission: () => true } };
  return { a, b, state, requests, polls, options, setResponse(v) { response = v; }, load(name) { return new Function(...Object.keys(globals), fs.readFileSync(path.join(root, name + '.js'), 'utf8'))(...Object.values(globals)); } };
}
(async () => {
  const h = harness(), v = h.load('dashboard'), tree = v.render(await v.load());
  assert.ok(text(tree).includes('Предпочтительный сервер Предпочтение'));
  assert.ok(text(tree).includes('Нет ответа активного сервера'));
  assert.ok(text(tree).includes('Проверка резервов'));
  h.state.preferred_id = h.b;
  h.state.selection_origin = 'manual'; h.state.last_switch_reason = 'selected';
  v.redraw(h.state);
  const summary = walk(tree).find(n => n.attrs['aria-label'] === 'Сводка');
  assert.ok(text(summary).includes('Активный сервер <script>bad</script>'));
  assert.ok(text(summary).includes('Выбран вручную'));
  assert.ok(!text(summary).includes('Предпочтительный сервер Предпочтение'));
  assert.ok(!text(tree).includes('Причина переключения Выбор пользователя'));
  h.state.preferred_id = h.a;
  v.redraw(h.state);
  h.state.antigravity = { mode: 'selector', selected_id: h.b, reason: 'node_removed' };
  v.redraw(h.state);
  assert.ok(!text(summary).includes('Antigravity'));
  assert.ok(!text(tree).includes('Сервер удалён из подписки'));
  const probeHarness = harness(), probeView = probeHarness.load('dashboard');
  probeHarness.state.control = {ok: null, at: 1700000000, failures: 0};
  assert.ok(text(probeView.render(await probeView.load())).includes('Нет данных о связи по HTTPS'));
  probeHarness.state.control.ok = true;
  const probeTree = probeView.render(await probeView.load());
  const reports = walk(probeTree).find(n => n.attrs.class === 'stk-history');
  assert.deepEqual(reports.children.map(n => text(n.children[0])), ['Аптайм серверов', 'Статистика HTTPS', 'Обслуживание роутера']);
  assert.equal(reports.children[2].attrs.open, null);
  assert.ok(!probeHarness.requests.some(r => ['maintenance','history','statistics'].includes(r.method)));
  assert.doesNotMatch(text(probeTree), /Проверка связи по HTTPS|Неудачные пробы/);
  const control = probeHarness.state.control;
  Object.assign(control, { ok:false, failures:2 });
  probeHarness.state.last_apply_error = 'apply_rolled_back';
  probeView.redraw(probeHarness.state);
  assert.match(text(probeTree), /Нет ответа по HTTPS.*2.*Проверка резервов/);
  assert.match(text(probeTree), /Восстановлена предыдущая конфигурация/);
  Object.assign(control, {ok:true, failures:0, delay:171, at: Math.floor(Date.now()/1000)});
  delete probeHarness.state.last_apply_error;
  probeView.redraw(probeHarness.state);
  assert.match(text(probeTree), /HTTPS · 171 мс/);
  assert.doesNotMatch(text(probeTree), /Нет ответа по HTTPS|Восстановлена предыдущая конфигурация/);
  assert.ok(!text(probeTree).includes('По задержке Выключено'));
  const speedStatus = () => walk(probeTree).find(n => n.attrs.id === 'stk-auto-speed-status');
  Object.assign(probeHarness.state, { enabled: true,
    auto_speed: { reason: 'active_speed_failed', detail: 'insufficient_sample', at: 1700000000 } });
  Object.assign(probeHarness.state.policy, { best_latency_enabled: true, auto_speed_enabled: true });
  probeView.redraw(probeHarness.state);
  assert.ok(text(speedStatus()).includes('скорость активного сервера'), 'shows the affected server in the auto-selection status');
  assert.ok(text(speedStatus()).includes('Недостаточно данных для замера'));
  const speedCheckbox = walk(probeTree).find(n => n.attrs.id === 'stk-auto-selection');
  assert.equal(speedCheckbox.attrs['aria-describedby'], speedStatus().attrs.id);
  assert.doesNotMatch(text(probeTree), /Проверка связи по HTTPS/);
  for (const [object, flag] of [[probeHarness.state, 'enabled'], [probeHarness.state.policy, 'best_latency_enabled'],
    [probeHarness.state.policy, 'auto_speed_enabled']]) {
    object[flag] = false;
    probeView.redraw(probeHarness.state);
    assert.equal(speedStatus(), undefined, flag + ' hides the automatic speed status when disabled');
    object[flag] = true;
  }
  probeHarness.state.auto_speed = { reason: 'candidate_speed_failed', detail: '<unrecognized status>' };
  probeView.redraw(probeHarness.state);
  assert.ok(text(speedStatus()).includes('скорость кандидата'));
  assert.ok(!text(speedStatus()).includes('<unrecognized status>'));
  probeHarness.state.auto_speed = null;
  probeView.redraw(probeHarness.state);
  assert.equal(speedStatus(), undefined, 'a successful comparison clears the old reason');
  assert.equal(h.requests.filter(r => r.method === 'statistics').length, 0);
  const panel = walk(tree).find(n => n.tag === 'details' && text(n.children[0]) === 'Статистика HTTPS');
  assert.ok(panel);
  await panel.attrs.toggle({ target: { open: true } });
  assert.deepEqual(h.requests.at(-1), { method: 'statistics', args: [h.a, '24h'] });
  assert.ok(text(tree).includes('75 %'));
  assert.ok(text(tree).includes('Успешных проб: 3 из 4'));
  assert.ok(text(tree).includes('Подтверждённых отказов: 1'));
  assert.ok(text(tree).includes('История неполная.'));
  assert.ok(!text(tree).includes('История с:'));
  const charts = () => walk(tree).filter(n => n.tag === 'svg' && n.attrs.role === 'img');
  assert.equal(charts().length, 3);
  assert.ok(walk(tree).filter(n => n.tag === 'svg').every(n => n.ns === 'http://www.w3.org/2000/svg'));
  // The two populated hours have a gap; no graph line bridges it.
  assert.equal(walk(tree).filter(n => n.tag === 'polyline').length, 0);
  assert.ok(!JSON.stringify(tree).includes('innerHTML'));
  await h.polls[0](); await h.polls[0]();
  assert.equal(h.requests.filter(r => r.method === 'statistics').length, 1);
  const stale = harness(), sv = stale.load('dashboard'), st = sv.render(await sv.load());
  await walk(st).find(n => n.tag === 'details' && text(n.children[0]) === 'Статистика HTTPS').attrs.toggle({target:{open:true}});
  assert.ok(text(st).includes('Успешных проб: 3 из 4'));
  stale.setResponse({rows:[]});
  stale.state.nodes.shift();
  await stale.polls[0]();
  assert.ok(!text(st).includes('Успешных проб: 3 из 4'), 'do not attribute old history to the remaining server');
  assert.deepEqual(stale.requests.at(-1),{method:'statistics',args:[stale.b,'24h']});
  assert.ok(text(tree).includes('Часов с пробами: 2 из 24'));
  const oldChart = charts()[0];
  h.state.control = {ok:true,at:1700000000,delay:100};
  await h.polls[0]();
  assert.equal(charts()[0],oldChart,'an unrelated status change reuses the loaded chart');
  const period = walk(tree).find(n => n.tag === 'select' && n.attrs['aria-label'] === 'Период статистики');
  await period.attrs.change({ target: { value: '7d' } });
  assert.deepEqual(h.requests.at(-1).args, [h.a, '7d']);
  const server = walk(tree).find(n => n.tag === 'select' && n.attrs['aria-label'] === 'Сервер статистики');
  await server.attrs.change({ target: { value: h.b } });
  assert.deepEqual(h.requests.at(-1).args, [h.b, '7d']);
  h.setResponse({ rows: [null, { hour: 'bad', attempts: -1 }, { hour: Infinity, attempts: 10 }], totals: {} });
  await period.attrs.change({ target: { value: '30d' } });
  assert.ok(text(tree).includes('Нет проб за выбранный период'));
  assert.ok(!JSON.stringify(tree).includes('NaN'));
  h.setResponse(null); await server.attrs.change({ target: { value: h.a } });
  assert.ok(text(tree).includes('Нет проб за выбранный период'));
  // Out-of-order requests must not replace the current selection's history.
  let resolveOld;
  h.setResponse(new Promise(resolve => { resolveOld = resolve; }));
  const oldRequest = server.attrs.change({ target: { value: h.b } });
  h.setResponse({ rows: [], totals: {} });
  await period.attrs.change({ target: { value: '24h' } });
  resolveOld({ rows: [{ hour: Math.floor(Date.now() / 3600000) * 3600, attempts: 999, successes: 999, failures: 0, switches: 0 }] });
  await oldRequest;
  assert.ok(text(tree).includes('Нет проб за выбранный период'));
  assert.ok(!text(tree).includes('Проб: 999'));
  h.setResponse(Promise.reject(new Error('unavailable')));
  await server.attrs.change({ target: { value: h.a } });
  assert.ok(text(tree).includes('Не удалось загрузить статистику'));
  // A successful hour with no latency samples is never plotted as zero delay.
  h.setResponse({ rows: [{ hour: Math.floor(Date.now() / 3600000) * 3600, attempts: 1, successes: 1, failures: 0, switches: 0, delay_sum: null, delay_min: null, delay_max: null }] });
  await period.attrs.change({ target: { value: '24h' } });
  const delayGraph = walk(tree).find(n => n.tag === 'svg' && n.attrs['aria-label'] === 'Задержка успешных HTTPS-проб, мс');
  assert.equal(walk(delayGraph).filter(n => n.tag === 'circle').length, 0);
  const statsReads = h.requests.filter(r => r.method === 'statistics').length;
  const currentPanel = walk(tree).find(n => n.tag === 'details' && text(n.children[0]) === 'Статистика HTTPS');
  await currentPanel.attrs.toggle({ target: { open: false } });
  await period.attrs.change({ target: { value: '7d' } });
  assert.equal(h.requests.filter(r => r.method === 'statistics').length, statsReads);
  const settings = h.load('settings'), beforeSettings = h.requests.length;
  settings.render(await settings.load());
  assert.deepEqual(h.requests.slice(beforeSettings).map(r => r.method), ['status', 'source_get']);
  const expected = { probe_timeout_seconds: '5', failure_seconds: '120', failure_count: '3', latency_threshold_ms: '1000', latency_duration_seconds: '300', improvement_percent: '20', improvement_ms: '50', cooldown_seconds: '600', failback_seconds: '600', failback_successes: '3' };
  for (const [key, value] of Object.entries(expected)) assert.equal(h.options.find(o => o.name === key)?.default, value, key);
  assert.equal(h.options.find(o => o.name === 'health_minutes').default, '1');
  assert.equal(h.options.find(o => o.name === 'priority_ids').type, 4);
  assert.ok(h.options.find(o => o.name === 'priority_ids').values.some(([id]) => id === h.a));
  const automaticExclusions = h.options.find(o => o.name === 'automatic_excluded_ids');
  assert.equal(automaticExclusions?.type, 4, 'settings allow saving automatic selection exclusions');
  assert.deepEqual(automaticExclusions.values, [[h.a, '№1 Предпочтение'], [h.b, '№2 <script>bad</script>']]);
  assert.equal(automaticExclusions.validate('main', h.a), true);
  assert.notEqual(automaticExclusions.validate('main', 'invalid'), true);
  const excludeRussia = h.options.find(o => o.name === 'exclude_ru_automatic');
  assert.equal(excludeRussia?.type, 1, 'country exclusion can be enabled explicitly');
  assert.equal(excludeRussia?.default, '0', 'existing settings remain opt-in');
  for (const name of ['fast_recovery','stability_enabled','quarantine_enabled','telegram_enabled','verify_switch_enabled']) {
    const setting = h.options.find(o => o.name === name);
    assert.equal(setting?.type, 1, name);
    assert.equal(setting.default, '0', 'no change until opted in');
    assert.equal(setting.rmempty, false);
  }
  const help = name => h.options.find(o => o.name === name).description;
  assert.deepEqual(h.options.find(o => o.name === 'fast_recovery').dependencies, [{ priority_recovery: '1' }]);
  for (const name of ['failure_seconds', 'failure_count'])
    assert.deepEqual(h.options.find(o => o.name === name).dependencies, [{ priority_recovery: '1', fast_recovery: '0' }]);
  assert.match(help('fast_recovery'), /15 с.*трафик.*3 ошиб.*30–60 с/);
  for (const name of ['stability_enabled', 'quarantine_enabled']) assert.match(help(name), /1 час/);
  assert.match(help('stability_enabled'), /20 проб.*сутки.*8 проб.*недел.*поровну.*3 разных часах/);
  assert.match(help('quarantine_enabled'), /6 ч.*12 ч.*24 ч/);
  assert.match(help('verify_switch_enabled'), /15 минут.*оба сервера.*один раз.*В любое время/);
  assert.match(help('telegram_enabled'), /SSH.*telegram\.json.*0600/);
  assert.deepEqual(h.options.filter(o => /telegram|token|chat_id/i.test(o.name)).map(o => o.name),
    ['telegram_enabled'], 'Telegram credentials never enter the LuCI form');
  assert.equal(h.options.find(o => o.name === 'latency_enabled').default, '0');
  const automaticSpeed = h.options.find(o => o.name === 'auto_speed_enabled');
  assert.equal(automaticSpeed?.type, 1, 'settings expose speed-aware automatic selection');
  assert.equal(automaticSpeed?.default, '0', 'scheduled speed tests require opt-in');
  const full = h.options.find(o => o.name === 'auto_speed_full');
  assert.equal(full.default,'0','existing installations stay on the paired comparison');
  assert.equal(full.retain,true);
  const limit = h.options.find(o => o.name === 'auto_speed_mib');
  assert.deepEqual(limit.values.map(([value]) => value),['1','2','4']);
  assert.equal(limit.default,'4');
  assert.equal(limit.retain,true);
  const applyHour = h.options.find(o => o.name === 'apply_hour');
  assert.deepEqual(applyHour.values.map(([value]) => value), Array.from({length:24}, (_, i) => String(i)));
  for (const value of ['0','00','08','23']) assert.equal(applyHour.validate('main',value),true);
  for (const value of ['','24','1.5','-1']) assert.notEqual(applyHour.validate('main',value),true);
  for (const name of ['apply_hour','fast_recovery','failure_seconds','failure_count','latency_enabled','latency_threshold_ms','failback_enabled'])
    assert.equal(h.options.find(o => o.name === name).retain,true,name + ' survives hiding');
  const failureCount = h.options.find(o => o.name === 'failure_count');
  failureCount.cfgvalue = () => '0';
  assert.equal(failureCount.checkDepends('main'),true,'invalid stored limits stay editable when recovery is off');
  failureCount.cfgvalue = () => '3';
  assert.equal(failureCount.checkDepends('main'),false,'valid stored limits follow the recovery flag');
  const automaticHour = h.options.find(o => o.name === 'auto_select_hour');
  assert.equal(automaticHour?.default, 'anytime', 'existing installations keep the unrestricted policy');
  assert.ok(automaticHour.values.some(([value, label]) => value === '4' && label === '04:00–04:59'));
  const speedEndpoint = h.options.find(o => o.name === 'speed_url');
  assert.equal(speedEndpoint.validate('main', ''), true, 'an empty URL uses the default endpoint');
  assert.equal(speedEndpoint.validate('main', 'https://fixture.local/download?bytes={bytes}'), true);
  assert.equal(speedEndpoint.validate('main', 'https://fixture.local/download/4MiB'), true);
  for (const url of ['http://fixture.local/download', 'https://name@fixture.local/download', 'https://fixture.local/right path']) {
    assert.notEqual(speedEndpoint.validate('main', url), true);
  }
  const ping = h.options.find(o => o.name === 'ping_ip');
  assert.equal(ping.default, '1.1.1.1');
  assert.equal(ping.datatype, 'ip4addr');
  for(const key of ['upload_url','health_url','speed_url']) {
    const field = h.options.find(o => o.name === key);
    assert.equal(field.validate('main',''), true);
    assert.equal(field.validate('main','https://fixture.local/test'),true);
    for(const bad of ['https://name@fixture.local/url','http://fixture.local/test','https://fixture.local/path with space'])
      assert.notEqual(field.validate('main',bad),true);
  }
  assert.ok(!h.options.some(o => o.name === 'best_latency_enabled'), 'only the dashboard can change automatic server selection');
  assert.equal(h.options.find(o => o.name === 'failback_enabled').default, '1');
  assert.ok(!h.options.some(o => o.name === 'fallback_id'));
  console.log('PASS policy UI: preferred/active, policy settings, lazy statistics, periods/IDs, SVG gaps, corrupt data');
})().catch(error => { console.error(error); process.exitCode = 1; });

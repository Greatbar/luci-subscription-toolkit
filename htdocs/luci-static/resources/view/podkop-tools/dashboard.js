// SPDX-License-Identifier: GPL-2.0-only
// Copyright (C) 2026 LuCI Subscription Toolkit contributors
'use strict';
'require view';
'require dom';
'require rpc';
'require poll';
'require ui';

const status = rpc.declare({ object: 'podkop-tools', method: 'status', params: ['token'], expect: {} });
const bestLatencySet = rpc.declare({ object: 'podkop-tools', method: 'best_latency_set', params: ['enabled'], expect: {}, nobatch: true });
const uptime = rpc.declare({ object: 'podkop-tools', method: 'uptime', params: ['start', 'end'], expect: {}, nobatch: true });
const sortModes = { subscription: 'Текущий порядок', latency: 'По задержке', speed: 'По скорости' };

function sourceGroup(node) {
    return Number.isSafeInteger(node.source_group) && node.source_group > 0 ? node.source_group : null;
}

function measurementServers(nodes, scope) {
    if (scope === 'all') return nodes;
    if (scope === 'active') return nodes.filter(node => node.selected);
    return nodes.filter(node => scope === 'source-' + (sourceGroup(node) ?? 'unknown'));
}

function sortScore(node, mode) {
    const test = node.test || {};
    if (mode === 'latency' && !test.latency_stale && !test.latency_error) return metric(test.latency) ?? Infinity;
    if (mode === 'speed' && !test.speed_stale && !test.error) {
        const value = metric(test.mbps);
        return value === null ? Infinity : -value;
    }
    return Infinity;
}

function uptimePanel() {
    const from = E('input', { type: 'date', 'aria-label': 'Начало периода' });
    const to = E('input', { type: 'date', 'aria-label': 'Конец периода' });
    const output = E('div', { role: 'status' });
    const unavailable = 'Не удалось получить историю аптайма.';
    let active, queued;
    function epoch(input, nextDay) {
        if (!input.value) return '';
        const [year, month, day] = input.value.split('-').map(Number);
        return String(new Date(year, month - 1, day + Number(nextDay)).getTime() / 1000);
    }
    function duration(seconds) {
        return seconds ? Math.floor(seconds / 3600) + ' ч ' + Math.floor(seconds % 3600 / 60) + ' мин ' + seconds % 60 + ' с' : '0 с';
    }
    function showReport(report) {
        if (!report.ok) {
            let message = unavailable;
            if (report.error === 'invalid_range') message = 'Проверьте даты отчёта. Можно выбрать период в пределах последних 180 дней.';
            else if (report.error === 'history_busy') message = 'Отчёт уже рассчитывается. Повторите запрос чуть позже.';
            dom.content(output, message);
            return;
        }
        const titles = ['Сервер', 'Использовался', 'Доступен', 'Недоступен', 'Нет данных', 'Аптайм'];
        const format = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
        const content = [
            E('p', {}, format.format(report.start * 1000) + ' — ' + format.format(report.end * 1000)),
            E('table', { class: 'table' }, [
                E('tr', { class: 'tr table-titles' }, titles.map(title => E('th', { class: 'th' }, title))),
                ...report.rows.sort((a, b) => Number(b.preferred) - Number(a.preferred) || b.used - a.used).map(row =>
                    E('tr', { class: 'tr' }, [row.name + (row.preferred ? ' (приоритетный)' : ''),
                        duration(row.used), duration(row.up), duration(row.down), duration(row.unknown),
                        row.uptime == null ? '—' : row.uptime.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + '%']
                        .map((value, i) => E('td', { class: 'td', 'data-title': titles[i] }, [value]))))
            ])
        ];
        if (report.untracked || report.truncated) content.push(E('p', {}, 'За часть периода нет данных.'));
        dom.content(output, content);
    }
    async function load() {
        const now = new Date();
        const monthStart = String(new Date(now.getFullYear(), now.getMonth(), 1).getTime() / 1000);
        const range = { start: epoch(from, false) || monthStart, end: epoch(to, true) };
        if (active) {
            queued = range.start === active.start && range.end === active.end ? null : range;
            return;
        }
        active = range;
        dom.content(output, 'Загрузка…');
        while (active) {
            try {
                const report = await uptime(active.start, active.end);
                if (!queued) showReport(report);
            } catch (_) {
                if (!queued) dom.content(output, unavailable);
            }
            active = queued;
            queued = null;
        }
    }
    return E('details', { toggle: event => { if (event.target.open && !output.hasChildNodes()) load(); } }, [
        E('summary', {}, 'Аптайм серверов'),
        E('p', {}, ['С ', from, ' по ', to, ' ', button('Показать аптайм', load, false)]),
        output
    ]);
}

const actions = {};
['seed', 'fetch', 'select', 'latency', 'service', 'speed'].forEach(function(name) {
    actions[name] = rpc.declare({ object: 'podkop-tools', method: name,
        params: ['select', 'latency', 'service', 'speed'].includes(name) ? ['id'] : [], expect: {} });
});
actions.apply_prepared = rpc.declare({ object: 'podkop-tools', method: 'apply_prepared', params: ['version', 'token'], expect: {}, nobatch: true, reject: true });
actions.batch = rpc.declare({ object: 'podkop-tools', method: 'batch', params: ['ids', 'kinds', 'speed_bytes', 'token'], expect: {} });
actions.cancel = rpc.declare({ object: 'podkop-tools', method: 'cancel', params: ['token'], expect: {} });
const labels = { latency: 'Задержка', service: 'Telegram Web', speed: 'Скорость' };
function policyLabel(value) {
    return ({manual:'Выбор пользователя', selected:'Выбор пользователя', external:'Выбор в Podkop', migrated:'Принят при обновлении',
        active_unavailable:'Нет ответа активного сервера', boot_adopted_unknown:'Принят при загрузке', outage:'Восстановление после отказа', failback:'Возврат на основной',
        restored_eligible:'Восстановлен разрешённый сервер', restored_manual:'Восстановлен ручной выбор',
        profile_update:'Обновление адреса сервера', latency:'Высокая задержка', best_latency:'Автоматический выбор сервера', applied:'Применение подписки', recovered:'Обновление профиля', rolled_back:'Откат',
        confirm:'Подтверждение отказа', fetch:'Обновление подписки', same:'Проверка нового адреса', reserves:'Проверка резервов',
        node_removed:'Сервер удалён из подписки'})[value] || '—';
}
const compatibilityReasons = {
    generator_unavailable: 'Нет подходящего генератора Podkop',
    unsupported_main: 'Конфигурация MAIN не поддерживает эту операцию',
    unsupported_runtime: 'Рабочая конфигурация sing-box не поддерживает эту операцию',
    api_unavailable: 'API управления sing-box недоступен', runtime_unavailable: 'Рабочая конфигурация sing-box недоступна',
    sing_box_unavailable: 'sing-box недоступен', dependency_missing: 'Отсутствует необходимая зависимость',
    rollback_unavailable: 'Нет сохранённой копии для отката', recovery_required: 'Сначала требуется восстановить прерванную транзакцию',
    legacy_transaction_requires_recovery: 'Завершите откат прерванной операции в предыдущей версии Toolkit',
    validation_failed: 'sing-box отклонил подготовленную конфигурацию', generation_failed: 'Не удалось подготовить конфигурацию Podkop',
    generated_nodes_mismatch: 'Генератор изменил список серверов', routing_changed: 'Подготовленная конфигурация меняет защищённые маршруты',
    state_conflict: 'Состояние Toolkit расходится с конфигурацией Podkop',
    no_automatic_server: 'Нет сервера, разрешённого для автоматического выбора',
    automatic_target_excluded: 'Выбранный сервер исключён из автоматической замены. Выберите разрешённый сервер и повторите применение.',
    fallback_not_verified: 'Не найден доступный сервер, разрешённый для автоматической замены',
    operation_failed: 'Не удалось выполнить операцию'
};
function compatibilityReason(reason) { return compatibilityReasons[reason] || 'Обнаружена несовместимость операции'; }
function applyFailure(code) {
    return ({ pending_expired: 'Срок подтверждения истёк. Проверьте подписку ещё раз.',
        pending_changed: 'Подписка изменилась. Подтвердите новую версию.',
        selected_endpoint_unreachable: 'Выбранный сервер не ответил на проверку. Изменения не применены.',
        apply_rolled_back: 'Применение не удалось. Восстановлена предыдущая конфигурация.',
        busy: 'Роутер занят. Повторите применение после завершения задания.',
        apply_timeout: 'Роутер не завершил применение вовремя. Проверьте состояние серверов.' })[code] ||
        compatibilityReasons[code] || 'Не удалось применить изменения. Подробности — в разделе «Диагностика».';
}
function capabilityBlocked(state, name) { return state.compatibility?.capabilities?.[name]?.available === false; }
function jobToken() { return (Date.now().toString(16) + Math.random().toString(16).slice(2)).padStart(64, '0'); }
function operationCapability(kind) { return ({seed: 'selector', select: 'switch', apply_prepared: 'apply', latency: 'measurement', service: 'measurement', speed: 'measurement', batch: 'measurement'})[kind] || kind; }
function timestamp(value, compact) {
    return value ? new Date(value * 1000).toLocaleString('ru-RU', compact ?
        { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' } : undefined) : '—';
}
function number(value) { return value.toLocaleString('ru-RU', { maximumFractionDigits: 1 }); }
function latencyBadge(value) {
    const level = value <= 150 ? 'low' : value <= 300 ? 'medium' : 'high';
    return E('span', { 'class': 'stk-latency stk-latency-' + level }, [
        E('span', { 'class': 'stk-latency-indicator', 'aria-hidden': 'true' }),
        number(value) + ' мс'
    ]);
}
function button(label, click, disabled) {
    return E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action',
        disabled: disabled ? true : null, click }, [label]);
}
function field(label, value) {
    return E('div', {}, [E('dt', {}, [label]), E('dd', {}, [value])]);
}
function detailFields(rows) {
    return E('dl', { 'class': 'stk-detail-fields' }, rows
        .filter(([, value]) => value != null && value !== '')
        .map(([label, value]) => field(label, value)));
}
const measurementErrors = {
    latency_failed: 'Замер не удался',
    speed_failed: 'Не удалось измерить скорость',
    speed_cooldown: 'Между замерами нужна пауза в минуту',
    speed_cap_changed: 'Лимит трафика изменился. Запустите проверку снова.',
    router_busy: 'Роутер выполняет другое задание',
    probe_start_failed: 'Не удалось запустить проверку',
    unexpected_http_status: 'Неожиданный код HTTP',
    transfer_failed: 'Не удалось скачать данные',
    invalid_sample: 'Некорректная выборка',
    insufficient_sample: 'Недостаточно данных для замера',
    service_tls_failed: 'Не удалось проверить TLS',
    service_timeout: 'Сайт не ответил вовремя',
    service_unexpected_http_status: 'Неожиданный код HTTP',
    service_response_too_large: 'Ответ сайта слишком большой',
    service_transfer_failed: 'Не удалось получить ответ сайта',
    service_content_type_mismatch: 'Неожиданный тип содержимого',
    service_content_mismatch: 'В ответе нет ожидаемого содержимого',
    service_block_page: 'Сайт вернул страницу блокировки',
    service_invalid_contract: 'Некорректные параметры проверки',
    service_probe_failed: 'Не удалось проверить сайт'
};
function diagnosticError(code) {
    if (Object.hasOwn(compatibilityReasons, code)) return compatibilityReasons[code];
    return Object.hasOwn(measurementErrors, code) ? measurementErrors[code] : code;
}
const autoSpeedReasons = {
    invalid_settings: 'Проверьте HTTPS URL и лимиты замера скорости в настройках.',
    state_unavailable: 'Не удалось прочитать или сохранить данные автовыбора.',
    router_busy: 'Роутер занят, замер скорости отложен.',
    no_candidate: 'Нет другого сервера, разрешённого для автовыбора.',
    candidate_https_failed: 'Кандидат не прошёл контрольную HTTPS-проверку.',
    active_https_failed: 'Активный сервер не прошёл контрольную HTTPS-проверку для замера скорости.',
    active_speed_failed: 'Не удалось измерить скорость активного сервера.',
    candidate_speed_failed: 'Не удалось измерить скорость кандидата.',
    settings_changed: 'Настройки изменились во время проверки. Результат замера не использован.',
    selection_changed: 'Выбор сервера изменился во время проверки. Результат замера не использован.'
};
function autoSpeedStatus(s) {
    if (s.enabled !== true || s.policy?.best_latency_enabled !== true || s.policy?.auto_speed_enabled !== true) return null;
    const { reason, detail } = s.auto_speed ?? {};
    if (typeof reason !== 'string' || !Object.hasOwn(autoSpeedReasons, reason)) return null;
    const message = autoSpeedReasons[reason];
    return typeof detail === 'string' && detail !== 'speed_failed' && Object.hasOwn(measurementErrors, detail)
        ? message + ' ' + measurementErrors[detail] + '.' : message;
}
const statistics = rpc.declare({ object: 'podkop-tools', method: 'statistics', params: ['id', 'period'], expect: {} });
const periods = { '24h': 24, '7d': 168, '30d': 720 };
function count(value) { return Number.isSafeInteger(value) && value >= 0 ? value : null; }
function metric(value) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null; }
function historyRows(data) {
    const rows = new Map();
    (data && Array.isArray(data.rows) ? data.rows : []).forEach(row => {
        if (!row || count(row.hour) === null || row.hour % 3600 || count(row.attempts) === null ||
            count(row.successes) === null || row.successes > row.attempts || count(row.failures) === null || count(row.switches) === null) return;
        rows.set(row.hour, row);
    });
    return Array.from(rows.values()).sort((a, b) => a.hour - b.hour);
}
function svgElement(tag, attrs, children) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs || {}).forEach(key => node.setAttribute(key, attrs[key]));
    (children || []).forEach(child => node.appendChild(child));
    return node;
}
function svgText(tag, attrs, value) {
    const node = svgElement(tag, attrs); node.textContent = value; return node;
}
function historyChart(title, rows, series, start, end, fixedMax) {
    const width = 640, height = 150, left = 48, right = 16, top = 15, bottom = 30;
    let maximum = fixedMax || 1;
    rows.forEach(row => series.forEach(line => { const value = line.value(row); if (metric(value) !== null) maximum = Math.max(maximum, value); }));
    const x = hour => left + (hour - start) / Math.max(3600, end - start) * (width - left - right);
    const y = value => height - bottom - value / maximum * (height - top - bottom);
    const elements = [svgText('title', {}, title),
        svgElement('path', { d: 'M' + left + ',' + top + 'V' + (height - bottom) + 'H' + (width - right), stroke: '#777', fill: 'none' }),
        svgText('text', { x: left - 4, y: top + 5, 'text-anchor': 'end', 'font-size': 11, fill: 'currentColor' }, number(maximum)),
        svgText('text', { x: left - 4, y: height - bottom, 'text-anchor': 'end', 'font-size': 11, fill: 'currentColor' }, '0'),
        svgText('text', { x: left, y: height - 6, 'font-size': 11, fill: 'currentColor' }, timestamp(start, true)),
        svgText('text', { x: width - right, y: height - 6, 'text-anchor': 'end', 'font-size': 11, fill: 'currentColor' }, timestamp(end, true))];
    const measured = new Set(rows.filter(row => row.attempts > 0).map(row => row.hour));
    // Every missing hour has its own mark; lines below only join adjacent measured hours.
    for (let hour = start; hour <= end; hour += 3600) {
        if (!measured.has(hour)) elements.push(svgElement('line', { x1: x(hour), x2: x(hour), y1: height - bottom + 2, y2: height - bottom + 6, stroke: '#999', 'data-gap-hour': hour }));
    }
    series.forEach(line => {
        let segment = [];
        const flush = () => {
            if (segment.length > 1) elements.push(svgElement('polyline', { points: segment.map(p => x(p.hour) + ',' + y(p.value)).join(' '), fill: 'none', stroke: line.color, 'stroke-width': 2 }));
            segment = [];
        };
        rows.forEach(row => {
            const value = line.value(row);
            if (metric(value) === null || row.hour < start || row.hour > end) { flush(); return; }
            if (segment.length && row.hour - segment[segment.length - 1].hour !== 3600) flush();
            segment.push({ hour: row.hour, value });
            elements.push(svgElement('circle', { cx: x(row.hour), cy: y(value), r: 3, fill: line.color }, [
                svgText('title', {}, timestamp(row.hour) + ' · ' + line.label + ': ' + number(value))]));
        });
        flush();
    });
    return E('figure', { style: 'margin:12px 0' }, [
        E('figcaption', {}, title),
        svgElement('svg', { viewBox: '0 0 ' + width + ' ' + height, role: 'img', 'aria-label': title, style: 'width:100%;max-width:900px;height:auto' }, elements),
        ...(series.length > 1 ? [E('p', {}, series.map(line => E('span', { style: 'color:' + line.color + ';margin-right:16px' }, line.label)))] : [])
    ]);
}

return view.extend({
    load: function() { return status(''); },
    redraw: function(s, background = false) {
        if (s) this.state = s;
        if (!this.container) return;
        const now = Date.now() / 1000;
        const signature = JSON.stringify([this.state, Math.floor(now / 3600)]);
        if (background && s && !this.redrawPending && signature === this.renderedStatus) return;

        const doc = this.container.ownerDocument, active = doc?.activeElement;
        // Replacing a focused select closes its native picker, including on mobile.
        if (background && active?.tagName === 'SELECT' && this.container.contains(active)) {
            this.redrawPending = true;
            return;
        }
        const viewport = doc?.defaultView, left = viewport?.scrollX, top = viewport?.scrollY;
        dom.content(this.container, this.content(this.state));
        if (viewport && (viewport.scrollX !== left || viewport.scrollY !== top)) viewport.scrollTo({ left, top, behavior: 'instant' });
        this.renderedStatus = signature;
        this.redrawPending = false;
    },
    refresh: async function() { this.redraw(await status(this.batchToken || ''), true); return this.state; },
    details: function(key, title, children) {
        return E('details', { open: this.openDetails[key] ? true : null,
            toggle: event => { this.openDetails[key] = event.target.open; } }, [E('summary', {}, title)].concat(children));
    },
    loadStatistics: async function() {
        const id = this.statisticsId, period = this.statisticsPeriod;
        if (!this.openDetails.statistics || !id) return;
        const request = this.statisticsRequest = (this.statisticsRequest || 0) + 1;
        this.statisticsLoading = true; this.statisticsError = false; this.statisticsData = null; this.redraw();
        try {
            const data = await statistics(id, period);
            if (request === this.statisticsRequest) {
                this.statisticsData = data;
                this.statisticsError = !!(data && data.ok === false);
            }
        } catch (_) { if (request === this.statisticsRequest) this.statisticsError = true; }
        finally { if (request === this.statisticsRequest) { this.statisticsLoading = false; this.redraw(undefined, true); } }
    },
    statisticsPanel: function(nodes) {
        const period = this.statisticsPeriod, data = this.statisticsData;
        const end = Math.floor(Date.now() / 3600000) * 3600, start = end - (periods[period] - 1) * 3600;
        const rows = historyRows(data).filter(row => row.hour >= start && row.hour <= end);
        const totals = rows.reduce((sum, row) => {
            ['attempts', 'successes', 'failures', 'switches'].forEach(key => { sum[key] += row[key]; }); return sum;
        }, { attempts: 0, successes: 0, failures: 0, switches: 0 });
        const sampled = rows.filter(row => row.attempts > 0);
        const controls = E('div', { 'class': 'stk-controls stk-stat-controls' }, [
            E('label', {}, [E('span', {}, 'Сервер:'), E('select', { 'aria-label': 'Сервер статистики', change: event => {
                this.statisticsId = event.target.value; return this.loadStatistics();
            } }, nodes.map(n => E('option', { value: n.id, selected: n.id === this.statisticsId ? true : null }, [n.name])))]),
            E('label', {}, [E('span', {}, 'Период:'), E('select', { 'aria-label': 'Период статистики', change: event => {
                if (!periods[event.target.value]) return;
                this.statisticsPeriod = event.target.value; return this.loadStatistics();
            } }, Object.keys(periods).map(key => E('option', { value: key, selected: key === period ? true : null }, { '24h': '24 часа', '7d': '7 дней', '30d': '30 дней' }[key])))])
        ]);
        let body = [];
        if (this.openDetails.statistics) {
            if (this.statisticsLoading) body = [E('p', { role: 'status' }, 'Загрузка статистики…')];
            else if (this.statisticsError) body = [E('p', { role: 'status' }, 'Не удалось загрузить статистику. Смените сервер или период.')];
            else if (!rows.length || !totals.attempts && !totals.switches && !totals.failures) body = [E('p', {}, 'Нет проб за выбранный период')];
            else {
                const delay = (row, kind) => row.successes > 0 && metric(row.delay_sum) !== null && metric(row.delay_min) !== null &&
                    metric(row.delay_max) !== null && row.delay_min <= row.delay_max ?
                    (kind === 'avg' ? row.delay_sum / (count(row.delay_count) === null ? row.successes : row.delay_count || 1) : row['delay_' + kind]) : null;
                body = [
                    E('p', {}, 'Успешных проб: ' + number(totals.successes) + ' из ' + number(totals.attempts) +
                        (totals.attempts ? ' (' + number(totals.successes / totals.attempts * 100) + ' %)' : '') +
                        '.' + (totals.failures ? ' Подтверждённых отказов: ' + number(totals.failures) + '.' : '') +
                        (totals.switches ? ' Переключений: ' + number(totals.switches) + '.' : '')),
                    ...(sampled.length < periods[period] || data?.sampling_lost || data?.truncated
                        ? [E('p', {}, 'История неполная.')] : []),
                    historyChart('Доступность по HTTPS-пробам, %', rows, [{ label: 'Успешные пробы, %', color: '#198754', value: row => row.attempts ? row.successes / row.attempts * 100 : null }], start, end, 100),
                    historyChart('Задержка успешных HTTPS-проб, мс', rows, [
                        { label: 'Средняя', color: '#287ac1', value: row => delay(row, 'avg') },
                        { label: 'Минимум', color: '#198754', value: row => delay(row, 'min') },
                        { label: 'Максимум', color: '#b56a00', value: row => delay(row, 'max') }], start, end),
                    ...(totals.failures || totals.switches ? [historyChart('Отказы и переключения', rows, [
                        { label: 'Подтверждённые отказы', color: '#c43b3b', value: row => row.attempts || row.switches || row.failures ? row.failures : null },
                        { label: 'Переключения', color: '#8051b0', value: row => row.attempts || row.switches || row.failures ? row.switches : null }], start, end)] : [])
                ];
            }
        }
        return E('details', { open: this.openDetails.statistics ? true : null, toggle: event => {
            const changed = this.openDetails.statistics !== event.target.open;
            this.openDetails.statistics = event.target.open;
            if (changed && event.target.open) return this.loadStatistics();
        } }, [E('summary', {}, 'Статистика HTTPS'), controls].concat(body));
    },
    diagnosticsPanel: function(s) {
        const control = s.control, recovery = s.recovery;
        const applyIssue = s.last_apply_error;
        return this.details('diagnostics', 'Диагностика', [detailFields([
            ['Ошибка загрузки', diagnosticError(s.fetch_error)],
            ['Ошибка применения', applyIssue !== s.fetch_stage_error && applyIssue !== 'pending_changed' ? diagnosticError(applyIssue) : null],
            ['Проверка связи по HTTPS', control?.ok === true ? 'Успешно' : control?.ok === false ? 'Нет ответа' : control ? 'Неизвестно' : 'Не проверено'],
            ['Неудачные пробы', control?.failures > 0 ? control.failures : null],
            ['Восстановление', recovery?.stage ? policyLabel(recovery.stage) : null]
        ])]);
    },
    selectedTests: function() { return Object.keys(labels).filter(kind => this.tests[kind]); },
    notify: function(message, level = 'warning') { ui.addNotification(null, E('p', {}, [message]), level); },
    setBestLatency: async function(enabled) {
        if (this.running || this.localBusy || this.state.busy || !this.canWrite) return;
        const doc = this.container.ownerDocument, restoreFocus = doc?.activeElement?.id === 'stk-auto-selection';
        this.statusRevision++;
        this.localBusy = true;
        this.redraw();
        try {
            const result = await bestLatencySet(enabled);
            if (!result.ok || result.best_latency_enabled !== enabled) throw new Error();
            this.state = { ...this.state, policy: { ...this.state.policy, best_latency_enabled: enabled } };
        } catch (_) {
            this.notify('Не удалось сохранить автовыбор. Повторите попытку.');
        } finally {
            this.localBusy = false;
            this.redraw();
            if (restoreFocus && doc.activeElement === doc.body)
                this.container.querySelector('#stk-auto-selection')?.focus({ preventScroll: true });
        }
    },
    showBestLatencyHelp: function() {
        const criteria = this.state.policy?.auto_speed_enabled
            ? 'Toolkit проверяет по очереди доступные серверы и сравнивает их с активным по расчётному времени загрузки 1 МиБ. В расчёт входят задержка и скорость. Замеры расходуют до 8 МиБ раз в 30 минут.'
            : 'Toolkit может перейти на сервер с заметно меньшей задержкой после проверки доступности. Чтобы учитывать и скорость, включите эту опцию в настройках.';
        ui.showModal('Автоматический выбор сервера', [
            E('p', {}, criteria + ' При переключении могут измениться внешний IP и страна.'),
            E('p', {}, 'Снимите галочку, чтобы отключить автовыбор. Аварийное переключение, возврат на предпочтительный сервер, переключение при высокой задержке и обновление подписки регулируются отдельно.'),
            E('div', { 'class': 'stk-buttons right' }, [button('Закрыть', ui.hideModal)])
        ]);
    },
    applyPrepared: async function(version) {
        const token = jobToken();
        const queued = await actions.apply_prepared(version, token);
        if (!queued.ok) return this.notify(applyFailure(queued.error));
        const deadline = Date.now() + 315000;
        while (Date.now() < deadline) {
            if (this.container?.isConnected === false) return;
            let current;
            try { current = await status(token); } catch (_) { /* Retry after a transient RPC failure. */ }
            const receipt = current?.apply_result;
            if (receipt?.token === token && typeof receipt.ok === 'boolean') {
                this.redraw(current, true);
                if (receipt.ok) this.notify('Изменения применены.', 'info');
                else this.notify(applyFailure(receipt.error));
                return;
            }
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
        this.notify('Не удалось подтвердить результат применения. Проверьте состояние серверов.');
    },
    operation: async function(kind, arg) {
        if (this.running || this.localBusy || this.state.busy || !this.canWrite || capabilityBlocked(this.state, operationCapability(kind))) return;
        this.statusRevision++;
        this.localBusy = true; this.redraw();
        try {
            if (kind === 'apply_prepared') return await this.applyPrepared(arg);
            const result = await actions[kind](arg);
            if (result.ok !== true) {
                this.notify(compatibilityReasons[result.error] || result.error || 'Операция отклонена');
                return;
            }
            // RPC enqueues work; allow the existing worker to acquire its lock before polling.
            await new Promise(resolve => setTimeout(resolve, 1000));
            let s = await this.refresh();
            while (s.busy) { await new Promise(resolve => setTimeout(resolve, 1000)); s = await this.refresh(); }
            return s;
        } catch (_) { this.notify('Не удалось выполнить операцию'); }
        finally { this.localBusy = false; this.redraw(undefined, true); }
    },
    confirmApply: async function() {
        if (this.running || this.localBusy || this.state.busy || !this.canWrite || capabilityBlocked(this.state, 'apply')) return;
        let s = this.state;
        if (!s.pending_confirmable) {
            s = await this.operation('fetch');
            if (!s) return;
            if (s.fetch_error) return this.notify('Не удалось скачать подписку. Повторите проверку.');
            if (s.fetch_stage_error) return this.notify('Не удалось подготовить изменения. ' + compatibilityReason(s.fetch_stage_error));
            if (!s.pending) return this.notify('В подписке нет изменений для применения.', 'info');
        }
        const version = s.pending_version;
        if (s.pending_confirmable !== true || !s.pending || !/^[0-9a-f]{64}$/.test(version || '') ||
            !Number.isSafeInteger(s.pending_count) || s.pending_count < 1 || !s.pending_verified_at)
            return this.notify('Нет свежей версии для подтверждения. Проверьте подписку ещё раз.');
        ui.showModal('Применить подписку?', [
            detailFields([['Серверов', s.pending_count], ['Проверено', timestamp(s.pending_verified_at)]]),
            E('p', {}, 'Podkop может перечитать конфигурацию sing-box. Соединения могут ненадолго прерваться.'),
            E('div', { 'class': 'stk-buttons right' }, [button('Отмена', ui.hideModal),
                button('Применить', () => {
                    if (this.running || this.localBusy || this.state.busy) return this.notify(applyFailure('busy'));
                    ui.hideModal();
                    return this.operation('apply_prepared', version);
                })])
        ]);
    },
    startTests: function(ids, kinds, scope) {
        if (!ids.length || !kinds.length || this.running || this.localBusy || this.state.busy || !this.canWrite || capabilityBlocked(this.state, 'measurement')) return;
        return this.runTests(ids, kinds, scope);
    },
    stopTests: function() { this.stopping = true; this.redraw(); },
    latencyCell: function(id, test) {
        if (this.running && this.latencyIds.has(id)) {
            const receipt = this.state.batch;
            if (!this.batchToken || !receipt || receipt.token !== this.batchToken) return 'Проверяется…';
            if (receipt.latency) {
                if (!Object.prototype.hasOwnProperty.call(receipt.latency, id)) return 'Проверяется…';
                const value = receipt.latency[id];
                return value == null ? 'Замер не удался' : latencyBadge(value);
            }
        }
        if (test.latency_stale && (test.latency_at || test.latency != null)) return 'Устарела';
        if (test.latency != null) return latencyBadge(test.latency);
        return test.latency_error ? 'Замер не удался' : '—';
    },
    serverDetails: function(id, test, serviceName, individualTests) {
        const service = test.service;
        const failures = this.failures[id] || {};
        const lastTest = Math.max(!test.latency_stale && test.latency_at || 0,
            !service?.stale && service?.at || 0, !test.speed_stale && test.at || 0);
        const rows = [
            ['Последняя проверка', lastTest ? timestamp(lastTest, true) : null],
            ['Задержка', diagnosticError(failures.latency || (!test.latency_stale && test.latency_error))],
            [serviceName, diagnosticError(failures.service || (!service?.stale && service?.error))],
            ['Скорость', diagnosticError(failures.speed || (!test.speed_stale && test.error))]
        ].filter(([, value]) => value);
        return this.details(id, 'Подробности', [
            E('div', { 'class': 'stk-buttons stk-individual-tests' }, individualTests),
            ...(rows.length ? [detailFields(rows)] : [])
        ]);
    },
    runTests: async function(ids, kinds, scope) {
        if (this.running || this.localBusy || !this.canWrite || capabilityBlocked(this.state, 'measurement')) return;
        if (this.sortMode !== 'subscription')
            this.sortSnapshot = new Map((this.state.nodes || []).map(node => [node.id, sortScore(node, this.sortMode)]));
        this.running = true; this.stopping = false;
        this.batchToken = null;
        this.latencyIds = new Set(kinds.includes('latency') ? ids : []);
        this.progress = { done: 0, total: ids.length, message: kinds.map(kind => kind === 'service' ? this.state.service_name || labels[kind] : labels[kind]).join(', ') };
        this.redraw();
        let message = 'Проверка завершена', cancelSent = false;
        try {
            const s = await this.refresh();
            if (capabilityBlocked(s, 'measurement')) throw new Error(compatibilityReason(s.compatibility.capabilities.measurement.reason));
            if (s.busy) throw new Error('Роутер выполняет другое задание');
            if (scope) {
                const current = measurementServers(s.nodes || [], scope);
                if (current.length !== ids.length || current.some(node => !ids.includes(node.id)))
                    throw new Error('Список серверов изменился. Запустите проверку снова.');
            }
            const speed = kinds.includes('speed'), cap = speed ? count(s.speed_bytes) : 0;
            if (speed && !cap) throw new Error('Лимит трафика неизвестен. Обновите список.');
            if (this.stopping || this.container && this.container.isConnected === false) {
                message = 'Проверка остановлена'; return;
            }
            this.batchToken = jobToken();
            const result = await actions.batch(ids, kinds, cap, this.batchToken);
            if (result.ok === false) throw new Error(diagnosticError(result.error) || 'Операция отклонена');
            const deadline = Date.now() + 250000;
            while (Date.now() < deadline) {
                const current = await status(this.batchToken), receipt = current.batch;
                this.state = current;
                if (this.container && this.container.isConnected === false) this.stopping = true;
                if (receipt && receipt.token === this.batchToken) {
                    this.progress.done = receipt.done || 0;
                    if (this.stopping && receipt.state === 'running' && !cancelSent) {
                        const cancelled = await actions.cancel(this.batchToken);
                        cancelSent = cancelled.ok !== false;
                    }
                    if (['finished', 'cancelled', 'failed'].includes(receipt.state)) {
                        for (const id of ids) {
                            this.failures[id] = this.failures[id] || {};
                            for (const kind of kinds) {
                                if (receipt.errors && receipt.errors[id] && receipt.errors[id][kind]) this.failures[id][kind] = receipt.errors[id][kind];
                                else if (receipt.state === 'finished') delete this.failures[id][kind];
                            }
                        }
                        message = receipt.state === 'cancelled' ? 'Проверка остановлена' : receipt.state === 'failed' ? 'Проверка не завершена. ' + (diagnosticError(receipt.error) || 'Ошибка задания') : 'Проверка завершена';
                        return;
                    }
                }
                this.redraw(undefined, true);
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
            message = 'Не удалось подтвердить завершение. Обновите список.';
        } catch (error) { message = error.message || 'Связь потеряна. Обновите список.'; }
        finally { this.running = false; this.sortSnapshot = null; this.progress.message = message; this.redraw(undefined, true); }
    },
    content: function(s) {
        const disabled = !!s.busy || !this.canWrite || this.running || this.localBusy;
        const unavailable = capability => disabled || capabilityBlocked(s, capability);
        const autoSpeedIssue = autoSpeedStatus(s);
        const nodes = s.nodes || [], active = nodes.find(n => n.selected), preferred = nodes.find(n => n.id === s.preferred_id), serviceName = s.service_name || 'Telegram Web';
        const preferredNote = preferred ? {manual: 'Выбран вручную', best_latency: 'Выбран автоматически'}[s.selection_origin] : null;
        const activeNote = active && preferred && active.id !== preferred.id ? policyLabel(s.last_switch_reason) : null;
        const groups = new Map(), nameCounts = new Map(), serverNumbers = new Map();
        for (const [index, node] of nodes.entries()) {
            // Use the same accepted MAIN order as the exclusion list in settings.
            serverNumbers.set(node.id, index + 1);
            nameCounts.set(node.name, (nameCounts.get(node.name) ?? 0) + 1);
            const group = sourceGroup(node);
            if (!groups.has(group)) groups.set(group, []);
            groups.get(group).push(node);
        }
        const grouped = groups.size > 1;
        const sections = [...groups].sort(([a], [b]) => (a ?? Infinity) - (b ?? Infinity));
        const sourceLabel = group => group ? 'Подписка ' + group : 'Без указания подписки';
        const scopeStillMatches = servers => !this.scopeMembers ||
            (servers.length === this.scopeMembers.size && servers.every(node => this.scopeMembers.has(node.id)));
        if (!scopeStillMatches(measurementServers(nodes, this.scope))) {
            this.scope = 'unavailable';
            this.scopeMembers = null;
        }
        const scopes = new Map([['all', { label: 'Все серверы', servers: nodes }],
            ['active', { label: 'Только активный', servers: active ? [active] : [] }]]);
        for (const [group, servers] of sections) {
            const value = 'source-' + (group ?? 'unknown');
            if (grouped || value === this.scope) scopes.set(value, { label: sourceLabel(group), servers });
        }
        const testNodes = () => {
            const servers = measurementServers(this.state.nodes || [], this.scope);
            return scopeStillMatches(servers) ? servers : [];
        };
        const testsUnavailable = () => unavailable('measurement') || !this.selectedTests().length || !testNodes().length;
        const launchTests = button('Запустить проверку',
            () => this.startTests(testNodes().map(node => node.id), this.selectedTests(), this.scope), testsUnavailable());
        const serverCard = n => {
            const t = n.test || {}, service = t.service;
            const name = nameCounts.get(n.name) > 1 ? `№${serverNumbers.get(n.id)} ${n.name}` : n.name;
            const individualTests = Object.keys(labels).map(kind => button(kind === 'service' ? serviceName : labels[kind],
                () => this.startTests([n.id], [kind]), unavailable('measurement')));
            const roles = [n.selected && 'Активный', n.id === s.preferred_id && 'Предпочтительный'].filter(Boolean);
            return E('article', { 'class': 'stk-card stk-server' + (n.selected ? ' stk-server-active' : '') }, [
                E(grouped ? 'h5' : 'h4', {}, [name]),
                ...(roles.length ? [E('p', { 'class': 'stk-server-role' }, roles.join(', '))] : []),
                E('dl', { 'class': 'stk-metrics' }, [
                    field('Задержка', this.latencyCell(n.id, t)),
                    field(serviceName, service && service.stale ? 'Устарел' : service ? (service.ok ? 'Доступен' : 'Недоступен') : 'Не проверен'),
                    field('Скорость', t.speed_stale && (t.at || t.mbps != null) ? 'Устарела' :
                        t.mbps != null ? number(t.mbps) + ' Мбит/с' + (t.short_sample ? ' (короткая выборка)' : '') : '—')
                ]),
                E('div', { 'class': 'stk-buttons stk-server-actions' }, [
                    button('Выбрать', () => this.operation('select', n.id), unavailable('switch') || n.selected && n.id === s.preferred_id),
                    button('Проверить', () => this.startTests([n.id], this.selectedTests()), unavailable('measurement') || !this.selectedTests().length)
                ]),
                this.serverDetails(n.id, t, serviceName, individualTests)
            ]);
        };
        const score = node => this.sortSnapshot?.get(node.id) ?? sortScore(node, this.sortMode);
        const serverGrid = servers => {
            const ordered = this.sortMode === 'subscription' ? servers : [...servers].sort((a, b) => score(a) - score(b));
            return E('div', { 'class': 'stk-grid stk-servers' }, ordered.map(serverCard));
        };
        const serverSections = () => E('div', {}, sections.map(([group, servers]) => {
            const titleId = 'stk-source-' + (group ?? 'unknown');
            return E('section', { 'class': 'stk-source', 'aria-labelledby': titleId }, [
                E('div', { 'class': 'stk-source-heading' }, [
                    E('h4', { id: titleId }, sourceLabel(group)),
                    E('span', {}, String(servers.length))
                ]),
                serverGrid(servers)
            ]);
        }));
        return E('div', { 'class': 'stk-dashboard' }, [
            E('style', {}, `
                .stk-dashboard { --stk-border: color-mix(in srgb, currentColor 23%, transparent); }
                .stk-dashboard .stk-section { margin-bottom: 18px; }
                .stk-dashboard .stk-controls, .stk-dashboard .stk-buttons, .stk-dashboard .stk-server-header {
                    display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
                }
                .stk-dashboard .stk-controls { gap: 12px 16px; }
                .stk-dashboard label { display: inline-flex; align-items: center; gap: 6px; }
                .stk-dashboard .stk-buttons .cbi-button { margin: 0; }
                .stk-dashboard .stk-grid {
                    display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 15rem), 1fr)); gap: 10px;
                }
                .stk-dashboard .stk-summary {
                    grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr)); margin-bottom: 12px;
                }
                .stk-dashboard .stk-auto-selection label { cursor: pointer; min-height: 2.25rem; }
                .stk-dashboard .stk-auto-help { border-radius: 50%; width: 2.25rem; height: 2.25rem; padding: 0; }
                .stk-dashboard .stk-summary dd { margin: 4px 0 0; }
                .stk-dashboard .stk-servers { margin-top: 12px; }
                .stk-dashboard .stk-source { margin-top: 16px; }
                .stk-dashboard .stk-source + .stk-source { border-top: 1px solid var(--stk-border); padding-top: 12px; }
                .stk-dashboard .stk-source-heading { display: flex; align-items: baseline; gap: 8px; }
                .stk-dashboard .stk-source-heading h4 { margin: 0; color: inherit; }
                .stk-dashboard .stk-servers:has(.stk-server details[open]) { align-items: start; }
                .stk-dashboard .stk-card {
                    min-width: 0; padding: 12px; border: 1px solid var(--stk-border); border-radius: 6px;
                    background: color-mix(in srgb, currentColor 3%, transparent); overflow-wrap: anywhere;
                }
                .stk-dashboard .stk-card :is(h4,h5), .stk-dashboard .stk-server-header h3 {
                    margin: 0; color: inherit; letter-spacing: normal; text-transform: none;
                }
                .stk-dashboard .stk-card :is(h4,h5) { font-size: 1rem; line-height: 1.35; }
                .stk-dashboard .stk-server { display: flex; flex-direction: column; }
                .stk-dashboard .stk-server-header { justify-content: space-between; margin-bottom: 12px; }
                .stk-dashboard .stk-server-heading { display: flex; align-items: baseline; gap: 8px; }
                .stk-dashboard .stk-server-active { border-color: #22866e; box-shadow: inset 0 2px #22866e; }
                .stk-dashboard .stk-server-role { font-size: .875rem; margin: 4px 0 0; }
                .stk-dashboard .stk-metrics { display: grid; gap: 4px; margin: 8px 0 10px; }
                .stk-dashboard .stk-metrics > div { display: flex; justify-content: space-between; gap: 8px; }
                .stk-dashboard .stk-metrics dt, .stk-dashboard .stk-metrics dd { margin: 0; }
                .stk-dashboard .stk-metrics dt { font-weight: normal; flex: 0 0 auto; }
                .stk-dashboard .stk-metrics dd { min-width: 0; text-align: right; }
                .stk-dashboard .stk-server-actions {
                    margin-top: auto; padding-top: 10px; border-top: 1px solid var(--stk-border);
                }
                .stk-dashboard .stk-notice {
                    margin: 12px 0 0; padding: 10px 12px; border: 1px solid var(--stk-border); border-radius: 6px;
                    border-inline-start: 3px solid #b8791b;
                }
                .stk-dashboard .stk-notice p { margin: 4px 0 0; }
                .stk-dashboard .stk-detail-fields { display: grid; gap: 6px; margin: 8px 0 0; }
                .stk-dashboard .stk-detail-fields > div {
                    display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr); gap: 8px;
                }
                .stk-dashboard .stk-detail-fields dt, .stk-dashboard .stk-detail-fields dd { margin: 0; }
                .stk-dashboard .stk-detail-fields dt { font-weight: normal; }
                .stk-dashboard .stk-detail-fields dd { text-align: right; }
                .stk-dashboard .stk-individual-tests { margin-top: 8px; }
                .stk-dashboard .stk-individual-tests .cbi-button { white-space: normal; }
                .stk-dashboard .stk-test-panel {
                    margin-top: 12px; padding: 12px; border: 1px solid var(--stk-border); border-radius: 6px;
                }
                .stk-dashboard .stk-test-panel h4 { margin: 0 0 9px; color: inherit; }
                .stk-dashboard .stk-test-choice { padding: 5px 9px; border: 1px solid var(--stk-border); border-radius: 4px; cursor: pointer; }
                .stk-dashboard .stk-test-choice:has(:checked) { border-color: #22866e; }
                .stk-dashboard .stk-history { margin-top: 14px; }
                .stk-dashboard .stk-stat-controls label { max-width: 100%; }
                .stk-dashboard .stk-stat-controls label > span { flex: 0 0 4.25rem; white-space: nowrap; }
                .stk-dashboard .stk-stat-controls select { min-width: 0; }
                .stk-dashboard details { overflow-wrap: anywhere; margin-top: 8px; }
                .stk-dashboard details p { margin: 8px 0; }
                .stk-dashboard summary { cursor: pointer; }
                .stk-dashboard summary:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
                .stk-dashboard .stk-latency {
                    display: inline-flex; align-items: center; gap: .45em; white-space: nowrap; font-variant-numeric: tabular-nums;
                }
                .stk-dashboard .stk-latency-indicator { width: .6em; height: .6em; border-radius: 50%; background: var(--stk-latency-color); }
                .stk-dashboard .stk-latency-low { --stk-latency-color: #27a66c; }
                .stk-dashboard .stk-latency-medium { --stk-latency-color: #c48120; }
                .stk-dashboard .stk-latency-high { --stk-latency-color: #da5555; }
                .stk-dashboard .stk-progress { margin-top: 12px; }
                .stk-dashboard .stk-progress progress { display: block; width: min(100%, 24rem); height: .5rem; margin: .4em 0 0; }
            `),
            E('h2', {}, 'Серверы и подписка'),
            E('section', { 'class': 'stk-section' }, [
                E('dl', { 'class': 'stk-summary stk-grid', 'aria-label': 'Сводка' }, [
                    ...(active && active.id === s.preferred_id
                        ? [['Активный и предпочтительный сервер', active.name,
                            s.last_switch_reason === 'restored_manual' ? policyLabel(s.last_switch_reason) : preferredNote]]
                        : [['Активный сервер', active?.name || '—', activeNote],
                            ['Предпочтительный сервер', preferred?.name || '—', preferredNote]]),
                    ...(s.pending || !s.fetch_stage_error
                        ? [['Подписка', s.pending_stale ? 'Кандидат устарел' : s.pending ? 'Ожидает применения' : 'Нет изменений',
                            timestamp(s.last_success)]]
                        : []),
                    ...(s.enabled === false ? [['Автоматизация', 'Выключена']] : [])
                ].map(([label, value, note]) => E('div', { 'class': 'stk-card' }, [
                    E('dt', {}, label),
                    E('dd', {}, [
                        E('strong', {}, [value]),
                        ...(note && note !== '—' ? [E('div', {}, [note])] : [])
                    ])
                ]))),
                E('div', { 'class': 'stk-buttons' }, [button('Проверить подписку', () => this.operation('fetch'), unavailable('fetch'))
                ].concat(s.pending ? [button('Применить изменения', () => this.confirmApply(), unavailable('apply') || (!s.pending_confirmable && unavailable('fetch')))] : [])),
                ...(s.last_apply_error === 'pending_expired' && !s.pending_confirmable
                    ? [E('div', { 'class': 'stk-notice', role: 'status' }, [
                        E('strong', {}, 'Срок подтверждения истёк'),
                        E('p', {}, s.pending ? 'Нажмите «Применить изменения», чтобы скачать подписку заново и проверить версию.' : 'Нажмите «Проверить подписку», чтобы скачать её заново.')
                    ])] : []),
                ...(s.pending && !s.pending_stale && s.pending_version && s.last_apply_error === 'pending_changed'
                    ? [E('div', { 'class': 'stk-notice', role: 'status' }, [
                        E('strong', {}, 'Подписка изменилась во время проверки'),
                        E('p', {}, 'Для применения новой версии требуется подтверждение.')
                    ])] : []),
                ...(s.fetch_stage_error ? [E('div', { 'class': 'stk-notice', role: 'status' }, [
                    E('strong', {}, 'Подписка скачана, подготовка не удалась'),
                    E('p', {}, [compatibilityReason(s.fetch_stage_error)]),
                    ...(count(s.downloaded_count) !== null ? [E('p', {}, 'Скачано серверов: ' + s.downloaded_count +
                        (nodes.length ? '. В списке серверов: ' + nodes.length : '') + '.')] : [])
                ])] : [])
            ]),
            E('section', { 'class': 'stk-section', 'aria-labelledby': 'stk-servers-title' }, [
                E('div', { 'class': 'stk-server-header' }, [
                    E('div', { 'class': 'stk-server-heading' }, [
                        E('h3', { id: 'stk-servers-title' }, 'Серверы'), E('span', {}, String(nodes.length))
                    ]),
                    E('div', { 'class': 'stk-buttons' }, [
                        E('label', {}, ['Сортировка', E('select', {
                            id: 'stk-server-sort', 'class': 'cbi-input-select', disabled: this.running || !nodes.length ? true : null,
                            change: event => {
                                const focused = this.container.ownerDocument?.activeElement === event.target;
                                this.sortMode = event.target.value;
                                this.redraw();
                                if (focused) this.container.querySelector('#stk-server-sort')?.focus({ preventScroll: true });
                            }
                        }, Object.entries(sortModes).map(([mode, label]) =>
                            E('option', { value: mode, selected: this.sortMode === mode ? true : null }, label)))])
                    ])
                ]),
                ...(typeof s.policy?.best_latency_enabled === 'boolean' ? [E('div', { 'class': 'stk-buttons stk-auto-selection' }, [
                    E('label', {}, [E('input', { id: 'stk-auto-selection', type: 'checkbox', checked: s.policy.best_latency_enabled ? true : null,
                        'aria-describedby': autoSpeedIssue ? 'stk-auto-speed-status' : null,
                        disabled: disabled ? true : null, change: event => this.setBestLatency(event.target.checked) }), 'Автоматический выбор сервера']),
                    E('button', { type: 'button', 'class': 'cbi-button stk-auto-help',
                        'aria-label': 'Как работает автоматический выбор сервера', click: () => this.showBestLatencyHelp() }, '?')
                ])] : []),
                ...(autoSpeedIssue ? [E('p', { id: 'stk-auto-speed-status', role: 'status' }, autoSpeedIssue)] : []),
                E('section', { 'class': 'stk-test-panel', 'aria-labelledby': 'stk-test-title' }, [
                    E('h4', { id: 'stk-test-title' }, 'Замеры'),
                    E('div', { 'class': 'stk-controls stk-test-bar', role: 'group', 'aria-label': 'Параметры проверки' }, [
                        E('label', {}, ['Серверы для замера', E('select', {
                            id: 'stk-test-scope', 'class': 'cbi-input-select', disabled: this.running || this.localBusy ? true : null,
                            change: event => {
                                this.scope = event.target.value;
                                this.scopeMembers = this.scope.startsWith('source-')
                                    ? new Set((scopes.get(this.scope)?.servers || []).map(node => node.id)) : null;
                                launchTests.disabled = testsUnavailable();
                            }
                        }, [
                            ...(!scopes.has(this.scope) ? [E('option', { value: this.scope, selected: true, disabled: true }, 'Выбранная подписка недоступна')] : []),
                            ...[...scopes].map(([value, scope]) => E('option', { value, selected: this.scope === value ? true : null }, scope.label))
                        ])]),
                        ...Object.keys(labels).map(kind =>
                            E('label', { 'class': 'stk-test-choice' }, [E('input', { type: 'checkbox', checked: this.tests[kind] ? true : null,
                                disabled: this.running || this.localBusy ? true : null,
                                change: event => { this.tests[kind] = event.target.checked; this.redraw(); } }),
                                kind === 'service' ? serviceName : labels[kind]])),
                        this.running ? button('Остановить', () => this.stopTests(), this.stopping) : launchTests
                    ]),
                    ...(this.progress ? [E('div', { 'class': 'stk-progress' }, [
                        E('div', { role: 'status', 'aria-live': 'polite' }, ['Проверено ' + this.progress.done + ' из ' + this.progress.total + '. ' +
                            (this.stopping && this.running ? 'Останавливаем проверку…' : this.progress.message)]),
                        ...(this.running ? [E('progress', { value: this.progress.done, max: this.progress.total, 'aria-label': 'Прогресс проверки серверов' })] : [])
                    ])] : [])
                ]),
                nodes.length ? (grouped ? serverSections() : serverGrid(nodes)) :
                    E('div', {}, [
                        E('p', {}, 'Серверов пока нет.'),
                        button('Прочитать текущий MAIN', () => this.operation('seed'), unavailable('selector'))
                    ]),
                E('div', { 'class': 'stk-history' }, [
                    (this.uptimeReportPanel ??= uptimePanel()), this.statisticsPanel(nodes), this.diagnosticsPanel(s)
                ])
            ])
        ]);
    },
    render: function(data) {
        this.canWrite = !L.hasViewPermission || L.hasViewPermission();
        this.statusRevision = 0;
        this.tests = { latency: true, service: true, speed: false }; this.scope = 'all'; this.openDetails = {}; this.failures = {};
        this.scopeMembers = null;
        this.sortMode = 'subscription'; this.sortSnapshot = null;
        this.statisticsId = data.preferred_id || (data.nodes || []).find(n => n.selected)?.id || (data.nodes || [])[0]?.id || '';
        this.statisticsPeriod = '24h'; this.statisticsData = null; this.statisticsLoading = false; this.statisticsError = false;
        this.container = E('div');
        this.redraw(data);
        poll.add(async () => {
            if (this.running || this.localBusy) return;
            const token = this.batchToken, statusRevision = this.statusRevision;
            try {
                const state = await status(token || '');
                if (!this.running && !this.localBusy && this.batchToken === token && this.statusRevision === statusRevision) this.redraw(state, true);
            } catch (_) { /* Keep the last successful state during a transient RPC failure. */ }
        }, 3);
        return this.container;
    },
    handleSave: null,
    handleSaveApply: null,
    handleReset: null
});

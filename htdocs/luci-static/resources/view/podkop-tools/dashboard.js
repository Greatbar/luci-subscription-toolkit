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

function scopeServers(nodes, scope) {
    if (scope === 'all') return nodes;
    if (scope === 'active') return nodes.filter(node => node.selected);
    return nodes.filter(node => scope === 'source-' + (sourceGroup(node) ?? 'unknown'));
}

function sameMembers(nodes, scope, members) {
    if (!members) return true;
    const list = scopeServers(nodes, scope);
    return list.length === members.size && list.every(node => members.has(node.id));
}

function sourceFilterValid(nodes, filters) {
    return filters.group !== 'unavailable' && sameMembers(nodes, 'source-' + filters.group, filters.members);
}

// Keep personal labels and bulk-test preferences on this browser only.
const marksKey = 'subscription-toolkit.server-marks.v1';
function loadMarks() {
    const marks = new Map();
    try {
        const saved = JSON.parse(localStorage.getItem(marksKey) || '{}');
        for (const [id, mark] of Object.entries(saved)) {
            if (!/^[a-f0-9]{64}$/.test(id) || !mark || marks.size >= 512) continue;
            marks.set(id, { alias: typeof mark.alias === 'string' ? mark.alias.slice(0, 64) : '',
                favorite: mark.favorite === true, exclude: mark.exclude === true });
        }
    } catch (_) { return null; /* Private browsing can block storage. */ }
    return marks;
}

function countryCode(node) {
    const flag = node.name.match(/[🇦-🇿]{2}/u);
    if (flag) return String.fromCharCode(...Array.from(flag[0], letter => letter.codePointAt(0) - 0x1f1e6 + 65));
    return node.name.match(/\[([a-z]{2})\]/i)?.[1].toUpperCase() || '';
}

function availability(node) {
    const t = node.test;
    if (!t || t.latency_stale) return 'unknown';
    if (t.latency_error) return 'error';
    return metric(t.latency) === null ? 'unknown' : 'ok';
}

function speedSkipped(error) {
    return error === 'speed_cooldown' || error === 'speed_unreachable';
}

// A local batch error describes only the readings that accompanied its receipt.
function readingKey(kind, test = {}, error) {
    const latency = [test.latency_at, test.latency, test.latency_error, test.latency_stale];
    const service = [test.service?.at, test.service?.ok, test.service?.error, test.service?.stale];
    if (kind === 'latency') return JSON.stringify(latency);
    if (kind === 'service') return JSON.stringify(service);
    const speed = [test.at, test.mbps, test.error, test.speed_stale];
    if (error === 'speed_unreachable') speed.push(latency, service);
    return JSON.stringify(speed);
}

function failedGroups(ids, kinds, receipt, retry = false) {
    // batch runs every kind for every id. Split sparse failures by kind.
    const groups = [];
    for (const kind of kinds) {
        const failed = ids.filter(id => {
            const error = receipt.errors?.[id]?.[kind];
            // A skipped retry hasn't replaced the previous measurement.
            return error && (retry || !speedSkipped(error)) && error !== 'cancelled';
        });
        if (failed.length) groups.push({ kind, ids: failed });
    }
    return groups;
}

function successAge(at, now) {
    if (!count(at) || at > now) return null;
    const elapsed = now - at;
    if (elapsed < 60) return 'только что';
    if (elapsed < 3600) return Math.floor(elapsed / 60) + ' мин назад';
    if (elapsed < 86400) return Math.floor(elapsed / 3600) + ' ч назад';
    return timestamp(at, true);
}

function quarantined(node, now = Date.now() / 1000) {
    return count(node.quarantine_until) > now;
}

function serviceStatus(service) {
    return !service || (service.stale && !service.at) ? 'Не проверен' :
        service.stale ? 'Устарел' : service.ok ? 'Доступен' : 'Недоступен';
}
function serviceMetric(test, now) {
    const service = test.service, result = serviceStatus(service);
    const available = service?.ok && (!service.stale || service.expired);
    const when = successAge(test.service_ok_at ?? (available ? service.at : null), now);
    return when ? [result, E('small', { 'class': 'stk-when' }, ['Успех · ' + when])] : [result];
}

function sortScore(node, mode) {
    const test = node.test || {};
    if (mode === 'latency' && (!test.latency_stale || test.latency_expired)) return metric(test.latency) ?? Infinity;
    if (mode === 'speed' && (!test.speed_stale || test.speed_expired)) {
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
['seed', 'select', 'latency', 'service', 'speed'].forEach(function(name) {
    actions[name] = rpc.declare({ object: 'podkop-tools', method: name,
        params: ['select', 'latency', 'service', 'speed'].includes(name) ? ['id'] : [], expect: {} });
});
actions.fetch = rpc.declare({ object: 'podkop-tools', method: 'fetch', params: ['token'], expect: {}, nobatch: true, reject: true });
actions.apply_prepared = rpc.declare({ object: 'podkop-tools', method: 'apply_prepared', params: ['version', 'token'], expect: {}, nobatch: true, reject: true });
actions.batch = rpc.declare({ object: 'podkop-tools', method: 'batch', params: ['ids', 'kinds', 'speed_bytes', 'token'], expect: {} });
actions.quality = rpc.declare({ object: 'podkop-tools', method: 'quality', params: ['id', 'token', 'speed_bytes', 'upload'], expect: {}, reject: true });
actions.qualityPlan = rpc.declare({ object: 'podkop-tools', method: 'quality', params: ['id', 'token', 'speed_bytes', 'upload', 'extended'], expect: {}, reject: true });
actions.qualityDirect = rpc.declare({ object: 'podkop-tools', method: 'quality_direct', params: ['id', 'token', 'speed_bytes', 'direct_bytes'], expect: {}, reject: true });
actions.progress = rpc.declare({ object: 'podkop-tools', method: 'progress', params: ['token'], expect: {}, reject: true });
actions.cancel = rpc.declare({ object: 'podkop-tools', method: 'cancel', params: ['token'], expect: {}, reject: true });
const labels = { latency: 'Задержка', service: 'Telegram Web', speed: 'Скорость' };
function policyLabel(value) {
    return ({manual:'Выбор пользователя', selected:'Выбор пользователя', external:'Внешняя смена, причина неизвестна', migrated:'Принят при обновлении',
        active_unavailable:'Нет ответа активного сервера', boot_adopted_unknown:'Принят при загрузке', outage:'Восстановление после отказа', failback:'Возврат на основной',
        restored_eligible:'Восстановлен разрешённый сервер', restored_manual:'Восстановлен ручной выбор', verified_return:'Возврат после перепроверки',
        profile_update:'Обновление адреса сервера', latency:'Высокая задержка', best_latency:'Автоматический выбор сервера', applied:'Применение подписки', recovered:'Обновление профиля', rolled_back:'Откат',
        confirm:'Подтверждение отказа', fetch:'Обновление подписки', same:'Проверка нового адреса', reserves:'Проверка резервов',
        held_removed:'Активный сервер удалён из подписки', node_removed:'Сервер удалён из подписки'})[value] || '—';
}
const compatibilityReasons = {
    ambiguous_exclusion: 'Среди одноимённых серверов есть исключённые из автовыбора. Проверьте исключения в настройках перед обновлением.',
    generator_unavailable: 'Нет подходящего генератора Podkop',
    unsupported_main: 'Конфигурация MAIN не поддерживает эту операцию',
    unsupported_runtime: 'Рабочая конфигурация sing-box не поддерживает эту операцию',
    api_unavailable: 'API управления sing-box недоступен', runtime_unavailable: 'Рабочая конфигурация sing-box недоступна',
    sing_box_unavailable: 'sing-box недоступен', dependency_missing: 'Отсутствует необходимая зависимость',
    rollback_unavailable: 'Нет сохранённой копии для отката', recovery_required: 'Сначала требуется восстановить прерванную транзакцию',
    legacy_transaction_requires_recovery: 'Завершите откат прерванной операции в предыдущей версии Toolkit',
    validation_failed: 'sing-box отклонил подготовленную конфигурацию', generation_failed: 'Не удалось подготовить конфигурацию Podkop',
    generation_timeout: 'Podkop не успел подготовить конфигурацию. Повторите проверку подписки.',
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
        compatibilityReasons[code] || 'Не удалось применить изменения. Проверьте подписку.';
}
function capabilityBlocked(state, name) { return state.compatibility?.capabilities?.[name]?.available === false; }
const subscriptionStages = {
    download: 'Скачиваем подписку', prepare: 'Сверяем список серверов',
    baseline: 'Готовим текущую конфигурацию', candidate: 'Готовим новую конфигурацию',
    validate: 'Проверяем конфигурацию', apply: 'Применяем изменения',
    queued: 'Ожидаем начала проверки', waiting: 'Ожидаем ответа роутера', retry: 'Повторяем запрос статуса'
};
function subscriptionInfo(progress) {
    const label = Object.hasOwn(subscriptionStages, progress.stage) ? subscriptionStages[progress.stage] : subscriptionStages.waiting;
    const seconds = count(progress.elapsed_seconds);
    return [
        E('strong', { role: 'status' }, [label]),
        ...(seconds === null ? [] : [E('span', { role: 'timer' }, [' · ' + seconds + ' с'])])
    ];
}
function jobToken() { return (Date.now().toString(16) + Math.random().toString(16).slice(2)).padStart(64, '0'); }
function operationCapability(kind) { return ({seed: 'selector', select: 'switch', apply_prepared: 'apply', latency: 'measurement', service: 'measurement', speed: 'measurement', batch: 'measurement'})[kind] || kind; }
const shortDate = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const decimal = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
function timestamp(value, compact) {
    if (!value || !Number.isFinite(value) || value > 8640000000000) return '—';
    return compact ? shortDate.format(value * 1000) : new Date(value * 1000).toLocaleString('ru-RU');
}
function number(value) { return decimal.format(value); }
function budgetMiB(bytes) { return number(Math.ceil(bytes * 10 / 1048576) / 10) + ' МиБ'; }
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
const subscriptionErrors = {
    subscription_incompatible: 'В одной из подписок нет совместимых подключений. Откройте разбор подписок.',
    duplicate: 'Проверка подписки уже запущена. Дождитесь её завершения.',
    lock_timeout: 'Истекло время ожидания в очереди. Повторите проверку подписки.',
    interrupted: 'Проверка подписки прервана.',
    fetch_timeout: 'Время проверки подписки истекло. Повторите проверку.',
    subscription_unavailable_or_invalid: 'Не удалось скачать подписку или разобрать ответ источника.',
    subscription_server_limit: 'В сумме разрешено до 128 уникальных серверов во всех подписках.',
    subscription_input_limit: 'В одном источнике разрешено до 256 исходных записей.',
    body_too_large: 'Подписка превышает лимит 2 МиБ. Уменьшите размер ответа источника.'
};
const measurementErrors = {
    latency_failed: 'Замер не удался',
    dns_failed: 'Не удалось определить адрес сервера',
    connect_failed: 'Не удалось подключиться к серверу',
    tls_failed: 'Ошибка соединения TLS',
    transfer_timeout: 'Истекло время ожидания данных',
    cancelled: 'Проверка остановлена',
    batch_failed: 'Не удалось выполнить задание',
    priority_waiting: 'Проверка уступила очередь плановому обновлению',
    batch_timeout: 'Время задания истекло',
    ping_failed: 'Ошибка пинга',
    ping_no_reply: 'Нет ответов ICMP',
    upload_failed: 'Не удалось измерить отдачу',
    invalid_settings: 'Проверьте параметры измерений',
    invalid_url: 'Проверьте адрес сервиса',
    selection_changed: 'Активный сервер изменился. Повторите проверку.',
    speed_failed: 'Не удалось измерить скорость',
    speed_unreachable: 'Замер скорости пропущен, обе проверки соединения не удались',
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
function measurementDetail(error, curl, http) {
    const parts = [diagnosticError(error)];
    if (count(curl)) parts.push('curl ' + curl);
    if (count(http)) parts.push('HTTP ' + http);
    return parts.filter(Boolean).join(' · ');
}
function measurementFailure(error, http) {
    if (error === 'unexpected_http_status' && count(http)) return 'HTTP ' + http;
    return ({transfer_timeout:'Тайм-аут', tls_failed:'Сбой TLS', dns_failed:'Сбой DNS',
        connect_failed:'Нет соединения'})[error] || 'Замер не удался';
}
function diagnosticError(code) {
    if (Object.hasOwn(subscriptionErrors, code)) return subscriptionErrors[code];
    if (Object.hasOwn(compatibilityReasons, code)) return compatibilityReasons[code];
    return Object.hasOwn(measurementErrors, code) ? measurementErrors[code] : code;
}
function finishMessage(receipt) {
    let message = receipt.state === 'cancelled' ? 'Проверка остановлена'
        : receipt.state === 'failed' ? 'Проверка не завершена. ' + (diagnosticError(receipt.error) || 'Ошибка задания')
        : 'Проверка завершена';
    const counters = [['Успешно', receipt.successful], ['Ошибок', receipt.failed],
        ['Пропущено', receipt.skipped], ['Не запущено', receipt.remaining]]
        .filter(([, value]) => count(value) !== null)
        .map(([label, value]) => label + ': ' + value);
    const measurements = [receipt.successful, receipt.failed, receipt.skipped, receipt.remaining];
    const total = measurements.every(v => Number.isSafeInteger(v) && v >= 0)
        ? measurements.reduce((sum, v) => sum + v, 0) : 0;
    if (total > receipt.total) counters.unshift('Всего замеров ' + total);
    return message + (counters.length ? '. ' + counters.join(' · ') : '');
}

function channelResult(title, sample, extended) {
    const planned = extended || sample.planned === 1 ? 1 : 3;
    const samples = count(sample.samples);
    const series = planned > 1 && samples !== 1;
    const speed = metric(sample.mbps) !== null ? number(sample.mbps) + ' Мбит/с' : null;
    const spread = metric(sample.min_mbps) !== null && metric(sample.max_mbps) !== null && samples > 1
        ? number(sample.min_mbps) + '–' + number(sample.max_mbps) + ' Мбит/с' : null;
    const notes = [];
    if (samples > 0 && samples < planned) notes.push('Серия неполная.');
    if (samples === 1) notes.push('По одному замеру нельзя оценить разброс.');
    if (spread && sample.wide_spread === true) notes.push('Скорость различалась вдвое или больше.');
    if (samples > 0 && samples === sample.short_samples)
        notes.push((samples === 1 ? 'Загрузка' : 'Все успешные загрузки') + ' короче 0,5 с. Скорость ориентировочная.');
    return E('div', { 'class': 'stk-card' }, [
        E('strong', {}, [title]),
        detailFields([
            ['Задержка HTTPS', metric(sample.delay_ms) !== null ? number(sample.delay_ms) + ' мс' : diagnosticError(sample.control_error)],
            [series ? 'Загрузка, медиана' : 'Загрузка', speed],
            ['По сумме байтов и времени', series && metric(sample.aggregate_mbps) !== null
                ? number(sample.aggregate_mbps) + ' Мбит/с' : null],
            ['Получено', count(sample.total_bytes) && metric(sample.body_seconds) !== null
                ? number(sample.total_bytes / 1048576) + ' МиБ за ' + number(sample.body_seconds * 1000) + ' мс' : null],
            ['Разброс', spread],
            ['Замеров', samples !== null ? String(samples) + ' из ' + planned : null],
            ['Коротких выборок', series && count(sample.short_samples) ? String(sample.short_samples) : null],
            ['Учтено загрузок с тайм-аутом', samples > 0 && count(sample.time_limited_samples) ? String(sample.time_limited_samples) : null],
            ['Ошибка загрузки', diagnosticError(sample.error)],
            ['Отдача', metric(sample.upload_mbps) !== null ? number(sample.upload_mbps) + ' Мбит/с' : diagnosticError(sample.upload_error)]
        ]),
        ...(notes.length ? [E('p', {}, [notes.join(' ')])] : [])
    ]);
}

const DIRECT_BUDGET = 33554432;
function directResult(sample) {
    const attempts = Array.isArray(sample.attempts) ? sample.attempts : [];
    const rows = [], notes = [];
    for (const [index, item] of attempts.entries()) {
        const speed = metric(item.mbps) !== null ? number(item.mbps) + ' Мбит/с' : null;
        rows.push(['Загрузка ' + (index + 1), diagnosticError(item.error) || speed]);
        if (count(item.bytes) !== null && metric(item.seconds) !== null)
            rows.push(['Получено', number(item.bytes / 1048576) + ' МиБ за ' + number(item.seconds * 1000) + ' мс']);
        if (item.limit === 'time' && !item.error) rows.push(['Ограничение', 'По тайм-ауту']);
    }
    if (sample.error && !attempts.some(item => item.error === sample.error))
        rows.push(['Ошибка загрузки', diagnosticError(sample.error)]);
    if (sample.samples > 1 && metric(sample.aggregate_mbps) !== null)
        rows.push(['По сумме байтов и времени', number(sample.aggregate_mbps) + ' Мбит/с']);
    if (sample.samples && attempts.filter(item => !item.error && item.short_sample).length === sample.samples)
        notes.push((sample.samples === 1 ? 'Загрузка' : 'Обе загрузки') + ' короче 0,5 с. Скорость ориентировочная.');
    if (sample.wide_spread === true) notes.push('Скорость различалась вдвое или больше.');
    return E('div', { 'class': 'stk-card' }, [
        E('strong', {}, ['Прямой канал']),
        detailFields(rows),
        ...(notes.length ? [E('p', {}, [notes.join(' ')])] : [])
    ]);
}

const autoSpeedReasons = {
    survey_complete: 'Проверка завершена. Активный сервер сохранён.',
    survey_interrupted: 'Полный замер прерван. Следующая попытка завтра.',
    survey_unavailable: 'Недостаточно данных для сравнения.',
    candidate_unstable: 'Кандидат дважды показал недостаточную скорость в недавних замерах. Переключение отложено.',
    comparison_pending: 'Кандидат быстрее. Для переключения нужно повторное сравнение.',
    short_sample_pending: "Короткая выборка. Для переключения нужно повторное подтверждение преимущества.",
    speed_cooldown: "После ручного замера скорости требуется минута паузы.",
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
    const { reason, detail, done, total } = s.auto_speed ?? {};
    if (reason === 'survey_pending')
        return count(done) !== null && count(total) > 0 && done <= total
            ? 'Ночной замер · проверено ' + done + ' из ' + total : 'Идёт ночной замер…';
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

const readJournal = rpc.declare({ object: 'podkop-tools', method: 'history', expect: {}, nobatch: true });
const readResources = rpc.declare({ object: 'podkop-tools', method: 'maintenance', expect: {}, nobatch: true });
const holdServer = rpc.declare({ object: 'podkop-tools', method: 'hold', params: ['id','hours'], expect: {}, nobatch: true });
const resetTests = rpc.declare({ object: 'podkop-tools', method: 'reset_tests', params: ['confirm'], expect: {}, nobatch: true });

// Construct a new document. Never copy raw status, names, aliases, identifiers or RPC errors.
function diagnosticReport(s, resources) {
    const versions = s.compatibility?.versions || {};
    const version = v => typeof v === 'string' && /^\d{1,4}\.\d{1,4}(?:\.\d{1,4})?(?:-r\d{1,4})?$/.test(v) ? v : null;
    const flag = v => typeof v === 'boolean' ? v : null;
    const totals = data => ({ down: count(data?.down), up: count(data?.up), partial: flag(data?.partial) });
    const memory = resources.memory || {}, traffic = resources.traffic || {};
    const errors = ['router_busy','state_conflict','recovery_required','pending_expired','pending_changed',
        'subscription_unavailable_or_invalid','subscription_server_limit','body_too_large','operation_failed',
        'validation_failed','generation_failed','generation_timeout','apply_rolled_back','rollback_failed','state_write_failed'];
    const code = value => !value ? null : errors.includes(value) ? value : 'other';
    return {
        toolkit: '0.8.5-r2', openwrt: version(versions.openwrt), podkop: version(versions.podkop), sing_box: version(versions.sing_box),
        enabled: flag(s.enabled), compatible: flag(s.compatible), servers: s.nodes?.length || 0,
        control_ok: flag(s.control?.ok), delay_ms: metric(s.control?.delay), failures: count(s.control?.failures),
        fetch_error: code(s.fetch_error), fetch_stage_error: code(s.fetch_stage_error), apply_error: code(s.last_apply_error),
        memory: { method: ['pss','rss'].includes(memory.method) ? memory.method : 'unknown',
            toolkit_kib: count(memory.toolkit_kib), probe_kib: count(memory.probe_kib), main_kib: count(memory.main_kib) },
        traffic: { day: totals(traffic.day), month: totals(traffic.month) }
    };
}

function showResources(s, data) {
    const report = diagnosticReport(s, data);
    const memory = report.memory, traffic = report.traffic;
    const size = value => value == null ? '—' : number(value / 1024) + ' МиБ';
    const volume = row => row.down == null || row.up == null ? 'Нет данных' :
        '↓ ' + number(row.down / 1048576) + ' МиБ, ↑ ' + number(row.up / 1048576) + ' МиБ' + (row.partial ? ' (неполные данные)' : '');
    const json = JSON.stringify(report, null, 2);
    const download = () => {
        const link = document.createElement('a');
        link.download = 'toolkit-report.json';
        link.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    };
    ui.showModal('Ресурсы и отчёт', [
        E('h4', {}, ['Память · ' + timestamp(data.at)]),
        detailFields([['Toolkit', size(memory.toolkit_kib)], ['Временный sing-box', size(memory.probe_kib)], ['Основной sing-box', size(memory.main_kib)]]),
        E('p', {}, [memory.method === 'pss' ? 'PSS учитывает долю общих страниц.' :
            memory.method === 'rss' ? 'Оценка RSS может повторно учитывать общие страницы.' : 'Данные о процессах недоступны.',
            ' В расход Toolkit входит сам замер.']),
        E('h4', {}, 'Трафик диагностики · UTC'),
        ...(data.traffic?.since ? [
            detailFields([['Сегодня', volume(traffic.day)], ['Этот месяц', volume(traffic.month)]]),
            E('p', {}, ['Учёт с ' + timestamp(data.traffic.since) + '. Указаны данные HTTP без служебного трафика. Счётчики очищаются при перезагрузке.'])
        ] : [E('p', {}, 'После запуска роутера данных ещё нет.')]),
        E('details', {}, [E('summary', {}, 'Предпросмотр обезличенного отчёта'),
            E('pre', { style: 'white-space:pre-wrap;overflow-wrap:anywhere;max-height:30vh;overflow:auto' }, [json]),
            button('Скачать JSON', download)]),
        E('div', { 'class': 'right' }, [button('Закрыть', () => ui.hideModal())])
    ]);
}

function describeChanges(row) {
    const groups = [['Добавлены', row.added], ['Удалены', row.removed], ['Изменены', row.changed]];
    const fields = groups.filter(([, items]) => items?.length).map(([label, items]) =>
        E('p', {}, [E('strong', {}, [label + ' (' + items.length + ') ']), items.join(', ')]));
    if (Number.isSafeInteger(row.preferred_removed) && row.preferred_removed > 0)
        fields.unshift(E('strong', {}, ['Предпочтительный сервер №' + row.preferred_removed +
            ' исчезнет из списка. Его место займёт проверенный активный сервер.']));
    return fields.length ? fields : [E('p', {}, 'Состав серверов не изменился.')];
}

function outageDetails(row, names) {
    const reason = {
        vpn: 'С роутера контроль прошёл, через VPN — нет',
        wan: 'Интерфейс WAN отключён',
        dns: 'Не удалось разрешить имя контрольного сайта',
        control: 'Контрольный сайт не прошёл проверку и с роутера',
        unknown: 'Причина не определена'
    }[row.reason];
    const status = (value, yes, no) => value === true ? yes : value === false ? no : 'Нет данных';
    const outcome = row.ended_at ? (row.switched ? 'Сервер сменился' : 'Связь восстановилась') +
        ' через ' + (row.ended_at - row.first_failed) + ' с' : 'Нет данных о восстановлении';
    return E('details', {}, [
        E('summary', {}, [timestamp(row.first_failed, true) + ' · ' + (names.get(row.id) || 'Сервер вне списка') + ' · ' + reason]),
        E('p', {}, [outcome]),
        detailFields([
            ['Первая ошибка', timestamp(row.first_failed)], ['Отказ подтверждён', timestamp(row.at)],
            ['WAN', status(row.wan, 'Подключён', 'Отключён')],
            ['DNS', status(row.dns, 'Имя разрешено', 'Ошибка')],
            ['HTTPS с роутера', row.http_status ? 'HTTP ' + row.http_status : status(row.direct, 'Успешно', 'Ошибка')],
            ['HTTPS через VPN', status(row.vpn, 'Успешно', 'Ошибка')]
        ])
    ]);
}

function showJournal(view, data) {
    const names = new Map((view.state.nodes || []).map(n => [n.id, view.serverName(n)]));
    const transitions = (data.switches || []).map(row => E('li', {}, [
        timestamp(row.at, true) + ' · ' + (names.get(row.from) || row.from_name || '—') + ' → ' +
        (names.get(row.to) || row.to_name || '—') + ' (' + policyLabel(row.reason) + ')'
    ]));
    const changes = (data.changes || []).map(row => E('details', {}, [E('summary', {}, [timestamp(row.at)]), ...describeChanges(row)]));
    ui.showModal('История изменений', [
        E('div', { style: 'max-height:65vh;overflow:auto;overflow-wrap:anywhere' }, [
            ...(data.preview ? [E('h4', {}, 'До применения подписки'),
                ...(data.preview.held_removed ? [E('strong', {}, 'Активный сервер будет удалён из подписки. Пауза завершится.')] : []),
                ...describeChanges(data.preview)] : []),
            E('h4', {}, 'Обрывы'), ...(data.outages?.length ?
                data.outages.map(row => outageDetails(row, names)) : [E('p', {}, 'Подтверждённых отказов пока нет.')]),
            E('h4', {}, 'Переключения'), transitions.length ? E('ul', {}, transitions) : E('p', {}, 'Переключений пока нет.'),
            E('h4', {}, 'Применённые подписки'), ...(changes.length ? changes : [E('p', {}, 'Записей пока нет.')]),
            E('p', {}, 'Здесь показаны последние события с момента запуска роутера.')
        ]), E('div', { 'class': 'right' }, [button('Закрыть', () => ui.hideModal())])
    ]);
}

const importReport = rpc.declare({ object: 'podkop-tools', method: 'import_report', params: ['source'], expect: {}, nobatch: true });
const siteCheck = rpc.declare({ object: 'podkop-tools', method: 'site_check', params: ['site'], expect: {}, nobatch: true });
const siteVia = rpc.declare({ object: 'podkop-tools', method: 'site_via', params: ['id','site'], expect: {}, nobatch: true });
const siteNames = { youtube:'YouTube', telegram:'Telegram', x:'X', chatgpt:'ChatGPT', google:'Google', instagram:'Instagram', discord:'Discord' };

// Keep the icons local. Opening the dashboard must not contact any of these sites.
function siteIcon(site) {
    const path = (d, fill, attrs) => svgElement('path', { d, fill, ...attrs });
    const circle = (cx, cy, r, fill) => svgElement('circle', { cx, cy, r, fill });
    const square = fill => svgElement('rect', { x:1, y:1, width:22, height:22, rx:6, fill });
    const white = '#fff', line = { stroke:white, 'stroke-width':1.7 };
    let shapes;
    switch (site) {
    case 'youtube':
        shapes = [svgElement('rect', { x:0, y:4, width:24, height:16, rx:5, fill:'#f0132b' }),
            path('M10 8.4 16.3 12 10 15.6Z', white)];
        break;
    case 'telegram':
        shapes = [circle(12,12,11.5,'#209dda'),
            path('M5 11.6 18.2 6.5Q19.2 6.2 19 7.4L16.9 17.4Q16.6 18.5 15.6 17.8L10.7 14.2 16.2 9.1 8.9 13.5 5.2 12.4Q4.1 12 5 11.6', white)];
        break;
    case 'x':
        shapes = [square('#121419'), path('M5 5H9.4L13 10 17.4 5H19L13.8 11 19 19H14.6L10.6 13.3 5.7 19H4L9.8 12.2ZM7.3 6.2 15.3 17.8H16.8L8.7 6.2Z',white,{'fill-rule':'evenodd'})];
        break;
    case 'chatgpt':
        shapes = [square('#109478'), ...Array.from({ length:6 }, (_,i) =>
            path('M9.3 13.6V7.7a3.9 3.9 0 0 1 7.4-1.6', 'none',
                { ...line, 'stroke-width':1.35, transform:'rotate('+ i*60 +' 12 12)' }))];
        break;
    case 'google':
        shapes = [path('M2.2 7.1A11 11 0 0 1 19.8 4.2L16.6 7.4A6.5 6.5 0 0 0 6 9.1Z','#ea4335'),
            path('M2.2 16.9A11 11 0 0 1 2.2 7.1L6.1 10A6.5 6.5 0 0 0 6.1 14Z','#fbbc05'),
            path('M2.2 16.9 6.1 14A6.5 6.5 0 0 0 16 17.1L19.6 20A11 11 0 0 1 2.2 16.9','#34a853'),
            path('M12 10H22.6Q23.5 16.6 19.5 20.1L15.9 17.1Q17.9 15.9 18.1 14.2H12Z','#4285f4')];
        break;
    case 'instagram':
        shapes = [square('#cf357a'), svgElement('rect', { x:5,y:5,width:14,height:14,rx:4,fill:'none',...line }),
            svgElement('circle',{ cx:12,cy:12,r:3.3,fill:'none',...line }), circle(16.1,7.9,1,white)];
        break;
    case 'discord':
        shapes = [square('#5865f2'), path('M4 16Q4 11 7 7L10 6 10.5 7H13.5L14 6 17 7Q20 11 20 16L16 18 15 16.4Q17 15.8 17.6 15Q12 17.4 6.4 15Q7 15.8 9 16.4L8 18Z',white),
            circle(9.2,12.3,1.3,'#5865f2'),circle(14.8,12.3,1.3,'#5865f2')];
        break;
    default:
        shapes = [path('M20 5V11H14M19.5 10A8 8 0 1 0 19 16','none',
            { stroke:'currentColor','stroke-width':2,'stroke-linecap':'round','stroke-linejoin':'round' })];
    }
    return svgElement('svg', { viewBox:'0 0 24 24',width:24,height:24,'aria-hidden':'true',focusable:'false' }, shapes);
}

function siteStatus(result) {
    if (!result) return ['',''];
    if (result.error || !result.http_status) {
        const label = { busy:'Занят', dns_failed:'Сбой DNS', address_blocked:'Блок DNS', tls_failed:'Сбой TLS',
            transfer_timeout:'Тайм-аут', request_failed:'Сбой RPC' }[result.error];
        return ['error', label || 'Нет ответа'];
    }
    if (result.http_status >= 400) return ['warning', 'HTTP ' + result.http_status];
    const ms = metric(result.delay_ms);
    const warning = result.http_status >= 300 || result.retry_error;
    return [warning ? 'warning' : 'success', ms === null ? 'HTTP ' + result.http_status : number(ms) + ' мс'];
}

function onDialogBackdrop(event) {
    if (event.target !== event.currentTarget) return false;
    const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
}

// Let the browser pan and zoom. Only a click after a short, uninterrupted
// gesture on the same row may open it. Keyboard clicks come from the title.
function serverInteractions(open) {
    let press;
    const onControl = target => target.closest('.stk-mark, .stk-server-actions');
    const moved = event => {
        if (press && (event.pointerId !== press.id ||
            Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8)) press = null;
    };
    return {
        pointerdown:event => {
            press = event.isPrimary && event.button === 0 && !onControl(event.target)
                ? { row:event.currentTarget, id:event.pointerId, x:event.clientX, y:event.clientY, top:window.scrollY } : null;
        },
        pointermove:moved,
        pointerup:moved,
        pointercancel:() => { press = null; },
        click:event => {
            const start = press;
            press = null;
            if (event.detail === 0) {
                if (!event.target.matches('.stk-open-server')) return;
            } else if (start?.row !== event.currentTarget || start.top !== window.scrollY ||
                onControl(event.target) || !window.getSelection().isCollapsed) return;
            return open(event.currentTarget.dataset.server);
        }
    };
}

function serverIcon(kind) {
    const paths = {
        close:'M6 6l12 12M6 18 18 6',
        pencil:'M4 16 16.5 3.5a2.83 2.83 0 0 1 4 4L8 20l-5 1Z M14.5 5.5l4 4',
        check:'M5 12l4.5 4.5L19 7',
        latency:'M2 12h5l3-8 4 16 3-8h5',
        service:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M12 3c5 4 5 14 0 18-5-4-5-14 0-18Z',
        speed:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4'
    };
    return svgElement('svg', { viewBox:'0 0 24 24', width:20, height:20, 'aria-hidden':'true', focusable:'false' }, [
        svgElement('path', { d:paths[kind], fill:'none', stroke:'currentColor', 'stroke-width':1.8,
            'stroke-linecap':'round', 'stroke-linejoin':'round' })
    ]);
}

// Group each result with its own time and response. Never attribute old
// measurements to a changed profile, or a skipped download to a new run.
function readingFields(kind, name, test, failure, busy, commonChange) {
    const latency = kind === 'latency', speed = kind === 'speed';
    const reading = latency ? {
        at:test.latency_at, stale:test.latency_stale, expired:test.latency_expired,
        error:test.latency_error, curl_code:test.latency_curl_code, http_status:test.latency_http_status
    } : speed ? { ...test, stale:test.speed_stale, expired:test.speed_expired } : test.service || {};
    const {at, stale, expired, error, curl_code:curl, http_status:http} = reading;
    const skipped = speed && speedSkipped(failure);
    const value = metric(latency ? test.latency : test.mbps);
    const changed = stale && !expired, issue = failure || error;
    const notes = [];
    let result;
    if (busy) result = 'Проверяем…';
    else {
        if (kind === 'service') result = failure && !changed ? 'Ошибка' : serviceStatus(test.service);
        else if (changed && (at || value != null)) result = 'Устарела';
        else if (skipped) result = 'Пропущен';
        else if (issue) result = 'Ошибка';
        else if (value === null) result = 'Нет замера';
        else result = number(value) + (latency ? ' мс' : ' Мбит/с');
        if (at) notes.push(timestamp(at, true));
        if (changed && at && !commonChange) notes.push('Параметры изменились');
        else if (expired) notes.push('Данные устарели');
        if (!changed && at) {
            if (latency) notes.push(test.latency_method === 'isolated' ? 'HTTPS GET' :
                test.latency_method === 'clash' ? 'HTTPS через Clash' : 'HTTPS');
            if (speed && !skipped && metric(test.bytes) !== null && metric(test.seconds) !== null) {
                const size = test.bytes % 1048576 ? number(test.bytes) + ' Б' : number(test.bytes / 1048576) + ' МиБ';
                const duration = test.seconds < 1 ? number(test.seconds * 1000) + ' мс' : number(test.seconds) + ' с';
                notes.push(size + ' за ' + duration);
            }
            if (speed && !skipped && test.short_sample) notes.push('Короткая выборка');
        }
        if (!issue && !changed && count(http)) notes.push('HTTP\u00a0' + http);
    }
    const parts = [E('div', { 'class':'stk-reading-line' }, [
        E('span', {}, [name]), E('strong', {}, [result])
    ])];
    if (notes.length) parts.push(E('small', {}, [notes.join(' · ')]));
    if (!busy && issue) {
        const problem = skipped || changed || (failure && failure !== error) ? diagnosticError(failure) : measurementDetail(issue, curl, http);
        if (problem) parts.push(E('small', { 'class':'stk-reading-error' }, [problem]));
        if (!changed && kind === 'service' && test.service_ok_at) {
            const when = successAge(test.service_ok_at, Math.floor(Date.now() / 1000));
            if (when) parts.push(E('small', {}, ['Успех · ' + when]));
        }
    }
    return parts;
}

function viaStatus(result, site) {
    if (!result?.ok || result.site !== site)
        return result?.error === 'busy' ? 'Роутер занят' : 'Не удалось запустить проверку';
    const code = count(result.http_status), delay = metric(result.delay_ms);
    if (result.error || code < 100 || code > 599)
        return Object.hasOwn(measurementErrors, result.error) ? measurementErrors[result.error] : 'Нет ответа по HTTPS';
    return ['HTTP ' + code, delay !== null ? number(delay) + ' мс' : null,
        code >= 400 ? 'Доступ не подтверждён' : code >= 300 ? 'Перенаправление' : null].filter(Boolean).join(' · ');
}

function showSiteResults(results) {
    const dns = { fakeip:'Ответ Podkop (FakeIP)', address:'Обычный IPv4', failed:'Ошибка запроса', no_answer:'Нет адреса IPv4' };
    const checks = Object.entries(siteNames).filter(([site]) => results[site]).map(([site, name]) => {
        const r = results[site], code = r.http_status;
        const blocked = r.error === 'address_blocked';
        const issue = !r.ok ? (r.error === 'busy' ? 'Роутер занят. Повторите проверку позже.' :
            r.error === 'recovery_required' ? diagnosticError(r.error) : 'Не удалось получить ответ роутера.') :
            r.error === 'dns_failed' || blocked ? 'Не проверялся' : r.error ? diagnosticError(r.error) : null;
        const delay = metric(r.delay_ms);
        const timing = delay === null ? null : (code >= 400 ? 'ответ с ошибкой за ' :
            r.samples > 1 ? 'медиана ' : '') + number(delay) + ' мс';
        const info = [code ? 'HTTP ' + code : null, timing, issue].filter(Boolean);
        const samples = [];
        if (r.attempts > 1) {
            samples.push('Успешных замеров ' + r.samples + ' из ' + r.attempts);
            if (r.samples > 1 && metric(r.min_ms) !== null && metric(r.max_ms) !== null)
                samples.push(number(r.min_ms) + '–' + number(r.max_ms) + ' мс');
            if (r.retry_error && r.retry_error !== r.error) samples.push(diagnosticError(r.retry_error));
        }
        return E('section', {}, [
            E('strong', {}, [name, ...(r.at ? [' · ' + timestamp(r.at)] : [])]),
            E('div', {}, [blocked ? 'Локальный или служебный IPv4' : dns[r.dns] || '',
                r.dns ? ' · HTTPS · ' : '', info.join(' · ') || 'Нет ответа']),
            ...(samples.length ? [E('div', {}, [samples.join(' · ')])] : []),
            ...(!r.error && code >= 300 ? [E('div', {}, code >= 400
                ? 'Сайт отклонил запрос HEAD или вернул ошибку.' : 'Сайт предложил перенаправление. Переход не выполнялся.')] : [])
        ]);
    });
    showReport('Проверка сайтов', [
        E('p', {}, 'Время до первого байта HTTPS после запроса DNS. До трёх попыток на сайт. В браузере с собственным DNS или VPN результат может отличаться.'),
        ...checks
    ], 'stk-site-report');
}

const rejectionLabels = {
    unsupported_protocol: 'Протокол не поддерживается',
    unsupported_transport: 'Транспорт не поддерживается',
    unsupported_transport_options: 'Несовместимые параметры транспорта',
    unsupported_vless_encryption: 'Дополнительное шифрование VLESS',
    vless_fm: 'Требуется FinalMask',
    vless_encryption_fm: 'Требуются FinalMask и шифрование VLESS',
    unsupported_security: 'Несовместимый режим защиты',
    unsupported_tls_fingerprint: 'Неподдерживаемый отпечаток TLS',
    unrepresentable_stock_uri: 'Параметры нельзя передать в Podkop',
    invalid_vless_uri: 'Некорректная ссылка VLESS',
    unsupported_vless_uri_option: 'Неизвестный параметр ссылки VLESS',
    invalid_peer: 'Некорректные данные подключения',
    invalid_display_name: 'Некорректное название',
    missing_reality_key: 'Нет ключа Reality',
    duplicate_connection: 'Повтор подключения'
};
function rejectionLabel(reason) {
    return Object.hasOwn(rejectionLabels, reason) ? rejectionLabels[reason] : 'Другая причина';
}
function reportLink(id, label, open) {
    return E('button', { type:'button', 'class':'stk-report-link', id, click:open }, [label]);
}
function showReport(title, children, trigger) {
    const close = () => {
        ui.hideModal();
        document.getElementById?.(trigger)?.focus({ preventScroll:true });
    };
    ui.showModal(title, [
        E('div', { 'class':'stk-report' }, children),
        E('div', { 'class':'right' }, [button('Закрыть', close)])
    ]);
}
function importDetails(source, revision, skipped, revisionMatches) {
    const content = E('div', { role:'status' });
    const load = async () => {
        dom.content(content, ['Загружаем записи…']);
        try {
            const result = await importReport(source);
            if (!revisionMatches() || (result?.ok && result.revision !== revision)) {
                dom.content(content, ['Отчёт изменился. Откройте его заново.']);
                return;
            }
            if (!result?.ok || result.source !== source || !Array.isArray(result.rejected) || !result.rejected.length)
                throw new Error('report_unavailable');
            const groups = new Map();
            for (const row of result.rejected) {
                const proto = row.protocol === 'other' ? '' : row.protocol === 'hysteria2' ? 'Hysteria 2' : row.protocol.toUpperCase();
                const label = rejectionLabel(row.reason);
                const reason = proto && !label.includes(proto) ? proto + ' · ' + label : label;
                if (!groups.has(reason)) groups.set(reason, []);
                groups.get(reason).push(row.record + (row.outbound ? '.' + row.outbound : ''));
            }
            dom.content(content, [
                ...Array.from(groups, ([why, records]) => E('div', { 'class':'stk-report-entry' }, [
                    E('strong', {}, [why]), E('div', {}, ['№ ' + records.join(', ')])
                ])),
                ...(result.rejected.some(r => r.outbound) ? [E('p', {}, 'После точки указан номер подключения в профиле.')] : []),
                ...(skipped > result.rejected.length ? [E('p', {}, 'Показано ' + result.rejected.length + ' из ' + skipped + '. В итогах учтены все.')] : [])
            ]);
        } catch (_) {
            dom.content(content, ['Записи недоступны. ', button('Повторить', load)]);
        }
    };
    let requested = false;
    return E('details', { toggle:event => {
        if (!event.target.open || requested) return;
        requested = true;
        return load();
    } }, [E('summary', {}, 'Какие записи пропущены?'), content]);
}
function showImports(report, revisionMatches) {
    const formats = { json:'Xray JSON', base64:'Ссылки Base64', uri:'Ссылки' };
    showReport('Разбор подписок', [
        E('div', {}, ['Последняя проверка · ' + timestamp(report.at)]),
        ...(report.blocked ? [E('p', {}, 'В одной из подписок нет совместимых подключений. Список на роутере сохранён.')] : []),
        ...report.sources.map((row, i) => {
            const skipped = row.total - row.accepted;
            return E('section', {}, [
                E('strong', {}, ['Подписка ' + (i + 1) + ' · ' + formats[row.format]]),
                ...(row.profiles !== row.total ? [E('div', {}, ['Профилей в источнике — ' + row.profiles])] : []),
                E('div', {}, ['Подходит ' + row.accepted + ' из ' + row.total + ' · Пропущено ' + skipped]),
                ...(row.without_fragment ? [E('p', {}, [
                    E('strong', {}, 'Без TCP-фрагментации Xray — ' + row.without_fragment + '. '),
                    'Для этих подключений сохранён прежний режим. Проверьте их доступность.'
                ])] : []),
                ...(skipped ? [
                    E('ul', {}, Object.entries(row.reasons).map(([reason, n]) => E('li', {}, [rejectionLabel(reason) + ' — ' + n]))),
                    importDetails(i + 1, report.revision, skipped, revisionMatches)
                ] : [])
            ]);
        }),
        E('p', {}, 'Дубликаты учитываются один раз. Список серверов на роутере меняется после применения подписки.')
    ], 'stk-import-report');
}
const surveyDecisions = {
    pending: 'Проверка ещё идёт',
    interrupted: 'Проверка прервана до принятия решения',
    unavailable: 'Для сравнения не хватило успешных замеров',
    quarantine: 'Все остальные серверы в карантине',
    stability: 'С поправкой на стабильность лидер не набрал нужного преимущества',
    active_best: 'Активный сервер показал лучший результат или разделил первое место',
    margin: 'Преимущество лидера меньше порога переключения',
    unstable: 'В последнем замере лидер не показал нужного преимущества',
    confirmation_failed: 'Не удалось повторно измерить обоих финалистов',
    unconfirmed: 'Повторный замер не подтвердил нужного преимущества',
    switched: 'Преимущество подтвердилось. Роутер переключился на лидера',
    switch_failed: 'Роутер не подтвердил переключение'
};
function estimate(sample, speed) {
    const delay = metric(sample?.delay);
    if (!speed || delay === null) return delay;
    return metric(sample.mbps) > 0 ? delay + 8388.608 / sample.mbps : null;
}

function confirmedGain(s, id) {
    const r = s.survey;
    if (r?.stale || r?.reason !== 'switched' || r.winner_id !== id || r.active_id === id ||
        s.last_switch_reason !== 'best_latency' || !s.last_switch_at ||
        !(r.start <= s.last_switch_at && s.last_switch_at <= r.at)) return null;
    const before = estimate(r.confirm_active, true), after = estimate(r.confirm_winner, true);
    return before > 0 && after > 0 && after < before ?
        'На ' + number((before - after) / before * 100) + ' % меньше времени на 1 МиБ по перепроверке' : null;
}

function skippedReasons(skipped) {
    return [
        ['excluded', 'Исключены настройками'],
        ['unreachable', 'Не ответили на обе пробы'],
        ['latency', 'Нет замера задержки'],
        ['service', 'Не прошли проверку сервиса'],
        ['speed', 'Нет замера скорости']
    ].filter(([key]) => count(skipped?.[key])).map(([key, label]) => label + ' — ' + skipped[key]).join(' · ');
}
function selectionText(s) {
    if (s.runtime_available === false) return null;
    const reason = s.last_switch_reason;
    const label = reason === 'selected' || reason === 'manual' ? 'Выбран вручную' :
        reason === 'best_latency' ? 'Выбран автоматически' : policyLabel(reason);
    if (label === '—') return null;
    return label + (s.last_switch_at ? ' · ' + timestamp(s.last_switch_at, true) : '');
}

function weekSummary(data, id) {
    if (data?.id !== id || data.period !== '7d' || !Array.isArray(data.rows)) return null;
    const end = Math.floor(Date.now() / 3600000) * 3600;
    const rows = historyRows(data).filter(r => r.hour > end - periods['7d'] * 3600 && r.hour <= end && r.attempts);
    const total = rows.reduce((n, r) => n + r.attempts, 0);
    if (!total) return { text:'За 7 дней нет контрольных проб HTTPS.' };
    const ok = rows.reduce((n, r) => n + r.successes, 0);
    const percentage = (100 * ok / total).toLocaleString('ru-RU', { maximumFractionDigits:2 }) + ' %';
    const incomplete = rows.length < periods['7d'] || data.sampling_lost || data.truncated;
    return {
        label: 'HTTPS за 7 дней · ' + percentage + (incomplete ? ' (неполные данные)' : ''),
        text: 'Успешные пробы HTTPS за 7 дней · ' + number(ok) + ' из ' + number(total) + ' (' + percentage + ').' +
            (incomplete ? ' История неполная. Часов с пробами — ' + rows.length + ' из 168.' : '')
    };
}

function decisionHistory(rows, name) {
    const assessments = {
        pending: 'Проверка через 15 минут', improved: 'Связь улучшилась', stable: 'Без заметных изменений',
        degraded: 'Связь ухудшилась', insufficient: 'Недостаточно данных', cancelled: 'Проверка отменена',
        returned: 'Вернулись на прежний сервер', return_failed: 'Вернуться не удалось'
    };
    const entries = rows.filter(row => count(row?.at)).slice(0, 7).map(row => {
        const other = row.winner_id && row.winner_id !== row.active_id;
        const route = name(row.active_id) + (other ? (row.switched ? ' → ' : ' · кандидат ') + name(row.winner_id) : '');
        const outcome = Object.hasOwn(assessments, row.assessment) ? assessments[row.assessment] : null;
        const control = [['до', row.before_ms], ['после', row.after_ms]]
            .filter(([, ms]) => metric(ms) !== null).map(([label, ms]) => label + ' ' + number(ms) + ' мс');
        return E('div', { 'class':'stk-report-entry' }, [
            E('strong', {}, [timestamp(row.at, true) + ' · ' + route]),
            E('div', {}, [surveyDecisions[row.reason] || 'Причина неизвестна']),
            ...(outcome ? [E('div', {}, [outcome])] : []),
            ...(control.length ? [E('small', {}, ['Контроль HTTPS · ' + control.join(' · ')])] : [])
        ]);
    });
    return E('details', {}, [E('summary', {}, 'Решения за 7 дней'),
        ...(entries.length ? entries : [E('p', {}, 'За 7 дней решений пока нет.')])]);
}
function selectionDetails(state, name, history) {
    const active = state.nodes?.find(n => n.selected), policy = state.policy;
    const hour = String(policy?.auto_select_hour ?? 'anytime').padStart(2, '0');
    const schedule = !state.enabled || !policy?.best_latency_enabled ? null : state.hold ?
        'Плановые переключения приостановлены до ' + timestamp(state.hold.until) + '.' :
        /^([01]?\d|2[0-3])$/.test(hour) ? 'Плановый выбор в ' + hour + ':00–' + hour +
            ':59 по времени роутера. Ручная проверка только рекомендует сервер.' : null;
    const control = state.control;
    return [
        ...(active ? [
            E('strong', {}, [name(active.id)]),
            E('div', {}, [selectionText(state) || 'Причина выбора не подтверждена.']),
            ...(control?.at ? [E('div', {}, ['Контроль HTTPS · ' + timestamp(control.at) +
                (control.ok === false ? ' · нет ответа' : control.ok !== true ? ' · нет данных' :
                    metric(control.delay) !== null ? ' · ' + number(control.delay) + ' мс' : ' · есть ответ')])] : []),
            history
        ] : []),
        ...(schedule ? [E('p', {}, [schedule])] : []),
        ...(Array.isArray(state.decisions) ? [decisionHistory(state.decisions, name)] : [])
    ];
}
function showComparison(state, byId, manual, history, repeat) {
    const intro = manual ? [] : selectionDetails(state, byId, history);
    if (!manual && !state.survey) {
        showReport('Почему выбран этот сервер?', intro, 'stk-survey-report');
        return;
    }
    const result = manual ? state.recommendation : state.survey;
    const winner = manual ? result.id : result.winner_id;
    const speed = !manual || metric(result.mbps) > 0;
    const skipped = manual ? skippedReasons(result.skipped) : '';
    const penalties = manual ? [] : [
        ['на старте', result.active_penalty_percent],
        ['у лидера', winner && winner !== result.active_id ? result.winner_penalty_percent : null]
    ].filter(([, value]) => metric(value) !== null && value <= 50)
        .map(([label, value]) => label + ' +' + number(value) + ' %');
    let hasShortSample = false;
    const entry = (label, id, sample) => {
        const estimated = estimate(sample, speed);
        let value = estimated === null ? 'Нет результата' : number(estimated) + ' мс';
        if (speed && estimated !== null) {
            const short = sample.short_sample === true;
            if (short) hasShortSample = true;
            value += ' (' + number(sample.delay) + ' мс · ' + (short ? '≈ ' : '') + number(sample.mbps) + ' Мбит/с)';
        }
        return E('div', { 'class':'stk-report-entry' }, [
            E('strong', {}, [label + ' · ' + byId(id)]),
            E('div', {}, [value]),
            ...(manual && id === winner ? [E('small', {}, ['Замеров задержки ' + result.samples +
                (speed && count(result.speed_samples) !== null ? ' · Замеров скорости ' + result.speed_samples : '')])] : [])
        ]);
    };
    const pair = (title, first, next) => E('section', {}, [
        E('strong', {}, [title]),
        entry('На старте', result.active_id, first),
        ...(winner && winner !== result.active_id ? [entry('Лидер', winner, next)] : [])
    ]);
    const summary = manual ? [
        E('strong', {}, [result.compared === 1 ? 'Только один сервер прошёл отбор' :
            speed ? 'Лучшее расчётное время загрузки 1 МиБ' : 'Наименьшая задержка HTTPS']),
        E('div', {}, ['Сравнили ' + result.compared + ' из ' + result.total]),
        ...(skipped ? [E('div', {}, [skipped])] : []),
        ...(result.service ? [E('div', {}, ['Учтены только успешные проверки сервиса «' + (state.service_name || 'Telegram Web') + '».'])] : []),
        E('section', {}, [
            entry(winner === result.active_id ? 'Активный лидер' : 'Рекомендуем', winner, result),
            ...(result.runner_up ? [entry(result.runner_up_id === result.active_id ? 'Второе место (активный)' : 'Второе место',
                result.runner_up_id, result.runner_up)] : []),
            ...(result.active_id && ![winner, result.runner_up_id].includes(result.active_id)
                ? [entry('Активный', result.active_id, result.active)] : [])
        ]),
        ...(!result.active && result.active_id ? [E('p', {}, 'Активный сервер исключён из сравнения или у него нет всех нужных результатов.')] : []),
        ...(repeat ? [repeat] : [])
    ] : [
        ...(result.stale ? [E('p', {}, 'Архивный отчёт. Изменились настройки, список серверов или срок действия замеров истёк.')] : []),
        E('strong', {}, [surveyDecisions[result.reason] || 'Нет данных о решении']),
        E('div', {}, ['Проверено ' + result.done + ' из ' + result.total + ' · Успешно ' + result.compared +
            (count(result.quarantined) !== null ? ' · В карантине ' + result.quarantined : '')]),
        ...(count(result.bypassed) ? [E('div', {}, ['Пропущено до перепроверки — ' + result.bypassed +
            '. Серверы выше в рейтинге не прошли пороги переключения.'])] : []),
        ...(penalties.length ? [E('div', {}, ['Поправка за ошибки · ' + penalties.join(' · ')])] : []),
        ...(result.winner_id || result.active ? [pair(penalties.length ? 'Оценка без поправки' : 'Оценка для отбора',
            result.active, result.winner)] : []),
        ...(result.winner_id && result.winner_id !== result.active_id && result.raw_active
            ? [pair('В этом проходе', result.raw_active, result.raw_winner)] : []),
        ...(result.confirm_active || result.confirm_winner
            ? [pair('Перепроверка', result.confirm_active, result.confirm_winner)] : []),
        E('p', {}, ['Для переключения время должно сократиться минимум на ' + number(result.improvement_ms) +
            ' мс и на ' + number(result.improvement_percent) + ' %. Перепроверка должна подтвердить оба условия.'])
    ];
    showReport(manual ? 'Сравнение результатов' : 'Почему выбран этот сервер?', [
        ...intro,
        ...(manual ? [E('div', {}, [timestamp(result.at)])] :
            [E('section', {}, [E('strong', {}, 'Итоги автовыбора'), E('div', {}, [timestamp(result.at)])])]),
        ...summary,
        ...(hasShortSample ? [E('p', {}, '≈ Короткий замер. Передача данных заняла меньше 0,5 с, поэтому оценка скорости предварительная.')] : []),
        E('p', {}, [(speed ? 'Время для 1 МиБ включает задержку HTTPS и время передачи данных. ' : '') +
            'Для отбора учитываем до пяти последних сопоставимых замеров, чтобы один удачный результат не решал исход.'])
    ], manual ? 'stk-recommend-report' : 'stk-survey-report');
}

return view.extend({
    inspect: async function(journal) {
        try {
            const result = await (journal ? readJournal() : readResources());
            if (!result?.ok) throw new Error();
            if (journal) {
                this.previewedVersion = result.preview_version;
                showJournal(this, result);
            }
            else showResources(this.state, result);
        } catch (_) { this.notify('Не удалось получить данные с роутера.'); }
    },
    changeDiagnostics: async function(id, hours) {
        if (!this.canWrite || this.localBusy || this.running || this.state.busy) return;
        this.localBusy = true;
        this.statusRevision++;
        this.redraw();
        try {
            const response = id ? await holdServer(id, hours) : await resetTests(true);
            if (!response?.ok) return this.notify(diagnosticError(response?.error) || 'Роутер отклонил запрос.');
            if (!id) {
                this.batchToken = null;
                this.progress = null;
                this.siteResults = {};
                this.via.clear();
                this.failures = {};
                this.retryGroups = [];
                this.notify('Результаты замеров очищены.', 'info');
            }
            await this.refresh();
        } catch (_) { this.notify('Не удалось подтвердить результат. Обновите страницу.'); }
        finally { this.localBusy = false; this.redraw(); }
    },
    chooseHold: function(active) {
        ui.showModal('Пауза плановых переключений', [
            E('p', {}, ['Для сервера «' + this.serverName(active) + '» аварийное переключение сохранится. Смена сервера или перезагрузка завершит паузу.']),
            E('div', { style: 'display:flex;flex-wrap:wrap;gap:8px' }, [
                ...[1,3,12].map(h => button('На ' + h + ' ч', () => { ui.hideModal(); return this.changeDiagnostics(active.id, h); })),
                button('Отмена', () => ui.hideModal())
            ])
        ]);
    },
    confirmReset: function() {
        ui.showModal('Очистить результаты замеров?', [
            E('p', {}, 'Очистятся результаты задержки, скорости, доступности сервиса и диагностики канала для всех пользователей. Автовыбор забудет неподтверждённое преимущество сервера. Сохранятся настройки, история доступности, счётчики трафика и паузы между загрузками.'),
            E('div', { 'class': 'right' }, [button('Отмена', () => ui.hideModal()),
                button('Очистить результаты', () => { ui.hideModal(); return this.changeDiagnostics(); })])
        ]);
    },
    load: function() { return status(''); },
    focusKey: function() {
        if (this.serverDialog.open) return null;
        const el = this.container.ownerDocument?.activeElement;
        if (!el?.matches?.('button,input,summary,select') || !this.container.contains(el)) return null;
        return { server: el.closest('[data-server]')?.dataset.server, tag: el.tagName, id: el.id,
            name: el.getAttribute('aria-label') || (el.closest('label') || el).textContent };
    },
    restoreFocus: function(key) {
        if (!key) return;
        const root = key.server ? Array.from(this.container.querySelectorAll('[data-server]'))
            .find(el => el.dataset.server === key.server) : this.container;
        const target = root && Array.from(root.querySelectorAll(key.tag)).find(el => key.id ? el.id === key.id :
            (el.getAttribute('aria-label') || (el.closest('label') || el).textContent) === key.name);
        target?.focus({ preventScroll: true });
    },
    redraw: function(s, background = false) {
        // A completed apply or batch can replace this.state before the redraw.
        // Compare with the profile generation that produced the site results.
        const fromStatus = !!s;
        s ??= this.state;
        if (s) {
            const route = s.selected_id ?? s.nodes?.find(n => n.selected)?.id;
            if (route !== this.siteRoute || this.siteApply !== s.last_apply) {
                this.siteResults = {};
                this.week = null;
                this.weekRequest = (this.weekRequest || 0) + 1;
            }
            this.siteRoute = route;
            if (this.siteApply !== s.last_apply) this.via.clear();
            this.siteApply = s.last_apply;
            for (const [id, check] of this.via) {
                if (!s.nodes?.some(n => n.id === id)) this.via.delete(id);
                else if (Date.now() - check.received >= 300000) this.via.set(id, { site:check.site });
            }
            for (const [site, result] of Object.entries(this.siteResults))
                if (Date.now() - result.received >= 300000) delete this.siteResults[site];
            this.state = s;
        }
        if (!this.container) return;
        const now = Date.now() / 1000;
        const signature = JSON.stringify([this.state, Math.floor(now / 60), Object.keys(this.siteResults), [...this.via]]);
        if (background && fromStatus && !this.redrawPending && signature === this.renderedStatus) return;

        const doc = this.container.ownerDocument, active = doc?.activeElement;
        // Replacing a focused select closes its native picker, including on mobile.
        if (background && active?.tagName === 'SELECT' && !this.serverDialog.open && this.container.contains(active)) {
            // Keep actions outside the focused picker in sync with the current status.
            dom.content(this.summaryPanel, this.summaryContent(this.state));
            if (this.canWrite) dom.content(this.sitesPanel, this.siteContent(this.state));
            dom.content(this.recommendationPanel, this.recommendationContent(this.state));
            this.redrawPending = true;
            return;
        }
        const key = this.focusKey();
        const viewport = doc?.defaultView, left = viewport?.scrollX, top = viewport?.scrollY;
        dom.content(this.dashboard, this.content(this.state));
        this.updateServer();
        if (viewport && (viewport.scrollX !== left || viewport.scrollY !== top)) viewport.scrollTo({ left, top, behavior: 'instant' });
        if (active?.id === 'stk-search') {
            const input = this.container.querySelector('#stk-search');
            input?.focus({ preventScroll: true });
            input?.setSelectionRange(active.selectionStart, active.selectionEnd);
        } else this.restoreFocus(key);
        // A completed batch can still hold the router lock for one more poll.
        if (this.testFocus && !this.running && !this.state.busy) {
            if (!key && doc.activeElement === doc.body) this.restoreFocus(this.testFocus);
            this.testFocus = null;
        }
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
        if (!nodes.some(node => node.id === this.statisticsId)) {
            this.statisticsId = nodes.find(node => node.selected)?.id || nodes[0]?.id || '';
            this.statisticsRequest = (this.statisticsRequest || 0) + 1;
            this.statisticsData = null;
            this.statisticsLoading = this.statisticsError = false;
            if (this.openDetails.statistics && this.statisticsId) {
                this.statisticsLoading = true;
                Promise.resolve().then(() => this.loadStatistics());
            }
        }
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
            else if (this.chartCache?.data === data && this.chartCache.end === end && this.chartCache.period === period)
                body = this.chartCache.body;
            else {
                const delay = (row, kind) => row.successes > 0 && metric(row.delay_sum) !== null && metric(row.delay_min) !== null &&
                    metric(row.delay_max) !== null && row.delay_min <= row.delay_max ?
                    (kind === 'avg' ? row.delay_sum / (count(row.delay_count) === null ? row.successes : row.delay_count || 1) : row['delay_' + kind]) : null;
                body = [
                    E('p', {}, 'Успешных проб: ' + number(totals.successes) + ' из ' + number(totals.attempts) +
                        (totals.attempts ? ' (' + number(totals.successes / totals.attempts * 100) + ' %)' : '') +
                        '.' + (totals.failures ? ' Подтверждённых отказов: ' + number(totals.failures) + '.' : '') +
                        (totals.switches ? ' Переключений: ' + number(totals.switches) + '.' : '')),
                    E('p', {}, 'Часов с пробами: ' + sampled.length + ' из ' + periods[period] + '.' +
                        (sampled.length < periods[period] || data?.sampling_lost || data?.truncated ? ' История неполная.' : '')),
                    historyChart('Доступность по HTTPS-пробам, %', rows, [{ label: 'Успешные пробы, %', color: '#198754', value: row => row.attempts ? row.successes / row.attempts * 100 : null }], start, end, 100),
                    historyChart('Задержка успешных HTTPS-проб, мс', rows, [
                        { label: 'Средняя', color: '#287ac1', value: row => delay(row, 'avg') },
                        { label: 'Минимум', color: '#198754', value: row => delay(row, 'min') },
                        { label: 'Максимум', color: '#b56a00', value: row => delay(row, 'max') }], start, end),
                    ...(totals.failures || totals.switches ? [historyChart('Отказы и переключения', rows, [
                        { label: 'Подтверждённые отказы', color: '#c43b3b', value: row => row.attempts || row.switches || row.failures ? row.failures : null },
                        { label: 'Переключения', color: '#8051b0', value: row => row.attempts || row.switches || row.failures ? row.switches : null }], start, end)] : [])
                ];
                this.chartCache = { data, end, period, body };
            }
        }
        return E('details', { open: this.openDetails.statistics ? true : null, toggle: event => {
            const changed = this.openDetails.statistics !== event.target.open;
            this.openDetails.statistics = event.target.open;
            if (changed && event.target.open) return this.loadStatistics();
        } }, [E('summary', {}, 'Статистика HTTPS'), controls].concat(body));
    },
    checkSites: async function(only) {
        if (!this.canWrite || this.localBusy || this.running || this.state.busy) return;
        const sites = only ? [only] : Object.keys(siteNames);
        const focus = this.focusKey(), root = this.container;
        let current;
        this.localBusy = true;
        this.statusRevision++;
        for (const id of sites) delete this.siteResults[id];
        try {
            // Each probe takes the router's job lock. Release it between sites.
            for (const [i, id] of sites.entries()) {
                if (root.isConnected === false || this.container !== root) break;
                this.siteJob = { id, index:i + 1, total:sites.length };
                if (i === 0) this.redraw();
                else dom.content(this.sitesPanel, this.siteContent(this.state));
                let reply;
                try { reply = await siteCheck(id); } catch (_) { /* Continue with the remaining sites. */ }
                if (this.container !== root) break;
                const valid = reply?.ok && reply.site === id;
                this.siteResults[id] = { ...(valid ? reply : { error:reply?.error || 'request_failed' }), received:Date.now() };
            }
            // A different tab or an automatic switch can change the route between probes.
            if (root.isConnected !== false && this.container === root) {
                try { current = await status(''); } catch (_) { /* No confirmed route. */ }
                if (!Array.isArray(current?.nodes)) {
                    current = null;
                    this.siteResults = {};
                    this.notify('Не удалось проверить активный сервер. Повторите проверку сайтов.');
                }
            }
        } finally {
            this.siteJob = null;
            this.localBusy = false;
            this.redraw(current);
            const doc = root.ownerDocument;
            if (focus && doc?.activeElement === doc?.body) this.restoreFocus(focus);
        }
    },
    siteContent: function(s) {
        const job = this.siteJob, disabled = this.localBusy || this.running || s.busy;
        const tiles = Object.entries(siteNames).map(([id, name]) => {
            const [tone, label] = job?.id === id ? ['pending','Проверяем'] : siteStatus(this.siteResults[id]);
            return E('button', { type:'button', 'data-site':id, id:'stk-site-' + id,
                'class':'stk-site' + (tone ? ' stk-site-' + tone : ''), disabled:disabled || null,
                title:'Проверить ' + name + ' с роутера', 'aria-label':'Проверить ' + name,
                'aria-describedby':label ? 'stk-reply-' + id : null, click:() => this.checkSites(id) }, [
                siteIcon(id), E('span', {}, [name, ...(label ? [E('small', { id:'stk-reply-' + id }, [label])] : [])])
            ]);
        });
        const progress = job?.total > 1 ? job.index + ' из ' + job.total : 'Проверить все';
        tiles.push(E('button', { type:'button', id:'stk-site-all', 'class':'stk-site stk-site-all',
            disabled:disabled || null, click:() => this.checkSites() }, [
            siteIcon('all'), E('span', { 'aria-live':'polite' }, [progress])
        ]));
        return [
            E('div', { 'class':'stk-site-grid' }, tiles),
            ...(!job && Object.keys(this.siteResults).length ? [
                reportLink('stk-site-report', 'Подробности проверки сайтов', () => showSiteResults(this.siteResults))
            ] : [])
        ];
    },
    serverName: function(node) { return this.marks?.get(node.id)?.alias || node.name; },
    serverLabeler: function(nodes) {
        // Keep duplicate labels tied to accepted MAIN positions even in filtered views.
        const counts = new Map(), positions = new Map();
        for (const [index, node] of nodes.entries()) {
            positions.set(node.id, index + 1);
            const name = this.serverName(node);
            counts.set(name, (counts.get(name) ?? 0) + 1);
        }
        return node => {
            const name = this.serverName(node);
            return counts.get(name) > 1 ? '№' + positions.get(node.id) + ' ' + name : name;
        };
    },
    syncMarks: function() {
        if (!this.localMarksOnly) this.marks = loadMarks() ?? this.marks;
    },
    setMark: function(node, key, value) {
        // A storage event can still be queued when the user clicks in another tab.
        this.syncMarks();
        const mark = { ...this.marks.get(node.id), [key]: value };
        this.marks.delete(node.id);
        if (mark.favorite || mark.exclude || mark.alias) this.marks.set(node.id, mark);
        if (this.marks.size > 512) {
            const present = new Set((this.state.nodes || []).map(n => n.id));
            for (const id of this.marks.keys()) if (!present.has(id)) { this.marks.delete(id); break; }
        }
        try {
            if (!this.localMarksOnly) localStorage.setItem(marksKey, JSON.stringify(Object.fromEntries(this.marks)));
        } catch (_) {
            this.localMarksOnly = true;
            this.notify('Браузер не разрешил сохранить отметки. Они действуют до перезагрузки страницы.');
        }
        this.redraw();
    },
    matchesFilter: function(node) {
        const f = this.filters;
        return (!f.query || (node.name + ' ' + this.serverName(node)).toLowerCase().includes(f.query.trim().toLowerCase())) &&
            (!f.hideQuarantine || node.selected || !quarantined(node)) &&
            (!f.favorite || this.marks.get(node.id)?.favorite) &&
            (!f.country || (countryCode(node) || 'unknown') === f.country) &&
            (!f.group || String(sourceGroup(node) ?? 'unknown') === f.group) &&
            (!f.availability || availability(node) === f.availability);
    },
    measurementServers: function(nodes, scope) {
        if (!sourceFilterValid(nodes, this.filters)) return [];
        if (scope.startsWith('source-') && !sameMembers(nodes, scope, this.scopeMembers)) return [];
        if (scope === 'chosen')
            return nodes.filter(n => this.picks.has(n.id) && !this.marks.get(n.id)?.exclude);
        return scopeServers(nodes, scope).filter(n => this.matchesFilter(n) &&
            (scope === 'active' || !this.marks.get(n.id)?.exclude));
    },
    pickBest: function() {
        this.syncMarks();
        if (this.scope === 'unavailable' || !sourceFilterValid(this.state.nodes, this.filters)) return this.redraw();
        const scope = this.scope.startsWith('source-') ? this.scope : 'all';
        const best = this.measurementServers(this.state.nodes, scope)
            .filter(n => availability(n) === 'ok' && n.test.latency_method === 'isolated')
            .sort((a, b) => a.test.latency - b.test.latency).slice(0, 3);
        if (best.length < 3)
            this.notify('Недостаточно свежих замеров HTTPS GET. Сначала проверьте задержку серверов.');
        if (!best.length) return;
        this.picks = new Set(best.map(n => n.id));
        this.scope = 'chosen';
        this.scopeMembers = null;
        this.tests = { speed: true };
        this.redraw();
    },
    retryFailed: function(groups) {
        const speedIds = groups.find(g => g.kind === 'speed')?.ids || [];
        const speedCount = speedIds.length;
        const cap = count(this.state.speed_bytes);
        if (speedCount && (!cap || this.redrawPending)) {
            this.redraw();
            return this.notify('Проверьте лимит трафика и повторите попытку.');
        }
        const wait = Math.max(0, ...(this.state.nodes || []).filter(n => speedIds.includes(n.id))
            .map(n => (count(n.test?.speed_next_at) || 0) - Math.floor(Date.now() / 1000)));
        ui.showModal('Повторить неудачные замеры?', [
            ...(wait > 0 && wait <= 60 ? [E('p', {}, ['Чтобы повторить все неудачные замеры скорости, подождите ' + wait + ' с.'])] : []),
            ...groups.map(g => E('p', {}, [(g.kind === 'service' ? this.state.service_name || labels.service : labels[g.kind]) +
                ' · серверов ' + g.ids.length])),
            ...(speedCount ? [E('p', {}, ['На замер скорости уйдёт до ' + budgetMiB(speedCount * cap) + ' без учёта служебного трафика.'])] : []),
            E('div', { 'class': 'right' }, [button('Отмена', ui.hideModal), button('Повторить замеры', async () => {
                ui.hideModal();
                if (this.running || this.localBusy || this.state.busy || !this.canWrite || capabilityBlocked(this.state, 'measurement')) return;
                const again = [];
                let next = 0;
                while (next < groups.length) {
                    const group = groups[next];
                    if (group.kind === 'speed' && count(this.state.speed_bytes) > cap) {
                        this.notify('Лимит трафика увеличился. Подтвердите повтор заново.');
                        break;
                    }
                    const receipt = await this.runTests(group.ids, [group.kind], 'retry');
                    if (!receipt || (receipt.state === 'failed' && !receipt.done && !receipt.failed && !receipt.successful)) break;
                    next++;
                    again.push(...failedGroups(group.ids, [group.kind], receipt, true));
                    if (this.stopping || receipt.state !== 'finished') break;
                }
                this.retryGroups = again.concat(groups.slice(next));
                this.redraw();
            })])
        ]);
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
        const { auto_speed_enabled: speed, auto_speed_full: full, auto_select_hour: hour,
            stability_enabled: stability, quarantine_enabled: quarantine, verify_switch_enabled: verify } = this.state.policy || {};
        const window = /^(?:[0-9]|1[0-9]|2[0-3])$/.test(hour) ? String(hour).padStart(2, '0') : null;
        let schedule = window ? 'По времени роутера ' + window + ':00–' + window + ':59.' : 'Плановый выбор разрешён в любое время.';
        let criteria;
        if (speed && full) {
            if (window) schedule += ' Все замеры и переключение проходят в пределах этого часа.';
            criteria = 'Раз в сутки роутер проверяет все разрешённые серверы по задержке и скорости. Затем повторяет замер для победителя и активного сервера. До 4 МиБ за одно скачивание.';
        } else {
            if (window) schedule += ' Одна попытка планового переключения за сутки.';
            if (window && speed) schedule += ' За час можно запустить до двух пар замеров скорости.';
            criteria = 'Роутер проверяет разрешённые серверы небольшими группами. ' + (speed
                ? 'Кандидат должен дважды обойти активный сервер по расчётному времени загрузки 1 МиБ. Расход до 8 МиБ раз в 30 минут.'
                : 'После проверки доступности можно перейти на сервер с заметно меньшей задержкой. Учёт скорости включается в настройках.');
        }
        ui.showModal('Автоматический выбор сервера', [
            E('p', {}, schedule),
            E('p', {}, criteria),
            ...(stability ? [E('p', {}, 'Роутер учитывает стабильность, если за 7 дней накопилось не менее 20 проб HTTPS хотя бы в 3 разных часах. ' +
                'Ошибки увеличивают расчётное время максимум на 50 %. При достаточной истории за сутки и неделю учитываем оба периода поровну. Пороги и перепроверка сохраняются.')] : []),
            ...(quarantine ? [E('p', {}, 'После 3 неудачных контрольных проб HTTPS подряд за 6 ч профиль попадает в карантин на 6 ч. ' +
                'При повторах срок растёт до 12 и 24 ч. Плановый выбор пропускает такие серверы. Ручной выбор, мониторинг и аварийное восстановление доступны.')] : []),
            ...(stability || quarantine || this.state.policy?.fast_recovery ? [E('p', {},
                'После подтверждённого обрыва роутер минимум час не возвращается на этот сервер автоматически. При аварии он доступен, если другие резервы не помогли.')] : []),
            E('p', {}, 'Через 15 минут после плановой смены сервера роутер оценивает связь по контрольным пробам HTTPS. ' +
                (verify ? 'В окне автовыбора возможен один возврат после перепроверки обоих серверов.' : 'Автовозврат выключен.')),
            E('p', {}, 'При переключении могут измениться внешний IP и страна. Восстановление связи, возврат, переключение при высокой задержке и обновление подписки настраиваются отдельно.'),
            E('strong', {}, 'Рекомендация после полной проверки'),
            E('p', {}, 'Выберите «Все серверы» и «Задержка». Если добавить скорость, сравним расчётное время загрузки 1 МиБ. При проверке сервиса учитываются только успешные ответы.'),
            E('p', {}, 'Для оценки стабильности берём верхний квартиль задержки и нижний квартиль скорости по 1–5 свежим замерам. Кнопка «Переключиться» меняет сервер сразу. Расписание автовыбора сохраняется.'),
            E('div', { 'class': 'stk-buttons right' }, [button('Закрыть', ui.hideModal)])
        ]);
    },
    waitSubscription: async function(kind, token) {
        const fetch = kind === 'fetch';
        // Fetch may wait 90 seconds for the lock before the 300-second watchdog starts.
        const deadline = Date.now() + (fetch ? 405000 : 315000);
        let idle = false;
        while (Date.now() < deadline) {
            if (this.container?.isConnected === false) return;
            let current;
            try { current = await status(token || ''); } catch (_) { /* Retry after a transient RPC failure. */ }
            if (this.container?.isConnected === false) return;
            const receipt = fetch ? current?.fetch_result : current?.apply_result;
            // Another worker can release the lock while our fetch is still queued.
            if (token && receipt?.token === token && typeof receipt.ok === 'boolean') {
                this.state = current;
                if (fetch) {
                    if (receipt.ok) return current;
                    return this.notify(Object.hasOwn(subscriptionErrors, receipt.error)
                        ? subscriptionErrors[receipt.error] : 'Не удалось проверить подписку. Повторите проверку.');
                }
                if (receipt.ok) this.notify('Изменения применены.', 'info');
                else this.notify(applyFailure(receipt.error));
                return;
            }
            // Legacy fetch without a token reads subscription state before checking the lock.
            // If it just went idle, read once more after the worker has exited.
            if (!token && current?.busy === false && Array.isArray(current.nodes)) {
                if (idle) {
                    this.state = current;
                    return current;
                }
                idle = true;
                continue;
            }
            idle = false;
            if (typeof current?.busy !== 'boolean') current = null;
            this.subscriptionJob = current?.subscription_progress || { stage: !current ? 'retry' : fetch && token ? 'queued' : 'waiting' };
            dom.content(this.subscriptionLabel, subscriptionInfo(this.subscriptionJob));
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
        this.notify(!fetch ? 'Не удалось подтвердить результат применения. Проверьте состояние серверов.'
            : 'Не удалось подтвердить результат проверки подписки. Обновите страницу.');
    },
    operation: async function(kind, arg) {
        if (this.running || this.localBusy || this.state.busy || !this.canWrite || capabilityBlocked(this.state, operationCapability(kind))) return;
        this.statusRevision++;
        if (kind === 'apply_prepared' || kind === 'fetch') this.subscriptionJob = { stage: 'waiting' };
        this.localBusy = true; this.redraw();
        try {
            if (kind === 'apply_prepared') {
                const token = jobToken(), queued = await actions.apply_prepared(arg, token);
                if (!queued.ok) return this.notify(applyFailure(queued.error));
                return await this.waitSubscription(kind, token);
            }
            const token = kind === 'fetch' ? jobToken() : null;
            const result = await actions[kind](token || arg);
            if (result.ok !== true) {
                this.notify(compatibilityReasons[result.error] || result.error || 'Операция отклонена');
                return;
            }
            if (token && result.token != null) {
                if (result.token !== token) return this.notify('Не удалось подтвердить запуск проверки подписки.');
                return await this.waitSubscription(kind, token);
            }
            // Older versions acknowledge the queue without echoing a token.
            await new Promise(resolve => setTimeout(resolve, 1000));
            if (kind === 'fetch') return await this.waitSubscription(kind);
            let s = await this.refresh();
            while (s.busy) { await new Promise(resolve => setTimeout(resolve, 1000)); s = await this.refresh(); }
            return s;
        } catch (_) { this.notify('Не удалось выполнить операцию'); }
        finally {
            this.subscriptionJob = null;
            this.localBusy = false;
            this.redraw(undefined, true);
        }
    },
    confirmApply: async function() {
        if (this.running || this.localBusy || this.state.busy || !this.canWrite || capabilityBlocked(this.state, 'apply')) return;
        let s = this.state;
        const previous = this.previewedVersion || s.pending_version;
        if (!s.pending_confirmable) {
            s = await this.operation('fetch');
            if (!s) return;
            if (s.fetch_error) return this.notify(Object.hasOwn(subscriptionErrors, s.fetch_error)
                ? subscriptionErrors[s.fetch_error] : 'Не удалось скачать подписку. Повторите проверку.');
            if (s.fetch_stage_error) return this.notify('Не удалось подготовить изменения. ' + compatibilityReason(s.fetch_stage_error));
            if (!s.pending) return this.notify('В подписке нет изменений для применения.', 'info');
        }
        const version = s.pending_version;
        if (s.pending_confirmable !== true || !s.pending || !/^[0-9a-f]{64}$/.test(version || '') ||
            !Number.isSafeInteger(s.pending_count) || s.pending_count < 1 || !s.pending_verified_at)
            return this.notify('Нет свежей версии для подтверждения. Проверьте подписку ещё раз.');
        let history;
        try { history = await readJournal(); }
        catch (_) { return this.notify('Не удалось получить состав подписки. Повторите проверку.'); }
        if (!history?.ok) return this.notify('Не удалось получить состав подписки. Повторите проверку.');
        if (history.preview_version !== version || this.state.pending_version !== version)
            return this.notify('Версия подписки изменилась. Откройте подтверждение заново.');
        const holdWarning = history.preview?.held_removed
            ? 'Активный сервер будет удалён из подписки. Плановые переключения возобновятся.'
            : history.hold || s.hold ? 'Если обновление сменит активный сервер, пауза завершится.' : null;
        this.previewedVersion = version;
        ui.showModal('Применить подписку?', [
            ...(previous && previous !== version ? [E('strong', {}, 'Версия подписки изменилась. Проверьте новый состав.')] : []),
            detailFields([['Серверов', s.pending_count], ['Проверено', timestamp(s.pending_verified_at)]]),
            E('div', { style: 'max-height:30vh;overflow:auto;overflow-wrap:anywhere' }, describeChanges(history.preview || {})),
            ...(holdWarning ? [E('p', {}, [E('strong', {}, [holdWarning])])] : []),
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
        if (this.redrawPending && kinds.includes('speed')) {
            this.redraw();
            return this.notify('Параметры проверки обновились. Проверьте объём трафика и запустите снова.');
        }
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
        if (test.latency_stale && (test.latency_at || test.latency != null))
            return test.latency_expired && metric(test.latency) !== null ? number(test.latency) + ' мс (устарела)' : 'Устарела';
        if (test.latency != null) return latencyBadge(test.latency);
        return test.latency_error ? measurementFailure(test.latency_error, test.latency_http_status) : '—';
    },
    checkVia: async function(id, site, applied) {
        if (this.inspector?.id !== id || !this.canWrite || this.localBusy || this.running || this.state.busy || capabilityBlocked(this.state, 'measurement') ||
            !Object.hasOwn(siteNames, site) || this.state.last_apply !== applied || !this.state.nodes?.some(n => n.id === id)) return;
        const root = this.container, panel = this.inspector;
        panel.focus = panel.check;
        panel.siteProblem = '';
        this.localBusy = true;
        this.statusRevision++;
        this.via.set(id, { site, message:'Проверяем…' });
        this.redraw();
        let current, reply;
        try {
            try { reply = await siteVia(id, site); } catch (_) { /* Show a generic failure. */ }
            if (this.container !== root || root.isConnected === false) return;
            try { current = await status(''); } catch (_) { /* Cannot verify the profile. */ }
            if (current?.last_apply === applied && current?.nodes?.some(n => n.id === id))
                this.via.set(id, { site, message:viaStatus(reply, site), received:Date.now() });
            else {
                this.via.delete(id);
                const problem = 'Не удалось подтвердить профиль сервера. Повторите проверку.';
                if (this.inspector === panel) panel.siteProblem = problem;
                else this.notify(problem);
                if (!Array.isArray(current?.nodes)) current = null;
            }
        } finally {
            this.localBusy = false;
            if (this.container === root && root.isConnected !== false) this.redraw(current);
        }
    },
    openServer: function(id) {
        const dialog = this.serverDialog;
        if (dialog.open && this.inspector?.id === id) return dialog;
        const title = E('h3', { id:'stk-server-name' });
        const context = E('div', { 'class':'stk-server-context' });
        const panel = this.inspector = { id, title, context, readings:{}, notice:E('div', { role:'status' }) };
        panel.close = E('button', { type:'button', 'class':'stk-icon-action', 'aria-label':'Закрыть',
            autofocus:true, click:() => panel.editing ? this.toggleAlias(panel, false) : dialog.close() }, [serverIcon('close')]);
        const measures = Object.keys(labels).map(kind => {
            const value = E('div', { 'class':'stk-reading-value' });
            const run = E('button', { type:'button', 'class':'stk-icon-action', 'data-measure':kind,
                click:() => this.repeatReading(panel, kind) }, [siteIcon('refresh')]);
            panel.readings[kind] = { value, run };
            return E('div', { 'class':'stk-reading' }, [
                serverIcon(kind), value, ...(this.canWrite ? [run] : [])
            ]);
        });
        dom.content(dialog, [
            E('div', { 'class':'stk-server-head' }, [
                E('div', { 'class':'stk-name-line' }, [title, ...(this.canWrite ? this.aliasControls(panel) : []), panel.close]),
                context
            ]),
            E('div', { 'class':'stk-server-body' }, [
                E('div', { 'class':'stk-readings' }, measures), panel.notice,
                ...(this.canWrite ? [this.viaControls(panel), this.excludeControl(panel)] : [])
            ])
        ]);
        this.updateServer();
        if (this.inspector === panel) dialog.showModal();
        return dialog;
    },
    closeServer: function() {
        if (this.serverDialog.open) return;
        const id = this.inspector?.id;
        this.inspector = null;
        dom.content(this.serverDialog, []);
        const target = this.container.querySelector?.('[data-server="' + id + '"] .stk-open-server') ||
            this.container.querySelector?.('#stk-search');
        target?.focus({ preventScroll:true });
    },
    repeatReading: async function(panel, kind) {
        if (this.inspector !== panel || panel.readings[kind].run.disabled) return;
        panel.focus = panel.readings[kind].run;
        panel.running = kind;
        panel.feedback = '';
        try {
            const result = await this.startTests([panel.id], [kind]);
            if (result?.state !== 'finished') panel.feedback = this.progress?.message || 'Проверка не завершена';
        } finally {
            panel.running = null;
            if (this.inspector === panel) this.updateServer();
        }
    },
    viaControls: function(panel) {
        const id = panel.id;
        panel.icon = E('span', { 'class':'stk-site-symbol' });
        panel.site = E('select', { 'class':'cbi-input-select', 'aria-label':'Сайт через этот сервер',
            change:event => {
                panel.siteProblem = '';
                this.via.set(id, {site:event.target.value});
                this.updateServer();
            } }, Object.entries(siteNames).map(([key, name]) => E('option', {value:key}, [name])));
        panel.check = button('Проверить сайт', () => this.checkVia(id, panel.site.value, this.state.last_apply));
        panel.reply = E('div', { role:'status' });
        return E('div', { 'class':'stk-via' }, [
            E('div', { 'class':'stk-site-choice' }, [panel.icon, panel.site]), panel.check, panel.reply
        ]);
    },
    aliasControls: function(panel) {
        const save = () => {
            if (panel.save.disabled || !panel.editing || this.inspector !== panel) return;
            const value = panel.alias.value.trim().slice(0, 64);
            this.setMark(panel, 'alias', value === panel.alias.placeholder ? '' : value);
            this.toggleAlias(panel, false);
        };
        panel.edit = E('button', { type:'button', 'class':'stk-icon-action', 'aria-label':'Переименовать сервер',
            title:'Переименовать в этом браузере', click:() => this.toggleAlias(panel, true) }, [serverIcon('pencil')]);
        panel.alias = E('input', { id:'stk-server-alias', type:'text', maxlength:64, 'aria-label':'Своё название',
            hidden:true, keydown:event => {
                if (event.key !== 'Enter' || event.isComposing) return;
                event.preventDefault();
                save();
            } });
        panel.save = E('button', { type:'button', 'class':'stk-icon-action stk-save-name', hidden:true,
            'aria-label':'Сохранить название', title:'Сохранить название', click:save }, [serverIcon('check')]);
        return [panel.edit, panel.alias, panel.save];
    },
    toggleAlias: function(panel, editing) {
        panel.editing = panel.title.hidden = panel.edit.hidden = editing;
        panel.alias.hidden = panel.save.hidden = !editing;
        panel.close.setAttribute('aria-label', editing ? 'Отменить переименование' : 'Закрыть');
        if (editing) {
            const original = panel.alias.placeholder;
            panel.alias.value = this.marks.get(panel.id)?.alias || (original.length <= 64 ? original : '');
            panel.alias.focus?.();
            panel.alias.select?.();
        } else panel.edit.focus?.();
    },
    excludeControl: function(panel) {
        panel.exclude = E('input', { type:'checkbox', 'class':'stk-exclude',
            change:event => this.setMark(panel, 'exclude', event.target.checked) });
        return E('label', { 'class':'stk-skip-group', title:'Только в этом браузере' },
            [panel.exclude, 'Пропускать в групповых замерах']);
    },
    updateServer: function() {
        const panel = this.inspector;
        if (!panel) return;
        const s = this.state, nodes = s.nodes || [], node = nodes.find(n => n.id === panel.id);
        if (!node) {
            this.serverDialog.close();
            return;
        }
        const id = node.id, mark = this.marks.get(id), source = sourceGroup(node);
        const disabled = !!(s.busy || this.running || this.localBusy);
        const unavailable = disabled || !!capabilityBlocked(s, 'measurement');
        const status = [source && 'Подписка ' + source, node.selected ? 'Активный' :
            id === s.preferred_id ? 'Предпочтительный' : null,
            quarantined(node) && 'Карантин до ' + timestamp(node.quarantine_until, true),
            mark?.alias && 'В подписке · ' + node.name];
        dom.content(panel.title, [this.serverLabeler(nodes)(node)]);
        dom.content(panel.context, [status.filter(Boolean).join(' · ')]);
        const test = node.test || {}, failures = this.currentFailures(id, test);
        const names = { ...labels, service:s.service_name || labels.service };
        const actions = { latency:'Измерить задержку', service:'Проверить ' + names.service, speed:'Измерить скорость' };
        const changed = test.latency_stale && test.speed_stale && test.service?.stale &&
            test.latency_at && test.at && test.service.at && !test.latency_expired && !test.speed_expired && !test.service.expired;
        for (const [kind, {value, run}] of Object.entries(panel.readings)) {
            const busy = panel.running === kind;
            dom.content(value, readingFields(kind, names[kind], test, failures[kind]?.error, busy, changed));
            run.disabled = unavailable;
            run.setAttribute('aria-label', actions[kind]);
            run.title = actions[kind] + (kind === 'speed' && count(s.speed_bytes) ? ' · до ' + budgetMiB(s.speed_bytes) : '');
        }
        dom.content(panel.notice, [panel.feedback || (changed ? 'Параметры изменились. Повторите замеры.' : '')]);
        if (!this.canWrite) return;
        const {site, message} = this.via.get(id) || {site:panel.site.value || 'youtube'};
        if (panel.site.value !== site) panel.site.value = site;
        dom.content(panel.icon, [siteIcon(site)]);
        panel.site.disabled = panel.check.disabled = unavailable;
        dom.content(panel.reply, [panel.siteProblem || message || 'Через этот сервер без переключения']);
        panel.alias.placeholder = node.name;
        panel.exclude.checked = !!mark?.exclude;
        panel.edit.disabled = panel.save.disabled = panel.alias.disabled = panel.exclude.disabled = disabled;
        if (panel.focus && !unavailable) {
            const doc = this.container.ownerDocument;
            if (doc && (doc.activeElement === doc.body || doc.activeElement === this.serverDialog))
                panel.focus.focus({ preventScroll:true });
            panel.focus = null;
        }
    },
    currentFailures: function(id, test) {
        const failures = this.failures[id] || {};
        for (const [kind, failure] of Object.entries(failures)) {
            // The one-minute limit is per node ID, even after a profile change.
            if (failure.error === 'speed_cooldown' && test?.speed_stale) continue;
            if (failure.key !== readingKey(kind, test, failure.error)) delete failures[kind];
        }
        return failures;
    },
    confirmDirect: function(active) {
        const cap = count(this.state.speed_bytes);
        if (!cap || !active || this.state.quality_direct_supported !== true || !this.canWrite ||
            this.running || this.localBusy || this.state.busy) return;
        ui.showModal('Прямой канал', [
            E('p', {}, ['Роутер загрузит до 4 МиБ напрямую. Если передача всех 4 МиБ после первого байта займёт меньше 0,5 с, ' +
                'роутер откроет новое соединение и загрузит ещё до 28 МиБ.']),
            E('p', {}, ['Всего до ' + budgetMiB(DIRECT_BUDGET) + ' без учёта служебного трафика. Без прокси, пинга и проверки отдачи.']),
            E('div', { 'class': 'stk-buttons right' }, [
                button('Отмена', ui.hideModal),
                button('Начать замер', () => {
                    ui.hideModal();
                    return this.runTests([active.id], [], 'active', { cap, direct: true });
                })
            ])
        ]);
    },
    confirmQuality: function(active) {
        const cap = count(this.state.speed_bytes);
        if (!cap || !active || !this.canWrite || this.running || this.localBusy || this.state.busy) return;
        const upload = this.state.quality_upload_enabled ? E('input', { type: 'checkbox' }) : null;
        const supported = this.state.quality_long_supported, size = Math.min(cap, 4194304);
        const longSize = Math.min(3 * size, 8388608);
        const description = long => 'Роутер выполнит ' +
            (long ? 'одну загрузку до ' + budgetMiB(longSize) : 'три загрузки по ' + budgetMiB(size)) +
            ' на каждом маршруте, напрямую и через сервер «' + active.name + '». Всего до ' +
            budgetMiB(long ? 2 * longSize : 6 * size) + ' без учёта служебного трафика. Под нагрузкой можно получить до ' +
            (long ? 'одного ответа' : 'трёх ответов') + ' ICMP.';
        const summary = E('p', {}, [description(false)]);
        const extended = supported === true ? E('input', { type: 'checkbox',
            change: event => dom.content(summary, [description(event.target.checked)]) }) : null;
        ui.showModal('Диагностика канала', [
            summary,
            ...(extended ? [E('p', {}, [E('label', {}, [extended, ' Одна длинная загрузка на маршрут'])])] : []),
            ...(upload ? [E('label', {}, [upload, ' Проверить отдачу. Отправить до 2 МиБ тестовых данных по HTTPS POST.'])] : []),
            E('div', { 'class': 'stk-buttons right' }, [
                button('Отмена', ui.hideModal),
                button('Начать диагностику', () => {
                    ui.hideModal();
                    return this.runTests([active.id], [], 'active', { cap, upload: !!upload?.checked, supported, extended: !!extended?.checked });
                })
            ])
        ]);
    },
    qualityPanel: function(s, active, disabled) {
        const data = s.quality, ping = data?.ping;
        const ms = (value, error) => metric(value) !== null ? number(value) + ' мс' : diagnosticError(error);
        const blocked = disabled || !active || !count(s.speed_bytes);
        const buttons = [button('Сравнить каналы', () => this.confirmQuality(active), blocked)];
        if (s.quality_direct_supported === true)
            buttons.push(button('Измерить скорость без прокси', () => this.confirmDirect(active), blocked));
        const children = [
            E('p', {}, 'Сравните загрузку с роутера напрямую и через активный сервер. Запуск только вручную.'),
            E('div', { 'class': 'stk-buttons' }, buttons)
        ];
        if (data) {
            children.push(E('p', {}, [timestamp(data.at) + (data.stale ? ' · Результат устарел. Повторите диагностику.' : '')]));
            if (!data.stale && data.direct_only) children.push(directResult(data.direct || {}));
            else if (!data.stale) {
                children.push(E('div', { 'class': 'stk-grid' }, [
                    channelResult('Напрямую', data.direct || {}, data.extended),
                    channelResult('Через ' + (active?.name || 'активный сервер'), data.proxy || {}, data.extended)
                ]));
                if (ping) children.push(E('p', {}, 'Пинг с роутера напрямую · ICMP'), detailFields([
                    ['Среднее', ms(ping.avg_ms, ping.error)],
                    ['Джиттер', ms(ping.jitter_ms)],
                    ['Потери', metric(ping.loss_pct) !== null ? number(ping.loss_pct) + ' %' : null],
                    ['Во время прямой загрузки', ms(ping.loaded_ms, ping.loaded_error)],
                    ['Ответов под нагрузкой', count(ping.loaded_samples) !== null ? String(ping.loaded_samples) + ' из ' + (data.extended ? 1 : 3) : null]
                ]));
            }
        }
        return this.details('quality', 'Диагностика канала', children);
    },
    progressContent: function() {
        const { quality, skipped, done, total, message } = this.progress;
        const prefix = quality ? 'Диагностика канала. ' :
            (skipped ? 'Обработано ' : 'Проверено ') + done + ' из ' + total + '. ';
        return [
            E('div', { role: 'status', 'aria-live': 'polite' }, [
                prefix + (this.stopping && this.running ? 'Останавливаем проверку…' : message)
            ]),
            ...(this.running ? [E('progress', { value: done, max: total, 'aria-label': 'Прогресс проверки серверов' })] :
                this.finalistResults(this.progress.finalists))
        ];
    },
    finalistControl: function(s) {
        const r = s.recommendation;
        if (!this.canWrite || !r?.runner_up_id || r.runner_up_id === r.id) return null;
        const ids = [r.id, r.runner_up_id], kinds = this.selectedTests();
        if (!ids.every(id => s.nodes?.some(n => n.id === id))) return null;
        const speed = kinds.includes('speed'), cap = count(s.speed_bytes), applied = s.last_apply, at = r.at, service = s.service_name;
        const excluded = ids.some(id => this.marks.get(id)?.exclude);
        const blocked = excluded || !kinds.length || (speed && !cap) || this.running || this.localBusy || s.busy || capabilityBlocked(s, 'measurement');
        const tests = kinds.map(k => k === 'service' ? s.service_name || labels.service : labels[k]).join(' · ');
        const note = excluded ? 'Один из лидеров исключён из групповых замеров.' :
            !kinds.length ? 'Выберите проверки в разделе «Замеры».' :
            speed && !cap ? 'Лимит трафика неизвестен.' : tests + (speed ? ' · до ' + budgetMiB(2 * cap) + ' за оба сервера' : '');
        return E('div', {}, [
            E('small', {}, [note]),
            E('div', {}, [button('Повторить топ-2', () => {
                if (blocked) return;
                ui.hideModal();
                const current = this.state;
                if (current.last_apply !== applied || current.recommendation?.at !== at ||
                    current.recommendation?.id !== ids[0] || current.recommendation?.runner_up_id !== ids[1] ||
                    (speed && current.speed_bytes !== cap) || (kinds.includes('service') && service !== current.service_name) || current.busy)
                    return this.notify('Данные изменились. Откройте сравнение заново.');
                return this.startTests(ids, kinds, 'finalists');
            }, blocked)])
        ]);
    },
    finalistResults: function(job) {
        const s = this.state;
        if (!job || job.applied !== s.last_apply || job.receipt.token !== s.batch?.token) return [];
        const { ids, kinds, receipt } = job, nodes = ids.map(id => s.nodes?.find(n => n.id === id));
        if (nodes.some(n => !n)) return [];
        // Per-node tests can retain an earlier speed during cooldown. Only read this receipt.
        const fields = kinds.slice(), label = this.serverLabeler(s.nodes);
        if (fields.includes('latency') && fields.includes('speed') &&
            ids.every(id => estimate(receipt.pair?.[id], true) !== null && !receipt.errors?.[id]))
            fields.push('estimate');
        const titles = { ...labels, service: job.service || labels.service, estimate:'Расчёт на 1 МиБ' };
        const value = (id, kind) => {
            const error = receipt.errors?.[id]?.[kind], sample = receipt.pair?.[id];
            if (error) return Object.hasOwn(measurementErrors, error) ? measurementErrors[error] : 'Замер не удался';
            if (kind === 'estimate') return number(estimate(sample, true)) + ' мс';
            if (kind === 'latency' && metric(sample?.delay) !== null) return number(sample.delay) + ' мс';
            if (kind === 'speed' && metric(sample?.mbps) > 0) return (sample.short_sample ? '≈ ' : '') + number(sample.mbps) + ' Мбит/с';
            if (kind === 'service' && typeof sample?.service_ok === 'boolean') return sample.service_ok ? 'Доступен' : 'Недоступен';
            return 'Нет результата';
        };
        return [E('table', { 'class':'stk-compare', 'aria-label':'Повтор двух лидеров' }, [
            E('thead', {}, [E('tr', {}, [E('th', {}, 'Повтор топ-2'), ...nodes.map(n => E('th', { scope:'col' }, [label(n)]))])]),
            E('tbody', {}, fields.map(kind => E('tr', {}, [
                E('th', { scope:'row' }, [titles[kind]]), ...ids.map(id => E('td', {}, [value(id, kind)]))
            ])))
        ])];
    },
    runTests: async function(ids, kinds, scope, quality) {
        if (this.running || this.localBusy || !this.canWrite || capabilityBlocked(this.state, 'measurement')) return;
        if (this.sortMode !== 'subscription')
            this.sortSnapshot = new Map((this.state.nodes || []).map(node => [node.id, sortScore(node, this.sortMode)]));
        const shownCap = count(this.state.speed_bytes);
        const individual = !scope && ids.length === 1;
        const applied = this.state.last_apply, serviceName = this.state.service_name;
        const finalists = scope === 'finalists' ? { ids, kinds, applied:this.state.last_apply,
            at:this.state.recommendation.at, service:this.state.service_name } : null;
        this.testFocus = this.focusKey();
        this.running = true; this.stopping = false;
        this.batchToken = null;
        this.latencyIds = new Set(kinds.includes('latency') ? ids : []);
        const label = quality?.direct ? 'Проверяем прямой канал…' : quality ? 'Сравниваем каналы…' : kinds.map(kind => kind === 'service' ? this.state.service_name || labels[kind] : labels[kind]).join(', ');
        this.progress = { done: 0, total: ids.length, quality: !!quality, message: label };
        this.redraw();
        let message = 'Проверка завершена', cancelSent = false;
        try {
            let s = await this.refresh();
            // The previous receipt can be final while its task still holds job.lock.
            for (let attempt = 0; scope === 'retry' && s.busy && !this.stopping && attempt < 4; attempt++) {
                await new Promise(resolve => setTimeout(resolve, 250));
                s = await this.refresh();
            }
            if (capabilityBlocked(s, 'measurement')) throw new Error(compatibilityReason(s.compatibility.capabilities.measurement.reason));
            if (s.busy) throw new Error('Роутер выполняет другое задание');
            if (individual && (s.last_apply !== applied || !s.nodes?.some(node => node.id === ids[0]) ||
                (kinds.includes('service') && s.service_name !== serviceName)))
                throw new Error('Сервер или параметры проверки изменились. Проверьте выбор и повторите замер.');
            if (scope) {
                const nodes = s.nodes || [];
                if (!quality) this.syncMarks();
                let current;
                if (quality) current = scopeServers(nodes, 'active');
                else if (scope === 'retry' || finalists) current = nodes.filter(n => ids.includes(n.id) && !this.marks.get(n.id)?.exclude);
                else current = scope === this.scope ? this.measurementServers(nodes, scope) : [];
                if (current.length !== ids.length || current.some(node => !ids.includes(node.id)))
                    throw new Error('Список серверов изменился. Запустите проверку снова.');
                if (finalists) {
                    if (s.last_apply !== finalists.applied || s.recommendation?.at !== finalists.at ||
                        (kinds.includes('service') && s.service_name !== finalists.service) ||
                        s.recommendation?.id !== ids[0] || s.recommendation?.runner_up_id !== ids[1])
                        throw new Error('Состав лидеров изменился. Откройте сравнение заново.');
                    const wait = Math.max(...current.map(n => count(n.test?.speed_next_at))) - Math.floor(Date.now() / 1000);
                    if (kinds.includes('speed') && wait > 0 && wait <= 60)
                        throw new Error('Перед повтором скорости подождите ' + wait + ' с.');
                }
            }
            const speed = quality || kinds.includes('speed'), cap = speed ? count(s.speed_bytes) : 0;
            if (speed && !cap) throw new Error('Лимит трафика неизвестен. Обновите список.');
            if (this.stopping || this.container && this.container.isConnected === false) {
                message = 'Проверка остановлена'; return;
            }
            if (speed && !quality && (!shownCap || cap > shownCap))
                throw new Error('Лимит трафика увеличился. Проверьте объём и запустите снова.');
            if (quality && (quality.cap !== cap ||
                (quality.direct ? s.quality_direct_supported !== true : quality.supported !== s.quality_long_supported) ||
                quality.upload && !s.quality_upload_enabled))
                throw new Error('Параметры изменились. Подтвердите диагностику снова.');
            this.batchToken = jobToken();
            let result, uncertainUntil = 0;
            try {
                if (!quality) result = await actions.batch(ids, kinds, cap, this.batchToken);
                else if (quality.direct) result = await actions.qualityDirect(ids[0], this.batchToken, cap, DIRECT_BUDGET);
                else if (typeof quality.supported === 'boolean')
                    result = await actions.qualityPlan(ids[0], this.batchToken, cap, quality.upload, quality.extended);
                else result = await actions.quality(ids[0], this.batchToken, cap, quality.upload);
            } catch (_) {
                // A lost reply can still mean the router accepted the job. Never enqueue twice.
                uncertainUntil = Date.now() + 15000;
            }
            if (result?.ok === false) throw new Error(diagnosticError(result.error) || 'Операция отклонена');
            const deadline = Date.now() + 250000;
            let compact = s.progress_supported === true;
            let pollDelay = compact && this.latencyIds.size ? 600 : 1000;
            while (Date.now() < deadline) {
                if (this.container && this.container.isConnected === false) this.stopping = true;
                const { done, skipped } = this.progress;
                let receipt, compactUpdate = false;
                try {
                    if (compact) receipt = (await actions.progress(this.batchToken))?.batch;
                    if (receipt?.token === this.batchToken && receipt.state === 'running') {
                        compactUpdate = true;
                        this.state = { ...this.state, batch: receipt };
                    } else {
                        const current = await status(this.batchToken);
                        if (!Array.isArray(current?.nodes)) throw new Error();
                        this.state = current;
                        receipt = current.batch;
                    }
                    this.progress.message = label;
                    if (receipt?.token === this.batchToken) {
                        uncertainUntil = 0;
                        this.progress.done = receipt.done || 0;
                        this.progress.skipped = receipt.skipped;
                        if (this.stopping && receipt.state === 'running' && !cancelSent) {
                            const cancelled = await actions.cancel(this.batchToken);
                            cancelSent = cancelled.ok !== false;
                        }
                    }
                } catch (_) {
                    receipt = null;
                    compactUpdate = false;
                    compact = false;
                    this.progress.message = 'Связь прервалась. Повторяем запрос статуса…';
                }
                if (uncertainUntil && Date.now() >= uncertainUntil) {
                    message = 'Запуск не подтверждён. Проверьте состояние роутера.'; return;
                }
                if (receipt?.token === this.batchToken && ['finished', 'cancelled', 'failed'].includes(receipt.state)) {
                    if (quality && receipt.quality && !this.state.quality && this.state.nodes.some(n => n.selected && n.id === ids[0]))
                        this.state = { ...this.state, quality: receipt.quality };
                    const readings = new Map(this.state.nodes.map(n => [n.id, n.test]));
                    for (const id of ids) {
                        this.failures[id] = this.failures[id] || {};
                        for (const kind of kinds) {
                            const error = receipt.errors?.[id]?.[kind];
                            if (error) this.failures[id][kind] = { error, key: readingKey(kind, readings.get(id), error) };
                            else delete this.failures[id][kind];
                        }
                    }
                    if (!quality && scope !== 'retry') this.retryGroups = failedGroups(ids, kinds, receipt);
                    if (finalists && receipt.state === 'finished')
                        this.progress.finalists = { ...finalists, receipt };
                    message = finishMessage(receipt);
                    if (scope === 'retry' && kinds.includes('speed') && receipt.skipped)
                        message += ' Пропущенные замеры скорости можно повторить вручную через минуту.';
                    return receipt;
                }
                // Only latency receipts carry live values for individual cards.
                if (compactUpdate && !this.latencyIds.size && this.progressPanel && !this.redrawPending) {
                    if (done !== this.progress.done || skipped !== this.progress.skipped)
                        dom.content(this.progressPanel, this.progressContent());
                } else this.redraw(compactUpdate ? this.state : undefined, true);
                await new Promise(resolve => setTimeout(resolve, compact ? pollDelay : 1000));
                pollDelay = pollDelay === 600 ? 400 : 1000;
            }
            message = 'Не удалось подтвердить завершение. Обновите список.';
        } catch (error) { message = error.message || 'Связь потеряна. Обновите список.'; }
        finally { this.running = false; this.sortSnapshot = null; this.progress.message = message; this.redraw(undefined, true); }
    },
    compareReport: async function(s, manual) {
        const label = this.serverLabeler(s.nodes || []);
        const active = s.nodes?.find(n => n.selected);
        const history = E('div', { role:'status' }, 'Загружаем статистику HTTPS…');
        showComparison(s, id => {
            const node = s.nodes?.find(n => n.id === id);
            return node ? label(node) : 'Сервер вне списка';
        }, manual, history, manual && this.finalistControl(s));
        if (manual || !active) return;
        // Read weekly history only when requested. A late reply belongs to this snapshot.
        const request = this.weekRequest = (this.weekRequest || 0) + 1;
        let summary;
        try { summary = weekSummary(await statistics(active.id, '7d'), active.id); } catch (_) {}
        dom.content(history, [summary?.text || 'Не удалось загрузить статистику HTTPS.']);
        if (request === this.weekRequest && this.siteRoute === active.id && s.last_apply === this.state.last_apply) {
            this.week = summary?.label ? { id:active.id, label:summary.label, until:Math.floor(Date.now() / 1000) + 300 } : null;
            if (this.weekLabel) dom.content(this.weekLabel, this.week ? [this.week.label] : []);
        }
    },
    importsLink: function(s) {
        const report = s.import_summary;
        if (!report?.sources?.length) return null;
        const accepted = report.sources.reduce((n, r) => n + r.accepted, 0);
        const total = report.sources.reduce((n, r) => n + r.total, 0);
        return reportLink('stk-import-report', 'Подходит ' + accepted + ' из ' + total,
            () => showImports(report, () => this.state.import_summary?.revision === report.revision));
    },
    summaryContent: function(s) {
        const disabled = !!s.busy || !this.canWrite || this.running || this.localBusy;
        const unavailable = capability => disabled || capabilityBlocked(s, capability);
        const nodes = s.nodes || [], active = nodes.find(n => n.selected), preferred = nodes.find(n => n.id === s.preferred_id);
        const name = this.serverLabeler(nodes);
        const subscription = this.subscriptionJob || (s.busy && s.subscription_progress);
        const imports = !subscription && this.importsLink(s);
        const control = s.control, now = Math.floor(Date.now() / 1000);
        const recent = control?.at > 0 && control.at <= now && now - control.at <= 600;
        const healthy = recent && control.ok === true && s.runtime_available !== false;
        const metrics = [], test = active?.test;
        if (test && !test.speed_stale && !test.error && metric(test.mbps) > 0)
            metrics.push((test.short_sample ? '≈ ' : '') + number(test.mbps) + ' Мбит/с');
        if (recent && control.ok && metric(control.delay) !== null)
            metrics.push('HTTPS · ' + number(control.delay) + ' мс');
        else if (!recent && !test?.latency_stale && !test?.latency_error && metric(test?.latency) !== null)
            metrics.push('Задержка · ' + number(test.latency) + ' мс');
        this.weekLabel = E('div', {}, this.week?.id === active?.id && this.week?.until > now ? [this.week.label] : []);
        const reason = active && selectionText(s);
        const gain = reason && confirmedGain(s, active.id);
        const action = (id, label, title, fn, blocked) =>
            E('button', { type:'button', 'class':'stk-report-link', id, title, 'aria-label':title, disabled:blocked || null, click:fn }, [label]);
        this.subscriptionLabel = subscription ? E('div', {}, subscriptionInfo(subscription)) : null;
        const report = s.import_summary;
        const pending = s.pending && !s.pending_stale && count(s.pending_count) > 0;
        const prepared = !subscription && !report?.blocked && (s.pending || !s.fetch_stage_error);
        const scheduled = pending && Number.isInteger(s.pending_window_hour) && !s.fetch_error &&
            !s.last_apply_error && !capabilityBlocked(s, 'apply');
        const status = report?.blocked ? 'Импорт остановлен' : s.pending_stale ? 'Версия подписки устарела' :
            scheduled ? 'Автообновление с ' + String(s.pending_window_hour).padStart(2, '0') + ':00 по времени роутера' :
            s.pending ? 'Ожидает применения' : s.fetch_error ? 'Ошибка загрузки' :
            s.fetch_stage_error ? 'Ошибка подготовки' : s.last_success ? 'Нет изменений' : 'Ещё не проверена';
        const note = report?.blocked ? timestamp(report.at, true) : prepared && s.fetch_error ? diagnosticError(s.fetch_error) :
            pending ? 'В списке ' + (s.nodes?.length ?? s.count ?? 0) + ' · Подготовлено ' + s.pending_count : timestamp(s.last_success, true);
        const warnings = [];
        if (s.runtime_available === false) warnings.push('Не удалось подтвердить активный сервер');
        if (control?.ok === false) warnings.push('Нет ответа по HTTPS');
        else if (control && control.ok == null) warnings.push('Нет данных о связи по HTTPS');
        if (control?.failures > 0) warnings.push('Неудачные пробы · ' + control.failures);
        if (s.recovery?.fast && s.recovery.stage === 'fetch' && !s.subscription_progress)
            warnings.push('Поиск рабочего резерва');
        else if (s.recovery?.stage && policyLabel(s.recovery.stage) !== '—') warnings.push(policyLabel(s.recovery.stage));
        if (!subscription && s.fetch_error && !prepared) warnings.push(diagnosticError(s.fetch_error));
        const apply = s.last_apply_error;
        if (!subscription && apply && apply !== s.fetch_stage_error && apply !== 'pending_changed' && apply !== 'pending_expired')
            warnings.push(applyFailure(apply));
        return [
            E('dl', { 'class': 'stk-summary', 'aria-label': 'Сводка' }, [
                E('div', { 'class': 'stk-card stk-current' }, [
                    E('dt', { 'class': active && healthy ? 'stk-connected' : null }, s.runtime_available === false ? 'Последний сервер' : 'Активный сервер'),
                    E('dd', {}, [
                        E('h2', {}, [active ? name(active) : '—']),
                        ...(active && metrics.length ? [E('div', { 'class':'stk-current-values' }, [metrics.join(' · ')])] : []),
                        this.weekLabel,
                        ...(reason ? [E('div', {}, [reason])] : []),
                        ...(gain ? [E('div', {}, [gain])] : []),
                        ...(preferred && preferred !== active ? [E('div', {}, ['Предпочтительный сервер ' + name(preferred)])] : []),
                        E('div', { 'class':'stk-buttons stk-current-actions' }, [
                            ...(active || s.survey || s.decisions?.length ? [reportLink('stk-survey-report', 'Почему выбран?', () => this.compareReport(s, false))] : []),
                            action('stk-history', 'История', 'История изменений', () => this.inspect(true)),
                            ...(s.hold ? [button('Возобновить переключения', () => this.changeDiagnostics(s.hold.id, 0), disabled)] :
                                active ? [action('stk-pause', 'Пауза', 'Пауза переключений', () => this.chooseHold(active), unavailable('switch'))] : []),
                            ...(active ? [action('stk-test-active', 'Проверить', 'Проверить активный сервер',
                                () => this.startTests([active.id], ['latency', 'service']), unavailable('measurement'))] : [])
                        ])
                    ])
                ]),
                E('div', { 'class':'stk-card stk-subscription' }, [
                    E('dt', {}, 'Подписка'),
                    E('dd', {}, [
                        ...(subscription ? [this.subscriptionLabel, E('progress', { 'aria-label': 'Обновление подписки' })] : [
                            E('strong', {}, [status]),
                            E('div', { 'class':'stk-buttons' }, [
                                ...(note && note !== '—' ? [E('span', {}, [note])] : []),
                                ...(imports ? [imports] : [])
                            ])
                        ]),
                        E('div', { 'class':'stk-buttons stk-sub-actions' }, [
                            button('Проверить подписку', () => this.operation('fetch'), unavailable('fetch')),
                            ...(s.pending ? [button('Применить изменения', () => this.confirmApply(), unavailable('apply') || (!s.pending_confirmable && unavailable('fetch')))] : [])
                        ])
                    ])
                ])
            ]),
            ...(s.enabled === false ? [E('p', { role:'status' }, 'Автоматизация выключена')] : []),
            ...(warnings.length ? [E('div', { 'class':'stk-notice', role:'status' }, [warnings.join(' · ')])] : []),
            ...(s.hold ? [E('p', { role: 'status' }, ['Плановые переключения приостановлены до ' + timestamp(s.hold.until)])] : []),
            ...(!subscription && s.last_apply_error === 'pending_expired' && !s.pending_confirmable
                ? [E('div', { 'class': 'stk-notice', role: 'status' }, [
                    E('strong', {}, 'Срок подтверждения истёк'),
                    E('p', {}, s.pending ? 'Нажмите «Применить изменения», чтобы скачать подписку заново и проверить версию.' : 'Нажмите «Проверить подписку», чтобы скачать её заново.')
                ])] : []),
            ...(!subscription && s.pending && !s.pending_stale && s.pending_version && s.last_apply_error === 'pending_changed'
                ? [E('div', { 'class': 'stk-notice', role: 'status' }, [
                    E('strong', {}, 'Подписка изменилась во время проверки'),
                    E('p', {}, 'Для применения новой версии требуется подтверждение.')
                ])] : []),
            ...(!subscription && !s.import_summary?.blocked && s.fetch_stage_error ? [E('div', { 'class': 'stk-notice', role: 'status' }, [
                E('strong', {}, 'Подписка скачана, подготовка не удалась'),
                E('p', {}, [compatibilityReason(s.fetch_stage_error)]),
                ...(count(s.downloaded_count) !== null ? [E('p', {}, 'Серверов в новой подписке: ' + s.downloaded_count +
                    (nodes.length ? '. В текущем списке: ' + nodes.length : '') + '.')] : [])
            ])] : [])
        ];
    },
    recommendedServer: function(s) {
        const result = s.recommendation;
        if (this.running || s.batch?.state === 'running' || !result?.id || metric(result.delay) === null ||
            !count(result.compared) || count(result.total) < result.compared || !count(result.samples)) return null;
        return s.nodes?.find(n => n.id === result.id);
    },
    recommendationContent: function(s, labelFor) {
        const node = this.recommendedServer(s);
        if (!node) return [];
        const result = s.recommendation;
        const name = (labelFor || this.serverLabeler(s.nodes))(node);
        const metrics = [number(result.delay) + ' мс'];
        if (metric(result.mbps) !== null)
            metrics.push(number(result.mbps) + ' Мбит/с' + (result.short_sample ? ' (короткая выборка)' : ''));
        metrics.push('Сравнили ' + result.compared + ' из ' + result.total, 'Замеров задержки ' + result.samples);
        const disabled = !this.canWrite || this.localBusy || s.busy || capabilityBlocked(s, 'switch');
        const active = node.selected || s.selected_id === node.id;
        const report = result.at ? [reportLink('stk-recommend-report', 'Сравнить результаты', () => this.compareReport(s, true))] : [];
        if (active) return [E('div', { 'class':'stk-recommendation', role:'status' }, [
            E('strong', {}, result.compared === 1 ? 'Отбор прошёл только активный сервер' : 'Активный сервер в лидерах'),
            ...report
        ])];
        const action = button('Переключиться', () => {
            const current = this.recommendedServer(this.state);
            if (current?.id !== node.id || current.selected || this.state.selected_id === node.id) return;
            return this.operation('select', node.id);
        }, disabled);
        // A refresh must not redirect keyboard focus to a different server's switch button.
        action.id = 'stk-recommend-' + node.id;
        return [E('div', { 'class': 'stk-recommendation' }, [
            E('div', { role: 'status' }, [
                'Рекомендуем ', E('strong', {}, [name]),
                E('div', {}, [metrics.join(' · ')]),
                ...report
            ]),
            action
        ])];
    },
    content: function(s) {
        const disabled = !!s.busy || !this.canWrite || this.running || this.localBusy;
        const unavailable = capability => disabled || capabilityBlocked(s, capability);
        const autoSpeedIssue = autoSpeedStatus(s);
        const testsOpen = this.showTests || !!this.running;
        const nodes = s.nodes || [], active = nodes.find(n => n.selected), serviceName = s.service_name || 'Telegram Web';
        const groups = new Map(), labelFor = this.serverLabeler(nodes);
        const countries = new Set(), byId = new Map(), visible = new Set();
        if (!sourceFilterValid(nodes, this.filters)) {
            this.filters.group = 'unavailable';
            this.filters.members = null;
        }
        for (const node of nodes) {
            byId.set(node.id, node);
            const group = sourceGroup(node);
            if (!groups.has(group)) groups.set(group, []);
            groups.get(group).push(node);
            countries.add(countryCode(node));
            if (this.matchesFilter(node)) visible.add(node.id);
        }
        const grouped = groups.size > 1;
        const sections = [...groups].sort(([a], [b]) => (a ?? Infinity) - (b ?? Infinity));
        const sourceLabel = group => group ? 'Подписка ' + group : 'Без указания подписки';
        if ([...this.picks].some(id => !byId.has(id))) {
            this.picks.clear();
            if (this.scope === 'chosen') this.scope = 'unavailable';
        }
        if (!sameMembers(nodes, this.scope, this.scopeMembers)) {
            this.scope = 'unavailable';
            this.scopeMembers = null;
        }
        const picked = nodes.filter(n => this.picks.has(n.id));
        const hidden = picked.filter(n => !visible.has(n.id)).length;
        const excluded = picked.filter(n => this.marks.get(n.id)?.exclude).length;
        const filtered = Object.values(this.filters).some(Boolean);
        const scopes = new Map([['all', filtered ? 'По фильтру' : 'Все серверы'], ['active', 'Только активный']]);
        for (const [group] of sections) {
            const value = 'source-' + (group ?? 'unknown');
            if (grouped || value === this.scope) scopes.set(value, sourceLabel(group));
        }
        if (picked.length || this.scope === 'chosen') scopes.set('chosen', 'Отмеченные');
        const testNodes = () => this.measurementServers(this.state.nodes || [], this.scope);
        const testsUnavailable = () => unavailable('measurement') || !this.selectedTests().length || !testNodes().length;
        const launchTests = button('Запустить проверку',
            () => this.startTests(testNodes().map(node => node.id), this.selectedTests(), this.scope), testsUnavailable());
        const cost = () => {
            const total = testNodes().length;
            const size = count(s.speed_bytes);
            const speed = size ? 'На замер скорости уйдёт до ' + budgetMiB(size) + ' на сервер, всего до ' +
                budgetMiB(total * size) + ' без учёта служебного трафика.' : 'Лимит трафика неизвестен.';
            return 'К проверке ' + total + ' из ' + nodes.length + '.' + (this.tests.speed ? ' ' + speed : '');
        };
        const traffic = E('p', { 'class': 'stk-traffic' }, [cost()]);
        const shortlistUnavailable = () => unavailable('measurement') || !visible.size || this.scope === 'unavailable';
        const shortlist = button('Выбрать тройку для замера скорости', () => this.pickBest(), shortlistUnavailable());
        // A successful retry in another tab also resolves our local retry offer.
        // Keep failures without new readings, including downloads awaiting cooldown.
        const stillFailed = (kind, id) => {
            const test = byId.get(id)?.test, failed = this.failures[id]?.[kind];
            if (!test || !failed || failed.key === readingKey(kind, test, failed.error)) return true;
            if (kind === 'latency') return test.latency_stale || test.latency_error || metric(test.latency) === null;
            if (kind === 'service') return test.service?.stale || !test.service?.ok;
            return test.speed_stale || test.error || metric(test.mbps) === null;
        };
        this.retryGroups = this.retryGroups.map(({kind, ids}) => ({
            kind, ids: ids.filter(id => stillFailed(kind, id))
        })).filter(g => g.ids.length);
        const retry = this.retryGroups.map(g => ({ kind: g.kind,
            ids: g.ids.filter(id => byId.has(id) && !this.marks.get(id)?.exclude) })).filter(g => g.ids.length);
        const now = Math.floor(Date.now() / 1000);
        const metrics = (n, card = false) => {
            const t = n.test || {};
            let speed = metric(t.mbps) === null ? (t.error ? measurementFailure(t.error, t.http_status) : '—') :
                number(t.mbps) + ' Мбит/с' + (t.short_sample ? ' (короткая выборка)' : '');
            if (t.speed_stale && (t.at || t.mbps != null)) speed = t.speed_expired && t.mbps != null ? speed + ' (устарело)' : 'Устарела';
            const speedIssue = this.currentFailures(n.id, t).speed?.error;
            if (speedIssue === 'speed_unreachable')
                speed = 'Пропущен, обе проверки соединения не удались' + (t.mbps != null && (!t.speed_stale || t.speed_expired) ? '. Ранее ' + speed : '');
            else if (speedIssue === 'speed_cooldown' && !t.speed_stale)
                speed = t.mbps != null ? 'Пропущен, ранее ' + speed : 'Пропущен';
            const age = (value, when, summary, units) => {
                const result = value === 'Замер не удался' ? E('span', {}, [value]) : value;
                const parts = [result];
                if (summary && count(summary.count) > 1 && [summary.median, summary.min, summary.max].every(n => metric(n) !== null))
                    parts.push(E('small', { 'class': 'stk-when' }, ['Медиана ' + number(summary.median) + ' ' + units +
                        ' · ' + number(summary.min) + '–' + number(summary.max) + ' · замеров ' + summary.count]));
                if (when && !sharedAge) parts.push(E('small', { 'class': 'stk-when' }, ['Успех · ' + when]));
                return parts;
            };
            // Time expiry does not change the profile. A context mismatch does.
            const latency = (!t.latency_stale || t.latency_expired) && !t.latency_error && t.latency != null;
            const downloaded = (!t.speed_stale || t.speed_expired) && !t.error && t.mbps != null;
            const latencyAge = successAge(t.latency_ok_at ?? (latency ? t.latency_at : null), now);
            const speedAge = successAge(t.speed_ok_at ?? (downloaded ? t.at : null), now);
            const sharedAge = card && latency && downloaded && !speedIssue && latencyAge === speedAge ? latencyAge : null;
            return { sharedAge, values: [
                age(this.latencyCell(n.id, t), latencyAge, !t.latency_stale && t.latency_summary, 'мс'),
                ...(!card ? [serviceMetric(t, now)] : []),
                age(speed, speedAge, !t.speed_stale && t.speed_summary, 'Мбит/с')
            ] };
        };
        const titles = [labels.latency, serviceName, labels.speed];
        const cardTitles = [labels.latency, labels.speed];
        const comparison = () => {
            const columns = picked.map(n => metrics(n).values);
            return E('table', { 'class': 'stk-compare', 'aria-label': 'Сравнение двух серверов' }, [
                E('thead', {}, [E('tr', {}, [E('th', {}, 'Сравнение'), ...picked.map(n => E('th', { scope: 'col' }, [labelFor(n)]))])]),
                E('tbody', {}, titles.map((title, i) => E('tr', {}, [
                    E('th', { scope: 'row' }, [title]), ...columns.map(c => E('td', {}, c[i]))
                ])))
            ]);
        };
        const interactions = serverInteractions(id => this.openServer(id));
        const serverCard = n => {
            const name = labelFor(n), mark = this.marks.get(n.id);
            const { values, sharedAge } = metrics(n, !this.compact);
            const roles = [n.selected && 'Активный', !n.selected && n.id === s.preferred_id && 'Предпочтительный',
                quarantined(n, now) && 'Карантин до ' + timestamp(n.quarantine_until, true),
                !visible.has(n.id) && 'Вне фильтра', mark?.exclude && 'Вне групповых замеров'].filter(Boolean);
            const controls = E('div', { 'class': 'stk-mark' }, [
                E('input', { type: 'checkbox', 'class': 'stk-pick', 'aria-label': 'Отметить ' + name,
                    checked: this.picks.has(n.id) ? true : null, disabled: this.running ? true : null,
                    change: event => {
                        if (event.target.checked) {
                            this.picks.add(n.id);
                            this.showTests = true;
                        }
                        else this.picks.delete(n.id);
                        this.scope = 'chosen';
                        this.scopeMembers = null;
                        this.redraw();
                    } }),
                E('button', { type: 'button', 'class': 'stk-star', 'aria-label': 'Избранное · ' + name,
                    'aria-pressed': String(!!mark?.favorite), disabled: disabled ? true : null,
                    click: () => this.setMark(n, 'favorite', !mark?.favorite) }, mark?.favorite ? '★' : '☆')
            ]);
            const actions = E('div', { 'class': 'stk-buttons stk-server-actions' }, [
                ...(n.selected && n.id === s.preferred_id ? [] : [
                    button(n.selected ? 'Сделать предпочтительным' : 'Переключиться',
                        () => this.operation('select', n.id), unavailable('switch'))]),
                button('Проверить', () => this.startTests([n.id], this.selectedTests()), unavailable('measurement') || !this.selectedTests().length)
            ]);
            const title = E('button', { type:'button', 'class':'stk-open-server', 'aria-haspopup':'dialog' }, [name]);
            const badges = roles.length ? [E('p', { 'class': 'stk-server-role' }, roles.join(' · '))] : [];
            const row = { ...interactions, 'data-server':n.id, 'class':(this.compact ? '' : 'stk-card ') +
                'stk-server' + (n.selected ? ' stk-server-active' : '') };
            if (this.compact) return E('tr', row, [
                E('td', {}, [controls, E('strong', {}, [title]), ...badges]),
                ...values.map((v, i) => E('td', { 'data-title': titles[i] }, v)), E('td', {}, [actions])
            ]);
            return E('article', row, [
                E(grouped ? 'h5' : 'h4', {}, [title]), controls, ...badges,
                E('dl', { 'class': 'stk-metrics' }, cardTitles.map((title, i) => E('div', {}, [E('dt', {}, [title]), E('dd', {}, values[i])]))),
                ...(sharedAge ? [E('small', { 'class':'stk-when' }, ['Успех · ' + sharedAge])] : []),
                actions
            ]);
        };
        const byMetric = this.sortMode !== 'subscription';
        const pinned = this.pin && !byMetric;
        const score = node => this.sortSnapshot?.get(node.id) ?? sortScore(node, this.sortMode);
        const serverGrid = servers => {
            const ordered = servers.filter(n => visible.has(n.id) || (pinned && n.selected));
            if (!ordered.length) return null;
            ordered.sort((a, b) => byMetric ? score(a) - score(b) : (pinned && Number(!!b.selected) - Number(!!a.selected)) ||
                Number(quarantined(a, now)) - Number(quarantined(b, now)));
            if (this.compact) return E('table', { 'class': 'stk-list stk-servers' }, [
                E('thead', {}, [E('tr', {}, ['Сервер', ...titles, 'Действия'].map(t => E('th', { scope: 'col' }, [t])))]),
                E('tbody', {}, ordered.map(serverCard))
            ]);
            return E('div', { 'class': 'stk-grid stk-servers' }, ordered.map(serverCard));
        };
        const serverSections = () => {
            if (byMetric) return E('div', {}, [serverGrid(nodes)].filter(Boolean));
            if (active && pinned) sections.sort(([a], [b]) =>
                Number(b === sourceGroup(active)) - Number(a === sourceGroup(active)));
            return E('div', {}, sections.map(([group, servers]) => {
                const grid = serverGrid(servers);
                if (!grid || !grouped) return grid;
                const titleId = 'stk-source-' + (group ?? 'unknown');
                return E('section', { 'class': 'stk-source', 'aria-labelledby': titleId }, [
                    E('div', { 'class': 'stk-source-heading' }, [
                        E('h4', { id: titleId }, sourceLabel(group)),
                        E('span', {}, String(servers.filter(n => visible.has(n.id)).length))
                    ]),
                    grid
                ]);
            }).filter(Boolean));
        };
        const setFilter = (key, value) => {
            this.filters[key] = value;
            this.redraw();
        };
        const chooser = (id, label, options, value, change) => E('label', {}, [label,
            E('select', { id, 'class': 'cbi-input-select', change: event => change(event.target.value) },
                options.map(([key, title]) => E('option', { value: key, selected: key === value ? true : null }, [title])))
        ]);
        const f = this.filters;
        const resetFilters = button('Сбросить фильтры', () => { this.filters = {}; this.redraw(); });
        resetFilters.hidden = resetFilters.disabled = !filtered;
        const allOption = E('option', { value: 'all', selected: this.scope === 'all' ? true : null }, [scopes.get('all')]);
        const search = event => {
            f.query = event.target.value;
            // Keep focus, selection and the existing cards when the visible set is unchanged.
            if (this.redrawPending || nodes.some(n => visible.has(n.id) !== !!this.matchesFilter(n)))
                return this.redraw();
            const unfiltered = !Object.values(f).some(Boolean);
            if (resetFilters.hidden !== unfiltered) {
                resetFilters.hidden = resetFilters.disabled = unfiltered;
                dom.content(allOption, [unfiltered ? 'Все серверы' : 'По фильтру']);
            }
        };
        const filterBar = E('div', { id: 'stk-filters', 'class': 'stk-controls stk-filter' }, [
            ...(grouped || f.group ? [chooser('stk-source-filter', 'Источник', [
                ...(f.group === 'unavailable' ? [['unavailable', 'Выберите источник заново']] : []), ['', 'Все подписки'],
                ...sections.map(([key]) => [String(key ?? 'unknown'), sourceLabel(key)])],
                f.group || '', value => {
                    this.filters.members = value ? new Set(scopeServers(nodes, 'source-' + value).map(n => n.id)) : null;
                    setFilter('group', value);
                })] : []),
            ...(countries.size > Number(countries.has('')) || f.country ? [chooser('stk-country', 'Страна', [['', 'Все'],
                ...[...countries].sort().map(key => [key || 'unknown', key || 'Без метки'])],
                f.country || '', value => setFilter('country', value))] : []),
            chooser('stk-availability', 'HTTPS', [['', 'Все'], ['ok', 'Доступен'], ['error', 'Ошибка'], ['unknown', 'Нет свежих данных']],
                f.availability || '', value => setFilter('availability', value)),
            E('label', {}, [E('input', { id: 'stk-favorites', type: 'checkbox', checked: f.favorite ? true : null,
                change: event => setFilter('favorite', event.target.checked) }), 'Избранное']),
            E('label', {}, [E('input', { id: 'stk-pin', type: 'checkbox', checked: pinned || null, disabled: byMetric || null,
                change: event => { this.pin = event.target.checked; this.redraw(); } }), 'Активный первым']),
            ...(s.policy?.quarantine_enabled || f.hideQuarantine || nodes.some(n => quarantined(n, now))
                ? [E('label', {}, [E('input', { id:'stk-hide-quarantine', type:'checkbox', checked:f.hideQuarantine || null,
                    change:event => setFilter('hideQuarantine', event.target.checked) }), 'Скрыть серверы в карантине'])] : []),
            resetFilters
        ]);
        this.summaryPanel = E('section', { 'class': 'stk-section stk-summary-panel' }, this.summaryContent(s));
        this.progressPanel = this.progress ? E('div', { 'class': 'stk-progress' }, this.progressContent()) : null;
        this.recommendationPanel = E('div', {}, this.recommendationContent(s, labelFor));
        return E('div', { 'class': 'stk-dashboard' }, [
            E('style', {}, `
                .stk-dashboard { --stk-border: color-mix(in srgb, currentColor 23%, transparent); }
                .stk-dashboard .stk-section { margin-bottom: 18px; }
                .stk-dashboard .stk-controls, .stk-dashboard .stk-buttons, .stk-dashboard .stk-server-header {
                    display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
                }
                .stk-dashboard label { display: inline-flex; align-items: center; gap: 6px; }
                .stk-dashboard .cbi-button { margin: 0; max-width: 100%; white-space: normal; min-height: 34px; }
                .stk-dashboard .stk-server-actions .cbi-button { flex: 1 1 auto; padding-inline: 8px; }
                .stk-dashboard .stk-server-actions .cbi-button:last-child {
                    color: inherit; background: transparent; border-color: var(--stk-border);
                }
                .stk-dashboard .stk-server-actions .cbi-button:last-child:enabled:hover {
                    background: rgba(34,134,110,.12); border-color: #22866e;
                }
                .stk-dashboard .stk-summary-panel { overflow-wrap: anywhere; }
                .stk-dashboard .stk-summary {
                    display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(22rem, 1fr);
                    gap: 16px; padding: 14px 18px; border-radius: 8px; margin: 0;
                    background: rgba(34,134,110,.07); border: 1px solid rgba(34,134,110,.18);
                }
                .stk-dashboard .stk-summary > .stk-card { padding: 0; background: none; border: 0; }
                .stk-dashboard .stk-summary .stk-subscription { border-inline-start: 1px solid var(--stk-border); border-radius: 0; padding-inline-start: 18px; }
                .stk-dashboard .stk-summary dt { font-weight: normal; opacity: .85; }
                .stk-dashboard .stk-connected::before {
                    content: ''; display: inline-block; vertical-align: .08em; margin-right: .4em;
                    width: .65em; height: .65em; border-radius: 50%; background: #198754;
                }
                .stk-dashboard .stk-summary h2 { margin: 2px 0; color: inherit; font-size: 1.38rem; line-height: 1.3; }
                .stk-dashboard .stk-summary dd { margin: 0; line-height: 1.5; }
                .stk-dashboard .stk-summary dd > strong { font-size: 1rem; }
                .stk-dashboard .stk-current-values { font-variant-numeric: tabular-nums; font-size: .95rem; font-weight: 500; }
                .stk-dashboard .stk-summary progress { max-width: 100%; }
                .stk-dashboard .stk-summary .stk-buttons { gap: 2px 14px; }
                .stk-dashboard .stk-summary .stk-sub-actions { gap: 6px; margin-top: 6px; }
                .stk-dashboard .stk-summary .stk-current-actions { margin-top: 3px; }
                .stk-dashboard .stk-summary .stk-sub-actions button:last-child:not(:first-child) {
                    background: #136d5c; border-color: #136d5c; color: white;
                }
                .stk-dashboard .stk-report-link:disabled { opacity: .5; cursor: default; }
                .stk-dashboard .stk-report-link {
                    display: block; min-height: 28px; padding: 2px 0; max-width: 100%; text-align: inherit;
                    color: inherit; background: none; border: 0; box-shadow: none; font-size: .86rem;
                    text-decoration: underline; text-underline-offset: 3px; cursor: pointer; white-space: normal;
                }
                .stk-dashboard .stk-report-link:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
                .stk-report { overflow-wrap: anywhere; line-height: 1.5; }
                .stk-report section { margin: 12px 0; padding-top: 10px; border-top: 1px solid color-mix(in srgb, currentColor 22%, transparent); }
                .stk-report p, .stk-report ul { margin: 8px 0; }
                .stk-report ul { padding-inline-start: 1.3rem; color: inherit; }
                .stk-report li { color: inherit; }
                .stk-report summary { cursor: pointer; min-height: 32px; }
                .stk-report-entry { margin: 6px 0; padding-inline-start: 10px; border-inline-start: 3px solid color-mix(in srgb, currentColor 28%, transparent); }
                .stk-dashboard .stk-sites { margin: 0 0 16px; }
                .stk-dashboard .stk-site-grid {
                    display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 8px;
                }
                .stk-dashboard .stk-site {
                    display: flex; align-items: center; justify-content: center; box-sizing: border-box;
                    min-width: 0; min-height: 60px; padding: 6px; gap: 9px; border-radius: 8px;
                    font: inherit; font-size: .88rem; font-weight: 600; line-height: 1.3; color: inherit;
                    text-align: left; text-shadow: none; background: transparent; cursor: pointer;
                    border: 1px solid color-mix(in srgb, currentColor 17%, transparent); box-shadow: none;
                }
                .stk-dashboard .stk-site svg { flex: 0 0 auto; display: block; }
                .stk-dashboard .stk-site small {
                    display: block; margin-top: 2px; font-size: .81rem; font-variant-numeric: tabular-nums;
                    font-weight: 500; line-height: 1.2;
                }
                .stk-dashboard .stk-site-all {
                    border-color: #22866e; background: rgba(34,134,110,.08); text-align: center;
                }
                .stk-dashboard .stk-site > span { word-break: normal; overflow-wrap: normal; }
                .stk-dashboard .stk-site-all > span { font-size: .81rem; white-space: normal; }
                .stk-dashboard .stk-site-all svg { width: 18px; height: 18px; }
                .stk-dashboard .stk-site:enabled:hover { background: rgba(34,134,110,.11); border-color: #22866e; }
                .stk-dashboard .stk-site:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
                .stk-dashboard .stk-site:disabled { cursor: default; }
                .stk-dashboard .stk-site-pending { border-color: #22866e; background: rgba(34,134,110,.08); }
                .stk-dashboard .stk-site-success small { color: #107158; }
                .stk-dashboard .stk-site-warning small { color: #985300; }
                .stk-dashboard .stk-site-error small { color: #b42e36; }
                [data-darkmode=true] .stk-dashboard .stk-site-success small { color: #66d6b1; }
                [data-darkmode=true] .stk-dashboard .stk-site-warning small { color: #ffc573; }
                [data-darkmode=true] .stk-dashboard .stk-site-error small { color: #ff9a9d; }
                .stk-dashboard #stk-site-report { margin: 2px 0 -6px auto; }
                @media (max-width: 1180px) {
                    .stk-dashboard .stk-site-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
                }
                @media (max-width: 620px) {
                    .stk-dashboard .stk-site-grid { gap: 5px; }
                    .stk-dashboard .stk-site {
                        flex-direction: column; min-height: 74px; gap: 4px; padding: 4px 1px;
                        font-size: .8rem; text-align: center;
                    }
                    .stk-dashboard .stk-site-all > span { font-size: .78rem; }
                    .stk-dashboard .stk-site small { font-size: .75rem; }
                    .stk-dashboard .stk-site svg { width: 21px; height: 21px; }
                }
                @media (max-width: 350px) {
                    .stk-dashboard .stk-site, .stk-dashboard .stk-site-all > span { font-size: .73rem; }
                    .stk-dashboard .stk-server-heading { width: 100%; }
                    .stk-dashboard :is(#stk-test-toggle,#stk-filter-toggle) { flex: 1 1 auto; }
                    .stk-dashboard .stk-summary .stk-current-actions { display: grid; grid-template-columns: auto 1fr; }
                }
                .stk-dashboard .stk-grid {
                    display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 15rem), 1fr)); gap: 10px;
                }
                .stk-dashboard .stk-auto-selection label { cursor: pointer; min-height: 2.25rem; }
                .stk-dashboard .stk-auto-help { border-radius: 50%; width: 2.25rem; height: 2.25rem; padding: 0; }
                .stk-dashboard .stk-servers { margin-top: 12px; }
                .stk-dashboard .stk-source { margin-top: 16px; }
                .stk-dashboard .stk-source + .stk-source { border-top: 1px solid var(--stk-border); padding-top: 12px; }
                .stk-dashboard .stk-source-heading { display: flex; align-items: baseline; gap: 8px; }
                .stk-dashboard .stk-source-heading h4 { margin: 0; color: inherit; }
                .stk-dashboard .stk-card {
                    min-width: 0; padding: 12px; border: 1px solid var(--stk-border); border-radius: 6px;
                    background: color-mix(in srgb, currentColor 3%, transparent); overflow-wrap: anywhere;
                }
                .stk-dashboard .stk-card :is(h4,h5), .stk-dashboard .stk-server-header h3 {
                    margin: 0; color: inherit; letter-spacing: normal; text-transform: none;
                }
                .stk-dashboard .stk-card :is(h4,h5) { font-size: 1rem; line-height: 1.35; }
                .stk-dashboard article.stk-server { display: flex; flex-direction: column; position: relative; }
                .stk-dashboard article.stk-server > :is(h4,h5) { padding-inline-end: 4.5rem; min-height: 1.65rem; }
                .stk-dashboard .stk-mark { display: inline-flex; gap: .55rem; align-items: center; }
                .stk-dashboard article .stk-mark { position: absolute; top: .45rem; right: .6rem; }
                .stk-dashboard .stk-mark input { margin: 0; width: 1rem; height: 1rem; min-height: 0; }
                .stk-dashboard .stk-star {
                    background: none; color: inherit; border: 0; cursor: pointer; min-width: 1.75rem;
                    min-height: 1.75rem; padding: 0; font-size: 1.45rem; line-height: 1;
                }
                .stk-dashboard .stk-star[aria-pressed=true] { color: #bf8007; }
                .stk-dashboard .stk-filter { margin: 8px 0; }
                .stk-dashboard .stk-filter select, .stk-dashboard #stk-view { width: auto; }
                .stk-dashboard .stk-controls { gap: 8px 12px; }
                .stk-dashboard .stk-filter [hidden] { display: none; }
                .stk-dashboard #stk-search { flex: 0 1 19rem; min-width: 8rem; margin: 0; }
                .stk-dashboard #stk-display { flex-basis: 100%; }
                .stk-dashboard .stk-section:not(.stk-filters-open) :is(#stk-display,#stk-filters) { display: none; }
                .stk-dashboard :is(.stk-controls,.stk-buttons) :is(select,label,input) { max-width: 100%; }
                .stk-dashboard :is(.stk-controls,.stk-buttons) select { min-width: 0; }
                .stk-dashboard .stk-when { display: block; opacity: .8; font-size: .75rem; }
                .stk-dashboard .stk-picked { overflow-wrap: anywhere; max-height: 6rem; overflow: auto; }
                .stk-dashboard :is(.stk-list,.stk-compare) {
                    width: 100%; margin-top: 12px; table-layout: fixed; border-collapse: collapse;
                    font-size: .92rem; color: inherit; overflow-wrap: anywhere;
                }
                .stk-dashboard .stk-compare { max-width: 40rem; }
                .stk-dashboard :is(.stk-list,.stk-compare) :is(th,td) {
                    padding: .5rem; border-bottom: 1px solid var(--stk-border); text-align: left; vertical-align: middle;
                }
                .stk-dashboard .stk-list th:first-child { width: 25%; }
                .stk-dashboard .stk-list th:last-child { width: 23%; }
                .stk-dashboard .stk-list .stk-mark { margin-inline-end: .5rem; vertical-align: middle; }
                .stk-dashboard .stk-list .stk-server-actions { border: 0; padding-top: 0; }
                .stk-dashboard .stk-list button { white-space: normal; max-width: 100%; }
                @media (max-width: 960px) {
                    .stk-dashboard .stk-list thead { display: none; }
                    .stk-dashboard .stk-list :is(tbody,tr,td) { display: block; }
                    .stk-dashboard .stk-list td { border: 0; padding: .3rem; }
                    .stk-dashboard .stk-list tr { border-bottom: 1px solid var(--stk-border); padding: .45rem 0; }
                    .stk-dashboard .stk-list td[data-title] { display: grid; grid-template-columns: 1fr 1fr; text-align: right; gap: 0 .4rem; }
                    .stk-dashboard .stk-list td[data-title]::before { content: attr(data-title); text-align: left; }
                    .stk-dashboard .stk-list .stk-when { grid-column: 2; }
                    .stk-dashboard .stk-compare :is(th,td) { padding: .3rem .1rem; }
                }
                .stk-dashboard .stk-server-header { justify-content: space-between; margin-bottom: 8px; }
                .stk-dashboard .stk-server-heading span { padding: 2px 7px; border-radius: 12px; background: color-mix(in srgb, currentColor 8%, transparent); }
                .stk-dashboard .stk-auto-selection { margin-inline-end: auto; margin-inline-start: 10px; }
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
                .stk-dashboard .stk-server { cursor: pointer; }
                .stk-dashboard .stk-open-server {
                    background: none; border: 0; padding: 0; margin: 0; max-width: 100%; white-space: normal;
                    font: inherit; color: inherit; cursor: pointer; text-align: start; overflow-wrap: anywhere;
                }
                @media (hover: hover) {
                    .stk-dashboard .stk-server:hover .stk-open-server { text-decoration: underline; }
                }
                .stk-server-dialog {
                    --panel-bg: #fff; --ink: #223330; --subtle: #5b6969; --accent: #126d60;
                    --rule: #dce5e3; --hint: #edf5f3; --issue: #a63e23; --gutter: clamp(14px, 4vw, 24px);
                    box-sizing: border-box; padding: 0; width: min(30rem, 100% - 20px);
                    max-width: none; max-height: calc(100% - 24px); max-height: calc(100dvh - 24px);
                    margin: auto; border: 0; border-radius: 12px; color: var(--ink); background: var(--panel-bg);
                    box-shadow: 0 14px 54px #001c2838; font-size: .9375rem; line-height: 1.4;
                    overflow-wrap: anywhere; overscroll-behavior: contain;
                }
                [data-darkmode="true"] .stk-server-dialog {
                    --panel-bg: #202b30; --ink: #eef6f5; --subtle: #b7c8cb; --accent: #83ddc8;
                    --rule: #425458; --hint: #2d4042; --issue: #ffb398; color-scheme: dark;
                }
                .stk-server-dialog::backdrop { background: rgb(9 26 35 / 46%); }
                .stk-server-dialog :is(button,input,select):focus-visible, .stk-dashboard .stk-open-server:focus-visible {
                    outline: 2px solid currentColor; outline-offset: 2px;
                }
                .stk-server-dialog :is(button,select,label) { cursor: pointer; }
                .stk-server-dialog :disabled { opacity: .55; cursor: default; }
                .stk-server-dialog :is(button,input,select) { box-sizing: border-box; margin: 0; max-width: 100%; min-width: 0; }
                .stk-reading { display: flex; align-items: center; gap: .75rem; }
                .stk-server-head {
                    padding: .8rem var(--gutter) 1rem;
                    border-bottom: 1px solid var(--rule); background: var(--panel-bg);
                }
                .stk-name-line { display: flex; gap: .25rem; align-items: flex-start; }
                .stk-server-dialog .stk-name-line [hidden] { display: none; }
                .stk-server-dialog .stk-name-line button:last-child { margin-inline-start: auto; }
                .stk-server-head h3 { margin: .375rem 0; font-size: 1.25rem; line-height: 1.3; color: inherit; letter-spacing: normal; text-transform: none; }
                .stk-server-context:not(:empty) { font-size: .85rem; color: var(--subtle); }
                .stk-server-dialog .stk-name-line input[type=text] { flex: 1; width: 0; height: 2.4rem; margin-bottom: .5rem; font-size: 1rem; }
                .stk-server-body { padding: .25rem var(--gutter) 0; }
                .stk-server-dialog .stk-icon-action {
                    flex: none; display: grid; place-items: center; width: 2.4rem; height: 2.4rem;
                    padding: 0; border: 0; border-radius: 50%; color: var(--accent); background: var(--hint);
                }
                .stk-server-dialog .stk-name-line button:not(.stk-save-name) { color: var(--subtle); background: none; }
                .stk-server-dialog .stk-icon-action svg { width: 19px; height: 19px; }
                .stk-server-dialog .stk-icon-action:enabled:hover { background: var(--rule); }
                .stk-reading { padding: .85rem 0; }
                .stk-reading + .stk-reading { border-top: 1px solid var(--rule); }
                .stk-reading > svg { flex: none; color: var(--subtle); }
                .stk-reading-value { flex: 1; min-width: 0; font-variant-numeric: tabular-nums; }
                .stk-reading-line { display: flex; flex-wrap: wrap; gap: .2rem .5rem; align-items: baseline; justify-content: space-between; }
                .stk-reading-line strong { color: inherit; }
                .stk-reading-value small, .stk-via [role=status] {
                    display: block; font-size: .8125rem; color: var(--subtle); margin-top: .2rem; line-height: 1.4;
                }
                .stk-reading-value .stk-reading-error, .stk-server-body > [role=status] { color: var(--issue); }
                .stk-via {
                    display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: .25rem .625rem;
                    padding: 1rem 0; border-top: 1px solid var(--rule);
                }
                .stk-site-choice { position: relative; }
                .stk-site-symbol { display: flex; position: absolute; inset: 0 auto 0 .625rem; align-items: center; pointer-events: none; }
                .stk-site-symbol svg { width: 1.25rem; height: 1.25rem; }
                .stk-via [role=status] { grid-column: 1/-1; }
                .stk-server-dialog .stk-site-choice select, .stk-server-dialog input[type=text] {
                    width: 100%; color: inherit; background-color: var(--panel-bg); font-size: .875rem;
                    border: 1px solid var(--subtle); border-radius: 6px; height: 2.625rem; padding: 0 .6rem;
                }
                .stk-server-dialog .stk-site-choice select { padding-inline-start: 2.25rem; }
                .stk-server-dialog .cbi-button {
                    flex: none; white-space: normal; text-overflow: clip; overflow-wrap: anywhere;
                    font-size: .875rem; font-weight: 600; min-height: 2.625rem; padding: .375rem .875rem;
                    border: 0; background: var(--accent); color: var(--panel-bg); text-shadow: none; border-radius: 6px;
                }
                .stk-server-dialog .cbi-button:enabled:hover { filter: brightness(.9); }
                .stk-server-dialog .cbi-button:focus-visible { outline-color: var(--accent); }
                .stk-server-dialog .stk-skip-group {
                    display: flex; align-items: center; gap: .6rem; margin: 0; padding: .9rem 0;
                    border-top: 1px solid var(--rule); color: var(--subtle); font-size: .875rem;
                }
                .stk-skip-group .stk-exclude { flex: none; width: 1rem; height: 1rem; accent-color: var(--accent); }
                @media (max-width: 390px) {
                    .stk-reading { gap: .5rem; }
                    .stk-server-dialog .cbi-button { padding-inline: .55rem; }
                }
                @media (max-width: 359px) {
                    .stk-via { grid-template-columns: 1fr; gap: .5rem; }
                    .stk-reading > svg { display: none; }
                }
                .stk-dashboard .stk-test-panel[hidden] { display: none; }
                .stk-dashboard .stk-test-panel {
                    margin-top: 12px; padding: 12px; border: 1px solid var(--stk-border); border-radius: 6px;
                }
                .stk-dashboard .stk-test-bar > button { background: #136d5c; border-color: #136d5c; color: white; }
                .stk-dashboard .stk-test-bar > button:enabled:hover { background: #0e594a; }
                .stk-dashboard .stk-traffic { margin: 7px 0; }
                .stk-dashboard :is(#stk-filter-toggle,#stk-test-toggle):after { content: '⌄'; display: inline-block; margin-left: .5em; }
                .stk-dashboard :is(#stk-filter-toggle,#stk-test-toggle)[aria-expanded=true]:after { transform: rotate(180deg); }
                .stk-dashboard .stk-controls .stk-test-choice { min-height: 34px; box-sizing: border-box; }
                .stk-dashboard .stk-test-choice:has(:checked) { background: rgba(34,134,110,.07); }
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
                .stk-dashboard .stk-recommendation {
                    display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px;
                    margin-top: 10px; padding: 10px 12px; border-radius: 6px; background: rgba(34,134,110,.075);
                }
                .stk-dashboard .stk-recommendation[role=status] { padding-block: 4px; background: none; }
                .stk-dashboard .stk-recommendation > div { flex: 1 1 24rem; overflow-wrap: anywhere; }
                .stk-dashboard .stk-recommendation > div > div { margin-top: 3px; font-size: .9em; }
                .stk-dashboard .stk-card progress, .stk-dashboard .stk-progress progress { display: block; width: min(100%, 24rem); height: .5rem; margin: .4em 0 0; }
                .stk-dashboard .stk-card progress:indeterminate {
                    appearance: none; border: 0; border-radius: .25rem;
                    background: linear-gradient(#22866e, #22866e) center / 32% 100% no-repeat rgba(34, 134, 110, .18);
                }
                .stk-dashboard .stk-card progress::-webkit-progress-bar { background: transparent; }
                .stk-dashboard .stk-card progress:indeterminate::-moz-progress-bar { background: transparent; }
                @media (prefers-reduced-motion: no-preference) {
                    .stk-dashboard .stk-card progress:indeterminate { animation: stk-subscription 1.3s ease-in-out infinite alternate; }
                }
                @media (max-width: 860px) {
                    .stk-dashboard .stk-summary { grid-template-columns: 1fr; gap: 8px; padding: 10px 12px; }
                    .stk-dashboard .stk-summary .stk-subscription {
                        padding: 8px 0 0; border: 0; border-top: 1px solid var(--stk-border);
                    }
                    .stk-dashboard .stk-summary .stk-subscription dt { float: left; margin-right: 10px; line-height: 1.5rem; }
                    .stk-dashboard .stk-summary .stk-subscription dd > strong { font-size: .9rem; }
                    .stk-dashboard .stk-summary .stk-buttons { gap: 0 10px; }
                    .stk-dashboard .stk-summary .stk-sub-actions { gap: 5px; }
                    .stk-dashboard .stk-sub-actions button { padding-inline: 5px; flex: 1 1 auto; }
                    .stk-dashboard .stk-summary .stk-report-link { min-height: 32px; }
                }
                @media (max-width: 700px) {
                    .stk-dashboard :is(#stk-test-toggle,#stk-filter-toggle) { padding-inline: 7px; }
                    .stk-dashboard .stk-current-actions .stk-report-link { font-size: .8rem; }
                    .stk-dashboard .stk-recommendation[role=status] { gap: 0 8px; padding-inline: 0; }
                    .stk-dashboard .stk-section { margin-bottom: 12px; }
                    .stk-dashboard .stk-section:not(.stk-filters-open) #stk-search { display: none; }
                    .stk-dashboard .stk-auto-selection { width: 100%; margin: 0; order: 1; }
                    .stk-dashboard #stk-search, .stk-dashboard #stk-display { order: 2; }
                    .stk-dashboard #stk-display, .stk-dashboard #stk-display label { width: 100%; justify-content: space-between; }
                    .stk-dashboard #stk-display select { width: 60%; }
                    .stk-dashboard .stk-test-panel { padding: 10px; margin-top: 8px; }
                    .stk-dashboard .stk-test-panel .cbi-button { word-break: normal; text-wrap: balance; }
                    .stk-dashboard .stk-test-bar { gap: 6px; }
                    .stk-dashboard .stk-test-bar > :first-child { width: 100%; justify-content: space-between; }
                    .stk-dashboard #stk-test-scope { width: 58%; }
                    .stk-dashboard .stk-controls .stk-test-choice { padding: 4px 6px; flex: 1 1 auto; justify-content: center; }
                    .stk-dashboard .stk-test-bar > button, .stk-dashboard .stk-recommendation > .cbi-button { width: 100%; }
                    .stk-dashboard .cbi-button, .stk-dashboard .stk-controls .stk-test-choice, .stk-dashboard select { min-height: 40px; }
                    .stk-dashboard .stk-auto-help { min-width: 40px; }
                    .stk-dashboard .stk-auto-selection { flex-wrap: nowrap; }
                    .stk-dashboard #stk-search { flex-basis: 100%; }
                    .stk-dashboard .stk-mark { gap: .75rem; }
                }
                @keyframes stk-subscription { from { background-position: left; } to { background-position: right; } }
            `),
            this.summaryPanel,
            ...(this.canWrite ? [this.sitesPanel = E('section', { 'class':'stk-sites', 'aria-label':'Проверка сайтов с роутера' },
                this.siteContent(s))] : []),
            E('section', { 'class': 'stk-section' + (this.showFilters ? ' stk-filters-open' : ''), 'aria-labelledby': 'stk-servers-title' }, [
                E('div', { 'class': 'stk-server-header' }, [
                    E('div', { 'class': 'stk-server-heading' }, [
                        E('h3', { id: 'stk-servers-title' }, 'Серверы'), E('span', {}, String(nodes.length))
                    ]),
                    ...(typeof s.policy?.best_latency_enabled === 'boolean' ? [E('div', { 'class': 'stk-buttons stk-auto-selection' }, [
                        E('label', {}, [E('input', { id: 'stk-auto-selection', type: 'checkbox', checked: s.policy.best_latency_enabled ? true : null,
                            'aria-describedby': autoSpeedIssue ? 'stk-auto-speed-status' : null,
                            disabled: disabled ? true : null, change: event => this.setBestLatency(event.target.checked) }), 'Автоматический выбор сервера']),
                        E('button', { type: 'button', 'class': 'cbi-button stk-auto-help',
                            'aria-label': 'Как работает автоматический выбор сервера', click: () => this.showBestLatencyHelp() }, '?')
                    ])] : []),
                    E('input', { id: 'stk-search', type: 'search', 'aria-label': 'Поиск серверов', placeholder: 'Имя или псевдоним',
                        value: f.query || '', input: search }),
                    E('button', { type:'button', id:'stk-test-toggle', 'class':'cbi-button',
                        'aria-controls':'stk-tests', 'aria-expanded':String(testsOpen), disabled:this.running || null,
                        click:() => { this.showTests = !this.showTests; this.redraw(); }
                    }, !testsOpen && this.tests.speed ? 'Замеры · скорость' : 'Замеры'),
                    E('button', { type: 'button', id: 'stk-filter-toggle', 'class': 'cbi-button',
                        'aria-controls': 'stk-search stk-display stk-filters', 'aria-expanded': String(!!this.showFilters),
                        click: () => { this.showFilters = !this.showFilters; this.redraw(); }
                    }, filtered ? 'Фильтры и вид · есть фильтр' : 'Фильтры и вид'),
                    E('div', { id: 'stk-display', 'class': 'stk-buttons' }, [
                        chooser('stk-view', 'Вид', [['cards', 'Карточки'], ['table', 'Таблица']],
                            this.compact ? 'table' : 'cards', value => { this.compact = value === 'table'; this.redraw(); }),
                        E('label', {}, ['Сортировка', E('select', {
                            id: 'stk-server-sort', 'class': 'cbi-input-select', disabled: this.running || !nodes.length ? true : null,
                            change: event => {
                                this.sortMode = event.target.value;
                                this.redraw();
                            }
                        }, Object.entries(sortModes).map(([mode, label]) =>
                            E('option', { value: mode, selected: this.sortMode === mode ? true : null }, label)))])
                    ])
                ]),
                filterBar,
                ...(autoSpeedIssue ? [E('p', { id: 'stk-auto-speed-status', role: 'status' }, autoSpeedIssue)] : []),
                E('section', { id:'stk-tests', 'class':'stk-test-panel', 'aria-label':'Замеры', hidden:testsOpen ? null : true }, [
                    E('div', { 'class': 'stk-controls stk-test-bar', role: 'group', 'aria-label': 'Параметры проверки' }, [
                        E('label', {}, ['Серверы для замера', E('select', {
                            id: 'stk-test-scope', 'class': 'cbi-input-select', disabled: this.running || this.localBusy ? true : null,
                            change: event => {
                                this.scope = event.target.value;
                                this.scopeMembers = this.scope.startsWith('source-')
                                    ? new Set(scopeServers(nodes, this.scope).map(node => node.id)) : null;
                                launchTests.disabled = testsUnavailable();
                                shortlist.disabled = shortlistUnavailable();
                                if (traffic) dom.content(traffic, [cost()]);
                            }
                        }, [
                            ...(!scopes.has(this.scope) ? [E('option', { value: this.scope, selected: true, disabled: true }, 'Выберите серверы заново')] : []),
                            ...[...scopes].map(([value, label]) => value === 'all' ? allOption :
                                E('option', { value, selected: this.scope === value ? true : null }, [label]))
                        ])]),
                        ...Object.keys(labels).map(kind =>
                            E('label', { 'class': 'stk-test-choice' }, [E('input', { type: 'checkbox', checked: this.tests[kind] ? true : null,
                                disabled: this.running || this.localBusy ? true : null,
                                change: event => { this.tests[kind] = event.target.checked; this.redraw(); } }),
                                kind === 'service' ? serviceName : labels[kind]])),
                        this.running ? button('Остановить', () => this.stopTests(), this.stopping) : launchTests
                    ]),
                    traffic,
                    E('div', { 'class': 'stk-buttons' }, [
                        shortlist,
                        E('small', {}, 'По наименьшей задержке HTTPS GET'),
                        ...(retry.length ? [button('Повторить неудачные замеры', () => this.retryFailed(retry), unavailable('measurement'))] : []),
                        ...(picked.length ? [button('Снять отметки', () => {
                            this.picks.clear(); this.scope = 'all'; this.scopeMembers = null; this.redraw();
                        }, disabled)] : [])
                    ]),
                    ...(picked.length ? [E('p', { 'class': 'stk-picked' }, [
                        'Отмечено ' + picked.length + (hidden ? ' · вне фильтра ' + hidden : '') +
                        (excluded ? ' · исключено ' + excluded : '') + ' · ' + picked.map(labelFor).join(', ')
                    ])] : []),
                    ...(picked.length === 2 ? [comparison()] : []),
                    this.qualityPanel(s, active, unavailable('measurement'))
                ]),
                ...(this.progressPanel ? [this.progressPanel] : []),
                this.recommendationPanel,
                ...(nodes.length && !visible.size ? [E('p', {}, 'По фильтру серверов нет.')] : []),
                nodes.length ? serverSections() :
                    E('div', {}, [
                        E('p', {}, 'Серверов пока нет.'),
                        button('Загрузить серверы из MAIN', () => this.operation('seed'), unavailable('selector'))
                    ]),
                E('div', { 'class': 'stk-history' }, [
                    (this.uptimeReportPanel ??= uptimePanel()), this.statisticsPanel(nodes),
                    this.details('maintenance', 'Обслуживание роутера', [
                        E('div', { 'class': 'stk-buttons' }, [button('Ресурсы и отчёт', () => this.inspect(false)),
                            button('Очистить результаты замеров', () => this.confirmReset(), disabled)])
                    ])
                ])
            ])
        ]);
    },
    render: function(data) {
        this.canWrite = !L.hasViewPermission || L.hasViewPermission();
        this.siteResults = {};
        this.siteJob = null;
        this.via = new Map();
        this.showFilters = false;
        this.showTests = false;
        this.statusRevision = 0;
        this.tests = { latency: true, service: true, speed: false }; this.scope = 'all'; this.openDetails = {}; this.failures = {};
        this.scopeMembers = null;
        this.sortMode = 'subscription'; this.sortSnapshot = null;
        this.localMarksOnly = false;
        this.marks = loadMarks() ?? new Map(); this.picks = new Set(); this.filters = {};
        this.pin = true; this.compact = false; this.retryGroups = [];
        this.statisticsId = data.preferred_id || (data.nodes || []).find(n => n.selected)?.id || (data.nodes || [])[0]?.id || '';
        this.statisticsPeriod = '24h'; this.statisticsData = null; this.statisticsLoading = false; this.statisticsError = false;
        // Keep the dialog outside the polled dashboard so the picker and an unsaved name survive refreshes.
        this.dashboard = E('div');
        this.serverDialog = E('dialog', { 'class':'stk-server-dialog', 'aria-labelledby':'stk-server-name',
            // A text selection started inside can also produce a click on the backdrop.
            pointerdown:event => {
                if (this.inspector) this.inspector.pressedOutside = event.button === 0 && onDialogBackdrop(event);
            },
            click:event => {
                if (this.inspector?.pressedOutside && onDialogBackdrop(event)) event.currentTarget.close();
            },
            cancel:event => {
                if (!this.inspector?.editing) return;
                event.preventDefault();
                this.toggleAlias(this.inspector, false);
            },
            close:() => this.closeServer() });
        this.container = E('div', {}, [this.dashboard, this.serverDialog]);
        this.redraw(data);
        if (typeof window !== 'undefined') {
            const changed = event => {
                if (this.container.isConnected === false) return window.removeEventListener('storage', changed);
                if (this.localMarksOnly || (event.key !== marksKey && event.key !== null)) return;
                this.syncMarks();
                this.redraw(undefined, true);
            };
            window.addEventListener('storage', changed);
        }
        poll.add(async () => {
            if (this.container.isConnected === false || this.running || this.localBusy) return;
            const token = this.batchToken, statusRevision = this.statusRevision;
            try {
                const state = await status('');
                if (!this.running && !this.localBusy && this.batchToken === token && this.statusRevision === statusRevision) this.redraw(state, true);
            } catch (_) { /* Keep the last successful state during a transient RPC failure. */ }
        }, 3);
        return this.container;
    },
    handleSave: null,
    handleSaveApply: null,
    handleReset: null
});

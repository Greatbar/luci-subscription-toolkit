// SPDX-License-Identifier: GPL-2.0-only
// Copyright (C) 2026 LuCI Subscription Toolkit contributors
'use strict';
'require view';
'require form';
'require rpc';
'require ui';

const status = rpc.declare({ object: 'podkop-tools', method: 'status', expect: {} });
const sourceGet = rpc.declare({ object: 'podkop-tools', method: 'source_get', expect: {}, nobatch: true, reject: true });
const source = rpc.declare({ object: 'podkop-tools', method: 'source', params: ['urls'], expect: {} });
const schedule = rpc.declare({ object: 'podkop-tools', method: 'schedule', expect: {} });
const sourceLines = value => String(value || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
function httpsEndpoint(value) {
    if (!/^https:\/\/[^\s@/?#\\]+\//.test(value) || /[\x00-\x20\x7f]/.test(value)) return false;
    try { return !!new URL(value).hostname; } catch (_) { return false; }
}
const optionalEndpoint = (section, value) => !value || httpsEndpoint(value) ? true : 'Укажите HTTPS URL без логина и пароля';
function serverChoices(option, nodes, label) {
    nodes.forEach((node, index) => option.value(node.id, label(node, index)));
    const known = new Set(nodes.map(node => node.id)), load = option.load;
    let missing = 0;
    option.load = async function(section) {
        const value = await load.call(this, section);
        for (const id of [].concat(value ?? [])) {
            if (typeof id !== 'string' || !id || known.has(id)) continue;
            this.value(id, 'Нет в текущем списке №' + (++missing));
            known.add(id);
        }
        return value;
    };
    option.validate = (section, value) => !value || /^[a-f0-9]{64}$/.test(value) ? true : 'Выберите сервер из списка';
}
return view.extend({
    load: async function() {
        const [state, currentSource] = await Promise.all([
            status(),
            L.hasViewPermission?.() === true ? sourceGet().catch(() => null) : null
        ]);
        this.subscriptionUrls = Array.isArray(currentSource?.urls) ? currentSource.urls :
            typeof currentSource?.url === 'string' && currentSource.url ? [currentSource.url] : [];
        this.sourcesReadable = Array.isArray(currentSource?.urls) || typeof currentSource?.url === 'string';
        return state;
    },
    render: function(state) {
        document.addEventListener('uci-applied', () => schedule().catch(() => ui.addNotification(null, E('p', {}, 'Не удалось обновить расписание'), 'warning')), { once: true });
        const m = new form.Map('podkop_tools', 'Subscription Toolkit: настройки');
        const s = m.section(form.NamedSection, 'main', 'tools'); s.anonymous = true;
        let o = s.option(form.Flag, 'enabled', 'Периодические проверки и восстановление выбора при старте'); o.rmempty = false;
        o = s.option(form.TextValue, 'subscription_url', 'URL подписок',
            'Один HTTPS URL на строку, до 8 подписок. Серверы появятся в общем списке после проверки и применения изменений.');
        o.rows = 4;
        o.readonly = !this.sourcesReadable;
        o.cfgvalue = () => this.subscriptionUrls.join('\n');
        o.write = async (section, value) => {
            const urls = sourceLines(value);
            if (!this.sourcesReadable || !urls.length || urls.join('\n') === this.subscriptionUrls.join('\n')) return;
            const result = await source(urls);
            if (result.ok === false) throw new Error(result.error || 'Не удалось сохранить подписку');
            this.subscriptionUrls = urls;
        };
        o.remove = () => {};
        o.validate = function(section, value) {
            const urls = sourceLines(value);
            if (urls.length > 8) return 'Можно указать до 8 подписок';
            if (new Set(urls).size !== urls.length) return 'Каждый URL должен встречаться один раз';
            return urls.every(url => url.length <= 4096 && /^https:\/\/[^\s@/]+\//.test(url) &&
                !/[\x00-\x20\x7f]/.test(url)) ? true : 'Укажите HTTPS URL без пробелов, логина и пароля';
        };
        o = s.option(form.ListValue, 'fetch_hours', 'Интервал проверки подписок');
        [1, 2, 3, 4, 6, 8, 12, 24].forEach(h => o.value(String(h), h + ' ч'));
        o = s.option(form.ListValue, 'health_minutes', 'Интервал проверки доступности');
        [1].forEach(m => o.value(String(m), m + ' мин')); o.default = '1';
        o = s.option(form.Value, 'pending_max_age_hours', 'Срок хранения ожидающей версии, ч', 'По истечении срока роутер удалит ожидающую версию подписки. Подтвердить её вручную без повторной загрузки можно в течение 5 минут после проверки.'); o.datatype = 'range(1,72)'; o.default = '12';
        o = s.option(form.ListValue, 'apply_policy', 'Применение обычных изменений');
        o.value('manual', 'Вручную'); o.value('window', 'Автоматически по расписанию');
        o = s.option(form.Value, 'apply_hour', 'Час применения по времени роутера'); o.datatype = 'range(0,23)'; o.depends('apply_policy', 'window');
        o = s.option(form.Value, 'defer_hours', 'Минимальная отсрочка, ч'); o.datatype = 'range(1,168)'; o.depends('apply_policy', 'window');
        o = s.option(form.Value, 'max_defer_hours', 'Максимальное ожидание серии изменений, ч', 'Укажите срок не меньше минимальной отсрочки. Когда срок истечёт, роутер в ближайший запланированный час загрузит последнюю версию и применит её только после успешной проверки.'); o.datatype = 'range(1,168)'; o.default = '24'; o.depends('apply_policy', 'window');
        o = s.option(form.Flag, 'priority_recovery', 'Восстановление при отказе активного сервера',
            'Отказ подтверждается числом последовательных ошибок и временем. Затем проверяется свежий профиль предпочтительного сервера и резервы. HTTPS-проба не подтверждает работу приложений.'); o.rmempty = false;
        o = s.option(form.DynamicList, 'priority_ids', 'Порядок резервных серверов',
            'Записи с пометкой «Нет в текущем списке» сейчас не участвуют в выборе. Основной выбирается на странице серверов.');
        serverChoices(o, state.nodes || [], node => node.name);
        o = s.option(form.DynamicList, 'automatic_excluded_ids', 'Исключить из автоматического выбора',
            'Эти серверы доступны для ручного выбора и замеров. Номера одноимённых серверов совпадают с номерами на карточках.');
        serverChoices(o, state.nodes || [], (node, index) => `№${index + 1} ${node.name}`);
        o = s.option(form.Flag, 'exclude_ru_automatic', 'Пропускать RU-серверы при автовыборе',
            'Действует для серверов с меткой [RU] или флагом 🇷🇺 в подписке. Ручной выбор в Toolkit остаётся доступен.');
        o.default = '0'; o.rmempty = false;
        o = s.option(form.Flag, 'auto_speed_enabled', 'Учитывать скорость при автовыборе',
            'Требует включить автовыбор на странице серверов. Toolkit сравнивает расчётное время загрузки 1 МиБ у активного сервера и одного кандидата. На замеры уходит до 8 МиБ раз в 30 минут.');
        o.default = '0'; o.rmempty = false;
        o = s.option(form.ListValue, 'auto_select_hour', 'Окно планового автовыбора',
            'В выбранный час по времени роутера допускается одна попытка планового переключения в сутки. При учёте скорости за час можно запустить до двух пар замеров. Аварийное восстановление работает круглосуточно.');
        o.value('anytime', 'В любое время');
        for (let hour = 0; hour < 24; hour++) {
            const label = String(hour).padStart(2, '0');
            o.value(String(hour), label + ':00–' + label + ':59');
        }
        o.default = 'anytime'; o.rmempty = false;
        const numeric = (key, label, value, range, description) => {
            const field = s.option(form.Value, key, label, description);
            field.datatype = range; field.default = value; field.rmempty = false;
            return field;
        };
        numeric('probe_timeout_seconds', 'Таймаут HTTPS-пробы, с', '5', 'range(1,5)');
        numeric('failure_seconds', 'Минимальная длительность отказа, с', '120', 'range(1,86400)');
        numeric('failure_count', 'Ошибок подряд для подтверждения отказа', '3', 'range(1,100)');
        o = s.option(form.Flag, 'latency_enabled', 'Переключение при устойчивой высокой задержке',
            'По умолчанию выключено. При включении резерв должен пройти HTTPS-пробу и улучшить задержку на оба заданных порога.');
        o.default = '0'; o.rmempty = false;
        numeric('latency_threshold_ms', 'Порог задержки, мс', '1000', 'range(1,60000)').depends('latency_enabled', '1');
        numeric('latency_duration_seconds', 'Длительность высокой задержки, с', '300', 'range(1,86400)').depends('latency_enabled', '1');
        for (const [key, label, value, range] of [
            ['improvement_percent', 'Минимальное сокращение времени, %', '20', 'range(0,100)'],
            ['improvement_ms', 'Минимальное сокращение времени, мс', '50', 'range(0,60000)']
        ]) {
            const field = numeric(key, label, value, range, key === 'improvement_ms'
                ? 'Оба порога действуют для задержки, а при сравнении скорости для расчётного времени загрузки 1 МиБ.'
                : undefined);
            if (!state.policy?.best_latency_enabled) field.depends('latency_enabled', '1');
        }
        numeric('cooldown_seconds', 'Пауза между автоматическими переключениями, с', '600', 'range(0,86400)');
        o = s.option(form.Flag, 'failback_enabled', 'Возвращаться к предпочтительному серверу',
            'Возврат после устойчивых успешных HTTPS-проб предпочтительного сервера.'); o.default = '1'; o.rmempty = false;
        numeric('failback_seconds', 'Минимальное время до возврата, с', '600', 'range(1,86400)').depends('failback_enabled', '1');
        numeric('failback_successes', 'Успешных проб перед возвратом', '3', 'range(1,100)').depends('failback_enabled', '1');
        o = s.option(form.Value, 'bootstrap_dns', 'Bootstrap DNS'); o.datatype = 'ip4addr';
        o = s.option(form.Value, 'bootstrap_port', 'Порт Bootstrap DNS'); o.datatype = 'port';
        o = s.option(form.Value, 'health_url', 'URL проверки доступности', 'Сервер должен отвечать HTTP 204 на запросы HTTPS GET и HEAD.');
        o.validate = optionalEndpoint;
        o = s.option(form.Value, 'service_url', 'HTTPS-адрес сервиса', 'До 512 КиБ за 8 с через выбранный VLESS, без перенаправлений. Проверка не охватывает сообщения и звонки.');
        o.default = 'https://web.telegram.org/k/';
        o.validate = (section, value) => httpsEndpoint(value) ? true : 'Нужен HTTPS URL';
        o = s.option(form.Value, 'service_status', 'Ожидаемый HTTP статус'); o.datatype = 'range(200,299)'; o.default = '200';
        o = s.option(form.Value, 'service_content_type', 'Ожидаемый Content-Type'); o.default = 'text/html';
        o = s.option(form.DynamicList, 'service_markers', 'Обязательные фрагменты ответа', 'При смене сервиса укажите фрагменты его ответа.');
        o.default = ['<title>Telegram Web</title>', 'content="https://web.telegram.org/k/"', '<script type="module"']; o.rmempty = false;
        o = s.option(form.Value, 'speed_url', 'URL для проверки загрузки',
            'HTTPS, несжимаемые данные, без редиректов. {bytes} заменяется лимитом объёма. При автовыборе ответ без {bytes} должен укладываться в лимит замера, максимум 4 МиБ.');
        o.validate = optionalEndpoint;
        o = s.option(form.Value, 'speed_bytes', 'Лимит загрузки, байт'); o.datatype = 'range(262144,16777216)';
        o = s.option(form.Value, 'speed_seconds', 'Лимит времени загрузки, с'); o.datatype = 'range(2,15)';
        o = s.option(form.Value, 'ping_ip', 'IPv4 для пинга', 'Для ручной диагностики канала. ICMP-пакеты отправляются с роутера напрямую.');
        o.datatype = 'ip4addr'; o.default = '1.1.1.1';
        o = s.option(form.Value, 'upload_url', 'URL для проверки отдачи',
            'Необязательно. Укажите HTTPS-сервис, принимающий POST с тестовыми данными. Отправка до 1 МиБ на маршрут требует подтверждения при каждом запуске.');
        o.validate = optionalEndpoint;
        return m.render();
    }
});

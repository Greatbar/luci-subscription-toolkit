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
    option.placeholder = 'Выберите сервер';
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

function addHours(field) {
    for (let hour = 0; hour < 24; hour++) {
        const label = String(hour).padStart(2, '0');
        field.value(String(hour), label + ':00–' + label + ':59');
    }
}

function showWhen(field, key, value = '1') {
    field.retain = true;
    field.depends(key, value);
}

// Keep one LuCI section for dependencies, validation and reset.
function groupSettings(section) {
    const groups = {
        subscription_url: 'Подписки',
        pending_max_age_hours: 'Применение изменений',
        priority_recovery: 'Восстановление связи',
        automatic_excluded_ids: 'Автовыбор',
        latency_enabled: 'Переключение серверов',
        bootstrap_dns: 'DNS и доступность',
        service_url: 'Проверка сервиса',
        speed_url: 'Проверка скорости',
        ping_ip: 'Диагностика канала'
    };
    const renderOptions = section.renderOptions;
    section.renderOptions = async function(tab, id) {
        const fields = await renderOptions.call(this, tab, id);
        for (const field of Array.from(fields.children)) {
            const heading = groups[field.dataset.name];
            if (heading) field.before(E('h3', { 'class': 'stk-group-title' }, heading));
            if (field.dataset.name === 'latency_enabled')
                field.after(E('p', { 'class': 'stk-recovery-off' },
                    'При выключенном восстановлении связи отключены переключение при высокой задержке и возврат к предпочтительному серверу.'));
        }
        fields.prepend(E('style', {}, `
            #cbi-podkop_tools .cbi-value:not(.hidden) + .stk-recovery-off { display: none; }
            #cbi-podkop_tools .stk-group-title {
                margin: 22px 0 12px; padding: 12px 0 0;
                border-top: 1px solid color-mix(in srgb, currentColor 20%, transparent);
                font-size: 1.3em; line-height: 1.35; color: inherit;
                text-transform: none; letter-spacing: normal;
            }
            #cbi-podkop_tools .stk-group-title:first-of-type {
                margin-top: 12px; padding-top: 0; border-top: 0;
            }
            #cbi-podkop_tools .cbi-value:not(.hidden) {
                display: grid; grid-template-columns: min(36%, 320px) minmax(0, 1fr);
                gap: 4px 16px; align-items: baseline; margin: 0 0 10px;
            }
            #cbi-podkop_tools .cbi-value-title {
                width: auto; padding: 0; text-align: left; text-wrap: balance; line-height: 1.4;
            }
            #cbi-podkop_tools .cbi-value-field { min-width: 0; margin: 0; }
            #cbi-podkop_tools .cbi-value-description {
                max-width: 72ch; margin-top: 4px; line-height: 1.45; overflow-wrap: anywhere;
            }
            #cbi-podkop_tools [data-name$="_url"] .cbi-value-field > div:first-child,
            #cbi-podkop_tools .cbi-dynlist { width: min(100%, 36rem); }
            #cbi-podkop_tools [data-name$="_url"] textarea,
            #cbi-podkop_tools [data-name$="_url"] input {
                box-sizing: border-box; min-width: 0; width: 100%;
            }
            #cbi-podkop_tools .cbi-checkbox input[type="checkbox"] { width: 18px; height: 18px; }
            #cbi-podkop_tools .cbi-dynlist > .item > span { overflow-wrap: anywhere; white-space: normal; }
            @media (max-width: 680px) {
                #cbi-podkop_tools .cbi-value:not(.hidden) {
                    grid-template-columns: minmax(0, 1fr); border: 0; padding: 0;
                }
                #cbi-podkop_tools .cbi-value-title { font-weight: 600; }
                #cbi-podkop_tools .cbi-value:not(.hidden)[data-widget="CBI.Value"]:not([data-name$="_url"], [data-name="bootstrap_dns"], [data-name="ping_ip"], [data-name="service_content_type"]) {
                    grid-template-columns: minmax(0, 1fr) 100px; align-items: center;
                }
                #cbi-podkop_tools .cbi-value:not(.hidden)[data-widget="CBI.FlagValue"] {
                    grid-template-columns: minmax(0, 1fr) auto; align-items: center;
                }
                #cbi-podkop_tools .cbi-value-field { display: contents; }
                #cbi-podkop_tools .cbi-value-description { grid-column: 1 / -1; margin-top: 0; }
                #cbi-podkop_tools .cbi-value-field input,
                #cbi-podkop_tools .cbi-value-field select { max-width: 100%; }
            }
        `));
        return fields;
    };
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
        const m = new form.Map('podkop_tools', 'Настройки');
        const s = m.section(form.NamedSection, 'main', 'tools'); s.anonymous = true;
        groupSettings(s);

        const url = s.option(form.TextValue, 'subscription_url', 'URL подписок',
            'До 8 HTTPS-адресов, по одному на строку. Пустое поле сохранит текущие адреса. Серверы появятся в общем списке после проверки и применения изменений.');
        url.rows = 4;
        url.readonly = !this.sourcesReadable;
        url.cfgvalue = () => this.subscriptionUrls.join('\n');
        url.write = async (section, value) => {
            const urls = sourceLines(value);
            if (!this.sourcesReadable || !urls.length || urls.join('\n') === this.subscriptionUrls.join('\n')) return;
            const result = await source(urls);
            if (result.ok === false) throw new Error(result.error || 'Не удалось сохранить подписку');
            this.subscriptionUrls = urls;
        };
        url.remove = () => {};
        url.validate = function(section, value) {
            const urls = sourceLines(value);
            if (urls.length > 8) return 'Можно указать до 8 подписок';
            if (new Set(urls).size !== urls.length) return 'Каждый URL должен встречаться один раз';
            return urls.every(url => url.length <= 4096 && /^https:\/\/[^\s@/]+\//.test(url) &&
                !/[\x00-\x20\x7f]/.test(url)) ? true : 'Укажите HTTPS URL без пробелов, логина и пароля';
        };
        // LuCI normally parses all fields in parallel. The URL RPC commits immediately.
        s.parse = async function() {
            const fields = this.children.filter(field => field !== url);
            await Promise.all(fields.map(field => field.parse(this.section)));
            await url.parse(this.section);
        };

        let o = s.option(form.Flag, 'enabled', 'Автоматические проверки',
            'При запуске роутер проверяет выбор сервера в Podkop для MAIN с учётом исключений.'); o.rmempty = false;
        o = s.option(form.ListValue, 'fetch_hours', 'Интервал проверки подписок');
        [1, 2, 3, 4, 6, 8, 12, 24].forEach(h => o.value(String(h), h + ' ч'));
        o = s.option(form.ListValue, 'health_minutes', 'Интервал основной проверки доступности');
        o.value('1', '1 мин'); o.default = '1';
        o = s.option(form.Flag, 'telegram_enabled', 'Уведомления в Telegram',
            'Об отказах, смене сервера и сбоях подписки. Задайте реквизиты по SSH в /etc/podkop-tools/telegram.json. Владелец root, права 0600.');
        o.default = '0'; o.rmempty = false;
        o = s.option(form.Value, 'pending_max_age_hours', 'Срок хранения ожидающей версии, ч',
            'По истечении срока роутер удалит ожидающую версию подписки. Подтвердить её вручную без повторной загрузки можно в течение 5 минут после проверки.');
        o.datatype = 'range(1,72)'; o.default = '12';

        o = s.option(form.ListValue, 'apply_policy', 'Как применять изменения');
        o.value('manual', 'Вручную'); o.value('window', 'По расписанию');
        o = s.option(form.ListValue, 'apply_hour', 'Окно применения по времени роутера');
        addHours(o);
        o.default = '3'; o.rmempty = false;
        const validHour = value => /^(?:[01]?[0-9]|2[0-3])$/.test(value);
        const checkHourDepends = o.checkDepends;
        o.checkDepends = function(section) {
            // The scheduler checks the existing hour even in manual mode.
            return !validHour(this.cfgvalue(section) ?? this.default) || checkHourDepends.call(this, section);
        };
        const hourWidget = o.renderWidget;
        o.renderWidget = function(section, index, value) {
            // Accept zero-padded hours without silently selecting midnight for invalid data.
            const saved = value ?? this.default;
            const hour = validHour(saved) ? String(Number(saved)) : '';
            this.description = hour ? '' : 'Исправьте сохранённый час. Роутер проверяет его и в ручном режиме.';
            const widget = hourWidget.call(this, section, index, hour);
            if (!hour) widget.querySelector('select').selectedIndex = -1;
            return widget;
        };
        o.validate = (section, value) => validHour(value) ? true : 'Выберите час от 0 до 23';
        showWhen(o, 'apply_policy', 'window');
        const minimum = s.option(form.Value, 'defer_hours', 'Минимальная отсрочка, ч');
        minimum.datatype = 'range(1,168)'; showWhen(minimum, 'apply_policy', 'window');
        o = s.option(form.Value, 'max_defer_hours', 'Максимальное ожидание, ч',
            'Срок отсчитывается с первого изменения. В ближайшее окно после этого срока роутер загрузит свежую версию и применит её только после успешной проверки.');
        o.datatype = 'range(1,168)'; o.default = '24'; showWhen(o, 'apply_policy', 'window');
        o.validate = (section, value) => Number(value || 24) >= Number(minimum.formvalue(section) || 6) ? true :
            'Максимальное ожидание должно быть не меньше минимальной отсрочки';

        o = s.option(form.Flag, 'priority_recovery', 'Восстанавливать связь при отказе',
            'После серии ошибок роутер проверит предпочтительный сервер, затем резервные.'); o.default = '1'; o.rmempty = false;
        o = s.option(form.Flag, 'fast_recovery', 'Быстрое восстановление',
            'При включённых автоматических проверках роутер проверяет активный сервер каждые 15 с. Это увеличивает расход трафика. После 3 ошибок подряд примерно за 30 с роутер подтвердит отказ отдельной пробой и первым проверит сохранённый резерв. При рабочем резерве цель — восстановить связь за 30–60 с. Плановый возврат возможен через 1 час.');
        o.default = '0'; o.rmempty = false; showWhen(o, 'priority_recovery');
        o = s.option(form.DynamicList, 'priority_ids', 'Порядок резервных серверов',
            'Записи с пометкой «Нет в текущем списке» сейчас не участвуют в выборе. Основной выбирается на странице серверов.');
        serverChoices(o, state.nodes || [], node => node.name);
        const numeric = (key, label, value, min, max, description) => {
            const field = s.option(form.Value, key, label, description);
            field.datatype = `and(uinteger,range(${min},${max}))`; field.default = value; field.rmempty = false;
            // Health also reads stored limits for inactive rules. Keep invalid values editable.
            const depends = field.checkDepends;
            field.checkDepends = function(section) {
                const saved = this.cfgvalue(section) ?? this.default;
                return !/^[0-9]+$/.test(saved) || Number(saved) < min || Number(saved) > max ||
                    depends.call(this, section);
            };
            return field;
        };
        numeric('probe_timeout_seconds', 'Таймаут HTTPS-пробы, с', '5', 1, 5);
        const standardRecovery = { priority_recovery: '1', fast_recovery: '0' };
        showWhen(numeric('failure_seconds', 'Минимальная длительность отказа, с', '120', 1, 86400), standardRecovery);
        showWhen(numeric('failure_count', 'Порог ошибок подряд', '3', 1, 100), standardRecovery);

        o = s.option(form.DynamicList, 'automatic_excluded_ids', 'Исключить из автоматического выбора',
            'Эти серверы доступны для ручного выбора и замеров. Номера одноимённых серверов совпадают с номерами на карточках.');
        serverChoices(o, state.nodes || [], (node, index) => `№${index + 1} ${node.name}`);
        o = s.option(form.Flag, 'exclude_ru_automatic', 'Пропускать RU-серверы при автовыборе',
            'Действует для серверов с меткой [RU] или флагом 🇷🇺 в подписке. Ручной выбор в Toolkit остаётся доступен.');
        o.default = '0'; o.rmempty = false;
        o = s.option(form.Flag, 'stability_enabled', 'Учитывать стабильность',
            'Для недельной оценки нужно 20 проб HTTPS. Если за последние сутки есть хотя бы 8 проб, сутки и неделя учитываются поровну. В каждом периоде нужны пробы в 3 разных часах. Штраф за ошибки до 50 %. После подтверждённого обрыва роутер отложит плановый возврат на 1 час. Для аварийного переключения сервер останется доступен.');
        o.default = '0'; o.rmempty = false;
        o = s.option(form.Flag, 'quarantine_enabled', 'Карантин нестабильных серверов',
            'После подтверждённого обрыва пауза перед плановым возвратом составляет минимум 1 час. После трёх ошибок HTTPS подряд за 6 ч сервер пропускается при плановом выборе на 6 ч. При повторе в течение суток пауза увеличивается до 12 ч, затем до 24 ч. Ручной выбор и восстановление связи доступны.');
        o.default = '0'; o.rmempty = false;
        o = s.option(form.Flag, 'auto_speed_enabled', 'Учитывать скорость при автовыборе',
            'Включите автовыбор на странице серверов. По умолчанию сравнивается одна пара серверов, до 8 МиБ раз в 30 минут.');
        o.default = '0'; o.rmempty = false;
        o = s.option(form.Flag, 'auto_speed_full', 'Проверять все разрешённые серверы',
            'Раз в сутки вместо проверки одной пары. Лидер и активный сервер проходят повторный замер перед переключением.');
        o.default = '0'; o.rmempty = false; showWhen(o, 'auto_speed_enabled');
        o = s.option(form.ListValue, 'auto_speed_mib', 'Лимит одного скачивания',
            'При 26 серверах и лимите 4 МиБ за полный проход с перепроверкой расходуется до 112 МиБ без учёта служебного трафика. Меньший общий лимит загрузки имеет приоритет.');
        for (const mib of [1,2,4]) o.value(String(mib), mib + ' МиБ');
        o.default = '4'; o.rmempty = false; showWhen(o, 'auto_speed_full');
        o = s.option(form.ListValue, 'auto_select_hour', 'Окно планового автовыбора',
            'В выбранный час по времени роутера допускается одна попытка планового переключения в сутки. Аварийное восстановление работает круглосуточно.');
        o.value('anytime', 'В любое время');
        addHours(o);
        o.default = 'anytime'; o.rmempty = false;
        o = s.option(form.Flag, 'verify_switch_enabled', 'Вернуть прежний сервер при ухудшении связи',
            'Если через 15 минут связь ухудшится, роутер перепроверит оба сервера и сможет один раз вернуть прежний до конца выбранного часа. В режиме «В любое время» возврат отключён.');
        o.default = '0'; o.rmempty = false;

        o = s.option(form.Flag, 'latency_enabled', 'Переключать при высокой задержке',
            'Резерв должен пройти HTTPS-пробу и снизить задержку на оба заданных порога.');
        o.default = '0'; o.rmempty = false; showWhen(o, 'priority_recovery');
        showWhen(numeric('latency_threshold_ms', 'Порог задержки, мс', '1000', 1, 60000), 'latency_enabled');
        showWhen(numeric('latency_duration_seconds', 'Время выше порога, с', '300', 1, 86400), 'latency_enabled');
        for (const [key, label, value, min, max] of [
            ['improvement_percent', 'Минимальное сокращение времени, %', '20', 0, 100],
            ['improvement_ms', 'Минимальное сокращение времени, мс', '50', 0, 60000]
        ]) {
            const field = numeric(key, label, value, min, max, key === 'improvement_ms'
                ? 'Оба порога действуют для задержки, а при сравнении скорости для расчётного времени загрузки 1 МиБ.'
                : undefined);
            if (!state.policy?.best_latency_enabled) showWhen(field, 'latency_enabled');
        }
        const cooldown = numeric('cooldown_seconds', 'Пауза между автопереключениями, с', '600', 0, 86400);
        if (!state.policy?.best_latency_enabled) showWhen(cooldown, 'priority_recovery');
        o = s.option(form.Flag, 'failback_enabled', 'Возвращаться к предпочтительному серверу');
        o.default = '1'; o.rmempty = false; showWhen(o, 'priority_recovery');
        showWhen(numeric('failback_seconds', 'Ожидание перед возвратом, с', '600', 1, 86400), 'failback_enabled');
        showWhen(numeric('failback_successes', 'Успешных проб для возврата', '3', 1, 100), 'failback_enabled');

        o = s.option(form.Value, 'bootstrap_dns', 'Адрес Bootstrap DNS'); o.datatype = 'ip4addr';
        o = s.option(form.Value, 'bootstrap_port', 'Порт Bootstrap DNS'); o.datatype = 'port';
        o = s.option(form.Value, 'health_url', 'URL проверки доступности', 'Ожидается ответ HTTP 204 на запросы HTTPS GET и HEAD. При подтверждённом обрыве роутер отправляет сюда дополнительный GET по системному маршруту без явного прокси. Эта проба не проверяет работу приложений.');
        o.validate = optionalEndpoint;

        o = s.option(form.Value, 'service_url', 'HTTPS-адрес сервиса', 'До 512 КиБ за 8 с через выбранный VLESS, без перенаправлений. Проверка не охватывает сообщения и звонки.');
        o.default = 'https://web.telegram.org/k/';
        o.validate = (section, value) => httpsEndpoint(value) ? true : 'Нужен HTTPS URL';
        o = s.option(form.Value, 'service_status', 'Ожидаемый код HTTP'); o.datatype = 'range(200,299)'; o.default = '200';
        o = s.option(form.Value, 'service_content_type', 'Ожидаемый Content-Type'); o.default = 'text/html';
        o = s.option(form.DynamicList, 'service_markers', 'Обязательные фрагменты ответа', 'При смене сервиса проверьте код HTTP, Content-Type и фрагменты ответа.');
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

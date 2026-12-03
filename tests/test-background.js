const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src');

function event() {
    const listeners = [];
    return { addListener(fn) { listeners.push(fn); }, fire(...args) { return listeners.map(fn => fn(...args)); } };
}

function loadBackground(initialStorage = {}, fetchImpl = () => Promise.reject(new Error('offline')), options = {}) {
    const storage = { ...initialStorage };
    const sent = [];
    const openedTabs = [];
    const injected = [];
    const insertedCSS = [];
    const events = {
        message: event(), notificationClicked: event(), installed: event(), startup: event(), alarm: event(),
        tabUpdated: event(), tabCreated: event(), tabActivated: event(), command: event(),
        navigationCompleted: event(), historyUpdated: event()
    };
    const chrome = {
        runtime: {
            getManifest: () => ({ version: '0.7.1' }), lastError: null,
            onMessage: events.message, onInstalled: events.installed, onStartup: events.startup
        },
        storage: { local: {
            get(keys, callback) {
                if (keys === null) return callback({ ...storage });
                const list = Array.isArray(keys) ? keys : [keys];
                callback(Object.fromEntries(list.filter(key => key in storage).map(key => [key, storage[key]])));
            },
            set(values, callback) {
                if (options.storageFailure && values.operatorRates) {
                    chrome.runtime.lastError = { message: 'Storage unavailable' };
                    if (callback) callback();
                    chrome.runtime.lastError = null;
                    return;
                }
                Object.assign(storage, values); if (callback) callback();
            }
        } },
        permissions: {
            contains(_request, callback) { callback(loadBackground.permissionGranted); },
            request(_request, callback) { callback(loadBackground.permissionGranted); }
        },
        notifications: { create() {}, onClicked: events.notificationClicked },
        tabs: {
            onUpdated: events.tabUpdated, onCreated: events.tabCreated, onActivated: events.tabActivated,
            sendMessage(tabId, message, target, callback) {
                if (typeof target === 'function') { callback = target; target = {}; }
                sent.push({ tabId, message, target });
                const response = options.pingResponse ? options.pingResponse(target || {}) : null;
                if (options.firefox) return response ? Promise.resolve(response) : Promise.reject(new Error('No receiver'));
                if (callback) callback(response);
            },
            create(details) { openedTabs.push(details); }, get(_id, callback) { callback(null); }, query(_query, callback) { callback(loadBackground.queriedTabs); }
        },
        scripting: {
            executeScript(details, callback) { injected.push(details); if (callback) callback(); return Promise.resolve(); },
            insertCSS(details) { insertedCSS.push(details); return Promise.resolve(); }
        },
        alarms: { create() {}, onAlarm: events.alarm },
        commands: { onCommand: events.command },
        action: { setBadgeText() {}, setBadgeBackgroundColor() {} }
    };
    chrome.webNavigation = { onCompleted: events.navigationCompleted, onHistoryStateUpdated: events.historyUpdated };
    const context = { chrome, fetch: fetchImpl, console: { log() {}, error() {} }, setTimeout, clearTimeout, URL, Uint8Array, Date, AbortController };
    if (options.firefox) context.browser = chrome;
    if (options.setup) options.setup(chrome, context);
    context.self = context;
    vm.createContext(context);
    context.importScripts = (...files) => files.forEach(file => vm.runInContext(fs.readFileSync(path.join(SRC, file), 'utf8'), context, { filename: file }));
    context.importScripts('background.js');

    function message(payload, sender = {}) {
        return new Promise(resolve => {
            let answered = false;
            const result = events.message.fire(payload, sender, value => { answered = true; resolve(value); })[0];
            if (result !== true) queueMicrotask(() => { if (!answered) resolve(undefined); });
        });
    }
    return { storage, sent, openedTabs, injected, insertedCSS, events, message, Utils: context.Utils };
}
loadBackground.permissionGranted = false;
loadBackground.queriedTabs = [];

async function run() {
    let app = loadBackground();
    assert.strictEqual((await app.message({ action: 'getCurrencyRates' })).USD, undefined, 'new installs never receive fabricated USD504 defaults');
    let response = await app.message({ action: 'validateDomain', pattern: 'https://*.example.com/*' });
    assert.strictEqual(response.valid, true);
    assert.strictEqual(response.pattern, 'https://*.example.com/*');
    assert.strictEqual(response.origin, 'https://*.example.com/*');
    assert.strictEqual((await app.message({ action: 'validateDomain', pattern: '*://*.example.com/*' })).origin, 'https://*.example.com/*', 'an address without a scheme asks for https only');
    for (const pattern of ['http://*.example.com/*', 'file://*/*', '*://*/*', 'https://*/*']) {
        assert.strictEqual((await app.message({ action: 'validateDomain', pattern })).valid, false, pattern + ' cannot be added');
    }
    assert.strictEqual((await app.message({ action: 'validateDomain', pattern: '*://example.com.evil[/*' })).valid, false);
    assert.strictEqual((await app.message({ action: 'requestOptionalPermission', origin: '*://evil[/*' })).granted, false);

    response = await app.message({ action: 'addDomain', domain: { pattern: 'https://*.example.com/*', siteId: 'fstravel' } });
    assert.strictEqual(response.success, false);
    assert.strictEqual(response.code, 'permission_required');
    assert.strictEqual(response.origin, 'https://*.example.com/*');
    assert.strictEqual(app.storage.customDomains, undefined);

    loadBackground.permissionGranted = true;
    app = loadBackground();
    response = await app.message({ action: 'addDomain', domain: { pattern: 'https://*.example.com/*', siteId: 'fstravel' } });
    assert.strictEqual(response.success, true);
    assert.strictEqual(JSON.stringify(app.storage.customDomains), JSON.stringify([{ pattern: 'https://*.example.com/*', siteId: 'fstravel' }]));

    app = loadBackground({ customDomains: [{ pattern: '*://*.example.com/*', siteId: 'fstravel' }] });
    app.events.tabUpdated.fire(1, { status: 'complete' }, { url: 'https://example.com.evil/path' });
    assert.strictEqual(app.sent.length, 0, 'wildcard domain must not match hostname suffix attacks');
    app.events.tabUpdated.fire(2, { status: 'complete' }, { url: 'https://sub.example.com/path' });
    assert.strictEqual(app.sent.length, 1, 'valid subdomain should match');
    app.events.tabUpdated.fire(3, { status: 'complete' }, { url: 'http://sub.example.com/path' });
    assert.strictEqual(app.sent.length, 1, 'an address saved by an older version does not reach http pages');

    app = loadBackground();
    for (const url of [
        'https://b2b.fstravel.asia/bron',
        'https://b2b.fstravel.com/bron',
        'https://b2b.fstravel.kz/bron',
        'https://b2b.fstravel.by/bron'
    ]) app.events.tabUpdated.fire(1, { status: 'complete' }, { url });
    assert.strictEqual(app.sent.length, 4, 'all Fstravel and FUN&SUN B2B domains are recognized');
    app.events.tabUpdated.fire(1, { status: 'complete' }, { url: 'http://b2b.fstravel.kz/bron' });
    assert.strictEqual(app.sent.length, 4, 'operator page opened over http is left alone');

    app = loadBackground();
    app.events.tabUpdated.fire(7, { url: 'https://b2b.fstravel.kz/bron' }, { url: 'https://b2b.fstravel.kz/bron' });
    assert.strictEqual(app.sent.length, 1, 'supported SPA navigation triggers injection check before complete status');
    app.events.historyUpdated.fire({ tabId: 7, frameId: 0, url: 'https://b2b.fstravel.kz/edit_tourist' });
    assert.strictEqual(app.sent.length, 2, 'webNavigation retries injection after SPA history update');
    app.events.navigationCompleted.fire({ tabId: 7, frameId: 4, url: 'https://b2b.fstravel.kz/bron' });
    assert.strictEqual(app.injected.at(-1).target.frameIds[0], 4, 'late form iframe gets frame-specific injection');

    for (const firefox of [false, true]) {
        app = loadBackground({}, undefined, {
            firefox, pingResponse: target => target.frameId === 0 ? null : { pong: true }
        });
        app.events.tabUpdated.fire(21, { status: 'complete' }, { url: 'https://b2b.fstravel.kz/bron' });
        await Promise.resolve();
        await Promise.resolve();
        assert.strictEqual(app.sent[0].target.frameId, 0, 'ping must target main frame, not any ready iframe');
        assert.strictEqual(app.injected.length, 1, 'a ready sibling iframe must not prevent top document injection');
        assert.strictEqual(app.injected[0].target.tabId, 21);
        assert.strictEqual(app.insertedCSS.length, 1, 'callback and Promise injection both insert CSS');
        app.events.navigationCompleted.fire({ tabId: 21, frameId: 4, url: 'https://b2b.fstravel.kz/bron' });
        await Promise.resolve();
        assert.strictEqual(app.insertedCSS.at(-1).target.frameIds[0], 4, 'iframe CSS uses the same frame target on Chrome and Firefox');

        app = loadBackground({}, undefined, { firefox, pingResponse: () => ({ pong: true }) });
        app.events.tabUpdated.fire(22, { status: 'complete' }, { url: 'https://b2b.fstravel.kz/bron' });
        await Promise.resolve();
        assert.strictEqual(app.injected.length, 0, 'a ready main document is not injected twice');
    }

    loadBackground.queriedTabs = [{ id: 8, url: 'https://b2b.fstravel.by/bron' }];
    app = loadBackground();
    response = await app.message({ action: 'ensureActiveTab' });
    assert.strictEqual(response.success, true);
    assert.strictEqual(app.sent.length, 1, 'opening popup retries injection in active supported tab');
    loadBackground.queriedTabs = [];

    loadBackground.queriedTabs = [{ id: 9, url: 'https://b2b.fstravel.asia/bron' }];
    app = loadBackground();
    app.events.installed.fire({ reason: 'update' });
    assert.strictEqual(app.sent.length, 1, 'extension update checks already-open supported tabs');
    loadBackground.queriedTabs = [];

    app = loadBackground({
        language: 'ru', autoFill: true, rateSource: 'nbkz', customDomains: [],
        defaultEmail: 'owner@example.com', defaultPhone: '+77000000000', credentials: { password: 'secret' },
        touristTemplates: [{ iin: '900115499990' }], fillHistory: [{ name: 'Secret Person' }]
    });
    response = await app.message({ action: 'exportSettings' });
    assert.deepStrictEqual(Object.keys(response.data).sort(), ['autoFill', 'defaultEmail', 'defaultPhone', 'language', 'rateSource']);

    app = loadBackground();
    response = await app.message({ action: 'importSettings', settings: { data: {
        language: 'en', autoFill: true, defaultEmail: 'owner@example.com', operatorCreds: { password: 'secret' },
        touristTemplates: [{ iin: '900115499990' }], customDomains: [{ pattern: '*://*.example.com/*', siteId: 'fstravel' }]
    } } });
    assert.strictEqual(response, undefined);
    assert.deepStrictEqual(Object.keys(app.storage), [], 'settings cannot be imported by a message, without the confirmation in the popup');

    app = loadBackground({ fillHistory: [{
        timestamp: Date.now(), site: 'fstravel', name: 'DUMMY SARAH', passport: 'N11223344',
        iin: '900115499990', birthDate: '15.01.1990', success: true, warnings: []
    }] });
    assert.strictEqual(app.storage.fillHistory[0].name, 'D*** S***', 'existing history is migrated on worker start');

    // A spreadsheet must see eight cells in every row, whatever the text and the date format of the locale.
    app = loadBackground({ fillHistory: [
        { timestamp: Date.now(), site: 'fstravel', name: 'DUMMY SARAH', passport: 'N11223344', iin: '900115499990', birthDate: '15.01.1990',
            success: false, warnings: ['Check "IIN", birth date', 'two\nlines'] },
        { timestamp: Date.now(), site: 'joinup', name: 'DUMMY SARAH', passport: 'N11223344', iin: '900115499990', birthDate: '15.01.1990', success: true, warnings: ['line one\nline two'] }
    ] });
    const csvRows = [];
    (await app.message({ action: 'exportCSV' })).csv.replace(/^\uFEFF/, '').replace(/(?:"((?:[^"]|"")*)"|([^",\n]*))(,|\n|$)/g, function(all, quoted, plain, end, offset, text) {
        if (!csvRows.length || csvRows.at(-1).done) csvRows.push({ cells: [] });
        csvRows.at(-1).cells.push(quoted === undefined ? plain : quoted.replace(/""/g, '"'));
        csvRows.at(-1).done = end !== ',';
        return all;
    });
    const csvTable = csvRows.map(row => row.cells).filter(cells => cells.join('') !== '');
    assert.deepStrictEqual(csvTable.map(cells => cells.length), [8, 8, 8], 'every CSV row has the eight cells of the header');
    assert.deepStrictEqual(csvTable[0], ['Date', 'Site', 'Name', 'Passport', 'IIN', 'BirthDate', 'Success', 'Warnings']);
    assert.deepStrictEqual(csvTable[1].slice(1), ['fstravel', 'D*** S***', '*****3344', '********9990', '**.**.1990', 'NO', 'Check "IIN", birth date; two\nlines'],
        'commas, quotes and line breaks of a warning stay inside its cell');
    assert.deepStrictEqual(csvTable[1][0], new Date(app.storage.fillHistory[0].timestamp).toLocaleString(), 'the date keeps its comma and stays one cell');
    assert.deepStrictEqual(csvTable[2].slice(1), ['joinup', 'D*** S***', '*****3344', '********9990', '**.**.1990', 'YES', 'line one\nline two'],
        'a line break alone is enough to quote the cell');

    const oldTimestamp = Date.now() - 31 * 24 * 60 * 60 * 1000;
    app = loadBackground({ fillHistory: [{ timestamp: oldTimestamp, name: 'Old Name', passport: 'N00000000', iin: '000000000000' }] });
    await app.message({ action: 'logFillOperation', data: {
        site: 'fstravel', surname: 'DUMMY', name: 'SARAH', number: 'N11223344', iin: '900115499990',
        birthDate: '15.01.1990', success: true, warnings: []
    } });
    assert.strictEqual(app.storage.fillHistory.length, 1, 'history expires after 30 days');
    assert.strictEqual(app.storage.fillHistory[0].name, 'D*** S***');
    assert.strictEqual(app.storage.fillHistory[0].passport, '*****3344');
    assert.strictEqual(app.storage.fillHistory[0].iin, '********9990');
    assert.strictEqual(app.storage.fillHistory[0].birthDate, '**.**.1990');

    app = loadBackground();
    app.events.notificationClicked.fire('passport-autofill-update');
    assert.strictEqual(JSON.stringify(app.openedTabs), JSON.stringify([{ url: 'https://github.com/mansur54321/passport-autofill/releases' }]));
    app.events.notificationClicked.fire('unrelated');
    assert.strictEqual(app.openedTabs.length, 1);

    const fetchedUrls = [];
    app = loadBackground({}, url => {
        fetchedUrls.push(url);
        return Promise.resolve({ ok: true, text: () => Promise.resolve('<html>no rates</html>') });
    });
    response = await app.message({ action: 'fetchCurrencyRates', source: 'kompastour' });
    assert.strictEqual(response.success, false);
    assert.strictEqual(response.rates.USD, undefined, 'failed HTML parse never invents a rate');
    assert.strictEqual(response.rates.source, 'kompastour');
    assert.strictEqual(response.rates.stale, true);
    assert.strictEqual(fetchedUrls.length, 1, 'operator failure never falls back to another provider');
    assert.strictEqual(app.storage.rateSource, undefined, 'fetch cannot silently change selected source');

    const funsunRequests = [];
    const funsun = loadBackground({}, url => {
        funsunRequests.push(url);
        return Promise.resolve({ ok: true, text: () => Promise.resolve('<div class="currency-row-block">1 USD = 463 KZT</div>') });
    });
    const funsunResponse = await funsun.message({ action: 'fetchCurrencyRates', source: 'fstravel' });
    assert.deepStrictEqual(funsunRequests, ['https://b2b.fstravel.com/'], 'FUN&SUN fetch uses the current .com agent portal, not .asia');
    assert.strictEqual(funsunResponse.success, true);
    assert.strictEqual(funsunResponse.rates.sourceUrl, 'https://b2b.fstravel.com/');
    assert.strictEqual(funsunResponse.rates.USD, 463);

    app = loadBackground({ currencyRates: { USD: 504, EUR: 598, source: 'nbkz', date: '01.01.2026' } });
    assert.strictEqual((await app.message({ action: 'getCurrencyRates', source: 'nbkz' })).USD, undefined, 'legacy cached invented rates are not surfaced');

    async function ratesFrom(html, expected) {
        const ratesApp = loadBackground({}, () => Promise.resolve({ ok: true, text: () => Promise.resolve(html) }));
        const result = await ratesApp.message({ action: 'fetchCurrencyRates', source: 'kompastour' });
        assert.strictEqual(result.success, true, 'fetch callback answers only with completed fresh rates');
        for (const [currency, value] of Object.entries(expected)) {
            assert.strictEqual(ratesApp.storage.currencyRates[currency], value, currency + ' must preserve fractional rate');
        }
        return ratesApp;
    }
    await ratesFrom(`<table class="currency res panel"><tr><th>Date</th>
        <th data-currency='{"currency":1,"base":8}'>$</th><th data-currency='{"currency":3,"base":8}'>€</th>
        <th data-currency='{"currency":2,"base":8}'>₽</th></tr><tr>
        <td>504.25 KZT</td><td>598,75 KZT</td><td>6.50 KZT</td></tr></table>`, { USD: 504.25, EUR: 598.75, RUB: 6.5 });
    await ratesFrom('<div class="currency-row-block">1 USD = 504,25 KZT; 1 EUR = 598.75 KZT; 1 RUB = 6,50 KZT; 1 USD = 2,50 AZN</div></div></div>',
        { USD: 504.25, EUR: 598.75, RUB: 6.5, AZN: undefined });
    await ratesFrom('<div>$ 504,25 KZT</div><div>€ 1&nbsp;598.75 KZT</div><div>₽ 6,50 KZT</div>',
        { USD: 504.25, EUR: 1598.75, RUB: 6.5 });
    await ratesFrom('<div>€ 1.234,56 KZT</div>', { EUR: 1234.56 });

    const today = app.Utils.rateDate();
    const xmlItem = (code, amount, quant) => `<item><title>${code}</title><description>${amount}</description><quant>${quant}</quant></item>`;
    const officialXml = `<rates><date>${today}</date>${xmlItem('USD', '456.56', 1)}${xmlItem('EUR', '530.52', 1)}${xmlItem('VND', '17.52', 1000)}${xmlItem('RUB', 'true', 1)}${xmlItem('CNY', '6,50', 1)}${xmlItem('GBP', '20', 0)}${xmlItem('MYR', '20', 0.1)}</rates>`;
    let requestedUrl;
    app = loadBackground({ rateSource: 'nbkz', currencyRates: { USD: 99, MVR: 32, source: 'kompastour' } }, url => {
        requestedUrl = url;
        return Promise.resolve({ ok: true, text: () => Promise.resolve(officialXml) });
    });
    response = await app.message({ action: 'fetchCurrencyRates', source: 'nbkz' });
    assert.strictEqual(response.success, true);
    assert(requestedUrl.startsWith('https://nationalbank.kz/rss/get_rates.cfm?fdate=' + today), 'official NBK date-specific endpoint used');
    assert.strictEqual(response.rates.USD, 456.56);
    assert.strictEqual(response.rates.VND, 0.01752, 'NBK per1000 currency normalized to one unit');
    assert.strictEqual(response.rates.RUB, undefined, 'invalid official value rejected');
    assert.strictEqual(response.rates.GBP, undefined, 'zero nominal cannot produce infinity');
    assert.strictEqual(response.rates.MYR, undefined, 'nominal must be a positive whole unit count');
    assert.strictEqual(response.rates.MVR, undefined, 'previous provider currencies never merged');
    assert.strictEqual(response.rates.date, today, 'effective provider date preserved');
    assert.strictEqual(response.rates.source, 'nbkz');
    assert(response.rates.fetchedAt <= Date.now());
    assert.strictEqual(response.rates.sourceUrl, requestedUrl);

    const genuine = { ...response.rates, fetchedAt: Date.now() - 30000 };
    app = loadBackground({ rateSource: 'nbkz', currencyRates: genuine }, () => Promise.reject(new Error('offline')));
    response = await app.message({ action: 'fetchCurrencyRates', source: 'nbkz' });
    assert.strictEqual(response.success, false);
    assert.strictEqual(response.rates.USD, 456.56, 'same-source real cached quote retained on failure');
    assert.strictEqual(response.rates.fetchedAt, genuine.fetchedAt, 'failed fetch cannot relabel old quote as recently fetched');
    assert.strictEqual(response.rates.date, genuine.date);
    assert.strictEqual(response.rates.stale, true);
    assert.strictEqual(response.error, 'offline');
    response = await app.message({ action: 'fetchCurrencyRates', source: 'joinup' });
    assert.strictEqual(response.rates.USD, undefined, 'other-source cache never masquerades as operator rates');
    assert.strictEqual(app.storage.rateSource, 'nbkz');

    app = loadBackground({ currencyRates: { ...genuine, fetchedAt: Date.now() - 86400001 } });
    assert.strictEqual((await app.message({ action: 'getCurrencyRates', source: 'nbkz' })).stale, true, 'genuine expired cache marked stale on read');
    app = loadBackground({ operatorRates: { nbkz: { ...genuine, date: '01.01.2020', fetchedAt: Date.now(), stale: false } } });
    const oldEffective = await app.message({ action: 'getCurrencyRates', source: 'nbkz' });
    assert.strictEqual(oldEffective.stale, true, 'recently fetched old effective date is still stale');
    assert.strictEqual(oldEffective.date, '01.01.2020', 'read does not invent a current provider date');
    app = loadBackground({ operatorRates: { kompastour: { ...genuine, source: 'kompastour', sourceUrl: 'https://online.joinup.kz/search_tour' } } });
    assert.strictEqual((await app.message({ action: 'getCurrencyRates', source: 'kompastour' })).stale, true, 'source mismatched with known provider URL is unusable');
    app = loadBackground({}, () => Promise.resolve({ ok: true, text: () => Promise.resolve(officialXml.replace(today, '01.01.2020')) }));
    assert.strictEqual((await app.message({ action: 'fetchCurrencyRates', source: 'nbkz' })).success, false, 'old NBK effective date never relabeled today');

    const pending = [];
    app = loadBackground({ rateSource: 'auto' }, url => new Promise(resolve => pending.push({ url, resolve })));
    const slow = app.message({ action: 'fetchCurrencyRates', source: 'kompastour' });
    await Promise.resolve();
    const latest = app.message({ action: 'fetchCurrencyRates', source: 'anex' });
    await Promise.resolve();
    pending[1].resolve({ ok: true, text: () => Promise.resolve('<div>€ 540 KZT</div>') });
    assert.strictEqual((await latest).success, true);
    pending[0].resolve({ ok: true, text: () => Promise.resolve('<div>$ 463 KZT</div>') });
    assert.strictEqual((await slow).success, true, 'different operator requests do not cancel each other');
    assert.strictEqual(app.storage.currencyRates.source, 'anex', 'old request cannot overwrite latest source');
    assert.strictEqual(app.storage.currencyRates.USD, undefined);
    assert.strictEqual(app.storage.operatorRates.kompastour.USD, 463, 'slow operator stores its own independent cache');
    assert.strictEqual(app.storage.operatorRates.anex.EUR, 540);
    assert.strictEqual((await app.message({ action: 'getCurrencyRates', source: 'kompastour' })).USD, 463);
    assert.strictEqual((await app.message({ action: 'getCurrencyRates', source: 'joinup' })).USD, undefined, 'another operator cache never leaks to current site');

    app = loadBackground({ rateSource: 'kompastour' }, () => new Promise(resolve => pending.push({ resolve })));
    const switched = app.message({ action: 'fetchCurrencyRates', source: 'kompastour' });
    await Promise.resolve();
    app.storage.rateSource = 'nbkz';
    pending.at(-1).resolve({ ok: true, text: () => Promise.resolve('<div>$ 463 KZT</div>') });
    assert.strictEqual((await switched).success, true, 'a global bank selection cannot invalidate an actual operator request');
    assert.strictEqual(app.storage.operatorRates.kompastour.USD, 463);

    app = loadBackground({}, () => new Promise(resolve => pending.push({ resolve })));
    const older = app.message({ action: 'fetchCurrencyRates', source: 'kompastour' });
    await Promise.resolve();
    const newer = app.message({ action: 'fetchCurrencyRates', source: 'kompastour' });
    await Promise.resolve();
    pending.at(-1).resolve({ ok: true, text: () => Promise.resolve('<div>$ 470 KZT</div>') });
    assert.strictEqual((await newer).success, true);
    pending.at(-2).resolve({ ok: true, text: () => Promise.resolve('<div>$ 460 KZT</div>') });
    assert.strictEqual((await older).success, false, 'older request for same operator is superseded');
    assert.strictEqual(app.storage.operatorRates.kompastour.USD, 470);

    app = loadBackground();
    const pageRates = { USD: 463, date: today, fetchedAt: Date.now(), source: 'kompastour', sourceUrl: 'https://online.kz.kompastour.com/search_tour', stale: false, error: null };
    response = await app.message({ action: 'saveOperatorRates', rates: pageRates }, { url: pageRates.sourceUrl });
    assert.strictEqual(response.success, true);
    const otherRates = { ...pageRates, source: 'joinup', sourceUrl: 'https://online.joinup.kz/search_tour', USD: 465.69 };
    response = await app.message({ action: 'saveOperatorRates', rates: otherRates }, { url: pageRates.sourceUrl });
    assert.strictEqual(response.success, false, 'page cannot claim another operator quote');
    await Promise.all([
        app.message({ action: 'saveOperatorRates', rates: pageRates }, { url: pageRates.sourceUrl }),
        app.message({ action: 'saveOperatorRates', rates: otherRates }, { url: otherRates.sourceUrl })
    ]);
    assert.strictEqual(app.storage.operatorRates.kompastour.USD, 463, 'serialized map updates preserve both operator caches');
    assert.strictEqual(app.storage.operatorRates.joinup.USD, 465.69);
    assert.strictEqual((await app.message({ action: 'getCurrencyRates' })).USD, undefined, 'source omitted never defaults to bank or last operator');
    assert.strictEqual((await app.message({ action: 'fetchCurrencyRates', source: 'auto' })).success, false, 'auto must resolve actual page, not bank');
    assert.strictEqual((await app.message({ action: 'fetchCurrencyRates' })).success, false, 'missing source never defaults to bank');

    app = loadBackground({}, () => Promise.resolve({ ok: true, text: () => Promise.resolve('<div>$ 463 KZT</div>') }), { storageFailure: true });
    response = await app.message({ action: 'fetchCurrencyRates', source: 'kompastour' });
    assert.strictEqual(response.success, false, 'failed persistence cannot report successful refresh');
    assert.strictEqual(response.error, 'Storage unavailable');
    assert.strictEqual(app.storage.operatorRates, undefined);

    // Chrome: documents are read in one offscreen document, opened on demand.
    const offscreen = { open: 0, created: [], pings: [], fail: false };
    app = loadBackground({}, undefined, { setup(chrome) {
        chrome.runtime.getContexts = async () => new Array(offscreen.open).fill({});
        chrome.runtime.sendMessage = async message => { offscreen.pings.push(message); };
        chrome.offscreen = { async createDocument(details) {
            if (offscreen.fail) throw new Error('Only a single offscreen document may be created.');
            offscreen.created.push(details);
            offscreen.open = 1;
        } };
    } });
    const starts = await Promise.all([app.message({ action: 'prepareParser' }), app.message({ action: 'prepareParser' })]);
    assert.deepStrictEqual(starts.map(start => start.target), ['offscreen', 'offscreen']);
    assert.strictEqual(offscreen.created.length, 1, 'simultaneous drops open one offscreen document');
    assert.strictEqual(offscreen.created[0].url, 'offscreen.html');
    assert.deepStrictEqual(Array.from(offscreen.created[0].reasons), ['WORKERS']);
    assert.strictEqual((await app.message({ action: 'prepareParser' })).target, 'offscreen');
    assert.strictEqual(offscreen.created.length, 1, 'an open offscreen document is reused');
    assert.deepStrictEqual(offscreen.pings.map(ping => ping.target + ':' + ping.action), ['offscreen:ping', 'offscreen:ping'], 'each start pings the document so it stays open for the file');
    assert.strictEqual(await app.message({ target: 'offscreen', action: 'parseDocument', data: 'AA==' }), undefined, 'messages for the offscreen document are left to it');
    offscreen.open = 0;
    offscreen.fail = true;
    assert.strictEqual((await app.message({ action: 'prepareParser' })).error, 'Only a single offscreen document may be created.');

    // Firefox: the background page loads the parser libraries on first use and reads the file itself.
    const loadedScripts = [];
    const parsed = [];
    app = loadBackground({}, undefined, { firefox: true, setup(_chrome, context) {
        context.document = { createElement: () => ({}), head: { appendChild(script) {
            loadedScripts.push(script.src);
            if (script.src === 'lib/pdf.min.js') context.pdfjsLib = { name: 'pdfjs' };
            if (script.src === 'lib/document-reader.js') context.DocumentReader = { async readEncoded(message, options) {
                parsed.push([message.name, message.type, message.data, options.pdfjs.name]);
                if (!message.data) throw new Error('Invalid file');
                return { records: [{ number: 'N11223344' }], pageCount: 1, skippedPages: 0 };
            } };
            queueMicrotask(script.onload);
        } } };
    } });
    assert.strictEqual((await app.message({ action: 'prepareParser' })).target, 'background');
    assert.deepStrictEqual(loadedScripts, ['lib/pdf.min.js', 'lib/tesseract.min.js', 'lib/document-reader.js']);
    response = await app.message({ target: 'background', action: 'parseDocument', name: 'scan.pdf', type: 'application/pdf', data: 'AA==' });
    assert.strictEqual(response.records[0].number, 'N11223344');
    assert.deepStrictEqual(parsed, [['scan.pdf', 'application/pdf', 'AA==', 'pdfjs']]);
    assert.strictEqual(loadedScripts.length, 3, 'parser libraries are loaded once');
    assert.strictEqual((await app.message({ target: 'background', action: 'parseDocument', name: 'empty.pdf' })).error, 'Invalid file');
    app = loadBackground({}, undefined, { firefox: true, setup(_chrome, context) {
        context.document = { createElement: () => ({}), head: { appendChild(script) { queueMicrotask(script.onerror); } } };
    } });
    assert.strictEqual((await app.message({ action: 'prepareParser' })).error, 'Cannot load lib/pdf.min.js');
    app = loadBackground();
    assert.strictEqual((await app.message({ action: 'prepareParser' })).error, 'Document parser is unavailable', 'no parser host means an error, not a hang');

    if (!process.env.PASSPORT_SKIP_BUILD_TESTS) execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.js')], { cwd: ROOT });
    const source = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json')));
    const chromeManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist/chrome/manifest.json')));
    const firefoxManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist/firefox/manifest.json')));
    for (const manifest of [source, chromeManifest, firefoxManifest]) {
        assert(!manifest.permissions.includes('tabs'));
        assert(manifest.permissions.includes('webNavigation'));
        assert.strictEqual(manifest.content_scripts[0].all_frames, true);
        assert(manifest.content_security_policy.extension_pages.includes("'wasm-unsafe-eval'"));
    }
    assert.deepStrictEqual(chromeManifest.optional_host_permissions, ['https://*/*']);
    assert.deepStrictEqual(firefoxManifest.optional_permissions, ['https://*/*']);
    for (const build of ['chrome', 'firefox']) {
        assert(fs.existsSync(path.join(ROOT, 'dist', build, 'lib/tesseract/worker.min.js')));
        assert(fs.existsSync(path.join(ROOT, 'dist', build, 'lib/tesseract/tesseract-core.wasm.js')));
        assert(fs.existsSync(path.join(ROOT, 'dist', build, 'lib/tesseract/lang/eng.traineddata.gz')));
    }
    console.log('background tests passed');
}

run().catch(error => { console.error(error); process.exitCode = 1; });

const fs = require('fs');
const vm = require('vm');
const path = require('path');
const SRC = path.join(__dirname, '..', 'src');
const PassportParser = new Function('self', fs.readFileSync(path.join(SRC, 'passport-parser.js'), 'utf8') + '\nreturn self.PassportParser;')({});

let passed = 0;
function assert(condition, message) {
    if (!condition) throw new Error('FAIL: ' + message);
    passed++;
}

function option(text, value) {
    return { text, textContent: text, value, selected: false };
}

const selects = {};
const document = {
    readyState: 'loading',
    body: { appendChild() {} },
    addEventListener() {},
    getElementById() { return null; },
    querySelector(selector) { return selects[selector] || null; },
    querySelectorAll() { return []; }
};
const context = {
    console,
    document,
    window: { location: { hostname: 'online.joinup.kz', href: 'https://online.joinup.kz/bron', pathname: '/bron' } },
    navigator: { userAgent: 'test' },
    chrome: {
        runtime: { getURL: p => p, onMessage: { addListener() {} }, sendMessage() {}, lastError: null },
        storage: { local: { get(keys, cb) { cb({}); }, set() {} } }
    },
    MutationObserver: class { observe() {} },
    setInterval() { return 0; },
    setTimeout() { return 0; },
    clearTimeout() {},
    Event: class {},
    KeyboardEvent: class {},
    Utils: {
        $(selector, root) { return (root || document).querySelector(selector); },
        $$() { return []; },
        sleep() { return Promise.resolve(); },
        debounce(fn) { return fn; },
        escapeHtml(value) { return String(value || ''); },
        isUsableRates() { return false; },
        operatorSourceForUrl() { return 'joinup'; }
    },
    PassportParser
};
context.self = context;
context.globalThis = context;
vm.runInNewContext(fs.readFileSync(path.join(SRC, 'content.js'), 'utf8'), context);

const api = context.window.PassportAutoFill;
assert(api && typeof api.selectIdentityDocumentOption === 'function', 'document selector is exposed for behavior tests');

    assert(api.selectIdentityDocumentOption([
    option('Иные документы', '9'),
    option('Заграничный паспорт', '3'),
    option('Удостоверение личности', '2')
]) === '3', 'passport wins over Other documents');

assert(api.selectIdentityDocumentOption([
    option('Иные документы', '9'),
    option('Удостоверение личности', '2')
], 'identity') === '2', 'identity card selected for identity document');
assert(api.selectIdentityDocumentOption([
    option('Иные документы', '9'),
    option('Заграничный паспорт', '3'),
    option('Удостоверение личности', '2')
    ], 'identity') === '2', 'TD1 identity document selects identity card, not passport priority');
assert(api.selectIdentityDocumentOption([
    option('Заграничный паспорт', '3')
], 'identity') === null, 'identity document never falls back to passport');

assert(api.selectIdentityDocumentOption([
    option('Выберите', ''),
    option('Иные документы', '9')
]) === null, 'Other documents is never fallback');

assert(api.selectIdentityDocumentOption([
    option('Other documents', '9'),
    option('Passport of citizen', '4')
]) === '4', 'English passport label recognized');

assert(api.selectIdentityDocumentOption([
    option('ID карта', '2')
], 'identity') === '2', 'ID карта label is recognized as identity document');
assert(api.selectIdentityDocumentOption([
    option('ID Card KZ', '2')
], 'identity') === '2', 'ID Card with suffix is recognized as identity document');

const delayedSelector = 'select[name*="[1][IDENTITY_DOCUMENT]"]';
selects[delayedSelector] = {
    options: [option('Иные документы', '9')],
    dispatchEvent() {},
    nextElementSibling: null
};
let sleepCount = 0;
context.Utils.sleep = function() {
    sleepCount++;
    selects[delayedSelector].options = [option('Иные документы', '9'), option('Заграничный паспорт', '3')];
    return Promise.resolve();
};

(async function() {
    assert(api.validateTouristField('INN', '', { nationalityOption: option('Украина', '7') }) === null, 'foreign numeric option ID never implies Kazakhstan');
    assert(await api.fillIdentityDocumentWithRetry('1', null, 'passport', 1000), 'document selection retries after options load');
    assert(selects[delayedSelector].value === '3', 'retry selects passport, never Other documents');
    assert(sleepCount > 0, 'document selection waited for dynamic options');

    selects[delayedSelector].options = [option('Заграничный паспорт', '3')];
    context.Utils.sleep = function() { return Promise.resolve(); };
    assert(await api.fillIdentityDocumentWithRetry('1', null, 'passport', 1), 'single real passport option is selectable');

    assert(!fs.readFileSync(path.join(SRC, 'content.js'), 'utf8').includes("document.addEventListener(eventName"), 'extension does not block every page drop');
    assert(fs.readFileSync(path.join(SRC, 'lib/document-reader.js'), 'utf8').includes('workerBlobURL: false'), 'OCR uses direct local worker allowed by MV3 CSP');
    assert(fs.readFileSync(path.join(SRC, 'content.js'), 'utf8').includes('parsedData.isValid && !parsedData.ocrUsed'), 'OCR results always require preview');
    assert(typeof api.validateTouristField === 'function', 'manual tourist field validator is public for behavior tests');
    assert(api.validateTouristField('LASTNAME_LNAME', 'ИВАНОВ', {}), 'manual Latin surname rejects Cyrillic');
    assert(!api.validateTouristField('LASTNAME_LNAME', 'IVANOV', {}), 'manual Latin surname accepts Latin letters');
    assert(!api.validateTouristField('FIRSTNAME_LNAME', 'ANNA MARIA', {}), 'manual name accepts MRZ multiple names');
    assert(api.validateTouristField('BORN', '31.02.2000', {}), 'manual birth date rejects impossible date');
    assert(!api.validateTouristField('BORN', '29.02.2000', {}), 'manual birth date accepts real leap date');
    assert(api.validateTouristField('PVALID', '01.01.2020', {}).level === 'error', 'manual expiry rejects expired passport');
    const soon = new Date(); soon.setMonth(soon.getMonth() + 2);
    const soonText = String(soon.getDate()).padStart(2, '0') + '.' + String(soon.getMonth() + 1).padStart(2, '0') + '.' + soon.getFullYear();
    assert(api.validateTouristField('PVALID', soonText, {}).level === 'warning', 'manual expiry warns below six months');
    assert(api.validateTouristField('PGIVEN', '01.01.2099', {}), 'manual issue date rejects future date');
    assert(api.validateTouristField('INN', '999999999999', {}), 'manual IIN rejects invalid checksum');
    assert(!api.validateTouristField('INN', '900115499990', {}), 'manual IIN accepts valid checksum');
    assert(api.validateTouristField('INN', '900115499990', { birthDate: '16.01.1990' }).level === 'warning', 'manual IIN warns when the birth date differs');
    assert(api.validateTouristField('INN', '900115499990', { gender: '1' }).level === 'warning', 'manual IIN warns when the gender differs');
    assert(!api.validateTouristField('INN', '900115499990', { birthDate: '15.01.1990', gender: '0' }), 'manual IIN accepts its own birth date and gender');
    assert(api.validateTouristField('EMAIL', 'bad@', {}), 'manual email rejects invalid address');
    assert(api.validateTouristField('MOBILE', '123', {}), 'manual phone rejects short number');
    assert(api.validateTouristField('IDENTITY_DOCUMENT', '9', { optionText: 'Иные документы' }), 'manual document type flags Other documents');
    assert(api.validateTouristField('IDENTITY_DOCUMENT', '9', { optionText: 'Другие документы' }), 'manual document type flags Russian Other documents');
    assert(api.validateTouristField('IDENTITY_DOCUMENT', '-2147483647', { required: true, optionText: 'Выберите' }), 'manual document type rejects sentinel');
    assert(api.validateTouristField('IDENTITY_DOCUMENT', '', { optionText: 'Выберите' }), 'document type stays required without site CSS class');
    assert(api.validateTouristField('NATIONALITY', '-2147483647', {}), 'manual nationality requires real selection');
    assert(api.validateTouristField('MALE', '', {}), 'gender stays required without site CSS class');
    assert(api.validateTouristField('INN', '', { required: true }), 'manual IIN is required for Kazakhstan');
    assert(api.validateTouristField('INN', '', { nationalityOption: option('KAZ', '123') }), 'KAZ nationality makes manual IIN required');
    assert(api.validateTouristField('INN', '', { nationalityOption: option('KZ', '398') }), 'KZ and ISO numeric code make manual IIN required');
    assert(!api.validateTouristField('INN', '', { nationalityOption: option('Foreign label', '367404') }), 'operator numeric IDs do not override foreign nationality labels');
    assert(!api.validateTouristField('INN', '', { required: false }), 'manual IIN may be empty for foreign nationality');
    const today = new Date();
    const todayText = String(today.getDate()).padStart(2, '0') + '.' + String(today.getMonth() + 1).padStart(2, '0') + '.' + today.getFullYear();
    assert(!api.validateTouristField('BORN', todayText, {}), 'newborn birth date today is accepted');

    const previewData = {
        surname: 'IVANOV',
        name: 'IVAN',
        number: 'N12345678',
        iin: '999999999999',
        birthDate: '15.01.1990',
        validDate: '01.01.2030',
        gender: '1',
        nationality: 'KAZ',
        documentType: 'passport',
        email: '',
        phone: ''
    };
    const previewElements = {
        '#preview-surname': fakeElement(previewData.surname),
        '#preview-name': fakeElement(previewData.name),
        '#preview-number': fakeElement(previewData.number),
        '#preview-iin': fakeElement(previewData.iin),
        '#preview-birth': fakeElement(previewData.birthDate),
        '#preview-valid': fakeElement(previewData.validDate),
        '#preview-gender': fakeElement(previewData.gender),
        '#preview-email': fakeElement(''),
        '#preview-phone': fakeElement(''),
        '.fs-validation-summary': fakeElement(''),
        '.fs-btn-fill': { disabled: true }
    };
    const previewModal = fakeModal(previewElements);
    assert(typeof api.addModalInputListeners === 'function', 'preview edit validation is exposed for DOM behavior tests');
    api.addModalInputListeners(previewModal, previewData);
    previewElements['#preview-iin'].value = '900115300003';
    previewModal.dispatch('input', previewElements['#preview-iin']);
    assert(previewElements['.fs-btn-fill'].disabled === false, 'correcting preview data enables Fill');
    const summary = previewElements['.fs-validation-summary'];
    const summaryIs = (element, level, text) => element.className === 'fs-validation-summary ' + level && element.textContent === text;
    assert(summaryIs(summary, 'success', 'Data looks good'), 'clean confident data looks good');
    previewElements['#preview-iin'].value = '900115499990';
    previewModal.dispatch('input', previewElements['#preview-iin']);
    assert(summaryIs(summary, 'warning', 'iin: Does not match gender') && previewElements['#preview-iin'].className === 'warning' &&
        previewElements['.fs-btn-fill'].disabled === false, 'IIN of the other gender is a warning that leaves Fill enabled');
    previewElements['#preview-iin'].value = '900115300003';
    for (const [label, extra] of [['OCR', { ocrUsed: true }], ['uncertain names', { requiresReview: true }],
        ['extraction warning', { warnings: ['IIN not found'] }], ['extraction error', { errors: ['MRZ check digit validation failed'] }]]) {
        const elements = { ...previewElements, '.fs-validation-summary': fakeElement(''), '.fs-btn-fill': { disabled: true } };
        const modal = fakeModal(elements);
        api.addModalInputListeners(modal, { ...previewData, ...extra });
        modal.dispatch('input', elements['#preview-iin']);
        assert(summaryIs(elements['.fs-validation-summary'], 'warning', 'Verify every field against the document') && elements['.fs-btn-fill'].disabled === false,
            label + ' never reads as "looks good"');
    }
    const inTwoMonths = new Date(Date.now() + 60 * 86400000);
    previewElements['#preview-valid'].value = String(inTwoMonths.getDate()).padStart(2, '0') + '.' + String(inTwoMonths.getMonth() + 1).padStart(2, '0') + '.' + inTwoMonths.getFullYear();
    previewModal.dispatch('input', previewElements['#preview-valid']);
    assert(summaryIs(summary, 'warning', 'validDate: Less than 6 months remaining'), 'a field warning is shown instead of "looks good"');
    previewElements['#preview-valid'].value = previewData.validDate;
    previewElements['#preview-surname'].value = '';
    previewModal.dispatch('input', previewElements['#preview-surname']);
    assert(summaryIs(summary, 'error', 'surname: Required field') && previewElements['.fs-btn-fill'].disabled === true, 'errors still block Fill');
    previewElements['#preview-surname'].value = previewData.surname;

    const genderData = { ...previewData, iin: '900115499990', gender: '' };
    const genderElements = {
        '#preview-surname': fakeElement(genderData.surname), '#preview-name': fakeElement(genderData.name),
        '#preview-number': fakeElement(genderData.number), '#preview-iin': fakeElement(genderData.iin),
        '#preview-birth': fakeElement(genderData.birthDate), '#preview-valid': fakeElement(genderData.validDate),
        '#preview-gender': fakeElement(''), '#preview-email': fakeElement(''), '#preview-phone': fakeElement(''),
        '.fs-validation-summary': fakeElement(''), '.fs-btn-fill': { disabled: true }
    };
    const genderModal = fakeModal(genderElements);
    api.addModalInputListeners(genderModal, genderData);
    genderElements['#preview-gender'].value = '1';
    genderModal.dispatch('change', genderElements['#preview-gender']);
    assert(genderElements['.fs-btn-fill'].disabled === false, 'selecting missing preview gender enables Fill');

    const birthData = { ...previewData, iin: '900115499990', birthDate: '31.02.1990' };
    const birthElements = {
        '#preview-surname': fakeElement(birthData.surname), '#preview-name': fakeElement(birthData.name),
        '#preview-number': fakeElement(birthData.number), '#preview-iin': fakeElement(birthData.iin),
        '#preview-birth': fakeElement(birthData.birthDate), '#error-birth': fakeElement('Invalid'),
        '#preview-valid': fakeElement(birthData.validDate), '#preview-gender': fakeElement(birthData.gender),
        '#preview-email': fakeElement(''), '#preview-phone': fakeElement(''),
        '.fs-validation-summary': fakeElement(''), '.fs-btn-fill': { disabled: true }
    };
    birthElements['#preview-birth'].className = 'error';
    const birthModal = fakeModal(birthElements);
    api.addModalInputListeners(birthModal, birthData);
    birthElements['#preview-birth'].value = '15.01.1990';
    birthModal.dispatch('input', birthElements['#preview-birth']);
    assert(birthElements['#preview-birth'].className === 'success', 'corrected preview birth date clears stale error styling');

    assert(typeof api.setSelectValue === 'function', 'select behavior is exposed for regression tests');
    const selectSelector = 'select[name*="[2][NATIONALITY]"]';
    selects[selectSelector] = { options: [option('Выберите', '')], selectedIndex: -1, dispatchEvent() {}, nextElementSibling: null };
    assert(api.setSelectValue('2', 'NATIONALITY', '398') === false, 'missing select value never matches empty placeholder');

    const parsedOcrData = {
        surname: 'IVANOV',
        name: 'IVAN',
        number: 'N12345678',
        iin: '900115499990',
        birthDate: '15.01.1990',
        validDate: '01.01.2030',
        gender: '1',
        nationality: 'KAZ',
        email: '',
        phone: '',
        warnings: []
    };
    let renderedModal = null;
    document.createElement = function() {
        return fakeModal({
            '#preview-surname': fakeElement(parsedOcrData.surname),
            '#preview-name': fakeElement(parsedOcrData.name),
            '#preview-number': fakeElement(parsedOcrData.number),
            '#preview-iin': fakeElement(parsedOcrData.iin),
            '#preview-birth': fakeElement(parsedOcrData.birthDate),
            '#preview-valid': fakeElement(parsedOcrData.validDate),
            '#preview-gender': fakeElement(parsedOcrData.gender),
            '#preview-email': fakeElement(''),
            '#preview-phone': fakeElement(''),
            '.fs-modal-close': fakeElement(''),
            '.fs-btn-cancel': fakeElement(''),
            '.fs-btn-fill': fakeElement('')
        });
    };
    document.body.appendChild = function(element) { renderedModal = element; };
    context.FileReader = class {
        readAsDataURL() {
            this.result = 'data:application/pdf;base64,AA==';
            this.onload();
        }
    };
    const sentToExtension = [];
    context.chrome.runtime.sendMessage = function(message, callback) {
        sentToExtension.push(message);
        if (message.action === 'prepareParser') callback({ target: 'offscreen' });
        if (message.action === 'parseDocument') callback({ records: [{ ...parsedOcrData, ocrUsed: true }], pageCount: 1, skippedPages: 0 });
    };
    context.chrome.storage.local.get = function(keys, callback) {
        callback({ defaultEmail: '', defaultPhone: '', autoFill: false });
    };
    await api.handlePdf({ size: 1, name: 'scan.pdf', type: 'application/pdf' }, 0, null);
    assert(renderedModal && renderedModal.innerHTML.includes('OCR Warning'), 'scanned PDF shows OCR warning before fill');
    assert(JSON.stringify(sentToExtension) === JSON.stringify([{ action: 'prepareParser' },
        { target: 'offscreen', action: 'parseDocument', name: 'scan.pdf', type: 'application/pdf', data: 'AA==' }]),
        'page hands the file to the parser document as base64 and reads nothing itself');

    renderedModal = null;
    let zoneStatus = '';
    const zone = fakeElement('');
    zone.querySelector = function() { return { style: {}, set innerText(value) { zoneStatus = value; }, get innerText() { return zoneStatus; } }; };
    context.chrome.runtime.sendMessage = function(message, callback) {
        callback(message.action === 'prepareParser' ? { error: 'Document parser is unavailable' } : {});
    };
    await api.handlePdf({ size: 1, name: 'scan.pdf', type: 'application/pdf' }, 0, zone);
    assert(!renderedModal && zoneStatus === 'Document parser is unavailable', 'parser start failure is shown in the drop zone');
    context.chrome.runtime.sendMessage = function(message, callback) {
        callback(message.action === 'prepareParser' ? { target: 'background' } : { error: 'No document data found' });
    };
    await api.handlePdf({ size: 1, name: 'scan.pdf', type: 'application/pdf' }, 0, zone);
    assert(!renderedModal && zoneStatus === 'No document data found', 'parser error text reaches the drop zone');
    await api.handlePdf({ size: 26 * 1024 * 1024, name: 'huge.pdf', type: 'application/pdf' }, 0, zone);
    assert(zoneStatus === 'File is too large (25 MB max)', 'oversized file is refused before it is read');

    console.log('Content tests passed: ' + passed);
})().catch(function(error) {
    console.error(error);
    process.exitCode = 1;
});

// Autologin: every case gets a fresh login page and the real address matching.
const realUtils = new Function('self', fs.readFileSync(path.join(SRC, 'lib/utils.js'), 'utf8') + '\nreturn self.Utils;')({});
function loginPage(href, stored, options = {}) {
    const input = () => ({ value: '', offsetParent: {}, dispatchEvent() {}, closest: () => null });
    const fields = { '#login, input[name="login"]': input(), '#password, input[type="password"]': input() };
    const logon = { offsetParent: {}, querySelector: selector => fields[selector] || null };
    const page = {
        readyState: 'loading', body: { appendChild() {} }, addEventListener() {}, querySelectorAll: () => [],
        getElementById: id => options.modal && id === 'logonContainer' ? logon : null,
        querySelector: selector => !options.modal && fields[selector] || null
    };
    const storage = structuredClone(stored);
    const url = new URL(href);
    const runtime = { ...context.chrome.runtime };
    const sandbox = { ...context, document: page, URL, console: { ...console, log() {} },
        window: { location: { hostname: url.hostname, href, pathname: url.pathname, protocol: url.protocol } },
        chrome: { runtime, storage: { local: {
            get(keys, callback) { callback(structuredClone(storage)); },
            set(values, callback) {
                if (options.storageFails) runtime.lastError = { message: 'Storage quota exceeded' };
                else Object.assign(storage, structuredClone(values));
                if (callback) callback();
                runtime.lastError = null;
            }
        } } },
        Utils: { ...context.Utils, $(selector, root) { return (root || page).querySelector(selector); }, operatorSourceForUrl: realUtils.operatorSourceForUrl }
    };
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(fs.readFileSync(path.join(SRC, 'content.js'), 'utf8'), sandbox);
    sandbox.window.PassportAutoFill[options.timeout ? 'checkSessionTimeoutLogin' : 'tryAutoLogin']();
    return { entered: fields['#login, input[name="login"]'].value + '/' + fields['#password, input[type="password"]'].value, storage };
}
const account = { operatorCreds: { joinup: [{ login: 'agent', password: 'synthetic' }] } };
const minutesAgo = minutes => ({ ...account, autoLoginAt: { joinup: Date.now() - minutes * 60000 } });
let attempt = loginPage('https://online.joinup.kz/login', account);
assert(attempt.entered === 'agent/synthetic', 'saved account is entered on the operator login page');
assert(Math.abs(Date.now() - (attempt.storage.autoLoginAt || {}).joinup) < 5000, 'the automatic login is remembered');
assert(loginPage('http://online.joinup.kz/login', account).entered === '/', 'no password is entered over http');
for (const href of ['https://online.joinup.kz.evil.test/login', 'https://notjoinup.kz/login', 'https://joinup.example.com/login', 'https://online.kazunion.com/login']) {
    attempt = loginPage(href, account);
    assert(attempt.entered === '/' && !attempt.storage.autoLoginAt, 'no JoinUp password is entered at ' + href);
}
for (const pattern of ['https://*.example.com/*', '*://*.example.com/*']) {
    const added = { ...account, customDomains: [{ pattern, siteId: 'joinup' }] };
    assert(loginPage('https://b2b.example.com/login', added).entered === 'agent/synthetic', 'address added by the user for JoinUp gets its account: ' + pattern);
    assert(loginPage('http://b2b.example.com/login', added).entered === '/', 'but not over http: ' + pattern);
    assert(loginPage('https://b2b.example.org/login', added).entered === '/', 'and not at another address: ' + pattern);
}
const recent = minutesAgo(1);
attempt = loginPage('https://online.joinup.kz/login', recent);
assert(attempt.entered === '/' && attempt.storage.autoLoginAt.joinup === recent.autoLoginAt.joinup, 'a login form that comes back within five minutes is not submitted again');
assert(loginPage('https://online.joinup.kz/login', minutesAgo(-1)).entered === '/', 'a clock set back a little does not unlock the repeat');
assert(loginPage('https://online.joinup.kz/login', minutesAgo(-60)).entered === 'agent/synthetic', 'a clock set back a lot does not switch the login off for good');
assert(loginPage('https://online.joinup.kz/login', minutesAgo(6)).entered === 'agent/synthetic', 'after five minutes the account is entered again');
attempt = loginPage('https://online.joinup.kz/login', { ...account, autoLoginAt: { kazunion: 1 } });
assert(attempt.entered === 'agent/synthetic' && attempt.storage.autoLoginAt.kazunion === 1, 'the pause is kept per operator');
assert(loginPage('https://online.joinup.kz/login', account, { storageFails: true }).entered === '/', 'no login that cannot be remembered');
for (const timeout of [false, true]) {
    assert(loginPage('https://online.joinup.kz/bron', account, { modal: true, timeout }).entered === 'agent/synthetic', 'session window gets the saved account');
    assert(loginPage('https://online.joinup.kz/bron', minutesAgo(1), { modal: true, timeout }).entered === '/', 'session window that comes back is not submitted again');
    assert(loginPage('http://online.joinup.kz/bron', account, { modal: true, timeout }).entered === '/', 'session window over http gets no password');
}

function fakeElement(value) {
    return {
        value,
        className: '',
        listeners: {},
        addEventListener(type, listener) { this.listeners[type] = listener; }
    };
}

function fakeModal(elements) {
    return {
        listeners: {},
        querySelector(selector) { return elements[selector] || null; },
        addEventListener(type, listener) { this.listeners[type] = listener; },
        dispatch(type, target) {
            if (target.listeners[type]) target.listeners[type].call(target, { target });
            if (this.listeners[type]) this.listeners[type]({ target });
        }
    };
}

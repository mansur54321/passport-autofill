const fs = require('fs');
const path = require('path');
const SRC = path.join(__dirname, '..', 'src');

let passed = 0;
let failed = 0;

function assert(value, message) {
    if (value) { passed++; console.log('  PASS: ' + message); }
    else { failed++; console.error('  FAIL: ' + message); }
}

function equal(actual, expected, message) {
    assert(JSON.stringify(actual) === JSON.stringify(expected), message + ' (got ' + JSON.stringify(actual) + ')');
}

const popupCode = fs.readFileSync(path.join(SRC, 'popup.js'), 'utf8');
const i18nCode = fs.readFileSync(path.join(SRC, 'i18n.js'), 'utf8');
const sharedUtils = new Function('self', fs.readFileSync(path.join(SRC, 'lib/utils.js'), 'utf8') + '\nreturn self.Utils;')({});
const popupSelf = {};
const documentStub = { addEventListener() {} };
new Function('self', 'document', 'window', 'chrome', 'PassportParser', 'navigator', popupCode)(
    popupSelf,
    documentStub,
    { matchMedia: () => ({ matches: false }) },
    {},
    { parseDate: value => value === '29.02.2024' ? new Date(2024, 1, 29) : null },
    { clipboard: { writeText() {} } }
);
const utils = popupSelf.PassportPopupUtils;

console.log('\n=== Popup templates ===');
equal(utils.normalizeTemplate({ name: 'Tourist 1', givenName: 'SARAH', passport: 'N11223344' }), { templateName: 'Tourist 1', name: 'SARAH', number: 'N11223344', nationality: 'KAZ' }, 'legacy fields normalize to canonical schema');
equal(utils.normalizeTemplate({ templateName: 'Tourist 1', name: 'SARAH', number: 'N11223344', givenName: 'OLD', passport: 'OLD' }), { templateName: 'Tourist 1', name: 'SARAH', number: 'N11223344', nationality: 'KAZ' }, 'canonical fields take precedence');
equal(utils.normalizeTemplate({ nationality: '' }).nationality, '', 'explicitly unknown nationality never defaults to Kazakhstan');
equal(utils.normalizeTemplate({ nationality: 'DEU', documentType: 'identity', issueDate: '01.01.2020', authority: 'BERLIN' }), { documentType: 'identity', nationality: 'DEU', issueDate: '01.01.2020', authority: 'BERLIN' }, 'foreign nationality and issuing details survive normalization');

console.log('\n=== Settings import ===');
equal(utils.sanitizeImport({ language: 'en', autoFill: true, updateStatus: { poisoned: true }, operatorCreds: { anex: [{ login: 'x', password: 'secret' }] } }), { autoFill: true, language: 'en' }, 'unknown/runtime keys and secrets rejected');
equal(utils.sanitizeImport({ defaultEmail: 42 }), null, 'invalid setting type rejects import');
equal(utils.sanitizeImport({ language: 'de' }), null, 'unsupported language rejects import');
equal(utils.sanitizeImport({ rateSource: 'fstravel' }), { rateSource: 'fstravel' }, 'FUN&SUN rate source survives settings import');
equal(utils.sanitizeImport({ customDomains: [{ pattern: '*://*.example.com/*', siteId: 'anex' }] }), {}, 'custom domains require separate permission and are not imported');
equal(utils.sanitizeImport({ touristTemplates: [{ name: 'Tourist 1', givenName: {}, passport: 'N11223344' }] }), null, 'invalid template field type rejects import');
equal(utils.sanitizeImport({ touristTemplates: [{}] }), null, 'blank imported template is rejected');
equal(utils.sanitizeImport({ touristTemplates: [{ templateName: 'Tourist 1' }] }), null, 'imported template requires an id');
equal(utils.sanitizeImport({ touristTemplates: [{ id: 'tpl_1' }] }), null, 'imported template requires a name');
equal(utils.sanitizeImport({ touristTemplates: [{ id: '   ', templateName: 'Tourist 1' }] }), null, 'imported template id must be usable');
equal(utils.sanitizeImport({ touristTemplates: [{ id: 'tpl_1', templateName: '   ' }] }), null, 'imported template name must be usable');
equal(utils.sanitizeImport({ touristTemplates: [{ id: 'tpl_1', templateName: 'Tourist 1', name: 'SARAH' }] }), { touristTemplates: [{ id: 'tpl_1', templateName: 'Tourist 1', name: 'SARAH', nationality: 'KAZ' }] }, 'valid imported template is preserved');
equal(utils.sanitizeImport({ touristTemplates: [{ id: 'tpl_2', name: 'Legacy', givenName: 'SARAH' }] }), { touristTemplates: [{ id: 'tpl_2', templateName: 'Legacy', name: 'SARAH', nationality: 'KAZ' }] }, 'valid legacy template name is preserved');

console.log('\n=== Date and age ===');
equal(utils.calculateAge('29.02.2024', new Date(2026, 8, 4), { parseDate: () => new Date(2024, 1, 29) }), { years: 2, months: 6, days: 6 }, 'age uses strict parser and calendar arithmetic');
equal(utils.calculateAge('05.09.2026', new Date(2026, 8, 4), { parseDate: () => new Date(2026, 8, 5) }), null, 'future birth date rejected');
equal(utils.calculateAge('31.02.2024', new Date(2026, 8, 4), { parseDate: () => null }), null, 'impossible birth date rejected');

console.log('\n=== OCR and CSP ===');
assert(!/onclick\s*=/.test(popupCode), 'generated markup contains no inline onclick');
assert(popupCode.includes('file.size > 1024 * 1024'), 'settings import is size-limited');
assert(popupCode.includes("chrome.permissions.request({ origins: [res.origin] }"), 'custom domain requests host permission');
const popupHtml = fs.readFileSync(path.join(SRC, 'popup.html'), 'utf8');
assert(!/lib\/(?:pdf|tesseract|document-reader)/.test(popupHtml), 'opening the popup loads neither pdf.js nor Tesseract');
assert(popupHtml.indexOf('src="lib/utils.js"') > 0 && popupHtml.indexOf('src="lib/utils.js"') < popupHtml.indexOf('src="popup.js"'), 'the script loader is on the page before the popup code');

console.log('\n=== Language whitelist ===');
const langWrites = [];
const i18nSelf = {};
new Function('self', 'chrome', 'document', i18nCode)(i18nSelf, { storage: { local: { set: value => langWrites.push(value) } } }, { documentElement: {}, querySelectorAll: () => [] });
i18nSelf.setLang('de');
equal(langWrites.pop(), { language: 'ru' }, 'unsupported language falls back to Russian');
equal(i18nSelf.t('settings'), 'Настройки', 'translation uses whitelisted language');
equal([i18nSelf.t('years'), i18nSelf.t('months')], ['г.', 'мес.'], 'years and months have their own labels');

// Run actual popup initialization and registered handlers; no source extraction or mocked parser validation.
async function testTemplateHandlers() {
    const parserCode = fs.readFileSync(path.join(SRC, 'passport-parser.js'), 'utf8');
    const parser = new Function('self', parserCode + '\nreturn self.PassportParser;')({});
    const elements = new Map();
    const getElement = id => {
        if (!elements.has(id)) elements.set(id, {
            value: '', textContent: '', innerHTML: '', className: '', disabled: false, listeners: {}, style: { setProperty() {} },
            classList: { add() {}, remove() {}, toggle() {} },
            addEventListener(event, listener) { this.listeners[event] = listener; },
            querySelectorAll(selector) { return selector === '.tpl-use-btn' ? [getElement('useTemplate')] : []; },
            getAttribute() { return 'tpl_test'; }
        });
        return elements.get(id);
    };
    let init;
    const loadedScripts = [];
    const doc = {
        getElementById: getElement, documentElement: getElement('root'), querySelectorAll: () => [],
        querySelector: getElement, addEventListener(event, listener) { if (event === 'DOMContentLoaded') init = listener; },
        createElement: () => ({}), head: { appendChild(script) { loadedScripts.push(script.src); queueMicrotask(script.onload); } }
    };
    const sent = [];
    let fillResponse = { success: true };
    let template = { id: 'tpl_test', templateName: 'Foreign', nationality: 'DEU', documentType: 'identity' };
    const chrome = {
        runtime: {
            getURL: value => value, getManifest: () => ({ version: 'test' }),
            sendMessage(message, callback) {
                sent.push(message);
                if (!callback) return;
                if (message.action === 'saveTemplate') callback({ success: true, templates: [] });
                else if (message.action === 'getTemplates') callback([template]);
                else callback();
            }
        },
        storage: { local: { get: (keys, callback) => callback({}), set() {} }, onChanged: { addListener() {} } },
        tabs: { query: (query, callback) => callback([{ id: 1 }]), sendMessage(id, message, callback) { sent.push(message); callback(fillResponse); } }
    };
    const readFiles = [];
    // Reader owns PDF.js/Tesseract; popup tests mock that module boundary, preserving actual parser validation.
    const scriptsAtRead = [];
    const documentReader = { async read(file) {
        scriptsAtRead.push(loadedScripts.length);
        readFiles.push(file);
        if (file.result) return await file.result;
        return { records: [{ ...parser.parse(await file.text), sourcePage: 1 }], pageCount: 1, skippedPages: 0 };
    } };
    new Function('self', 'document', 'window', 'chrome', 'PassportParser', 'navigator', 'DocumentReader', 't', 'setLang', 'setTimeout', 'Utils', popupCode)(
        {}, doc, { matchMedia: () => ({ matches: false }) }, chrome, parser, {}, documentReader, key => key, () => {}, () => {}, sharedUtils
    );
    init();
    const fieldIds = ['tplSurname', 'tplGivenName', 'tplPassport', 'tplDocumentType', 'tplNationality', 'tplIIN', 'tplBirth', 'tplIssue', 'tplValid', 'tplAuthority', 'tplGender', 'tplEmail', 'tplPhone'];
    const populate = data => utils.populateTemplateFields(data, doc);
    const snapshot = () => fieldIds.map(id => getElement(id).value);
    const upload = text => getElement('tplPdfInput').listeners.change({ target: { value: '', files: [{ type: 'image/png', size: 100, text }] } });
    const uploadResult = result => getElement('tplPdfInput').listeners.change({ target: { value: '', files: [{ type: 'application/pdf', size: 100, result }] } });
    const toolsUpload = result => getElement('toolsPdfInput').listeners.change({ target: { value: '', files: [{ type: 'application/pdf', size: 100, result }] } });
    const settle = () => new Promise(resolve => setImmediate(resolve));
    const personA = {
        surname: 'ERIKSSON', name: 'ANNA', number: 'N11223344', documentType: 'passport', nationality: 'KAZ',
        iin: '900115499990', birthDate: '15.01.1990', issueDate: '01.01.2020', validDate: '01.01.2035',
        authority: 'AUTHORITY A', gender: '0', email: 'a@example.com', phone: '77010000000'
    };
    console.log('\n=== Template handler regressions ===');
    getElement('birthDateInput').value = '15.01.1990';
    getElement('calcAgeBtn').listeners.click();
    assert(/<div class="tool-result-title">\d+ years \d+ months<\/div>/.test(getElement('ageResult').innerHTML), 'age shows years as years and months as months');
    equal(loadedScripts, [], 'nothing is loaded for the reader until a document is chosen');
    populate(personA);
    getElement('tplName').value = 'Trip label';
    getElement('email').value = 'operator@example.com';
    let finishOldUpload;
    upload(new Promise(resolve => { finishOldUpload = resolve; }));
    equal(snapshot(), fieldIds.map(() => ''), 'upload clears every person field immediately, before OCR completes');
    equal(getElement('tplName').value, 'Trip label', 'new upload preserves template label');
    equal(getElement('email').value, 'operator@example.com', 'new upload preserves operator settings');
    assert(getElement('saveTemplateBtn').disabled, 'cannot save template while OCR is pending');
    const textB = 'PASSPORT\nSURNAME\nMEYER\nGIVEN NAMES\nERIKA\nN23456789\n01.01.1985\n01.01.2035\nF';
    upload(textB);
    await settle();
    const parsedB = parser.parse(textB);
    equal(getElement('tplIIN').value, '', 'second person without IIN never inherits first person IIN');
    equal(getElement('tplPassport').value, parsedB.number, 'second upload applies newly parsed passport');
    equal(getElement('tplGender').value, parsedB.gender || '', 'second upload applies parsed gender, including unknown');
    equal(getElement('tplDocumentType').value, parsedB.documentType || '', 'second upload applies actual parsed document type');
    const afterB = snapshot();
    finishOldUpload('PASSPORT\nN99999999\nSOMEBODY ELSE');
    await settle();
    equal(snapshot(), afterB, 'late first upload cannot overwrite newer person');
    assert(!getElement('saveTemplateBtn').disabled, 'save re-enabled after current upload finishes');
    const expectedWarnings = Array.from(new Set((parsedB.errors || []).concat(parsedB.warnings || [], parser.validatePassportData(parsedB).warnings)));
    equal(getElement('msg').textContent, expectedWarnings.join('; '), 'partial parse shows exact parser warnings instead of saved');
    upload('I<UTOD231458907<<<<<<<<<<<<<<<\n7408122F1204159UTO<<<<<<<<<<<6\nERIKSSON<<ANNA<MARIA<<<<<<<<<<');
    await settle();
    equal(getElement('tplDocumentType').value, 'identity', 'real upload handler propagates TD1 identity type');
    equal(getElement('tplNationality').value, 'UTO', 'real upload handler preserves foreign MRZ nationality');
    equal(getElement('tplIssue').value, '', 'MRZ without issue date leaves issuance blank');
    equal(getElement('tplAuthority').value, '', 'foreign document never gets invented issuing authority');
    assert(readFiles.some(file => file.type === 'image/png'), 'template image upload delegates to shared reader');
    const twoRecords = { records: [{ ...personA, sourcePage: 1 }, { ...personA, surname: 'SECOND', sourcePage: 3 }], pageCount: 3, skippedPages: 1 };
    populate(personA);
    uploadResult(twoRecords);
    await settle();
    equal(snapshot(), fieldIds.map(() => ''), 'multi-person PDF template never silently takes first record');
    assert(getElement('msg').textContent.startsWith('Multiple documents:'), 'multi-person template gives explicit document-selection error');
    const savedCount = sent.filter(message => message.action === 'saveTemplate').length;
    toolsUpload(twoRecords);
    await settle();
    assert(getElement('pdfPreview').innerHTML.includes('Page 1:') && getElement('pdfPreview').innerHTML.includes('Page 3:') && getElement('pdfPreview').innerHTML.includes('SECOND'), 'Tools displays every shared-reader record with source page');
    assert(getElement('pdfPreview').innerHTML.includes('Unrecognized pages: 1') && getElement('pdfPreview').className.includes('warning'), 'Tools flags skipped pages count');
    equal(sent.filter(message => message.action === 'saveTemplate').length, savedCount, 'reading tools/templates never saves personal data automatically');
    let finishOldTools;
    toolsUpload(new Promise(resolve => { finishOldTools = resolve; }));
    toolsUpload({ records: [{ ...personA, surname: 'NEWEST', sourcePage: 2 }], pageCount: 2, skippedPages: 0 });
    await settle();
    finishOldTools(twoRecords);
    await settle();
    assert(getElement('pdfPreview').innerHTML.includes('NEWEST') && !getElement('pdfPreview').innerHTML.includes('SECOND'), 'late tools upload cannot replace newer file records');
    populate(personA);
    const readCount = readFiles.length;
    getElement('tplPdfDrop').listeners.drop({ preventDefault() {}, dataTransfer: { files: [{ type: 'image/png', size: 26 * 1024 * 1024 }] } });
    equal(snapshot(), fieldIds.map(() => ''), 'failed oversize upload also clears previous person');
    equal(readFiles.length, readCount, 'oversize template is rejected before invoking shared reader');
    equal(loadedScripts, ['lib/pdf.min.js', 'lib/tesseract.min.js', 'lib/document-reader.js'], 'pdf.js, Tesseract and the reader are loaded with the first document, once');
    assert(scriptsAtRead.length > 3 && scriptsAtRead.every(count => count === 3), 'every document is read after the reader scripts have loaded');

    const save = () => getElement('saveTemplateBtn').listeners.click();
    populate({ ...personA, iin: '' });
    save();
    equal(sent.filter(message => message.action === 'saveTemplate').length, 0, 'real save handler rejects missing Kazakhstan IIN');
    equal(getElement('msg').textContent, parser.validatePassportData({ ...personA, iin: '' }).warnings.join('; '), 'save shows exact validator warnings');
    const foreign = { ...personA, nationality: 'DEU', iin: '', documentType: 'identity', authority: 'BERLIN' };
    for (const invalid of [{ surname: '123' }, { name: '**' }, { number: 'X' }, { issueDate: '31.02.2030' }, { gender: '' }]) {
        populate({ ...foreign, ...invalid });
        save();
        equal(sent.filter(message => message.action === 'saveTemplate').length, 0, 'save enforces shared validator for ' + Object.keys(invalid)[0]);
    }
    populate(foreign);
    save();
    const saved = sent.find(message => message.action === 'saveTemplate');
    assert(Boolean(saved), 'complete foreign identity template saves with no IIN');
    if (saved) {
        equal(saved.template.nationality, 'DEU', 'save preserves foreign nationality');
        equal(saved.template.documentType, 'identity', 'save preserves actual identity document type');
        equal(saved.template.issueDate, foreign.issueDate, 'save preserves issuance date');
        equal(saved.template.authority, 'BERLIN', 'save preserves actual foreign authority');
    }
    equal(snapshot(), fieldIds.map(() => ''), 'saved template resets form without silently choosing gender or nationality');

    // Navigate to Templates through the real tab handler to render and wire Use.
    getElement('templateList').innerHTML = '';
    // initTabs scans .tab only during init; register a single tab in a fresh init.
    const tab = getElement('templatesTab');
    tab.getAttribute = () => 'templates';
    doc.querySelectorAll = selector => selector === '.tab' ? [tab] : [];
    init();
    tab.listeners.click.call(tab);
    const use = () => getElement('useTemplate').listeners.click.call(getElement('useTemplate'), { stopPropagation() {} });
    fillResponse = { success: false, error: 'Requested document type is unavailable' };
    use();
    equal(getElement('msg').textContent, fillResponse.error, 'Use reports content fill failure verbatim');
    fillResponse = { success: false, pendingPreview: true };
    use();
    equal(getElement('msg').className, 'msg info', 'Use reports pending preview as pending, not failed or filled');
    assert(getElement('msg').textContent.includes('Подтвердите'), 'pending preview asks user to confirm on page');
    fillResponse = { success: true };
    use();
    equal(getElement('toast').textContent, 'template_sent', 'Use reports successful completed fill');
}

function testRateAndCredentialHandlers() {
    console.log('\n=== Rate callback and credential regressions ===');
    const elements = new Map();
    const getElement = id => {
        if (!elements.has(id)) elements.set(id, {
            value: '', textContent: '', innerHTML: '', className: '', disabled: false, listeners: {},
            style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} },
            addEventListener(event, listener) { this.listeners[event] = listener; },
            querySelectorAll: () => [], appendChild() {}
        });
        return elements.get(id);
    };
    let init;
    const created = [];
    const doc = { getElementById: getElement, documentElement: getElement('root'), querySelectorAll: () => [], body: { appendChild() {} },
        createElement: () => { created.push({ style: {}, listeners: {}, click() {}, addEventListener(event, listener) { this.listeners[event] = listener; } }); return created.at(-1); },
        addEventListener(event, listener) { if (event === 'DOMContentLoaded') init = listener; } };
    class FileReader { readAsText(file) { this.onload({ target: { result: file.text } }); } }
    const storage = { rateSource: 'nbkz' };
    const storageListeners = [];
    const sent = [];
    const rateRequests = [];
    const pageRequests = [];
    const timers = new Map();
    let timerId = 0;
    let tabs = [{ id: 1 }];
    let setError = '';
    const chrome = {
        runtime: { getURL: value => value, getManifest: () => ({ version: 'test' }),
            sendMessage(message, callback) {
                sent.push(message);
                if (!callback) return;
                if (message.action === 'getCurrencyRates') callback(storage.currencyRates || {});
                else if (message.action === 'fetchCurrencyRates') rateRequests.push({ message, callback });
                else callback();
            }
        },
        storage: { local: {
            get: (keys, callback) => callback(structuredClone(storage)),
            set(values, callback) {
                chrome.runtime.lastError = setError ? { message: setError } : null;
                if (!setError) {
                    Object.assign(storage, structuredClone(values));
                    storageListeners.forEach(listener => listener(Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, { newValue }])), 'local'));
                }
                if (callback) callback();
                chrome.runtime.lastError = null;
            }
        }, onChanged: { addListener: listener => storageListeners.push(listener) } },
        tabs: { query: (query, callback) => callback(tabs), sendMessage(id, message, callback) { sent.push(message); pageRequests.push({ message, callback }); } }
    };
    new Function('self', 'document', 'window', 'chrome', 'PassportParser', 'navigator', 't', 'setLang', 'setTimeout', 'clearTimeout', 'Utils', 'FileReader', popupCode)(
        {}, doc, { matchMedia: () => ({ matches: false }) }, chrome, {}, {}, key => key, () => {},
        (callback, delay) => { const id = ++timerId; timers.set(id, { callback, delay }); return id; }, id => timers.delete(id), sharedUtils, FileReader
    );
    init();
    const selectSource = source => { getElement('rateSourceSelect').value = source; getElement('rateSourceSelect').listeners.change(); };
    const sourceUrls = {
        nbkz: 'https://nationalbank.kz/rss/get_rates.cfm',
        kompastour: 'https://online.kz.kompastour.com/search_tour',
        joinup: 'https://online.joinup.kz/search_tour'
    };
    const freshRates = (source, values = {}) => ({ USD: 600, EUR: 700, source, sourceUrl: sourceUrls[source],
        date: sharedUtils.rateDate(), fetchedAt: Date.now(), stale: false, error: null, ...values });
    equal(getElement('currencyRates').innerHTML, '<div>rates_not_loaded</div>', 'fresh install displays no invented currency values');
    getElement('quickUSD').value = '10'; getElement('quickUSD').oninput();
    equal(getElement('quickUSDResult').textContent, 'rate_not_available', 'missing rate never becomes zero or NaN');
    selectSource('nbkz');
    assert(getElement('refreshRatesBtn').disabled && rateRequests.length === 1, 'refresh waits for actual background completion');
    const initial = rateRequests.pop();
    initial.callback({ success: false, rates: {}, error: 'NBK unavailable' });
    equal(getElement('msg').textContent, 'NBK unavailable', 'failed refresh reports exact failure');
    assert(!getElement('refreshRatesBtn').disabled, 'failed refresh restores button');
    assert(getElement('toast').textContent !== 'rates_updated', 'failed refresh never says rates updated');
    selectSource('nbkz');
    rateRequests.pop().callback({ success: true, rates: freshRates('nbkz', { USD: 456.56, EUR: undefined }) });
    equal(getElement('quickUSDResult').textContent, '= 4 566 KZT', 'loaded rate recomputes previously entered quick amount');
    equal(getElement('quickEURResult').textContent, 'rate_not_available', 'partially returned rates do not invent missing currency');
    assert(getElement('rateStatus').textContent.includes(sharedUtils.rateDate()) && getElement('rateStatus').textContent.includes('nbkz'), 'rate view shows actual provider date and source');
    getElement('priceInput').value = '10,50'; getElement('currencyFrom').value = 'USD';
    getElement('calcPriceBtn').listeners.click();
    assert(getElement('priceResult').innerHTML.includes('4794') || getElement('priceResult').innerHTML.includes('4 794'), 'calculator parses decimal comma through shared parser');
    const previousProviderDate = sharedUtils.rateDate(Date.now() - 86400000);
    selectSource('nbkz');
    rateRequests.pop().callback({ success: true, rates: freshRates('nbkz', { date: previousProviderDate }) });
    equal(getElement('quickUSDResult').textContent, 'rate_not_available', 'fresh retrieval cannot make previous provider date usable');
    assert(getElement('rateStatus').textContent.includes(previousProviderDate) && getElement('toast').textContent !== 'rates_updated', 'previous provider date stays explicit and never gets refresh success');
    selectSource('nbkz');
    rateRequests.pop().callback({ success: true, rates: freshRates('nbkz', { fetchedAt: Date.now() - 25 * 3600000 }) });
    equal(getElement('quickUSDResult').textContent, 'rate_not_available', 'current provider date cannot revive a retrieval older than 24 hours');
    selectSource('joinup');
    const olderRequest = rateRequests.pop();
    equal(getElement('quickUSDResult').textContent, 'rate_not_available', 'selecting operator blocks previous NBK conversion immediately');
    selectSource('kompastour');
    const newestRequest = rateRequests.pop();
    olderRequest.callback({ success: true, rates: freshRates('joinup', { USD: 900 }) });
    assert(getElement('refreshRatesBtn').disabled, 'late old source callback cannot complete newer request');
    newestRequest.callback({ success: true, rates: freshRates('kompastour', { USD: 650, date: null }) });
    assert(getElement('rateStatus').textContent.includes('не указана поставщиком'), 'unknown provider date is never fabricated as today');
    equal(getElement('quickUSDResult').textContent, '= 6 500 KZT', 'latest selected operator supplies conversion');
    selectSource('kompastour');
    rateRequests.pop().callback({ success: false, rates: freshRates('kompastour', { USD: 650, stale: true, fetchedAt: Date.now() - 172800000, date: '01.09.2026' }), error: 'Login expired' });
    assert(getElement('currencyRates').innerHTML.includes('650.00') && getElement('rateStatus').textContent.includes('01.09.2026') && getElement('rateStatus').textContent.includes('Login expired'), 'failed refresh preserves real cache and its old metadata with warning');
    equal(getElement('quickUSDResult').textContent, 'rate_not_available', 'stale failed cache cannot be used as current conversion');
    tabs = [];
    selectSource('auto');
    assert(!getElement('refreshRatesBtn').disabled, 'auto refresh with no active tab cannot remain pending');
    tabs = [{ id: 1 }]; selectSource('auto');
    equal(pageRequests.at(-1).message.action, 'extractCurrencyRates', 'auto refresh requests rates instead of treating ping as success');
    pageRequests.pop().callback({ success: false, error: 'No rate table on page' });
    equal(getElement('msg').textContent, 'No rate table on page', 'auto refresh exposes missing actual page rates');
    selectSource('auto');
    pageRequests.pop().callback({ success: true, rates: freshRates('joinup', { USD: 610 }) });
    equal(getElement('quickUSDResult').textContent, '= 6 100 KZT', 'auto refresh converts with actual page rate');
    chrome.storage.local.set({ currencyRates: undefined });
    equal(getElement('quickUSDResult').textContent, 'rate_not_available', 'clearing stored rates clears old live calculations');
    selectSource('nbkz');
    const abandoned = rateRequests.pop();
    const timeout = Array.from(timers.values()).filter(timer => timer.delay === 20000).at(-1);
    timeout.callback();
    assert(!getElement('refreshRatesBtn').disabled && getElement('msg').textContent.includes('истекло'), 'unanswered refresh times out honestly');
    abandoned.callback({ success: true, rates: freshRates('nbkz', { USD: 999 }) });
    equal(getElement('quickUSDResult').textContent, 'rate_not_available', 'late response after timeout cannot revive abandoned rates');

    tabs = [{ id: 8, url: 'https://online.kz.kompastour.com/bron' }];
    chrome.storage.local.set({ currencyRates: freshRates('nbkz', { USD: 456.56 }), rateSource: 'nbkz' });
    selectSource('nbkz');
    equal(getElement('rateSourceSelect').value, 'kompastour', 'actual Kompastour tab overrides saved or manually requested NBK');
    assert(getElement('rateSourceSelect').disabled, 'operator-page source selector is locked to actual operator');
    assert(!getElement('currencyRates').innerHTML.includes('456.56'), 'Kompastour popup never displays previous NBK numbers');
    equal(pageRequests.at(-1).message.action, 'extractCurrencyRates', 'operator refresh first reads actual page quote');
    pageRequests.pop().callback({ success: false, error: 'Page not ready' });
    equal(rateRequests.at(-1).message.source, 'kompastour', 'page extraction failure fetches same operator, never NBK');
    rateRequests.pop().callback({ success: true, rates: freshRates('kompastour', { USD: 672 }) });
    equal(getElement('quickUSDResult').textContent, '= 6 720 KZT', 'Kompastour active-tab conversion uses Kompastour price');
    chrome.storage.local.set({ currencyRates: freshRates('joinup', { USD: 999 }), rateSource: 'joinup' });
    equal(getElement('rateSourceSelect').value, 'kompastour', 'another tab cannot change active operator source');
    equal(getElement('quickUSDResult').textContent, '= 6 720 KZT', 'another operator flat update cannot overwrite active operator quote');
    chrome.storage.local.set({ operatorRates: { kompastour: freshRates('kompastour', { USD: 675 }), joinup: freshRates('joinup', { USD: 998 }) } });
    equal(getElement('quickUSDResult').textContent, '= 6 750 KZT', 'per-operator map applies only actual operator record');
    tabs = [{ id: 9, url: 'https://online.joinup.kz/bron' }];
    getElement('refreshRatesBtn').listeners.click();
    equal(getElement('rateSourceSelect').value, 'joinup', 'switching actual tab changes locked source');
    pageRequests.pop().callback({ success: true, rates: freshRates('joinup', { USD: 680 }) });
    equal(getElement('quickUSDResult').textContent, '= 6 800 KZT', 'new actual operator replaces previous quote');
    tabs = [{ id: 10, url: 'https://example.org/' }];
    getElement('refreshRatesBtn').listeners.click();
    equal(getElement('rateSourceSelect').value, '', 'leaving operator tab does not choose default NBK');
    assert(!getElement('rateSourceSelect').disabled && !getElement('refreshRatesBtn').disabled, 'nonoperator page allows explicit choice without hanging');
    equal(getElement('quickUSDResult').textContent, 'rate_not_available', 'nonoperator page does not retain unrelated operator conversion');

    getElement('credOperator').value = 'joinup'; getElement('credLogin').value = 'synthetic-account'; getElement('credPassword').value = '  synthetic password  ';
    getElement('saveCredBtn').listeners.click();
    equal(storage.operatorCreds.joinup[0].password, '  synthetic password  ', 'credential save preserves meaningful password whitespace');
    storage.autoLoginAt = { joinup: 1 };
    equal(getElement('credPassword').value, '', 'new saved password is removed from input');
    getElement('credLogin').value = 'synthetic-account'; getElement('credPassword').value = ' updated password ';
    getElement('saveCredBtn').listeners.click();
    equal(storage.operatorCreds.joinup[0].password, ' updated password ', 'existing account password updates exactly');
    equal(storage.autoLoginAt, {}, 'a corrected password may be tried at once');
    equal(getElement('credPassword').value, '', 'updated password is also removed from input');
    setError = 'Storage quota exceeded'; getElement('credLogin').value = 'synthetic-account'; getElement('credPassword').value = 'not-saved';
    getElement('saveCredBtn').listeners.click();
    equal(getElement('msg').textContent, 'Storage quota exceeded', 'credential storage failure cannot report success');
    equal(storage.operatorCreds.joinup[0].password, ' updated password ', 'failed update preserves saved credentials');
    setError = '';

    console.log('\n=== Settings import asks first ===');
    const importFile = settings => {
        getElement('importBtn').listeners.click();
        const input = created.at(-1);
        input.files = [{ size: 100, text: JSON.stringify(settings) }];
        input.listeners.change({ target: input });
    };
    const before = JSON.stringify(storage);
    importFile({ data: { autoFill: true, defaultEmail: 'import@example.com', touristTemplates: [{ id: 'tpl_1', templateName: 'Tourist 1' }],
        operatorCreds: { joinup: [{ login: 'x', password: 'y' }] } } });
    equal(JSON.stringify(storage), before, 'a chosen file changes nothing by itself');
    equal(getElement('importConfirm').hidden, false, 'the file contents are shown for confirmation');
    equal(getElement('importSummary').textContent, 'import_confirm\nemail: import@example.com\nauto_fill: import_on\ntemplates: 1 — import_replaces', 'the confirmation names every setting the file changes');
    getElement('importCancelBtn').listeners.click();
    equal(getElement('importConfirm').hidden, true, 'Cancel closes the confirmation');
    getElement('importApplyBtn').listeners.click();
    equal(JSON.stringify(storage), before, 'a cancelled import cannot be applied afterwards');
    importFile({ autoFill: false });
    equal(getElement('importSummary').textContent, 'import_confirm\nauto_fill: import_off', 'turning autofill off is named as well');
    importFile({ data: { autoFill: true, defaultEmail: 'import@example.com' } });
    getElement('importApplyBtn').listeners.click();
    assert(storage.autoFill === true && storage.defaultEmail === 'import@example.com', 'Apply saves the settings of the last chosen file');
    equal(getElement('importConfirm').hidden, true, 'Apply closes the confirmation');
    equal(getElement('msg').textContent, 'settings_imported', 'Apply reports the import');
    const applied = JSON.stringify(storage);
    importFile({ autoFill: false });
    importFile({ customDomains: [{ pattern: 'https://*.example.com/*', siteId: 'anex' }], operatorCreds: {} });
    equal(getElement('msg').textContent, 'import_empty', 'a file without settings is reported, not confirmed');
    equal(getElement('importConfirm').hidden, true, 'and the file chosen before it is no longer on offer');
    getElement('importApplyBtn').listeners.click();
    equal(JSON.stringify(storage), applied, 'nor can it be applied');
}

testTemplateHandlers().then(testRateAndCredentialHandlers).catch(error => { failed++; console.error(error); }).finally(() => {
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exitCode = failed ? 1 : 0;
});

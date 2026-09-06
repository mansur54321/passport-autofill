// Real DOM integration check. Run: node tests/test-workflow.js (requires Chromium).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const SRC = path.join(__dirname, '..', 'src');

function bootstrap() {
    window.messages = [];
    window.storage = { currencyRates: { USD: 600, EUR: 720, RUB: 7, source: 'joinup', sourceUrl: 'https://online.joinup.kz/search_tour', fetchedAt: Date.now(), stale: false },
        customDomains: [{ pattern: 'http://127.0.0.1/*', siteId: 'joinup' }], autoFill: true };
    window.storageListeners = [];
    window.chrome = {
        runtime: {
            getURL: p => '/' + p,
            sendMessage(message, callback) {
                messages.push(message);
                if (message.action === 'saveOperatorRates') chrome.storage.local.set({ currencyRates: message.rates, operatorRates: { ...storage.operatorRates, [message.rates.source]: message.rates } });
                if (callback) callback({});
            },
            onMessage: { addListener(fn) { window.messageListener = fn; } }
        },
        storage: {
            local: {
                get(keys, callback) { callback({ ...storage }); },
                set(values) {
                    const changes = Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, { newValue }]));
                    Object.assign(storage, values);
                    storageListeners.forEach(fn => fn(changes, 'local'));
                }
            },
            onChanged: { addListener(fn) { storageListeners.push(fn); } }
        }
    };
    window.scanCalls = 0;
    window.pdfjsLib = {
        GlobalWorkerOptions: {},
        getDocument() { return { promise: Promise.resolve({
            numPages: window.pdfPages?.length || 1,
            getPage: async number => ({
                getTextContent: async () => ({ items: [{ str: window.pdfPages ? pdfPages[number - 1] : window.pdfText || '' }] }),
                getViewport: () => ({ width: 400, height: 100 }),
                render: () => ({ promise: Promise.resolve() })
            }),
            destroy: async () => {}
        }) }; }
    };
    window.Tesseract = {
        PSM: { SINGLE_BLOCK: 6 },
        createWorker: async () => ({
            setParameters: async () => {}, terminate: async () => {},
            recognize: async () => {
                scanCalls++;
                return { data: { text: 'P<DEUERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL898902C36DEU7408122F3204153<<<<<<<<<<<<<<<4\n16.04.2022' } };
            }
        })
    };
}

async function scenario() {
    const result = document.getElementById('result');
    const check = (condition, name) => { if (!condition) throw new Error(name); checks.push(name); };
    const checks = [];
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const until = async condition => {
        const deadline = Date.now() + 5000;
        while (!condition() && Date.now() < deadline) await pause(50);
    };
    const field = (key, index = 1) => document.querySelector(`[name="frm[People][${index}][${key}]"]`);
    const template = { surname: 'ERIKSSON', name: 'ANNA MARIA', number: 'L898902C3',
        nationality: 'DEU', gender: '0', birthDate: '12.08.1974', issueDate: '16.04.2022',
        validDate: '15.04.2032', documentType: 'passport', phone: '+77010000000', iin: '' };
    try {
        await pause(400);
        const api = window.PassportAutoFill;
        check(await api.fillFromTemplate(template, '1', null) === true, 'full template fill resolves success');
        check(field('NATIONALITY').value === 'de', 'DEU stays German, not KAZ');
        check(field('MOBILE').value === template.phone, 'required JoinUp MOBILE populated');
        check(field('PGIVEN').value === template.issueDate, 'issue date retained');
        check(field('LASTNAME_LNAME').value === template.surname && field('PNUMBER').value === template.number, 'person fields filled');
        field('PGIVEN').value = '01.01.1970';
        field('PGIVEN').dispatchEvent(new Event('input', { bubbles: true }));
        check(field('PGIVEN').getAttribute('aria-invalid') === 'true', 'manual issue before birth highlighted');
        field('BORN').value = '01.01.1960';
        field('BORN').dispatchEvent(new Event('change', { bubbles: true }));
        check(!field('PGIVEN').hasAttribute('aria-invalid'), 'changing related date clears stale manual error');
        check(!api.validateTouristField('INN', '', { nationalityOption: { text: 'Украина', value: '7' } }), 'Ukraine ID7 never requires KZ IIN');
        field('PNUMBER').value = 'UNCHANGED';
        check(await api.fillFromTemplate({ ...template, nationality: 'JPN' }, '1', null) === false, 'missing nationality aborts');
        check(field('PNUMBER').value === 'UNCHANGED', 'failed nationality leaves person fields untouched');
        await api.fillFromTemplate({ ...template, gender: '' }, '1', null);
        const unrelated = await new Promise(resolve => messageListener({ action: 'fillTemplate', template: { ...template, nationality: 'JPN' } }, {}, resolve));
        check(!unrelated.success && !unrelated.pendingPreview, 'old preview is not attributed to an unrelated failed template');
        document.querySelector('#fs-preview-modal .fs-btn-cancel').click();
        const waitingRequest = new Promise(resolve => messageListener({ action: 'fillTemplate', template: { ...template, nationality: 'JPN' } }, {}, resolve));
        const ownPreview = await new Promise(resolve => messageListener({ action: 'fillTemplate', template: { ...template, gender: '' } }, {}, resolve));
        check(ownPreview.pendingPreview && !ownPreview.success, 'invalid template response owns its preview');
        const concurrent = await waitingRequest;
        check(!concurrent.success && !concurrent.pendingPreview, 'waiting request cannot borrow another request preview');
        document.querySelector('#fs-preview-modal .fs-btn-cancel').click();
        field('IDENTITY_DOCUMENT').innerHTML = '<option value="9">Иные документы</option>';
        const response = await new Promise(resolve => messageListener({ action: 'fillTemplate', template }, {}, resolve));
        check(response.success === false, 'message waits for rejected document selection');
        field('IDENTITY_DOCUMENT').innerHTML = '<option value="p">Заграничный паспорт</option>';
        await api.handlePdf(new File(['scan'], 'one.pdf', { type: 'application/pdf' }), '1', null);
        check(document.querySelector('#fs-preview-modal .fs-ocr-warning'), 'single scanned PDF requires preview even with autoFill on');
        document.querySelector('#fs-preview-modal .fs-btn-cancel').click();
        const currentUserAgent = navigator.userAgent;
        Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Firefox' });
        const send = chrome.runtime.sendMessage;
        chrome.runtime.sendMessage = (message, callback) => message.action === 'parseDocument'
            ? DocumentReader.read(new Blob([message.data], { type: 'application/pdf' }), { pdfjs: pdfjsLib }).then(callback) : send(message, callback);
        field('PNUMBER').value = 'DO-NOT-FILL';
        await api.handlePdf(new File(['scan'], 'firefox.pdf', { type: 'application/pdf' }), '1', null);
        check(document.querySelector('#fs-preview-modal .fs-ocr-warning') && field('PNUMBER').value === 'DO-NOT-FILL', 'valid Firefox OCR data never bypasses review with autoFill on');
        document.querySelector('#fs-preview-modal .fs-btn-cancel').click();
        Object.defineProperty(navigator, 'userAgent', { configurable: true, value: currentUserAgent });
        chrome.runtime.sendMessage = send;
        window.pdfText = 'PASSPORT\nIIN\nN12345678\nERIKSSON\nANNA\n900115499990\nKAZ\n20.06.2023\n19.06.2033';
        await api.handlePdf(new File(['text'], 'uncertain.pdf', { type: 'application/pdf' }), '1', null);
        check(document.querySelector('#fs-preview-modal .fs-ocr-warning') && field('PNUMBER').value === 'DO-NOT-FILL', 'uncertain printed names never auto-fill');
        document.querySelector('#fs-preview-modal .fs-btn-cancel').click();
        window.pdfText = '';
        window.pdfPages = ['P<DEUERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL898902C36DEU7408122F3204153<<<<<<<<<<<<<<<4\n16.04.2022', 'BANK STATEMENT\nACCOUNT TRANSACTIONS', 'P<DEUERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL898902C36DEU7408122F3204153<<<<<<<<<<<<<<<4\n16.04.2022'];
        await api.handlePdf(new File(['multiple'], 'two-documents.pdf', { type: 'application/pdf' }), '1', null);
        check(document.querySelectorAll('.fs-group-row').length === 2 && document.querySelector('#fs-preview-modal').textContent.includes('Page 3'), 'multiple document pages kept separate; support page skipped');
        document.querySelector('#fs-preview-modal .fs-btn-cancel').click();
        window.pdfPages = null;
        storage.defaultPhone = template.phone;
        field('PNUMBER').value = 'GROUP-ONE';
        field('PNUMBER', 2).value = 'GROUP-TWO';
        scanCalls = 0;
        const transfer = new DataTransfer();
        transfer.items.add(new File(['one'], 'one.pdf', { type: 'application/pdf' }));
        transfer.items.add(new File(['two'], 'two.pdf', { type: 'application/pdf' }));
        document.querySelector('.fs-passport-dropzone').dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: transfer }));
        await until(() => scanCalls === 2 && document.querySelector('.fs-group-row'));
        check(scanCalls === 2, 'both group PDF scans use OCR');
        check(document.querySelectorAll('.fs-group-row').length === 2 && !Array.from(document.querySelectorAll('.fs-group-row')).some(row => row.textContent.includes('OK')), 'group OCR rows are CHECK, never trusted OK');
        document.querySelector('#fs-preview-modal .fs-btn-fill').click();
        await pause(100);
        check(document.querySelector('#preview-birth') && document.querySelector('.fs-ocr-warning') && field('PNUMBER').value === 'GROUP-ONE', 'group OCR requires full individual review before filling');
        const edit = (id, value) => { const input = document.getElementById(id); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); };
        edit('preview-issued', '01.01.1900');
        check(document.getElementById('preview-issued').getAttribute('aria-invalid') === 'true' && document.querySelector('#fs-preview-modal .fs-btn-fill').disabled, 'issue date error is highlighted and blocks preview');
        edit('preview-issued', template.issueDate);
        edit('preview-nationality', '');
        check(document.getElementById('preview-nationality').getAttribute('aria-invalid') === 'true', 'nationality error highlighted');
        edit('preview-nationality', 'DEU');
        edit('preview-gender', '');
        check(document.querySelector('#fs-preview-modal .fs-btn-fill').disabled, 'missing gender disables fill');
        edit('preview-gender', '0');
        edit('preview-documentType', '');
        check(document.querySelector('#fs-preview-modal .fs-btn-fill').disabled, 'unknown document type cannot silently default to passport');
        edit('preview-documentType', 'passport');
        check(!document.querySelector('#fs-preview-modal .fs-btn-fill').disabled, 'correcting preview re-enables fill');
        document.querySelector('#fs-preview-modal .fs-btn-fill').click();
        await until(() => document.querySelector('#fs-preview-modal h3')?.textContent.includes('Tourist 2'));
        check(field('PNUMBER').value === template.number && field('PNUMBER', 2).value === 'GROUP-TWO' && document.querySelector('#preview-birth'), 'group advances only after confirming previous person');
        document.querySelector('#fs-preview-modal .fs-btn-cancel').click();
        await pause(300);
        check(field('PNUMBER', 2).value === 'GROUP-TWO', 'cancelling individual review stops remaining group fills');
        document.querySelector('.CLAIMPRICE').textContent = '1200 USD';
        await pause(800);
        check(document.querySelector('#fs-price-widget .current-price').textContent.includes('1200'), 'monitor updates after DOM price change');
        check(document.querySelector('.CLAIMPRICE .fs-price-kzt').textContent.includes('720 000'), 'inline converter uses stored USD600');
        chrome.storage.local.set({ currencyRates: { ...storage.currencyRates, USD: 700, EUR: 800, RUB: 7 } });
        await pause(400);
        check(document.querySelector('.CLAIMPRICE .fs-price-kzt').textContent.includes('840 000'), 'inline converter reacts to rate update');
        storage.priceCompare = {
            Fstravel: { price: 1000, currency: 'EUR', timestamp: Date.now() },
            Kompastour: { price: 1100, currency: 'USD', timestamp: Date.now() }
        };
        chrome.storage.local.set({ operatorRates: {
            fstravel: { ...storage.currencyRates, EUR: 800, source: 'fstravel', sourceUrl: 'https://b2b.fstravel.asia/' },
            kompastour: { ...storage.currencyRates, USD: 700, source: 'kompastour', sourceUrl: 'https://online.kz.kompastour.com/search_tour' }
        } });
        document.querySelector('#fs-compare-btn').click();
        const comparison = document.querySelector('#fs-compare-widget');
        check((comparison.textContent.match(/BEST/g) || []).length === 1, 'one final BEST after currency conversion');
        const rows = Array.from(comparison.querySelectorAll('div')).filter(div => div.textContent.includes('BEST') && div.textContent.includes('Kompastour') && !div.textContent.includes('Fstravel'));
        check(rows.length > 0, '1100 USD wins over 1000 EUR with explicit rates');
        delete storage.priceCompare.Fstravel;
        document.querySelector('#fs-compare-btn').click();
        check(!!document.querySelector('#fs-compare-widget a[href="https://b2b.fstravel.com/"]'), 'FUN&SUN comparison opens current .com agent portal');
        result.dataset.result = 'passed';
        result.textContent = JSON.stringify(checks);
    } catch (error) {
        result.dataset.result = 'failed';
        result.textContent = JSON.stringify({ checks, error: error.message, stack: error.stack });
    }
}

const form = index => `<fieldset><legend class="legend-tag">Tourist ${index}</legend><div class="tourist" data-peopleinc="${index}" id="tourist${index}">
${['LASTNAME_LNAME','FIRSTNAME_LNAME','PNUMBER','BORN','PGIVEN','PVALID','MOBILE'].map(key => `<label>${key}<input class="required" name="frm[People][${index}][${key}]"></label>`).join('')}
${['INN','EMAIL','PGIVENORG','PSERIE'].map(key => `<input name="frm[People][${index}][${key}]"><br>`).join('')}
<select name="frm[People][${index}][NATIONALITY]"><option value="7">Украина</option><option value="61">Казахстан</option><option value="de">Германия</option></select>
<select name="frm[People][${index}][HUMAN]"><option value="MR">MR</option><option value="MRS">MRS</option></select>
<select name="frm[People][${index}][MALE]"><option value="1">M</option><option value="0">F</option></select>
<select name="frm[People][${index}][IDENTITY_DOCUMENT]"><option value="p">Заграничный паспорт</option></select>
</div></fieldset>`;
const html = `<!doctype html><meta charset="utf-8"><body><pre id="result"></pre>${form(1)}${form(2)}<div class="CLAIMPRICE">1000 USD</div><button class="calc">Calculate</button>
<script>(${bootstrap})();</script><script src="/lib/utils.js"></script><script src="/i18n.js"></script><script src="/passport-parser.js"></script><script src="/lib/document-reader.js"></script><script src="/content.js"></script><script>(${scenario})();</script>`;

const server = http.createServer((req, res) => {
    if (req.url === '/bron') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end(html); }
    const file = ['lib/utils.js','lib/document-reader.js','i18n.js','passport-parser.js','content.js'].find(name => req.url === '/' + name);
    if (!file) { res.statusCode = 404; return res.end(); }
    res.setHeader('Content-Type', 'application/javascript');
    res.end(fs.readFileSync(path.join(SRC, file)));
});
server.listen(0, '127.0.0.1', () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'passport-workflow-'));
    const child = spawn(process.env.PASSPORT_CHROMIUM || 'chromium', [
        '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-background-networking', '--disable-extensions',
        '--user-data-dir=' + profile, '--dump-dom', '--virtual-time-budget=30000',
        `http://127.0.0.1:${server.address().port}/bron`
    ]);
    let output = '';
    child.stdout.on('data', data => output += data);
    child.stderr.resume();
    const deadline = setTimeout(() => child.kill(), 30000);
    child.on('error', error => { console.error(error.message); process.exitCode = 1; server.close(); clearTimeout(deadline); });
    child.on('close', () => {
        clearTimeout(deadline); server.close();
        fs.rmSync(profile, { recursive: true, force: true });
        const report = output.match(/<pre id="result"[^>]*>(.*?)<\/pre>/s);
        console.log(report ? report[0] : output.slice(0, 500));
        try { assert.match(report?.[0] || '', /data-result="passed"/); }
        catch { process.exitCode = 1; }
    });
});

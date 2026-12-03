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
                // Stands in for the extension's parser document: the real reader behind the real message shape.
                if (message.action === 'prepareParser') return callback({ target: 'offscreen' });
                if (message.action === 'parseDocument') return void DocumentReader.readEncoded(message, { pdfjs: pdfjsLib }).then(callback, error => callback({ error: error.message }));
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
        // An IIN typed into the form is compared with the birth date and gender next to it.
        const iinHint = () => field('INN').nextElementSibling.classList.contains('fs-live-validation') ? field('INN').nextElementSibling.textContent : '';
        const type = (key, value, event) => { field(key).value = value; field(key).dispatchEvent(new Event(event, { bubbles: true })); };
        type('INN', '740812400004', 'input');
        check(iinHint() === 'Does not match birth date', 'typed IIN that disagrees with the birth date gets a warning');
        check(!field('INN').hasAttribute('aria-invalid'), 'the IIN warning does not mark the field invalid');
        type('BORN', '12.08.1974', 'change');
        check(iinHint() === '', 'correcting the birth date clears the IIN warning');
        check(field('PGIVEN').nextElementSibling?.textContent === 'Issue date cannot be before birth date', 'the issue date keeps its own message meanwhile');
        type('MALE', '1', 'change');
        check(iinHint() === 'Does not match gender', 'changing the gender brings the IIN warning back');
        type('MALE', '0', 'change');
        check(iinHint() === '', 'matching gender clears the IIN warning');
        type('INN', '', 'input');
        type('BORN', '01.01.1960', 'change');
        field('PNUMBER').value = 'UNCHANGED';
        check(await api.fillFromTemplate({ ...template, nationality: 'JPN' }, '1', null) === false, 'missing nationality aborts');
        check(field('PNUMBER').value === 'UNCHANGED', 'failed nationality leaves person fields untouched');

        // Tourist 2: fields a document may lack, over several fills, and the check after a fill.
        const zone2 = document.querySelectorAll('.fs-passport-dropzone')[1];
        const status2 = () => zone2.querySelector('.fs-status-text').innerText;
        for (const key of ['PGIVEN', 'MOBILE']) field(key, 2).classList.remove('required');
        const complete = { ...template, authority: 'MIA', email: 'first@example.com' };
        const bare = { ...template, number: 'N11223344', issueDate: '', authority: '', phone: '', email: '' };
        const optional = ['PGIVEN', 'PGIVENORG', 'MOBILE', 'EMAIL'];
        check(await api.fillFromTemplate(complete, '2', zone2) === true && field('PGIVENORG', 2).value === 'MIA' && field('EMAIL', 2).value === complete.email, 'issuing authority and email filled');
        check(await api.fillFromTemplate(bare, '2', zone2) === true && optional.every(key => field(key, 2).value === ''), 'document without issue data removes what the previous document filled');
        const typed = { PGIVEN: '05.05.2020', PGIVENORG: 'TYPED', MOBILE: '+77025550000', EMAIL: 'agent@example.com' };
        for (const key of optional) field(key, 2).value = typed[key];
        check(await api.fillFromTemplate(bare, '2', zone2) === true && optional.every(key => field(key, 2).value === typed[key]), 'fields typed by the agent survive a document without those values');
        // The page rewrites a field after the extension wrote it; the fill must not report success.
        const rewritten = async (name, key, event, rewrite) => {
            field('MALE', 2).value = '1';
            const listener = () => rewrite();
            field(key, 2).addEventListener(event, listener);
            const filled = await api.fillFromTemplate(complete, '2', zone2);
            field(key, 2).removeEventListener(event, listener);
            check(filled === false && status2() === 'Form changed; check fields before booking', name);
        };
        await rewritten('rewritten IIN is reported', 'INN', 'blur', () => { field('INN', 2).value = '000'; });
        await rewritten('rewritten issue date is reported', 'PGIVEN', 'blur', () => { field('PGIVEN', 2).value = '2022-04-16'; });
        await rewritten('changed passenger title is reported', 'PVALID', 'blur', () => { field('HUMAN', 2).value = 'MR'; });
        await rewritten('reverted gender is reported', 'MALE', 'change', () => queueMicrotask(() => { field('MALE', 2).value = '1'; }));
        check(await api.fillFromTemplate(complete, '2', zone2) === true && status2() === 'Done!', 'same data fills once the page leaves the fields alone');
        field('MALE', 2).innerHTML = '<option value="1">M</option>';
        check(await api.fillFromTemplate(complete, '2', zone2) === false && status2() === 'Gender not available', 'missing gender option is reported');
        field('MALE', 2).innerHTML = '<option value="1">M</option><option value="0">F</option>';
        for (const key of ['PGIVEN', 'MOBILE']) field(key, 2).classList.add('required');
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
        field('PNUMBER').value = 'DO-NOT-FILL';
        await api.handlePdf(new File(['scan'], 'one.pdf', { type: 'application/pdf' }), '1', null);
        check(document.querySelector('#fs-preview-modal .fs-ocr-warning') && field('PNUMBER').value === 'DO-NOT-FILL', 'valid OCR data never bypasses review with autoFill on');
        document.querySelector('#fs-preview-modal .fs-btn-cancel').click();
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
        scanCalls = 0;
        zone2.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: transfer }));
        await until(() => scanCalls === 2 && document.querySelector('.fs-group-row'));
        const targets = Array.from(document.querySelectorAll('.fs-group-row'), row => row.textContent.match(/→ Tourist (\S+)/)?.[1]);
        check(targets.join() === '2,-' && document.querySelector('#fs-preview-modal h3').textContent.includes('2 documents → 1 tourists'), 'files dropped on tourist 2 start from tourist 2');
        document.querySelector('#fs-preview-modal .fs-btn-cancel').click();
        document.querySelector('.CLAIMPRICE').textContent = '1200 USD';
        await pause(800);
        check(document.querySelector('#fs-price-widget .current-price').textContent.includes('1200'), 'monitor updates after DOM price change');
        check(document.querySelector('.CLAIMPRICE .fs-price-kzt').textContent.includes('720 000'), 'inline converter uses stored USD600');
        chrome.storage.local.set({ currencyRates: { ...storage.currencyRates, USD: 700, EUR: 800, RUB: 7 } });
        await pause(400);
        check(document.querySelector('.CLAIMPRICE .fs-price-kzt').textContent.includes('840 000'), 'inline converter reacts to rate update');
        // A price element appears inside the one already converted, with its thousands grouped by a comma.
        const claim = document.querySelector('.CLAIMPRICE');
        const amount = Object.assign(document.createElement('span'), { className: 'amount_money', textContent: '1,200 USD' });
        claim.firstChild.textContent = 'Total: ';
        claim.insertBefore(amount, claim.querySelector('.fs-price-kzt'));
        await pause(800);
        check(claim.querySelectorAll('.fs-price-kzt').length === 1 && !!amount.querySelector('.fs-price-kzt'), 'nested price elements show one conversion');
        check(amount.querySelector('.fs-price-kzt').textContent.includes('840 000') && document.querySelector('#fs-price-widget .current-price').textContent === '1200 USD', '1,200 USD is twelve hundred');
        claim.textContent = '1200 USD';
        await pause(800);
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
        '--user-data-dir=' + profile, '--dump-dom', '--virtual-time-budget=60000',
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

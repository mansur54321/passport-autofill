// Real DOM rate/price regression check. Run: node tests/test-page-rates.js (requires Chromium).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const SRC = path.join(__dirname, '..', 'src');

function bootstrap() {
    window.storage = { currencyRates: { USD: 700, source: 'joinup', sourceUrl: 'https://online.joinup.kz/search_tour', fetchedAt: Date.now(), stale: false },
        customDomains: [{ pattern: 'http://127.0.0.1/*', siteId: 'joinup' }], rateSource: 'nbkz' };
    const listeners = [];
    window.chrome = {
        runtime: { getURL: p => '/' + p, sendMessage(message, callback) {
            if (message.action === 'saveOperatorRates') {
                chrome.storage.local.set({ currencyRates: message.rates, operatorRates: { ...storage.operatorRates, [message.rates.source]: message.rates } });
            }
            if (callback) callback({});
        }, onMessage: { addListener(fn) { window.messageListener = fn; } } },
        storage: {
            local: {
                get(_keys, callback) { callback({ ...storage }); },
                set(values) {
                    const changes = Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, { newValue }]));
                    Object.assign(storage, values);
                    listeners.forEach(fn => fn(changes, 'local'));
                }
            },
            onChanged: { addListener(fn) { listeners.push(fn); } }
        }
    };
}

async function scenario() {
    const checks = [];
    const check = (condition, name) => { if (!condition) throw new Error(name); checks.push(name); };
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const report = document.getElementById('result');
    try {
        await pause(1000);
        const price = document.querySelector('.CLAIMPRICE');
        price.firstChild.data = '1100 USD';
        await pause(1000);
        check(document.querySelector('#fs-price-widget .current-price').textContent === '1100 USD', 'characterData updates monitor after idle');
        check(price.querySelector('.fs-price-kzt').textContent.includes('770 000'), 'characterData updates inline conversion');
        chrome.storage.local.set({ currencyRates: { ...storage.currencyRates, source: 'kompastour', sourceUrl: 'https://online.kz.kompastour.com/search_tour', USD: 999 } });
        await pause(500);
        check(!price.querySelector('.fs-price-kzt'), 'JoinUp never uses saved Kompastour rate');
        chrome.storage.local.set({ currencyRates: { USD: 504 } });
        await pause(500);
        check(!price.querySelector('.fs-price-kzt'), 'legacy fabricated cache without source is never converted');
        chrome.storage.local.set({ currencyRates: { USD: 700, source: 'joinup', sourceUrl: 'https://online.joinup.kz/search_tour', fetchedAt: Date.now(), stale: false } });
        await pause(1000);
        let mutationCount = 0;
        const observer = new MutationObserver(records => mutationCount += records.length);
        observer.observe(document.body, { childList: true, characterData: true, subtree: true });
        await pause(1000);
        observer.disconnect();
        check(mutationCount === 0, 'monitor/converter settle without self-triggered mutation loop');

        const block = document.createElement('div');
        block.className = 'currency-row-block';
        block.textContent = '1 USD = 650,25 KZT';
        document.body.appendChild(block);
        await pause(1000);
        check(storage.currencyRates.USD === 650.25 && storage.currencyRates.source === 'joinup', 'current operator wins over saved NBK preference');
        chrome.storage.local.set({ rateSource: 'auto' });
        await pause(1000);
        check(storage.currencyRates.USD === 650.25, 'source switch in the popup leaves the rates taken from this page alone');
        chrome.storage.local.set({ currencyRates: { ...storage.currencyRates, source: 'kompastour', sourceUrl: 'https://online.kz.kompastour.com/search_tour', USD: 999 } });
        await pause(500);
        check(price.querySelector('.fs-price-kzt').textContent.includes('715 275'), 'other tab rate cannot replace this operator conversion');
        const refreshed = await new Promise(resolve => messageListener({ action: 'extractCurrencyRates' }, {}, resolve));
        check(refreshed.success && refreshed.rates.source === 'joinup' && refreshed.rates.USD === 650.25, 'refresh responds with actual current operator rates');
        block.textContent = '1 USD = -504,25 KZT';
        await pause(1000);
        check(storage.currencyRates.USD === 650.25, 'negative Fstravel rate rejected');

        block.remove();
        const table = document.createElement('table');
        table.className = 'currency';
        table.innerHTML = '<tbody><tr><th data-currency="{}">$</th></tr><tr><td>-504,25 KZT</td></tr></tbody>';
        document.body.appendChild(table);
        await pause(1000);
        check(storage.currencyRates.USD === 650.25, 'negative SAMO rate rejected');
        table.querySelector('td').firstChild.data = '504,25 KZT';
        await pause(1000);
        check(storage.currencyRates.USD === 504.25, 'SAMO decimal rate retains fraction');
        check(price.querySelector('.fs-price-kzt').textContent.includes('554 675'), 'valid page rate reaches inline converter');
        table.innerHTML = '<tbody><tr><th>Date</th><th data-currency="{}">$</th></tr><tr><td>01.01.2020</td><td>99 KZT</td></tr></tbody>';
        await pause(1000);
        const oldRates = await new Promise(resolve => messageListener({ action: 'extractCurrencyRates' }, {}, resolve));
        check(!oldRates.success && oldRates.rates.stale && !price.querySelector('.fs-price-kzt'), 'old effective rate is not made current by reading it today');
        report.dataset.result = 'passed';
        report.textContent = JSON.stringify(checks);
    } catch (error) {
        report.dataset.result = 'failed';
        report.textContent = JSON.stringify({ checks, error: error.message });
    }
}

const files = ['lib/utils.js', 'i18n.js', 'passport-parser.js', 'content.js'];
const html = `<!doctype html><meta charset="utf-8"><body><pre id="result"></pre><div class="CLAIMPRICE">1000 USD</div>
<script>(${bootstrap})();</script>${files.map(file => `<script src="/${file}"></script>`).join('')}<script>(${scenario})();</script>`;
const server = http.createServer((req, res) => {
    if (req.url === '/bron') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end(html); }
    const file = files.find(name => req.url === '/' + name);
    if (!file) { res.statusCode = 404; return res.end(); }
    res.setHeader('Content-Type', 'application/javascript');
    res.end(fs.readFileSync(path.join(SRC, file)));
});
server.listen(0, '127.0.0.1', () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'passport-rates-'));
    const child = spawn(process.env.PASSPORT_CHROMIUM || 'chromium', [
        '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-background-networking', '--disable-extensions',
        '--user-data-dir=' + profile, '--dump-dom', '--virtual-time-budget=20000',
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
        const report = output.match(/<pre id="result"[^>]*>(.*?)<\/pre>/s)?.[0] || output.slice(0, 500);
        console.log(report);
        try { assert.match(report, /data-result="passed"/); }
        catch { process.exitCode = 1; }
    });
});

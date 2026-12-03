const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const SRC = path.join(__dirname, '..', 'src');

const context = { self: {}, URL };
vm.runInNewContext(fs.readFileSync(path.join(SRC, 'lib/utils.js'), 'utf8'), context);
const { parseDecimal, parsePrice } = context.self.Utils;

for (const [input, expected] of [
    [504.25, 504.25], ['504.25', 504.25], ['598,75', 598.75], ['6.50', 6.5],
    ['0.041', 0.041], ['504.250', 504.25], ['1,234', 1.234],
    ['1 234,56', 1234.56], ['1\u00a0234.56', 1234.56], ['1\u202f234,56', 1234.56],
    ['1,234.56', 1234.56], ['1.234,56', 1234.56], ['1,234,567', 1234567],
    ['1.234.567', 1234567], [' +5.5 ', 5.5], ['-12,25', -12.25], [0, 0]
]) assert.strictEqual(parseDecimal(input), expected, String(input));

for (const input of [null, undefined, true, {}, '', ' ', Infinity, NaN, 'Infinity',
    '1e4', '1.2.3', '12 34', '1,23,456', '20 RUB', '1,234.5.6', '9'.repeat(400)]) {
    assert.strictEqual(parseDecimal(input), null, String(input));
}

for (const [input, amount, currency] of [
    ['Total: 1 234,56 USD', 1234.56, 'USD'], ['598.75 KZT', 598.75, 'KZT'],
    ['$ 1,234.56', 1234.56, 'USD'], ['€ 1.234,56', 1234.56, 'EUR'],
    ['1\u00a0234,50 ₽', 1234.5, 'RUB'], ['£12.25', 12.25, 'GBP'],
    ['Стоимость: 5 000 ₸', 5000, 'KZT'], ['usd 20', 20, 'USD'], ['0 KZT', 0, 'KZT'],
    ['12,500 KZT', 12500, 'KZT'], ['1,500 USD', 1500, 'USD'], ['$ 999,000', 999000, 'USD'],
    ['12,50 KZT', 12.5, 'KZT'], ['1,5000 USD', 1.5, 'USD'], ['0,500 USD', 0.5, 'USD'], ['1.500 USD', 1.5, 'USD']
]) {
    assert.strictEqual(parsePrice(input).amount, amount, input);
    assert.strictEqual(parsePrice(input).currency, currency, input);
}
for (const input of [null, '', '1234', 'USD', 'NaN USD', '1e3 USD', '-12 USD', '1.2.3 EUR',
    '12 34 KZT', 'USD 1e3', 'USD -12', '123 USDXYZ', 'ABCUSD 123']) {
    assert.strictEqual(parsePrice(input), null, String(input));
}

assert.strictEqual(parsePrice('465,125 KZT', true).amount, 465.125, 'a rate keeps the lone comma as decimal');

const now = Date.now();
const { isUsableRates, parseOperatorRates, rateDate, operatorSourceForUrl } = context.self.Utils;
for (const [url, source] of [['https://online.kz.kompastour.com/search_tour', 'kompastour'], ['https://b2b.fstravel.kz/bron', 'fstravel'],
    ['https://b2b.fstravel.com/menu', 'fstravel'],
    ['https://online3.anextour.kz/', 'anex'], ['https://b2b.selfietravel.kz/', 'selfie'], ['https://www.pegast.asia/', 'pegast'],
    ['https://sanat.kz/', 'sanat'], ['https://www.abktourism.kz/', 'abk'], ['https://online.joinup.kz/', 'joinup']]) {
    assert.strictEqual(operatorSourceForUrl(url), source);
}
for (const url of ['https://kompastour.com.evil.test/', 'https://notkompastour.com/', 'https://evil.test/kompastour.com', 'file://kompastour.com/', 'bad url']) {
    assert.strictEqual(operatorSourceForUrl(url), null, url);
}
assert.strictEqual(isUsableRates({ USD: 504, source: 'nbkz', date: '05.09.2026' }, 'nbkz', now), false, 'legacy invented cache lacks provenance');
const fresh = { USD: 456.56, source: 'nbkz', sourceUrl: 'https://nationalbank.kz/rss/rates_all.xml', fetchedAt: now, date: rateDate(now) };
assert(isUsableRates(fresh, 'nbkz', now));
assert(isUsableRates(fresh, 'auto', now));
assert(!isUsableRates(fresh, 'joinup', now));
assert(!isUsableRates({ ...fresh, date: '01.01.2020', fetchedAt: now }, 'nbkz', now), 'reading an old effective quote now cannot make it fresh');
const beforeMidnight = Date.parse('2026-09-05T18:59:59Z');
const atMidnight = Date.parse('2026-09-05T19:00:00Z');
const rollover = { ...fresh, date: '05.09.2026', fetchedAt: beforeMidnight };
assert(isUsableRates(rollover, 'nbkz', beforeMidnight));
assert(!isUsableRates(rollover, 'nbkz', atMidnight), 'provider date expires at Almaty midnight even with a one-second-old fetchedAt');
assert(isUsableRates({ ...fresh, date: null }, 'nbkz', now), 'unknown date remains explicitly unknown and follows fetched TTL');
assert(!isUsableRates({ ...fresh, source: 'kompastour', sourceUrl: 'https://online.joinup.kz/search_tour' }, 'kompastour', now), 'stored source cannot claim another known operator URL');
assert(!isUsableRates({ ...fresh, source: 'kompastour' }, 'kompastour', now), 'bank URL cannot claim an operator source');
assert(!isUsableRates({ ...fresh, sourceUrl: 'https://nationalbank.kz.evil.test/rss' }, 'nbkz', now), 'NBK provenance requires exact official host');
for (const changes of [{ stale: true }, { error: 'offline' }, { fetchedAt: now - 86400001 },
    { fetchedAt: now + 300001 }, { fetchedAt: 'now' }, { source: '' }, { sourceUrl: 'javascript:alert(1)' }, { USD: NaN }]) {
    assert(!isUsableRates({ ...fresh, ...changes }, 'auto', now), JSON.stringify(changes));
}

const matrix = {
    2: { Inc: 2, Name: 'USD', Date: rateDate(now), 61: 463 },
    3: { Inc: 3, Name: 'EUR', Date: rateDate(now), 61: 538 },
    61: { Inc: 61, Name: 'KZT', Date: rateDate(now) },
    7: { Inc: 7, Name: 'RUB', Date: '01.01.2020', 61: 99 },
    12: { Inc: 12, Name: 'KGS', Date: rateDate(now), 61: true }
};
const matrixRates = parseOperatorRates('<script>samo.CROSS_RATES = ' + JSON.stringify(matrix) + ';</script>', 'kompastour', now);
assert.strictEqual(matrixRates.USD, 463, 'KZT matrix ID resolved by currency name, not numeric assumption');
assert.strictEqual(matrixRates.EUR, 538);
assert.strictEqual(matrixRates.RUB, undefined, 'old matrix entries are not mixed into current snapshot');
assert.strictEqual(matrixRates.KGS, undefined, 'boolean matrix rate rejected');
const table = (body, base = 8) => `<table class=""><thead><tr><th>Date</th><th data-currency='{"currency":3,"base":${base}}'>€</th><th data-currency='{"currency":2,"base":${base}}'>$</th></tr></thead><tbody>${body}</tbody></table>`;
const currentRow = `<tr><td>${rateDate(now)}</td><td>541.13<span title="1.71"></span></td><td>465,69</td></tr>`;
assert.strictEqual(parseOperatorRates(table(currentRow), 'joinup', now).USD, 465.69, 'actual JoinUp unlabelled base8 values accepted');
assert.strictEqual(parseOperatorRates(table(currentRow), 'kompastour', now), null, 'bare numbers from an unknown operator/base are not assumed KZT');
assert.strictEqual(parseOperatorRates(table(currentRow, 9), 'joinup', now), null, 'JoinUp foreign base rejected');
const datedRows = `<tr><td>01.01.2099</td><td>999 KZT</td><td>888 KZT</td></tr><tr><td>${rateDate(now)}</td><td>540 KZT</td><td>464 KZT</td></tr><tr><td>01.01.2020</td><td>123 KZT</td><td>111 KZT</td></tr>`;
const anex = parseOperatorRates(table(datedRows, 9), 'anex', now);
assert.strictEqual(anex.USD, 464, 'latest effective date selected even if future row comes first');
assert.strictEqual(anex.date, rateDate(now));
assert.strictEqual(parseOperatorRates(table(`<tr><td>${rateDate(now)}</td><td>541,125 KZT</td><td>465,125 KZT</td></tr>`, 9), 'anex', now).USD, 465.125, 'rate with three decimals is not read as thousands');
assert.strictEqual(parseOperatorRates('<div>100 USD = 46 300 KZT</div>', 'fstravel', now).USD, 463, 'explicit unit multiplier respected');
assert.strictEqual(parseOperatorRates('<div>1 USD = -504,25 KZT</div>', 'fstravel', now), null);
assert.strictEqual(parseOperatorRates('<div>-100 USD = 46 300 KZT</div>', 'fstravel', now), null);
assert.strictEqual(parseOperatorRates('<div>31.02.2026 € 500 KZT</div>', 'fstravel', now), null);
assert.strictEqual(parseOperatorRates('<div>€ 500 KZT</div>', 'fstravel', now).date, null, 'missing provider date is not fabricated');
console.log('utils tests passed');

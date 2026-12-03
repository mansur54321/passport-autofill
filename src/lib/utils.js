if (typeof self !== 'undefined' && self.Utils) {
    // Already loaded — skip
} else {
const Utils = (function() {

    function debounce(func, wait) {
        let timeout;
        return function executedFunction(...args) {
            const later = () => {
                clearTimeout(timeout);
                func(...args);
            };
            clearTimeout(timeout);
            timeout = setTimeout(later, wait);
        };
    }

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function $(selector, context = document) {
        try {
            return context.querySelector(selector);
        } catch (e) {
            console.error('[PassportAutoFill] Invalid selector:', selector);
            return null;
        }
    }

    function $$(selector, context = document) {
        try {
            return context.querySelectorAll(selector);
        } catch (e) {
            console.error('[PassportAutoFill] Invalid selector:', selector);
            return [];
        }
    }

    function escapeHtml(str) {
        if (!str) return '';
        return str.replace(/[&<>"']/g, function(c) {
            return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;','\'':'&#39;'}[c];
        });
    }

    // Adds the scripts to the page one after another: for libraries a page needs only on demand.
    function loadScripts(doc, sources) {
        return sources.reduce(function(loaded, src) {
            return loaded.then(function() {
                return new Promise(function(resolve, reject) {
                    const script = doc.createElement('script');
                    script.src = src;
                    script.onload = resolve;
                    script.onerror = function() { reject(new Error('Cannot load ' + src)); };
                    doc.head.appendChild(script);
                });
            });
        }, Promise.resolve());
    }

    function parseDecimal(value) {
        if (typeof value === 'number') return Number.isFinite(value) ? value : null;
        if (typeof value !== 'string') return null;
        value = value.trim().replace(/[\u00a0\u202f]/g, ' ');
        if (/^[+-]?\d{1,3}(?: \d{3})+(?:[.,]\d+)?$/.test(value)) {
            value = value.replace(/ /g, '');
        }
        // A lone separator is decimal, including rates such as 0.041. Grouping
        // with punctuation must be explicit: 1,234.56 or 1,234,567.
        if (/^[+-]?\d+(?:[.,]\d+)?$/.test(value)) {
            value = value.replace(',', '.');
        } else if (/^[+-]?\d{1,3}(?:,\d{3})+\.\d+$/.test(value)) {
            value = value.replace(/,/g, '');
        } else if (/^[+-]?\d{1,3}(?:\.\d{3})+,\d+$/.test(value)) {
            value = value.replace(/\./g, '').replace(',', '.');
        } else if (/^[+-]?\d{1,3}(?:,\d{3}){2,}$/.test(value) || /^[+-]?\d{1,3}(?:\.\d{3}){2,}$/.test(value)) {
            value = value.replace(/[.,]/g, '');
        } else {
            return null;
        }
        const number = Number(value);
        return Number.isFinite(number) ? number : null;
    }

    // rate: the text is an exchange rate, where a lone separator is always decimal.
    function parsePrice(text, rate) {
        if (typeof text !== 'string') return null;
        const currency = '(?:USD|EUR|KZT|RUB|GBP|UZS|KGS|AZN|GEL|TRY|THB|AED|CNY|INR|VND|MYR|IDR|MVR|CHF|JPY|CAD|AUD|[$€₸₽£])';
        const number = '([+-]?\\d(?:[\\d \\u00a0\\u202f.,]*\\d)?)';
        const suffix = text.match(new RegExp('(?:^|[^\\w.,+\\-])' + number + '\\s*(' + currency + ')(?![A-Za-z])', 'i'));
        const prefix = !suffix && text.match(new RegExp('(?:^|[^A-Za-z])(' + currency + ')\\s*' + number + '(?![\\w.,])', 'i'));
        if (!suffix && !prefix) return null;
        let digits = suffix ? suffix[1] : prefix[2];
        // In a price a lone comma before exactly three digits groups thousands: 12,500 KZT is not 12.5.
        if (!rate && /^[+-]?[1-9]\d{0,2},\d{3}$/.test(digits)) digits = digits.replace(',', '');
        const amount = parseDecimal(digits);
        if (amount === null || amount < 0) return null;
        const code = (suffix ? suffix[2] : prefix[1]).toUpperCase();
        return { amount, currency: { '$': 'USD', '€': 'EUR', '₸': 'KZT', '₽': 'RUB', '£': 'GBP' }[code] || code };
    }

    function rateDate(now = Date.now()) {
        return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Almaty' }).format(new Date(now)).replace(/\//g, '.');
    }

    function operatorSourceForUrl(value) {
        try {
            const url = new URL(value);
            if (!['https:', 'http:'].includes(url.protocol)) return null;
            const domains = {
                fstravel: ['fstravel.asia', 'fstravel.com', 'fstravel.kz', 'fstravel.by'],
                kompastour: ['kompastour.kz', 'kompastour.com'], kazunion: ['kazunion.com'],
                joinup: ['joinup.kz'], anex: ['anextour.kz'], selfie: ['selfietravel.kz'],
                pegast: ['pegast.asia'], sanat: ['sanat.kz'], abk: ['abktourism.kz']
            };
            return Object.keys(domains).find(source => domains[source].some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain))) || null;
        } catch (_) { return null; }
    }

    function isUsableRates(rates, requestedSource = 'auto', now = Date.now()) {
        if (!rates || rates.stale || rates.error || typeof rates.source !== 'string' || !rates.source ||
            !Number.isFinite(rates.fetchedAt) || now - rates.fetchedAt > 86400000 || rates.fetchedAt > now + 300000 ||
            rates.date != null && rates.date !== rateDate(now) ||
            requestedSource !== 'auto' && rates.source !== requestedSource) return false;
        try {
            const url = new URL(rates.sourceUrl);
            if (!['https:', 'http:'].includes(url.protocol)) return false;
            const bank = url.hostname === 'nationalbank.kz' || url.hostname.endsWith('.nationalbank.kz');
            const operator = operatorSourceForUrl(rates.sourceUrl);
            if (rates.source === 'nbkz' ? !bank : bank || operator && operator !== rates.source) return false;
            // Custom operator aliases are checked against configured domains + sender origin in background.
        } catch (_) { return false; }
        return Object.keys(rates).some(code => /^[A-Z]{3}$/.test(code) && Number.isFinite(rates[code]) && rates[code] > 0);
    }

    function parseOperatorRates(html, source, now = Date.now()) {
        if (typeof html !== 'string') return null;
        const today = rateDate(now);
        const dateOrder = value => {
            if (!/^\d{2}\.\d{2}\.\d{4}$/.test(value || '')) return '';
            const [day, month, year] = value.split('.').map(Number);
            const date = new Date(Date.UTC(year, month - 1, day));
            return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
                ? value.split('.').reverse().join('') : '';
        };
        const clean = value => value.replace(/<[^>]*>/g, ' ').replace(/&(?:nbsp|#160|#xa0);/gi, ' ').trim();
        const codes = { '€': 'EUR', '$': 'USD', '₽': 'RUB', '£': 'GBP' };
        // SAMO publishes a JSON matrix, where numeric currency IDs are operator-specific.
        // Parse data only; never execute scripts fetched from an operator page.
        const matrixMatch = html.match(/samo\.CROSS_RATES\s*=\s*(\{.*?\});/s);
        if (matrixMatch) {
            try {
                const matrix = Object.values(JSON.parse(matrixMatch[1]));
                const base = matrix.find(row => row && row.Name === 'KZT');
                if (base) {
                    const rows = matrix.filter(row => row && /^[A-Z]{3}$/.test(row.Name) && dateOrder(row.Date) && dateOrder(row.Date) <= dateOrder(today));
                    const date = rows.map(row => row.Date).sort((a, b) => dateOrder(b).localeCompare(dateOrder(a)))[0];
                    const rates = { date: date || null };
                    for (const row of rows.filter(row => row.Date === date)) {
                        const direct = parseDecimal(row[base.Inc]);
                        if (row.Name !== 'KZT' && direct > 0) rates[row.Name] = direct;
                    }
                    if (Object.keys(rates).length > 1) return rates;
                }
            } catch (_) { /* Invalid matrix is not a trusted rate source. Try a visible rate table. */ }
        }

        for (const match of html.matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/gi)) {
            const table = match[0];
            if (!/data-currency\s*=/i.test(table)) continue;
            const headers = Array.from(table.matchAll(/<th\b([^>]*)>([\s\S]*?)<\/th>/gi)).map(th => ({
                code: codes[clean(th[2])] || clean(th[2]),
                base: th[1].match(/(?:["']|&quot;)base(?:["']|&quot;)\s*:\s*(\d+)/)?.[1],
                isCurrency: /data-currency\s*=/.test(th[1])
            }));
            const rows = Array.from(table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)).map(row => ({
                cells: Array.from(row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)).map(td => clean(td[1])),
                date: clean(row[1]).match(/\b\d{2}\.\d{2}\.\d{4}\b/)?.[0] || null
            })).filter(row => row.cells.length && (!row.date || dateOrder(row.date) && dateOrder(row.date) <= dateOrder(today)))
                .sort((a, b) => dateOrder(b.date).localeCompare(dateOrder(a.date)));
            for (const row of rows) {
                const rates = { date: row.date };
                headers.forEach((header, index) => {
                    if (!header.isCurrency || !/^[A-Z]{3}$/.test(header.code)) return;
                    const cell = row.cells.length === headers.length ? row.cells[index] : row.cells[index - 1];
                    if (!cell) return;
                    const price = parsePrice(cell, true);
                    // JoinUp's public Kazakhstan header uses base 8 but omits the KZT suffix.
                    // Only this verified operator/base pair may infer the missing label.
                    const value = price?.currency === 'KZT' ? price.amount : source === 'joinup' && header.base === '8' ? parseDecimal(cell) : null;
                    if (value > 0) rates[header.code] = value;
                });
                if (Object.keys(rates).length > 1) return rates;
            }
        }

        const text = clean(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ''));
        const rates = { date: text.match(/\b\d{2}\.\d{2}\.\d{4}\b/)?.[0] || null };
        if (rates.date && (!dateOrder(rates.date) || dateOrder(rates.date) > dateOrder(today))) return null;
        for (const match of text.matchAll(/(?:^|[^\d.+-])([\d.,]+)\s*([A-Z]{3})\s*[:=]?\s*([\d., ]+)\s*KZT\b/gi)) {
            const units = parseDecimal(match[1]), amount = parseDecimal(match[3]);
            if (units > 0 && amount > 0 && Number.isFinite(amount / units)) rates[match[2].toUpperCase()] = amount / units;
        }
        for (const match of text.matchAll(/(€|\$|₽|£)\s*[:=]?\s*(\d[\d., ]*)\s*KZT\b/gi)) {
            const amount = parseDecimal(match[2]);
            if (amount > 0) rates[codes[match[1]]] = amount;
        }
        return Object.keys(rates).length > 1 ? rates : null;
    }

    return {
        debounce,
        sleep,
        $,
        $$,
        escapeHtml,
        loadScripts,
        parseDecimal,
        parsePrice,
        rateDate,
        operatorSourceForUrl,
        isUsableRates,
        parseOperatorRates
    };
})();

if (typeof self !== 'undefined') {
    self.Utils = Utils;
}
}

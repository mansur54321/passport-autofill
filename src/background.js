if (typeof browser !== 'undefined' && typeof chrome === 'undefined') {
    var chrome = browser;
}

if (typeof importScripts === 'function') {
    importScripts('lib/utils.js');
    try { importScripts('passport-parser.js'); } catch(e) {}
}

(function() {
    'use strict';

    const GITHUB_USER = 'mansur54321';
    const GITHUB_REPO = 'passport-autofill';
    const UPDATE_CHECK_INTERVAL = 60;
    const GITHUB_API_URL = 'https://api.github.com/repos/' + GITHUB_USER + '/' + GITHUB_REPO + '/releases/latest';
    const RELEASES_URL = 'https://github.com/' + GITHUB_USER + '/' + GITHUB_REPO + '/releases';

    const currentVersion = chrome.runtime.getManifest().version;
    let updateStatus = {
        lastCheck: null,
        latestVersion: null,
        hasUpdate: false,
        error: null,
        changelog: null
    };

    let rateRequestId = 0;
    const rateRequestsBySource = new Map();
    let rateWrites = Promise.resolve();

    const UPDATE_NOTIFICATION_ID = 'passport-autofill-update';
    const HISTORY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

    function log(message) {
        console.log('[PassportAutoFill] ' + message);
    }

    /* ==================== CURRENCY RATES ==================== */

    const RATE_SOURCES = {
        'nbkz': { name: 'National Bank of Kazakhstan', type: 'api', url: 'https://nationalbank.kz/rss/get_rates.cfm' },
        'auto': { name: 'Auto (current page)', type: 'html', url: null },
        'fstravel': { name: 'FUN&SUN', type: 'html', url: 'https://b2b.fstravel.com/' },
        'kompastour': { name: 'Kompastour', type: 'html', url: 'https://online.kz.kompastour.com/search_tour' },
        'kazunion': { name: 'KazUnion', type: 'html', url: 'https://online.kazunion.com/search_tour' },
        'joinup': { name: 'JoinUp', type: 'html', url: 'https://online.joinup.kz/search_tour' },
        'anex': { name: 'AnexTour', type: 'html', url: 'https://online3.anextour.kz/search_tour' },
        'selfie': { name: 'SelfieTravel', type: 'html', url: 'https://b2b.selfietravel.kz/search_tour' }
    };

    async function fetchCurrencyRates(sourceKey) {
        const requestId = ++rateRequestId;
        rateRequestsBySource.set(sourceKey, requestId);
        const source = RATE_SOURCES[sourceKey];
        const before = await new Promise(resolve => chrome.storage.local.get(['operatorRates', 'currencyRates'], resolve));
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        let rates;
        let error = null;
        try {
            if (!source || !source.url) throw new Error(sourceKey === 'auto' ? 'Read automatic rates from the active operator page' : 'Unknown rate source');
            const sourceUrl = source.type === 'api' ? source.url + '?fdate=' + Utils.rateDate() : source.url;
            const response = await fetch(sourceUrl, { signal: controller.signal, credentials: 'omit', cache: 'no-store' });
            if (!response.ok) throw new Error('HTTP ' + response.status);
            const text = await response.text();
            const parsed = source.type === 'api' ? fetchNbkRatesApi(text) : parseCurrencyRates(text, sourceKey);
            if (!parsed) throw new Error('No verified KZT rates in source response');
            rates = { ...parsed, source: sourceKey, sourceUrl: response.url || sourceUrl, fetchedAt: Date.now(),
                stale: !!parsed.date && parsed.date !== Utils.rateDate(), error: null };
            if (rates.stale) rates.error = error = 'Source rates are dated ' + parsed.date;
        } catch (failure) {
            error = failure.name === 'AbortError' ? 'Rate request timed out' : failure.message;
            const cached = before.operatorRates?.[sourceKey] || before.currencyRates;
            rates = cached?.source === sourceKey && typeof cached.sourceUrl === 'string' && Number.isFinite(cached.fetchedAt)
                ? { ...cached, stale: true, error } : { source: sourceKey, date: null, fetchedAt: null, sourceUrl: source?.url || null, stale: true, error };
        } finally { clearTimeout(timer); }
        if (source?.url && !await saveRateSnapshot(rates, requestId)) {
            return { success: false, rates: {}, error: 'Rate request superseded by a newer request for this operator' };
        }
        return { success: !error && Utils.isUsableRates(rates, sourceKey), rates, error };
    }

    function saveRateSnapshot(rates, requestId) {
        // Serialize this one storage map so parallel operator tabs cannot erase each other's quotes.
        const write = rateWrites.then(async function() {
            const stored = await new Promise(resolve => chrome.storage.local.get(['operatorRates'], resolve));
            if (rateRequestsBySource.get(rates.source) !== requestId) return false;
            const values = { operatorRates: { ...stored.operatorRates, [rates.source]: rates } };
            if (requestId === rateRequestId) {
                values.currencyRates = rates;
                values.currencyRatesDate = rates.date;
            }
            await new Promise((resolve, reject) => chrome.storage.local.set(values, function() {
                if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
                else resolve();
            }));
            return true;
        });
        rateWrites = write.catch(function() {});
        return write;
    }

    function fetchNbkRatesApi(xml) {
        const date = xml.match(/<date>\s*(\d{2}\.\d{2}\.\d{4})\s*<\/date>/)?.[1];
        if (!date || date !== Utils.rateDate()) return null;
        const rates = { date };
        for (const item of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
            const code = item[1].match(/<title>\s*([A-Z]{3})\s*<\/title>/)?.[1];
            const amount = validRate(item[1].match(/<description>\s*([^<]+)\s*<\/description>/)?.[1]);
            const units = validRate(item[1].match(/<quant>\s*([^<]+)\s*<\/quant>/)?.[1]);
            const rate = amount && units && Number.isInteger(units) && validRate(amount / units);
            if (code && rate && !Object.prototype.hasOwnProperty.call(rates, code)) rates[code] = rate;
        }
        return rates.USD && rates.EUR ? rates : null;
    }

    function validRate(value) {
        value = Utils.parseDecimal(value);
        return value !== null && value > 0 ? value : null;
    }

    function parseCurrencyRates(html, sourceKey) {
        return Utils.parseOperatorRates(html, sourceKey);
    }

    /* ==================== AUTO-UPDATE ==================== */

    function checkForUpdates(forceCheck) {
        log('Checking for updates... Current version: ' + currentVersion);

        if (forceCheck) {
            updateStatus.error = null;
            saveUpdateStatus();
        }

        fetch(GITHUB_API_URL)
            .then(function(response) {
                if (!response.ok) {
                    if (response.status === 403) throw new Error('GitHub API rate limit exceeded. Try again later.');
                    throw new Error('HTTP ' + response.status);
                }
                return response.json();
            })
            .then(function(data) {
                let latestVersion = data.tag_name;
                if (latestVersion && latestVersion.startsWith('v')) latestVersion = latestVersion.substring(1);

                log('Latest version: ' + latestVersion);

                updateStatus.lastCheck = new Date().toISOString();
                updateStatus.latestVersion = latestVersion;
                updateStatus.hasUpdate = compareVersions(latestVersion, currentVersion) > 0;
                updateStatus.error = null;
                updateStatus.changelog = parseChangelog(data.body);
                updateStatus.releaseUrl = data.html_url;
                updateStatus.downloadUrl = data.zipball_url;

                saveUpdateStatus();

                if (updateStatus.hasUpdate) showUpdateNotification(data);
            })
            .catch(function(error) {
                log('Update check failed: ' + error.message);
                updateStatus.lastCheck = new Date().toISOString();
                updateStatus.error = error.message;
                saveUpdateStatus();
            });
    }

    function parseChangelog(body) {
        if (!body) return [];
        const lines = body.split('\n');
        const changelog = [];
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (line.match(/^[-*]\s+(.+)/)) {
                let item = line.replace(/^[-*]\s+/, '');
                item = item.replace(/\*\*(.+?)\*\*/g, '$1');
                item = item.replace(/`(.+?)`/g, '$1');
                if (item.length > 0) changelog.push(item);
            }
        }
        return changelog.slice(0, 10);
    }

    function saveUpdateStatus() {
        chrome.storage.local.set({ updateStatus: updateStatus });
    }

    function loadUpdateStatus(callback) {
        chrome.storage.local.get(['updateStatus'], function(result) {
            if (result.updateStatus) updateStatus = result.updateStatus;
            if (callback) callback(updateStatus);
        });
    }

    function compareVersions(v1, v2) {
        if (!v1 || !v2) return 0;
        const parts1 = v1.split('.').map(Number);
        const parts2 = v2.split('.').map(Number);
        for (let i = 0; i < Math.max(parts1.length, parts2.length); i++) {
            const p1 = parts1[i] || 0;
            const p2 = parts2[i] || 0;
            if (p1 > p2) return 1;
            if (p1 < p2) return -1;
        }
        return 0;
    }

    function showUpdateNotification(releaseData) {
        const version = releaseData.tag_name || releaseData.name;

        chrome.notifications.create(UPDATE_NOTIFICATION_ID, {
            type: 'basic',
            iconUrl: 'icons/icon.png',
            title: 'Passport AutoFill Update Available',
            message: 'Version ' + version + ' is available. Click to download.',
            priority: 2
        });
    }

    chrome.notifications.onClicked.addListener(function(notificationId) {
        if (notificationId === UPDATE_NOTIFICATION_ID) {
            chrome.tabs.create({ url: RELEASES_URL });
        }
    });

    function setUpdateAlarm() {
        chrome.alarms.create('checkUpdates', { periodInMinutes: UPDATE_CHECK_INTERVAL });
    }

    /* ==================== DYNAMIC DOMAIN INJECTION ==================== */

    const DEFAULT_DOMAINS = [
        { pattern: '*://*.fstravel.asia/*', siteId: 'fstravel' },
        { pattern: '*://*.fstravel.com/*', siteId: 'fstravel' },
        { pattern: '*://*.fstravel.kz/*', siteId: 'fstravel' },
        { pattern: '*://*.fstravel.by/*', siteId: 'fstravel' },
        { pattern: '*://*.kompastour.kz/*', siteId: 'kompastour' },
        { pattern: '*://*.kompastour.com/*', siteId: 'kompastour' },
        { pattern: '*://*.kazunion.com/*', siteId: 'kazunion' },
        { pattern: '*://*.joinup.kz/*', siteId: 'joinup' },
        { pattern: '*://*.anextour.kz/*', siteId: 'anex' },
        { pattern: '*://*.selfietravel.kz/*', siteId: 'selfie' },
        { pattern: '*://*.pegast.asia/*', siteId: 'pegast' },
        { pattern: '*://*.sanat.kz/*', siteId: 'sanat' },
        { pattern: '*://*.abktourism.kz/*', siteId: 'abk' }
    ];

    function getCustomDomains(callback) {
        chrome.storage.local.get(['customDomains'], function(res) {
            callback(res.customDomains || []);
        });
    }

    function getAllDomains(callback) {
        getCustomDomains(function(custom) {
            callback([...DEFAULT_DOMAINS, ...custom]);
        });
    }

    function validateDomainPattern(pattern) {
        if (typeof pattern !== 'string') return { valid: false, error: 'Invalid pattern' };
        var match = pattern.trim().toLowerCase().match(/^\*:\/\/(\*\.)?([^/*?]+)\/\*$/);
        if (!match) return { valid: false, error: 'Use *://*.example.com/* format' };
        var hostname = match[2];
        if (hostname.length > 253 || hostname.includes('..') || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname)) {
            return { valid: false, error: 'Invalid hostname' };
        }
        var normalized = '*://' + (match[1] || '') + hostname + '/*';
        return { valid: true, pattern: normalized, origin: normalized, hostname: hostname, subdomains: !!match[1] };
    }

    function matchesPattern(url, pattern) {
        var rule = validateDomainPattern(pattern);
        if (!rule.valid) return false;
        try {
            var parsed = new URL(url);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
            var hostname = parsed.hostname.toLowerCase();
            return hostname === rule.hostname || (rule.subdomains && hostname.endsWith('.' + rule.hostname));
        } catch (e) {
            return false;
        }
    }

    function findSiteForUrl(url, domains) {
        for (const domain of domains) {
            if (matchesPattern(url, domain.pattern)) return domain.siteId;
        }
        return null;
    }

    function injectContentScripts(tabId, frameId) {
        const scripts = ['lib/pdf.min.js', 'lib/utils.js', 'i18n.js', 'passport-parser.js', 'lib/tesseract.min.js', 'lib/document-reader.js', 'content.js'];
        const css = ['style.css'];
        const target = frameId === undefined ? { tabId: tabId, allFrames: true } : { tabId: tabId, frameIds: [frameId] };

        if (typeof browser !== 'undefined') {
            chrome.scripting.executeScript({ target: target, files: scripts }).then(function() {
                return chrome.scripting.insertCSS({ target: target, files: css });
            }).catch(function(e) { log('Inject error: ' + e.message); });
        } else {
            chrome.scripting.executeScript({ target: target, files: scripts }, function() {
                if (chrome.runtime.lastError) {
                    log('Inject error: ' + chrome.runtime.lastError.message);
                    return;
                }
                chrome.scripting.insertCSS({ target: target, files: css });
            });
        }
    }

    function checkAndInject(tabId, url) {
        if (!url || url.startsWith('chrome://') || url.startsWith('about:')) return;

        getAllDomains(function(domains) {
            const siteId = findSiteForUrl(url, domains);
            if (!siteId) return;

            function onPing(response) {
                if (!response) {
                    log('Injecting scripts into tab ' + tabId + ' for ' + siteId);
                    injectContentScripts(tabId);
                }
            }
            // A ready iframe must not mask a missing script in the main document.
            if (typeof browser !== 'undefined') {
                browser.tabs.sendMessage(tabId, { action: 'ping' }, { frameId: 0 }).then(onPing, function() { onPing(null); });
            } else {
                chrome.tabs.sendMessage(tabId, { action: 'ping' }, { frameId: 0 }, function(response) {
                    onPing(chrome.runtime.lastError ? null : response);
                });
            }
        });
    }

    function injectFrame(tabId, frameId, url) {
        getAllDomains(function(domains) {
            if (!findSiteForUrl(url, domains)) return;
            injectContentScripts(tabId, frameId);
        });
    }

    chrome.tabs.onUpdated.addListener(function(tabId, changeInfo, tab) {
        if (tab.url && (changeInfo.status === 'complete' || changeInfo.url)) {
            checkAndInject(tabId, tab.url);
        }
    });

    chrome.tabs.onCreated.addListener(function(tab) {
        if (tab.url) {
            setTimeout(function() { checkAndInject(tab.id, tab.url); }, 1000);
        }
    });

    // webNavigation catches popup windows that tabs.onUpdated misses
    if (chrome.webNavigation) {
        chrome.webNavigation.onCompleted.addListener(function(details) {
            if (details.frameId === 0) {
                chrome.tabs.get(details.tabId, function(tab) {
                    if (tab && tab.url) {
                        checkAndInject(details.tabId, tab.url);
                    }
                });
            } else injectFrame(details.tabId, details.frameId, details.url);
        });
        chrome.webNavigation.onHistoryStateUpdated.addListener(function(details) {
            if (details.frameId === 0) checkAndInject(details.tabId, details.url);
            else injectFrame(details.tabId, details.frameId, details.url);
        });
    }

    // Retry injection — sometimes popup windows need multiple attempts
    chrome.tabs.onActivated.addListener(function(activeInfo) {
        chrome.tabs.get(activeInfo.tabId, function(tab) {
            if (tab && tab.url) {
                checkAndInject(activeInfo.tabId, tab.url);
            }
        });
    });

    /* ==================== KEYBOARD SHORTCUT ==================== */

    chrome.commands.onCommand.addListener(function(command) {
        if (command === 'open-file-dialog') {
            chrome.tabs.query({ active: true, currentWindow: true }, function(tabs) {
                if (tabs[0]) {
                    chrome.tabs.sendMessage(tabs[0].id, { action: 'openFileDialog' });
                }
            });
        }
    });

    /* ==================== FORM BADGE ==================== */

    function updateBadge(tabId, hasForm) {
        const text = hasForm ? 'ON' : '';
        const color = hasForm ? '#4caf50' : '#9e9e9e';
        chrome.action.setBadgeText({ text: text, tabId: tabId });
        chrome.action.setBadgeBackgroundColor({ color: color, tabId: tabId });
    }

    function extractPdfText(pdf) {
        var pages = [];
        var count = Math.min(pdf.numPages || 1, 3);
        var chain = Promise.resolve();

        for (let pageNum = 1; pageNum <= count; pageNum++) {
            chain = chain.then(function() {
                return pdf.getPage(pageNum).then(function(page) {
                    return page.getTextContent();
                }).then(function(textContent) {
                    pages.push(textContent.items.map(function(item) { return item.str; }).join('\n'));
                });
            });
        }

        return chain.then(function() { return pages.join('\n'); });
    }

    function renderPdfPage(pdf) {
        return pdf.getPage(1).then(function(page) {
            if (typeof OffscreenCanvas === 'undefined') throw new Error('PDF OCR rendering is unavailable');
            var viewport = page.getViewport({ scale: 2 });
            var canvas = new OffscreenCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
            return page.render({ canvasContext: canvas.getContext('2d'), viewport: viewport }).promise.then(function() {
                return canvas.convertToBlob({ type: 'image/png' });
            }).then(function(blob) { return blob.arrayBuffer(); });
        });
    }

    /* ==================== MESSAGE HANDLER ==================== */

    chrome.runtime.onInstalled.addListener(function(details) {
        log('Extension installed: ' + details.reason);
        if (details.reason === 'install' || details.reason === 'update') checkForUpdates(false);
        setUpdateAlarm();
        chrome.tabs.query({}, function(tabs) {
            tabs.forEach(function(tab) { if (tab.url) checkAndInject(tab.id, tab.url); });
        });
    });

    chrome.runtime.onStartup.addListener(function() {
        log('Browser started');
        loadUpdateStatus();
        setUpdateAlarm();
        // Operator rates are refreshed explicitly for the active operator, never by a global bank default.
    });

    chrome.alarms.onAlarm.addListener(function(alarm) {
        if (alarm.name === 'checkUpdates') checkForUpdates(false);
    });

    chrome.runtime.onMessage.addListener(function(message, sender, sendResponse) {
        if (message.action === 'checkUpdate') {
            updateStatus.error = null;
            fetch(GITHUB_API_URL)
                .then(function(response) {
                    if (!response.ok) {
                        if (response.status === 403) throw new Error('GitHub API rate limit exceeded');
                        throw new Error('HTTP ' + response.status);
                    }
                    return response.json();
                })
                .then(function(data) {
                    let latestVersion = data.tag_name;
                    if (latestVersion && latestVersion.startsWith('v')) latestVersion = latestVersion.substring(1);
                    updateStatus.lastCheck = new Date().toISOString();
                    updateStatus.latestVersion = latestVersion;
                    updateStatus.hasUpdate = compareVersions(latestVersion, currentVersion) > 0;
                    updateStatus.error = null;
                    updateStatus.changelog = parseChangelog(data.body);
                    updateStatus.releaseUrl = data.html_url;
                    saveUpdateStatus();
                    sendResponse(updateStatus);
                })
                .catch(function(error) {
                    updateStatus.lastCheck = new Date().toISOString();
                    updateStatus.error = error.message;
                    saveUpdateStatus();
                    sendResponse(updateStatus);
                });
            return true;
        }

        if (message.action === 'getUpdateStatus') {
            loadUpdateStatus(sendResponse);
            return true;
        }

        if (message.action === 'getVersion') {
            sendResponse({ version: currentVersion });
            return false;
        }

        if (message.action === 'parseDocument') {
            try {
                const bytes = new Uint8Array(message.data || []);
                if (!bytes.byteLength || bytes.byteLength > 25 * 1024 * 1024) throw new Error('File is too large or empty (25 MB max)');
                if (typeof DocumentReader === 'undefined' && typeof importScripts === 'function') {
                    importScripts('lib/pdf.min.js', 'lib/tesseract.min.js', 'lib/document-reader.js');
                }
                DocumentReader.read(new Blob([bytes], { type: 'application/pdf' }), { pdfjs: pdfjsLib })
                    .then(sendResponse, error => sendResponse({ error: error.message }));
            } catch (error) { sendResponse({ error: error.message }); }
            return true;
        }

        if (message.action === 'parsePdf') {
            // Firefox: content scripts can't use ReadableStream (PDF.js needs it)
            // Parse PDF in background where there are no CSP restrictions
            try {
                if (!message.data) {
                    sendResponse({ error: 'No PDF data received' });
                    return false;
                }
                var bytes = new Uint8Array(message.data);
                if (typeof pdfjsLib === 'undefined' && typeof importScripts === 'function') {
                    importScripts('lib/pdf.min.js');
                    if (typeof pdfjsLib !== 'undefined' && pdfjsLib.GlobalWorkerOptions) {
                        pdfjsLib.GlobalWorkerOptions.workerSrc = '';
                        if (typeof pdfjsLib.PDFWorker === 'function') {
                            try { pdfjsLib.PDFWorker.disableWorker = true; } catch(e) {}
                        }
                    }
                }
                if (typeof pdfjsLib === 'undefined') {
                    sendResponse({ error: 'pdfjsLib not available in background' });
                    return false;
                }
                pdfjsLib.getDocument({ data: bytes, disableRange: true, disableStream: true, isEvalSupported: false }).promise
                    .then(function(pdf) {
                        return extractPdfText(pdf).then(function(text) {
                            if (text.trim().length >= 20) {
                                sendResponse({ text: text });
                                return;
                            }
                            return renderPdfPage(pdf).then(function(image) {
                                sendResponse({ text: text, image: image });
                            }).catch(function() {
                                sendResponse({ text: text });
                            });
                        }).finally(function() {
                            if (pdf && typeof pdf.destroy === 'function') pdf.destroy();
                        });
                    })
                    .catch(function(err) {
                        sendResponse({ error: err.message });
                    });
            } catch(e) {
                sendResponse({ error: e.message });
            }
            return true;
        }

        if (message.action === 'validateIIN') {
            const result = PassportParser.validateIINFull(message.iin);
            sendResponse(result);
            return false;
        }

        if (message.action === 'logFillOperation') {
            logFillOperation(message.data);
            sendResponse({ success: true });
            return false;
        }

        if (message.action === 'getCurrencyRates') {
            chrome.storage.local.get(['operatorRates', 'currencyRates'], function(res) {
                const cached = message.source && (res.operatorRates?.[message.source] || res.currencyRates);
                const currencyRates = cached?.source === message.source && typeof cached?.sourceUrl === 'string' && Number.isFinite(cached?.fetchedAt)
                    ? { ...cached, stale: !Utils.isUsableRates(cached) } : {};
                sendResponse(currencyRates);
            });
            return true;
        }

        if (message.action === 'saveOperatorRates') {
            const rates = message.rates;
            getAllDomains(function(domains) {
                let validOrigin = false;
                try {
                    validOrigin = !!sender.url && new URL(sender.url).origin === new URL(rates?.sourceUrl).origin;
                } catch (_) {}
                if (!validOrigin || findSiteForUrl(rates.sourceUrl, domains) !== rates.source ||
                    !Utils.isUsableRates({ ...rates, stale: false, error: null }, rates.source)) {
                    sendResponse({ success: false, rates: {}, error: 'Unverified operator rate snapshot' });
                    return;
                }
                const snapshot = {};
                for (const code of Object.keys(rates)) {
                    if (/^[A-Z]{3}$/.test(code) && Number.isFinite(rates[code]) && rates[code] > 0) snapshot[code] = rates[code];
                }
                Object.assign(snapshot, { source: rates.source, sourceUrl: rates.sourceUrl, fetchedAt: rates.fetchedAt,
                    date: typeof rates.date === 'string' ? rates.date : null,
                    stale: !!rates.stale || !!rates.date && rates.date !== Utils.rateDate(), error: rates.error ? String(rates.error) : null });
                const requestId = ++rateRequestId;
                rateRequestsBySource.set(snapshot.source, requestId);
                saveRateSnapshot(snapshot, requestId).then(function(saved) {
                    sendResponse({ success: saved && Utils.isUsableRates(snapshot, snapshot.source), rates: snapshot, error: snapshot.error });
                }).catch(error => sendResponse({ success: false, rates: {}, error: error.message }));
            });
            return true;
        }

        if (message.action === 'fetchCurrencyRates') {
            fetchCurrencyRates(message.source).then(sendResponse)
                .catch(error => sendResponse({ success: false, rates: {}, error: error.message }));
            return true;
        }

        if (message.action === 'formDetected') {
            const tabId = sender.tab ? sender.tab.id : null;
            if (tabId) updateBadge(tabId, message.hasForm);
            return false;
        }

        if (message.action === 'getDomains') {
            getAllDomains(sendResponse);
            return true;
        }

        if (message.action === 'validateDomain') {
            sendResponse(validateDomainPattern(message.pattern));
            return false;
        }

        if (message.action === 'addDomain') {
            var validatedDomain = validateDomainPattern(message.domain && message.domain.pattern);
            var validSiteIds = new Set(DEFAULT_DOMAINS.map(function(domain) { return domain.siteId; }));
            if (!validatedDomain.valid || !validSiteIds.has(message.domain && message.domain.siteId)) {
                sendResponse({ success: false, error: validatedDomain.error || 'Invalid site' });
                return false;
            }
            getCustomDomains(function(custom) {
                const existing = custom.find(d => d.pattern === validatedDomain.pattern);
                if (!existing) {
                    chrome.permissions.contains({ origins: [validatedDomain.origin] }, function(granted) {
                        if (!granted) {
                            sendResponse({ success: false, code: 'permission_required', origin: validatedDomain.origin, error: 'Site access permission required' });
                            return;
                        }
                        custom.push({ pattern: validatedDomain.pattern, siteId: message.domain.siteId });
                        chrome.storage.local.set({ customDomains: custom }, function() {
                            sendResponse({ success: true, domains: [...DEFAULT_DOMAINS, ...custom] });
                        });
                    });
                } else {
                    sendResponse({ success: false, error: 'Pattern already exists' });
                }
            });
            return true;
        }

        if (message.action === 'removeDomain') {
            getCustomDomains(function(custom) {
                const filtered = custom.filter(d => d.pattern !== message.pattern);
                chrome.storage.local.set({ customDomains: filtered }, function() {
                    sendResponse({ success: true, domains: [...DEFAULT_DOMAINS, ...filtered] });
                });
            });
            return true;
        }

        if (message.action === 'getTemplates') {
            chrome.storage.local.get(['touristTemplates'], function(res) {
                sendResponse(res.touristTemplates || []);
            });
            return true;
        }

        if (message.action === 'saveTemplate') {
            chrome.storage.local.get(['touristTemplates'], function(res) {
                const templates = res.touristTemplates || [];
                const idx = templates.findIndex(t => t.id === message.template.id);
                if (idx >= 0) {
                    templates[idx] = message.template;
                } else {
                    templates.push(message.template);
                }
                chrome.storage.local.set({ touristTemplates: templates }, function() {
                    sendResponse({ success: true, templates: templates });
                });
            });
            return true;
        }

        if (message.action === 'deleteTemplate') {
            chrome.storage.local.get(['touristTemplates'], function(res) {
                const templates = (res.touristTemplates || []).filter(t => t.id !== message.id);
                chrome.storage.local.set({ touristTemplates: templates }, function() {
                    sendResponse({ success: true, templates: templates });
                });
            });
            return true;
        }

        if (message.action === 'exportSettings') {
            chrome.storage.local.get(null, function(data) {
                var safeKeys = ['defaultEmail', 'defaultPhone', 'language', 'autoFill', 'rateSource'];
                var safeData = {};
                safeKeys.forEach(function(key) { if (Object.prototype.hasOwnProperty.call(data, key)) safeData[key] = data[key]; });
                sendResponse({ data: safeData, version: currentVersion, exportDate: new Date().toISOString() });
            });
            return true;
        }

        if (message.action === 'exportCSV') {
            chrome.storage.local.get(['fillHistory'], function(res) {
                const history = res.fillHistory || [];
                let csv = '\uFEFFDate,Site,Name,Passport,IIN,BirthDate,Success,Warnings\n';
                history.forEach(function(h) {
                    const date = new Date(h.timestamp).toLocaleString();
                    const name = (h.name || '').replace(/,/g, ';');
                    const warnings = (h.warnings || []).join('; ').replace(/,/g, ';');
                    csv += [date, h.site || '', name, h.passport || '', h.iin || '', h.birthDate || '', h.success ? 'YES' : 'NO', warnings].join(',') + '\n';
                });
                sendResponse({ csv: csv });
            });
            return true;
        }

        if (message.action === 'importSettings') {
            try {
                const imported = message.settings;
                if (!imported || !imported.data || typeof imported.data !== 'object' || Array.isArray(imported.data)) {
                    sendResponse({ success: false, error: 'Invalid format' });
                    return false;
                }
                var safeImport = {};
                if (imported.data.language === 'ru' || imported.data.language === 'en') safeImport.language = imported.data.language;
                if (typeof imported.data.autoFill === 'boolean') safeImport.autoFill = imported.data.autoFill;
                if (Object.prototype.hasOwnProperty.call(RATE_SOURCES, imported.data.rateSource)) safeImport.rateSource = imported.data.rateSource;
                chrome.storage.local.set(safeImport, function() {
                    sendResponse({ success: true });
                });
                return true;
            } catch (e) {
                sendResponse({ success: false, error: e.message });
                return false;
            }
        }

        if (message.action === 'requestOptionalPermission') {
            var validatedPermission = validateDomainPattern(message.origin);
            if (!validatedPermission.valid) {
                sendResponse({ granted: false, error: validatedPermission.error });
                return false;
            }
            chrome.permissions.request({ origins: [validatedPermission.origin] }, function(granted) {
                sendResponse({ granted: granted });
            });
            return true;
        }

        if (message.action === 'ensureActiveTab') {
            chrome.tabs.query({ active: true, currentWindow: true }, function(tabs) {
                if (!tabs[0] || !tabs[0].url) return sendResponse({ success: false });
                checkAndInject(tabs[0].id, tabs[0].url);
                sendResponse({ success: true });
            });
            return true;
        }

        return false;
    });

    /* ==================== HISTORY LOGGING ==================== */

    function logFillOperation(data) {
        chrome.storage.local.get(['fillHistory'], function(res) {
            var now = Date.now();
            let history = sanitizeHistory(res.fillHistory, now);

            history.unshift({
                timestamp: now,
                site: data.site,
                name: maskWords(data.surname + ' ' + data.name),
                passport: maskTail(data.number),
                iin: maskTail(data.iin),
                birthDate: String(data.birthDate || '').replace(/^\d{2}\.\d{2}\./, '**.**.'),
                success: data.success,
                warnings: data.warnings || []
            });

            if (history.length > 100) history = history.slice(0, 100);

            chrome.storage.local.set({ fillHistory: history });
            log('Operation logged for ' + data.site);
        });
    }

    function maskWords(value) {
        return String(value || '').trim().split(/\s+/).filter(Boolean).map(function(word) {
            return word.charAt(0) + '***';
        }).join(' ');
    }

    function maskTail(value) {
        value = String(value || '');
        return '*'.repeat(Math.max(0, value.length - 4)) + value.slice(-4);
    }

    function sanitizeHistory(history, now) {
        return (Array.isArray(history) ? history : []).filter(function(entry) {
            return entry && Number.isFinite(entry.timestamp) && entry.timestamp >= now - HISTORY_TTL_MS;
        }).slice(0, 100).map(function(entry) {
            return {
                timestamp: entry.timestamp,
                site: String(entry.site || '').slice(0, 100),
                name: maskWords(entry.name),
                passport: maskTail(entry.passport),
                iin: maskTail(entry.iin),
                birthDate: String(entry.birthDate || '').replace(/^\d{2}\.\d{2}\./, '**.**.'),
                success: !!entry.success,
                warnings: Array.isArray(entry.warnings) ? entry.warnings.map(String).slice(0, 20) : []
            };
        });
    }

    chrome.storage.local.get(['fillHistory'], function(res) {
        if (res.fillHistory) chrome.storage.local.set({ fillHistory: sanitizeHistory(res.fillHistory, Date.now()) });
    });

    log('Background service worker started. Version: ' + currentVersion);
})();

if (typeof browser !== 'undefined' && typeof chrome === 'undefined') {
    var chrome = browser;
}

(function() {
    'use strict';

    // Prevent double injection
    if (window.__passportAutoFillInjected) {
        return;
    }
    window.__passportAutoFillInjected = true;

    console.log('[PassportAutoFill] Content script loaded on:', window.location.href);

    // Setup PDF.js worker — call before every PDF operation
    function ensurePdfWorker() {
        try {
            if (typeof pdfjsLib !== 'undefined' && pdfjsLib.GlobalWorkerOptions) {
                pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('lib/pdf.worker.min.js');
            }
        } catch(e) {
            console.error('[PassportAutoFill] pdfjsLib init error:', e);
        }
    }
    ensurePdfWorker();

    // Firefox content scripts can't use ReadableStream (PDF.js needs it).
    // Fallback: send file to background for parsing.
    function isFirefox() {
        return typeof InstallTrigger !== 'undefined' ||
            (navigator.userAgent && navigator.userAgent.toLowerCase().includes('firefox'));
    }

    async function parsePdfInBackground(file) {
        return new Promise(function(resolve, reject) {
            var reader = new FileReader();
            reader.onload = function() {
                chrome.runtime.sendMessage(
                    { action: 'parseDocument', data: reader.result },
                    function(response) {
                        if (chrome.runtime.lastError) {
                            reject(new Error(chrome.runtime.lastError.message));
                            return;
                        }
                        if (response && Array.isArray(response.records)) {
                            resolve(response);
                        } else {
                            reject(new Error(response && response.error || 'Background parse failed'));
                        }
                    }
                );
            };
            reader.onerror = function() { reject(reader.error); };
            reader.readAsArrayBuffer(file);
        });
    }

    let lastKnownPrice = 0;
    let pageRates = {};
    let operatorRates = {};
    let extractedPageRates = null;
    let selectedRateSource = 'auto';
    let previewModal = null;
    let formDetected = false;
    let autoLoginTried = false;
    let lastUsedCred = null;
    let customSiteId = null;

    function matchesDomainPattern(urlString, pattern) {
        const match = /^(\*|https?):\/\/(\*\.)?([a-z0-9.-]+)\/\*$/i.exec(pattern || '');
        if (!match) return false;
        try {
            const url = new URL(urlString);
            const hostMatches = url.hostname === match[3] || (match[2] && url.hostname.endsWith('.' + match[3]));
            return hostMatches && (match[1] === '*' || url.protocol === match[1] + ':');
        } catch (e) {
            return false;
        }
    }

    chrome.storage.local.get(['customDomains'], function(res) {
        const currentUrl = window.location.href;
        const match = (res.customDomains || []).find(function(domain) {
            return domain && matchesDomainPattern(currentUrl, domain.pattern);
        });
        customSiteId = match ? match.siteId : null;
    });

    function getOperatorKey() {
        const host = window.location.hostname;
        if (host.includes('kompastour')) return 'kompastour';
        if (host.includes('kazunion')) return 'kazunion';
        if (host.includes('joinup')) return 'joinup';
        if (host.includes('anextour')) return 'anex';
        if (host.includes('selfietravel')) return 'selfie';
        if (host.includes('fstravel') || host.includes('funandsun')) return 'fstravel';
        return null;
    }

    function closeSamoPopup() {
        var popup = document.getElementById('samo_popup');
        if (popup) popup.remove();
        if (typeof window.jQuery !== 'undefined') {
            try { window.jQuery('#samo_popup').remove(); } catch(e) {}
        }
    }

    let captchaAttempts = 0;

    async function trySolveCaptcha() {
        const captchaImg = Utils.$('#icaptcha, .captcha-self, img[src*="data:image/jpeg"]');
        if (!captchaImg) return;

        captchaAttempts++;
        if (captchaAttempts > 3) return;

        let worker;
        try {
            const loaded = await loadOCREngine();
            if (!loaded) return;

            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            const img = new Image();
            img.crossOrigin = 'anonymous';

            await new Promise(function(resolve, reject) {
                img.onload = resolve;
                img.onerror = reject;
                img.src = captchaImg.src;
            });

            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
            ctx.drawImage(img, 0, 0);

            worker = await Tesseract.createWorker('eng', 1, {
                workerPath: chrome.runtime.getURL('lib/tesseract/worker.min.js'),
                corePath: chrome.runtime.getURL('lib/tesseract/'),
                langPath: chrome.runtime.getURL('lib/tesseract/lang'),
                workerBlobURL: false
            });
            await worker.setParameters({
                tessedit_char_whitelist: '0123456789',
                tessedit_pageseg_mode: Tesseract.PSM.SINGLE_BLOCK
            });
            const { data: { text } } = await worker.recognize(canvas);
            const digits = text.replace(/\D/g, '').trim();
            if (digits.length > 0) {
                const captchaInput = Utils.$('#fcaptcha, input[name="antibot"], .captcha-input');
                if (captchaInput) {
                    captchaInput.value = digits;
                    captchaInput.dispatchEvent(new Event('input', { bubbles: true }));
                    captchaInput.dispatchEvent(new Event('change', { bubbles: true }));

                    const captchaForm = Utils.$('#captchaForm');
                    if (captchaForm) {
                        setTimeout(function() {
                            captchaForm.submit();
                        }, 300);
                    }
                }
            }
        } catch (err) {
            console.error('[PassportAutoFill] Captcha solve error:', err);
        } finally {
            if (worker) await worker.terminate();
        }
    }

    function tryAutoLogin() {
        if (autoLoginTried) {
            checkSessionTimeoutLogin();
            return;
        }
        const opKey = getOperatorKey();
        if (!opKey) return;

        chrome.storage.local.get(['operatorCreds', 'activeAccount'], function(res) {
            const allCreds = res.operatorCreds || {};
            let opCreds = allCreds[opKey];

            if (!opCreds) return;

            // Migrate old format { login, password } -> [{ login, password }]
            if (!Array.isArray(opCreds)) {
                if (opCreds.login && opCreds.password) {
                    opCreds = [opCreds];
                    allCreds[opKey] = opCreds;
                    chrome.storage.local.set({ operatorCreds: allCreds });
                } else {
                    return;
                }
            }

            if (opCreds.length === 0) return;

            // Check for session timeout modal (#logonContainer)
            const logonModal = document.getElementById('logonContainer');
            const modalLoginInput = logonModal ? logonModal.querySelector('#login, input[name="login"]') : null;
            const modalPassInput = logonModal ? logonModal.querySelector('#password, input[type="password"]') : null;

            if (modalLoginInput && modalPassInput && modalLoginInput.offsetParent !== null) {
                // Session timeout — re-login with last used account
                const activeIdx = res.activeAccount && res.activeAccount[opKey] != null
                    ? res.activeAccount[opKey] : 0;
                const cred = opCreds[activeIdx] || opCreds[0];
                if (cred) {
                    lastUsedCred = cred;
                    doModalLogin(cred, logonModal);
                }
                return;
            }

            // Normal login page
            const loginInput = Utils.$('#login, input[name="login"]');
            const passInput = Utils.$('#password, input[type="password"]');
            if (!loginInput || !passInput) return;
            if (loginInput.offsetParent === null) return;

            // Check if already logged in (login field hidden)
            if (loginInput.value.length > 0 && passInput.value.length > 0) return;

            autoLoginTried = true;

            // If captcha present, try to solve it
            const captchaForm = Utils.$('#captchaForm, .captcha-wrapper');
            if (captchaForm && captchaForm.offsetParent !== null) {
                trySolveCaptcha();
                return;
            }

            if (opCreds.length === 1) {
                lastUsedCred = opCreds[0];
                doLogin(opCreds[0]);
                return;
            }

            // 2+ accounts: always show selector
            showAccountSelector(opKey, opCreds);
        });
    }

    function checkSessionTimeoutLogin() {
        const logonModal = document.getElementById('logonContainer');
        if (!logonModal) return;
        if (logonModal.offsetParent === null) return;

        const loginInput = logonModal.querySelector('#login, input[name="login"]');
        const passInput = logonModal.querySelector('#password, input[type="password"]');
        if (!loginInput || !passInput) return;
        if (loginInput.value.length > 0) return;

        if (lastUsedCred) {
            doModalLogin(lastUsedCred, logonModal);
            return;
        }

        const opKey = getOperatorKey();
        if (!opKey) return;

        chrome.storage.local.get(['operatorCreds', 'activeAccount'], function(res) {
            const allCreds = res.operatorCreds || {};
            let opCreds = allCreds[opKey];
            if (!opCreds || opCreds.length === 0) return;

            const activeIdx = res.activeAccount && res.activeAccount[opKey] != null
                ? res.activeAccount[opKey] : 0;
            const cred = opCreds[activeIdx] || opCreds[0];
            if (cred) {
                lastUsedCred = cred;
                doModalLogin(cred, logonModal);
            }
        });
    }

    function doModalLogin(cred, modal) {
        const loginInput = modal.querySelector('#login, input[name="login"]');
        const passInput = modal.querySelector('#password, input[type="password"]');
        if (!loginInput || !passInput) return;

        loginInput.value = cred.login;
        passInput.value = cred.password;
        loginInput.dispatchEvent(new Event('input', { bubbles: true }));
        passInput.dispatchEvent(new Event('input', { bubbles: true }));

        // Submit the modal form
        const form = modal.querySelector('form');
        if (form) {
            setTimeout(function() { form.submit(); }, 300);
        } else {
            const btn = modal.querySelector('button[type="submit"], .button, button:not([class*="close"])');
            if (btn) btn.click();
        }
    }

    function doLogin(cred) {
        const loginInput = Utils.$('#login, input[name="login"]');
        const passInput = Utils.$('#password, input[type="password"]');
        if (!loginInput || !passInput) return;

        loginInput.value = cred.login;
        passInput.value = cred.password;
        loginInput.dispatchEvent(new Event('input', { bubbles: true }));
        passInput.dispatchEvent(new Event('input', { bubbles: true }));
        passInput.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));

        const form = loginInput.closest('form');
        if (form) {
            setTimeout(function() {
                form.submit();
            }, 300);
        } else {
            const submitBtn = Utils.$('button[type="submit"], input[type="submit"], #auth-submit-button, .button[type="submit"]');
            if (submitBtn) submitBtn.click();
            else {
                passInput.dispatchEvent(new KeyboardEvent('keypress', { bubbles: true, key: 'Enter' }));
                passInput.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Enter' }));
            }
        }
    }

    function showAccountSelector(opKey, accounts) {
        const opNames = {
            kompastour: 'Kompastour', kazunion: 'KazUnion', joinup: 'JoinUp',
            anex: 'AnexTour', selfie: 'SelfieTravel', fstravel: 'Fstravel'
        };

        const overlay = document.createElement('div');
        overlay.id = 'fs-account-selector';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(26,15,10,0.7);backdrop-filter:blur(8px);' +
            'display:flex;align-items:center;justify-content:center;z-index:99999;' +
            'font-family:Inter,-apple-system,sans-serif;animation:fadeIn 0.2s ease;';

        let cardsHtml = '';
        accounts.forEach(function(acc, idx) {
            const initial = acc.login.charAt(0).toUpperCase();
            cardsHtml += '<div class="fs-acc-card" data-idx="' + idx + '" style="' +
                'background:#fffaf2;border:1.5px solid #d4c4a8;border-radius:12px;padding:20px 28px;' +
                'cursor:pointer;transition:all 0.25s ease;text-align:center;min-width:180px;">' +
                '<div style="width:48px;height:48px;border-radius:50%;background:linear-gradient(135deg,#c66b3d,#b8854f);' +
                'color:white;display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:700;margin:0 auto 10px;">' +
                initial + '</div>' +
                '<div style="font-size:14px;font-weight:700;color:#1a0f0a;font-family:DM Serif Display,serif;">' +
                Utils.escapeHtml(acc.login) + '</div>' +
                (acc.label ? '<div style="font-size:10px;color:#8a7560;margin-top:3px;font-family:JetBrains Mono,monospace;">' +
                Utils.escapeHtml(acc.label) + '</div>' : '') +
                '</div>';
        });

        overlay.innerHTML = '<div style="background:#fffaf2;border-radius:16px;box-shadow:0 20px 60px rgba(0,0,0,0.3);' +
            'padding:28px;max-width:520px;width:90%;">' +
            '<div style="font-size:18px;font-weight:400;color:#1a0f0a;font-family:DM Serif Display,serif;' +
            'margin-bottom:4px;text-align:center;">' + (opNames[opKey] || opKey) + '</div>' +
            '<div style="font-size:11px;color:#8a7560;text-align:center;margin-bottom:20px;font-family:JetBrains Mono,monospace;' +
            'text-transform:uppercase;letter-spacing:1px;">Select account</div>' +
            '<div style="display:flex;gap:12px;flex-wrap:wrap;justify-content:center;">' + cardsHtml + '</div>' +
            '<div style="text-align:center;margin-top:16px;">' +
            '<button id="fs-acc-skip" style="background:none;border:1px solid #d4c4a8;border-radius:6px;' +
            'padding:6px 18px;font-size:11px;color:#8a7560;cursor:pointer;font-family:JetBrains Mono,monospace;' +
            'text-transform:uppercase;letter-spacing:0.5px;">Skip</button>' +
            '</div></div>';

        document.body.appendChild(overlay);

        overlay.querySelectorAll('.fs-acc-card').forEach(function(card) {
            card.addEventListener('mouseenter', function() {
                card.style.borderColor = '#c66b3d';
                card.style.transform = 'translateY(-3px)';
                card.style.boxShadow = '0 8px 24px rgba(198,107,61,0.15)';
            });
            card.addEventListener('mouseleave', function() {
                card.style.borderColor = '#d4c4a8';
                card.style.transform = 'translateY(0)';
                card.style.boxShadow = 'none';
            });
            card.addEventListener('click', function() {
                const idx = parseInt(this.getAttribute('data-idx'));
                chrome.storage.local.get(['activeAccount'], function(res) {
                    var active = res.activeAccount || {};
                    active[opKey] = idx;
                    chrome.storage.local.set({ activeAccount: active }, function() {
                        overlay.remove();
                        doLogin(accounts[idx]);
                    });
                });
            });
        });

        const skipBtn = Utils.$('#fs-acc-skip', overlay);
        if (skipBtn) skipBtn.addEventListener('click', function() { overlay.remove(); });
        overlay.addEventListener('click', function(e) {
            if (e.target === overlay) overlay.remove();
        });
    }

    function getSiteSettings() {
        const host = window.location.hostname;

        const defaultSettings = {
            nationalityId: null,  // null = auto-detect from select
            forceKAZSeries: false,
            identityDocId: null   // null = match the requested document type by label
        };

        const siteConfigs = {
            'kompastour': { nationalityId: null, forceKAZSeries: true },
            'kazunion': { nationalityId: null, forceKAZSeries: false },
            'joinup': { nationalityId: null, forceKAZSeries: false },
            'anextour': { nationalityId: null, forceKAZSeries: false },
            'selfietravel': { nationalityId: null, forceKAZSeries: false }
        };

        for (const [site, config] of Object.entries(siteConfigs)) {
            if (host.includes(site)) {
                return { ...defaultSettings, ...config };
            }
        }

        return defaultSettings;
    }

    // ISO 3166-1 alpha-3 -> alpha-2; operator option IDs are deliberately not used.
    const COUNTRY_CODES = Object.fromEntries('ABW:AW AFG:AF AGO:AO AIA:AI ALA:AX ALB:AL AND:AD ARE:AE ARG:AR ARM:AM ASM:AS ATA:AQ ATF:TF ATG:AG AUS:AU AUT:AT AZE:AZ BDI:BI BEL:BE BEN:BJ BES:BQ BFA:BF BGD:BD BGR:BG BHR:BH BHS:BS BIH:BA BLM:BL BLR:BY BLZ:BZ BMU:BM BOL:BO BRA:BR BRB:BB BRN:BN BTN:BT BVT:BV BWA:BW CAF:CF CAN:CA CCK:CC CHE:CH CHL:CL CHN:CN CIV:CI CMR:CM COD:CD COG:CG COK:CK COL:CO COM:KM CPV:CV CRI:CR CUB:CU CUW:CW CXR:CX CYM:KY CYP:CY CZE:CZ DEU:DE DJI:DJ DMA:DM DNK:DK DOM:DO DZA:DZ ECU:EC EGY:EG ERI:ER ESH:EH ESP:ES EST:EE ETH:ET FIN:FI FJI:FJ FLK:FK FRA:FR FRO:FO FSM:FM GAB:GA GBR:GB GEO:GE GGY:GG GHA:GH GIB:GI GIN:GN GLP:GP GMB:GM GNB:GW GNQ:GQ GRC:GR GRD:GD GRL:GL GTM:GT GUF:GF GUM:GU GUY:GY HKG:HK HMD:HM HND:HN HRV:HR HTI:HT HUN:HU IDN:ID IMN:IM IND:IN IOT:IO IRL:IE IRN:IR IRQ:IQ ISL:IS ISR:IL ITA:IT JAM:JM JEY:JE JOR:JO JPN:JP KAZ:KZ KEN:KE KGZ:KG KHM:KH KIR:KI KNA:KN KOR:KR KWT:KW LAO:LA LBN:LB LBR:LR LBY:LY LCA:LC LIE:LI LKA:LK LSO:LS LTU:LT LUX:LU LVA:LV MAC:MO MAF:MF MAR:MA MCO:MC MDA:MD MDG:MG MDV:MV MEX:MX MHL:MH MKD:MK MLI:ML MLT:MT MMR:MM MNE:ME MNG:MN MNP:MP MOZ:MZ MRT:MR MSR:MS MTQ:MQ MUS:MU MWI:MW MYS:MY MYT:YT NAM:NA NCL:NC NER:NE NFK:NF NGA:NG NIC:NI NIU:NU NLD:NL NOR:NO NPL:NP NRU:NR NZL:NZ OMN:OM PAK:PK PAN:PA PCN:PN PER:PE PHL:PH PLW:PW PNG:PG POL:PL PRI:PR PRK:KP PRT:PT PRY:PY PSE:PS PYF:PF QAT:QA REU:RE ROU:RO RUS:RU RWA:RW SAU:SA SDN:SD SEN:SN SGP:SG SGS:GS SHN:SH SJM:SJ SLB:SB SLE:SL SLV:SV SMR:SM SOM:SO SPM:PM SRB:RS SSD:SS STP:ST SUR:SR SVK:SK SVN:SI SWE:SE SWZ:SZ SXM:SX SYC:SC SYR:SY TCA:TC TCD:TD TGO:TG THA:TH TJK:TJ TKL:TK TKM:TM TLS:TL TON:TO TTO:TT TUN:TN TUR:TR TUV:TV TWN:TW TZA:TZ UGA:UG UKR:UA UMI:UM URY:UY USA:US UZB:UZ VAT:VA VCT:VC VEN:VE VGB:VG VIR:VI VNM:VN VUT:VU WLF:WF WSM:WS YEM:YE ZAF:ZA ZMB:ZM ZWE:ZW'.split(' ').map(pair => pair.split(':')));
    const regionNames = ['ru', 'en', 'kk'].map(locale => new Intl.DisplayNames([locale], { type: 'region' }));

    function nationalityMatches(option, nationality) {
        if (!option || option.disabled) return false;
        const code = String(nationality || '').trim().toUpperCase();
        if (!code) return false;
        const alpha2 = COUNTRY_CODES[code] || (/^[A-Z]{2}$/.test(code) ? code : '');
        const normalize = text => String(text || '').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
        const text = normalize(option.text || option.textContent);
        const value = String(option.value || '').toUpperCase();
        if (value === code || (alpha2 && value === alpha2)) return true;
        if (text === normalize(code) || (alpha2 && text === normalize(alpha2))) return true;
        return !!alpha2 && regionNames.some(names => normalize(names.of(alpha2)) === text);
    }

    function isKazakhstanOption(option) {
        return nationalityMatches(option, 'KAZ');
    }

    function autoDetectNationality(index, nationality) {
        const select = Utils.$(`select[name*="[${index}][NATIONALITY]"]`);
        if (!select) return null;
        // Match the document country, never the first option or a site's numeric ID.
        for (let i = 0; i < select.options.length; i++) {
            if (nationalityMatches(select.options[i], nationality)) return select.options[i].value;
        }
        return null;
    }

    async function fillSelectWithRetry(index, namePart, value, maxWait = 3000) {
        if (value === undefined || value === null || value === '' || value === '-2147483647') return false;
        const until = Date.now() + maxWait;
        do {
            if (setSelectValue(index, namePart, value)) return true;
            await Utils.sleep(100);
        } while (Date.now() < until);
        return false;
    }

    async function fillNationalityWithRetry(index, nationality, maxWait = 3000) {
        const until = Date.now() + maxWait;
        do {
            const value = autoDetectNationality(index, nationality);
            if (value && setSelectValue(index, 'NATIONALITY', value)) return true;
            await Utils.sleep(100);
        } while (Date.now() < until);
        return false;
    }

    function autoDetectIdentityDoc(index, documentType) {
        const select = Utils.$(`select[name*="[${index}][IDENTITY_DOCUMENT]"]`);
        if (!select) return null;
        return selectIdentityDocumentOption(select.options, documentType);
    }

    function selectIdentityDocumentOption(options, documentType) {
        const usable = Array.from(options || []).filter(function(option) {
            return option.value && option.value !== '-2147483647';
        });
        const text = option => (option.text || option.textContent || '').toLowerCase().replace(/\s+/g, ' ').trim();
        const excluded = option => /иные|прочие|друг(?:ой|ие)|other|diplomat|дипломат|служебн/.test(text(option));
        const find = pattern => {
            const option = usable.find(item => !excluded(item) && pattern.test(text(item)));
            return option ? option.value : null;
        };

        const passport = () => find(/загран.*паспорт|паспорт.*граждан|foreign passport|international passport/) ||
            find(/^(?:паспорт|passport)$/) || find(/паспорт|passport/);
        const identity = () => find(/удостоверение личности|удостоверение|identity card|national id|(?:^|\s)id[ -]?(?:card|карт[аы])(?:\s|$)/);
        return documentType === 'identity' ? identity() : passport();
    }

    async function fillIdentityDocumentWithRetry(index, configuredValue, documentType, maxWait) {
        if (configuredValue) return fillSelectWithRetry(index, 'IDENTITY_DOCUMENT', configuredValue, maxWait);
        const start = Date.now();
        do {
            const value = autoDetectIdentityDoc(index, documentType);
            if (value && setSelectValue(index, 'IDENTITY_DOCUMENT', value)) return true;
            await Utils.sleep(200);
        } while (Date.now() - start < (maxWait || 5000));
        return false;
    }

    function detectSiteId() {
        const host = window.location.hostname;
        if (host.includes('fstravel') || host.includes('funandsun')) return 'Fstravel';
        if (host.includes('kompastour')) return 'Kompastour';
        if (host.includes('kazunion')) return 'KazUnion';
        if (host.includes('joinup')) return 'JoinUp';
        if (host.includes('anextour')) return 'AnexTour';
        if (host.includes('selfietravel')) return 'SelfieTravel';
        if (host.includes('pegast')) return 'Pegast';
        if (host.includes('sanat')) return 'Sanat';
        if (host.includes('abktourism')) return 'ABK';

        return customSiteId || window.location.hostname;
    }

    function reportFormDetection() {
        const hasTourists = !!Utils.$('div.tourist');
        const hasPrice = !!Utils.$('.CLAIMPRICE');
        const hasForm = hasTourists || hasPrice;

        if (hasForm !== formDetected) {
            formDetected = hasForm;
            chrome.runtime.sendMessage({ action: 'formDetected', hasForm: hasForm });
        }
    }

    const TOURIST_FIELDS = {
        LASTNAME_LNAME: 'surname', FIRSTNAME_LNAME: 'name', PNUMBER: 'number',
        BORN: 'birthDate', PGIVEN: 'issueDate', PVALID: 'validDate', INN: 'iin',
        EMAIL: 'email', MOBILE: 'phone', PHONE: 'phone', MALE: 'gender'
    };

    function validateTouristField(fieldName, rawValue, context = {}) {
        const value = String(rawValue ?? '').trim();
        const requiredSelect = ['IDENTITY_DOCUMENT', 'NATIONALITY', 'MALE', 'HUMAN'].includes(fieldName);
        const required = requiredSelect || context.required ||
            (fieldName === 'INN' && isKazakhstanOption(context.nationalityOption));
        if (requiredSelect && (!value || value === '-2147483647')) {
            return { level: 'error', message: 'Choose a value' };
        }
        if (fieldName === 'IDENTITY_DOCUMENT' &&
            /иные|прочие|друг(?:ой|ие)|other/i.test(context.optionText || '')) {
            return { level: 'error', message: 'Choose passport or identity card' };
        }
        return TOURIST_FIELDS[fieldName]
            ? PassportParser.validateField(TOURIST_FIELDS[fieldName], value, { ...context, required })
            : null;
    }

    function touristFieldName(element) {
        const match = /\[([A-Z_]+)\]$/.exec(element.name || '');
        return match ? match[1] : '';
    }

    function showTouristFieldValidation(element, result) {
        const chosen = element.tagName === 'SELECT' && element.nextElementSibling && element.nextElementSibling.classList.contains('chosen-container') ? element.nextElementSibling : null;
        const visual = chosen ? chosen.querySelector('.chosen-single') || chosen : element;
        visual.classList.remove('fs-live-invalid', 'fs-live-warning');
        element.removeAttribute('aria-invalid');
        let hint = element.parentElement && element.parentElement.querySelector('.fs-live-validation');
        if (hint) hint.remove();
        if (!element.value && !result) return;

        if (!result) return;
        visual.classList.add(result.level === 'warning' ? 'fs-live-warning' : 'fs-live-invalid');
        if (result.level === 'error') element.setAttribute('aria-invalid', 'true');
        if (!result || !element.parentElement) return;
        hint = document.createElement('span');
        hint.className = 'fs-live-validation' + (result.level === 'warning' ? ' warning' : '');
        hint.setAttribute('role', 'status');
        hint.textContent = result.message;
        (chosen || element).insertAdjacentElement('afterend', hint);
    }

    function validateTouristElement(element) {
        const fieldName = touristFieldName(element);
        if (!fieldName) return;
        const selected = element.options && element.selectedIndex >= 0 ? element.options[element.selectedIndex] : null;
        const tourist = element.closest('div.tourist');
        const nationality = tourist && tourist.querySelector('select[name$="[NATIONALITY]"]');
        const nationalityOption = nationality && nationality.options[nationality.selectedIndex];
        const result = validateTouristField(fieldName, element.value, {
            required: element.required || element.classList.contains('required'),
            optionText: selected && selected.text,
            nationalityOption,
            birthDate: contextValue(element, 'BORN'),
            issueDate: contextValue(element, 'PGIVEN'),
            validDate: contextValue(element, 'PVALID')
        });
        showTouristFieldValidation(element, result);
    }

    function contextValue(element, fieldName) {
        const tourist = element.closest('div.tourist');
        const field = tourist && tourist.querySelector('input[name$="[' + fieldName + ']"]');
        return field ? field.value : '';
    }

    function initManualValidation() {
        if (document.documentElement.dataset.fsValidationAttached) return;
        document.documentElement.dataset.fsValidationAttached = 'true';
        const selector = 'div.tourist input[name^="frm[People]"][name], div.tourist select[name^="frm[People]"][name]';
        const known = new Set(['LASTNAME_LNAME', 'FIRSTNAME_LNAME', 'BORN', 'PGIVEN', 'PVALID', 'INN', 'PNUMBER', 'EMAIL', 'MOBILE', 'PHONE', 'IDENTITY_DOCUMENT', 'NATIONALITY', 'MALE', 'HUMAN']);
        const validate = function(element) {
            const fieldName = touristFieldName(element);
            if (known.has(fieldName)) validateTouristElement(element);
            if (['BORN', 'PGIVEN', 'PVALID'].includes(fieldName)) {
                const tourist = element.closest('div.tourist');
                tourist?.querySelectorAll('input[name$="[BORN]"], input[name$="[PGIVEN]"], input[name$="[PVALID]"]').forEach(input => {
                    if (input !== element) validateTouristElement(input);
                });
            }
        };
        document.addEventListener('input', function(event) {
            if (event.target.matches && event.target.matches(selector)) {
                validate(event.target);
            }
        });
        document.addEventListener('change', function(event) {
            if (event.target.matches && event.target.matches(selector)) {
                validate(event.target);
                if (touristFieldName(event.target) === 'NATIONALITY') {
                    const tourist = event.target.closest('div.tourist');
                    const iin = tourist && tourist.querySelector('input[name$="[INN]"]');
                    if (iin) validate(iin);
                }
            }
        });
        document.addEventListener('blur', function(event) {
            if (event.target.matches && event.target.matches(selector)) validate(event.target);
        }, true);
    }

    function findLegendContainer(touristDiv) {
        const parentFieldset = touristDiv.parentElement;
        if (parentFieldset) {
            const legend = Utils.$('.legend-tag', parentFieldset);
            if (legend) return legend;
        }

        const closestFieldset = touristDiv.closest('fieldset.panel');
        if (closestFieldset) {
            const legend = Utils.$('.legend-tag', closestFieldset);
            if (legend) return legend;
        }

        const anyFieldset = touristDiv.closest('fieldset');
        if (anyFieldset) {
            const legend = Utils.$('.legend-tag', anyFieldset);
            if (legend) return legend;
        }

        return null;
    }

    function initDropZones() {
        const touristDivs = Utils.$$('div.tourist');
        console.log('[PassportAutoFill] initDropZones: found', touristDivs.length, 'tourist divs');

        if (touristDivs.length === 0) return;

        let created = 0;
        touristDivs.forEach((touristDiv) => {
            const touristIndex = touristDiv.dataset.peopleinc;
            if (!touristIndex) {
                console.log('[PassportAutoFill] Tourist has no data-peopleinc:', touristDiv.id);
                return;
            }

            // Check if dropzone already exists anywhere near this tourist
            const parentEl = touristDiv.parentElement;
            const closestFieldset = touristDiv.closest('fieldset');
            const allContainers = [parentEl, closestFieldset].filter(Boolean);

            for (const c of allContainers) {
                if (Utils.$('.fs-passport-dropzone', c)) {
                    console.log('[PassportAutoFill] Dropzone already exists for tourist', touristIndex);
                    return;
                }
            }

            const legend = findLegendContainer(touristDiv);
            console.log('[PassportAutoFill] Tourist', touristIndex, '| legend:', legend ? legend.innerText.trim().substring(0, 30) : 'NONE', '| parent:', parentEl ? parentEl.tagName + '.' + parentEl.className.substring(0, 30) : '?');

            if (legend) {
                createZoneForTourist(legend, touristIndex);
                created++;
            } else {
                // Try multiple fallback containers
                const container = parentEl || closestFieldset;
                if (container) {
                    createZoneForTouristContainer(container, touristIndex);
                    created++;
                } else {
                    // Last resort: insert before tourist div
                    console.log('[PassportAutoFill] No container found for tourist', touristIndex, '— using direct insert');
                    createZoneForTouristDirect(touristDiv, touristIndex);
                    created++;
                }
            }
        });

        console.log('[PassportAutoFill] Created', created, 'dropzones');

        reportFormDetection();
    }

    function createZoneForTouristDirect(touristDiv, index) {
        const div = document.createElement('div');
        div.className = 'fs-passport-dropzone';
        div.innerHTML = '<span>Passport PDF / Photo</span><span class="fs-status-text">Drag &amp; drop or click</span>';

        div.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.stopPropagation();
            div.classList.add('dragover');
        });

        div.addEventListener('dragleave', () => {
            div.classList.remove('dragover');
        });

        div.addEventListener('drop', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            div.classList.remove('dragover');
            const files = Array.from(e.dataTransfer.files).filter(f => f.type === 'application/pdf' || f.type.startsWith('image/'));
            if (files.length === 0) {
                updateZoneStatus(div, 'Need PDF file!', 'red');
            } else if (files.length === 1) {
                await handlePdf(files[0], index, div);
            } else {
                await handleMultiplePdfs(files, div);
            }
        });

        div.addEventListener('click', () => openFileDialog(index, div));

        touristDiv.parentElement.insertBefore(div, touristDiv);
    }

    function createZoneForTouristContainer(container, index) {
        const div = document.createElement('div');
        div.className = 'fs-passport-dropzone';
        div.innerHTML = '<span>Passport PDF / Photo</span><span class="fs-status-text">Drag & drop or click</span>';
        div.style.marginBottom = '10px';

        div.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.stopPropagation();
            div.classList.add('dragover');
        });

        div.addEventListener('dragleave', () => {
            div.classList.remove('dragover');
        });

        div.addEventListener('drop', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            div.classList.remove('dragover');
            const files = Array.from(e.dataTransfer.files).filter(f => f.type === 'application/pdf' || f.type.startsWith('image/'));
            if (files.length === 0) {
                updateZoneStatus(div, 'Need PDF file!', 'red');
            } else if (files.length === 1) {
                await handlePdf(files[0], index, div);
            } else {
                await handleMultiplePdfs(files, div);
            }
        });

        div.addEventListener('click', () => openFileDialog(index, div));

        container.insertBefore(div, container.firstChild);
    }

    function createZoneForTourist(container, index) {
        const div = document.createElement('div');
        div.className = 'fs-passport-dropzone';
        div.innerHTML = '<span>Passport PDF / Photo</span><span class="fs-status-text">Drag & drop or click</span>';

        div.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.stopPropagation();
            div.classList.add('dragover');
        });

        div.addEventListener('dragleave', () => {
            div.classList.remove('dragover');
        });

        div.addEventListener('drop', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            div.classList.remove('dragover');
            const files = Array.from(e.dataTransfer.files).filter(f => f.type === 'application/pdf' || f.type.startsWith('image/'));
            if (files.length === 0) {
                updateZoneStatus(div, 'Need PDF file!', 'red');
            } else if (files.length === 1) {
                await handlePdf(files[0], index, div);
            } else {
                await handleMultiplePdfs(files, div);
            }
        });

        div.addEventListener('click', () => openFileDialog(index, div));

        container.appendChild(div);
    }

    function openFileDialog(index, zoneElement) {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.pdf,image/*';
        input.multiple = true;
        input.addEventListener('change', async () => {
            const files = Array.from(input.files).filter(f => f.type === 'application/pdf' || f.type.startsWith('image/'));
            if (files.length === 1) {
                await handlePdf(files[0], index, zoneElement);
            } else if (files.length > 1) {
                await handleMultiplePdfs(files, zoneElement);
            }
        });
        input.click();
    }

    async function handleMultiplePdfs(files, triggerZone) {
        const available = Array.from(Utils.$$('div.tourist')).filter(d => d.dataset.peopleinc);
        if (!available.length) {
            updateZoneStatus(triggerZone, 'No tourists on page', 'red');
            return;
        }
        const defaults = await new Promise(resolve => chrome.storage.local.get(['defaultEmail', 'defaultPhone'], resolve));
        const parsedResults = [];
        for (const file of files) {
            updateZoneStatus(triggerZone, 'Processing ' + (parsedResults.length + 1) + '/' + files.length + '...', 'blue');
            try {
                const result = await readDocument(file);
                for (const parsed of result.records) {
                    parsed.email = defaults.defaultEmail || '';
                    parsed.phone = defaults.defaultPhone || '';
                    if (result.skippedPages) {
                        parsed.requiresReview = true;
                        parsed.warnings.push('Unrecognized pages: ' + result.skippedPages);
                    }
                    parsedResults.push({ parsed, file });
                }
            } catch (error) {
                updateZoneStatus(triggerZone, file.name + ': ' + error.message, 'red');
                return; // Keep file-to-tourist alignment; do not fill an ERROR placeholder.
            }
        }
        showGroupFillModal(parsedResults, available, triggerZone);
    }

    function showGroupFillModal(results, available, triggerZone) {
        if (previewModal) previewModal.remove();

        const modal = document.createElement('div');
        modal.id = 'fs-preview-modal';

        let rowsHtml = '';
        for (let i = 0; i < Math.max(results.length, available.length); i++) {
            const r = results[i];
            const tourist = available[i];
            const touristNum = tourist ? tourist.dataset.peopleinc : '-';
            const name = r ? (r.parsed.surname + ' ' + r.parsed.name).trim() : '-';
            const passport = r ? (r.parsed.number || '-') : '-';
            const iin = r ? (r.parsed.iin || '-') : '-';
            const validDate = r ? (r.parsed.validDate || '-') : '-';
            const status = r ? (r.parsed.isValid && !r.parsed.ocrUsed && !r.parsed.requiresReview ? 'OK' : 'CHECK') : '-';

            rowsHtml += `
                <div class="fs-group-row" style="display:flex;gap:8px;align-items:center;padding:8px;border-bottom:1px solid #e0e5ec;">
                    <div style="width:30px;font-weight:700;color:#366383;">${i + 1}</div>
                    <div style="flex:1;">
                        <div style="font-weight:600;font-size:13px;">${Utils.escapeHtml(name)}</div>
                        <div style="font-size:10px;color:#888;">${Utils.escapeHtml(passport)} | IIN: ${Utils.escapeHtml(iin)} | Valid: ${Utils.escapeHtml(validDate)}</div>
                        ${r ? '<div style="font-size:10px;">' + Utils.escapeHtml(r.file.name) + ' — Page ' + (r.parsed.sourcePage || 1) + '</div>' : ''}
                    </div>
                    <div style="font-size:10px;font-weight:600;color:${status === 'OK' ? '#4caf50' : '#ff9800'};">${status}</div>
                    <div style="font-size:10px;color:#366383;font-weight:600;">→ Tourist ${Utils.escapeHtml(touristNum)}</div>
                </div>
            `;
        }

        const skipCount = results.length > available.length ? (results.length - available.length) : 0;

        modal.innerHTML = `
            <div class="fs-modal-content">
                <div class="fs-modal-header">
                    <h3>Group Fill — ${results.length} documents → ${available.length} tourists</h3>
                    <button class="fs-modal-close">&times;</button>
                </div>
                <div class="fs-modal-body">
                    ${skipCount > 0 ? '<div class="fs-ocr-warning" style="margin-bottom:12px;"><div class="fs-ocr-warning-icon">!</div><div><strong>Warning</strong><br>' + skipCount + ' PDFs will be skipped (not enough tourists)</div></div>' : ''}
                    ${rowsHtml}
                </div>
                <div class="fs-modal-footer">
                    <button class="fs-btn fs-btn-cancel">Cancel</button>
                    <button class="fs-btn fs-btn-fill">Fill All</button>
                </div>
            </div>
        `;

        document.body.appendChild(modal);
        previewModal = modal;

        Utils.$('.fs-modal-close', modal).addEventListener('click', () => closeModal());
        Utils.$('.fs-btn-cancel', modal).addEventListener('click', () => closeModal());

        async function fillNext(start) {
            for (let i = start; i < results.length && i < available.length; i++) {
                const index = available[i].dataset.peopleinc;
                const zone = Utils.$('.fs-passport-dropzone', available[i].parentElement) ||
                             Utils.$('.fs-passport-dropzone', available[i].closest('fieldset')) ||
                             triggerZone;
                const data = { ...results[i].parsed, requiredFields: getRequiredFormFields(index) };
                if (data.ocrUsed || data.requiresReview || !validatePassportData(data).isValid) {
                    showPreviewModal(data, index, zone, () => fillNext(i + 1));
                    return;
                }
                if (!await fillFormSequentially(data, index, zone)) break;
                await Utils.sleep(500);
            }
        }

        Utils.$('.fs-btn-fill', modal).addEventListener('click', () => {
            closeModal();
            fillNext(0);
        });

        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeModal();
        });
    }

    function originalPriceText(element) {
        const copy = element.cloneNode(true);
        copy.querySelectorAll('.fs-price-kzt').forEach(span => span.remove());
        return (copy.textContent || '').trim();
    }

    function setText(element, text) {
        if (element && element.textContent !== text) element.textContent = text;
    }

    function initPriceWidget() {
        const priceCell = Utils.$('.CLAIMPRICE');
        if (!priceCell) return;
        let widget = Utils.$('#fs-price-widget');
        if (!widget) {
            widget = document.createElement('div');
            widget.id = 'fs-price-widget';
            widget.innerHTML = '<h4>Price Monitor</h4><div class="current-price"></div>' +
                '<div class="preliminary-price" style="display:none"></div><div class="secondary-price"></div>' +
                '<div class="price-diff" style="display:none"></div>';
            document.body.appendChild(widget);
        }
        updateWidgetPrice(originalPriceText(priceCell));
    }

    function updateWidgetPrice(rawText) {
        const widget = Utils.$('#fs-price-widget');
        const price = Utils.parsePrice(rawText);
        if (!widget || !price) return;
        setText(Utils.$('.current-price', widget), price.amount + ' ' + price.currency);
        const converted = conversionRate(price.currency);
        const rateInfo = ratesForOperator(currentOperatorSource());
        setText(Utils.$('.secondary-price', widget), price.currency === 'KZT' ? '' : converted
            ? 'Operator: ' + rateInfo.source + ' | Rate date: ' + (rateInfo.date || 'not provided')
            : 'Current operator rates unavailable — conversion hidden');
        const preliminary = Utils.$('.preliminary-price', widget);
        if (Number.isFinite(converted) && converted > 0) {
            preliminary.style.display = 'block';
            setText(preliminary, '≈ ' + Math.round(price.amount * converted).toLocaleString('ru-RU') + ' KZT');
        } else {
            preliminary.style.display = 'none';
            setText(preliminary, '');
        }
        const difference = Utils.$('.price-diff', widget);
        if (lastKnownPrice && lastKnownPrice.currency === price.currency && lastKnownPrice.amount !== price.amount) {
            const diff = price.amount - lastKnownPrice.amount;
            difference.style.display = 'block';
            difference.className = 'price-diff ' + (diff > 0 ? 'price-up' : 'price-down');
            setText(difference, (diff > 0 ? 'Price increased by ' : 'Price decreased by ') + Math.abs(diff) + ' ' + price.currency);
        } else if (lastKnownPrice && lastKnownPrice.currency !== price.currency) {
            difference.style.display = 'none';
            setText(difference, '');
        }
        lastKnownPrice = price;
    }

    /* ==================== OCR ==================== */

    async function loadOCREngine() {
        if (typeof Tesseract !== 'undefined' && Tesseract.createWorker) return true;
        if (typeof self !== 'undefined' && self.Tesseract && self.Tesseract.createWorker) return true;
        if (typeof window !== 'undefined' && window.Tesseract && window.Tesseract.createWorker) return true;
        return false;
    }

    /* ==================== FILE HANDLING (PDF + Image) ==================== */

    async function readDocument(file) {
        if (file.size > 25 * 1024 * 1024) throw new Error('File is too large (25 MB max)');
        if (isFirefox() && !file.type.startsWith('image/')) return parsePdfInBackground(file);
        return DocumentReader.read(file, { pdfjs: pdfjsLib });
    }

    async function handlePdf(file, touristIndex, zoneElement) {
        updateZoneStatus(zoneElement, 'Processing...', 'blue');
        try {
            const result = await readDocument(file);
            const defaults = await new Promise(resolve => chrome.storage.local.get(['defaultEmail', 'defaultPhone', 'autoFill'], resolve));
            for (const record of result.records) {
                record.email = defaults.defaultEmail || '';
                record.phone = defaults.defaultPhone || '';
                if (result.skippedPages) {
                    record.requiresReview = true;
                    record.warnings.push('Unrecognized pages: ' + result.skippedPages);
                }
            }
            if (result.records.length > 1) {
                const available = Array.from(Utils.$$('div.tourist')).filter(d => d.dataset.peopleinc);
                const start = available.findIndex(d => d.dataset.peopleinc === String(touristIndex));
                showGroupFillModal(result.records.map(parsed => ({ parsed, file })), available.slice(Math.max(0, start)), zoneElement);
                return false;
            }
            const parsedData = result.records[0];
            if (!parsedData) throw new Error('No document data found');
            parsedData.email = defaults.defaultEmail || '';
            parsedData.phone = defaults.defaultPhone || '';
            if (defaults.autoFill && parsedData.isValid && !parsedData.ocrUsed && !parsedData.requiresReview) {
                return await fillFormSequentially(parsedData, touristIndex, zoneElement);
            }
            showPreviewModal(parsedData, touristIndex, zoneElement);
            return false;
        } catch (error) {
            updateZoneStatus(zoneElement, error.message || 'Document error', 'red');
            return false;
        }
    }

    function showPreviewModal(data, touristIndex, zoneElement, onFilled) {
        if (previewModal) previewModal.remove();
        data = { ...data, requiredFields: getRequiredFormFields(touristIndex) };

        const modal = document.createElement('div');
        modal.id = 'fs-preview-modal';
        modal.fillRequest = data.fillRequest;

        const validation = validatePassportData(data);

        const ocrWarningHtml = data.ocrUsed ? `
            <div class="fs-ocr-warning">
                <div class="fs-ocr-warning-icon">!</div>
                <div>
                    <strong>OCR Warning</strong><br>
                    Data extracted via OCR may contain errors. Please verify ALL fields carefully before filling.
                </div>
            </div>
        ` : '';

        modal.innerHTML = `
            <div class="fs-modal-content">
                <div class="fs-modal-header">
                    <h3>Extracted Data — Tourist ${Utils.escapeHtml(touristIndex)}</h3>
                    <button class="fs-modal-close">&times;</button>
                </div>
                <div class="fs-modal-body">
                    ${ocrWarningHtml}
                    ${data.requiresReview ? '<div class="fs-ocr-warning">Extraction is uncertain. Verify every field before filling.</div>' : ''}
                    ${[...(data.errors || []), ...(data.warnings || [])].length ? '<div class="fs-extraction-warnings">' + [...(data.errors || []), ...(data.warnings || [])].map(warning => Utils.escapeHtml(warning)).join('<br>') + '</div>' : ''}
                    <div class="fs-validation-summary ${validation.isValid ? 'success' : 'error'}">
                        <span class="fs-validation-icon">${validation.isValid ? '✓' : '!'}</span>
                        <span>${validation.isValid ? 'Data looks good' : 'Please check highlighted fields'}</span>
                        ${validation.warnings.length > 0 ? '<span class="fs-warnings-count">' + validation.warnings.length + ' warning(s)</span>' : ''}
                    </div>

                    <div class="fs-data-grid">
                        <div class="fs-field-row"><label for="preview-documentType">Document Type</label><div class="fs-field-input">
                            <select id="preview-documentType">
                                <option value="" ${!data.documentType ? 'selected' : ''}>Select</option>
                                <option value="passport" ${data.documentType === 'passport' ? 'selected' : ''}>Passport</option>
                                <option value="identity" ${data.documentType === 'identity' ? 'selected' : ''}>Identity card</option>
                            </select><span class="fs-field-error" id="error-documentType"></span>
                        </div></div>
                        <div class="fs-field-row"><label for="preview-nationality">Nationality (ISO code)</label><div class="fs-field-input">
                            <input id="preview-nationality" value="${Utils.escapeHtml(data.nationality || '')}" maxlength="3">
                            <span class="fs-field-error" id="error-nationality"></span>
                        </div></div>
                        <div class="fs-field-row"><label for="preview-issued">Issue Date</label><div class="fs-field-input">
                            <input id="preview-issued" value="${Utils.escapeHtml(data.issueDate || '')}" placeholder="DD.MM.YYYY">
                            <span class="fs-field-error" id="error-issued"></span>
                        </div></div>
                        <div class="fs-field-row"><label for="preview-authority">Issuing Authority</label><div class="fs-field-input">
                            <input id="preview-authority" value="${Utils.escapeHtml(data.authority || '')}">
                        </div></div>
                        <div class="fs-field-row">
                            <label>Surname</label>
                            <div class="fs-field-input">
                                <input type="text" id="preview-surname" value="${Utils.escapeHtml(data.surname)}" class="${getFieldClass('surname', data)}">
                                <span class="fs-field-error" id="error-surname">${getFieldError('surname', data)}</span>
                            </div>
                        </div>

                        <div class="fs-field-row">
                            <label>Name</label>
                            <div class="fs-field-input">
                                <input type="text" id="preview-name" value="${Utils.escapeHtml(data.name)}" class="${getFieldClass('name', data)}">
                                <span class="fs-field-error" id="error-name">${getFieldError('name', data)}</span>
                            </div>
                        </div>

                        <div class="fs-field-row">
                            <label>Passport</label>
                            <div class="fs-field-input">
                                <input type="text" id="preview-number" value="${Utils.escapeHtml(data.number)}" class="${getFieldClass('number', data)}">
                                <span class="fs-field-error" id="error-number">${getFieldError('number', data)}</span>
                            </div>
                        </div>

                        <div class="fs-field-row">
                            <label>IIN</label>
                            <div class="fs-field-input">
                                <input type="text" id="preview-iin" value="${Utils.escapeHtml(data.iin)}" maxlength="12" class="${getIINClass(data.iin)}">
                                <span class="fs-field-error" id="error-iin">${getIINError(data.iin)}</span>
                            </div>
                        </div>

                        <div class="fs-field-row">
                            <label>Birth Date</label>
                            <div class="fs-field-input">
                                <input type="text" id="preview-birth" value="${Utils.escapeHtml(data.birthDate)}" placeholder="DD.MM.YYYY" class="${getFieldClass('birthDate', data)}">
                                <span class="fs-field-error" id="error-birth">${getFieldError('birthDate', data)}</span>
                            </div>
                        </div>

                        <div class="fs-field-row">
                            <label>Valid Until</label>
                            <div class="fs-field-input">
                                <input type="text" id="preview-valid" value="${Utils.escapeHtml(data.validDate)}" placeholder="DD.MM.YYYY" class="${getValidDateClass(data.validDate)}">
                                <span class="fs-field-error" id="error-valid">${getValidDateError(data.validDate)}</span>
                            </div>
                        </div>

                        <div class="fs-field-row">
                            <label>Gender</label>
                            <div class="fs-field-input">
                                <select id="preview-gender">
                                    <option value="" ${data.gender !== '1' && data.gender !== '0' ? 'selected' : ''}>Select</option>
                                    <option value="1" ${data.gender === '1' ? 'selected' : ''}>Male</option>
                                    <option value="0" ${data.gender === '0' ? 'selected' : ''}>Female</option>
                                </select>
                            </div>
                        </div>

                        <div class="fs-field-row">
                            <label>Email</label>
                            <div class="fs-field-input">
                                <input type="email" id="preview-email" value="${Utils.escapeHtml(data.email || '')}" class="${getEmailClass(data.email)}">
                                <span class="fs-field-error" id="error-email">${getEmailError(data.email)}</span>
                            </div>
                        </div>

                        <div class="fs-field-row">
                            <label>Phone</label>
                            <div class="fs-field-input">
                                <input type="text" id="preview-phone" value="${Utils.escapeHtml(data.phone || '')}">
                            </div>
                        </div>
                    </div>
                </div>
                <div class="fs-modal-footer">
                    <button class="fs-btn fs-btn-cancel">Cancel</button>
                    <button class="fs-btn fs-btn-fill" ${!validation.isValid ? 'disabled' : ''}>Fill Form</button>
                </div>
            </div>
        `;

        document.body.appendChild(modal);
        previewModal = modal;

        Utils.$('.fs-modal-close', modal).addEventListener('click', () => closeModal());
        Utils.$('.fs-btn-cancel', modal).addEventListener('click', () => closeModal());

        const fillBtn = Utils.$('.fs-btn-fill', modal);
        let filling = false;
        fillBtn.addEventListener('click', async () => {
            if (filling) return;
            const editedData = readPreviewData(modal, data);

            const newValidation = validatePassportData(editedData);
            if (!newValidation.isValid) {
                updateModalValidation(modal, editedData, newValidation);
                return;
            }

            fillBtn.disabled = true;
            filling = true;
            try {
                if (await fillFormSequentially(editedData, touristIndex, zoneElement) && previewModal === modal) {
                    closeModal();
                    if (onFilled) await onFilled();
                }
            } finally {
                filling = false;
                if (previewModal === modal) {
                    const currentData = readPreviewData(modal, data);
                    updateModalValidation(modal, currentData, validatePassportData(currentData));
                }
            }
        });

        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeModal();
        });

        addModalInputListeners(modal, data);
        updateModalValidation(modal, data, validation);
    }

    function readPreviewData(modal, data) {
        const value = (selector, fallback = '') => String(Utils.$(selector, modal)?.value ?? fallback).trim();
        return {
            ...data,
            documentType: value('#preview-documentType', data.documentType),
            nationality: value('#preview-nationality', data.nationality).toUpperCase(),
            issueDate: value('#preview-issued', data.issueDate),
            authority: value('#preview-authority', data.authority),
            surname: value('#preview-surname'),
            name: value('#preview-name'),
            number: value('#preview-number'),
            iin: value('#preview-iin'),
            birthDate: value('#preview-birth'),
            validDate: value('#preview-valid'),
            gender: value('#preview-gender'),
            email: value('#preview-email'),
            phone: value('#preview-phone')
        };
    }

    function addModalInputListeners(modal, data) {
        const iin = Utils.$('#preview-iin', modal);
        if (iin) iin.addEventListener('input', function() {
            this.value = this.value.replace(/\D/g, '').slice(0, 12);
        });
        const revalidate = () => {
            const edited = readPreviewData(modal, data);
            updateModalValidation(modal, edited, validatePassportData(edited));
        };
        modal.addEventListener('input', revalidate);
        modal.addEventListener('change', revalidate);
    }

    function updateModalValidation(modal, data, validation) {
        const summary = Utils.$('.fs-validation-summary', modal);
        if (summary) {
            summary.className = 'fs-validation-summary ' + (validation.isValid ? 'success' : 'error');
            summary.textContent = validation.isValid ? 'Data looks good' : validation.warnings.join('; ');
        }
        const fields = {
            surname: 'surname', name: 'name', number: 'number', birthDate: 'birth',
            issueDate: 'issued', validDate: 'valid', nationality: 'nationality',
            iin: 'iin', gender: 'gender', email: 'email', phone: 'phone', documentType: 'documentType'
        };
        const required = new Set(['surname', 'name', 'number', 'birthDate', 'validDate', 'gender', 'nationality', 'documentType', ...(data.requiredFields || [])]);
        for (const [key, id] of Object.entries(fields)) {
            const input = Utils.$('#preview-' + id, modal);
            if (!input) continue;
            const result = PassportParser.validateField(key, data[key], { ...data, required: required.has(key) });
            input.className = result ? result.level : data[key] ? 'success' : '';
            if (input.setAttribute) input.setAttribute('aria-invalid', String(result?.level === 'error'));
            const error = Utils.$('#error-' + id, modal);
            if (error) error.textContent = result?.message || '';
        }
        const fillButton = Utils.$('.fs-btn-fill', modal);
        if (fillButton) fillButton.disabled = !validation.isValid;
    }

    function getFieldClass(field, data) {
        return PassportParser.validateField(field, data[field], { ...data, required: true })?.level || 'success';
    }

    function getFieldError(field, data) {
        return PassportParser.validateField(field, data[field], { ...data, required: true })?.message || '';
    }

    function getIINClass(iin) {
        return PassportParser.validateField('iin', iin)?.level || (iin ? 'success' : '');
    }

    function getIINError(iin) {
        return PassportParser.validateField('iin', iin)?.message || '';
    }

    function getValidDateClass(dateStr) {
        return PassportParser.validateField('validDate', dateStr, { required: true })?.level || 'success';
    }

    function getValidDateError(dateStr) {
        return PassportParser.validateField('validDate', dateStr, { required: true })?.message || '';
    }

    function getEmailClass(email) {
        if (!email) return '';
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'warning';
        return 'success';
    }

    function getEmailError(email) {
        if (!email) return '';
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'Invalid email format';
        return '';
    }

    function closeModal() {
        if (previewModal) {
            previewModal.remove();
            previewModal = null;
        }
    }

    function getHumanValue(data) {
        const gender = data.gender === '1' ? 'MR' : 'MRS';
        const birth = PassportParser.parseDate(data.birthDate);
        if (!birth) return gender;
        const now = new Date();
        const ageYears = (now - birth) / (1000 * 60 * 60 * 24 * 365.25);
        if (ageYears < 2) return 'INF';
        if (ageYears < 12) return 'CHD';
        return gender;
    }

    function getRequiredFormFields(index) {
        const optionalRequired = { PGIVEN: 'issueDate', MOBILE: 'phone', PHONE: 'phone', EMAIL: 'email' };
        return Object.entries(optionalRequired).filter(([key]) => {
            const input = Utils.$(`input[name*="[${index}][${key}]"]`);
            return input && (input.required || input.classList.contains('required'));
        }).map(([, key]) => key);
    }

    async function fillFormSequentially(data, index, zoneElement) {
        const settings = getSiteSettings();
        const field = (tag, key) => Utils.$(`${tag}[name*="[${index}][${key}]"]`);
        data = { ...data, requiredFields: getRequiredFormFields(index) };
        const validation = validatePassportData(data);
        if (!validation.isValid) {
            updateZoneStatus(zoneElement, 'Check passport data', 'red');
            showPreviewModal(data, index, zoneElement);
            return false;
        }

        updateZoneStatus(zoneElement, 'Configuring...', 'orange');
        if (!await fillNationalityWithRetry(index, data.nationality)) {
            updateZoneStatus(zoneElement, 'Document nationality not available', 'red');
            return false;
        }
        const humanValue = getHumanValue(data);
        if (field('select', 'HUMAN') && !await fillSelectWithRetry(index, 'HUMAN', humanValue)) {
            updateZoneStatus(zoneElement, 'Passenger category not available', 'red');
            return false;
        }
        // Nationality changes may asynchronously rebuild document options.
        await Utils.sleep(200);
        if (!await fillIdentityDocumentWithRetry(index, settings.identityDocId, data.documentType || 'passport', 3000)) {
            updateZoneStatus(zoneElement, 'Document type not available', 'red');
            return false;
        }

        updateZoneStatus(zoneElement, 'Filling...', 'orange');
        const values = {
            LASTNAME_LNAME: data.surname, FIRSTNAME_LNAME: data.name, BORN: data.birthDate,
            PNUMBER: data.number, PGIVEN: data.issueDate, PVALID: data.validDate,
            PGIVENORG: data.authority, INN: data.iin || '', EMAIL: data.email || '',
            PSERIE: settings.forceKAZSeries && /^(KAZ|KZ)$/i.test(data.nationality) ? 'KAZ' : data.pserie || ''
        };
        for (const [key, value] of Object.entries(values)) {
            // Do not erase an operator/user value when the document has no issuance information.
            if (['PGIVEN', 'PGIVENORG'].includes(key) && !value) continue;
            setInputValue(index, key, value);
        }
        for (const key of ['MOBILE', 'PHONE']) {
            if (field('input', key)) setInputValue(index, key, data.phone || '');
        }
        if (field('select', 'MALE') && !await fillSelectWithRetry(index, 'MALE', data.gender)) return false;

        const mandatory = ['LASTNAME_LNAME', 'FIRSTNAME_LNAME', 'BORN', 'PNUMBER', 'PVALID'];
        const filled = mandatory.every(key => field('input', key)?.value === String(values[key]));
        const contactsFilled = ['MOBILE', 'PHONE'].every(key => {
            const input = field('input', key);
            return !input || input.value === (data.phone || '');
        });
        const countryValue = autoDetectNationality(index, data.nationality);
        const selectedCountry = field('select', 'NATIONALITY')?.value === countryValue;
        const docValue = autoDetectIdentityDoc(index, data.documentType || 'passport');
        const selectedDoc = field('select', 'IDENTITY_DOCUMENT')?.value === docValue;
        if (!filled || !contactsFilled || !selectedCountry || !selectedDoc) {
            updateZoneStatus(zoneElement, 'Form changed; check fields before booking', 'red');
            return false;
        }
        checkPassportExpiryHighlight(data, index);
        updateZoneStatus(zoneElement, 'Done!', 'green');
        logFillOperation(data);
        await Utils.sleep(300);
        clickRecalculate();
        return true;
    }

    function fillFromTemplate(template, index, zoneElement, fillRequest) {
        const data = {
            ...template,
            surname: template.surname || '',
            name: template.givenName !== undefined ? template.givenName : template.name || '',
            number: template.number ?? template.passport ?? '',
            iin: template.iin || '',
            birthDate: template.birthDate || '',
            issueDate: template.issueDate || '',
            validDate: template.validDate || '',
            gender: template.gender || '',
            email: template.email || '',
            phone: template.phone || '',
            authority: template.authority || '',
            pserie: template.pserie || '',
            nationality: template.nationality ?? 'KAZ',
            documentType: template.documentType ?? 'passport',
            ocrUsed: false,
            fillRequest
        };
        return fillFormSequentially(data, index, zoneElement);
    }

    function logFillOperation(data) {
        const site = detectSiteId();
        const validatedData = validatePassportData(data);

        chrome.runtime.sendMessage({
            action: 'logFillOperation',
            data: {
                site: site,
                surname: data.surname,
                name: data.name,
                number: data.number,
                iin: data.iin,
                birthDate: data.birthDate,
                success: validatedData.isValid,
                warnings: validatedData.warnings
            }
        });
    }

    function validatePassportData(data) {
        const validation = PassportParser.validatePassportData(data);
        const warnings = [...validation.warnings];
        let isValid = validation.isValid;
        for (const key of new Set(['nationality', 'documentType', ...(data.requiredFields || [])])) {
            const result = PassportParser.validateField(key, data[key], { ...data, required: true });
            if (result && result.level === 'error') {
                warnings.push(key + ': ' + result.message);
                isValid = false;
            }
        }
        return { isValid, warnings: [...new Set(warnings)] };
    }

    function clickRecalculate() {
        const calcBtn = Utils.$('button.calc');
        if (calcBtn) {
            calcBtn.click();
            const originalText = calcBtn.innerText;
            calcBtn.innerText = 'Recalculating...';
            setTimeout(() => calcBtn.innerText = originalText, 2000);
        }
    }

    function checkPassportExpiryHighlight(data, index) {
        const expiryDate = PassportParser.parseDate(data.validDate);
        if (!expiryDate) return;
        const now = new Date();
        const monthsValid = (expiryDate - now) / (1000 * 60 * 60 * 24 * 30);

        const touristDiv = Utils.$('#tourist' + index);
        if (!touristDiv) return;

        if (monthsValid < 0) {
            touristDiv.style.outline = '3px solid #ef4444';
            touristDiv.style.outlineOffset = '-2px';
            touristDiv.style.backgroundColor = 'rgba(239, 68, 68, 0.08)';
            showExpiryToast('PASSPORT EXPIRED! ' + (data.surname || '') + ' ' + (data.name || ''), 'error');
        } else if (monthsValid < 6) {
            touristDiv.style.outline = '3px solid #f59e0b';
            touristDiv.style.outlineOffset = '-2px';
            touristDiv.style.backgroundColor = 'rgba(245, 158, 11, 0.08)';
            showExpiryToast('Passport expires in ' + Math.floor(monthsValid) + ' months: ' + (data.surname || '') + ' ' + (data.name || ''), 'warning');
        }
    }

    let expiryToastEl = null;
    function showExpiryToast(text, type) {
        if (expiryToastEl) expiryToastEl.remove();

        const toast = document.createElement('div');
        toast.style.cssText = 'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);' +
            'background:' + (type === 'error' ? '#a0392b' : '#c69738') + ';color:white;' +
            'padding:10px 18px;border-radius:6px;font-size:13px;font-weight:600;' +
            'font-family:Arial,sans-serif;z-index:99999;box-shadow:0 4px 20px rgba(0,0,0,0.3);' +
            'animation:slideUp 0.3s ease;';
        toast.textContent = text;
        document.body.appendChild(toast);
        expiryToastEl = toast;

        setTimeout(function() {
            if (expiryToastEl) {
                expiryToastEl.style.transition = 'opacity 0.5s';
                expiryToastEl.style.opacity = '0';
                setTimeout(function() { if (expiryToastEl) expiryToastEl.remove(); }, 500);
            }
        }, 5000);
    }

    function setInputValue(index, namePart, value) {
        if (value === undefined || value === null) return;
        const input = Utils.$(`input[name*="[${index}][${namePart}]"]`);
        if (!input) return;
        input.focus();
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new Event('blur', { bubbles: true }));
    }

    function setSelectValue(index, namePart, value) {
        if (value === undefined || value === null || value === '' || value === '-2147483647') return false;
        const select = Utils.$(`select[name*="[${index}][${namePart}]"]`);
        if (!select) return false;
        const option = Array.from(select.options).find(option => !option.disabled && String(option.value) === String(value));
        if (!option) return false;
        const changed = select.value !== String(value);
        select.value = String(value);
        const chosen = select.nextElementSibling;
        if (chosen?.classList.contains('chosen-container')) {
            const label = Utils.$('.chosen-single span', chosen);
            if (label && label.textContent !== option.text) label.textContent = option.text;
        }
        if (changed) {
            select.dispatchEvent(new Event('change', { bubbles: true }));
            select.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return select.value === String(value);
    }

    function updateZoneStatus(element, text, color) {
        if (!element) return;
        const span = Utils.$('.fs-status-text', element);
        if (!span) return;
        span.innerText = text;
        span.style.color = color || '#555';
        if (color === 'green' || color === 'red') {
            setTimeout(() => {
                if (span.innerText === text) {
                    span.innerText = 'Drag & drop or click';
                    span.style.color = '#555';
                }
            }, 3000);
        }
    }

    /* ==================== PRICE COMPARISON ==================== */

    let compareWidget = null;

    function initCompareButton() {
        if (Utils.$('#fs-compare-btn')) return;
        if (!Utils.$('.CLAIMPRICE') && !Utils.$('.bron.price_button') && !Utils.$('.expand.price_button')) return;

        const btn = document.createElement('button');
        btn.id = 'fs-compare-btn';
        btn.textContent = '\u21c4 Compare';
        btn.style.cssText = 'position:fixed;bottom:20px;left:20px;z-index:10000;' +
            'background:#667eea;color:white;border:none;border-radius:8px;' +
            'padding:8px 16px;font-size:12px;font-weight:600;cursor:pointer;' +
            'font-family:Arial,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,0.2);' +
            'transition:all 0.2s;';
        btn.addEventListener('mouseenter', function() { btn.style.transform = 'translateY(-2px)'; });
        btn.addEventListener('mouseleave', function() { btn.style.transform = 'translateY(0)'; });
        btn.addEventListener('click', function() { showCompareModal(); });
        document.body.appendChild(btn);
    }

    function getCurrentPrice() {
        const cell = Utils.$('.CLAIMPRICE');
        if (cell) return Utils.parsePrice(originalPriceText(cell));
        for (const selector of ['.bron.price_button', '.expand.price_button']) {
            const button = Utils.$(selector);
            if (!button) continue;
            const price = Utils.parsePrice(button.getAttribute('data-cat-price') + ' ' + (button.getAttribute('data-currency_title') || ''));
            if (price) return price;
        }
        return null;
    }

    function getHotelName() {
        var hotelEl = Utils.$('.hotel-name, .hotel-title, [class*="hotel-name"], a[href*="Hotel/"]');
        if (hotelEl) return hotelEl.innerText.trim().substring(0, 60);
        if (document.title) return document.title.substring(0, 60);
        return 'Unknown hotel';
    }

    function showCompareModal() {
        if (compareWidget) compareWidget.remove();

        var currentPrice = getCurrentPrice();
        var siteId = detectSiteId();
        var hotelName = getHotelName();

        chrome.storage.local.get(['priceCompare'], function(res) {
            var savedPrices = res.priceCompare || {};

            if (currentPrice) {
                savedPrices[siteId] = {
                    price: currentPrice.amount,
                    currency: currentPrice.currency,
                    hotel: hotelName,
                    timestamp: Date.now()
                };
                chrome.storage.local.set({ priceCompare: savedPrices });
            }

            var widget = document.createElement('div');
            widget.id = 'fs-compare-widget';
            widget.style.cssText = 'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);' +
                'background:white;border-radius:12px;box-shadow:0 10px 40px rgba(0,0,0,0.3);' +
                'padding:0;z-index:99999;width:380px;max-height:80vh;overflow-y:auto;' +
                'font-family:Arial,sans-serif;animation:slideUp 0.3s ease;';

            var allOperators = [
                { id: 'Fstravel', url: 'https://b2b.fstravel.com/' },
                { id: 'Kompastour', url: 'https://online.kz.kompastour.com/search_hotel?' },
                { id: 'KazUnion', url: 'https://online.kazunion.com/search_hotel?' },
                { id: 'JoinUp', url: 'https://online.joinup.kz/search_hotel?' },
                { id: 'AnexTour', url: 'https://online3.anextour.kz/search_hotel?' },
                { id: 'SelfieTravel', url: 'https://b2b.selfietravel.kz/search_hotel?' }
            ];

            var now = Date.now();
            var pricesHtml = '';
            var hasAnyPrice = false;
            const comparable = allOperators.map(op => ({ ...savedPrices[op.id], id: op.id }))
                .filter(price => Number.isFinite(price.price) && price.price > 0 && now - price.timestamp <= 30 * 60000);
            let bestOperator = null;
            const rate = price => conversionRate(price.currency, { anextour: 'anex', selfietravel: 'selfie' }[price.id.toLowerCase()] || price.id.toLowerCase());
            if (comparable.length && comparable.every(price => rate(price))) {
                const amount = price => price.price * rate(price);
                bestOperator = comparable.reduce((best, price) => amount(price) < amount(best) ? price : best).id;
            }

            allOperators.forEach(function(op) {
                var saved = savedPrices[op.id];
                var ageMin = saved ? Math.floor((now - saved.timestamp) / 60000) : 0;
                var isCurrent = op.id === siteId;
                var isStale = ageMin > 30;

                if (saved && !isStale) {
                    hasAnyPrice = true;
                    pricesHtml += '<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border-bottom:1px solid #f0f0f0;' + (isCurrent ? 'background:#e3f2fd;' : '') + '">' +
                        '<div>' +
                        '<div style="font-weight:600;font-size:13px;color:#333;">' + op.id + (isCurrent ? ' (current)' : '') + '</div>' +
                        '<div style="font-size:9px;color:#999;">' + escapeHtmlLocal(saved.hotel || '') + ' \u00b7 ' + ageMin + ' min ago</div>' +
                        '</div>' +
                        '<div style="text-align:right;">' +
                        '<div style="font-size:16px;font-weight:700;color:' + (bestOperator === op.id ? '#22c55e' : '#667eea') + ';">' + saved.price + ' ' + saved.currency + '</div>' +
                        (bestOperator === op.id && !isCurrent ? '<div style="font-size:9px;color:#22c55e;font-weight:600;">BEST</div>' : '') +
                        '</div>' +
                        '</div>';
                } else {
                    pricesHtml += '<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border-bottom:1px solid #f0f0f0;opacity:0.6;">' +
                        '<div>' +
                        '<div style="font-weight:600;font-size:13px;color:#999;">' + op.id + (isCurrent ? ' (current)' : '') + '</div>' +
                        '<div style="font-size:9px;color:#ccc;">' + (isStale ? 'stale (' + ageMin + ' min)' : 'no price yet') + '</div>' +
                        '</div>' +
                        '<a href="' + op.url + '" target="_blank" style="font-size:11px;color:#667eea;text-decoration:none;font-weight:600;">Open \u2192</a>' +
                        '</div>';
                }
            });

            if (!hasAnyPrice && !currentPrice) {
                pricesHtml = '<div style="padding:20px;text-align:center;color:#888;font-size:12px;">No prices yet.<br>Open each operator, search same hotel,<br>click Compare on each page.</div>';
            }

            widget.innerHTML =
                '<div style="padding:16px;background:linear-gradient(135deg,#667eea,#764ba2);border-radius:12px 12px 0 0;color:white;">' +
                '<div style="font-size:11px;opacity:0.8;text-transform:uppercase;">' + escapeHtmlLocal(hotelName) + '</div>' +
                '<div style="font-size:18px;font-weight:700;margin-top:2px;">Price Comparison</div>' +
                '</div>' +
                '<div style="max-height:400px;overflow-y:auto;">' + pricesHtml + '</div>' +
                '<div style="padding:12px;border-top:1px solid #e0e5ec;font-size:10px;color:#888;text-align:center;">' +
                'Open each operator, search same hotel, click Compare. Saved 30 min.' +
                '<br><button id="fs-clear-compare" style="margin-top:6px;background:none;border:1px solid #ddd;border-radius:4px;padding:3px 10px;font-size:10px;color:#888;cursor:pointer;">Clear all</button>' +
                '</div>';

            document.body.appendChild(widget);
            compareWidget = widget;

            var clearBtn = Utils.$('#fs-clear-compare', widget);
            if (clearBtn) clearBtn.addEventListener('click', function() {
                chrome.storage.local.set({ priceCompare: {} }, function() {
                    widget.remove();
                    compareWidget = null;
                });
            });

            var closeBtn = document.createElement('button');
            closeBtn.textContent = '\u00d7';
            closeBtn.style.cssText = 'position:absolute;top:8px;right:8px;background:rgba(255,255,255,0.2);border:none;font-size:20px;cursor:pointer;color:white;width:28px;height:28px;border-radius:50%;';
            closeBtn.addEventListener('click', function() { widget.remove(); compareWidget = null; });
            widget.appendChild(closeBtn);
        });
    }

    function escapeHtmlLocal(str) {
        if (!str) return '';
        return String(str).replace(/[&<>"']/g, function(c) {
            return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;','\'':'&#39;'}[c];
        });
    }

    /* ==================== EXTRACT RATES FROM PAGE ==================== */

    function ratesForOperator(source) {
        const rates = extractedPageRates?.source === source ? extractedPageRates : operatorRates[source] || pageRates;
        return Utils.isUsableRates(rates, source) ? rates : null;
    }

    function conversionRate(currency, source = currentOperatorSource()) {
        if (currency === 'KZT') return 1;
        if (!source) return null;
        const value = ratesForOperator(source)?.[currency];
        return Number.isFinite(value) && value > 0 ? value : null;
    }

    function currentOperatorSource() {
        const detected = Utils.operatorSourceForUrl(window.location.href);
        if (detected) return detected;
        const site = (customSiteId || '').toLowerCase();
        return { anextour: 'anex', selfietravel: 'selfie' }[site] || site;
    }

    function extractRatesFromPage(force = false) {
        const source = currentOperatorSource();
        if (!source) return null;
        // Inspect only currency widgets and their data, never the booking form or credentials.
        const html = Array.from(document.querySelectorAll('table.currency, table[class*="currency"], .anex-custom-currency-block, .currency-row-block, script'))
            .filter(el => el.tagName !== 'SCRIPT' || el.textContent.includes('samo.CROSS_RATES'))
            .map(el => el.outerHTML).join('\n');
        const parsed = Utils.parseOperatorRates(html, source);
        if (!parsed) return null;
        const sourceUrl = new URL(window.location.href);
        const stale = !!parsed.date && parsed.date !== Utils.rateDate();
        const rates = { ...parsed, source, sourceUrl: sourceUrl.origin + sourceUrl.pathname, stale,
            error: stale ? 'Operator has not published a current rate' : null };
        const previous = extractedPageRates && { ...extractedPageRates };
        if (previous) delete previous.fetchedAt;
        if (force || JSON.stringify(previous) !== JSON.stringify(rates)) {
            extractedPageRates = { ...rates, fetchedAt: Date.now() };
            const savedRates = extractedPageRates;
            chrome.runtime.sendMessage({ action: 'saveOperatorRates', rates: savedRates }, function(response) {
                // Reading lastError prevents an unchecked runtime error after an extension reload.
                if (chrome.runtime.lastError) return;
                if (response?.rates && extractedPageRates === savedRates) extractedPageRates = response.rates;
            });
        }
        return extractedPageRates;
    }

    /* ==================== UNIFIED OBSERVER ==================== */

    const debouncedInit = Utils.debounce(() => {
        closeSamoPopup();
        checkSessionTimeoutLogin();
        extractRatesFromPage();
        initDropZones();
        initPriceWidget();
        initCompareButton();
        CurrencyConverter.init();
    }, 300);

    // Retry init — sometimes tourist form loads late
    function retryInit(retries) {
        if (retries <= 0) return;
        const hasTourists = Utils.$$('div.tourist').length > 0;
        const hasDropzones = Utils.$$('.fs-passport-dropzone').length > 0;
        if (hasTourists && !hasDropzones) {
            console.log('[PassportAutoFill] Retry init (' + retries + ' left) — tourists found, creating dropzones');
            closeSamoPopup();
            checkSessionTimeoutLogin();
            initDropZones();
            initPriceWidget();
            initCompareButton();
            extractRatesFromPage();
            const stillNoDropzones = Utils.$$('.fs-passport-dropzone').length === 0;
            if (stillNoDropzones) {
                setTimeout(function() { retryInit(retries - 1); }, 1000);
            }
        } else if (!hasTourists) {
            setTimeout(function() { retryInit(retries - 1); }, 1000);
        }
    }

    // Periodic popup cleanup (non-blocking)
    setInterval(closeSamoPopup, 2000);

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function() { initManualValidation(); tryAutoLogin(); debouncedInit(); retryInit(10); });
    } else {
        initManualValidation();
        tryAutoLogin();
        debouncedInit();
        retryInit(10);
    }

    const observer = new MutationObserver(debouncedInit);
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });

    /* ==================== KEYBOARD SHORTCUT ==================== */

    chrome.runtime.onMessage.addListener(function(message, sender, sendResponse) {
        if (message.action === 'openFileDialog') {
            const firstZone = Utils.$('.fs-passport-dropzone');
            if (firstZone) {
                const nearestTourist = firstZone.closest('fieldset, .tourist') || firstZone.parentElement;
                const touristDiv = Utils.$('div.tourist', nearestTourist);
                const index = touristDiv ? touristDiv.dataset.peopleinc : '0';
                openFileDialog(index, firstZone);
            }
            sendResponse({ handled: true });
        }

        if (message.action === 'ping') {
            sendResponse({ pong: true });
        }

        if (message.action === 'extractCurrencyRates') {
            const rates = extractRatesFromPage(true);
            const success = Utils.isUsableRates(rates, currentOperatorSource());
            sendResponse({ success, rates, error: success ? null : rates?.error || 'Current operator rates are unavailable on this page' });
            return false;
        }

        if (message.action === 'fillTemplate') {
            const tpl = message.template;
            const touristDivs = Utils.$$('div.tourist');
            const available = Array.from(touristDivs).filter(d => d.dataset.peopleinc);
            if (available.length === 0) {
                sendResponse({ success: false });
                return;
            }
            const index = available[0].dataset.peopleinc;
            const zone = Utils.$('.fs-passport-dropzone', available[0].parentElement) ||
                         Utils.$('.fs-passport-dropzone', available[0].closest('fieldset'));
            const fillRequest = {};
            fillFromTemplate(tpl, index, zone, fillRequest).then(function(success) {
                sendResponse({ success, pendingPreview: !success && previewModal?.fillRequest === fillRequest,
                    error: success ? undefined : 'Document data or required form fields could not be filled' });
            }).catch(function(error) { sendResponse({ success: false, error: error.message }); });
            return true;
        }
    });

    /* ==================== CURRENCY CONVERTER ==================== */

    const CurrencyConverter = {
        init: function() { this.convertAllPrices(); },
        convertAllPrices: function() {
            const selectors = '.CLAIMPRICE, .amount_money, .commission_money, .cells.price .content, .PRICE_DETAIL td, .fcontent .content';
            document.querySelectorAll(selectors).forEach(element => this.convertPriceElement(element));
        },
        convertPriceElement: function(element) {
            const price = Utils.parsePrice(originalPriceText(element));
            let span = Array.from(element.children).find(child => child.classList.contains('fs-price-kzt'));
            const rate = price && price.currency !== 'KZT' && conversionRate(price.currency);
            if (!price || !Number.isFinite(rate) || rate <= 0) {
                if (span) span.remove();
                return;
            }
            if (!span) {
                span = document.createElement('span');
                span.className = 'fs-price-kzt';
                element.appendChild(span);
            }
            const kzt = Math.round(price.amount * rate);
            setText(span, ' (≈ ' + kzt.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₸)');
        }
    };

    chrome.storage.local.get(['currencyRates', 'operatorRates', 'rateSource'], function(result) {
        pageRates = result.currencyRates || {};
        operatorRates = result.operatorRates || {};
        selectedRateSource = result.rateSource || 'auto';
        initPriceWidget();
        CurrencyConverter.init();
        const source = currentOperatorSource();
        if (!ratesForOperator(source) && Utils.operatorSourceForUrl(window.location.href)) {
            chrome.runtime.sendMessage({ action: 'fetchCurrencyRates', source }, function(response) {
                if (chrome.runtime.lastError || !response?.success) return;
                operatorRates[source] = response.rates;
                initPriceWidget();
                CurrencyConverter.init();
            });
        }
    });
    if (chrome.storage.onChanged) chrome.storage.onChanged.addListener(function(changes, area) {
        if (area !== 'local') return;
        if (changes.rateSource) {
            selectedRateSource = changes.rateSource.newValue || 'auto';
            debouncedInit();
        }
        if (changes.currencyRates) {
            pageRates = changes.currencyRates.newValue || {};
        }
        if (changes.operatorRates) operatorRates = changes.operatorRates.newValue || {};
        if (changes.currencyRates || changes.operatorRates) {
            initPriceWidget();
            CurrencyConverter.init();
        }
    });

    window.PassportAutoFill = {
        getSiteSettings,
        selectIdentityDocumentOption,
        fillIdentityDocumentWithRetry,
        validateTouristField,
        addModalInputListeners,
        setSelectValue,
        initDropZones,
        initPriceWidget,
        handlePdf,
        fillFromTemplate
    };
})();

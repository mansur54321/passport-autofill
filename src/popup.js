if (typeof browser !== 'undefined' && typeof chrome === 'undefined') {
    var chrome = browser;
}

(function() {
    'use strict';

    var TEMPLATE_INPUTS = {
        surname: 'tplSurname', name: 'tplGivenName', number: 'tplPassport',
        documentType: 'tplDocumentType', nationality: 'tplNationality', iin: 'tplIIN',
        birthDate: 'tplBirth', issueDate: 'tplIssue', validDate: 'tplValid',
        authority: 'tplAuthority', gender: 'tplGender', email: 'tplEmail', phone: 'tplPhone'
    };
    var TEMPLATE_FIELDS = ['id', 'templateName'].concat(Object.keys(TEMPLATE_INPUTS));
    var templateUploadId = 0;
    var toolsUploadId = 0;
    var pendingImport = null;
    var IMPORT_RULES = {
        defaultEmail: 'string', defaultPhone: 'string', autoFill: 'boolean', language: 'language',
        rateSource: 'rateSource', touristTemplates: 'templates'
    };

    function normalizeTemplate(template) {
        template = template || {};
        var oldSchema = !template.templateName && (template.givenName !== undefined || template.passport !== undefined);
        var normalized = {};
        TEMPLATE_FIELDS.forEach(function(key) {
            var value;
            if (key === 'templateName') value = template.templateName || (oldSchema ? template.name : undefined);
            else if (key === 'name') value = oldSchema ? template.givenName : template.name;
            else if (key === 'number') value = template.number !== undefined ? template.number : template.passport;
            else if (key === 'nationality') value = template.nationality === undefined ? 'KAZ' : template.nationality;
            else value = template[key];
            if (value !== undefined) normalized[key] = value;
        });
        return normalized;
    }

    function sanitizeImport(data) {
        if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
        var clean = {};
        var rateSources = ['nbkz', 'auto', 'fstravel', 'kompastour', 'kazunion', 'joinup', 'anex', 'selfie'];
        for (var key in IMPORT_RULES) {
            if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
            var value = data[key];
            var rule = IMPORT_RULES[key];
            if (rule === 'string' && typeof value === 'string' && value.length <= 500) clean[key] = value;
            else if (rule === 'boolean' && typeof value === 'boolean') clean[key] = value;
            else if (rule === 'language' && (value === 'ru' || value === 'en')) clean[key] = value;
            else if (rule === 'rateSource' && rateSources.includes(value)) clean[key] = value;
            else if (rule === 'domains' && Array.isArray(value) && value.length <= 100 && value.every(function(v) {
                return v && /^\*:\/\/(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*\/\*$/.test(v.pattern) && ['fstravel', 'kompastour', 'kazunion', 'joinup', 'anex', 'selfie', 'pegast', 'sanat', 'abk'].includes(v.siteId);
            })) {
                clean[key] = value.map(function(v) { return { pattern: v.pattern, siteId: v.siteId }; });
            } else if (rule === 'templates' && Array.isArray(value) && value.length <= 200 && value.every(function(v) {
                if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
                var template = normalizeTemplate(v);
                return typeof template.id === 'string' && template.id.trim().length > 0 &&
                    typeof template.templateName === 'string' && template.templateName.trim().length > 0 &&
                    Object.keys(template).every(function(field) {
                        return typeof template[field] === 'string' && template[field].length <= 500;
                    });
            })) {
                clean[key] = value.map(normalizeTemplate);
            } else return null;
        }
        return clean;
    }

    function calculateAgeValue(dateStr, now, parser) {
        var birthDate = parser.parseDate(dateStr);
        if (!birthDate || birthDate > now) return null;
        var years = now.getFullYear() - birthDate.getFullYear();
        var months = now.getMonth() - birthDate.getMonth();
        var days = now.getDate() - birthDate.getDate();
        if (days < 0) { months--; days += new Date(now.getFullYear(), now.getMonth(), 0).getDate(); }
        if (months < 0) { years--; months += 12; }
        return { years: years, months: months, days: days };
    }

    function populateTemplateFields(parsed, targetDocument) {
        Object.keys(TEMPLATE_INPUTS).forEach(function(field) {
            targetDocument.getElementById(TEMPLATE_INPUTS[field]).value = parsed[field] || '';
        });
    }

    if (typeof self !== 'undefined') self.PassportPopupUtils = {
        normalizeTemplate: normalizeTemplate,
        sanitizeImport: sanitizeImport,
        calculateAge: calculateAgeValue,
        populateTemplateFields: populateTemplateFields
    };

    /* ==================== SEASONAL THEME ==================== */

    function applySeasonalTheme() {
        var month = new Date().getMonth();
        var themes = {
            winter: { c1: '#5b7a8c', c2: '#7a98aa', c3: '#a8c4d4', bg: '#f0f4f7' },
            spring: { c1: '#7a9a56', c2: '#9ab87a', c3: '#bcd49c', bg: '#f4f7f0' },
            summer: { c1: '#c66b3d', c2: '#d4884f', c3: '#e0a574', bg: '#faf5ec' },
            autumn: { c1: '#a0522d', c2: '#b8854f', c3: '#d4a06a', bg: '#f5ede0' }
        };
        var season;
        if (month <= 1 || month === 11) season = themes.winter;
        else if (month >= 2 && month <= 4) season = themes.spring;
        else if (month >= 5 && month <= 7) season = themes.summer;
        else season = themes.autumn;

        var root = document.documentElement;
        root.style.setProperty('--season-1', season.c1);
        root.style.setProperty('--season-2', season.c2);
        root.style.setProperty('--season-3', season.c3);
        if (!window.matchMedia('(prefers-color-scheme: dark)').matches) {
            root.style.setProperty('--season-bg', season.bg);
        }
    }

    /* ==================== TAB NAVIGATION ==================== */

    function initTabs() {
        document.querySelectorAll('.tab').forEach(function(tab) {
            tab.addEventListener('click', function() {
                switchTab(this.getAttribute('data-tab'));
            });
        });
    }

    function switchTab(tabId) {
        document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
        document.querySelector('.tab[data-tab="' + tabId + '"]').classList.add('active');
        document.getElementById(tabId).classList.add('active');
        if (tabId === 'settings') loadDomains();
        if (tabId === 'templates') loadTemplates();
        if (tabId === 'price') loadCurrencyRates();
        if (tabId === 'history') loadHistory();
    }

    /* ==================== SETTINGS ==================== */

    function loadSettings() {
        chrome.storage.local.get(['defaultEmail', 'defaultPhone', 'autoFill', 'language', 'rateSource'], function(res) {
            if (res.defaultEmail) document.getElementById('email').value = res.defaultEmail;
            if (res.defaultPhone) document.getElementById('phone').value = res.defaultPhone;
            document.getElementById('autoFill').checked = res.autoFill || false;
            var lang = res.language === 'en' ? 'en' : 'ru';
            setLang(lang);
            document.getElementById('langRu').classList.toggle('active', lang === 'ru');
            document.getElementById('langEn').classList.toggle('active', lang === 'en');
            renderRateViews();
        });
        document.getElementById('version').textContent = chrome.runtime.getManifest().version;
        loadUpdateStatus();
    }

    function saveSettings() {
        var email = document.getElementById('email').value.trim();
        var phone = document.getElementById('phone').value.trim();
        var autoFill = document.getElementById('autoFill').checked;
        var hasError = false;

        var emailInput = document.getElementById('email');
        var emailError = document.getElementById('email-error');

        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            emailInput.classList.add('error');
            emailError.textContent = t('invalid_format');
            emailError.classList.add('show');
            hasError = true;
        } else {
            emailInput.classList.remove('error');
            emailError.classList.remove('show');
        }

        var phoneInput = document.getElementById('phone');
        var phoneError = document.getElementById('phone-error');
        var cleanPhone = phone.replace(/[\s\-\(\)]/g, '');

        if (phone && !/^\d{10,12}$/.test(cleanPhone)) {
            phoneInput.classList.add('error');
            phoneError.textContent = t('phone_hint');
            phoneError.classList.add('show');
            hasError = true;
        } else {
            phoneInput.classList.remove('error');
            phoneError.classList.remove('show');
        }

        if (hasError) return;

        var rateSource = document.getElementById('rateSourceSelect') ? document.getElementById('rateSourceSelect').value : 'auto';

        chrome.storage.local.set({
            defaultEmail: email,
            defaultPhone: cleanPhone,
            autoFill: autoFill,
            rateSource: rateSource
        }, function() {
            showMsg(t('saved'), 'success');
        });
    }

    function showMsg(text, type) {
        var msg = document.getElementById('msg');
        msg.textContent = text;
        msg.className = 'msg ' + (type || 'info');
        setTimeout(function() { msg.className = 'msg'; }, 2000);
    }

    /* ==================== UPDATE STATUS ==================== */

    function loadUpdateStatus() {
        chrome.runtime.sendMessage({ action: 'getUpdateStatus' }, function(status) {
            if (status) displayUpdateStatus(status);
        });
    }

    function displayUpdateStatus(status) {
        var statusEl = document.getElementById('updateStatus');
        if (!statusEl || !status) return;

        if (status.error) {
            statusEl.className = 'update-status error';
            statusEl.innerHTML = escapeHtml(status.error);
        } else if (status.hasUpdate) {
            statusEl.className = 'update-status available';
            statusEl.innerHTML = t('update_available') + ' <a href="https://github.com/mansur54321/passport-autofill/releases/latest" target="_blank">' + t('download') + ' v' + escapeHtml(status.latestVersion) + '</a>';
        } else if (status.latestVersion) {
            statusEl.className = 'update-status uptodate';
            statusEl.innerHTML = t('up_to_date') + ' (v' + escapeHtml(status.latestVersion) + ')';
        }
    }

    function checkForUpdate() {
        var btn = document.getElementById('checkUpdateBtn');
        var statusEl = document.getElementById('updateStatus');
        var originalText = btn.textContent;

        btn.textContent = t('checking');
        btn.disabled = true;
        statusEl.className = 'update-status checking';
        statusEl.innerHTML = t('checking');

        chrome.runtime.sendMessage({ action: 'checkUpdate' }, function(response) {
            btn.textContent = originalText;
            btn.disabled = false;
            if (response) displayUpdateStatus(response);
        });
    }

    /* ==================== DOMAINS ==================== */

    function loadDomains() {
        chrome.runtime.sendMessage({ action: 'getDomains' }, function(domains) {
            if (!domains) return;
            renderDomains(domains);
        });
    }

    function renderDomains(domains) {
        var listEl = document.getElementById('domainList');
        if (!listEl) return;

        var defaults = [
            'https://*.fstravel.asia/*', 'https://*.fstravel.com/*',
            'https://*.fstravel.kz/*', 'https://*.fstravel.by/*',
            'https://*.kompastour.kz/*', 'https://*.kompastour.com/*',
            'https://*.kazunion.com/*',
            'https://*.joinup.kz/*', 'https://*.anextour.kz/*',
            'https://*.selfietravel.kz/*', 'https://*.pegast.asia/*',
            'https://*.sanat.kz/*', 'https://*.abktourism.kz/*'
        ];

        var html = '';
        domains.forEach(function(d) {
            var isDefault = defaults.includes(d.pattern);
            html += '<div class="domain-item ' + (isDefault ? 'default' : '') + '">';
            html += '<span class="domain-pattern">' + escapeHtml(d.pattern) + '</span>';
            html += '<span class="domain-site">' + escapeHtml(d.siteId) + '</span>';
            html += '<button class="domain-remove" data-pattern="' + escapeHtml(d.pattern) + '">&times;</button>';
            html += '</div>';
        });

        listEl.innerHTML = html;

        listEl.querySelectorAll('.domain-remove').forEach(function(btn) {
            btn.addEventListener('click', function() {
                var pattern = this.getAttribute('data-pattern');
                chrome.runtime.sendMessage({ action: 'removeDomain', pattern: pattern }, function(res) {
                    if (res && res.success) renderDomains(res.domains);
                });
            });
        });
    }

    function addDomain() {
        var pattern = document.getElementById('newDomainPattern').value.trim();
        var siteId = document.getElementById('newDomainSite').value;

        chrome.runtime.sendMessage({ action: 'validateDomain', pattern: pattern }, function(validation) {
            if (!validation || !validation.valid) {
                showMsg((validation && validation.error) || t('invalid_pattern'), 'error');
                return;
            }
            saveDomain(validation.pattern, siteId);
        });
    }

    function saveDomain(pattern, siteId) {
        chrome.runtime.sendMessage({ action: 'addDomain', domain: { pattern: pattern, siteId: siteId } }, function(res) {
            if (res && res.success) {
                document.getElementById('newDomainPattern').value = '';
                renderDomains(res.domains);
                showMsg(t('domain_added'), 'success');
            } else if (res && res.code === 'permission_required') {
                chrome.permissions.request({ origins: [res.origin] }, function(granted) {
                    if (granted) saveDomain(pattern, siteId);
                    else showMsg(t('permission_required'), 'error');
                });
            } else if (res) {
                showMsg(res.error || t('already_exists'), 'error');
            }
        });
    }

    /* ==================== TEMPLATES ==================== */

    function loadTemplates() {
        chrome.runtime.sendMessage({ action: 'getTemplates' }, function(templates) {
            renderTemplates(templates || []);
        });
    }

    function renderTemplates(templates) {
        var listEl = document.getElementById('templateList');
        if (!listEl) return;

        if (!templates.length) {
            listEl.innerHTML = '<div style="text-align:center;padding:20px;color:var(--season-text-muted);font-size:11px;">' + escapeHtml(t('no_templates')) + '</div>';
            return;
        }

        var html = '';
        templates = templates.map(normalizeTemplate);
        templates.forEach(function(tpl) {
            html += '<div class="template-item" data-id="' + escapeHtml(tpl.id) + '">';
            html += '<div class="template-item-name">' + escapeHtml(tpl.templateName || '') + '</div>';
            html += '<div class="template-item-info">' + escapeHtml(tpl.surname || '') + ' ' + escapeHtml(tpl.name || '') + ' | ' + escapeHtml(tpl.number || '') + ' | IIN: ' + escapeHtml(tpl.iin || '') + '</div>';
            html += '<div class="template-item-actions">';
            html += '<button class="secondary tpl-use-btn" data-id="' + escapeHtml(tpl.id) + '">' + escapeHtml(t('use')) + '</button>';
            html += '<button class="danger tpl-del-btn" data-id="' + escapeHtml(tpl.id) + '">' + escapeHtml(t('delete')) + '</button>';
            html += '</div>';
            html += '</div>';
        });

        listEl.innerHTML = html;

        listEl.querySelectorAll('.tpl-use-btn').forEach(function(btn) {
            btn.addEventListener('click', function(e) {
                e.stopPropagation();
                var id = this.getAttribute('data-id');
                var tpl = templates.find(function(t) { return t.id === id; });
                if (tpl) useTemplate(tpl);
            });
        });

        listEl.querySelectorAll('.tpl-del-btn').forEach(function(btn) {
            btn.addEventListener('click', function(e) {
                e.stopPropagation();
                var id = this.getAttribute('data-id');
                chrome.runtime.sendMessage({ action: 'deleteTemplate', id: id }, function(res) {
                    if (res && res.success) renderTemplates(res.templates);
                });
            });
        });
    }

    function saveTemplate() {
        var name = document.getElementById('tplName').value.trim();
        if (!name) { showMsg(t('template_name_required'), 'error'); return; }

        if (document.getElementById('saveTemplateBtn').disabled) return;
        var template = { id: 'tpl_' + Date.now(), templateName: name };
        Object.keys(TEMPLATE_INPUTS).forEach(function(field) {
            template[field] = document.getElementById(TEMPLATE_INPUTS[field]).value.trim();
        });
        template.nationality = template.nationality.toUpperCase();
        var validation = PassportParser.validatePassportData(template);
        if (!validation.isValid) {
            showMsg(validation.warnings.join('; '), 'error');
            return;
        }

        chrome.runtime.sendMessage({ action: 'saveTemplate', template: template }, function(res) {
            if (res && res.success) {
                clearTemplateForm();
                renderTemplates(res.templates);
                if (validation.warnings.length) showMsg(t('template_saved') + ': ' + validation.warnings.join('; '), 'info');
                else showToast(t('template_saved'));
            } else {
                showMsg((res && res.error) || (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'Save failed', 'error');
            }
        });
    }

    function clearTemplateForm() {
        templateUploadId++;
        document.getElementById('tplName').value = '';
        populateTemplateFields({}, document);
    }

    function useTemplate(template) {
        chrome.tabs.query({ active: true, currentWindow: true }, function(tabs) {
            if (!tabs[0]) { showMsg(t('no_form'), 'error'); return; }
            chrome.tabs.sendMessage(tabs[0].id, {
                action: 'fillTemplate',
                template: normalizeTemplate(template)
            }, function(response) {
                if (response && response.pendingPreview) {
                    showMsg('Подтвердите данные в окне на странице', 'info');
                } else if (response && response.success) {
                    showToast(t('template_sent'));
                } else {
                    showMsg((response && response.error) || (chrome.runtime.lastError && chrome.runtime.lastError.message) || t('no_form'), 'error');
                }
            });
        });
    }

    /* ==================== PDF IN TEMPLATES ==================== */

    function initPdfDrop() {
        var dropZone = document.getElementById('tplPdfDrop');
        var fileInput = document.getElementById('tplPdfInput');
        if (!dropZone || !fileInput) return;

        dropZone.addEventListener('click', function() { fileInput.click(); });

        dropZone.addEventListener('dragover', function(e) {
            e.preventDefault();
            dropZone.classList.add('dragover');
        });
        dropZone.addEventListener('dragleave', function() { dropZone.classList.remove('dragover'); });
        dropZone.addEventListener('drop', function(e) {
            e.preventDefault();
            dropZone.classList.remove('dragover');
            var file = e.dataTransfer.files[0];
            if (file && (file.type === 'application/pdf' || file.type.startsWith('image/'))) parsePdfToTemplate(file);
        });

        fileInput.addEventListener('change', function(e) {
            var file = e.target.files[0];
            if (file && (file.type === 'application/pdf' || file.type.startsWith('image/'))) parsePdfToTemplate(file);
            e.target.value = '';
        });
    }

    async function parsePdfToTemplate(file) {
        var uploadId = ++templateUploadId;
        populateTemplateFields({}, document);
        if (file.size > 25 * 1024 * 1024) {
            document.getElementById('saveTemplateBtn').disabled = false;
            showMsg('File is too large (25 MB max)', 'error');
            return;
        }
        document.getElementById('saveTemplateBtn').disabled = true;
        try {
            showMsg('Распознавание документа…', 'info');
            var result = await DocumentReader.read(file, { pdfjs: window.pdfjsLib || self.pdfjsLib || globalThis.pdfjsLib });
            if (uploadId !== templateUploadId) return;
            if (result.records.length !== 1) {
                showMsg(result.records.length > 1 ? 'Multiple documents: choose one document file for a template' : 'No document data found', 'error');
                return;
            }
            var parsed = result.records[0];
            populateTemplateFields(parsed, document);

            chrome.storage.local.get(['defaultEmail', 'defaultPhone'], function(res) {
                if (uploadId !== templateUploadId) return;
                if (res.defaultEmail) document.getElementById('tplEmail').value = res.defaultEmail;
                if (res.defaultPhone) document.getElementById('tplPhone').value = res.defaultPhone;
            });

            var validation = PassportParser.validatePassportData(parsed);
            var warnings = Array.from(new Set((parsed.errors || []).concat(parsed.warnings || [], validation.warnings)));
            if (result.skippedPages) warnings.push('Unrecognized pages: ' + result.skippedPages);
            showMsg(warnings.length ? warnings.join('; ') : 'Проверьте данные перед сохранением', warnings.length ? 'error' : 'info');
        } catch (err) {
            if (uploadId !== templateUploadId) return;
            console.error('[PassportAutoFill] Template PDF parse error:', err);
            showMsg('PDF parse error: ' + (err.message || ''), 'error');
        } finally {
            if (uploadId === templateUploadId) document.getElementById('saveTemplateBtn').disabled = false;
        }
    }

    /* ==================== TOOLS ==================== */

    function validateIIN() {
        var input = document.getElementById('iinInput');
        var result = document.getElementById('iinResult');
        var iin = input.value.trim();

        if (!iin || iin.length !== 12 || !/^\d{12}$/.test(iin)) {
            input.classList.remove('success', 'warning');
            input.classList.add('error');
            result.className = 'tool-result show error';
            result.innerHTML = '<div class="tool-result-title">' + t('invalid_format') + '</div>' + t('iin_12');
            return;
        }

        var validation = PassportParser.validateIINFull(iin);

        if (!validation.valid) {
            input.classList.remove('success', 'warning');
            input.classList.add('error');
            result.className = 'tool-result show error';
            result.innerHTML = '<div class="tool-result-title">' + t('invalid_iin') + '</div>' + escapeHtml(validation.error);
            return;
        }

        var info = validation.info;
        var genderText = info.gender === '1' ? t('male') : t('female');

        input.classList.remove('error', 'warning');
        input.classList.add('success');
        result.className = 'tool-result show success';
        result.innerHTML = '<div class="tool-result-title">' + t('valid_iin') + '</div>' +
            '<div class="tool-result-data">' +
            '<dt>' + t('birth_date_short') + '</dt><dd>' + escapeHtml(info.birthDate) + '</dd>' +
            '<dt>' + t('gender') + '</dt><dd>' + escapeHtml(genderText) + '</dd>' +
            '</div>';
        appendCopyButton(result, info.birthDate);
    }

    function checkPassport() {
        var input = document.getElementById('passportExpiry');
        var result = document.getElementById('passportResult');
        var country = document.getElementById('passportCountry').value;
        var dateStr = input.value.trim();

        if (!PassportParser.parseDate(dateStr)) {
            input.classList.add('error');
            result.className = 'tool-result show error';
            result.innerHTML = '<div class="tool-result-title">' + t('invalid_format') + '</div>DD.MM.YYYY';
            return;
        }

        var validation = PassportParser.validatePassportExpiry(dateStr, country);

        if (!validation.valid) {
            var isExpired = validation.monthsValid !== undefined && validation.monthsValid < 0;
            input.classList.remove('success', 'warning');
            input.classList.add(isExpired ? 'error' : 'warning');
            result.className = 'tool-result show ' + (isExpired ? 'error' : 'warning');
            result.innerHTML = '<div class="tool-result-title">' + (isExpired ? t('passport_expired') : t('passport_expires_warning')) + '</div>' + escapeHtml(validation.message);
        } else {
            input.classList.remove('error', 'warning');
            input.classList.add('success');
            result.className = 'tool-result show success';
            result.innerHTML = '<div class="tool-result-title">' + t('valid_passport') + '</div>' + escapeHtml(validation.message);
        }
    }

    function calculateAge() {
        var input = document.getElementById('birthDateInput');
        var result = document.getElementById('ageResult');
        var dateStr = input.value.trim();

        var now = new Date();
        var age = calculateAgeValue(dateStr, now, PassportParser);
        if (!age) {
            input.classList.add('error');
            result.className = 'tool-result show error';
            result.innerHTML = '<div class="tool-result-title">' + t('invalid_format') + '</div>';
            return;
        }
        var years = age.years;
        var months = age.months;
        var days = age.days;

        var category = years >= 18 ? t('adult') : (years >= 2 ? t('child') : t('infant'));
        var categoryClass = years >= 18 ? 'success' : (years >= 2 ? 'warning' : 'info');

        input.classList.remove('error', 'warning');
        input.classList.add('success');
        result.className = 'tool-result show ' + categoryClass;
        result.innerHTML = '<div class="tool-result-title">' + years + ' ' + t('months') + ', ' + months + '</div>' +
            '<div class="tool-result-data">' +
            '<dt>' + t('age_calc') + '</dt><dd>' + years + 'y ' + months + 'm ' + days + 'd</dd>' +
            '<dt>Category</dt><dd>' + category + '</dd>' +
            '</div>';
    }

    function transliterate() {
        var input = document.getElementById('cyrillicInput');
        var result = document.getElementById('translitResult');
        var text = input.value.trim();

        if (!text) {
            input.classList.add('error');
            result.className = 'tool-result show error';
            result.innerHTML = '<div class="tool-result-title">' + t('invalid_format') + '</div>';
            return;
        }

        var map = {
            'а':'a','б':'b','в':'v','г':'g','д':'d','е':'e','ё':'e','ж':'zh','з':'z','и':'i','й':'y','к':'k','л':'l','м':'m',
            'н':'n','о':'o','п':'p','р':'r','с':'s','т':'t','у':'u','ф':'f','х':'kh','ц':'ts','ч':'ch','ш':'sh','щ':'shch',
            'ъ':'','ы':'y','ь':'','э':'e','ю':'yu','я':'ya'
        };

        var trans = '';
        for (var i = 0; i < text.length; i++) {
            var c = text[i].toLowerCase();
            var tr = map[c];
            if (tr !== undefined) {
                trans += text[i] === text[i].toUpperCase() ? tr.toUpperCase() : tr;
            } else {
                trans += text[i];
            }
        }

        var upper = trans.toUpperCase();
        input.classList.remove('error', 'warning');
        input.classList.add('success');
        result.className = 'tool-result show success';
        result.innerHTML = '<div class="tool-result-title">' + t('result') + '</div>' +
            '<div style="font-size:13px;font-weight:600;margin:6px 0;">' + escapeHtml(upper) + '</div>';
        appendCopyButton(result, upper);
    }

    function copyDefaultEmail() {
        chrome.storage.local.get(['defaultEmail'], function(res) {
            if (res.defaultEmail) {
                navigator.clipboard.writeText(res.defaultEmail);
                showMsg(t('email_copied'), 'success');
            } else {
                showMsg(t('no_email'), 'error');
            }
        });
    }

    function copyDefaultPhone() {
        chrome.storage.local.get(['defaultPhone'], function(res) {
            if (res.defaultPhone) {
                navigator.clipboard.writeText(res.defaultPhone);
                showMsg(t('phone_copied'), 'success');
            } else {
                showMsg(t('no_phone'), 'error');
            }
        });
    }

    /* ==================== CURRENCY RATES ==================== */

    var currencyRates = {};
    var rateRequestId = 0;
    var rateError = '';
    var activeOperatorSource = '';
    var activeRateTabId = null;

    function selectedRateSource() {
        return activeOperatorSource || document.getElementById('rateSourceSelect').value || '';
    }

    function scopedRates(rates) {
        return rates && (selectedRateSource() === 'auto' || rates.source === selectedRateSource()) ? rates : {};
    }

    function resolveActiveRateSource(callback) {
        chrome.tabs.query({ active: true, currentWindow: true }, function(tabs) {
            var previousOperator = activeOperatorSource;
            activeRateTabId = tabs && tabs[0] ? tabs[0].id : null;
            activeOperatorSource = tabs && tabs[0] ? Utils.operatorSourceForUrl(tabs[0].url || '') || '' : '';
            var select = document.getElementById('rateSourceSelect');
            select.disabled = !!activeOperatorSource;
            if (activeOperatorSource) select.value = activeOperatorSource;
            else if (previousOperator) select.value = '';
            currencyRates = scopedRates(currencyRates);
            callback();
        });
    }

    function usableRate(code) {
        var rate = currencyRates[code];
        return Utils.isUsableRates(currencyRates, selectedRateSource()) && Number.isFinite(rate) && rate > 0 ? rate : null;
    }

    function rateDescription() {
        var description = 'Источник: ' + (currencyRates.source || 'неизвестен') +
            ' · Дата курса: ' + (currencyRates.date || 'не указана поставщиком');
        if (Number.isFinite(currencyRates.fetchedAt)) description += ' · Получено: ' + new Date(currencyRates.fetchedAt).toLocaleString();
        if (currencyRates.sourceUrl) description += ' · ' + currencyRates.sourceUrl;
        if (!Utils.isUsableRates(currencyRates, selectedRateSource())) description += ' · Курс не подтверждён, устарел или не соответствует выбранному источнику. Конвертация недоступна.';
        return description;
    }

    function renderRateViews() {
        displayCurrencyRates();
        updateQuickConvert();
        var result = document.getElementById('priceResult');
        if (result && result.className.includes('show')) calculatePrice();
    }

    function loadCurrencyRates() {
        if (document.getElementById('refreshRatesBtn').disabled) return;
        var requestId = ++rateRequestId;
        resolveActiveRateSource(function() {
            if (requestId !== rateRequestId) return;
            chrome.runtime.sendMessage({ action: 'getCurrencyRates', source: selectedRateSource() }, function(rates) {
                if (requestId !== rateRequestId) return;
                currencyRates = scopedRates(rates);
                rateError = (chrome.runtime.lastError && chrome.runtime.lastError.message) || currencyRates.error || '';
                renderRateViews();
            });
        });
    }

    function displayCurrencyRates() {
        var container = document.getElementById('currencyRates');
        if (!container) return;

        var html = '';
        ['USD', 'EUR', 'RUB'].forEach(function(code) {
            var rate = currencyRates[code];
            if (!Number.isFinite(rate) || rate <= 0) return;
            html += '<div class="currency-item">';
            html += '<div class="currency-item-code">1 ' + code + '</div>';
            html += '<div class="currency-item-rate">' + rate.toFixed(2) + ' KZT</div>';
            html += '</div>';
        });
        container.innerHTML = html || '<div>' + escapeHtml(t('rates_not_loaded')) + '</div>';
        var status = document.getElementById('rateStatus');
        status.textContent = (rateError || currencyRates.error ? (rateError || currencyRates.error) + ' · ' : '') + rateDescription();
        status.className = 'currency-date' + (rateError || !Utils.isUsableRates(currencyRates, selectedRateSource()) ? ' error' : '');
    }

    function updateQuickConvert() {
        ['USD', 'EUR', 'RUB'].forEach(function(code) {
            var input = document.getElementById('quick' + code);
            if (!input) return;
            input.oninput = function() {
                var amount = Utils.parseDecimal(this.value);
                var rate = usableRate(code);
                document.getElementById('quick' + code + 'Result').textContent =
                    !rate ? t('rate_not_available') : amount === null || amount < 0 || !Number.isFinite(amount * rate) ? '—' : '= ' + numberFormat(amount * rate) + ' KZT';
            };
            input.oninput();
        });
    }

    function numberFormat(num) {
        num = parseFloat(num) || 0;
        return num.toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    }

    function calculatePrice() {
        var price = Utils.parseDecimal(document.getElementById('priceInput').value);
        var currency = document.getElementById('currencyFrom').value;
        var result = document.getElementById('priceResult');

        if (price === null || price <= 0) {
            result.className = 'tool-result show error';
            result.innerHTML = '<div class="tool-result-title">Error</div>' + t('enter_price_err');
            return;
        }

        var rate = usableRate(currency);
        if (!rate) {
            result.className = 'tool-result show error';
            result.innerHTML = '<div class="tool-result-title">Error</div>' + escapeHtml(t('rate_not_available')) + '<div>' + escapeHtml(rateDescription()) + '</div>';
            return;
        }

        var kzt = Math.round(price * rate);
        if (!Number.isFinite(kzt)) {
            result.className = 'tool-result show error';
            result.textContent = t('enter_price_err');
            return;
        }
        result.className = 'tool-result show success';
        result.innerHTML = '<div class="tool-result-title">' + t('result') + '</div>' +
            '<div class="tool-result-data">' +
            '<dt>' + price + ' ' + currency + '</dt><dd>' + numberFormat(kzt) + ' KZT</dd>' +
            '<dt>Rate</dt><dd>1 ' + currency + ' = ' + rate + ' KZT</dd>' +
            '</div><div class="currency-date">' + escapeHtml(rateDescription()) + '</div>';
        appendCopyButton(result, kzt);
    }

    function refreshRates() {
        var btn = document.getElementById('refreshRatesBtn');
        var source;
        var requestId = ++rateRequestId;
        btn.textContent = '...';
        btn.disabled = true;
        rateError = '';
        var toast = document.getElementById('toast');
        if (toast) { toast.textContent = ''; toast.classList.remove('show'); }
        renderRateViews();

        function complete(response) {
            if (requestId !== rateRequestId) return;
            clearTimeout(timeout);
            btn.textContent = t('refresh_rates');
            btn.disabled = false;
            if (response && response.rates) currencyRates = scopedRates(response.rates);
            var success = response && response.success && response.rates && Utils.isUsableRates(response.rates, source);
            rateError = success ? '' : (response && response.error) || (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'Курсы не получены. Откройте сайт оператора и проверьте вход.';
            if (!success) currencyRates = { ...currencyRates, stale: true, error: rateError };
            renderRateViews();
            if (success) showToast(t('rates_updated'));
            else showMsg(rateError, 'error');
        }
        var timeout = setTimeout(function() {
            if (requestId !== rateRequestId) return;
            complete({ success: false, error: 'Время ожидания курса истекло' });
            rateRequestId++;
        }, 20000);
        resolveActiveRateSource(function() {
            if (requestId !== rateRequestId) return;
            source = selectedRateSource();
            renderRateViews();
            if (!source) { complete({ success: false, error: 'Откройте сайт оператора или выберите источник вручную' }); return; }
            chrome.storage.local.set({ rateSource: source }, function() {
                if (requestId !== rateRequestId) return;
                if (chrome.runtime.lastError) { complete({ success: false, error: chrome.runtime.lastError.message }); return; }
                if (!activeOperatorSource && source !== 'auto') {
                    chrome.runtime.sendMessage({ action: 'fetchCurrencyRates', source: source }, complete);
                    return;
                }
                if (activeRateTabId === null) { complete({ success: false, error: 'Откройте страницу оператора' }); return; }
                chrome.tabs.sendMessage(activeRateTabId, { action: 'extractCurrencyRates' }, function(response) {
                    if (requestId !== rateRequestId) return;
                    var pageSuccess = response && response.success && Utils.isUsableRates(response.rates, source);
                    if (!pageSuccess && activeOperatorSource) chrome.runtime.sendMessage({ action: 'fetchCurrencyRates', source: source }, complete);
                    else complete(response);
                });
            });
        });
    }

    /* ==================== EXPORT / IMPORT ==================== */

    function exportSettings() {
        chrome.runtime.sendMessage({ action: 'exportSettings' }, function(resp) {
            if (!resp || !resp.data) { showMsg(t('export_failed'), 'error'); return; }
            var blob = new Blob([JSON.stringify(resp, null, 2)], { type: 'application/json' });
            var a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'passport-autofill-settings-' + new Date().toISOString().slice(0, 10) + '.json';
            a.click();
            URL.revokeObjectURL(a.href);
        });
    }

    function importSettings() {
        finishImport(false); // the file chosen before is no longer on offer
        var input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json,application/json';
        input.style.display = 'none';
        input.addEventListener('change', handleImportFile, { once: true });
        document.body.appendChild(input);
        input.click();
    }

    function exportCSV() {
        chrome.runtime.sendMessage({ action: 'exportCSV' }, function(resp) {
            if (!resp || !resp.csv) { showMsg(t('export_failed'), 'error'); return; }
            var blob = new Blob([resp.csv], { type: 'text/csv;charset=utf-8' });
            var a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'passport-autofill-history-' + new Date().toISOString().slice(0, 10) + '.csv';
            a.click();
            URL.revokeObjectURL(a.href);
        });
    }

    function handleImportFile(e) {
        var input = e.target;
        var file = input.files[0];
        if (!file) return;
        if (file.size > 1024 * 1024) {
            showMsg(t('invalid_json'), 'error');
            if (input.parentNode) input.parentNode.removeChild(input);
            return;
        }
        var reader = new FileReader();
        reader.onload = function(ev) {
            try {
                var imported = JSON.parse(ev.target.result);
                var data = sanitizeImport(imported && imported.data ? imported.data : imported);
                if (!data) {
                    showMsg(t('invalid_json'), 'error');
                    return;
                }
                if (!Object.keys(data).length) {
                    showMsg(t('import_empty'), 'error');
                    return;
                }
                // Nothing is saved until the person has seen what the file changes.
                pendingImport = data;
                document.getElementById('importSummary').textContent = importSummary(data);
                document.getElementById('importConfirm').hidden = false;
            } catch (err) {
                showMsg(t('invalid_json'), 'error');
            } finally {
                if (input && input.parentNode) input.parentNode.removeChild(input);
            }
        };
        reader.onerror = function() {
            showMsg(t('import_failed'), 'error');
            if (input && input.parentNode) input.parentNode.removeChild(input);
        };
        reader.readAsText(file);
        input.value = '';
    }

    function importSummary(data) {
        var lines = [t('import_confirm')];
        if ('defaultEmail' in data) lines.push(t('email') + ': ' + data.defaultEmail);
        if ('defaultPhone' in data) lines.push(t('phone') + ': ' + data.defaultPhone);
        if ('autoFill' in data) lines.push(t('auto_fill') + ': ' + t(data.autoFill ? 'import_on' : 'import_off'));
        if ('language' in data) lines.push(t('language') + ': ' + data.language);
        if ('rateSource' in data) lines.push(t('rate_source') + ': ' + data.rateSource);
        if ('touristTemplates' in data) lines.push(t('templates') + ': ' + data.touristTemplates.length + ' — ' + t('import_replaces'));
        return lines.join('\n');
    }

    function finishImport(apply) {
        var data = pendingImport;
        pendingImport = null;
        document.getElementById('importConfirm').hidden = true;
        if (!apply || !data) return;
        chrome.storage.local.set(data, function() {
            if (chrome.runtime.lastError) {
                showMsg(chrome.runtime.lastError.message || t('import_failed'), 'error');
            } else {
                showMsg(t('settings_imported'), 'success');
                loadSettings();
                loadDomains();
                loadCredentials();
            }
        });
    }

    /* ==================== UTILITIES ==================== */

    function escapeHtml(text) {
        if (!text) return '';
        return String(text).replace(/[&<>"']/g, function(c) {
            return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;','\'':'&#39;'}[c];
        });
    }

    function appendCopyButton(parent, value) {
        var button = document.createElement('button');
        button.className = 'copy-btn';
        button.textContent = t('copy');
        button.addEventListener('click', function() { navigator.clipboard.writeText(String(value)); });
        parent.appendChild(button);
    }

    function showToast(text) {
        var toast = document.getElementById('toast');
        if (!toast) { showMsg(text, 'success'); return; }
        toast.textContent = text;
        toast.classList.add('show');
        setTimeout(function() { toast.classList.remove('show'); }, 2000);
    }

    /* ==================== LANG SWITCH ==================== */

    function initLangSwitch() {
        var ruBtn = document.getElementById('langRu');
        var enBtn = document.getElementById('langEn');
        if (!ruBtn || !enBtn) return;
        ruBtn.addEventListener('click', function() { setLang('ru'); });
        enBtn.addEventListener('click', function() { setLang('en'); });
    }

    /* ==================== QUICK COPY ICONS ==================== */

    function initQuickCopy() {
        var emailBtn = document.getElementById('quickCopyEmail');
        var phoneBtn = document.getElementById('quickCopyPhone');
        if (emailBtn) emailBtn.addEventListener('click', function() {
            chrome.storage.local.get(['defaultEmail'], function(res) {
                if (res.defaultEmail) {
                    navigator.clipboard.writeText(res.defaultEmail);
                    emailBtn.classList.add('copied');
                    setTimeout(function() { emailBtn.classList.remove('copied'); }, 1500);
                    showToast(t('email_copied'));
                } else {
                    showToast(t('no_email'));
                }
            });
        });
        if (phoneBtn) phoneBtn.addEventListener('click', function() {
            chrome.storage.local.get(['defaultPhone'], function(res) {
                if (res.defaultPhone) {
                    navigator.clipboard.writeText(res.defaultPhone);
                    phoneBtn.classList.add('copied');
                    setTimeout(function() { phoneBtn.classList.remove('copied'); }, 1500);
                    showToast(t('phone_copied'));
                } else {
                    showToast(t('no_phone'));
                }
            });
        });
    }

    /* ==================== ACCORDIONS ==================== */

    function initAccordions() {
        document.querySelectorAll('.accordion-header').forEach(function(header) {
            header.addEventListener('click', function() {
                var acc = this.parentElement;
                acc.classList.toggle('open');
            });
        });
    }

    /* ==================== TOOLS PDF ==================== */

    function initToolsPdf() {
        var dropZone = document.getElementById('toolsPdfDrop');
        var fileInput = document.getElementById('toolsPdfInput');
        if (!dropZone || !fileInput) return;

        dropZone.addEventListener('click', function() { fileInput.click(); });

        dropZone.addEventListener('dragover', function(e) {
            e.preventDefault();
            dropZone.classList.add('dragover');
        });
        dropZone.addEventListener('dragleave', function() { dropZone.classList.remove('dragover'); });
        dropZone.addEventListener('drop', function(e) {
            e.preventDefault();
            dropZone.classList.remove('dragover');
            var file = e.dataTransfer.files[0];
            if (file && (file.type === 'application/pdf' || file.type.startsWith('image/'))) parsePdfToTools(file);
        });

        fileInput.addEventListener('change', function(e) {
            var file = e.target.files[0];
            if (file && (file.type === 'application/pdf' || file.type.startsWith('image/'))) parsePdfToTools(file);
            e.target.value = '';
        });
    }

    async function parsePdfToTools(file) {
        var preview = document.getElementById('pdfPreview');
        if (!preview) return;
        var uploadId = ++toolsUploadId;
        preview.style.display = 'block';
        preview.className = 'tool-result show info';
        preview.innerHTML = '<div class="tool-result-title">Processing...</div>';

        try {
            if (file.size > 25 * 1024 * 1024) throw new Error('File is too large (25 MB max)');
            var result = await DocumentReader.read(file, { pdfjs: window.pdfjsLib || self.pdfjsLib || globalThis.pdfjsLib });
            if (uploadId !== toolsUploadId) return;
            preview.innerHTML = result.records.map(renderParsedDocument).join('');
            if (!result.records.length) preview.innerHTML = '<div>No document data found</div>';
            if (result.skippedPages) preview.innerHTML += '<div>Unrecognized pages: ' + escapeHtml(result.skippedPages) + '</div>';
            preview.className = 'tool-result show ' + (!result.records.length || result.skippedPages || result.records.some(function(record) { return !record.isValid || record.ocrUsed || record.requiresReview; }) ? 'warning' : 'success');
        } catch (err) {
            if (uploadId !== toolsUploadId) return;
            preview.className = 'tool-result show error';
            preview.innerHTML = '<div class="tool-result-title">Error</div>' + escapeHtml(err.message || '');
        }
    }

    function renderParsedDocument(parsed) {
        var iinValid = parsed.iin ? PassportParser.validateIIN(parsed.iin) : false;
        var html = '<section><div class="tool-result-title">Page ' + escapeHtml(parsed.sourcePage) + ': ' + escapeHtml(parsed.surname || '') + ' ' + escapeHtml(parsed.name || '') + '</div>';
        html += '<div class="tool-result-data">';
        html += '<dt>Passport</dt><dd>' + escapeHtml(parsed.number || '-') + '</dd>';
        html += '<dt>IIN</dt><dd>' + escapeHtml(parsed.iin || '-') + (parsed.iin ? (iinValid ? ' ✓' : ' ✗') : '') + '</dd>';
        html += '<dt>Birth</dt><dd>' + escapeHtml(parsed.birthDate || '-') + '</dd>';
        html += '<dt>Valid</dt><dd>' + escapeHtml(parsed.validDate || '-') + '</dd>';
        html += '<dt>Gender</dt><dd>' + (parsed.gender === '1' ? t('male') : parsed.gender === '0' ? t('female') : '-') + '</dd>';
        html += '<dt>Nationality</dt><dd>' + escapeHtml(parsed.nationality || '-') + '</dd>';
        html += '<dt>Issue Date</dt><dd>' + escapeHtml(parsed.issueDate || '-') + '</dd>';
        html += '</div>';
        var warnings = Array.from(new Set((parsed.errors || []).concat(parsed.warnings || [])));
        if (parsed.ocrUsed || parsed.requiresReview) warnings.unshift('Verify all extracted fields before use');
        if (warnings.length) html += '<div>' + escapeHtml(warnings.join('; ')) + '</div>';
        return html + '</section>';
    }

    /* ==================== OPERATOR CREDENTIALS (multi-account) ==================== */

    function loadCredentials() {
        chrome.storage.local.get(['operatorCreds', 'activeAccount'], function(res) {
            renderCredentials(res.operatorCreds || {}, res.activeAccount || {});
        });
    }

    function renderCredentials(creds, active) {
        var listEl = document.getElementById('credsList');
        if (!listEl) return;

        var names = { kompastour: 'Kompastour', kazunion: 'KazUnion', joinup: 'JoinUp', anex: 'AnexTour', selfie: 'SelfieTravel' };
        var needsSave = false;

        // Migrate old format
        Object.keys(creds).forEach(function(key) {
            if (!Array.isArray(creds[key])) {
                if (creds[key] && creds[key].login) {
                    creds[key] = [creds[key]];
                    needsSave = true;
                } else {
                    delete creds[key];
                    needsSave = true;
                }
            }
        });

        if (needsSave) {
            chrome.storage.local.set({ operatorCreds: creds });
        }

        var html = '';
        Object.keys(creds).forEach(function(key) {
            var accounts = creds[key];

            var activeIdx = active[key] || 0;

            html += '<div class="tool-panel" style="padding:10px;margin-bottom:6px;">';
            html += '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">';
            html += '<span style="font-weight:700;color:var(--s1);font-size:12px;">' + escapeHtml(names[key] || key) + '</span>';
            html += '<span style="font-size:9px;color:var(--text-muted);">' + accounts.length + ' account(s)</span>';
            html += '</div>';

            accounts.forEach(function(acc, idx) {
                var isActive = idx === activeIdx;
                html += '<div style="display:flex;align-items:center;gap:6px;padding:5px 8px;margin-bottom:3px;border-radius:4px;' +
                    (isActive ? 'background:color-mix(in srgb, var(--s1) 10%, transparent);' : '') + '">';
                html += '<div style="width:24px;height:24px;border-radius:50%;background:linear-gradient(135deg,var(--s1),var(--s2));' +
                    'color:white;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;">' +
                    escapeHtml(acc.login.charAt(0).toUpperCase()) + '</div>';
                html += '<div style="flex:1;font-size:11px;color:var(--text);">' + escapeHtml(acc.login) + '</div>';
                if (acc.label) html += '<div style="font-size:9px;color:var(--text-muted);">' + escapeHtml(acc.label) + '</div>';
                if (isActive) html += '<span style="font-size:8px;color:var(--success);font-weight:700;">ACTIVE</span>';
                html += '<button class="domain-remove" data-op="' + escapeHtml(key) + '" data-idx="' + idx + '" style="font-size:12px;background:none;border:none;color:var(--danger);cursor:pointer;padding:0 4px;width:auto;">&times;</button>';
                html += '</div>';
            });

            html += '</div>';
        });

        listEl.innerHTML = html;

        listEl.querySelectorAll('.domain-remove').forEach(function(btn) {
            btn.addEventListener('click', function() {
                var op = this.getAttribute('data-op');
                var idx = parseInt(this.getAttribute('data-idx'));
                chrome.storage.local.get(['operatorCreds', 'activeAccount'], function(res) {
                    var c = res.operatorCreds || {};
                    var act = res.activeAccount || {};
                    // Migrate if needed
                    if (!Array.isArray(c[op])) {
                        if (c[op] && c[op].login) c[op] = [c[op]];
                        else { delete c[op]; chrome.storage.local.set({ operatorCreds: c, activeAccount: act }, function() { renderCredentials(c, act); }); return; }
                    }
                    c[op].splice(idx, 1);
                    if (c[op].length === 0) delete c[op];
                    if (act[op] >= (c[op] ? c[op].length : 0)) act[op] = 0;
                    chrome.storage.local.set({ operatorCreds: c, activeAccount: act }, function() {
                        renderCredentials(c, act);
                        showToast('Deleted');
                    });
                });
            });
        });
    }

    function saveCredential() {
        var op = document.getElementById('credOperator').value;
        var login = document.getElementById('credLogin').value.trim();
        var password = document.getElementById('credPassword').value;
        var label = document.getElementById('credLabel') ? document.getElementById('credLabel').value.trim() : '';

        if (!login || !password) {
            showToast('Login and password required');
            return;
        }

        chrome.storage.local.get(['operatorCreds'], function(res) {
            var creds = res.operatorCreds || {};
            // Migrate old format
            if (creds[op] && !Array.isArray(creds[op])) {
                if (creds[op].login) {
                    creds[op] = [creds[op]];
                } else {
                    creds[op] = [];
                }
            }
            if (!creds[op]) creds[op] = [];

            var account = creds[op].find(function(item) { return item.login === login; });
            if (account) {
                account.password = password;
                if (label) account.label = label;
            } else {
                creds[op].push({ login: login, password: password, label: label });
            }
            // autoLoginAt: a corrected password may be tried at once.
            chrome.storage.local.set({ operatorCreds: creds, autoLoginAt: {} }, function() {
                if (chrome.runtime.lastError) {
                    showMsg(chrome.runtime.lastError.message, 'error');
                    return;
                }
                loadCredentials();
                document.getElementById('credLogin').value = '';
                document.getElementById('credPassword').value = '';
                if (document.getElementById('credLabel')) document.getElementById('credLabel').value = '';
                showToast(account ? 'Updated' : 'Added');
            });
        });
    }

    /* ==================== HISTORY ==================== */

    function loadHistory() {
        chrome.storage.local.get(['fillHistory'], function(res) {
            var history = res.fillHistory || [];
            renderHistory(history);
        });
    }

    function renderHistory(history) {
        var listEl = document.getElementById('historyList');
        if (!listEl) return;

        if (!history.length) {
            listEl.innerHTML = '<div style="text-align:center;padding:30px;color:var(--text-muted);font-size:12px;">' + escapeHtml(t('no_history')) + '</div>';
            return;
        }

        var html = '';
        history.forEach(function(h) {
            var date = new Date(h.timestamp);
            var dateStr = date.toLocaleDateString() + ' ' + date.toLocaleTimeString().substring(0, 5);
            var statusClass = h.success ? 'success' : (h.warnings && h.warnings.length ? 'warning' : 'error');
            var statusText = h.success ? 'OK' : (h.warnings && h.warnings.length ? '!' : 'ERR');

            html += '<div class="tool-panel" style="padding:10px;margin-bottom:6px;">';
            html += '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">';
            html += '<span style="font-weight:700;color:var(--s1);font-size:12px;">' + escapeHtml(h.site || '') + '</span>';
            html += '<span style="font-size:9px;color:var(--text-muted);font-family:JetBrains Mono,monospace;">' + escapeHtml(dateStr) + '</span>';
            html += '</div>';
            html += '<div style="font-size:11px;color:var(--text);font-weight:500;">' + escapeHtml(h.name || '') + '</div>';
            html += '<div style="font-size:10px;color:var(--text-muted);margin-top:2px;">' + escapeHtml(h.passport || '') + ' | IIN: ' + escapeHtml(h.iin || '') + '</div>';
            html += '<span style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:9px;font-weight:600;background:color-mix(in srgb, var(--' + statusClass + ') 15%, transparent);color:var(--' + statusClass + ');">' + statusText + '</span>';
            if (h.warnings && h.warnings.length) {
                html += '<div style="font-size:9px;color:var(--warning);margin-top:4px;">' + escapeHtml(h.warnings.join('; ')) + '</div>';
            }
            html += '</div>';
        });

        listEl.innerHTML = html;
    }

    function clearHistory() {
        chrome.storage.local.set({ fillHistory: [] }, function() {
            renderHistory([]);
            showToast(t('history_cleared'));
        });
    }

    /* ==================== INIT ==================== */

    function init() {
        chrome.runtime.sendMessage({ action: 'ensureActiveTab' });
        applySeasonalTheme();
        initTabs();
        initLangSwitch();
        initQuickCopy();
        initAccordions();
        initToolsPdf();
        loadSettings();
        loadDomains();
        loadCredentials();

        document.getElementById('saveBtn').addEventListener('click', saveSettings);
        document.getElementById('checkUpdateBtn').addEventListener('click', checkForUpdate);
        document.getElementById('addDomainBtn').addEventListener('click', addDomain);
        document.getElementById('saveTemplateBtn').addEventListener('click', saveTemplate);
        document.getElementById('exportBtn').addEventListener('click', exportSettings);
        document.getElementById('importBtn').addEventListener('click', importSettings);
        document.getElementById('importApplyBtn').addEventListener('click', function() { finishImport(true); });
        document.getElementById('importCancelBtn').addEventListener('click', function() { finishImport(false); });
        document.getElementById('exportCsvBtn').addEventListener('click', exportCSV);
        document.getElementById('clearHistoryBtn').addEventListener('click', clearHistory);
        document.getElementById('saveCredBtn').addEventListener('click', saveCredential);

        document.getElementById('validateIinBtn').addEventListener('click', validateIIN);
        document.getElementById('checkPassportBtn').addEventListener('click', checkPassport);
        document.getElementById('calcAgeBtn').addEventListener('click', calculateAge);
        document.getElementById('translitBtn').addEventListener('click', transliterate);

        document.getElementById('iinInput').addEventListener('input', function() {
            this.value = this.value.replace(/\D/g, '').slice(0, 12);
        });
        document.getElementById('iinInput').addEventListener('keypress', function(e) { if (e.key === 'Enter') validateIIN(); });
        document.getElementById('passportExpiry').addEventListener('keypress', function(e) { if (e.key === 'Enter') checkPassport(); });
        document.getElementById('birthDateInput').addEventListener('keypress', function(e) { if (e.key === 'Enter') calculateAge(); });
        document.getElementById('cyrillicInput').addEventListener('keypress', function(e) { if (e.key === 'Enter') transliterate(); });

        document.getElementById('calcPriceBtn').addEventListener('click', calculatePrice);
        document.getElementById('refreshRatesBtn').addEventListener('click', refreshRates);
        document.getElementById('rateSourceSelect').addEventListener('change', refreshRates);
        document.getElementById('priceInput').addEventListener('keypress', function(e) { if (e.key === 'Enter') calculatePrice(); });

        initPdfDrop();

        loadCurrencyRates();

        // Listen for rate updates from content.js
        chrome.storage.onChanged.addListener(function(changes, area) {
            if (area !== 'local') return;
            var source = selectedRateSource();
            if (changes.operatorRates) {
                currencyRates = (changes.operatorRates.newValue || {})[source] || {};
                rateError = currencyRates.error || '';
            } else if (changes.currencyRates && (!changes.currencyRates.newValue || changes.currencyRates.newValue.source === source || source === 'auto')) {
                currencyRates = changes.currencyRates.newValue || {};
                rateError = currencyRates.error || '';
            }
            if (changes.operatorRates || changes.currencyRates) renderRateViews();
        });
    }

    document.addEventListener('DOMContentLoaded', init);
})();

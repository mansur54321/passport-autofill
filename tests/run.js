const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src');

let passed = 0;
let failed = 0;

function assert(condition, message) {
    if (condition) { passed++; console.log('  PASS: ' + message); }
    else { failed++; console.error('  FAIL: ' + message); }
}

function assertEqual(actual, expected, message) {
    if (actual === expected) { passed++; console.log('  PASS: ' + message); }
    else { failed++; console.error('  FAIL: ' + message + ' (got: ' + JSON.stringify(actual) + ', expected: ' + JSON.stringify(expected) + ')'); }
}

// Load modules
const parserCode = fs.readFileSync(path.join(SRC, 'passport-parser.js'), 'utf8');
const PassportParser = new Function('self', parserCode + '\nreturn self.PassportParser || PassportParser;')(globalThis);

const i18nCode = fs.readFileSync(path.join(SRC, 'i18n.js'), 'utf8');
const I18N = new Function(i18nCode + '\nreturn I18N;')();

// Syntax check all JS files
console.log('\n=== Syntax Check ===');
['content.js', 'popup.js', 'background.js', 'offscreen.js', 'i18n.js', 'passport-parser.js', 'lib/document-reader.js', 'lib/utils.js', '../scripts/build.js'].forEach(function(file) {
    try {
        new Function(fs.readFileSync(path.join(SRC, file), 'utf8'));
        passed++;
        console.log('  PASS: ' + file + ' syntax valid');
    } catch(e) {
        failed++;
        console.error('  FAIL: ' + file + ' syntax error: ' + e.message);
    }
});

// manifest.json valid
console.log('\n=== Manifest ===');
try {
    const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));
    assert(!!manifest, 'manifest.json parses');
    assertEqual(manifest.manifest_version, 3, 'manifest_version is 3');
    assertEqual(manifest.version, '0.9.0', 'version is 0.9.0');
    assert(!!manifest.content_scripts, 'has content_scripts');
    assert(!!manifest.background, 'has background');
    assert(!!manifest.background.scripts, 'source manifest uses Firefox background.scripts');
    assert(!manifest.background.service_worker, 'source manifest has no Firefox-blocked service_worker');
    assert(!!manifest.action, 'has action');
    assert(!!manifest.permissions, 'has permissions');
    assert(manifest.content_security_policy.extension_pages.includes("'wasm-unsafe-eval'"), 'extension CSP allows local Tesseract WASM');
    assert(manifest.host_permissions.includes('https://*.fstravel.kz/*'), 'FUN&SUN Kazakhstan domain is permitted');
    assert(manifest.host_permissions.includes('https://*.fstravel.by/*'), 'FUN&SUN Belarus domain is permitted');
    assert(manifest.host_permissions.concat(manifest.optional_permissions, manifest.content_scripts[0].matches).every(function(pattern) { return pattern.startsWith('https://'); }),
        'only https addresses are requested: no http and no local files');
    assert(!manifest.content_scripts[0].js.some(function(file) { return /pdf|tesseract|document-reader/.test(file); }), 'operator pages get no pdf.js, Tesseract or document reader');
    assert(manifest.content_scripts[0].js.includes('i18n.js'), 'i18n.js in content scripts');
    assert(manifest.content_scripts[0].js.includes('passport-parser.js'), 'passport-parser.js in content scripts');
    assert(manifest.content_scripts[0].matches.includes('https://*.fstravel.kz/*'), 'FUN&SUN Kazakhstan receives content script');
    assert(manifest.content_scripts[0].all_frames === true, 'content script reaches operator form iframes');
} catch(e) {
    failed++;
    console.error('  FAIL: manifest.json error: ' + e.message);
}

// File existence
console.log('\n=== File Existence ===');
['content.js', 'popup.js', 'background.js', 'offscreen.html', 'offscreen.js', 'i18n.js', 'passport-parser.js', 'style.css', 'popup.html', '../scripts/build.js',
 'lib/pdf.min.js', 'lib/pdf.worker.min.js', 'lib/utils.js',
 'lib/document-reader.js', 'lib/tesseract/worker.min.js', 'lib/tesseract/tesseract-core.wasm.js', 'lib/tesseract/lang/eng.traineddata.gz', 'lib/tesseract/lang/rus.traineddata.gz',
 'icons/icon.png', 'icons/icon16.png', 'icons/icon48.png'].forEach(function(file) {
    assert(fs.existsSync(path.join(SRC, file)), file + ' exists');
});

// IIN validation
console.log('\n=== IIN Validation ===');
assertEqual(PassportParser.validateIIN('900115499990'), true, 'valid IIN 900115499990');
assertEqual(PassportParser.validateIIN('000000000000'), false, 'invalid IIN all zeros');
assertEqual(PassportParser.validateIIN('111111111111'), false, 'invalid IIN all ones');
assertEqual(PassportParser.validateIIN('123456789012'), false, 'invalid IIN random');
assertEqual(PassportParser.validateIIN(''), false, 'empty IIN');
assertEqual(PassportParser.validateIIN(null), false, 'null IIN');
assertEqual(PassportParser.validateIIN('9001154999'), false, 'short IIN (10 digits)');
assertEqual(PassportParser.validateIIN('9001154999901'), false, 'long IIN (13 digits)');

// IIN full validation
console.log('\n=== IIN Full Validation ===');
const fullResult = PassportParser.validateIINFull('900115499990');
assertEqual(fullResult.valid, true, 'IIN full valid');
assertEqual(fullResult.info.birthDate, '15.01.1990', 'IIN birth date');
assertEqual(fullResult.info.gender, '0', 'IIN gender (female)');

const fullResult2 = PassportParser.validateIINFull('850101500012');
if (fullResult2.valid) {
    assertEqual(fullResult2.info.gender, '1', 'IIN gender (male, century 5)');
}

// Passport expiry validation
console.log('\n=== Passport Expiry ===');
const expOk = PassportParser.validatePassportExpiry('19.06.2033', 'TR');
assertEqual(expOk.valid, true, 'passport valid for Turkey');
assert(expOk.monthsValid > 0, 'passport has positive months valid');

const expPast = PassportParser.validatePassportExpiry('01.01.2020', 'TR');
assertEqual(expPast.valid, false, 'expired passport invalid');

const oneYearFromNow = new Date();
oneYearFromNow.setFullYear(oneYearFromNow.getFullYear() + 1);
const expSoonDate = String(oneYearFromNow.getDate()).padStart(2, '0') + '.' +
    String(oneYearFromNow.getMonth() + 1).padStart(2, '0') + '.' + oneYearFromNow.getFullYear();
const expSoon = PassportParser.validatePassportExpiry(expSoonDate, 'TR');
assertEqual(expSoon.valid, true, 'passport valid 1 year for Turkey');

const expGeorgia = PassportParser.validatePassportExpiry('01.01.' + (new Date().getFullYear() + 1), 'GE');
assertEqual(expGeorgia.valid, true, 'passport valid for Georgia (no requirement)');

// MRZ parsing
console.log('\n=== MRZ Parsing ===');
const mrzText = 'P<KAZDUMMY<<SARAH<<<<<<<<<<<<<<<<<<<<<<<<<<\nN11223344KAZ9001158F3306193<<<<<<<<<<<<<<00';
const mrzData = PassportParser.parseMRZ(mrzText);
assertEqual(mrzData, null, 'invalid-length MRZ is rejected');

// Full passport text parsing
console.log('\n=== Passport Text Parsing ===');
const sampleText = `P
KAZ
N11223344
DUMMY
SARAH
КАЗАХСТАН
15.01.1990
20.06.2023
19.06.2033
MINISTRY OF INTERNAL AFFAIRS
F
900115499990
КАЗАХСТАН
DUMMY<<SARAH<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<
<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<`;

const parsed = PassportParser.parse(sampleText);
assertEqual(parsed.number, 'N11223344', 'parsed passport number');
assertEqual(parsed.surname, 'DUMMY', 'parsed surname');
assertEqual(parsed.name, 'SARAH', 'parsed name');
assertEqual(parsed.iin, '900115499990', 'parsed IIN');
assertEqual(parsed.birthDate, '15.01.1990', 'parsed birth date');
assertEqual(parsed.validDate, '19.06.2033', 'parsed valid date');
assertEqual(parsed.gender, '0', 'parsed gender (female)');
assertEqual(parsed.nationality, 'KAZ', 'parsed nationality');
assertEqual(parsed.isValid, true, 'parsed isValid');

// Country rules
console.log('\n=== Country Rules ===');
assert(PassportParser.COUNTRY_RULES['TR'].months === 6, 'Turkey requires 6 months');
assert(PassportParser.COUNTRY_RULES['GE'].months === 0, 'Georgia requires 0 months');
assert(PassportParser.COUNTRY_RULES['EG'].months === 6, 'Egypt requires 6 months');
assert(Object.keys(PassportParser.COUNTRY_RULES).length >= 20, 'at least 20 country rules');

// i18n
console.log('\n=== i18n ===');
assertEqual(typeof I18N, 'object', 'I18N exists');
assertEqual(typeof I18N.ru, 'object', 'I18N.ru exists');
assertEqual(typeof I18N.en, 'object', 'I18N.en exists');
assertEqual(I18N.ru.settings, 'Настройки', 'RU settings key');
assertEqual(I18N.en.settings, 'Settings', 'EN settings key');
assertEqual(I18N.ru.email, 'Эл. почта', 'RU email key');
assertEqual(I18N.en.email, 'Email', 'EN email key');

// Check all RU keys exist in EN
console.log('\n=== i18n Key Parity ===');
let missingKeys = [];
Object.keys(I18N.ru).forEach(function(key) {
    if (!I18N.en[key]) missingKeys.push(key);
});
assertEqual(missingKeys.length, 0, 'all RU keys exist in EN' + (missingKeys.length ? ' (missing: ' + missingKeys.join(', ') + ')' : ''));

// popup.html references
console.log('\n=== popup.html ===');
const popupHtml = fs.readFileSync(path.join(SRC, 'popup.html'), 'utf8');
assert(!/lib\/(?:pdf|tesseract|document-reader)/.test(popupHtml), 'popup.html does not load pdf.js or Tesseract when it opens');
assert(popupHtml.includes('i18n.js'), 'popup.html references i18n.js');
assert(popupHtml.includes('passport-parser.js'), 'popup.html references passport-parser.js');
assert(popupHtml.includes('popup.js'), 'popup.html references popup.js');
assert(!popupHtml.includes('onclick='), 'popup.html has no inline onclick (CSP safe)');
assert(!popupHtml.includes('id="importFile"'), 'popup.html does not rely on hidden import input');

// Check no old file paths
console.log('\n=== File Paths ===');
const allJs = ['content.js', 'popup.js', 'background.js'];
allJs.forEach(function(file) {
    const code = fs.readFileSync(path.join(SRC, file), 'utf8');
    // Should not reference old paths (without lib/ or icons/)
    const oldPdfRef = code.match(/['"]pdf\.min\.js['"]/);
    const oldWorkerRef = code.match(/['"]pdf\.worker\.min\.js['"]/);
    const oldIconRef = code.match(/['"]icon\.png['"]/);
    assert(!oldPdfRef, file + ' has no old pdf.min.js reference');
    assert(!oldWorkerRef, file + ' has no old pdf.worker.min.js reference');
    assert(!oldIconRef, file + ' has no old icon.png reference');
});

// Check no file.arrayBuffer() calls (Firefox incompatible)
console.log('\n=== Firefox Compatibility ===');
['content.js', 'popup.js'].forEach(function(file) {
    const code = fs.readFileSync(path.join(SRC, file), 'utf8');
    const hasArrayBuffer = code.includes('.arrayBuffer()') && !code.includes('readFileAsArrayBuffer');
    // Allow .arrayBuffer() only in helper function definitions
    const rawCalls = code.match(/file\.arrayBuffer\(\)/g) || [];
    assert(rawCalls.length === 0, file + ' has no direct file.arrayBuffer() calls');
    const blobUrls = code.match(/URL\.createObjectURL\(file/g) || [];
    assert(blobUrls.length === 0, file + ' has no URL.createObjectURL(file) calls');
    // Check getDocument calls have disableRange (Firefox ReadableStream fix)
    const getDocCalls = code.match(/getDocument\(\{[^}]*\}\)/g) || [];
    getDocCalls.forEach(function(call) {
        assert(call.includes('disableRange'), file + ' getDocument has disableRange: ' + call.substring(0, 60));
    });
});

const contentCode = fs.readFileSync(path.join(SRC, 'content.js'), 'utf8');
assert(!contentCode.includes('Array.from(new Uint8Array(reader.result))'), 'content.js does not copy PDF bytes into huge arrays');
assert(contentCode.includes('Array.isArray(response.records)'), 'content.js accepts page-separated background parse responses');
assert(!contentCode.includes('pdf.cleanup().then(() => pdf.destroy())'), 'content.js has no unconditional pdf.cleanup() call');
// Single/multi-file and Firefox OCR routing are exercised by test-workflow.js.
assert(!contentCode.includes('document.addEventListener(eventName'), 'content.js does not block page-wide drag and drop');

const popupCode = fs.readFileSync(path.join(SRC, 'popup.js'), 'utf8');
assert(!popupCode.includes("file && file.type === 'application/pdf' || file.type.startsWith('image/')"), 'popup.js file type checks are parenthesized');
assert(popupCode.includes('DocumentReader.read(file'), 'popup uses shared document extraction');
assert(popupCode.includes("input.addEventListener('change', handleImportFile, { once: true })"), 'popup.js creates a fresh import file input');
assert(popupCode.includes('chrome.storage.local.set(data'), 'popup.js imports settings directly into local storage');
assert(!popupCode.includes("action: 'importSettings', settings"), 'popup.js import does not depend on background round-trip');

const backgroundCode = fs.readFileSync(path.join(SRC, 'background.js'), 'utf8');
assert(backgroundCode.includes("message.action === 'parseDocument'"), 'background uses shared page-separated document extraction');

// Check tesseract.min.js exists locally
assert(fs.existsSync(path.join(SRC, 'lib/tesseract.min.js')), 'lib/tesseract.min.js exists');

// Documents are read inside the extension (offscreen document in Chrome, background page in Firefox), never in the page.
const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));
assert(!manifest.web_accessible_resources, 'no extension file is exposed to web pages');
assert(!manifest.background.scripts.some(function(file) { return /pdf|tesseract|document-reader/.test(file); }), 'Firefox background loads pdf.js and Tesseract only on demand');
const offscreenHtml = fs.readFileSync(path.join(SRC, 'offscreen.html'), 'utf8');
['lib/pdf.min.js', 'passport-parser.js', 'lib/tesseract.min.js', 'lib/document-reader.js', 'offscreen.js'].forEach(function(file) {
    assert(offscreenHtml.includes('src="' + file + '"'), 'offscreen document loads ' + file);
});
assert(!JSON.stringify(manifest).includes('cdn.jsdelivr.net'), 'manifest has no CDN host permissions');

console.log('\n=== Build Manifests ===');
try {
    require('child_process').execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.js')], { cwd: ROOT, stdio: 'pipe' });
    const chromeManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist/chrome/manifest.json'), 'utf8'));
    const firefoxManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist/firefox/manifest.json'), 'utf8'));
    assert(!!chromeManifest.background.service_worker, 'Chrome build uses background.service_worker');
    assert(!chromeManifest.background.scripts, 'Chrome build has no background.scripts');
    assert(!!firefoxManifest.background.scripts, 'Firefox build uses background.scripts');
    assert(!firefoxManifest.background.service_worker, 'Firefox build has no background.service_worker');
    assert(firefoxManifest.permissions.includes('webNavigation'), 'Firefox build keeps webNavigation retry support');
    assert(chromeManifest.permissions.includes('offscreen') && !firefoxManifest.permissions.includes('offscreen'), 'only the Chrome build asks for the offscreen permission');
    assert(fs.existsSync(path.join(ROOT, 'dist/chrome/offscreen.html')) && fs.existsSync(path.join(ROOT, 'dist/chrome/offscreen.js')), 'Chrome build ships the offscreen parser document');
    assert(['chrome', 'firefox'].every(browser => fs.readFileSync(path.join(ROOT, 'dist', browser, 'LICENSE'), 'utf8').startsWith('GNU GENERAL PUBLIC LICENSE')), 'both packages carry the GPL text');
    assert(!fs.existsSync(path.join(ROOT, 'dist/firefox/offscreen.html')) && !fs.existsSync(path.join(ROOT, 'dist/firefox/background-loader.js')), 'Firefox build has no Chrome-only or leftover files');
} catch(e) {
    failed++;
    console.error('  FAIL: build manifest checks: ' + e.message);
}
console.log('\n=== Behavioral Regression Suites ===');
// The last four start browsers: Chromium for the page fixtures, Chromium and Firefox for the built extension.
for (const suite of ['test-parser.js', 'test-document-reader.js', 'test-content.js', 'test-popup.js', 'test-background.js', 'test-utils.js',
    'test-workflow.js', 'test-page-rates.js', 'e2e/chrome.js', 'e2e/firefox.js']) {
    try {
        require('child_process').execFileSync(process.execPath, [path.join(__dirname, suite)], { cwd: ROOT, stdio: 'pipe', timeout: 15 * 60 * 1000 });
        assert(true, suite);
    } catch (error) {
        assert(false, suite);
        console.error(String(error.stdout || '') + String(error.stderr || ''));
    }
}
console.log('\n=== Results ===');
console.log('Passed: ' + passed);
console.log('Failed: ' + failed);
console.log('Total: ' + (passed + failed));
if (failed > 0) {
    console.error('\nTESTS FAILED!');
    process.exit(1);
} else {
    console.log('\nAll tests passed!');
}

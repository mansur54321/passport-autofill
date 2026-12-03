// Browser checks of the built extension. A local page stands in for an operator booking form and
// the documents are synthetic (fixtures/doc.html rendered as PDF, scan and photo). The browser is
// pinned to 127.0.0.1, so the operator host named below is never contacted.
'use strict';

const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const FIXTURES = path.join(__dirname, 'fixtures');
const HOST = 'online.joinup.kz';
const DOCUMENT = { surname: 'TESTOVA', name: 'ANNA', number: 'N12345678', iin: '900115400006', birth: '15.01.1990', valid: '26.02.2033' };
const BIG_FILE_BYTES = 24 * 1024 * 1024; // just under the 25 MB limit of the extension
const ACCOUNT = { login: 'agent', password: 'synthetic-pass' };

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function tourist(index) {
    const input = (key, required) => `<label>${key} <input ${required ? 'class="required" ' : ''}name="frm[People][${index}][${key}]"></label>`;
    return `<fieldset><legend class="legend-tag">Tourist ${index}</legend><div class="tourist" data-peopleinc="${index}">
${['LASTNAME_LNAME', 'FIRSTNAME_LNAME', 'PNUMBER', 'BORN', 'PVALID'].map(key => input(key, true)).join('')}
${['PGIVEN', 'PGIVENORG', 'PSERIE', 'INN', 'MOBILE', 'EMAIL'].map(key => input(key, false)).join('')}
<select name="frm[People][${index}][NATIONALITY]"><option value="7">Украина</option><option value="61">Казахстан</option><option value="de">Германия</option></select>
<select name="frm[People][${index}][HUMAN]"><option value="MR">MR</option><option value="MRS">MRS</option></select>
<select name="frm[People][${index}][MALE]"><option value="1">M</option><option value="0">F</option></select>
<select name="frm[People][${index}][IDENTITY_DOCUMENT]"><option value="p">Заграничный паспорт</option><option value="u">Удостоверение личности</option></select>
</div></fieldset>`;
}

const PAGE = `<!doctype html><meta charset="utf-8"><title>Booking form stand-in</title>
<h3>Local test page, not an operator site</h3>${[1, 2, 3].map(tourist).join('')}
<div class="CLAIMPRICE">1000 USD</div>`;

// The stand-in refuses every password: the form simply comes back, as it does after a wrong one.
const LOGIN_PAGE = `<!doctype html><meta charset="utf-8"><title>Login form stand-in</title>
<h3>Local test page, not an operator site</h3>
<form method="post" action="/login"><input id="login" name="login"><input id="password" name="password" type="password"><button type="submit">Log in</button></form>`;

function buildExtension() {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.js')], { stdio: 'ignore' });
}

// The extension only works on https pages, so the stand-in gets a throwaway certificate.
async function startSite() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'passport-e2e-'));
    const key = path.join(dir, 'key.pem');
    const cert = path.join(dir, 'cert.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2',
        '-subj', '/CN=' + HOST, '-addext', 'subjectAltName=DNS:' + HOST], { stdio: 'ignore' });
    const photo = fs.readFileSync(path.join(FIXTURES, 'doc.jpg'));
    const bigPhoto = Buffer.concat([photo, Buffer.alloc(BIG_FILE_BYTES - photo.length)]); // decoders stop at the JPEG end marker
    const types = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg' };
    const logins = [];
    const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (request, response) => {
        const name = request.url.slice(1);
        if (name === 'login' && request.method === 'POST') {
            let body = '';
            request.on('data', chunk => { body += chunk; });
            request.on('end', () => { logins.push(body); response.writeHead(303, { Location: '/login' }); response.end(); });
            return;
        }
        if (name === 'login') {
            response.setHeader('Content-Type', 'text/html; charset=utf-8');
            return response.end(LOGIN_PAGE);
        }
        if (name === 'bron') {
            response.setHeader('Content-Type', 'text/html; charset=utf-8');
            return response.end(PAGE);
        }
        const type = types[path.extname(name)];
        const file = path.join(FIXTURES, name);
        if (name === 'big.jpg' || (type && /^[a-z0-9-]+\.[a-z]+$/.test(name) && fs.existsSync(file))) {
            response.setHeader('Content-Type', type);
            return response.end(name === 'big.jpg' ? bigPhoto : fs.readFileSync(file));
        }
        response.statusCode = 404;
        response.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
        origin: `https://${HOST}:${server.address().port}`,
        logins,
        close() { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
    };
}

/* ---- functions below run inside the page ---- */

async function dropFiles(zoneIndex, names) {
    const zone = document.querySelectorAll('.fs-passport-dropzone')[zoneIndex];
    if (!zone) return 'no drop zone ' + zoneIndex;
    const transfer = new DataTransfer();
    for (const name of names) {
        const blob = await (await fetch('/' + name)).blob();
        transfer.items.add(new File([blob], name, { type: blob.type }));
    }
    zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    return 'dropped';
}

// Runs inside the popup: browser automation cannot reach the file chooser of an extension page in Firefox.
async function chooseFile(selector, url, name) {
    const blob = await (await fetch(url)).blob();
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], name, { type: blob.type }));
    const input = document.querySelector(selector);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return 'chosen';
}

// Runs inside the popup, for the same reason.
function chooseSettings(settings) {
    document.querySelector('#importBtn').click();
    const input = Array.from(document.querySelectorAll('input[type="file"][accept*="json"]')).pop();
    const transfer = new DataTransfer();
    transfer.items.add(new File([JSON.stringify(settings)], 'settings.json', { type: 'application/json' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return 'chosen';
}

function pageState() {
    const text = element => element ? element.innerText.replace(/\s+/g, ' ').trim() : null;
    const modal = document.querySelector('#fs-preview-modal');
    const all = (root, selector) => root ? Array.from(root.querySelectorAll(selector)) : [];
    return JSON.stringify({
        zones: all(document, '.fs-passport-dropzone .fs-status-text').map(text),
        modal: modal ? text(modal.querySelector('h3')) : null,
        summary: modal ? text(modal.querySelector('.fs-validation-summary')) : null,
        notes: all(modal, '.fs-ocr-warning, .fs-extraction-warnings').map(text),
        preview: Object.fromEntries(all(modal, '[id^="preview-"]').map(element => [element.id.slice(8), element.value])),
        rows: all(modal, '.fs-group-row').map(text),
        form: all(document, 'div.tourist').map(block => Object.fromEntries(all(block, 'input, select')
            .map(element => [element.name.replace(/.*\[(\w+)\]$/, '$1'), element.value])))
    });
}

/* ---- scenarios, shared by both browsers ---- */

// driver: { name, evaluate(expression) in the test page, stopBackground?(), popup: { open(), evaluate(expression) } }
async function runScenarios(driver, site) {
    let failed = 0;
    const check = (label, ok, detail) => {
        if (!ok) failed++;
        console.log((ok ? 'ok   - ' : 'FAIL - ') + label + (detail ? '  ' + detail : ''));
    };
    const state = async () => JSON.parse(await driver.evaluate(`(${pageState})()`));
    const drop = (zone, names) => driver.evaluate(`(${dropFiles})(${zone}, ${JSON.stringify(names)})`);
    const click = selector => driver.evaluate(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) return 'missing'; element.click(); return 'clicked'; })()`);
    const until = async (seconds, done) => {
        const started = Date.now();
        let current;
        do {
            await sleep(500);
            current = await state();
            if (done(current)) return { current, seconds: Math.round((Date.now() - started) / 1000), done: true };
        } while (Date.now() - started < seconds * 1000);
        return { current, seconds, done: false };
    };
    // A drop ends with the preview window or with an error shown in the zone.
    const settled = zone => current => current.modal || !/^(Processing|Drag & drop or click)/.test(current.zones[zone] || '');
    const sameDocument = preview => Object.keys(DOCUMENT).every(key => preview[key] === DOCUMENT[key]);
    const readsDocument = async (label, file, seconds, during) => {
        await drop(0, [file]);
        if (during) await during();
        const result = await until(seconds, settled(0));
        check(label, result.done && sameDocument(result.current.preview),
            result.seconds + ' s' + (result.done && sameDocument(result.current.preview) ? '' : ' ' + JSON.stringify({ zone: result.current.zones[0], preview: result.current.preview })));
        await click('#fs-preview-modal .fs-btn-cancel');
        return result;
    };

    const loaded = await until(20, current => current.zones.length === 3);
    check('drop zones appear for the three tourists', loaded.done, JSON.stringify(loaded.current.zones));

    const textLayer = await readsDocument('PDF with a text layer', 'text.pdf', 60);
    const scan = await readsDocument('scanned PDF', 'scan.pdf', 120);
    check('only the text PDF is summed up as good data', textLayer.current.summary === 'Data looks good' && /^Verify every field/.test(scan.current.summary),
        JSON.stringify([textLayer.current.summary, scan.current.summary]));
    await readsDocument('scanned PDF turned sideways', 'scan-rot90.pdf', 120);
    await readsDocument('photo, PNG', 'doc.png', 120);
    await readsDocument('photo, JPEG', 'doc.jpg', 120);
    await readsDocument('photo turned sideways', 'rot90.jpg', 120);
    await readsDocument('file of ' + Math.round(BIG_FILE_BYTES / 1048576) + ' MB', 'big.jpg', 180);
    if (driver.stopBackground) {
        let stopped;
        await readsDocument('scan is read although the service worker was stopped meanwhile', 'scan.pdf', 120,
            async () => { await sleep(1500); stopped = await driver.stopBackground(); });
        check('service worker was really stopped during that scan', stopped === true, String(stopped));
    }

    await drop(0, ['text.pdf']);
    await until(60, settled(0));
    await click('#fs-preview-modal .fs-btn-fill');
    const filled = await until(30, current => !current.modal && current.form[0].PVALID === DOCUMENT.valid);
    const form = filled.current.form[0];
    check('preview fills the form of tourist 1', filled.done && form.LASTNAME_LNAME === DOCUMENT.surname && form.FIRSTNAME_LNAME === DOCUMENT.name &&
        form.PNUMBER === DOCUMENT.number && form.BORN === DOCUMENT.birth && form.INN === DOCUMENT.iin && form.NATIONALITY === '61' && form.MALE === '0',
        JSON.stringify(form));
    check('other tourists stay empty', filled.current.form[1].LASTNAME_LNAME === '' && filled.current.form[2].LASTNAME_LNAME === '');

    const typed = { MOBILE: '+77025550000', EMAIL: 'agent@example.com' };
    await driver.evaluate(`(() => { for (const [key, value] of Object.entries(${JSON.stringify(typed)})) document.querySelector('[name="frm[People][2][' + key + ']"]').value = value; return 'typed'; })()`);
    await drop(1, ['text.pdf', 'text.pdf']);
    const group = await until(60, current => current.rows.length > 0 || !/^(Processing|Drag & drop or click)/.test(current.zones[1] || ''));
    check('two files dropped on tourist 2 are offered to tourists 2 and 3', group.current.rows.length === 2 &&
        / Tourist 2$/.test(group.current.rows[0]) && / Tourist 3$/.test(group.current.rows[1]), JSON.stringify(group.current.rows));
    await click('#fs-preview-modal .fs-btn-fill');
    const groupFilled = await until(30, current => current.form[2].PVALID === DOCUMENT.valid);
    const [first, second, third] = groupFilled.current.form;
    check('they fill tourists 2 and 3 and leave tourist 1 alone', groupFilled.done && second.PNUMBER === DOCUMENT.number && third.LASTNAME_LNAME === DOCUMENT.surname &&
        JSON.stringify(first) === JSON.stringify(form), JSON.stringify([second, third]));
    check('phone and email typed by the agent are kept', second.MOBILE === typed.MOBILE && second.EMAIL === typed.EMAIL, JSON.stringify([second.MOBILE, second.EMAIL]));

    await driver.popup.open();
    await driver.popup.evaluate(`document.querySelector('.tab[data-tab="tools"]').click()`);
    await driver.popup.evaluate(`(${chooseFile})('#toolsPdfInput', ${JSON.stringify(site.origin + '/doc.jpg')}, 'doc.jpg')`);
    let tools = '';
    for (let second = 0; second < 120 && !/TESTOVA|rror|No /.test(tools); second++) {
        await sleep(1000);
        tools = String(await driver.popup.evaluate(`document.querySelector('#tools').innerText`));
    }
    check('popup reads a photo on the Tools tab', tools.includes(DOCUMENT.surname) && tools.includes(DOCUMENT.number), tools.replace(/\s+/g, ' ').slice(0, 200));

    const stored = async () => JSON.parse(await driver.popup.evaluate(`new Promise(resolve => chrome.storage.local.get(null, all => resolve(JSON.stringify(all))))`));
    await driver.popup.evaluate(`new Promise(resolve => chrome.storage.local.set(${JSON.stringify({ operatorCreds: { joinup: [ACCOUNT] } })}, () => resolve('saved')))`);
    const open = action => driver.evaluate(`(() => { setTimeout(() => ${action}, 50); return 'leaving'; })()`);
    await open(`location.assign('/login')`);
    for (let tick = 0; tick < 40 && !site.logins.length; tick++) await sleep(500);
    await sleep(3000); // the refused form is back by now
    for (let reload = 0; reload < 2; reload++) {
        await open('location.reload()');
        await sleep(3000);
    }
    const entered = await driver.evaluate(`location.pathname + ' ' + document.querySelector('#login').value + '/' + document.querySelector('#password').value`);
    check('saved account is entered once and not again when the form comes back', JSON.stringify(site.logins) === JSON.stringify(['login=' + ACCOUNT.login + '&password=' + ACCOUNT.password]) &&
        entered === '/login /', JSON.stringify([site.logins, entered]));

    const before = await stored();
    await driver.popup.evaluate(`(${chooseSettings})(${JSON.stringify({ data: { autoFill: !before.autoFill, defaultEmail: 'import@example.com', operatorCreds: {} } })})`);
    const confirmation = () => driver.popup.evaluate(`document.querySelector('#importConfirm').hidden ? '' : document.querySelector('#importSummary').textContent`);
    let asked = '';
    for (let tick = 0; tick < 20 && !asked; tick++) {
        await sleep(250);
        asked = String(await confirmation());
    }
    const untouched = await stored();
    check('settings file is shown for confirmation and saves nothing by itself', asked.includes('import@example.com') &&
        untouched.autoFill === before.autoFill && untouched.defaultEmail === before.defaultEmail, JSON.stringify([asked, untouched.autoFill, untouched.defaultEmail]));
    await driver.popup.evaluate(`document.querySelector('#importApplyBtn').click()`);
    await sleep(1000);
    const after = await stored();
    check('Apply saves the settings and leaves the saved accounts alone', after.autoFill === !before.autoFill && after.defaultEmail === 'import@example.com' &&
        JSON.stringify(after.operatorCreds) === JSON.stringify(before.operatorCreds) && await confirmation() === '', JSON.stringify([after.autoFill, after.defaultEmail]));

    console.log(failed ? driver.name + ': ' + failed + ' check(s) failed' : driver.name + ': all checks passed');
    return failed;
}

module.exports = { ROOT, HOST, sleep, buildExtension, startSite, runScenarios };

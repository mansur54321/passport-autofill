const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const DIST = path.join(__dirname, '..', 'dist');

const LICENSE = path.join(__dirname, '..', 'LICENSE'); // GPL-3.0: the text goes with every package

const FILES = [
    'background.js', 'content.js', 'passport-parser.js', 'i18n.js',
    'popup.html', 'popup.js', 'style.css',
    'lib/pdf.min.js', 'lib/pdf.worker.min.js', 'lib/utils.js', 'lib/tesseract.min.js',
    'lib/tesseract.min.js.LICENSE.txt', 'lib/tesseract', 'lib/document-reader.js',
    'icons/icon.png', 'icons/icon16.png', 'icons/icon48.png'
];
// Chrome reads documents in an offscreen document; Firefox does it in its background page.
const CHROME_FILES = ['offscreen.html', 'offscreen.js'];

function copyFile(src, dest) {
    if (fs.statSync(src).isDirectory()) {
        fs.cpSync(src, dest, { recursive: true });
        return;
    }
    const dir = path.dirname(dest);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(src, dest);
}

function buildChrome() {
    const out = path.join(DIST, 'chrome');
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });

    const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));
    delete manifest.browser_specific_settings;
    manifest.background = { service_worker: 'background.js' };
    manifest.permissions.push('offscreen');
    manifest.minimum_chrome_version = '116'; // chrome.runtime.getContexts
    if (manifest.optional_permissions) {
        manifest.optional_host_permissions = manifest.optional_permissions;
        delete manifest.optional_permissions;
    }

    fs.writeFileSync(
        path.join(out, 'manifest.json'),
        JSON.stringify(manifest, null, 2)
    );

    FILES.concat(CHROME_FILES).forEach(f => {
        const src = path.join(SRC, f);
        if (fs.existsSync(src)) copyFile(src, path.join(out, f));
    });
    fs.copyFileSync(LICENSE, path.join(out, 'LICENSE'));

    console.log('Chrome build: ' + out);
}

function buildFirefox() {
    const out = path.join(DIST, 'firefox');
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });

    // src/manifest.json is already in the Firefox shape (background.scripts, optional_permissions, gecko id).
    const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));

    fs.writeFileSync(
        path.join(out, 'manifest.json'),
        JSON.stringify(manifest, null, 2)
    );

    FILES.forEach(f => {
        const src = path.join(SRC, f);
        if (fs.existsSync(src)) copyFile(src, path.join(out, f));
    });
    fs.copyFileSync(LICENSE, path.join(out, 'LICENSE'));

    console.log('Firefox build: ' + out);
}

const target = process.argv[2];
if (target === 'chrome') buildChrome();
else if (target === 'firefox') buildFirefox();
else { buildChrome(); buildFirefox(); }

console.log('Done.');

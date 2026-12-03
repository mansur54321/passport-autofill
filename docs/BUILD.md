# Build Instructions

[Русское описание](../README.md#разработка) · [English overview](../README.en.md#development) · [Verification limits](PRODUCTION_CHECK.md)

Run commands from the repository root, not from `docs/`. Use Node.js 24; no separate dependency installation is needed. Runtime source lives in `src/`; builds are generated in `dist/`, each with the GPL-3.0 text in `LICENSE`.

## Chrome / Edge (Chromium)

Use the generated `dist/chrome/` build. `src/manifest.json` uses Firefox background scripts and must not be installed unchanged in Chrome. The build needs Chrome 116 or later: documents are read in an offscreen document.

### Install:

1. Open `chrome://extensions/`
2. Enable "Developer mode"
3. Click "Load unpacked"
4. Select the extracted Chrome release folder, or `dist/chrome/` after building from source

### Build:

```bash
node scripts/build.js chrome
# Output: dist/chrome/
```

## Firefox

Use a current Firefox release. The browser scenarios run the Firefox build on synthetic documents; that is not proof for every operator page or for real scans; see the [verification record](PRODUCTION_CHECK.md).

### Build:

```bash
node scripts/build.js firefox
# Output: dist/firefox/
```

### Install:

1. Open `about:debugging`
2. Click "This Firefox"
3. Click "Load Temporary Add-on"
4. Select `dist/firefox/manifest.json`

### Permanent Install (signed):

The published Firefox archive is unsigned. Temporary add-ons are removed when Firefox restarts; permanent installation in standard Firefox requires Mozilla signing.

1. Go to https://addons.mozilla.org/developers/
2. Submit the extension for signing

### Build both:

```bash
node scripts/build.js
# Output: dist/chrome/ and dist/firefox/
```

## Firefox differences from Chrome

- `background.scripts` instead of `background.service_worker`
- `webNavigation` permission is used to retry injection after SPA navigation
- `optional_permissions` instead of `optional_host_permissions`
- `scripting.executeScript` uses promises (handled with fallback)
- `importScripts` not available (loaded via `background.scripts` array)
- `chrome` shim: `if (typeof browser !== 'undefined') var chrome = browser;`
- Documents are read in the background page, which loads pdf.js and Tesseract on first use; Chrome reads them in an offscreen document (`offscreen` permission, `offscreen.html`, `offscreen.js`)

## Verify the build

```bash
node tests/run.js
```

The runner regenerates `dist/chrome/` and `dist/firefox/` and runs every suite, including scenarios that load both builds into Chromium and Firefox and read synthetic documents with the bundled pdf.js and Tesseract. It needs Chromium, Firefox and `openssl`, and fails if one is missing; set `PASSPORT_CHROMIUM` and `PASSPORT_FIREFOX` for non-default executables. Any suite also runs on its own, for example `node tests/e2e/firefox.js`. The tests do not certify authenticated operator sessions or recognition of real documents.

For a packaged build, use the browser-specific assets from [release 0.9.0](https://github.com/mansur54321/passport-autofill/releases/tag/v0.9.0), not GitHub's generic source archive.

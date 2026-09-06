# Build Instructions

[Русское описание](../README.md#разработка) · [English overview](../README.en.md#development) · [Verification limits](PRODUCTION_CHECK.md)

Run commands from the repository root, not from `docs/`. Use a current Node.js LTS release; no separate dependency installation is needed. Runtime source lives in `src/`; builds are generated in `dist/`.

## Chrome / Edge (Chromium)

Use the generated `dist/chrome/` build. `src/manifest.json` uses Firefox background scripts and must not be installed unchanged in Chrome.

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

Use a current Firefox release. A generated Firefox manifest is not proof that every native Firefox OCR workflow has been tested; see the [verification record](PRODUCTION_CHECK.md).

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

## Verify the build

```bash
node tests/run.js
node tests/test-workflow.js
node tests/test-page-rates.js
node tests/test-document-reader.js
```

The main runner regenerates `dist/chrome/` and `dist/firefox/`. The two DOM suites require Chromium; set `PASSPORT_CHROMIUM` for a non-default executable. Fixtures mock extension/PDF/OCR boundaries and do not certify authenticated operator sessions.

For a packaged build, use the browser-specific assets from [release 0.8.0](https://github.com/mansur54321/passport-autofill/releases/tag/v0.8.0), not GitHub's generic source archive.

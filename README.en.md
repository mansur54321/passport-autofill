# Passport AutoFill

[Русский](README.md) · English

A browser extension that fills tourist details from PDFs, passport photos and identity cards on travel B2B booking sites. Recognition runs locally, with an editable preview before filling.

[Download 0.9.0](https://github.com/mansur54321/passport-autofill/releases/tag/v0.9.0) · [Changelog](CHANGELOG.md) · [Verification record](docs/PRODUCTION_CHECK.md)

## Interface

Settings (RU) and preview (EN), captured from the actual interface on a local demo page. Browser APIs and recognition results use test data; these are not real passports or an authenticated operator session. Click a screenshot to open the original.

<p>
  <a href="docs/images/popup.png"><img src="docs/images/popup.png" width="280" alt="Passport AutoFill settings using local demo data"></a>
  <a href="docs/images/preview.png"><img src="docs/images/preview.png" width="204" alt="Preview on a test form: missing gender blocks filling"></a>
</p>

## Features

- PDFs and images: a shared reader examines pages separately, supports local `eng+rus` OCR and retries recognition with rotated images.
- Passports and identity cards: document type is matched by meaning, never by option order. “Other documents” is not a fallback.
- TD1/TD3 MRZ parsing, check digits, Kazakhstan IIN checks, dates and field validation. Manual-entry errors are highlighted.
- Editable preview: OCR and uncertain extraction always require confirmation, even when automatic filling is enabled.
- Group filling: documents are assigned to tourists in sequence. Cancelling stops remaining tourists without reverting completed fills.
- Templates preserve document type, nationality, issue date and issuing authority. New uploads clear previous personal fields; multiple documents cannot silently become one template.
- Operator-specific rates: Kompastour pages use Kompastour rates, not another operator or the National Bank. Separate caches prevent cross-tab mixing; unverified or stale quotes cannot drive conversion.
- Additional tools: passport expiry, age and IIN checks, transliteration, history, multiple operator accounts, and Russian/English UI.

## Operators

“Configured” means an integration exists, not that every authenticated production booking workflow has passed.

| Operator | Status | Notes |
|---|---|---|
| [FUN&SUN](https://b2b.fstravel.com/) | Configured | Current `.com` agent portal; anonymous access restricted with HTTP 403 |
| Kompastour | Configured | SAMO form; `KAZ` series only for Kazakhstan nationality |
| KazUnion | Configured | SAMO form |
| JoinUp | Configured | Popup booking form; `MOBILE` field supported |
| AnexTour | Configured | Expand / Bron form |
| SelfieTravel | Configured | SAMO form |
| Pegast, Sanat, ABK Tourism | Unverified | Not advertised as verified integrations |
| Tez, Calipso | Unsupported | No verified platform integration |

Anonymous retrieval of each operator's own rates passed for five operators. Document reading by the built extension is covered by an automated test in Chromium and Firefox on synthetic documents. Authenticated filling on operator sites and recognition quality on real documents remain separate checks; see the [verification record](docs/PRODUCTION_CHECK.md).

## Installation

### Chrome / Edge / Chromium

1. Download and extract the [Chrome 0.9.0 archive](https://github.com/mansur54321/passport-autofill/releases/download/v0.9.0/passport-autofill-chrome-0.9.0.zip).
2. Open `chrome://extensions/` or `edge://extensions/` and enable Developer mode.
3. Choose “Load unpacked” and select the Chrome build folder containing `manifest.json`.

Use the Chrome release archive or `dist/chrome/` after building. Do not load `src/` directly in Chrome: its source manifest uses Firefox background scripts and needs the build transformation. Chrome 116 or later is required.

### Firefox

1. Download and extract the [Firefox 0.9.0 archive](https://github.com/mansur54321/passport-autofill/releases/download/v0.9.0/passport-autofill-firefox-0.9.0.zip).
2. Open `about:debugging#/runtime/this-firefox`.
3. Choose “Load Temporary Add-on” and select the Firefox build's `manifest.json`.

The archive is unsigned: temporary installation lasts until Firefox restarts. Permanent installation in standard Firefox requires Mozilla signing. See [build and installation details](docs/BUILD.md).

## Usage

1. Open extension settings and optionally set default email and phone values. Saving an operator login is optional.
2. Open a booking form on a configured operator site.
3. Drop a PDF or photo onto a tourist's upload zone; `Ctrl+Shift+P` opens the file picker.
4. Compare every extracted field with the original, correct errors and confirm filling.
5. Check the resulting site fields before calculating or booking.

On an operator page, the rate source is locked to that operator. If its rate is unavailable, the extension reports an error instead of substituting another provider. Outside operator pages, a source can be selected explicitly; National Bank rates are never an automatic replacement for booking rates.

## Limits and privacy

- Files: **25 MB** maximum; PDFs: **1–30 pages**; images/working canvases: **25 megapixels** maximum. Split larger PDFs before loading.
- Poor scans, rotated pages and damaged MRZ data can still require manual entry. A name passing format validation does not prove OCR accuracy.
- Nationality matches use country codes and names, not universal numeric operator IDs. Missing or unavailable nationality stops filling.
- Documents are not sent to an external OCR service: the engine and language assets are bundled. Network requests separately serve operator sites, rates and release checks.
- Passwords and saved templates reside in the local browser profile **without additional application-level encryption**. Use a private, access-controlled profile and do not publish exports containing personal data.
- Screenshots use test data. Real documents, credentials and the diagnostic corpus are excluded from the repository and release archives.
- The extension can access https pages of the operators only; http and local files (`file://`) are not permitted. An additional address is added as `https://*.example.com/*` and needs a separate browser permission.
- Auto-login enters a saved account only over https, only on the operator's own address or on an address you added for that operator, and at most once in five minutes. The extension does not read CAPTCHAs: with one on the page, the person logs in. Human verification of the final booking is still required.

## Development

Use Node.js 24 and Git; the tests also need Chromium, Firefox and `openssl`. Installing a release build does not require Node.js. No separate dependency installation is needed to build.

Run from the repository root:

```bash
git clone https://github.com/mansur54321/passport-autofill.git
cd passport-autofill
node scripts/build.js          # Chrome and Firefox
node scripts/build.js chrome   # dist/chrome/ only
node scripts/build.js firefox  # dist/firefox/ only
```

### Layout

```text
src/                       extension runtime source
  manifest.json            source MV3 manifest
  background.js            background tasks and rates
  content.js               booking-form integration
  popup.html, popup.js      extension popup
  offscreen.html, offscreen.js  document reading in Chrome
  passport-parser.js        parser and validators
  lib/                     PDF.js, OCR, shared reader and utilities
  icons/                   icons
scripts/build.js           browser-specific build generator
tests/run.js               runs every check
tests/test-*.js             individual suites
tests/e2e/                 scenarios with the built extension in Chromium and Firefox
.github/workflows/         test run on GitHub
docs/                      build guide, verification record, screenshots
dist/                      generated builds; excluded from Git
README.md, README.en.md     Russian / English documentation
CHANGELOG.md               release history
```

### Tests

```bash
node tests/run.js             # everything
node tests/test-parser.js     # any suite also runs on its own
node tests/e2e/chrome.js
node tests/e2e/firefox.js
```

`node tests/run.js` builds both variants and runs every suite: unit suites on Node.js, page fixtures in Chromium (`test-workflow.js`, `test-page-rates.js`; extension APIs and recognition are mocked there) and scenarios with the built extension in Chromium and Firefox (`tests/e2e/`). In the scenarios the extension itself reads synthetic PDFs and photos, with pdf.js and Tesseract not mocked, fills a test form on a local https server, logs in with a saved account and imports settings.

Chromium, Firefox and `openssl` are required: a missing one fails the run instead of skipping. Set `PASSPORT_CHROMIUM` and `PASSPORT_FIREFOX` for other executable names. None of this verifies live operator accounts or recognition quality on real documents.

Further reading: [build guide](docs/BUILD.md), [verification results and limitations](docs/PRODUCTION_CHECK.md), [changelog](CHANGELOG.md).

## License

[GNU General Public License v3.0](LICENSE). The bundled pdf.js, Tesseract.js and language data keep their own licenses (Apache-2.0 and MIT); the texts are in `src/lib/`.

# Passport AutoFill

Browser extension for automatic passport data filling from PDF files and photos on travel B2B booking sites.

## Features

### Core
- **PDF Passport Parsing** — Shared reader examines every PDF page (up to 30), reports skipped pages and separates extracted document records
- **Photo/Scan Support** — Local English/Russian OCR with rotation attempts; extracted values require review
- **MRZ Support** — TD1/TD3 parsing with field and composite check-digit validation
- **IIN Validation** — Kazakhstan IIN checksum validation with birth date & gender extraction
- **Multi-site Support** — Supports configured SAMO-Tour operators; form layouts can vary
- **Data Preview** — Edit extracted data before filling; OCR and extraction without a validated MRZ always require review, even with auto-fill enabled
- **Auto-update** — Automatic updates from GitHub releases

### Operators

Configured integrations below are not a claim that every authenticated production workflow passed. See [production verification](PRODUCTION_CHECK.md) for evidence and remaining blockers.

| Operator | Status | Notes |
|----------|--------|-------|
| Fstravel | Configured | Current agent portal: https://b2b.fstravel.com/; authenticated rate extraction still needs verification |
| Kompastour | Configured | Uses "KAZ" series only for Kazakhstan nationality |
| KazUnion | Configured | Standard SAMO form |
| JoinUp | Configured | Popup booking |
| AnexTour | Configured | Expand → Bron |
| SelfieTravel | Configured | Standard SAMO form |
| Pegast | 🔜 | Custom platform (planned) |
| Sanat | 🔜 | Planned |
| ABK Tourism | 🔜 | Planned |
| Tez / Calipso | Unsupported | No verified platform-specific integration |

### Auto-Login
- **Multi-account support** — Store multiple credentials per operator
- **Account selector** — Choose account when 2+ configured
- **Session timeout re-login** — Auto re-login when session expires
- **Captcha OCR attempt** — Legacy digit-recognition helper; authenticated login and captcha success are not verified

### Price & Currency
- **Price Monitor** — Real-time price tracking with KZT conversion
- **Price Comparison** — Compare prices across operators
- **Operator-scoped Rates** — On an operator site, only that operator's page or source supplies conversion rates. Separate caches prevent another tab's quote from replacing the current operator's rate
- **Verified values only** — No fixed fallback quotes or invented missing currencies. Source, effective date, retrieval time and errors are shown; unverified or stale rates do not drive conversion. National Bank rates require explicit selection outside an operator page

### Tools
- **IIN Validator** — Validate Kazakhstan IIN, extract birth date & gender
- **Passport Validity** — Check expiry against destination country requirements (24 countries)
- **Age Calculator** — Calculate age and category (Adult/Child/Infant)
- **Transliteration** — Cyrillic to Latin
- **History** — Fill history with export to CSV
- **Templates** — Save validated tourist data, including document type, nationality, issue date and issuing authority; new uploads clear previous personal fields. Multi-document files are rejected for a single template; Tools displays every extracted record

### UX
- **Bilingual** — Russian / English
- **Seasonal theme** — Colors change by season
- **New York Coffee aesthetic** — DM Serif Display, Newsreader, JetBrains Mono
- **Dark mode** — Automatic system dark mode
- **Passport expiry warning** — Yellow/red highlight on tourist form
- **Group fill** — Multiple PDFs/photos → multiple tourists with preview
- **SAMO popup removal** — Auto-close ad popups

## Installation

### Chrome / Edge
1. Download latest release `.zip`
2. Open `chrome://extensions/`
3. Enable "Developer mode"
4. Click "Load unpacked" and select the folder

### Firefox
1. Download `firefox` build
2. Open `about:debugging`
3. Click "This Firefox" → "Load Temporary Add-on"
4. Select `manifest.json`

### Build from source
```bash
git clone https://github.com/mansur54321/passport-autofill
cd passport-autofill
node build.js          # builds both chrome and firefox
node build.js chrome    # chrome only
node build.js firefox  # firefox only
```

## Usage

1. Click extension icon → Settings → enter default email & phone
2. Add operator credentials (Settings → Auto-login)
3. Open booking form on supported site
4. Drag & drop passport PDF or photo to the drop zone
5. Review/edit extracted data and click "Fill Form"

**Keyboard shortcut:** `Ctrl+Shift+P` — open file dialog

## File Structure
```
├── manifest.json          Extension manifest (MV3)
├── build.js               Build script (Chrome + Firefox)
├── test.js                Node self-tests and regression-suite runner
├── test-workflow.js       Chromium real-DOM workflow checks
├── background.js          Service worker (auto-update, rates, injection)
├── content.js             Main content script (fill, OCR, compare, login)
├── popup.html/js          Settings popup (5 tabs)
├── i18n.js                RU/EN translations
├── passport-parser.js     MRZ/IIN parser, country rules
├── style.css              Content script styles
├── icons/                Extension icons
└── lib/
    ├── pdf.min.js         PDF.js library
    ├── pdf.worker.min.js  PDF.js worker
    ├── tesseract.min.js  OCR engine
    ├── document-reader.js Shared multi-page PDF/image reader
    └── utils.js           Utility functions
```

## Self-Tests

```bash
node test.js           # all Node suites, syntax checks and Chrome/Firefox builds
node test-workflow.js  # real-DOM workflows; requires Chromium
node test-page-rates.js # live DOM price/rate refresh; requires Chromium
node test-document-reader.js # shared reader with mocked PDF/OCR boundaries
```

`node test.js` runs Node regression suites, plus syntax, manifest, file, i18n, CSP and build checks. Build checks regenerate the ignored `dist/` directory.

`node test-workflow.js` runs the actual parser and content script in headless Chromium against a local booking-form fixture. It covers document selection, nationality, JoinUp's `MOBILE` field, preview/OCR gating, grouped scans, price updates and currency conversion. Browser-extension APIs, PDF extraction and OCR output are mocked at their boundaries: this does not verify live operator sessions, recognition quality or native Firefox behavior. Set `PASSPORT_CHROMIUM` if the Chromium executable is not named `chromium`.

`node test-page-rates.js` checks decimal/negative page rates, source switches, existing text-node changes and that price widgets settle without a mutation loop. Grouped OCR or uncertain extraction opens a full editable preview for each tourist; cancelling stops the remaining group, without reverting tourists already filled.

## Technical Details

### SAMO-Tour Platform
All supported operators use SAMO-Tour (САМО-Софт). Common patterns:
- `div.tourist[data-peopleinc]` — tourist blocks
- `frm[People][N][FIELD]` — form field names
- `.CLAIMPRICE` — price display
- `.bron.price_button` — booking button
- `#samo_popup` — ad popup (auto-removed)
- `#captchaForm` — captcha (legacy OCR helper; success not guaranteed)

### Auto-Detection

- **Nationality** — Matches the document's ISO country code to option codes or localized country names; numeric operator IDs are not universal country codes. Missing or unavailable nationality blocks filling. Older saved templates without a nationality field retain the legacy `KAZ` default; new/explicitly blank fields do not.
- **Document type** — Matches passport versus identity card to the document type, not option order. Never falls back to "Other documents" or the first option; an unavailable requested type stops filling.
- **Human type** — Auto MR/MRS/CHD/INF based on birth date

## License
MIT License

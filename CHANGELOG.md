# Changelog

## 0.9.0 — 2026-12-04

### License

- The license changed from MIT to GPL-3.0. Both built packages carry the license text; the bundled pdf.js, Tesseract.js and language data keep their own licenses.

### Document reading

- Photos and scanned PDFs dropped on an operator page are read by the extension itself: in an offscreen document in Chrome (Chrome 116 or later) and in the background page in Firefox. Before, Chrome failed on every photo and scan with a `Worker` security error, and Firefox hung on photos.
- Rotated scans: the other rotations are tried unless the upright reading is confident. The MRZ line with the check digits is read even when the names line is damaged; names that cannot be confirmed are left for review.
- A result with warnings is no longer summarised as "Data looks good".
- The popup loads pdf.js and Tesseract with the first document, not each time it opens.
- The CAPTCHA recognition helper was removed.

### Parser and validation

- Gender and birth date are compared with the IIN. A mismatch is a warning that requires review, in the preview and in the operator form.
- A names line where OCR read the `<` filler as letters is compared with the printed names and flagged for review.
- The date of issue is no longer taken for the date of birth when the birth date was not read.

### Form filling

- Files dropped on a tourist start from that tourist, not from tourist 1.
- A document without an issue date or authority no longer leaves the values of the previous document; an empty phone or email no longer erases what the agent typed.
- The read-back after filling ("Form changed; check fields before booking") also covers the issue date, IIN, gender and passenger title. A gender the form does not offer is reported as "Gender not available" instead of stopping silently.

### Prices

- `12,500 KZT` is read as twelve thousand five hundred, not 12.5. Nested price elements get one conversion badge.

### Accounts, settings and permissions

- Automatic login works only over https, only on the operator's own host or on an address the user added for that operator, and at most once per operator in five minutes.
- A settings file is shown for confirmation and saved only after "Apply".
- The extension asks for https pages only; `http://` and `file://` access was removed. Custom addresses take the form `https://*.example.com/*`; addresses saved earlier as `*://…` are treated as https and may have to be added again.

### Popup

- History export quotes CSV cells (RFC 4180), so dates and warnings with commas stay in their columns.
- The age calculator labels years as years, not as months.

### Verification

- `node tests/run.js` now runs every suite and passed 143 checks on Linux with Node.js 24, Chromium 158 and Firefox 161. This includes scenarios in which the built Chrome and Firefox extensions read synthetic PDFs and photos with the bundled pdf.js and Tesseract.js, fill a test form, log in with a saved account and import settings (`tests/e2e/`).
- A GitHub Actions workflow runs the same command on pushes to `main` and on pull requests.

### Known limitations

- The Chrome build needs Chrome 116 or later.
- Nothing in this release was checked on live operator sites, on real documents or in Edge. Compare every extracted field with the original document before filling.
- Custom addresses saved by earlier versions as `*://…` are treated as https and may have to be added again.
- After an automatic login the extension does not log in to the same operator again for five minutes; log in by hand if you signed out in that time.
- The limitations listed for 0.8.0 about operators, the unsigned Firefox archive and local storage of passwords and templates still apply.

See the [verification record](docs/PRODUCTION_CHECK.md#update--4-december-2026) for details.

## 0.8.0 — 2026-09-05

### Fixed and improved

- Match passport and identity-card options by document type, never by option order or an "Other documents" fallback. Preserve nationality and issuing details through templates and form filling.
- Share validation between parsing, editable previews and manual form input. Revalidate corrected fields and required contacts; populate JoinUp's `MOBILE` field.
- Read PDF pages separately with a shared reader, bounded file/page/image sizes, local English/Russian OCR and rotation attempts. Keep different documents separate and require review of OCR or uncertain extraction.
- Clear previous template data before uploads, reject malformed imports and prevent late parsing or filling responses from being attributed to another request.
- Use only the current tour operator's exchange rates. Keep independent caches, preserve real source/date metadata, reject stale or unverified quotes, and remove fabricated defaults and cross-provider fallbacks.
- Update FUN&SUN's configured agent portal and comparison link to `https://b2b.fstravel.com/`.
- Retry extension injection for dynamically loaded forms and frames, without accepting an iframe response as proof that the main frame is ready.
- Bundle local OCR workers, WASM cores, language data and licenses in the Chrome and Firefox builds.

### Verification

- `node test.js`: 128 checks passed, including the parser, document-reader, content, popup, background and utility regression suites and browser build checks.
- Chromium DOM fixtures cover form/preview workflows and operator-specific prices. PDF/OCR/extension APIs are mocked at those boundaries.
- Anonymous current-rate requests succeeded for Kompastour, KazUnion, JoinUp, AnexTour and SelfieTravel.

### Known limitations

- This release is not a certification that every authenticated operator workflow is production-ready. Authenticated FUN&SUN extraction and native browser-extension OCR/Firefox behavior still require live verification.
- FUN&SUN anonymous access returned HTTP 403. Missing rates are shown as unavailable, not replaced with another provider's quote.
- Low-quality or rotated scans can still fail or require manual correction, including names that pass format validation. Always compare every extracted field with the original document before filling.
- Tez and Calipso integrations remain unverified and are not advertised as supported.
- The Firefox archive is unsigned; temporary installation is supported. Permanent installation requires Mozilla signing.
- Credentials and saved templates use local browser-profile storage without additional application-level encryption. Private document samples, credentials and local graph/debug artifacts are excluded from release archives.

See [the production verification record](docs/PRODUCTION_CHECK.md) for details.

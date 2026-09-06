# Changelog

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

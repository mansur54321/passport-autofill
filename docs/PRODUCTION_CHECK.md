# Production verification — 5 September 2026

[Русский README](../README.md) · [English README](../README.en.md) · [Build guide](BUILD.md)

This is a verification record, not an all-platform production certification. No passport fields, credentials or private file identifiers are included.

## Public operator rates

Checked anonymously through the current background fetch flow at approximately 18:10 Asia/Almaty. Values below are KZT per one currency unit; the provider's effective date was 05.09.2026. Operator quotes legitimately differ from the National Bank reference rate.

| Operator and public source | HTTP | USD | EUR | Result |
|---|---:|---:|---:|---|
| [Kompastour](https://online.kz.kompastour.com/search_tour) | 200 | 463 | 538 | Own quote parsed |
| [KazUnion](https://online.kazunion.com/search_tour) | 200 | 464 | 538 | Own quote parsed; RUB 5.19 |
| [JoinUp](https://online.joinup.kz/search_tour) | 200 | 465.69 | 541.13 | Own quote parsed |
| [AnexTour](https://online3.anextour.kz/search_tour) | 200 | 464 | 540 | Own quote parsed |
| [SelfieTravel](https://b2b.selfietravel.kz/search_tour) | 200 | 463 | 538 | Own quote parsed |
| [FUN&SUN, previous endpoint](https://b2b.fstravel.asia/) | 403 | — | — | Historical check; not the current configured portal |

The user subsequently confirmed that the current FUN&SUN agent portal is https://b2b.fstravel.com/. The configured rate source and comparison navigation now use that domain. Anonymous access to its `/menu` page also returned HTTP 403 during discovery; authenticated quote extraction remains unverified. Old host permissions are retained for backward compatibility, not used as a rate-source fallback.

The explicit National Bank source returned USD 456.56, EUR 530.52 and RUB 5.28 for the same date. These are not substitutes for a tour operator's booking rates.

Current implementation binds the popup and page converter to the active operator, keeps separate operator caches, and reads the current page before fetching that same operator. Missing, unverified, mismatched or stale quotes must remain unavailable rather than fall back to another provider. Public HTTP checks do not verify an authenticated booking's final payable exchange rate.

## Document corpus

Scope: 10 local files, comprising 9 PDFs with 27 pages and one JPEG. The corpus contained 11 passport/identity-card candidate pages and 17 supporting pages.

The last full corpus run returned 10 records: 8 passed format validation, 1 was correctly rejected as expired, and 1 JPEG produced an unreadable partial record. One rotated PDF returned an explicit no-document error; 17 supporting pages were skipped. These counts precede the final header-as-name safeguard: replaying eight saved OCR texts confirmed that the known header is no longer accepted as a name. That safeguard leaves an uncertain name blank for mandatory correction; the full OCR corpus has not been rerun after it.

Format-valid does not mean accurately recognized. Names in both records from one two-document PDF differed from an independent MRZ baseline, so the 8 format-valid records must not be reported as 8 accurate extractions. Available source-text fields in six text-layer PDFs compared unchanged. All OCR output remains subject to manual comparison against the original document.

The shared reader supports local English/Russian OCR, rotation attempts, all PDF pages up to the explicit 30-page limit, per-record source-page metadata and skipped-page counts. OCR and uncertain text extraction require human review. A single template rejects multiple records; Tools displays all records without saving them automatically.

The corpus run used the shared JavaScript reader/parser with Poppler and a native Tesseract OEM1 adapter at the PDF/OCR boundaries. It does not establish that Tesseract.js, its workers and WASM succeed inside the user's browser extension. That runtime verification remains separate.

## Automated checks and their limits

After the repository layout cleanup, `node tests/run.js` passed 128 checks, including the regression suites and Chrome/Firefox build generation. The popup suite passed 113 checks. Chromium fixture runs passed 34 workflow checks and 14 page-rate checks; shared-reader behavior tests passed as well. These are recorded test results, not a guarantee about later edits. Run the commands from the repository root.

`node tests/test-workflow.js` and `node tests/test-page-rates.js` exercise real Chromium DOM fixtures; `node tests/test-document-reader.js` exercises the shared reader with mocked PDF/OCR boundaries.

These tests cover parsing, validation, previews, group confirmation/cancellation, popup callbacks, injection logic and operator-scoped conversion. Fixtures and mocks do not prove live login, live field layouts, OCR quality, native Firefox behavior or browser-extension permissions on every operator.

README screenshots show the real popup and editable-preview markup/styles in isolated local Chromium, with mocked browser APIs and recognition output. They use synthetic data and are not evidence of an authenticated session or actual OCR accuracy.

## Remaining production verification

- Kompastour authenticated browser verification is blocked at the browser extension UI; successful login was not established.
- End-to-end authenticated booking-form filling remains unverified across operators. No actual booking submission is part of this check.
- FUN&SUN anonymous rate access returned HTTP 403; authenticated page extraction needs verification.
- Actual Tesseract.js browser-extension runtime and native Firefox OCR remain unverified. The corpus exposed rotated-PDF failure, partial JPEG recognition and OCR name discrepancies requiring correction and manual review.
- Tez and Calipso do not have verified integrations and must not be presented as supported.

Passwords and saved templates reside in local browser-profile storage without additional application-level encryption. Their persistence requires an explicit save; use a private, access-controlled profile.

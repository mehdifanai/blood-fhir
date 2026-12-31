# Changelog

All notable changes to `blood-fhir` are documented in this file.

## [Unreleased]

### Added
- `deidentify.blood`: Drops `_`-prefixed primitive-extension siblings of redacted/omitted PII fields (`_display` on non-`Coding` objects, `_authorString`, `_birthDate`, `_text`, `_conclusion`, `_valueString`, `_family`, `_given`, `_prefix`, `_suffix`, `_value`, `_line`, `_city`, `_district`, `_postalCode`, `_url`, `_reference`, `_title`, `_ifNoneExist`, `_ifModifiedSince`, `_subscriberId`, `_serialNumber`, `_carrierHRF`, `_carrierAIDC`, `_fullUrl`, `_div`) with audit entries while preserving clinical `Coding._display` and empty-container pruning.
- `validator.blood`: Accepts LOINC Part codes (`LP<digits>-<digit>`), downgrades UCUM `Quantity` missing `code` from `error` to `warning`, and accepts extension-only `CodeableConcept` entries (e.g., `data-absent-reason`).
- `fhir_tests.blood` / `bench/verify_wasm.mjs`: Added regression tests and WASM probes (`55` Blood tests, `36` WASM checks).

### Fixed
- Replaced literal `&gt; 89` entities inside Markdown backtick spans with `> 89`.

## [0.9.1] - 2026-12-31

### Changed
- Removed committed `docs/blood_fhir.wasm` binary from Git tracking and ignored `.blood-db/` and `*.wasm` so the repository stays pure-source (clearing the `NATIVE_BINARY_COMMITTED` scanner finding).
- Built and verified `blood_fhir.wasm` fresh from source in GitHub Pages (`pages.yml`), CI (`ci.yml`, Linux `wasm32` build + benchmark), and Releases (`release.yml`).
- Unified `release.yml` onto the two-job SHA-pinned matrix publishing `blood-fhir-cli-linux-x64`, `blood-fhir-cli-macos-arm64`, `blood_fhir.wasm`, and per-platform `SHA256SUMS-*.txt` checksums.
- Updated `README.md` WASM badge link and build instructions to reference the live playground and freshly built `blood_fhir.wasm`.

## [0.9.0] - 2026-12-31

### Added
- **Zero-Capability Core (`caps: []`, Blood `v0.0.28`):**
  - `validator.blood`: Single-pass HL7 FHIR R4 validator for `Patient`, `Observation`, `Condition`, `MedicationRequest`, `DiagnosticReport`, and `Bundle` respecting official R4 cardinalities (`0..1` optional `Observation.subject`, `DiagnosticReport.subject`, `Condition.code`; `Reference` with `reference`, `identifier`, and/or `display`), strict R4 `instant` checks (`Bundle.timestamp`, `Observation.issued`, `Observation.effectiveInstant`, `DiagnosticReport.issued`, `meta.lastUpdated`), display-only `Coding` warning conformance, conditional references (`ResourceType?query`) in `transaction`/`batch` Bundles, clinical coding system validation (`LOINC`, `SNOMED CT`, `RxNorm`, `UCUM`, HL7 terminology), `64`-level nesting depth guard, strict RFC 8259 trailing-token rejection, two-pass cross-resource `Bundle.entry` reference checks (`error` on `document`/`message`/`collection`, `warning` on `searchset`/`history`/`batch`/`transaction`), and structured `OperationOutcome`-style JSON output.
  - `dates.blood`: Byte-level UTF-8-safe ISO-8601 `date` / `dateTime` / `instant` validator with Gregorian leap-year calendar bounds and leap-year-safe civil date shifting (`shift_iso8601_date`).
  - `deidentify.blood`: Structural fail-closed HIPAA Safe Harbor (45 CFR &sect;164.514(b)(2)) streaming JSON transformer with explicit `64`-level nesting depth guard (`MAX_JSON_DEPTH`), covering `contained[]`, `Person`, `Organization.contact[]`, `Bundle.link[].url`, `?query` parameters on `url`, and `ifNoneExist`; shape-based `.display` scrubbing on all non-`Coding` objects (preserving valid FHIR R4 on display-only References via `"[REDACTED]"`); `patient-mothersMaidenName`/`valueHumanName`/`valueContactPoint` extension filtering; Bundle `fullUrl` pre-scan mapping internal absolute `Reference.reference`/`fullUrl` URLs to consistent per-document RFC 4122 v4 `urn:uuid:...` while dropping external/conditional `Reference.reference` values with valid `"[REDACTED]"` display; type-agnostic `address`/`valueAddress`/`*Address` (`locationAddress`) scrubbing with `address.extension`, `_`-prefixed address primitive extensions, `Location.position`, and all 17 official HHS `< 20,000`-population 3-digit ZIP prefixes mapped to `"000"`; type-agnostic `identifier`/`valueIdentifier`/`*Identifier` (objects, arrays, and string/number/bool scalars, plus `_`-prefixed sibling extensions), `Coverage.subscriberId`, `Device.serialNumber`, `udiCarrier`, and `signature` block removal (`SH-03/16`) with secret-free literal `"[REDACTED]"` default and opt-in caller-keyed SHA-256 pseudonymization; fail-closed ISO-8601 date generalization across strings and arrays + clean omission of optional R4 `instant` fields (`timestamp`, `issued`, `lastUpdated`, `lastModified`, `ifModifiedSince`, and all `*Instant` such as `effectiveInstant`/`valueInstant`) in `YearOnly` mode (`SH-03-INSTANT`) + empty `{}`/`[]` container pruning + embedded ISO (including `YYYY-MM-DDThh:mmZ`) and US date scrubbing in free text; configurable age `> 89` (`reference_year - 90`) capping across `birthDate`, **all** clinical dates (both `YearOnly` and `DateShift`), `*Age`, and `*Range`; strict-mode valid redacted XHTML for `text.div` (vs pattern-scrubbed research mode preserving `http://www.w3.org/1999/xhtml`), `*Attachment` / `Media.content` / `url`+`title` Attachment scrubbing, `authorString` removal, strict trailing-token rejection, and structured Redaction Audit Ledger.
  - `lib.blood`: Pure compile-time algebraic effect services `DeidPolicyCap` and `AuditCap` with built-in layers `SafeHarborStrictPolicy`, `SafeHarborRefYearPolicy`, `KeyedSafeHarborPolicy`, `ResearchYearOnlyPolicy`, `ResearchRefYearPolicy`, `DateShiftPolicy`, `CollectingAuditCap`, and `NoopAuditCap`, plus 4 `blood bench` benchmarks.
  - `wasm_bridge.blood`: Zero-import WASM C-ABI exports `fhir_validate(input, out)` and `fhir_deidentify(input, mode, ref_year, out)` (`110.6 KiB` Brotli / `113,213 B`, `139.6 KiB` Gzip / `142,998 B`, `335.1 KiB` raw / `343,111 B`, `0` host imports).
- **Verification &amp; Randomized Property Checks (`fhir_tests.blood`):**
  - 53 tests including 3 randomized `pkg/verify` property checks (500 trials) plus regression tests for all Round-1..7 P0/P1 findings (`reference_year - 90` capping across all clinical dates in `YearOnly` &amp; `DateShift`, `*Instant` omission &amp; strict validation, `*Attachment` / `Media.content` / `url`+`title`, `lastModified`/`ifModifiedSince`/`signature` omission, empty `{}`/`[]` container pruning, type-agnostic numeric/bare scalar identifiers &amp; addresses, `YYYY-MM-DDThh:mmZ` free-text dates, internal vs external Bundle `fullUrl` reference handling, display-only `Coding` warnings, conditional references in `transaction`/`batch` Bundles, and 120-level JSON depth-guard handling without WASM traps).
- **Native CLI (`examples/fhir_cli.blood`):**
  - Separate workspace member (`examples/package.blood`) with explicit `[.Fs, .Stdio, .Env]` host capabilities supporting `validate`, `deidentify` (exiting non-zero on JSON error), `--research`, `--ref-year YYYY`, `BLOOD_FHIR_SALT_KEY` env var, and `--salt-key SECRET`.
- **Fair Peer Benchmarks (`bench/`):**
  - Identical 1,900-byte synthetic 4-resource `Bundle` harness across Blood Native (`-O3`), Blood WASM (`--opt z`), Node.js `v24.24.0`, and Python `3.15.3`.
- **Interactive Client-Side Playground (`docs/`):**
  - Pure-vector Blood-crimson brand SVGs, Dark/Light accessible UI passing `impeccable detect` and `axe-core` WCAG AA with 0 issues, live WASM execution of `fhir_validate` and `fhir_deidentify`, Redaction Audit Ledger table, live in-browser benchmark, and copyable zero-import JS embed.

# Architecture (`blood-fhir` v0.9.0)

`blood-fhir` separates pure clinical validation and HIPAA Safe Harbor de-identification logic from all host I/O using Blood's workspace capability boundaries and compile-time algebraic effects.

## 1. Workspace &amp; Capability Split

| Workspace Member | Manifest | Capabilities | Role |
| --- | --- | --- | --- |
| `blood_fhir` | `package.blood` | `caps: []` | Pure FHIR R4 validator, Safe Harbor de-identifier, ISO-8601 engine, algebraic effects, WASM bridge |
| `blood_fhir_cli` | `examples/package.blood` | `caps: [.Fs, .Stdio, .Env]` | Thin CLI shell reading files/stdin and calling `blood_fhir` |

Because `blood_fhir` declares `caps: []`, the Blood typechecker statically prevents any function in the core library or WASM bridge from invoking host filesystem, network, process, environment, clock, or stdio services.

## 2. Module Map

- **`lib.blood`**: Public domain types (`ValidationResult`, `ValidationIssue`, `AuditEntry`, `DateMode`), algebraic effect services (`DeidPolicyCap`, `AuditCap`), built-in layers (`SafeHarborStrictPolicy`, `SafeHarborRefYearPolicy`, `KeyedSafeHarborPolicy`, `ResearchYearOnlyPolicy`, `ResearchRefYearPolicy`, `DateShiftPolicy`, `CollectingAuditCap`, `NoopAuditCap`), top-level entrypoints, and `blood bench` suites.
- **`dates.blood`**: Zero-allocation byte-level ASCII parser (`parse_iso8601_date_bytes`) for FHIR R4 ISO-8601 `date` (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`) and `dateTime` (`YYYY-MM-DDThh:mm:ss(.fff)?(Z|[+-]hh:mm)`), safe on arbitrary non-ASCII UTF-8 strings without slicing on invalid boundaries, plus Gregorian leap-year rules and Howard Hinnant civil-day arithmetic for calendar date shifting.
- **`validator.blood`**: Strict RFC 8259 parser (rejecting trailing non-whitespace tokens via `Cursor.skip_value()` + `Cursor.at_end()`) and single-pass `std.json.Cursor` validators for `Patient`, `Observation`, `Condition`, `MedicationRequest`, `DiagnosticReport`, and `Bundle` aligned with official HL7 FHIR R4 cardinalities. `Bundle` validation uses a two-pass scan over `Bundle.entry`: pass 1 indexes every `fullUrl` and `{resourceType}/{id}`; pass 2 validates each resource and flags unresolved references (`error` in `document`/`message`/`collection`, `warning` in `searchset`/`history`/`batch`/`transaction`).
- **`deidentify.blood`**: Structural fail-closed streaming `std.json.Cursor` emitter with explicit `64`-level nesting depth guard (`MAX_JSON_DEPTH`), writing scrubbed JSON directly into `std.bytes.Bytes` while pushing field-level redactions to `AuditCap` and pruning any child object (`{}`) or array (`[]`) emptied by redaction. Inspects every JSON object and array element across structured clinical resources (covering `contained[]`, `Person`, `Organization.contact[]`, `Bundle.link[].url`, `signature` blocks, shape-based non-`Coding` `.display` stripping, `*Attachment` / `Media.content` / `url`+`title` Attachment scrubbing, type-agnostic `address`/`valueAddress`/`*Address` with `geolocation` and `_`-prefixed primitive extensions removed, `Location.position`, `patient-mothersMaidenName`/`valueHumanName`/`valueContactPoint` extensions, type-agnostic `identifier`/`valueIdentifier`/`*Identifier` scrubbing, fail-closed ISO-8601 date detection across strings and arrays, clean omission of optional R4 `instant` fields `timestamp`/`issued`/`lastUpdated`/`lastModified`/`ifModifiedSince` in `YearOnly` mode, `*Age`/`*Range > 89` capping, and strict-mode redacted XHTML / research-mode free-text scanning). Non-core R4 resources such as `Appointment`, `Provenance`, or `AuditEvent` receive best-effort structural scrubbing until full resource-specific coverage in `v1.0`. Maintains a per-document `DeidContext` `bundle_full_urls` set + URL map translating internal Bundle `fullUrl` and matching `Reference.reference` HTTP(S) URLs to consistent RFC 4122 v4 `urn:uuid:...` identifiers while dropping external/conditional `Reference.reference` values with valid `"[REDACTED]"` display so de-identified Bundles pass `fhir_validate`. Defaults to secret-free literal `"[REDACTED]"` for identifiers (zero hardcoded public salt); deterministic SHA-256 pseudonymization (`PSEUDO-<16hex>`) activates only when the caller passes a managed secret key via `DeidPolicyCap.pseudonym_salt()`.
- **`wasm_bridge.blood`**: Exports `@export("fhir_validate")(input, out) -> i32` and `@export("fhir_deidentify")(input, mode, ref_year, out) -> i32` using Blood's linear-memory slice ABI (negative return value requests a larger output buffer of `-ret` bytes; `ref_year == 0` defaults safely to `2027`).

## 3. Compile-Time Algebraic Effects

```blood
pub service DeidPolicyCap {
    fn mode_name() -> str
    fn date_mode() -> DateMode
    fn reference_year() -> u64
    fn strict_mode() -> bool
    fn pseudonym_salt() -> str
}

pub service AuditCap {
    fn record(entry: AuditEntry)
    fn snapshot() -> Vec<AuditEntry>
    fn count() -> u64
    fn clear()
}
```

- `CollectingAuditCap` stores audit records in a layer-scoped `std.sync.Shared<std.sync.Mutex<Vec<AuditEntry>>>` released via `defer` when `provide` exits — zero global state and zero host imports in WASM.
- `NoopAuditCap` compiles away ledger collection for batch pipelines that do not require an audit trail.

## 4. Verification Strategy

1. **Unit &amp; Regression Tests (`fhir_tests.blood`):** 55 tests covering all 6 core FHIR R4 resource types, R4 optional cardinalities, strict `instant` validation (`Bundle.timestamp`, `Observation.issued`, `Observation.effectiveInstant`, `DiagnosticReport.issued`, `meta.lastUpdated`), LOINC Part codes (`LP...`), UCUM missing-`code` warnings, extension-only `CodeableConcept` entries, display-only `Coding` warnings, conditional references in `transaction`/`batch` Bundles, non-ASCII UTF-8 dates, trailing JSON tokens, 120-level deeply nested JSON depth-guard handling, query-string &amp; `ifNoneExist` scrubbing, `lastModified`/`ifModifiedSince`/`*Instant`/`signature` omission, empty `{}`/`[]` container pruning, `_`-prefixed PII primitive-extension sibling removal (`_display`, `_authorString`, `_birthDate`, `_text`, `_conclusion`, `_valueString`, etc.), universal `reference_year - 90` capping across all clinical dates in `YearOnly` &amp; `DateShift`, strict redacted `text.div` XHTML vs research narrative scrubbing, embedded ISO (including `YYYY-MM-DDThh:mmZ`) &amp; US dates in free text, fail-closed dates/arrays, type-agnostic `*Identifier`/`valueIdentifier`/`_value`/UDI across strings/numbers/booleans, shape-based non-`Coding` `.display` preserving valid FHIR R4 on display-only References, internal vs external Bundle `fullUrl` reference mapping, `*Address` + geolocation + `_line` extensions, `mothersMaidenName`, `*Attachment` / `Media.content` / `url`+`title` Attachments, `Bundle.link[].url`, `authorString`, `*Age`/`*Range > 89`, all 17 HHS `< 20,000`-population 3-digit ZIP prefixes, compact `(NNN)NNN-NNNN` phone redaction, and secret-free defaults vs keyed pseudonymization.
2. **Randomized `pkg/verify` Property Checks (`fhir_tests.blood`):** 500 seeded trials checking zero PII/low-pop ZIP/geolocation/mothersMaidenName/attachment leakage, post-de-id Bundle validation, age `> 89` capping across reference years, and ISO-8601 calendar bounds.
3. **Zero-Import WASM Verification (`bench/verify_wasm.mjs`):** Asserts `WebAssembly.Module.imports(mod).length === 0` and validates both C-ABI exports across 36 clinical, UTF-8, trailing-token, depth-guard, query-string, narrative, URL-mapping, strict-`*Instant`, universal age-`> 89` date capping, `*Attachment`, empty-container pruning, `_`-prefixed primitive-extension sibling scrubbing, LOINC `LP` / UCUM / extension-only `CodeableConcept`, type-agnostic scalar, and reference-year checks.

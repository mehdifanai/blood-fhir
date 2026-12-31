# Security Policy

## Scope &amp; Clinical Privacy Disclaimer

`blood-fhir` implements HL7 FHIR R4 structural/value-set validation and automated HIPAA Safe Harbor (45 CFR &sect;164.514(b)(2)) de-identification rules in a compile-time zero-capability (`caps: []`) Blood core and a `0`-import WebAssembly module.

**Important:** Automated Safe Harbor de-identification software is a technical safeguard, **not** a substitute for institutional HIPAA legal review, Business Associate Agreements (BAAs), or expert determination under 45 CFR &sect;164.514(b)(1).

### Narrative (`text.div`), Free-Text Pattern Boundaries &amp; Scoped Pseudonyms
- **Strict Mode (`SafeHarborStrictPolicy`, WASM mode `0`):** Replaces `text.div` completely with valid redacted FHIR R4 XHTML (`<div xmlns="http://www.w3.org/1999/xhtml">[REDACTED]</div>`) so auto-generated narrative HTML cannot leak unredacted prose names, dates, or identifiers.
- **Research Mode (`ResearchYearOnlyPolicy`, WASM mode `1`):** Retains narrative structure and runs deterministic pattern scanning over `text.div` while preserving the canonical `http://www.w3.org/1999/xhtml` namespace.
- **Free-Text Pattern Boundaries:** Deterministic free-text scanning (`redact_free_text`) covers SSNs (`NNN-NN-NNNN`), email addresses, North American phone formats (`(NNN) NNN-NNNN`, `(NNN)NNN-NNNN`, `NNN-NNN-NNNN`, `+1-...`, `NNN-NNNN`), HTTP(S) URLs, IPv4 addresses, ISO-8601 dates/dateTimes (`YYYY-MM-DD`, `YYYY-MM-DDThh:mm(:ss(.fff)?)?(Z|[+-]hh:mm)?`), and US calendar dates (`M/D/YYYY`, `MM/DD/YYYY`). It does **not** perform NLP entity recognition and cannot guarantee removal of arbitrary unstructured prose identifiers (such as free-text person names, non-North-American phones, street names, or unlabeled MRNs inside clinical notes).
- **Secret-Free Default &amp; Per-Document UUID Scope:** Identifiers default to literal `"[REDACTED]"` with zero hardcoded public salt, and secret-free per-document RFC 4122 `urn:uuid:...` replacements for internal Bundle `fullUrl`/`reference` links are derived from a per-document counter — **do not merge de-identified outputs across separate runs** without supplying a caller-managed secret key (`KeyedSafeHarborPolicy` or CLI `BLOOD_FHIR_SALT_KEY` / `--salt-key`).

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.9.x` | Yes |

## Reporting a Vulnerability or PII Leakage Bug

Please do **not** open a public GitHub issue for security vulnerabilities or Safe Harbor leakage bugs. Instead, report privately via **GitHub Security Advisories** (`https://github.com/mehdifanai/blood-fhir/security/advisories/new`) using **100% synthetic reproduction payloads** (never real patient data).

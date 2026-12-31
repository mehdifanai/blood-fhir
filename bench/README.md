# Benchmarks & Methodology (`blood-fhir` v0.9.0)

All benchmarks execute on **100% synthetic HL7 FHIR R4 fixtures** (`bench/fixtures/synthetic_bundle.json`, `1,900` bytes: 4-resource `Bundle` containing an age-92 `Patient` with `< 20,000`-population ZIP `03601` + synthetic SSN/MRN/email/phone, a LOINC HbA1c `Observation`, a SNOMED T2DM `Condition`, and an RxNorm Metformin `MedicationRequest`).

## Workload & Scope Transparency

- **`blood-fhir` (Blood Native &amp; Blood WASM):** Executes the full recursive fail-closed engine, including the iterative `64`-level JSON nesting depth guard (`MAX_JSON_DEPTH`), strict RFC 8259 trailing-token rejection, full-object `contained[]`/non-`Coding` `.display`/`Attachment`/`_`-prefixed address extension/fail-closed ISO-8601 date &amp; string-array scanning, per-document RFC 4122 v4 `urn:uuid:...` URL mapping, and Redaction Audit Ledger generation.
- **Node.js &amp; Python Comparison Peers (`bench/peer_node.mjs`, `bench/peer_py.py`):** Lightweight single-file scripts implementing the core benchmark workload (FHIR R4 validation of the 4 Bundle resources + Safe Harbor scrubbing of the benchmark Patient/Bundle fields + audit ledger) on the identical JSON payload for order-of-magnitude runtime comparison.

## Measured Results (`Windows x64`, Blood `v0.0.28`)

| Runtime / Target | Validate Bundle (median) | Validate Throughput | De-Identify Safe Harbor (median) | De-Identify Throughput | Footprint / Sandbox |
| --- | ---: | ---: | ---: | ---: | --- |
| **Blood Native (`-O3`, `blood bench`)** | 12.36 µs | 80,880 ops/s | 29.98 µs | 33,354 ops/s | `caps: []`, **4.9 MiB** peak RSS |
| **Node.js `v24.24.0` (V8 JIT)** | **5.97 µs** | **167,426 ops/s** | **12.56 µs** | **79,623 ops/s** | Core benchmark peer (full host runtime) |
| **Python `3.15.3` (stdlib)** | 19.23 µs | 51,990 ops/s | 43.58 µs | 22,947 ops/s | Core benchmark peer (full host runtime) |
| **Blood WASM (`--opt z --lto full`)** | 20.77 µs | 48,139 ops/s | 55.35 µs | 18,067 ops/s | **`0` host imports**, `110.6 KiB` Brotli |

### Single-Resource Native (`blood bench`, `-O3`)

| Benchmark | Median | p95 | Throughput | Peak RSS |
| --- | ---: | ---: | ---: | ---: |
| `blood_fhir.bench_validate_patient` | **1.47 µs** | 1.50 µs | **679,117 ops/s** | 4.7 MiB |
| `blood_fhir.bench_deidentify_patient` | **4.88 µs** | 5.81 µs | **204,771 ops/s** | 4.9 MiB |
| `blood_fhir.bench_validate_bundle` | **12.36 µs** | 13.07 µs | **80,880 ops/s** | 4.8 MiB |
| `blood_fhir.bench_deidentify_bundle` | **29.98 µs** | 30.86 µs | **33,354 ops/s** | 4.9 MiB |

### Honest Tradeoffs

- **Native Blood vs Python &amp; V8:** Even while executing the full fail-closed engine (`MAX_JSON_DEPTH = 64` pre-check, full-document RFC 8259 trailing-token check, Bundle `fullUrl` pre-scan + per-document UUID URL map, empty-container `{}`/`[]` pruning, fail-closed string-array date/PII scan, strict `*Instant` handling, universal age `&gt; 89` date capping, query-string &amp; strict narrative scrubbing), Native Blood (`-O3`, `caps: []`, `4.9 MiB` RSS) runs `1.56×` faster than Python 3.15 on Bundle validation and `1.45×` faster on Safe Harbor de-identification (`1.47 µs` / `679k ops/s` on single-patient validation). Node.js V8's C++ SIMD `JSON.parse` running the lighter core peer script is faster (`5.97 µs` / `12.56 µs`) while requiring the full V8 host runtime without compile-time capability isolation.
- **Size-Optimized WASM (`--opt z`):** Compiled for minimal binary size (`113,213 B` / `110.6 KiB` Brotli, `142,998 B` / `139.6 KiB` Gzip, `343,111 B` / `335.1 KiB` raw) with `0` host imports, `blood_fhir.wasm` executes the full fail-closed engine at near-parity with native Python on validation (`20.77 µs` vs `19.23 µs`) and `55.35 µs` on full fail-closed Safe Harbor de-identification while requiring zero host runtime imports.

## Reproduce Locally

```bash
blood bench --samples 20
node bench/verify_wasm.mjs docs/blood_fhir.wasm
node bench/bench_wasm.mjs docs/blood_fhir.wasm bench/fixtures/synthetic_bundle.json 10000
node bench/peer_node.mjs bench/fixtures/synthetic_bundle.json 10000
python3 bench/peer_py.py bench/fixtures/synthetic_bundle.json 6000
```

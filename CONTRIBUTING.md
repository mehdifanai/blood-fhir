# Contributing to `blood-fhir`

Thank you for contributing to `blood-fhir`.

## Strict Zero-PHI Rule

All tests, examples, benchmarks, issues, and pull requests **must use 100% synthetic, fictional HL7 FHIR R4 fixtures** (for example, `"Jane Synthetic"`, `"555-0100"`, `"900-12-3456"`, `"example.org"`). Never commit or paste real clinical or patient data.

## Core Invariants

1. **Zero host capabilities on core (`package.blood`):** `caps: []` must remain empty on `blood_fhir`. Any CLI/filesystem/stdio wrapper belongs in `examples/` as a separate workspace member (`examples/package.blood`).
2. **Zero-import WebAssembly:** `blood_fhir.wasm` (built fresh in CI/Pages and published on Releases) must export `fhir_validate` and `fhir_deidentify` with `0` host imports.
3. **Zero lint findings & green tests:** Before opening a PR, run:

```bash
blood check --all-errors
blood lint
blood test
blood build blood_fhir --opt z --lto full --target wasm32-unknown-unknown --emit cdylib -o blood_fhir.wasm
node bench/verify_wasm.mjs blood_fhir.wasm
```

## Pull Request Workflow

1. Branch from `main` using a descriptive branch name (`feat/...`, `fix/...`, `docs/...`).
2. Add unit tests or randomized `verify.property` checks in `fhir_tests.blood` covering every behavioral change.
3. Open a pull request targeting `main` with a concise summary of the change and verification output.

#!/usr/bin/env node
/**
 * Verifies the zero-import WASM module (`docs/blood_fhir.wasm`) exports
 * `fhir_validate` and `fhir_deidentify` and passes clinical R4 + Safe Harbor + UTF-8 safety checks.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const wasmPath = path.resolve(process.argv[2] || path.join(import.meta.dirname, "..", "docs", "blood_fhir.wasm"));
const bytes = fs.readFileSync(wasmPath);
const mod = await WebAssembly.compile(bytes);
const imports = WebAssembly.Module.imports(mod);
if (imports.length !== 0) {
  throw new Error(`Expected 0 WASM host imports, got ${imports.length}: ${JSON.stringify(imports)}`);
}

const inst = await WebAssembly.instantiate(mod, {});
inst.exports.__wasm_call_ctors?.();
const { memory, blood_alloc, blood_free, fhir_validate, fhir_deidentify } = inst.exports;
if (typeof fhir_validate !== "function" || typeof fhir_deidentify !== "function") {
  throw new Error("Missing fhir_validate or fhir_deidentify export");
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function callValidate(payload) {
  const raw = typeof payload === "string" ? payload : JSON.stringify(payload);
  const inBytes = enc.encode(raw);
  const inPtr = blood_alloc(inBytes.length || 1, 16) >>> 0;
  let outCap = 8192;
  let outPtr = blood_alloc(outCap, 16) >>> 0;
  new Uint8Array(memory.buffer).set(inBytes, inPtr);
  let n = fhir_validate(inPtr, inBytes.length, outPtr, outCap);
  if (n < 0) {
    blood_free(outPtr, outCap);
    outCap = -n + 64;
    outPtr = blood_alloc(outCap, 16) >>> 0;
    n = fhir_validate(inPtr, inBytes.length, outPtr, outCap);
  }
  const text = n > 0 ? dec.decode(new Uint8Array(memory.buffer, outPtr, n)) : "";
  blood_free(inPtr, inBytes.length || 1);
  blood_free(outPtr, outCap);
  return JSON.parse(text);
}

function callDeidentify(payload, mode = 0, refYear = 0) {
  const raw = typeof payload === "string" ? payload : JSON.stringify(payload);
  const inBytes = enc.encode(raw);
  const inPtr = blood_alloc(inBytes.length || 1, 16) >>> 0;
  let outCap = 8192;
  let outPtr = blood_alloc(outCap, 16) >>> 0;
  new Uint8Array(memory.buffer).set(inBytes, inPtr);
  let n = fhir_deidentify(inPtr, inBytes.length, mode, refYear, outPtr, outCap);
  if (n < 0) {
    blood_free(outPtr, outCap);
    outCap = -n + 64;
    outPtr = blood_alloc(outCap, 16) >>> 0;
    n = fhir_deidentify(inPtr, inBytes.length, mode, refYear, outPtr, outCap);
  }
  const text = n > 0 ? dec.decode(new Uint8Array(memory.buffer, outPtr, n)) : "";
  blood_free(inPtr, inBytes.length || 1);
  blood_free(outPtr, outCap);
  return JSON.parse(text);
}

const synthPatient = {
  resourceType: "Patient",
  id: "pat-synth-01",
  active: true,
  identifier: [
    { system: "http://hl7.org/fhir/sid/us-ssn", value: "900-12-3456" },
    { system: "http://example.org/mrn", value: "MRN-884210", period: { start: "2020-04-15" } },
  ],
  name: [{ use: "official", family: "Synthetic", given: ["Jane"] }],
  telecom: [
    { system: "phone", value: "555-0100" },
    { system: "email", value: "jane.synthetic@example.org" },
  ],
  gender: "female",
  birthDate: "1934-05-14",
  address: [{ line: ["742 Evergreen Synthetic Ln"], city: "Faketown", state: "NH", postalCode: "03601" }],
  photo: [{ contentType: "image/png", url: "https://example.org/photo.png" }],
  contact: [{ name: { family: "Contact", given: ["Alex"] }, telecom: [{ system: "phone", value: "555-0144" }] }],
  text: {
    status: "generated",
    div: "<div>Call (402)555-0199 or email jane.synthetic@example.org. SSN 900-12-3456. Portal https://portal.example.org/p/1 IP 192.0.2.44</div>",
  },
};

const invalidBundle = {
  resourceType: "Bundle",
  type: "document",
  entry: [
    {
      resource: {
        resourceType: "Observation",
        status: "bogus-status",
        code: { coding: [{ system: "http://loinc.org", code: "BADCODE" }] },
        subject: { reference: "Patient/missing" },
        effectiveDateTime: "2025-02-29",
      },
    },
  ],
};

const utf8BadDateObs = {
  resourceType: "Observation",
  status: "final",
  code: { coding: [{ system: "http://loinc.org", code: "4548-4" }] },
  effectiveDateTime: "2025-01-0€€€€€€€",
};

const valPat = callValidate(synthPatient);
const valBad = callValidate(invalidBundle);
const valUtf8 = callValidate(utf8BadDateObs);
const valTrailing = callValidate('{"resourceType":"Patient"} garbage');
const deidDefault = callDeidentify(synthPatient, 0, 0);
const deid2025 = callDeidentify(synthPatient, 0, 2025);
const deidStr = JSON.stringify(deidDefault.resource);
const valAfterDeid = callValidate(deidDefault.resource);

// Round-2 P1 WASM probes
const p1Bundle = {
  resourceType: "Bundle",
  type: "document",
  entry: [
    {
      fullUrl: "https://ehr.example.org/fhir/Patient/p1",
      resource: {
        resourceType: "Patient",
        id: "p1",
        gender: "female",
        birthDate: "1934-05-14",
        extension: [
          { url: "http://hl7.org/fhir/StructureDefinition/patient-mothersMaidenName", valueString: "Fakemaiden" },
        ],
        address: [
          {
            state: "VT",
            postalCode: "03601",
            extension: [
              {
                url: "http://hl7.org/fhir/StructureDefinition/geolocation",
                extension: [{ url: "latitude", valueDecimal: 43.123456 }],
              },
            ],
          },
        ],
      },
    },
    {
      fullUrl: "https://ehr.example.org/fhir/DiagnosticReport/dr1",
      resource: {
        resourceType: "DiagnosticReport",
        id: "dr1",
        status: "final",
        code: { coding: [{ system: "http://loinc.org", code: "24323-8" }] },
        subject: { reference: "https://ehr.example.org/fhir/Patient/p1", display: "Jane Synthetic" },
        performer: [{ display: "Dr. Alex Fakename" }],
        conclusion: "Call (402)555-0199 or email dr@example.org",
        presentedForm: [{ contentType: "application/pdf", title: "Jane Report.pdf", data: "RkFLRQ==" }],
      },
    },
  ],
};
const deidP1 = callDeidentify(p1Bundle, 0, 2027);
const deidP1Str = JSON.stringify(deidP1.resource);
const valP1AfterDeid = callValidate(deidP1.resource);

// Round-3 structural fail-closed WASM probes (all 7 P1s + 120-level nesting guard)
const r3Bundle = {
  resourceType: "Bundle",
  type: "searchset",
  link: [{ relation: "self", url: "https://ehr.example.org/fhir/Patient?name=Jane&birthdate=1934-05-14" }],
  entry: [
    {
      resource: {
        resourceType: "ImagingStudy",
        id: "img-1",
        started: "2026-04-12T15:30:00Z",
      },
    },
    {
      resource: {
        resourceType: "Consent",
        id: "con-1",
        dateTime: "2026-02-18",
      },
    },
    {
      resource: {
        resourceType: "MedicationRequest",
        id: "mr-1",
        status: "active",
        intent: "order",
        dosageInstruction: [{ timing: { event: ["2026-05-01T08:00:00Z"] } }],
      },
    },
    {
      resource: {
        resourceType: "Specimen",
        id: "sp-1",
        accessionIdentifier: { system: "http://lab.example.org/acc", value: "ACC-771234" },
      },
    },
    {
      resource: {
        resourceType: "Coverage",
        id: "cov-1",
        beneficiary: { display: "Jane Beneficiary" },
        type: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ActCode", code: "HIP", display: "health plan" }] },
      },
    },
    {
      resource: {
        resourceType: "DocumentReference",
        id: "dr-att",
        content: [{ attachment: { title: "Jane Scan.pdf", data: "JVBERi0xLjQK", url: "https://files.example.org/1.pdf" } }],
      },
    },
    {
      resource: {
        resourceType: "Patient",
        id: "p-r3",
        address: [{ state: "NH", postalCode: "03601", _line: [{ extension: [{ url: "http://hl7.org/fhir/StructureDefinition/iso21090-ADXP-streetName", valueString: "Hidden Street" }] }] }],
        text: { status: "generated", div: '<div xmlns="http://www.w3.org/1999/xhtml">Note https://portal.example.org/p/1</div>' },
        extension: [{ url: "http://example.org/ext/id", valueIdentifier: { value: "EXTID-555" } }],
      },
    },
    {
      resource: {
        resourceType: "Condition",
        id: "c-r3",
        subject: { reference: "Patient/p-r3" },
        onsetAge: { value: 92, unit: "years", code: "a" },
        note: [{ authorString: "Dr. Author Secret", text: "Note" }],
      },
    },
  ],
};
const deidR3 = callDeidentify(r3Bundle, 0, 2027);
const deidR3Str = JSON.stringify(deidR3.resource);
const deep120 = '{"a":'.repeat(120) + "1" + "}".repeat(120);
const valDeep120 = callValidate(deep120);
const deidDeep120 = callDeidentify(deep120, 0, 2027);

// Round-4 WASM probes (query strings, strict text.div, *Address, _value, UDI, signature.data, *Age/*Range, valid display-only ref)
const r4Bundle = {
  resourceType: "Bundle",
  type: "transaction",
  signature: [{ when: "2026-04-01T12:00:00Z", who: { display: "Dr. Signer" }, data: "U0lHTkFUVVJF" }],
  entry: [
    {
      request: {
        method: "POST",
        url: "Patient?identifier=MRN-884210&birthdate=1934-05-14",
        ifNoneExist: "identifier=MRN-884210",
      },
      resource: {
        resourceType: "Observation",
        id: "o-disp",
        status: "final",
        code: { coding: [{ system: "http://loinc.org", code: "4548-4" }] },
        subject: { display: "Jane DisplayOnly" },
        note: [{ text: "Seen 2026-04-15 and 05/14/1934" }],
      },
    },
    {
      resource: {
        resourceType: "Claim",
        id: "clm-1",
        accident: { locationAddress: { line: ["12 Crash Ln"], state: "NH", postalCode: "03601" } },
      },
    },
    {
      resource: {
        resourceType: "Device",
        id: "dev-1",
        distinctIdentifier: "DIST-4422",
        udiCarrier: [{ deviceIdentifier: "UDI-DEV-88", carrierHRF: "(01)00844588003288" }],
      },
    },
    {
      resource: {
        resourceType: "Patient",
        id: "p-r4",
        identifier: [{ value: "MRN-111", _value: { extension: [{ url: "http://hl7.org/fhir/StructureDefinition/rendered-value", valueString: "MRN-RAW-999" }] } }],
        deceasedAge: { value: 93, code: "a" },
        text: { status: "generated", div: '<div xmlns="http://www.w3.org/1999/xhtml">Jane Synthetic prose</div>' },
      },
    },
    {
      resource: {
        resourceType: "Condition",
        id: "c-r4",
        subject: { reference: "Patient?identifier=MRN-884210" },
        onsetRange: { low: { value: 91, code: "a" }, high: { value: 95, code: "a" } },
      },
    },
  ],
};
const deidR4 = callDeidentify(r4Bundle, 0, 2027);
const deidR4Str = JSON.stringify(deidR4.resource);
const valDisplayOnlyObs = callValidate(deidR4.resource.entry[0].resource);

// Round-5 WASM probes (type-agnostic scalars, YYYY-MM-DDThh:mmZ, external vs internal Bundle URLs, strict instant omission/validation, display-only Coding warning, conditional ref)
const r5Bundle = {
  resourceType: "Bundle",
  type: "collection",
  timestamp: "2026-06-15T14:30:00Z",
  entry: [
    {
      fullUrl: "https://ehr.example.org/fhir/Patient/p5",
      resource: {
        resourceType: "Patient",
        id: "p5",
        meta: { lastUpdated: "2026-06-15T14:30:00Z" },
        identifier: [{ system: "http://example.org/mrn", value: 884210 }, "MRN-BARE"],
        address: ["742 Bare St"],
      },
    },
    {
      fullUrl: "https://ehr.example.org/fhir/DiagnosticReport/dr5",
      resource: {
        resourceType: "DiagnosticReport",
        id: "dr5",
        status: "final",
        issued: "2026-06-15T15:00:00Z",
        code: { coding: [{ system: "http://loinc.org", code: "24323-8" }] },
        subject: { reference: "https://ehr.example.org/fhir/Patient/p5" },
        encounter: { reference: "https://external.example.org/fhir/Encounter/ext-77" },
        conclusion: "Collected 2026-04-15T10:30Z.",
      },
    },
  ],
};
const deidR5 = callDeidentify(r5Bundle, 0, 2027);
const deidR5Str = JSON.stringify(deidR5.resource);
const valR5AfterDeid = callValidate(deidR5.resource);
const valBadInstant = callValidate({
  resourceType: "Observation",
  status: "final",
  issued: "2026",
  code: { coding: [{ system: "http://loinc.org", code: "4548-4" }] },
});
const valDisplayCoding = callValidate({
  resourceType: "Observation",
  status: "final",
  code: { coding: [{ display: "Local lab panel" }] },
});
const valTxCondRef = callValidate({
  resourceType: "Bundle",
  type: "transaction",
  entry: [
    {
      resource: {
        resourceType: "Observation",
        status: "final",
        code: { coding: [{ system: "http://loinc.org", code: "4548-4" }] },
        subject: { reference: "Patient?identifier=123" },
      },
    },
  ],
});

// Round-6 WASM probes (*Attachment, Media.content, url+title, lastModified/ifModifiedSince/signature omitted, empty container pruning)
const r6Bundle = {
  resourceType: "Bundle",
  type: "collection",
  signature: [{ when: "2026-04-01T12:00:00Z", who: { display: "Dr. Signer" }, data: "U0lHTkFUVVJF" }],
  entry: [
    {
      request: { method: "POST", url: "Patient", ifModifiedSince: "2026-04-01T12:00:00Z" },
      response: { status: "200 OK", lastModified: "2026-04-01T12:00:00Z" },
      resource: {
        resourceType: "Patient",
        id: "p6",
        meta: { lastUpdated: "2026-04-01T12:00:00Z" },
        gender: "female",
        extension: [{ url: "http://hl7.org/fhir/StructureDefinition/patient-mothersMaidenName", valueString: "MaidenR6" }],
        address: [{ line: ["99 Empty Only St"], city: "Nowhere" }],
      },
    },
    {
      resource: {
        resourceType: "Media",
        id: "m6",
        content: { url: "https://files.example.org/m6.jpg", title: "Jane R6.jpg" },
      },
    },
    {
      resource: {
        resourceType: "Communication",
        id: "c6",
        payload: [{ contentAttachment: { url: "https://files.example.org/c6.pdf", data: "RkFLRQ==", title: "Jane C6.pdf" } }],
      },
    },
    {
      resource: {
        resourceType: "Consent",
        id: "con6",
        sourceAttachment: { url: "https://files.example.org/con6.pdf", data: "Q09OU0VOVA==", title: "Jane Con6.pdf" },
      },
    },
  ],
};
const deidR6 = callDeidentify(r6Bundle, 0, 2027);
const deidR6Str = JSON.stringify(deidR6.resource);
const valR6AfterDeid = callValidate(deidR6.resource);

// Round-7 WASM probes (age > 89 cap on all clinical dates + effectiveInstant/valueInstant omission & strict validation)
const r7Cond = {
  resourceType: "Condition",
  id: "c-r7",
  subject: { reference: "Patient/p1" },
  onsetDateTime: "1934-05-14",
};
const deidR7Cond = callDeidentify(r7Cond, 0, 2027);
const r7Obs = {
  resourceType: "Observation",
  id: "o-r7",
  status: "final",
  code: { coding: [{ system: "http://loinc.org", code: "4548-4" }] },
  effectiveInstant: "2026-04-15T10:30:00Z",
};
const deidR7Obs = callDeidentify(r7Obs, 0, 2027);
const valR7ObsAfter = callValidate(deidR7Obs.resource);
const valR7BadEffInst = callValidate({
  resourceType: "Observation",
  status: "final",
  code: { coding: [{ system: "http://loinc.org", code: "4548-4" }] },
  effectiveInstant: "2026",
});

// Round-8 WASM probes (primitive-extension PII siblings + LOINC LP part code + UCUM no-code warning + extension-only CodeableConcept)
const r8ObsPrim = {
  resourceType: "Observation",
  id: "o-r8",
  status: "final",
  code: {
    coding: [
      {
        system: "http://loinc.org",
        code: "LP12345-6",
        display: "Hemoglobin A1c",
        _display: { extension: [{ url: "http://example.org/ext/lang", valueString: "coding-ext-ok" }] },
      },
    ],
  },
  subject: {
    reference: "Patient/p1",
    _display: { extension: [{ url: "http://example.org/ext/ref", valueString: "Jane Secret PrimExt" }] },
  },
  note: [
    {
      authorString: "Dr. Pat",
      _authorString: { extension: [{ url: "http://example.org/ext/auth", valueString: "Dr. Pat PrimExt" }] },
      text: "Routine",
    },
  ],
  valueQuantity: { value: 6.4, unit: "%", system: "http://unitsofmeasure.org" },
};
const deidR8 = callDeidentify(r8ObsPrim, 0, 2027);
const deidR8Str = JSON.stringify(deidR8.resource);
const valR8LpUcum = callValidate(r8ObsPrim);
const valR8ExtOnlyCode = callValidate({
  resourceType: "Observation",
  status: "final",
  code: {
    extension: [{ url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason", valueCode: "unknown" }],
  },
});

// Regression for PR #3: check every extension entry, not just array presence.
const extensionConcept = (code) => callValidate({ resourceType: "Observation", status: "final", code });
const extensionErrorAt = (result, expression) =>
  !result.valid && result.issue.some((i) => i.severity === "error" && i.expression.includes(expression));
const extensionUrl = "https://example.org/ext";
const validExtension = { url: extensionUrl, valueBoolean: false };
const valExtNull = extensionConcept({ extension: [null] });
const valExtEmptyObject = extensionConcept({ extension: [{}] });
const valExtBadSibling = extensionConcept({ extension: [validExtension, null] });
const valExtWithText = extensionConcept({ text: "present", extension: [42] });
const valExtNested = extensionConcept({ extension: [{ url: extensionUrl, extension: [{ url: "part", valueInteger: 0 }] }] });
const valExtBoth = extensionConcept({ extension: [{ ...validExtension, extension: [{ url: "part", valueInteger: 0 }] }] });

const checks = [
  ["valid_patient_passes", valPat.resourceType === "OperationOutcome" && valPat.valid === true && valPat.errorCount === 0],
  ["invalid_document_bundle_catches_4_errors", valBad.valid === false && valBad.errorCount >= 4],
  ["dangling_ref_detected", valBad.issue.some((i) => i.code === "not-found" && i.diagnostics.includes("Patient/missing"))],
  ["invalid_leap_date_detected", valBad.issue.some((i) => i.diagnostics.includes("2025-02-29"))],
  ["non_ascii_utf8_datetime_no_trap", valUtf8.valid === false && valUtf8.errorCount === 1],
  ["trailing_garbage_rejected", valTrailing.valid === false && valTrailing.errorCount === 1],
  ["deid_strips_name_telecom_photo_contact", !deidDefault.resource.name && !deidDefault.resource.telecom && !deidDefault.resource.photo && !deidDefault.resource.contact],
  ["deid_maps_low_pop_zip_03601_to_000", deidDefault.resource.address?.[0]?.postalCode === "000" && deidDefault.resource.address?.[0]?.state === "NH" && !deidDefault.resource.address?.[0]?.city],
  ["deid_default_ref_year_2027_caps_to_1937", deidDefault.policy?.referenceYear === 2027 && deidDefault.age90PlusRedacted === true && deidDefault.resource.birthDate === "1937"],
  ["deid_explicit_ref_year_2025_caps_to_1935", deid2025.policy?.referenceYear === 2025 && deid2025.resource.birthDate === "1935"],
  ["deid_secret_free_redacted_no_public_salt", !deidStr.includes("PSEUDO-") && deidDefault.resource.identifier?.[1]?.value === "[REDACTED]" && deidDefault.resource.identifier?.[1]?.period?.start === "2020"],
  ["deid_zero_pii_leak_including_compact_phone", !deidStr.includes("900-12-3456") && !deidStr.includes("jane.synthetic@example.org") && !deidStr.includes("742 Evergreen") && !deidStr.includes("(402)") && !deidStr.includes("555-0199") && !deidStr.includes("192.0.2.44")],
  ["deid_emits_audit_ledger", Array.isArray(deidDefault.auditLedger) && deidDefault.redactionCount === deidDefault.auditLedger.length && deidDefault.redactionCount >= 10],
  ["deid_output_still_valid_fhir_r4", valAfterDeid.valid === true && valAfterDeid.errorCount === 0],
  ["p1_display_only_ref_and_mothers_maiden_and_geo_stripped", !deidP1Str.includes("Dr. Alex Fakename") && !deidP1Str.includes("Fakemaiden") && !deidP1Str.includes("43.123456")],
  ["p1_conclusion_and_presentedForm_scrubbed", !deidP1Str.includes("(402)") && !deidP1Str.includes("dr@example.org") && !deidP1Str.includes("RkFLRQ==") && !deidP1Str.includes("Jane Report")],
  ["p1_abs_url_bundle_maps_distinct_uuids_and_validates_cleanly", valP1AfterDeid.valid === true && valP1AfterDeid.errorCount === 0 && deidP1.resource.entry[0].fullUrl !== deidP1.resource.entry[1].fullUrl && deidP1.resource.entry[1].resource.subject.reference === deidP1.resource.entry[0].fullUrl],
  ["r3_dates_everywhere_and_timing_event_array", !deidR3Str.includes("2026-04-12") && !deidR3Str.includes("2026-02-18") && !deidR3Str.includes("2026-05-01")],
  ["r3_accession_and_valueIdentifier_and_coverage_display", !deidR3Str.includes("ACC-771234") && !deidR3Str.includes("EXTID-555") && !deidR3Str.includes("Jane Beneficiary") && deidR3Str.includes("health plan")],
  ["r3_attachment_no_ct_address_underscore_bundle_link_xhtml", !deidR3Str.includes("Jane Scan") && !deidR3Str.includes("JVBERi0xLjQK") && !deidR3Str.includes("Hidden Street") && !deidR3Str.includes("birthdate=1934") && deidR3Str.includes("http://www.w3.org/1999/xhtml") && !deidR3Str.includes("portal.example.org")],
  ["r3_authorString_and_onsetAge_capped", !deidR3Str.includes("Dr. Author Secret") && !deidR3Str.includes('"value":92') && deidR3.age90PlusRedacted === true],
  ["r3_120_level_nesting_clean_error_no_wasm_trap", valDeep120.valid === false && valDeep120.errorCount === 1 && deidDeep120.resource === null && String(deidDeep120.error || "").includes("depth")],
  ["r4_query_strings_and_ifNoneExist_redacted", !deidR4Str.includes("MRN-884210") && !deidR4Str.includes("1934-05-14") && deidR4.resource.entry[0].request.url === "Patient" && deidR4.resource.entry[0].request.ifNoneExist === "[REDACTED]"],
  ["r4_embedded_dates_and_strict_text_div_redacted", !deidR4Str.includes("2026-04-15") && !deidR4Str.includes("05/14/1934") && !deidR4Str.includes("Jane Synthetic prose") && deidR4Str.includes("[REDACTED]</div>")],
  ["r4_locationAddress_identifier_underscore_udi_sig_age_range", !deidR4Str.includes("12 Crash Ln") && !deidR4Str.includes("MRN-RAW-999") && !deidR4Str.includes("DIST-4422") && !deidR4Str.includes("UDI-DEV-88") && !deidR4Str.includes("00844588003288") && !deidR4Str.includes("U0lHTkFUVVJF") && !deidR4Str.includes('"value":93') && !deidR4Str.includes('"value":91') && !deidR4Str.includes('"value":95')],
  ["r4_display_only_reference_remains_valid_fhir_r4", valDisplayOnlyObs.valid === true && valDisplayOnlyObs.errorCount === 0 && deidR4.resource.entry[0].resource.subject.display === "[REDACTED]"],
  ["r5_numeric_and_bare_scalar_identifier_address_redacted", !deidR5Str.includes("884210") && !deidR5Str.includes("MRN-BARE") && !deidR5Str.includes("742 Bare St") && deidR5.resource.entry[0].resource.identifier[0].value === "[REDACTED]"],
  ["r5_iso_datetime_without_seconds_redacted_in_conclusion", !deidR5Str.includes("2026-04-15") && !deidR5Str.includes("10:30Z") && deidR5.resource.entry[1].resource.conclusion === "Collected [REDACTED-DATE]."],
  ["r5_external_bundle_ref_dropped_instant_omitted_and_post_deid_valid", valR5AfterDeid.valid === true && valR5AfterDeid.errorCount === 0 && !("timestamp" in deidR5.resource) && !("issued" in deidR5.resource.entry[1].resource) && !("meta" in deidR5.resource.entry[0].resource) && deidR5.resource.entry[1].resource.encounter.display === "[REDACTED]" && deidR5.resource.entry[1].resource.subject.reference === deidR5.resource.entry[0].fullUrl],
  ["r5_strict_instant_and_display_coding_and_tx_conditional_ref", valBadInstant.valid === false && valBadInstant.errorCount === 1 && valDisplayCoding.valid === true && valDisplayCoding.warningCount === 1 && valTxCondRef.valid === true && valTxCondRef.errorCount === 0 && deidR4.resource.entry[4].resource.subject.display === "[REDACTED]" && !("reference" in deidR4.resource.entry[4].resource.subject)],
  ["r6_star_attachment_media_content_and_bundle_instants_omitted", !deidR6Str.includes("files.example.org") && !deidR6Str.includes("Jane R6") && !deidR6Str.includes("Jane C6") && !deidR6Str.includes("Jane Con6") && !deidR6Str.includes("RkFLRQ==") && !deidR6Str.includes("Q09OU0VOVA==") && !("signature" in deidR6.resource) && !("ifModifiedSince" in deidR6.resource.entry[0].request) && !("lastModified" in deidR6.resource.entry[0].response)],
  ["r6_empty_containers_pruned_and_post_deid_valid", valR6AfterDeid.valid === true && valR6AfterDeid.errorCount === 0 && !deidR6Str.includes("{}") && !deidR6Str.includes("[]") && !("meta" in deidR6.resource.entry[0].resource) && !("extension" in deidR6.resource.entry[0].resource) && !("address" in deidR6.resource.entry[0].resource)],
  ["r7_onsetDateTime_age90_capped_and_flagged", deidR7Cond.resource.onsetDateTime === "1937" && deidR7Cond.age90PlusRedacted === true && deidR7Cond.auditLedger.some((e) => e.rule === "SH-03-AGE90")],
  ["r7_effectiveInstant_omitted_and_strictly_validated", !("effectiveInstant" in deidR7Obs.resource) && valR7ObsAfter.valid === true && valR7BadEffInst.valid === false && valR7BadEffInst.errorCount === 1],
  ["r8_primitive_ext_siblings_dropped_and_coding_ext_preserved", !deidR8Str.includes("Jane Secret PrimExt") && !deidR8Str.includes("Dr. Pat PrimExt") && !deidR8Str.includes('"_authorString"') && deidR8Str.includes("coding-ext-ok")],
  ["r8_loinc_part_code_ucum_warning_and_ext_only_codeable_concept", valR8LpUcum.valid === true && valR8LpUcum.errorCount === 0 && valR8LpUcum.warningCount === 1 && valR8ExtOnlyCode.valid === true && valR8ExtOnlyCode.errorCount === 0],
  ["extension_rejects_null_and_empty_object", extensionErrorAt(valExtNull, "Observation.code.extension[0]") && extensionErrorAt(valExtEmptyObject, "Observation.code.extension[0].url")],
  ["extension_validates_all_siblings_and_text_concepts", extensionErrorAt(valExtBadSibling, "Observation.code.extension[1]") && extensionErrorAt(valExtWithText, "Observation.code.extension[0]")],
  ["extension_accepts_nested_relative_url_and_zero", valExtNested.valid === true && valExtNested.errorCount === 0],
  ["extension_rejects_value_and_children_ext1", extensionErrorAt(valExtBoth, "Observation.code.extension[0]") && valExtBoth.issue.some((i) => i.code === "invariant")],
];

const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
if (failed.length > 0) {
  console.error(`[FAIL] WASM verification failed: ${failed.join(", ")}`);
  console.error({ valPat, valBad, valUtf8, valTrailing, deidDefault, deid2025, valAfterDeid });
  process.exit(1);
}

const gz = zlib.gzipSync(bytes, { level: 9 }).length;
const br = zlib.brotliCompressSync(bytes).length;
console.log(
  `[PASS] blood_fhir.wasm verification: ${checks.length}/${checks.length} checks ` +
  `(raw=${bytes.length} B, gzip=${gz} B, br=${br} B, imports=0, exports=[fhir_validate, fhir_deidentify])`
);

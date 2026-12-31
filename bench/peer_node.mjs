#!/usr/bin/env node
/**
 * Fair Node.js (V8) peer implementation of HL7 FHIR R4 validation +
 * HIPAA Safe Harbor (45 CFR 164.514(b)(2)) de-identification on the identical
 * synthetic Bundle workload (`bench/fixtures/synthetic_bundle.json`).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const LOW_POP_ZIPS = new Set([
  "036", "059", "063", "102", "203", "556", "692", "790",
  "821", "823", "830", "831", "878", "879", "884", "890", "893",
]);
const OBS_STATUS = new Set(["registered", "preliminary", "final", "amended", "corrected", "cancelled", "entered-in-error", "unknown"]);
const MED_STATUS = new Set(["active", "on-hold", "cancelled", "completed", "entered-in-error", "stopped", "draft", "unknown"]);
const MED_INTENT = new Set(["proposal", "plan", "order", "original-order", "reflex-order", "filler-order", "instance-order", "option"]);
const COND_CLIN = new Set(["active", "recurrence", "relapse", "inactive", "remission", "resolved"]);
const COND_VERIF = new Set(["unconfirmed", "provisional", "differential", "confirmed", "refuted", "entered-in-error"]);
const BUNDLE_TYPES = new Set(["document", "message", "transaction", "transaction-response", "batch", "batch-response", "history", "searchset", "collection"]);
const GENDERS = new Set(["male", "female", "other", "unknown"]);
const CLINICAL_DATE_KEYS = new Set(["effectiveDateTime", "issued", "onsetDateTime", "recordedDate", "abatementDateTime", "authoredOn", "deceasedDateTime", "timestamp", "start", "end"]);
const FREE_TEXT_KEYS = new Set(["div", "text", "comment", "description"]);

const RE_LOINC = /^\d{1,7}-\d$/;
const RE_SNOMED = /^\d{6,18}$/;
const RE_RXNORM = /^\d{1,12}$/;
const RE_DATE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;
const RE_DATETIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const RE_URL = /https?:\/\/[^\s<>"')\]}]+/g;
const RE_EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const RE_SSN = /\b\d{3}-\d{2}-\d{4}\b/g;
const RE_IPV4 = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const RE_PHONE = /\b(?:\+?1[-.\s]?)?(?:\(\d{3}\)[-.\s]?|\d{3}[-.])?\d{3}[-.]\d{4}\b/g;

function isLeap(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}
function daysInMonth(y, m) {
  if (m === 2) return isLeap(y) ? 29 : 28;
  return [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m] || 0;
}
function isValidDate(s) {
  if (typeof s !== "string") return false;
  const m = RE_DATE.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  if (y === 0) return false;
  if (!m[2]) return true;
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return false;
  if (!m[3]) return true;
  const d = Number(m[3]);
  return d >= 1 && d <= daysInMonth(y, mo);
}
function isValidDateTime(s) {
  if (typeof s !== "string") return false;
  if (s.length <= 10) return isValidDate(s);
  const m = RE_DATETIME.exec(s);
  if (!m) return false;
  return isValidDate(m[1]) && Number(m[2]) <= 23 && Number(m[3]) <= 59 && Number(m[4]) <= 59;
}

function validateFhir(rawJson) {
  const issues = [];
  let doc;
  try {
    doc = JSON.parse(rawJson);
  } catch {
    return JSON.stringify({ resourceType: "OperationOutcome", valid: false, errorCount: 1, warningCount: 0, issue: [{ severity: "error", code: "invalid", expression: ["$"], diagnostics: "Malformed JSON" }] });
  }
  function checkCoding(cc, p) {
    if (!cc || typeof cc !== "object") { issues.push({ severity: "error", code: "structure", expression: [p], diagnostics: "Expected CodeableConcept" }); return; }
    const codings = Array.isArray(cc.coding) ? cc.coding : [];
    if (codings.length === 0 && !cc.text) { issues.push({ severity: "error", code: "required", expression: [`${p}.coding`], diagnostics: "Missing coding" }); return; }
    codings.forEach((c, i) => {
      const ep = `${p}.coding[${i}]`;
      if (c.system === "http://loinc.org" && c.code && !RE_LOINC.test(c.code)) issues.push({ severity: "error", code: "code-invalid", expression: [`${ep}.code`], diagnostics: "Invalid LOINC" });
      else if (c.system === "http://snomed.info/sct" && c.code && !RE_SNOMED.test(c.code)) issues.push({ severity: "error", code: "code-invalid", expression: [`${ep}.code`], diagnostics: "Invalid SNOMED" });
      else if (c.system === "http://www.nlm.nih.gov/research/umls/rxnorm" && c.code && !RE_RXNORM.test(c.code)) issues.push({ severity: "error", code: "code-invalid", expression: [`${ep}.code`], diagnostics: "Invalid RxNorm" });
    });
  }
  function checkRef(refObj, p, targets) {
    const r = refObj?.reference;
    if (typeof r !== "string" || !r.includes("/")) { issues.push({ severity: "error", code: "required", expression: [`${p}.reference`], diagnostics: "Invalid reference" }); return; }
    if (targets && !r.startsWith("#") && !r.startsWith("http") && !targets.has(r)) {
      issues.push({ severity: "error", code: "not-found", expression: [`${p}.reference`], diagnostics: `Dangling ref ${r}` });
    }
  }
  function checkRes(res, p, targets) {
    const rt = res?.resourceType;
    const pref = p || rt || "";
    if (rt === "Patient") {
      if (res.gender && !GENDERS.has(res.gender)) issues.push({ severity: "error", code: "code-invalid", expression: [`${pref}.gender`], diagnostics: "Invalid gender" });
      if (res.birthDate && !isValidDate(res.birthDate)) issues.push({ severity: "error", code: "value", expression: [`${pref}.birthDate`], diagnostics: "Invalid birthDate" });
    } else if (rt === "Observation") {
      if (!OBS_STATUS.has(res.status)) issues.push({ severity: "error", code: "code-invalid", expression: [`${pref}.status`], diagnostics: "Invalid status" });
      checkCoding(res.code, `${pref}.code`);
      checkRef(res.subject, `${pref}.subject`, targets);
      if (res.effectiveDateTime && !isValidDateTime(res.effectiveDateTime)) issues.push({ severity: "error", code: "value", expression: [`${pref}.effectiveDateTime`], diagnostics: "Invalid dateTime" });
    } else if (rt === "Condition") {
      checkCoding(res.code, `${pref}.code`);
      checkRef(res.subject, `${pref}.subject`, targets);
      if (res.clinicalStatus?.coding?.[0]?.code && !COND_CLIN.has(res.clinicalStatus.coding[0].code)) issues.push({ severity: "error", code: "code-invalid", expression: [`${pref}.clinicalStatus`], diagnostics: "Invalid clinicalStatus" });
      if (res.verificationStatus?.coding?.[0]?.code && !COND_VERIF.has(res.verificationStatus.coding[0].code)) issues.push({ severity: "error", code: "code-invalid", expression: [`${pref}.verificationStatus`], diagnostics: "Invalid verificationStatus" });
      if (res.onsetDateTime && !isValidDateTime(res.onsetDateTime)) issues.push({ severity: "error", code: "value", expression: [`${pref}.onsetDateTime`], diagnostics: "Invalid onsetDateTime" });
    } else if (rt === "MedicationRequest") {
      if (!MED_STATUS.has(res.status)) issues.push({ severity: "error", code: "code-invalid", expression: [`${pref}.status`], diagnostics: "Invalid status" });
      if (!MED_INTENT.has(res.intent)) issues.push({ severity: "error", code: "code-invalid", expression: [`${pref}.intent`], diagnostics: "Invalid intent" });
      checkCoding(res.medicationCodeableConcept, `${pref}.medicationCodeableConcept`);
      checkRef(res.subject, `${pref}.subject`, targets);
      if (res.authoredOn && !isValidDateTime(res.authoredOn)) issues.push({ severity: "error", code: "value", expression: [`${pref}.authoredOn`], diagnostics: "Invalid authoredOn" });
    } else if (rt === "Bundle") {
      if (!BUNDLE_TYPES.has(res.type)) issues.push({ severity: "error", code: "code-invalid", expression: [`${pref}.type`], diagnostics: "Invalid Bundle.type" });
      if (res.timestamp && !isValidDateTime(res.timestamp)) issues.push({ severity: "error", code: "value", expression: [`${pref}.timestamp`], diagnostics: "Invalid timestamp" });
      const targetsSet = new Set();
      for (const e of res.entry || []) {
        if (e.fullUrl) targetsSet.add(e.fullUrl);
        if (e.resource?.resourceType && e.resource?.id) targetsSet.add(`${e.resource.resourceType}/${e.resource.id}`);
      }
      (res.entry || []).forEach((e, i) => {
        if (e.resource) checkRes(e.resource, `${pref}.entry[${i}].resource`, targetsSet);
      });
    }
  }
  checkRes(doc, "", null);
  const errorCount = issues.filter((i) => i.severity === "error").length;
  return JSON.stringify({ resourceType: "OperationOutcome", valid: errorCount === 0, resourceTypeChecked: doc.resourceType || "", errorCount, warningCount: issues.length - errorCount, issue: issues });
}

function pseudo(salt, val) {
  return "PSEUDO-" + crypto.createHash("sha256").update(`${salt}:${val}`).digest("hex").slice(0, 16);
}

function deidentifyFhir(rawJson, refYear = 2027, salt = "") {
  const doc = JSON.parse(rawJson);
  const ledger = [];
  let age90 = false;
  const capYear = refYear - 90;

  function cleanNode(node, p) {
    if (Array.isArray(node)) return node.map((x, i) => cleanNode(x, `${p}[${i}]`));
    if (!node || typeof node !== "object") return node;
    const rt = node.resourceType || "";
    const curP = p || rt;
    const out = {};
    let localAge90 = false;
    for (const [k, v] of Object.entries(node)) {
      const fp = curP ? `${curP}.${k}` : k;
      if (k === "name" && (rt === "Patient" || rt === "Person" || rt === "Practitioner" || rt === "RelatedPerson")) {
        ledger.push({ path: fp, rule: "SH-01", category: "Human Name", originalType: "array", action: "removed" });
        continue;
      }
      if (k === "telecom" || k === "photo" || (k === "contact" && (rt === "Patient" || rt === "Person"))) {
        ledger.push({ path: fp, rule: k === "telecom" ? "SH-04/05/06" : k === "photo" ? "SH-17" : "SH-01/04", category: k, originalType: "array", action: "removed" });
        continue;
      }
      if (k === "address" && Array.isArray(v)) {
        out.address = v.map((a, i) => {
          const na = {};
          for (const [ak, av] of Object.entries(a)) {
            if (["line", "city", "district", "text", "period"].includes(ak)) {
              ledger.push({ path: `${fp}[${i}].${ak}`, rule: "SH-02", category: "Geographic Subdivision", originalType: typeof av, action: "removed" });
            } else if (ak === "postalCode" && typeof av === "string") {
              const d = av.replace(/\D/g, "").slice(0, 3);
              const low = d.length < 3 || LOW_POP_ZIPS.has(d);
              na.postalCode = low ? "000" : d;
              ledger.push({ path: `${fp}[${i}].postalCode`, rule: low ? "SH-02-ZIP-LOWPOP" : "SH-02-ZIP3", category: "Postal Code", originalType: "string", action: low ? "mapped_to_000" : "truncated_to_3_digits" });
            } else {
              na[ak] = av;
            }
          }
          return na;
        });
        continue;
      }
      if (k === "identifier" && Array.isArray(v)) {
        out.identifier = v.map((idObj, i) => {
          const ni = { ...idObj };
          if (typeof ni.value === "string") {
            const isSsn = (ni.system || "").toLowerCase().includes("ssn") || RE_SSN.test(ni.value);
            ni.value = (!salt || isSsn) ? "[REDACTED]" : pseudo(salt, ni.value);
            ledger.push({ path: `${fp}[${i}].value`, rule: isSsn ? "SH-07" : "SH-08", category: isSsn ? "SSN" : "MRN", originalType: "string", action: (!salt || isSsn) ? "redacted" : "pseudonymized_keyed_sha256" });
          }
          return ni;
        });
        continue;
      }
      if (k === "birthDate" && typeof v === "string") {
        const y = Number(v.slice(0, 4));
        if (y <= capYear) {
          out.birthDate = String(capYear);
          age90 = true;
          localAge90 = true;
          ledger.push({ path: fp, rule: "SH-03-AGE90", category: "Birth Date (Age > 89)", originalType: "string", action: `capped_to_age_90_plus_bucket_${capYear}` });
        } else {
          out.birthDate = String(y);
          ledger.push({ path: fp, rule: "SH-03", category: "Birth Date", originalType: "string", action: "generalized_to_year_only" });
        }
        continue;
      }
      if (CLINICAL_DATE_KEYS.has(k) && typeof v === "string") {
        out[k] = v.slice(0, 4);
        ledger.push({ path: fp, rule: "SH-03", category: "Clinical Date", originalType: "string", action: "generalized_to_year_only" });
        continue;
      }
      if (FREE_TEXT_KEYS.has(k) && typeof v === "string") {
        out[k] = v
          .replace(RE_URL, "[REDACTED-URL]")
          .replace(RE_EMAIL, "[REDACTED-EMAIL]")
          .replace(RE_SSN, "[REDACTED-SSN]")
          .replace(RE_IPV4, "[REDACTED-IP]")
          .replace(RE_PHONE, "[REDACTED-PHONE]");
        continue;
      }
      out[k] = cleanNode(v, fp);
    }
    if (localAge90) {
      out.extension = [...(out.extension || []), { url: "https://blood-fhir.dev/StructureDefinition/age-90-plus", valueBoolean: true }];
    }
    return out;
  }

  const resource = cleanNode(doc, "");
  return JSON.stringify({ resource, policy: { mode: "safe_harbor_strict", dateMode: "year_only", referenceYear: refYear, strictMode: true }, age90PlusRedacted: age90, redactionCount: ledger.length, auditLedger: ledger });
}

const fixturePath = path.resolve(process.argv[2] || path.join(import.meta.dirname, "fixtures", "synthetic_bundle.json"));
const iters = Number(process.argv[3] || 10000);
const raw = fs.readFileSync(fixturePath, "utf8");

// Warmup
for (let i = 0; i < 500; i++) {
  validateFhir(raw);
  deidentifyFhir(raw);
}

const vOut = JSON.parse(validateFhir(raw));
const dOut = JSON.parse(deidentifyFhir(raw));
if (!vOut.valid || !dOut.age90PlusRedacted) {
  throw new Error("Node peer sanity check failed");
}

function measure(fn) {
  const samples = [];
  const batch = Math.max(200, Math.floor(iters / 20));
  let acc = 0;
  for (let s = 0; s < 20; s++) {
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < batch; i++) acc += fn().length;
    const dt = Number(process.hrtime.bigint() - t0) / batch;
    samples.push(dt);
  }
  samples.sort((a, b) => a - b);
  return { median_ns: samples[Math.floor(samples.length / 2)], p95_ns: samples[Math.floor(samples.length * 0.95)], acc };
}

const val = measure(() => validateFhir(raw));
const deid = measure(() => deidentifyFhir(raw));
console.log(JSON.stringify({
  peer: "node",
  runtime: process.version,
  fixture_bytes: Buffer.byteLength(raw),
  validate_bundle_median_ns: Math.round(val.median_ns),
  validate_bundle_ops_sec: Math.round(1e9 / val.median_ns),
  deidentify_bundle_median_ns: Math.round(deid.median_ns),
  deidentify_bundle_ops_sec: Math.round(1e9 / deid.median_ns),
}, null, 2));

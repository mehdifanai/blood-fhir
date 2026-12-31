#!/usr/bin/env python3
"""Fair Python stdlib peer implementation of HL7 FHIR R4 validation +
HIPAA Safe Harbor (45 CFR 164.514(b)(2)) de-identification on the identical
synthetic Bundle workload (`bench/fixtures/synthetic_bundle.json`).
"""
from __future__ import annotations

import hashlib
import json
import re
import statistics
import sys
import time
from pathlib import Path

LOW_POP_ZIPS = {
    "036", "059", "063", "102", "203", "556", "692", "790",
    "821", "823", "830", "831", "878", "879", "884", "890", "893",
}
OBS_STATUS = {"registered", "preliminary", "final", "amended", "corrected", "cancelled", "entered-in-error", "unknown"}
MED_STATUS = {"active", "on-hold", "cancelled", "completed", "entered-in-error", "stopped", "draft", "unknown"}
MED_INTENT = {"proposal", "plan", "order", "original-order", "reflex-order", "filler-order", "instance-order", "option"}
COND_CLIN = {"active", "recurrence", "relapse", "inactive", "remission", "resolved"}
COND_VERIF = {"unconfirmed", "provisional", "differential", "confirmed", "refuted", "entered-in-error"}
BUNDLE_TYPES = {"document", "message", "transaction", "transaction-response", "batch", "batch-response", "history", "searchset", "collection"}
GENDERS = {"male", "female", "other", "unknown"}
CLINICAL_DATE_KEYS = {"effectiveDateTime", "issued", "onsetDateTime", "recordedDate", "abatementDateTime", "authoredOn", "deceasedDateTime", "timestamp", "start", "end"}
FREE_TEXT_KEYS = {"div", "text", "comment", "description"}

RE_LOINC = re.compile(r"^\d{1,7}-\d$")
RE_SNOMED = re.compile(r"^\d{6,18}$")
RE_RXNORM = re.compile(r"^\d{1,12}$")
RE_DATE = re.compile(r"^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$")
RE_DATETIME = re.compile(r"^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$")
RE_URL = re.compile(r"https?://[^\s<>\"')\]}]+")
RE_EMAIL = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
RE_SSN = re.compile(r"\b\d{3}-\d{2}-\d{4}\b")
RE_IPV4 = re.compile(r"\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b")
RE_PHONE = re.compile(r"\b(?:\+?1[-.\s]?)?(?:\(\d{3}\)[-.\s]?|\d{3}[-.])?\d{3}[-.]\d{4}\b")


def is_leap(y: int) -> bool:
    return (y % 4 == 0 and y % 100 != 0) or (y % 400 == 0)


def days_in_month(y: int, m: int) -> int:
    if m == 2:
        return 29 if is_leap(y) else 28
    return (0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)[m] if 1 <= m <= 12 else 0


def is_valid_date(s: str) -> bool:
    if not isinstance(s, str):
        return False
    m = RE_DATE.match(s)
    if not m:
        return False
    y = int(m.group(1))
    if y == 0:
        return False
    if not m.group(2):
        return True
    mo = int(m.group(2))
    if not (1 <= mo <= 12):
        return False
    if not m.group(3):
        return True
    d = int(m.group(3))
    return 1 <= d <= days_in_month(y, mo)


def is_valid_datetime(s: str) -> bool:
    if not isinstance(s, str):
        return False
    if len(s) <= 10:
        return is_valid_date(s)
    m = RE_DATETIME.match(s)
    if not m:
        return False
    return is_valid_date(m.group(1)) and int(m.group(2)) <= 23 and int(m.group(3)) <= 59 and int(m.group(4)) <= 59


def validate_fhir(raw_json: str) -> str:
    issues = []
    try:
        doc = json.loads(raw_json)
    except Exception:
        return json.dumps({"resourceType": "OperationOutcome", "valid": False, "errorCount": 1, "warningCount": 0, "issue": [{"severity": "error", "code": "invalid", "expression": ["$"], "diagnostics": "Malformed JSON"}]})

    def check_coding(cc, p):
        if not isinstance(cc, dict):
            issues.append({"severity": "error", "code": "structure", "expression": [p], "diagnostics": "Expected CodeableConcept"})
            return
        codings = cc.get("coding") if isinstance(cc.get("coding"), list) else []
        if not codings and not cc.get("text"):
            issues.append({"severity": "error", "code": "required", "expression": [f"{p}.coding"], "diagnostics": "Missing coding"})
            return
        for i, c in enumerate(codings):
            ep = f"{p}.coding[{i}]"
            sys_uri = c.get("system", "")
            code = c.get("code", "")
            if sys_uri == "http://loinc.org" and code and not RE_LOINC.match(code):
                issues.append({"severity": "error", "code": "code-invalid", "expression": [f"{ep}.code"], "diagnostics": "Invalid LOINC"})
            elif sys_uri == "http://snomed.info/sct" and code and not RE_SNOMED.match(code):
                issues.append({"severity": "error", "code": "code-invalid", "expression": [f"{ep}.code"], "diagnostics": "Invalid SNOMED"})
            elif sys_uri == "http://www.nlm.nih.gov/research/umls/rxnorm" and code and not RE_RXNORM.match(code):
                issues.append({"severity": "error", "code": "code-invalid", "expression": [f"{ep}.code"], "diagnostics": "Invalid RxNorm"})

    def check_ref(ref_obj, p, targets):
        r = ref_obj.get("reference") if isinstance(ref_obj, dict) else None
        if not isinstance(r, str) or "/" not in r:
            issues.append({"severity": "error", "code": "required", "expression": [f"{p}.reference"], "diagnostics": "Invalid reference"})
            return
        if targets is not None and not r.startswith("#") and not r.startswith("http") and r not in targets:
            issues.append({"severity": "error", "code": "not-found", "expression": [f"{p}.reference"], "diagnostics": f"Dangling ref {r}"})

    def check_res(res, p, targets):
        rt = res.get("resourceType", "") if isinstance(res, dict) else ""
        pref = p or rt
        if rt == "Patient":
            if "gender" in res and res["gender"] not in GENDERS:
                issues.append({"severity": "error", "code": "code-invalid", "expression": [f"{pref}.gender"], "diagnostics": "Invalid gender"})
            if "birthDate" in res and not is_valid_date(res["birthDate"]):
                issues.append({"severity": "error", "code": "value", "expression": [f"{pref}.birthDate"], "diagnostics": "Invalid birthDate"})
        elif rt == "Observation":
            if res.get("status") not in OBS_STATUS:
                issues.append({"severity": "error", "code": "code-invalid", "expression": [f"{pref}.status"], "diagnostics": "Invalid status"})
            check_coding(res.get("code"), f"{pref}.code")
            check_ref(res.get("subject"), f"{pref}.subject", targets)
            if "effectiveDateTime" in res and not is_valid_datetime(res["effectiveDateTime"]):
                issues.append({"severity": "error", "code": "value", "expression": [f"{pref}.effectiveDateTime"], "diagnostics": "Invalid dateTime"})
        elif rt == "Condition":
            check_coding(res.get("code"), f"{pref}.code")
            check_ref(res.get("subject"), f"{pref}.subject", targets)
            cs = res.get("clinicalStatus", {}).get("coding", [{}])[0].get("code")
            if cs and cs not in COND_CLIN:
                issues.append({"severity": "error", "code": "code-invalid", "expression": [f"{pref}.clinicalStatus"], "diagnostics": "Invalid clinicalStatus"})
            vs = res.get("verificationStatus", {}).get("coding", [{}])[0].get("code")
            if vs and vs not in COND_VERIF:
                issues.append({"severity": "error", "code": "code-invalid", "expression": [f"{pref}.verificationStatus"], "diagnostics": "Invalid verificationStatus"})
            if "onsetDateTime" in res and not is_valid_datetime(res["onsetDateTime"]):
                issues.append({"severity": "error", "code": "value", "expression": [f"{pref}.onsetDateTime"], "diagnostics": "Invalid onsetDateTime"})
        elif rt == "MedicationRequest":
            if res.get("status") not in MED_STATUS:
                issues.append({"severity": "error", "code": "code-invalid", "expression": [f"{pref}.status"], "diagnostics": "Invalid status"})
            if res.get("intent") not in MED_INTENT:
                issues.append({"severity": "error", "code": "code-invalid", "expression": [f"{pref}.intent"], "diagnostics": "Invalid intent"})
            check_coding(res.get("medicationCodeableConcept"), f"{pref}.medicationCodeableConcept")
            check_ref(res.get("subject"), f"{pref}.subject", targets)
            if "authoredOn" in res and not is_valid_datetime(res["authoredOn"]):
                issues.append({"severity": "error", "code": "value", "expression": [f"{pref}.authoredOn"], "diagnostics": "Invalid authoredOn"})
        elif rt == "Bundle":
            if res.get("type") not in BUNDLE_TYPES:
                issues.append({"severity": "error", "code": "code-invalid", "expression": [f"{pref}.type"], "diagnostics": "Invalid Bundle.type"})
            if "timestamp" in res and not is_valid_datetime(res["timestamp"]):
                issues.append({"severity": "error", "code": "value", "expression": [f"{pref}.timestamp"], "diagnostics": "Invalid timestamp"})
            targets_set = set()
            entries = res.get("entry") or []
            for e in entries:
                if e.get("fullUrl"):
                    targets_set.add(e["fullUrl"])
                r = e.get("resource")
                if isinstance(r, dict) and r.get("resourceType") and r.get("id"):
                    targets_set.add(f"{r['resourceType']}/{r['id']}")
            for i, e in enumerate(entries):
                if isinstance(e.get("resource"), dict):
                    check_res(e["resource"], f"{pref}.entry[{i}].resource", targets_set)

    check_res(doc, "", None)
    err_cnt = sum(1 for i in issues if i["severity"] == "error")
    return json.dumps({
        "resourceType": "OperationOutcome",
        "valid": err_cnt == 0,
        "resourceTypeChecked": doc.get("resourceType", ""),
        "errorCount": err_cnt,
        "warningCount": len(issues) - err_cnt,
        "issue": issues,
    }, separators=(",", ":"))


def pseudo(salt: str, val: str) -> str:
    return "PSEUDO-" + hashlib.sha256(f"{salt}:{val}".encode("utf-8")).hexdigest()[:16]


def deidentify_fhir(raw_json: str, ref_year: int = 2027, salt: str = "") -> str:
    doc = json.loads(raw_json)
    ledger = []
    age90 = False
    cap_year = ref_year - 90

    def clean_node(node, p):
        nonlocal age90
        if isinstance(node, list):
            return [clean_node(x, f"{p}[{i}]") for i, x in enumerate(node)]
        if not isinstance(node, dict):
            return node
        rt = node.get("resourceType", "")
        cur_p = p or rt
        out = {}
        local_age90 = False
        for k, v in node.items():
            fp = f"{cur_p}.{k}" if cur_p else k
            if k == "name" and rt in ("Patient", "Person", "Practitioner", "RelatedPerson"):
                ledger.append({"path": fp, "rule": "SH-01", "category": "Human Name", "originalType": "array", "action": "removed"})
                continue
            if k in ("telecom", "photo") or (k == "contact" and rt in ("Patient", "Person")):
                ledger.append({"path": fp, "rule": "SH-04/05/06" if k == "telecom" else ("SH-17" if k == "photo" else "SH-01/04"), "category": k, "originalType": "array", "action": "removed"})
                continue
            if k == "address" and isinstance(v, list):
                cleaned_addrs = []
                for i, a in enumerate(v):
                    na = {}
                    for ak, av in a.items():
                        if ak in ("line", "city", "district", "text", "period"):
                            ledger.append({"path": f"{fp}[{i}].{ak}", "rule": "SH-02", "category": "Geographic Subdivision", "originalType": type(av).__name__, "action": "removed"})
                        elif ak == "postalCode" and isinstance(av, str):
                            digits = "".join(ch for ch in av if ch.isdigit())[:3]
                            low = len(digits) < 3 or digits in LOW_POP_ZIPS
                            na["postalCode"] = "000" if low else digits
                            ledger.append({"path": f"{fp}[{i}].postalCode", "rule": "SH-02-ZIP-LOWPOP" if low else "SH-02-ZIP3", "category": "Postal Code", "originalType": "string", "action": "mapped_to_000" if low else "truncated_to_3_digits"})
                        else:
                            na[ak] = av
                    cleaned_addrs.append(na)
                out["address"] = cleaned_addrs
                continue
            if k == "identifier" and isinstance(v, list):
                cleaned_ids = []
                for i, id_obj in enumerate(v):
                    ni = dict(id_obj)
                    if isinstance(ni.get("value"), str):
                        is_ssn = "ssn" in str(ni.get("system", "")).lower() or bool(RE_SSN.fullmatch(ni["value"]))
                        ni["value"] = "[REDACTED]" if (not salt or is_ssn) else pseudo(salt, ni["value"])
                        ledger.append({"path": f"{fp}[{i}].value", "rule": "SH-07" if is_ssn else "SH-08", "category": "SSN" if is_ssn else "MRN", "originalType": "string", "action": "redacted" if (not salt or is_ssn) else "pseudonymized_keyed_sha256"})
                    cleaned_ids.append(ni)
                out["identifier"] = cleaned_ids
                continue
            if k == "birthDate" and isinstance(v, str):
                y = int(v[:4])
                if y <= cap_year:
                    out["birthDate"] = str(cap_year)
                    age90 = True
                    local_age90 = True
                    ledger.append({"path": fp, "rule": "SH-03-AGE90", "category": "Birth Date (Age > 89)", "originalType": "string", "action": f"capped_to_age_90_plus_bucket_{cap_year}"})
                else:
                    out["birthDate"] = str(y)
                    ledger.append({"path": fp, "rule": "SH-03", "category": "Birth Date", "originalType": "string", "action": "generalized_to_year_only"})
                continue
            if k in CLINICAL_DATE_KEYS and isinstance(v, str):
                out[k] = v[:4]
                ledger.append({"path": fp, "rule": "SH-03", "category": "Clinical Date", "originalType": "string", "action": "generalized_to_year_only"})
                continue
            if k in FREE_TEXT_KEYS and isinstance(v, str):
                txt = RE_URL.sub("[REDACTED-URL]", v)
                txt = RE_EMAIL.sub("[REDACTED-EMAIL]", txt)
                txt = RE_SSN.sub("[REDACTED-SSN]", txt)
                txt = RE_IPV4.sub("[REDACTED-IP]", txt)
                txt = RE_PHONE.sub("[REDACTED-PHONE]", txt)
                out[k] = txt
                continue
            out[k] = clean_node(v, fp)
        if local_age90:
            out["extension"] = list(out.get("extension") or []) + [{"url": "https://blood-fhir.dev/StructureDefinition/age-90-plus", "valueBoolean": True}]
        return out

    resource = clean_node(doc, "")
    return json.dumps({
        "resource": resource,
        "policy": {"mode": "safe_harbor_strict", "dateMode": "year_only", "referenceYear": ref_year, "strictMode": True},
        "age90PlusRedacted": age90,
        "redactionCount": len(ledger),
        "auditLedger": ledger,
    }, separators=(",", ":"))


def main() -> None:
    fixture = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "fixtures" / "synthetic_bundle.json"
    iters = int(sys.argv[2]) if len(sys.argv) > 2 else 6000
    raw = fixture.read_text(encoding="utf-8")

    for _ in range(200):
        validate_fhir(raw)
        deidentify_fhir(raw)

    assert json.loads(validate_fhir(raw))["valid"] is True
    assert json.loads(deidentify_fhir(raw))["age90PlusRedacted"] is True

    def measure(fn):
        samples = []
        batch = max(100, iters // 20)
        for _ in range(20):
            t0 = time.perf_counter_ns()
            for _ in range(batch):
                fn()
            samples.append((time.perf_counter_ns() - t0) / batch)
        return statistics.median(samples)

    v_ns = measure(lambda: validate_fhir(raw))
    d_ns = measure(lambda: deidentify_fhir(raw))
    print(json.dumps({
        "peer": "python",
        "runtime": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
        "fixture_bytes": len(raw.encode("utf-8")),
        "validate_bundle_median_ns": round(v_ns),
        "validate_bundle_ops_sec": round(1e9 / v_ns),
        "deidentify_bundle_median_ns": round(d_ns),
        "deidentify_bundle_ops_sec": round(1e9 / d_ns),
    }, indent=2))


if __name__ == "__main__":
    main()

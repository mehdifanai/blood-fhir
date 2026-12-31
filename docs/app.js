// 100% synthetic HL7 FHIR R4 demo presets (zero PHI).
const PRESETS = {
  patient: JSON.stringify(
    {
      resourceType: "Patient",
      id: "pat-synth-92",
      active: true,
      identifier: [
        { system: "http://hl7.org/fhir/sid/us-ssn", value: "900-12-3456" },
        {
          system: "http://example.org/mrn",
          value: "MRN-884210",
          period: { start: "2020-04-15" },
        },
      ],
      name: [{ use: "official", family: "Synthetic", given: ["Jane", "M."] }],
      telecom: [
        { system: "phone", value: "555-0100" },
        { system: "email", value: "jane.synthetic@example.org" },
      ],
      gender: "female",
      birthDate: "1934-05-14",
      address: [
        {
          line: ["742 Evergreen Synthetic Ln"],
          city: "Faketown",
          district: "Mock County",
          state: "NH",
          postalCode: "03601",
          country: "US",
        },
      ],
      photo: [{ contentType: "image/png", url: "https://example.org/synth.png" }],
      contact: [
        {
          name: { family: "Synthetic", given: ["Alex"] },
          telecom: [{ system: "phone", value: "555-0199" }],
        },
      ],
      text: {
        status: "generated",
        div: "<div>Synthetic note: SSN 900-12-3456, email jane.synthetic@example.org, phone (402)555-0188, portal https://portal.example.org/u/42, IP 192.0.2.44.</div>",
      },
    },
    null,
    2
  ),
  observation: JSON.stringify(
    {
      resourceType: "Observation",
      id: "obs-hba1c-01",
      status: "final",
      code: {
        coding: [
          {
            system: "http://loinc.org",
            code: "4548-4",
            display: "Hemoglobin A1c/Hemoglobin.total in Blood",
          },
        ],
      },
      subject: { reference: "Patient/pat-synth-92" },
      effectiveDateTime: "2026-06-10T09:15:00Z",
      valueQuantity: {
        value: 6.4,
        unit: "%",
        system: "http://unitsofmeasure.org",
        code: "%",
      },
    },
    null,
    2
  ),
  bundle: JSON.stringify(
    {
      resourceType: "Bundle",
      type: "collection",
      timestamp: "2026-06-15T14:30:00Z",
      entry: [
        {
          fullUrl: "https://example.org/fhir/Patient/pat-synth-92",
          resource: {
            resourceType: "Patient",
            id: "pat-synth-92",
            active: true,
            identifier: [
              { system: "http://hl7.org/fhir/sid/us-ssn", value: "900-12-3456" },
              { system: "http://example.org/mrn", value: "MRN-884210" },
            ],
            name: [{ use: "official", family: "Synthetic", given: ["Jane"] }],
            telecom: [{ system: "email", value: "jane.synthetic@example.org" }],
            gender: "female",
            birthDate: "1934-05-14",
            address: [
              {
                line: ["100 Test Way"],
                city: "Sampleville",
                state: "NH",
                postalCode: "03601",
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:obs-hba1c-01",
          resource: {
            resourceType: "Observation",
            id: "obs-hba1c-01",
            status: "final",
            code: {
              coding: [{ system: "http://loinc.org", code: "4548-4", display: "Hemoglobin A1c" }],
            },
            subject: { reference: "Patient/pat-synth-92" },
            effectiveDateTime: "2026-06-10T09:15:00Z",
            valueQuantity: {
              value: 6.4,
              unit: "%",
              system: "http://unitsofmeasure.org",
              code: "%",
            },
          },
        },
        {
          fullUrl: "urn:uuid:med-synth-01",
          resource: {
            resourceType: "MedicationRequest",
            id: "med-synth-01",
            status: "active",
            intent: "order",
            medicationCodeableConcept: {
              coding: [
                {
                  system: "http://www.nlm.nih.gov/research/umls/rxnorm",
                  code: "860975",
                  display: "Metformin 500 MG",
                },
              ],
            },
            subject: { reference: "Patient/pat-synth-92" },
            authoredOn: "2026-06-10T09:20:00Z",
          },
        },
      ],
    },
    null,
    2
  ),
  invalid: JSON.stringify(
    {
      resourceType: "Bundle",
      type: "document",
      entry: [
        {
          resource: {
            resourceType: "Patient",
            id: "pat-01",
            gender: "unknown",
            birthDate: "2025-02-29",
          },
        },
        {
          resource: {
            resourceType: "Observation",
            status: "bogus-status",
            code: {
              coding: [{ system: "http://loinc.org", code: "NOT-LOINC" }],
            },
            subject: { reference: "Patient/missing" },
            effectiveDateTime: "2025-13-40T25:00:00Z",
          },
        },
      ],
    },
    null,
    2
  ),
};

const enc = new TextEncoder();
const dec = new TextDecoder();

let wasmModule = null;
let wasmInstance = null;

const statusEl = document.getElementById("wasm-status");
const inputEl = document.getElementById("fhir-input");
const outputEl = document.getElementById("fhir-output");
const inputBytesEl = document.getElementById("input-bytes");
const outputTitleEl = document.getElementById("output-title");
const opBadgeEl = document.getElementById("op-badge");
const latencyEl = document.getElementById("latency-readout");
const summaryPillEl = document.getElementById("summary-pill");
const ledgerCountEl = document.getElementById("ledger-count");
const ledgerBodyEl = document.getElementById("ledger-body");
const liveBenchStatusEl = document.getElementById("live-bench-status");
const srStatusEl = document.getElementById("sr-status");
const themeBtn = document.getElementById("theme-toggle");

function announce(msg) {
  if (srStatusEl) srStatusEl.textContent = msg;
}

function instantiateWasm() {
  const inst = new WebAssembly.Instance(wasmModule, {});
  if (typeof inst.exports.__wasm_call_ctors === "function") {
    inst.exports.__wasm_call_ctors();
  }
  wasmInstance = inst;
}

function currentRefYear() {
  return Math.max(2027, new Date().getUTCFullYear());
}

function callExport(exportName, text) {
  if (!wasmModule || !wasmInstance) {
    throw new Error("WASM module is still loading");
  }
  const e = wasmInstance.exports;
  const fn = e[exportName];
  if (typeof fn !== "function") {
    throw new Error(`Missing WASM export: ${exportName}`);
  }
  const inBytes = enc.encode(text);
  let outCap = Math.max(8192, inBytes.length * 3 + 1024);
  let inPtr = 0;
  let outPtr = 0;
  const invoke = (ip, il, op, oc) =>
    exportName === "fhir_deidentify"
      ? fn(ip, il, 0, currentRefYear(), op, oc)
      : fn(ip, il, op, oc);

  try {
    inPtr = e.blood_alloc(inBytes.length || 1, 16) >>> 0;
    outPtr = e.blood_alloc(outCap, 16) >>> 0;
    if (!inPtr || !outPtr) throw new Error("blood_alloc returned 0");
    new Uint8Array(e.memory.buffer).set(inBytes, inPtr);
    let n = invoke(inPtr, inBytes.length, outPtr, outCap);
    if (n < 0) {
      e.blood_free(outPtr, outCap);
      outPtr = 0;
      outCap = -n + 64;
      outPtr = e.blood_alloc(outCap, 16) >>> 0;
      if (!outPtr) throw new Error("blood_alloc retry returned 0");
      n = invoke(inPtr, inBytes.length, outPtr, outCap);
    }
    const rawOut = n > 0 ? dec.decode(new Uint8Array(e.memory.buffer, outPtr, n)) : "{}";
    return JSON.parse(rawOut);
  } catch (err) {
    instantiateWasm();
    throw err;
  } finally {
    if (e === wasmInstance.exports) {
      if (inPtr) e.blood_free(inPtr, inBytes.length || 1);
      if (outPtr) e.blood_free(outPtr, outCap);
    }
  }
}

function setPillState(el, text, variant) {
  el.textContent = text;
  el.className = variant ? `pill pill-${variant}` : "pill";
}

function clearAndAppendRow(cells) {
  const tr = document.createElement("tr");
  for (const cell of cells) {
    const td = document.createElement("td");
    if (cell.className) td.className = cell.className;
    if (cell.pill) {
      const span = document.createElement("span");
      span.className = cell.pillClass;
      span.textContent = cell.text;
      td.appendChild(span);
    } else {
      td.textContent = cell.text;
    }
    tr.appendChild(td);
  }
  ledgerBodyEl.appendChild(tr);
}

function renderValidation(outcome, elapsedMs) {
  outputTitleEl.textContent = "OperationOutcome (fhir_validate)";
  outputEl.textContent = JSON.stringify(outcome, null, 2);
  opBadgeEl.textContent = "fhir_validate";
  latencyEl.textContent = `${(elapsedMs * 1000).toFixed(1)} µs`;

  if (outcome.valid) {
    setPillState(
      summaryPillEl,
      outcome.warningCount > 0 ? `valid (${outcome.warningCount} warn)` : "valid R4",
      outcome.warningCount > 0 ? "warn" : "ok"
    );
  } else {
    setPillState(summaryPillEl, `${outcome.errorCount} error(s)`, "accent");
  }

  ledgerBodyEl.replaceChildren();
  const issues = Array.isArray(outcome.issue) ? outcome.issue : [];
  ledgerCountEl.textContent = `${issues.length} issue(s)`;
  if (issues.length === 0) {
    clearAndAppendRow([
      { text: outcome.resourceTypeChecked || "Resource", className: "mono" },
      { text: "ok", pill: true, pillClass: "pill pill-ok" },
      { text: "conformant", className: "mono" },
      { text: "All HL7 FHIR R4 structural, value-set, date, coding, and reference checks passed." },
    ]);
  } else {
    for (const iss of issues) {
      const expr = Array.isArray(iss.expression) ? iss.expression.join(", ") : "$";
      clearAndAppendRow([
        { text: expr, className: "mono" },
        {
          text: iss.severity || "error",
          pill: true,
          pillClass: iss.severity === "warning" ? "pill pill-warn" : "pill pill-accent",
        },
        { text: iss.code || "invalid", className: "mono" },
        { text: iss.diagnostics || "" },
      ]);
    }
  }
  announce(`FHIR R4 validation finished: ${outcome.valid ? "valid" : `${outcome.errorCount} errors`}.`);
}

function renderDeidentify(res, elapsedMs) {
  outputTitleEl.textContent = "Safe Harbor Output (fhir_deidentify)";
  outputEl.textContent = JSON.stringify(res.resource ?? res, null, 2);
  opBadgeEl.textContent = `fhir_deidentify (${res.policy?.referenceYear ?? currentRefYear()})`;
  latencyEl.textContent = `${(elapsedMs * 1000).toFixed(1)} µs`;

  if (res.error) {
    setPillState(summaryPillEl, "parse error", "accent");
  } else {
    const label = res.age90PlusRedacted
      ? `${res.redactionCount} redactions · age 90+ capped`
      : `${res.redactionCount} redactions`;
    setPillState(summaryPillEl, label, "ok");
  }

  ledgerBodyEl.replaceChildren();
  const entries = Array.isArray(res.auditLedger) ? res.auditLedger : [];
  ledgerCountEl.textContent = `${entries.length} redaction(s)`;
  if (entries.length === 0) {
    clearAndAppendRow([
      { text: "—", className: "mono" },
      { text: res.error ? "error" : "clean", pill: true, pillClass: res.error ? "pill pill-accent" : "pill pill-ok" },
      { text: res.error ? "malformed" : "none", className: "mono" },
      { text: res.error || "No direct Safe Harbor identifiers were detected in this payload." },
    ]);
  } else {
    for (const item of entries) {
      const isHighlight = item.rule === "SH-03-AGE90" || item.rule === "SH-02-ZIP-LOWPOP" || item.rule === "SH-07";
      clearAndAppendRow([
        { text: item.path, className: "mono" },
        { text: item.rule, pill: true, pillClass: isHighlight ? "pill pill-accent" : "pill" },
        { text: item.category },
        { text: `${item.originalType} → ${item.action}`, className: "mono" },
      ]);
    }
  }
  announce(`Safe Harbor de-identification finished with ${entries.length} audit entries.`);
}

function updateInputBytes() {
  const n = enc.encode(inputEl.value).length;
  inputBytesEl.textContent = `${n.toLocaleString()} B`;
}

function selectPreset(key) {
  inputEl.value = PRESETS[key] || PRESETS.patient;
  updateInputBytes();
  document.querySelectorAll(".seg-btn[data-preset]").forEach((btn) => {
    const active = btn.dataset.preset === key;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function runAction(kind) {
  try {
    const t0 = performance.now();
    if (kind === "validate") {
      const res = callExport("fhir_validate", inputEl.value);
      renderValidation(res, performance.now() - t0);
    } else {
      const res = callExport("fhir_deidentify", inputEl.value);
      renderDeidentify(res, performance.now() - t0);
    }
  } catch (err) {
    outputEl.textContent = `WASM execution error: ${err.message}`;
    setPillState(summaryPillEl, "error", "accent");
  }
}

function runLiveBenchmark() {
  if (!wasmInstance) return;
  const payload = PRESETS.bundle;
  const iters = 500;
  for (let i = 0; i < 20; i++) {
    callExport("fhir_validate", payload);
    callExport("fhir_deidentify", payload);
  }
  const t0 = performance.now();
  for (let i = 0; i < iters; i++) callExport("fhir_validate", payload);
  const valMs = performance.now() - t0;

  const t1 = performance.now();
  for (let i = 0; i < iters; i++) callExport("fhir_deidentify", payload);
  const deidMs = performance.now() - t1;

  const valUs = (valMs * 1000) / iters;
  const deidUs = (deidMs * 1000) / iters;
  const valOps = Math.round(1e6 / valUs);
  const deidOps = Math.round(1e6 / deidUs);
  liveBenchStatusEl.textContent =
    `Live browser WASM (${iters}× 3-resource Bundle): ` +
    `fhir_validate ${valUs.toFixed(1)} µs (${valOps.toLocaleString()} ops/s) · ` +
    `fhir_deidentify ${deidUs.toFixed(1)} µs (${deidOps.toLocaleString()} ops/s)`;
  announce("Live browser WASM benchmark complete.");
}

async function copyText(button, text, idleLabel) {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
    announce("Copied to clipboard.");
    setTimeout(() => {
      button.textContent = idleLabel;
    }, 1600);
  } catch {
    button.textContent = "Copy failed";
    setTimeout(() => {
      button.textContent = idleLabel;
    }, 1600);
  }
}

function initTheme() {
  const saved = localStorage.getItem("blood-fhir-theme");
  const initial = saved || "dark";
  document.documentElement.dataset.theme = initial;
  themeBtn.textContent = initial === "dark" ? "Light mode" : "Dark mode";
  themeBtn.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("blood-fhir-theme", next);
    themeBtn.textContent = next === "dark" ? "Light mode" : "Dark mode";
  });
}

async function init() {
  initTheme();
  selectPreset("patient");

  document.querySelectorAll(".seg-btn[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectPreset(btn.dataset.preset);
      if (wasmInstance) {
        runAction(btn.dataset.preset === "invalid" ? "validate" : "deidentify");
      }
    });
  });

  inputEl.addEventListener("input", updateInputBytes);
  document.getElementById("btn-validate").addEventListener("click", () => runAction("validate"));
  document.getElementById("btn-deidentify").addEventListener("click", () => runAction("deidentify"));
  document.getElementById("btn-run-bench").addEventListener("click", runLiveBenchmark);
  document.getElementById("btn-copy-output").addEventListener("click", (ev) => {
    copyText(ev.currentTarget, outputEl.textContent, "Copy JSON");
  });
  document.getElementById("btn-copy-embed").addEventListener("click", (ev) => {
    copyText(ev.currentTarget, document.getElementById("embed-snippet").textContent, "Copy snippet");
  });

  try {
    const resp = await fetch("blood_fhir.wasm");
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const bytes = await resp.arrayBuffer();
    wasmModule = await WebAssembly.compile(bytes);
    const imports = WebAssembly.Module.imports(wasmModule);
    if (imports.length !== 0) {
      throw new Error(`Unexpected WASM imports: ${imports.length}`);
    }
    instantiateWasm();
    setPillState(statusEl, `ready · ${(bytes.byteLength / 1024).toFixed(1)} KiB · 0 imports`, "ok");
    runAction("deidentify");
  } catch (err) {
    setPillState(statusEl, `WASM load failed`, "accent");
    outputEl.textContent = `Could not load blood_fhir.wasm: ${err.message}`;
  }
}

init();

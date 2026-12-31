#!/usr/bin/env node
/**
 * Benchmarks `docs/blood_fhir.wasm` (`fhir_validate` and `fhir_deidentify`)
 * on the identical synthetic Bundle workload (`bench/fixtures/synthetic_bundle.json`).
 */
import fs from "node:fs";
import path from "node:path";

const wasmPath = path.resolve(process.argv[2] || path.join(import.meta.dirname, "..", "docs", "blood_fhir.wasm"));
const fixturePath = path.resolve(process.argv[3] || path.join(import.meta.dirname, "fixtures", "synthetic_bundle.json"));
const iters = Number(process.argv[4] || 10000);

const wasmBytes = fs.readFileSync(wasmPath);
const mod = await WebAssembly.compile(wasmBytes);
const inst = await WebAssembly.instantiate(mod, {});
inst.exports.__wasm_call_ctors?.();
const { memory, blood_alloc, blood_free, fhir_validate, fhir_deidentify } = inst.exports;

const enc = new TextEncoder();
const dec = new TextDecoder();
const raw = fs.readFileSync(fixturePath, "utf8");
const inBytes = enc.encode(raw);
const inPtr = blood_alloc(inBytes.length, 16) >>> 0;
const outCap = 16384;
const outPtr = blood_alloc(outCap, 16) >>> 0;
new Uint8Array(memory.buffer).set(inBytes, inPtr);

function runValidate() {
  const n = fhir_validate(inPtr, inBytes.length, outPtr, outCap);
  if (n <= 0) throw new Error(`fhir_validate returned ${n}`);
  return n;
}

function runDeidentify() {
  const n = fhir_deidentify(inPtr, inBytes.length, 0, 2027, outPtr, outCap);
  if (n <= 0) throw new Error(`fhir_deidentify returned ${n}`);
  return n;
}

// Sanity + warmup
const vn = runValidate();
const vObj = JSON.parse(dec.decode(new Uint8Array(memory.buffer, outPtr, vn)));
const dn = runDeidentify();
const dObj = JSON.parse(dec.decode(new Uint8Array(memory.buffer, outPtr, dn)));
if (!vObj.valid || !dObj.age90PlusRedacted) {
  throw new Error("WASM benchmark sanity check failed");
}
for (let i = 0; i < 500; i++) {
  runValidate();
  runDeidentify();
}

function measure(fn) {
  const samples = [];
  const batch = Math.max(200, Math.floor(iters / 20));
  for (let s = 0; s < 20; s++) {
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < batch; i++) fn();
    samples.push(Number(process.hrtime.bigint() - t0) / batch);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

const valNs = measure(runValidate);
const deidNs = measure(runDeidentify);

blood_free(inPtr, inBytes.length);
blood_free(outPtr, outCap);

console.log(JSON.stringify({
  peer: "blood_wasm",
  wasm_bytes: wasmBytes.length,
  fixture_bytes: inBytes.length,
  validate_bundle_median_ns: Math.round(valNs),
  validate_bundle_ops_sec: Math.round(1e9 / valNs),
  deidentify_bundle_median_ns: Math.round(deidNs),
  deidentify_bundle_ops_sec: Math.round(1e9 / deidNs),
}, null, 2));

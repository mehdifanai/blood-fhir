#!/usr/bin/env node
/**
 * Smoke test for the compiled native `fhir_cli` binary (file arg, piped stdin, --ref-year, --salt-key).
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const binPath = path.resolve(process.argv[2] || path.join(import.meta.dirname, "fhir_cli_blood"));
const fixturePath = path.resolve(process.argv[3] || path.join(import.meta.dirname, "fixtures", "synthetic_bundle.json"));
const raw = fs.readFileSync(fixturePath, "utf8");

const valFile = JSON.parse(execFileSync(binPath, ["validate", fixturePath], { encoding: "utf8" }));
const deidFile = JSON.parse(execFileSync(binPath, ["deidentify", fixturePath], { encoding: "utf8" }));
const valStdin = JSON.parse(execFileSync(binPath, ["validate"], { input: raw + "\n", encoding: "utf8" }));
const deidResearch = JSON.parse(execFileSync(binPath, ["deidentify", "--research", "--ref-year", "2025"], { input: raw, encoding: "utf8" }));
const deidKeyed = JSON.parse(execFileSync(binPath, ["deidentify", "--salt-key", "smoke-test-secret", fixturePath], { encoding: "utf8" }));
const deidEnvKey = JSON.parse(
  execFileSync(binPath, ["deidentify", fixturePath], {
    encoding: "utf8",
    env: { ...process.env, BLOOD_FHIR_SALT_KEY: "smoke-env-secret" },
  })
);
const badDeid = spawnSync(binPath, ["deidentify"], { input: "{malformed", encoding: "utf8" });

const deidFileStr = JSON.stringify(deidFile.resource);
const deidKeyedStr = JSON.stringify(deidKeyed.resource);
const deidEnvKeyStr = JSON.stringify(deidEnvKey.resource);

const checks = [
  ["validate_file_ok", valFile.resourceType === "OperationOutcome" && valFile.valid === true],
  ["validate_stdin_ok", valStdin.resourceType === "OperationOutcome" && valStdin.valid === true],
  ["deidentify_default_secret_free_2027", deidFile.policy?.referenceYear === 2027 && deidFile.age90PlusRedacted === true && !deidFileStr.includes("900-12-3456") && !deidFileStr.includes("PSEUDO-")],
  ["deidentify_research_ref_year_2025", deidResearch.policy?.mode === "research_year_only" && deidResearch.policy?.referenceYear === 2025 && JSON.stringify(deidResearch.resource).includes('"birthDate":"1935"')],
  ["deidentify_keyed_salt_emits_pseudo", deidKeyed.policy?.keyedPseudonymization === true && deidKeyedStr.includes("PSEUDO-") && !deidKeyedStr.includes("MRN-884210")],
  ["deidentify_env_salt_key_emits_pseudo", deidEnvKey.policy?.keyedPseudonymization === true && deidEnvKeyStr.includes("PSEUDO-") && !deidEnvKeyStr.includes("MRN-884210")],
  ["deidentify_malformed_json_exits_nonzero", badDeid.status === 1 && String(badDeid.stdout || "").includes('"error":')],
];
const failed = checks.filter(([, ok]) => !ok).map(([n]) => n);
if (failed.length > 0) {
  console.error(`[FAIL] fhir_cli smoke failed: ${failed.join(", ")}`);
  process.exit(1);
}
console.log(`[PASS] fhir_cli native smoke: ${checks.length}/${checks.length} checks`);

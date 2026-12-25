#!/usr/bin/env node
// Static proof that the desktop core does not depend on the optional scientific engines.
// Core = everything that must work with no Python, ASE or GPAW: projects, materials, plans, history, stored results,
// evidence, export and configuration. Engine code = the modules that start Python/WSL processes.
//
// Rust: core modules may not use the engine, the managed runtime, the GPAW launcher or the EOS engine, and may not
//       mention a Python interpreter in non-test code.
// TypeScript: only engine panels and bridges may import the engine bridges.
//
// Usage: node scripts/validation/audit_core_independence.mjs   (exit 1 on any violation)

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootFlag = process.argv.indexOf("--root");
const root = rootFlag >= 0 ? path.resolve(process.argv[rootFlag + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const rustDir = path.join(root, "src-tauri", "src");
const srcDir = path.join(root, "src");

const RUST_CORE = [/^project_save\.rs$/, /^scientific_materials/, /^scientific_plans/, /^performance_records/, /^store_listing/, /^data_root\.rs$/, /^notices\.rs$/, /^run_id\.rs$/, /^engine_runs\.rs$/, /^engine_handoff_save\.rs$/, /^gpaw_studies/, /^webview_guard\.rs$/];
const RUST_FORBIDDEN = [
  [/crate::engine(?!_runs|_handoff_save)\b/, "uses the engine host"],
  [/crate::engine_(config|diagnostics)/, "uses the engine configuration"],
  [/crate::managed_runtime/, "uses the managed runtime"],
  [/crate::gpaw(?!_studies)\b/, "uses the GPAW launcher"],
  [/crate::gpaw_launch/, "uses the GPAW launcher"],
  [/crate::eos_fit/, "uses the EOS engine"],
  [/crate::process_tree/, "starts engine processes"],
  [/\bpython/i, "mentions a Python interpreter"],
];
const ENGINE_TS = new Set(["core/engineBridge", "core/engineSettings", "core/eosFit", "core/gpawBridge", "core/engineInput", "components/EnginePilotPanel", "components/EngineSettingsPanel", "components/GpawStaticPanel", "components/GpawConvergenceView"]);
// Reviewed exceptions: the file imports an engine module only for an action that degrades with a message when no engine exists.
const TS_EXCEPTIONS = { "components/ScientificStudiesView": "eosFit: the EOS fit button only; stored studies display without it" };

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const violations = [];
let rustChecked = 0;
for (const file of walk(rustDir).filter((f) => f.endsWith(".rs"))) {
  const rel = path.relative(rustDir, file).replaceAll("\\", "/");
  const top = rel.split("/")[0];
  if (!RUST_CORE.some((re) => re.test(top))) continue;
  if (/(^|\/)(tests?|.*_(tests|faults|contract))\.rs$/.test(rel) || /listing_contract|persistence_faults|write_faults/.test(rel)) continue;
  let text = readFileSync(file, "utf8");
  const cut = text.indexOf("#[cfg(test)]");
  if (cut >= 0) text = text.slice(0, cut);
  rustChecked += 1;
  // Comments are prose, not dependencies.
  const code = text.split(/\r?\n/).filter((line) => !/^\s*\/\//.test(line)).join("\n");
  for (const [re, why] of RUST_FORBIDDEN) if (re.test(code)) violations.push(`${rel}: ${why}`);
}

let tsChecked = 0;
for (const file of walk(srcDir).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.(ts|tsx)$/.test(f))) {
  const rel = path.relative(srcDir, file).replaceAll("\\", "/").replace(/\.(ts|tsx)$/, "");
  if (ENGINE_TS.has(rel)) continue;
  tsChecked += 1;
  const text = readFileSync(file, "utf8");
  for (const match of text.matchAll(/^(import|export)\b([\s\S]*?)\bfrom\s+["']([^"']+)["']/gm)) {
    if (/^\s*type\b/.test(match[2])) continue;
    const spec = match[3];
    if (!spec.startsWith(".")) continue;
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
    if (ENGINE_TS.has(target) && !(TS_EXCEPTIONS[rel] ?? "").startsWith(target.split("/")[1])) violations.push(`${rel}: imports engine module ${target}`);
  }
}

console.log(`core independence: ${rustChecked} Rust core files, ${tsChecked} non-engine TypeScript files checked`);
for (const [file, why] of Object.entries(TS_EXCEPTIONS)) console.log(`  reviewed exception: ${file} (${why})`);
if (violations.length) {
  for (const v of violations) console.log(`VIOLATION ${v}`);
  process.exit(1);
}
console.log("OK: the core does not depend on the scientific engines.");

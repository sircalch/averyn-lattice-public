// Privacy verifier for distribution artifacts. Scans a folder (by default the frontend build, dist/) for private paths and checks that
// every file is permitted by the policy in distribution-policy.json. It fails if a permitted-file rule is broken or a private path is
// found outside the allowed false-positive patterns.
//
// It never prints matched text: it reports the file (relative path only), the category, the form (escaped, backslash, forward slash)
// and counts. Run before any distribution:
//   node scripts/validation/verify_distribution_privacy.mjs [root] [--policy file] [--out report.json]
// Exit code 0: nothing private and nothing unpermitted. Exit code 1: at least one violation. Exit code 2: the folder cannot be read.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** Loads and compiles a policy. Regexes are compiled once; a bad regex is reported, never ignored. */
export function loadPolicy(file) {
  const raw = JSON.parse(readFileSync(file, "utf8"));
  if (raw.schema !== "averyn.distribution-policy/1") throw new Error("Unknown policy schema.");
  return {
    ...raw,
    permitted: raw.distributionAllowed.map((source) => new RegExp(source)),
    patterns: raw.privatePatterns.map((p) => ({ ...p, compiled: new RegExp(p.regex, "g") })),
    allowed: raw.allowedMatchPatterns.map((source) => new RegExp(source)),
  };
}

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (entry.isFile()) files.push(full);
  }
  return files.sort();
}

/** Form of a match, without its text: escaped (two backslashes), backslash, or forward slash. */
function formOf(text) {
  if (text.includes("\\\\")) return "escaped";
  if (text.includes("\\")) return "backslash";
  return "forward_slash";
}

/**
 * Scans one folder against a policy. Pure apart from reading the files. Returns a report with no matched text.
 * A derived file (policy.derivedFiles) is permitted only when its hash equals the derived hash in its derivation manifest.
 */
/**
 * The precache list of the service worker. Every entry must be the application root, or a file that exists in the distribution and
 * is permitted by the policy. A demonstration page therefore cannot enter the cache of a new version through this list. Pure.
 */
export function checkPrecache(swText, absoluteRoot, policy) {
  const problems = [];
  const shell = /const SHELL_URLS = \[([\s\S]*?)\];/.exec(swText);
  if (!shell) return ["the service worker has no precache list"];
  const entries = [...shell[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const build = /const BUILD_ASSETS = (\[[^\]]*\]);/.exec(swText);
  if (!build) {
    problems.push("the service worker has no build asset list");
  } else {
    try {
      entries.push(...JSON.parse(build[1]));
    } catch {
      problems.push("the build asset list of the service worker is not valid");
    }
  }
  for (const entry of entries) {
    if (entry === "./") continue;
    const rel = entry.replace(/^\.\//, "");
    if (!existsSync(join(absoluteRoot, rel))) {
      problems.push(`precache entry not found in the distribution: ${rel}`);
      continue;
    }
    const permitted = policy.permitted.some((re) => re.test(rel)) || Boolean(policy.derivedFiles?.[rel]);
    if (!permitted || rel.endsWith(".map")) problems.push(`precache entry is not permitted: ${rel}`);
  }
  return problems;
}

export function scanDistribution({ root, policy, repoRoot = join(here, "..", ".."), allowSourcemaps = false }) {
  const absolute = resolve(root);
  if (!existsSync(absolute) || !statSync(absolute).isDirectory()) {
    return { ok: false, unreadable: true, root: "(not a folder)", files: [], totals: {} };
  }
  const files = walk(absolute);
  const report = {
    root: "(distribution root)",
    policy: policy.schema,
    files: [],
    totals: { scanned: files.length, notPermitted: 0, derivationProblems: 0, privateMatches: 0, suppressed: 0 },
  };
  for (const file of files) {
    const rel = relative(absolute, file).split(sep).join("/");
    const entry = { path: rel, notPermitted: false, derivationProblem: null, violations: {}, forms: {}, suppressed: 0 };
    const bytes = readFileSync(file);
    const derivedRule = policy.derivedFiles?.[rel];
    if (derivedRule) {
      // Derived files: the manifest must exist and must record exactly this file's hash.
      const manifestPath = join(repoRoot, derivedRule);
      if (!existsSync(manifestPath)) {
        entry.derivationProblem = "derivation manifest missing";
      } else {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        const actual = createHash("sha256").update(bytes).digest("hex");
        if (manifest.derived?.sha256 !== actual) entry.derivationProblem = "file differs from its derivation manifest";
      }
      if (entry.derivationProblem) report.totals.derivationProblems += 1;
    } else {
      entry.notPermitted = !policy.permitted.some((re) => re.test(rel));
    }
    // Source maps expose the product source text: they are refused in a distribution unless the build was made as an internal debug build.
    if (rel.endsWith(".map") && !allowSourcemaps) {
      entry.notPermitted = true;
      entry.reason = "source maps are not permitted in a distribution";
    }
    if (entry.notPermitted) report.totals.notPermitted += 1;
    const text = bytes.toString("latin1");
    for (const pattern of policy.patterns) {
      for (const match of text.matchAll(pattern.compiled)) {
        if (policy.allowed.some((re) => re.test(match[0]))) {
          entry.suppressed += 1;
          report.totals.suppressed += 1;
          continue;
        }
        entry.violations[pattern.id] = (entry.violations[pattern.id] ?? 0) + 1;
        const form = formOf(match[0]);
        entry.forms[form] = (entry.forms[form] ?? 0) + 1;
        report.totals.privateMatches += 1;
      }
    }
    if (entry.notPermitted || entry.derivationProblem || Object.keys(entry.violations).length > 0) report.files.push(entry);
  }
  const swFile = join(absolute, "sw.js");
  report.precacheProblems = existsSync(swFile) ? checkPrecache(readFileSync(swFile, "utf8"), absolute, policy) : [];
  report.totals.precacheProblems = report.precacheProblems.length;
  report.ok = report.totals.notPermitted === 0 && report.totals.derivationProblems === 0 && report.totals.privateMatches === 0 && report.precacheProblems.length === 0;
  return report;
}

function printReport(report, policy) {
  const names = Object.fromEntries(policy.patterns.map((p) => [p.id, p.category]));
  if (report.unreadable) {
    console.log("The distribution folder cannot be read. Nothing was verified.");
    return;
  }
  for (const entry of report.files) {
    if (entry.notPermitted) console.log(`NOT PERMITTED  ${entry.path}  (${entry.reason ?? "the policy does not list this file"})`);
    if (entry.derivationProblem) console.log(`DERIVATION     ${entry.path}  (${entry.derivationProblem})`);
    for (const [id, count] of Object.entries(entry.violations)) {
      const forms = Object.entries(entry.forms).map(([f, n]) => `${f}:${n}`).join(" ");
      console.log(`PRIVATE        ${entry.path}  [${names[id] ?? id}]  count=${count}  forms=${forms}`);
    }
    if (entry.suppressed > 0) console.log(`ALLOWED        ${entry.path}  false-positive patterns suppressed=${entry.suppressed}`);
  }
  const t = report.totals;
  console.log(`\nScanned ${t.scanned} files. Not permitted: ${t.notPermitted}. Private matches: ${t.privateMatches}. Suppressed false positives: ${t.suppressed}.`);
  console.log(report.ok ? "VERDICT: PASS" : "VERDICT: FAIL");
}

async function main(argv) {
  const args = argv.slice(2);
  const option = (name, fallback) => {
    const i = args.indexOf(name);
    return i === -1 ? fallback : args[i + 1];
  };
  const positional = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")));
  // Profile "desktop": the private test package (explicit list, manifest, executable and engine checks). Profile "frontend" (default)
  // is the distribution check of dist/ described above. The two policies are separate files and are never merged.
  if (option("--profile", "frontend") === "desktop") {
    const { loadDesktopPolicy, verifyDesktopPackage, describeVerdict, DEFAULT_REPO, DEFAULT_DESKTOP_POLICY } = await import("./desktop_package.mjs");
    const desktopRoot = positional[0];
    if (!desktopRoot) throw new Error("The desktop profile needs the package folder.");
    const repoOption = option("--repo", DEFAULT_REPO);
    const result = verifyDesktopPackage({
      root: desktopRoot,
      policy: loadDesktopPolicy(option("--policy", DEFAULT_DESKTOP_POLICY)),
      repoRoot: repoOption === "none" ? null : repoOption,
      expectedManifestSha256: option("--expected-manifest-sha256", null),
      expectedExecutableSha256: option("--expected-exe-sha256", null),
    });
    const verdict = describeVerdict(result);
    for (const v of result.violations) console.log(`${v.category.toUpperCase().padEnd(20)} ${v.path}  (${v.detail})`);
    console.log(`\nFiles checked: ${verdict.files_checked}. Violations: ${result.violations.length}.`);
    console.log(`VERDICT: ${verdict.verdict}`);
    if (result.ok) console.log(`${verdict.status}  ${verdict.clean_windows}`);
    if (option("--out", null)) writeFileSync(option("--out", null), JSON.stringify(verdict, null, 2));
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  const root = positional[0] ?? join(here, "..", "..", "dist");
  const policyFile = option("--policy", join(here, "distribution-policy.json"));
  const out = option("--out", null);
  const policy = loadPolicy(policyFile);
  const report = scanDistribution({ root, policy, allowSourcemaps: args.includes("--allow-sourcemaps") });
  printReport(report, policy);
  if (out) writeFileSync(out, JSON.stringify(report, null, 2));
  if (report.unreadable) process.exitCode = 2;
  else process.exitCode = report.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv).catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  });
}

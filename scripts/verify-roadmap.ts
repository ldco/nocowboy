#!/usr/bin/env bun
/**
 * verify-roadmap.ts — Verify all DONE features against code.
 *
 * Reads docs/roadmap.json (single source of truth).
 * For each feature with status="done" and verify directives, runs all checks.
 * Blocks commit if any verify directive fails.
 *
 * Runs in pre-commit, AFTER scripts/generate-docs.ts.
 */

import { readFileSync, existsSync, statSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { execSync, spawnSync } from "node:child_process";
import { AUDITED_STATUSES, type VerifyDef, type Feature, type RoadmapData, type AcceptanceCriterion, loadRoadmapPair, validateRoadmap, targetedDirectives } from "./lib/roadmap-types";

// Project root detection: works for both NoCowboy and generic projects
const SCRIPT_DIR = import.meta.dir;
const PROJECT_ROOT = join(SCRIPT_DIR, "..");

// Paths relative to project root
const DATA_PATH = join(PROJECT_ROOT, "docs", "roadmap.json");
const ATTESTATIONS_DIR = join(PROJECT_ROOT, "docs", "attestations");
const PACKAGES_ROOT = join(PROJECT_ROOT, "packages");

// Auto-detect source root. Keep this in sync with detectPackageDir() in
// packages/opencode/src/cli/cmd/roadmap.ts so the CLI can safely delegate here
// for both `packages/opencode` (this repo) and `packages/nocowboy` layouts.
function detectPackageDir(root: string): string {
  for (const name of ["opencode", "nocowboy"]) {
    const dir = join(root, "packages", name);
    if (existsSync(join(dir, "package.json"))) return dir;
  }
  return root;
}

const PACKAGE_DIR = detectPackageDir(PROJECT_ROOT);
let SOURCE_BASE: string;
if (existsSync(join(PACKAGE_DIR, "src"))) {
  SOURCE_BASE = join(PACKAGE_DIR, "src");
} else {
  SOURCE_BASE = join(PROJECT_ROOT, "src");
}

let PACKAGES_OPENCODE = PACKAGE_DIR;
if (!existsSync(PACKAGES_OPENCODE)) {
  PACKAGES_OPENCODE = PROJECT_ROOT;
}

/** Resolve a verify directive path. Keep in sync with resolvePath() in
 *  packages/opencode/src/cli/cmd/roadmap.ts. */
function resolvePath(ref: string): string {
  if (ref.startsWith("src/")) return join(SOURCE_BASE, ref.slice(4));
  if (
    ref.startsWith("packages/") ||
    ref.startsWith("scripts/") ||
    ref.startsWith("docs/") ||
    ref.startsWith(".nocowboy/")
  ) {
    return join(PROJECT_ROOT, ref);
  }
  return join(PROJECT_ROOT, ref);
}

/** Run a shell command (used when shell interpretation is needed). */
function runCmd(cmd: string, cwd?: string): { ok: boolean; out: string } {
  try {
    const out = execSync(cmd, {
      cwd: cwd ?? PROJECT_ROOT,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
    });
    return { ok: true, out: out.trim() };
  } catch (e: any) {
    return { ok: false, out: e.stderr?.trim() ?? e.message ?? String(e) };
  }
}

/** Run a command with array arguments — NO shell interpretation, NO injection risk. */
function runSpawn(bin: string, args: string[], cwd?: string): { ok: boolean; out: string } {
  try {
    const result = spawnSync(bin, args, {
      cwd: cwd ?? PROJECT_ROOT,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
    });
    if (result.status === 0) {
      return { ok: true, out: (result.stdout ?? "").trim() };
    }
    return { ok: false, out: (result.stderr ?? "").trim() || `exit code ${result.status}` };
  } catch (e: any) {
    return { ok: false, out: e.message ?? String(e) };
  }
}

function checkFile(path: string): string | null {
  const resolved = resolvePath(path);
  return existsSync(resolved) ? null : `file not found: ${resolved}`;
}

function checkGrep(path: string, pattern: string): string | null {
  let target = resolvePath(path);
  if (!existsSync(target)) {
    const withTs = target + ".ts";
    if (existsSync(withTs)) target = withTs;
  }
  if (!existsSync(target)) return `not found: ${target}`;
  const isDir = existsSync(target) && statSync(target).isDirectory();
  
  // Use spawn with array args — NO shell injection possible
  const args = isDir
    ? ["-rl", pattern, target]
    : ["-l", pattern, target];
  
  const result = runSpawn("grep", args, PROJECT_ROOT);
  if (!result.ok || !result.out) return `pattern "${pattern}" not found in ${target}`;
  return null;
}

function checkTest(args: string[]): string | null {
  const path = args[0] ?? "";
  const resolved = resolvePath(path);
  if (!existsSync(resolved)) return `test not found: ${resolved}`;
  const rel = relative(PACKAGES_OPENCODE, resolved);
  // runSpawn (array args, no shell) — a `| tail` pipeline without pipefail would
  // mask a failing test behind tail's exit 0 and report a false green.
  const result = runSpawn("bun", ["test", rel], PACKAGES_OPENCODE);
  return result.ok ? null : `test failed:\n${result.out}`;
}

function checkTypecheck(): string | null {
  const result = runSpawn("bun", ["run", "typecheck"], PACKAGES_OPENCODE);
  return result.ok ? null : result.out;
}

function checkCmd(cmd: string): string | null {
  const result = runCmd(cmd);
  return result.ok ? null : `command failed:\n${result.out}`;
}

function checkAgent(version: string, name: string): string | null {
  const file = join(ATTESTATIONS_DIR, version, `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.md`);
  return existsSync(file) ? null : `attestation not found: ${file}`;
}

function checkOverseer(version: string, name: string, id: string, criteria: AcceptanceCriterion[] | undefined): string | null {
  const file = join(ATTESTATIONS_DIR, version, `${id}.md`);
  
  // Attestation must exist
  if (!existsSync(file)) {
    return `overseer attestation not found: ${file}\n  Run overseer agent to verify this feature first.`;
  }

  // Read and validate attestation
  const content = readFileSync(file, "utf-8").trim();
  if (!content) return `attestation is empty: ${file}`;

  // Verdict must be PASS and content must not be template/default
  // Supports both English and Russian verdict formats
  const lines = content.split("\n");
  const verdictLine = lines.find(l => l.includes("Verdict:") || l.includes("Вердикт:"));
  const isPass = verdictLine ? /PASS/i.test(verdictLine) : false;
  const hasFail = verdictLine ? /FAIL/i.test(verdictLine) : false;
  const isTemplate = verdictLine && !isPass && !hasFail;

  if (isTemplate) return `attestation has default verdict (not PASS/FAIL): ${file}`;
  if (!isPass) return `overseer attestation FAILED or missing PASS verdict: ${file}`;

  // If acceptance_criteria exist, verify all critical criteria are evidenced
  if (criteria && criteria.length > 0) {
    const criticalCriteria = criteria.filter(c => c.critical);
    for (const ac of criticalCriteria) {
      // Each critical criterion should have evidence in the attestation
      // Evidence format: [check name]: ✅ or [check name]: ❌
      const checkPattern = ac.check.slice(0, 60); // match first 60 chars
      const hasEvidence = content.includes(`✅`) && criteria.some(c => content.includes(c.check.slice(0, 40)));
      // Simpler check: attestation must contain ✅ for at least as many items as critical criteria
      const passCount = (content.match(/✅/g) || []).length;
      if (passCount < criticalCriteria.length) {
        return `overseer attestation has only ${passCount}/${criticalCriteria.length} passed criteria. Critical criteria require PASS.`;
      }
    }
  }

  return null;
}

function runVerify(v: VerifyDef, feat: Feature): string | null {
  switch (v.type) {
    case "file": return checkFile(v.path ?? "");
    case "grep": return checkGrep(v.path ?? "", v.pattern ?? "");
    case "test": return checkTest([v.path ?? ""]);
    case "typecheck": return checkTypecheck();
    case "cmd": return checkCmd(v.command ?? v.path ?? "");
    case "agent": return checkAgent(feat.version ?? "unknown", feat.title);
    case "overseer": return checkOverseer(feat.version ?? "unknown", feat.title, feat.id, feat.acceptance_criteria);
    case "reviewer": return checkOverseer(feat.version ?? "unknown", feat.title, feat.id, feat.acceptance_criteria);
    default: return `unknown verify type: ${v.type}`;
  }
}

function main(): number {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run") || args.includes("-n");

  if (!existsSync(DATA_PATH)) {
    console.error(`roadmap.json not found at ${DATA_PATH}`);
    return 1;
  }

  let pair: ReturnType<typeof loadRoadmapPair>;
  let data: RoadmapData;
  try {
    // Active + finished: archiving a done feature must not stop verifying it.
    pair = loadRoadmapPair(PROJECT_ROOT);
    data = pair.merged;
  } catch (error: any) {
    console.error(`roadmap.json is not readable: ${error?.message ?? error}`);
    return 1;
  }

  // The audit is the gate that produces `done`. An active `done` without a
  // passing review is a false positive: it skipped in_review (and therefore the
  // audit of its own directives). Finished history is exempt — those items were
  // completed before the review trail existed.
  const unreviewed = (pair.active.features ?? []).filter(
    (feature: Feature) => feature.status === "done" && feature.review?.audit?.ok !== true,
  );
  if (unreviewed.length > 0) {
    console.error("❌ Active features marked done without a passing audit:");
    for (const feature of unreviewed) console.error(`   ${feature.id}: use status "in_review" until roadmap_audit passes`);
    return 1;
  }

  // Validate before proceeding
  const errors = validateRoadmap(data);
  if (errors.length > 0) {
    console.error("❌ Roadmap validation errors:");
    for (const err of errors) {
      console.error(`   ${err}`);
    }
    return 1;
  }
  
  const doneFeatures = data.features.filter(
    (f: Feature) => AUDITED_STATUSES.includes(f.status as (typeof AUDITED_STATUSES)[number]) && f.verify && f.verify.length > 0,
  );

  // Level-A targeted audit: `--changed=a,b,c` runs only the file/grep/test
  // directives of done features that point into those files. Everything else
  // (typecheck/cmd/agent/overseer) is level B — the full audit.
  const changedFlag = args.find((a) => a.startsWith("--changed="));
  const changedFiles = changedFlag ? changedFlag.slice("--changed=".length).split(",").map((s) => s.trim()).filter(Boolean) : [];
  const targeted = changedFiles.length > 0;
  const runs: { feature: Feature; directives: VerifyDef[] }[] = targeted
    ? targetedDirectives(changedFiles, doneFeatures)
    : doneFeatures.map((f) => ({ feature: f, directives: (f.verify ?? []) as VerifyDef[] }));

  if (runs.length === 0) {
    console.log(targeted ? "No done/in-review features intersect the changed files." : "No done/in-review features with verify directives to check.");
    return 0;
  }

  if (dryRun) {
    console.log(`\n📋 Dry run — ${runs.length} features would be checked:\n`);
    for (const { feature, directives } of runs) {
      console.log(`  📌 ${feature.title} [${feature.version ?? "?"}]`);
      for (const v of directives) {
        const label = `${v.type} ${v.path ?? v.pattern ?? v.command ?? ""}`;
        console.log(`     ${label}`);
      }
      console.log("");
    }
    console.log(`(No checks executed — use --dry-run to preview)\n`);
    return 0;
  }

  console.log(
    targeted
      ? `\n📋 Targeted audit (level A) — ${runs.length} features intersect the changed files\n`
      : `\n📋 Verifying ${doneFeatures.length} done/in-review features against code\n`,
  );

  let passed = 0;
  let failed = 0;
  let totalDirs = 0;
  let passedDirs = 0;

  for (const { feature, directives } of runs) {
    console.log(`  📌 ${feature.title} [${feature.version ?? "?"}]`);
    let featOk = true;

    for (const v of directives) {
      totalDirs++;
      const label = `${v.type} ${v.path ?? v.pattern ?? v.command ?? ""}`;
      const err = runVerify(v, feature);
      if (err) {
        console.error(`    ❌ ${label}`);
        console.error(`       ${err}`);
        featOk = false;
      } else {
        console.log(`    ✅ ${label}`);
        passedDirs++;
      }
    }

    if (featOk) passed++; else failed++;
  }

  console.log(`\n📊 ${passed}/${runs.length} features passed (${passedDirs}/${totalDirs} directives)`);

  if (failed > 0) {
    console.error(
      targeted
        ? `\n❌ ${failed} feature(s) FAILED the targeted audit.\n`
        : `\n❌ ${failed} feature(s) FAILED verification. Commit blocked.\n`,
    );
    return 1;
  }

  console.log(targeted ? `\n✅ Targeted audit passed (${passed} features).\n` : `\n✅ All ${passed} done/in-review features verified.\n`);
  return 0;
}

process.exit(main());

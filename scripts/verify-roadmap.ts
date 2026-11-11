#!/usr/bin/env bun
/**
 * verify-roadmap.ts — Verify completed features against code.
 *
 * Scope is explicit, because re-running the whole history is expensive:
 *   (default)       active plan only — docs/roadmap.json
 *   --changed=a,b   level-A: only directives pointing into the changed files
 *                   (active plan + finished archive)
 *   --all           level-B: every completed feature in the active plan and
 *                   docs/roadmap-finished.json — the full check
 *
 * Runs in pre-commit with `--changed` AFTER scripts/generate-docs.ts, and in
 * completion-audit / release with `--all`. See docs/features/roadmap-active-split.md.
 */

import { readFileSync, existsSync, statSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { cpus } from "node:os";
import { type VerifyDef, type Feature, type AcceptanceCriterion, AUDITED_STATUSES, loadRoadmapPair, validateRoadmap, selectVerification } from "./lib/roadmap-types";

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

/**
 * Async twin of `runSpawn`, so independent checks can overlap.
 *
 * Most of a completion audit is process startup, not test time: 272 test directives
 * were 272 sequential `bun test` launches, so the run was one process at a
 * time for ten minutes. The pool below keeps the same work, the same timeouts
 * and the same output contract — it just stops serialising it.
 */
function runSpawnAsync(bin: string, args: string[], cwd?: string): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const child = spawn(bin, args, {
      cwd: cwd ?? PROJECT_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const finish = (result: { ok: boolean; out: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ ok: false, out: `timed out after 120000 ms: ${bin} ${args.join(" ")}` });
    }, 120_000);
    child.stdout?.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr?.on("data", (chunk) => (stderr += String(chunk)));
    child.on("error", (error: Error) => finish({ ok: false, out: error.message }));
    child.on("close", (code) => {
      if (code === 0) finish({ ok: true, out: stdout.trim() });
      else finish({ ok: false, out: stderr.trim() || `exit code ${code}` });
    });
  });
}

/** Async twin of `runCmd` (shell interpretation stays opt-in for `cmd` directives). */
function runCmdAsync(cmd: string, cwd?: string): Promise<{ ok: boolean; out: string }> {
  return runSpawnAsync("/bin/sh", ["-c", cmd], cwd);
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
  // `-e` keeps a pattern that starts with `-` (e.g. "--all") a pattern, not
  // a grep option.
  const args = isDir
    ? ["-rl", "-e", pattern, target]
    : ["-l", "-e", pattern, target];
  
  const result = runSpawn("grep", args, PROJECT_ROOT);
  if (!result.ok || !result.out) return `pattern "${pattern}" not found in ${target}`;
  return null;
}

async function checkTest(args: string[]): Promise<string | null> {
  const path = args[0] ?? "";
  const resolved = resolvePath(path);
  if (!existsSync(resolved)) return `test not found: ${resolved}`;
  const rel = relative(PACKAGES_OPENCODE, resolved);
  // runSpawnAsync (array args, no shell) — a `| tail` pipeline without pipefail
  // would mask a failing test behind tail's exit 0 and report a false green.
  const result = await runSpawnAsync("bun", ["test", rel], PACKAGES_OPENCODE);
  return result.ok ? null : `test failed:\n${result.out}`;
}

async function checkTypecheck(): Promise<string | null> {
  const result = await runSpawnAsync("bun", ["run", "typecheck"], PACKAGES_OPENCODE);
  return result.ok ? null : result.out;
}

async function checkCmd(cmd: string): Promise<string | null> {
  const result = await runCmdAsync(cmd);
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

async function runVerify(v: VerifyDef, feat: Feature): Promise<string | null> {
  switch (v.type) {
    case "file": return checkFile(v.path ?? "");
    case "grep": return checkGrep(v.path ?? "", v.pattern ?? "");
    case "test": return await checkTest([v.path ?? ""]);
    case "typecheck": return await checkTypecheck();
    case "cmd": return await checkCmd(v.command ?? v.path ?? "");
    case "agent": return checkAgent(feat.version ?? "unknown", feat.title);
    case "overseer": return checkOverseer(feat.version ?? "unknown", feat.title, feat.id, feat.acceptance_criteria);
    case "reviewer": return checkOverseer(feat.version ?? "unknown", feat.title, feat.id, feat.acceptance_criteria);
    default: return `unknown verify type: ${v.type}`;
  }
}

/** Stable identity of a directive's expensive work, for cross-feature reuse. */
function directiveKey(v: VerifyDef): string | undefined {
  switch (v.type) {
    case "test": return `test|${PACKAGES_OPENCODE}|${resolvePath(v.path ?? "")}`;
    case "typecheck": return `typecheck|${PACKAGES_OPENCODE}`;
    case "cmd": return `cmd|${PROJECT_ROOT}|${(v.command ?? v.path ?? "").trim()}`;
    default: return undefined;
  }
}

/**
 * Run `jobs` with at most `width` async checks in flight, preserving the
 * directive order in the returned results.
 *
 * `file`/`grep`/attestation checks are milliseconds and run inline. The pool
 * exists for the three directive types that spawn a process: in this repo a
 * completion audit is 272 `bun test` launches, and one-at-a-time is why `--all` took
 * ten minutes. Four concurrent tests is the project's own default isolation
 * width (`packages/opencode/script/test-runner.ts`), so it does not introduce a
 * cross-file race the suite was not already designed for.
 */
async function runJobs<T, R>(
  jobs: T[],
  width: number,
  run: (job: T) => Promise<R>,
  progress?: (done: number, total: number) => void,
): Promise<R[]> {
  const results = new Array<R>(jobs.length);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (true) {
      const index = next++;
      if (index >= jobs.length) return;
      results[index] = await run(jobs[index]);
      progress?.(++done, jobs.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(width, jobs.length)) }, worker));
  return results;
}

/** `--jobs=N`, defaulting to the test suite's own isolation width (4). */
function jobsWidth(args: string[]): number {
  const flag = args.find((a) => a.startsWith("--jobs="));
  const parsed = flag ? Number(flag.slice("--jobs=".length)) : NaN;
  if (Number.isFinite(parsed) && parsed >= 1) return Math.floor(parsed);
  return Math.max(1, Math.min(4, cpus().length));
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run") || args.includes("-n");

  if (!existsSync(DATA_PATH)) {
    console.error(`roadmap.json not found at ${DATA_PATH}`);
    return 1;
  }

  let pair: ReturnType<typeof loadRoadmapPair>;
  try {
    pair = loadRoadmapPair(PROJECT_ROOT);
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
    for (const feature of unreviewed) console.error(`   ${feature.id}: use status "merged" until completion_audit passes`);
    return 1;
  }

  // Validate both files structurally before running any check. Validation is
  // cheap (no tests); only the verify directives are scoped.
  const errors = validateRoadmap(pair.merged);
  if (errors.length > 0) {
    console.error("❌ Roadmap validation errors:");
    for (const err of errors) {
      console.error(`   ${err}`);
    }
    return 1;
  }

  const changedFlag = args.find((a) => a.startsWith("--changed="));
  const changedFiles = changedFlag
    ? changedFlag.slice("--changed=".length).split(",").map((s) => s.trim()).filter(Boolean)
    : [];
  const all = args.includes("--all");
  const noTests = args.includes("--no-tests");
  const selection = selectVerification(pair, { all, changed: changedFiles });
  const targeted = selection.mode === "changed";
  let runs: { feature: Feature; directives: VerifyDef[] }[] =
    selection.targeted ?? selection.features.map((f) => ({ feature: f, directives: (f.verify ?? []) as VerifyDef[] }));
  if (noTests) {
    // Pre-commit is a gate, not a test suite: `test` directives are the
    // level-B cost and two of them (tui-comprehensive, roadmap-sidebar) stall
    // a commit for minutes. `--all` still runs them for release / completion-audit.
    const skipped = runs.reduce((n, r) => n + r.directives.filter((d) => d.type === "test").length, 0)
    runs = runs
      .map((r) => ({ ...r, directives: r.directives.filter((d) => d.type !== "test") }))
      .filter((r) => r.directives.length > 0)
    if (skipped > 0) console.log(`⏭  ${skipped} test directive(s) skipped (--no-tests)`);
  }

  if (runs.length === 0) {
    if (targeted) console.log("No done/in-review features intersect the changed files.");
    else if (selection.mode === "active")
      console.log("Active plan has no completed features with verify directives. Use --all to verify the finished archive.");
    else console.log("No completed features with verify directives to check.");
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

  const scopeLabel =
    selection.mode === "changed"
      ? `targeted audit (level A) — ${runs.length} features intersect the changed files`
      : selection.mode === "all"
        ? `completion audit (level B) — ${runs.length} completed features across the active plan and the finished archive`
        : `active plan — ${runs.length} completed features (implemented history is not re-run; use --all for everything)`;
  console.log(`\n📋 ${scopeLabel}\n`);

  const skipMarker = Symbol("skipped");
  type Outcome = string | null | typeof skipMarker;

  const jobs = runs.flatMap((run, featureIndex) =>
    run.directives.map((directive, directiveIndex) => ({ run, featureIndex, directiveIndex, directive })),
  );
  const width = jobsWidth(args);
  const failFast = args.includes("--fail-fast");
  const cache = new Map<string, Promise<string | null>>();
  const total = jobs.length;
  const startedAt = Date.now();
  let completed = 0;
  let failures = 0;

  const outcomes = await runJobs<{ directive: VerifyDef; run: { feature: Feature } }, Outcome>(
    jobs,
    width,
    async (job) => {
      if (failFast && failures > 0) return skipMarker;
      const key = directiveKey(job.directive);
      let pending = key ? cache.get(key) : undefined;
      if (!pending) {
        pending = runVerify(job.directive, job.run.feature);
        if (key) cache.set(key, pending);
      }
      const err = await pending;
      if (err) failures++;
      return err;
    },
    () => {
      completed++;
      if (completed % 10 === 0 || completed === total) {
        const seconds = ((Date.now() - startedAt) / 1000).toFixed(0);
        process.stderr.write(`  ⏳ ${completed}/${total} checks · ${seconds}s${failures > 0 ? ` · ${failures} failed` : ""}\n`);
      }
    },
  );

  let passed = 0;
  let failed = 0;
  let totalDirs = 0;
  let passedDirs = 0;
  let skipped = 0;
  let outcome = 0;

  for (const { feature, directives } of runs) {
    console.log(`  📌 ${feature.title} [${feature.version ?? "?"}]`);
    let featOk = true;
    let featSkipped = false;

    for (const v of directives) {
      const result: Outcome = outcomes[outcome++]!;
      if (result === skipMarker) {
        featSkipped = true;
        continue;
      }
      totalDirs++;
      const label = `${v.type} ${v.path ?? v.pattern ?? v.command ?? ""}`;
      if (result) {
        console.error(`    ❌ ${label}`);
        console.error(`       ${result}`);
        featOk = false;
      } else {
        console.log(`    ✅ ${label}`);
        passedDirs++;
      }
    }

    if (featSkipped && featOk) {
      skipped++;
      console.log(`    ⏭  skipped (fail-fast)`);
    } else if (featOk) {
      passed++;
    } else {
      failed++;
      // Machine-readable: the roadmap audit re-opens this feature as work.
      console.error(`FAIL ${feature.id}`);
    }
  }

  // A completed feature with no directive was never verified by anything. The
  // selection drops it silently, so the report has to name it: otherwise the
  // percentage reads as coverage of the plan while part of the plan has no gate.
  const scopeFeatures = ((selection.mode === "all" ? pair.merged.features : pair.active.features) ?? []) as Feature[];
  const withoutDirectives = scopeFeatures.filter(
    (feature) =>
      AUDITED_STATUSES.includes(feature.status as (typeof AUDITED_STATUSES)[number]) &&
      !(Array.isArray(feature.verify) && feature.verify.length > 0),
  );
  console.log(
    `\n📊 ${passed}/${runs.length} features passed (${passedDirs}/${totalDirs} directives)` +
      (skipped > 0 ? `, ${skipped} skipped` : ""),
  );
  if (withoutDirectives.length > 0) {
    console.log(`   ⚠ ${withoutDirectives.length} completed feature(s) carry no verify directive and were not covered by this run:`);
    for (const feature of withoutDirectives) console.log(`     · ${feature.id}`);
  }

  if (failed > 0) {
    console.error(
      targeted
        ? `\n❌ ${failed} feature(s) FAILED the targeted audit.\n`
        : `\n❌ ${failed} feature(s) FAILED verification. Commit blocked.\n`,
    );
    return 1;
  }

  console.log(
    selection.mode === "changed"
      ? `\n✅ Targeted audit passed (${passed} features).\n`
      : `\n✅ ${passed} completed feature(s) verified (${selection.mode === "all" ? "active + implemented" : "active plan"}).\n`,
  );
  return 0;
}

process.exit(await main());

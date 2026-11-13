#!/usr/bin/env bun
/**
 * continuity-gate — ADR-017: the harness never terminates or restarts the product.
 *
 * The invariant is only real if a regression fails loudly. This gate reads the
 * three files that used to end the product for a resource reason and rejects the
 * machinery coming back:
 *
 *   - memory-watch must not carry a save/SIGTERM action (only SIGUSR1 relief);
 *   - launcher must not carry the respawn path (shouldRespawn/resumeArgs/delay);
 *   - memory-admission must not carry requestRestart or signal a pid.
 *
 * Usage:
 *   bun scripts/tools/continuity-gate.ts --check
 *
 * Exit codes: 0 = invariant holds, 1 = a forbidden path is back, 2 = bad usage.
 */
import { readFileSync } from "node:fs"
import path from "node:path"

interface Rule {
  file: string
  /** Why this pattern is forbidden, shown with the finding. */
  reason: string
  /** A regex that must not match the file. */
  forbid?: RegExp
  /** A regex that must match the file once `when` matches. */
  when?: RegExp
  require?: RegExp
  requireReason?: string
}

const RULES: Rule[] = [
  {
    file: "packages/opencode/src/nocowboy/harness/memory-watch.ts",
    reason: "the watcher must never terminate the product; above 95 percent only the kernel memory.high throttles",
    forbid: /process\.kill\([^)]*SIGTERM/,
  },
  {
    file: "packages/opencode/src/nocowboy/harness/memory-watch.ts",
    reason: "there is no saving stop: the save action and its ratio were removed with the SIGTERM path",
    forbid: /SAVE_RATIO/,
  },
  {
    file: "packages/opencode/src/nocowboy/harness/memory-watch.ts",
    reason:
      "relief needs its own signal: SIGUSR2 is the TUI reload/theme signal, and reusing it rebuilt the app under memory pressure (2026-11-13 crash)",
    forbid: /process\.kill\([^)]*SIGUSR2/,
  },
  {
    file: "packages/opencode/src/nocowboy/harness/memory-watch.ts",
    reason: "the watcher must send the relief signal",
    when: /process\.kill\(/,
    require: /SIGUSR1/,
    requireReason: "the pressure watcher must send SIGUSR1 (relief), never a signal the TUI treats as reload",
  },
  {
    file: "packages/opencode/src/nocowboy/cli/cmd/tui/thread.ts",
    reason: "relief must reach the app without a reload: SIGUSR2 reloads the worker, SIGUSR1 only releases caches",
    when: /process\.on\("SIGUSR2", reload\)/,
    require: /process\.on\("SIGUSR1", relieve\)/,
    requireReason: "the TUI must route SIGUSR1 to relief, separately from the SIGUSR2 reload",
  },
  {
    file: "packages/opencode/src/index.ts",
    reason: "the relief signal must never terminate the product: the entrypoint keeps a handler",
    when: /Heap\.start\(\)/,
    require: /process\.on\("SIGUSR1"/,
    requireReason: "the entrypoint must install a SIGUSR1 handler so the default terminate action cannot apply",
  },
  {
    file: "packages/opencode/src/nocowboy/harness/launcher.ts",
    reason: "the old respawn machinery is gone; a restart is a single crash retry only",
    forbid: /shouldRespawn|RESPAWN_DELAY_MS/,
  },
  {
    file: "packages/opencode/src/nocowboy/harness/launcher.ts",
    reason: "a restart may only follow a crash, never a signal or a resource reason",
    forbid: /if \(!respawn/,
    when: /resumeArgs\(/,
    require: /if \(code >= 128\) \{/,
    requireReason: "a restart path must exclude signals (code >= 128) before it retries",
  },
  {
    file: "packages/opencode/src/nocowboy/harness/launcher.ts",
    reason: "a crash retry must be bounded, or a crashing product becomes a restart loop",
    when: /resumeArgs\(/,
    require: /crashes >= CRASH_RESTART_LIMIT/,
    requireReason: "a crash retry must be limited (CRASH_RESTART_LIMIT)",
  },
  {
    file: "packages/opencode/src/nocowboy/session/memory-admission.ts",
    reason: "exhausted admission refuses the step; it must not signal or restart the process",
    forbid: /requestRestart|process\.kill\(/,
  },
]

/** Samples the rules must reject: a gate that cannot catch these is decoration. */
const SELF_TEST: Record<string, string> = {
  "packages/opencode/src/nocowboy/harness/memory-watch.ts": ["process.kill(pid, \"SIGTERM\")", "process.kill(pid, \"SIGUSR2\")", "export const SAVE_RATIO = 0.99"].join("\n"),
  "packages/opencode/src/nocowboy/harness/launcher.ts": ["const respawn = shouldRespawn(command[0])", "if (!respawn || code === 0) return code", "await sleep(RESPAWN_DELAY_MS)", "const next = resumeArgs(file)"].join("\n"),
  "packages/opencode/src/nocowboy/session/memory-admission.ts": ["requestRestart(\"exhausted\")", "process.kill(process.pid, \"SIGTERM\")"].join("\n"),
}

/**
 * The findings one rule produces for a source. Shared by --check and --self-test
 * so the two can never disagree: a rule that cannot fail a proof is a rule that
 * cannot fail a commit.
 */
function ruleFindings(rule: Rule, source: string): string[] {
  const findings: string[] = []
  const match = rule.forbid ? source.match(rule.forbid) : null
  if (match) findings.push(`${rule.file}: ${rule.reason} (found ${JSON.stringify(match[0])})`)
  if (rule.when?.test(source) && rule.require && !rule.require.test(source)) {
    findings.push(`${rule.file}: ${rule.requireReason ?? "required guard is missing"}`)
  }
  return findings
}

/**
 * Proofs for the require rules. `forbid` is easy to self-test, `require` is the
 * one that lied: a comment carrying the same words satisfied the old check, so
 * deleting the real guard still passed (2026-11-12 review). Each proof feeds a
 * good and a stripped sample through the same finding path.
 */
const REQUIRE_PROOFS = [
  {
    label: "signal guard",
    require: /if \(code >= 128\) \{/,
    good: "if (code >= 128) {",
    bad: "if (false) {",
  },
  {
    label: "bounded crash retry",
    require: /crashes >= CRASH_RESTART_LIMIT/,
    good: "crashes >= CRASH_RESTART_LIMIT",
    bad: "crashes >= 1",
  },
]

function selfTest(): number {
  const missed: string[] = []
  for (const rule of RULES) {
    const sample = SELF_TEST[rule.file]
    if (!sample) continue
    if (rule.forbid && !rule.forbid.test(sample)) missed.push(`${rule.file}: ${rule.forbid}`)
  }
  for (const proof of REQUIRE_PROOFS) {
    const rule = RULES.find((candidate) => candidate.require?.source === proof.require.source)
    if (!rule) {
      missed.push(`no rule requires ${proof.require}`)
      continue
    }
    // A sample that satisfies `when` (so the rule is live) with the guard kept
    // and removed: the first must pass, the second must fail.
    const base = "const next = resumeArgs(file)\n"
    if (ruleFindings(rule, base + proof.good).length > 0) missed.push(`${proof.label}: good sample rejected`)
    if (ruleFindings(rule, base + proof.bad).length === 0) missed.push(`${proof.label}: bad sample accepted`)
  }
  if (missed.length > 0) {
    console.error("continuity-gate: self-test failed:")
    for (const entry of missed) console.error(`  - ${entry}`)
    return 1
  }
  console.log("continuity-gate: self-test OK (forbid rules catch their sample; require rules reject a stripped guard)")
  return 0
}

function main(argv: string[]): number {
  if (argv.includes("--self-test")) return selfTest()
  if (!argv.includes("--check")) {
    console.error("usage: continuity-gate.ts --check")
    return 2
  }
  const root = path.resolve(import.meta.dir, "../..")
  const findings: string[] = []
  for (const rule of RULES) {
    const file = path.join(root, rule.file)
    let source: string
    try {
      source = readFileSync(file, "utf8")
    } catch (error) {
      findings.push(`${rule.file}: unreadable (${error instanceof Error ? error.message : error})`)
      continue
    }
    findings.push(...ruleFindings(rule, source))
  }
  if (findings.length > 0) {
    console.error("continuity-gate: ADR-017 violated:")
    for (const finding of findings) console.error(`  - ${finding}`)
    return 1
  }
  console.log("continuity-gate: OK (ADR-017)")
  return 0
}

if (import.meta.main) process.exit(main(process.argv.slice(2)))

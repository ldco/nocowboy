import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { writeBaseline } from "../../../src/nocowboy/audit/baseline"
import { runMergeGate } from "../../../src/nocowboy/audit/merge-gate"
import { runAuditWorkflow } from "../../../src/nocowboy/audit/workflow"
import { analyzeRiseFiles } from "../../../src/nocowboy/audit/rules/architecture/scan"
import { coreRegistry } from "../../../src/nocowboy/audit/registry"
import type { SourceFile } from "../../../src/nocowboy/audit/contract/domain/types"
import {
  PM4_GATE_SCRIPTS,
  PM4_RISE_FEATURE,
  PM4_RULEBOOK,
  PM4_RULE_IDS,
  RETIRED_PM4_MCP,
  analyzePuppetMasterFiles,
  auditPuppetMaster,
  detectPuppetMaster,
  detectStackPacks,
  planPuppetMasterGates,
  renderPuppetMasterSection,
  runPuppetMasterGates,
  runPuppetMasterAudit,
  defaultPuppetMasterGateRunner,
  PuppetMasterGateDidNotRun,
} from "../../../src/nocowboy/audit/stacks/profiles/puppetmaster"
import type { PuppetMasterGateRunner } from "../../../src/nocowboy/audit/stacks/profiles/puppetmaster"

function file(path: string, source = ""): SourceFile {
  return { path, source }
}

function manifest(data: Record<string, unknown>): SourceFile {
  return file("package.json", JSON.stringify(data))
}

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tree(entries: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "pm4-profile-"))
  roots.push(root)
  for (const [path, content] of Object.entries(entries)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content, "utf-8")
  }
  return root
}

function passingRunner(calls: string[] = []): PuppetMasterGateRunner {
  return async (input) => {
    calls.push(input.command.join(" "))
    return { exitCode: 0, output: "ok" }
  }
}

describe("PuppetMaster 4 detection", () => {
  test("detects the typed project config marker", () => {
    const detection = detectPuppetMaster([file("src/project/pm.config.ts", "export const project = {}\n")])
    expect(detection.detected).toBe(true)
    expect(detection.evidence.join(" ")).toContain("src/project/pm.config.ts")
  })

  test("detects the ModuleManifest marker", () => {
    const detection = detectPuppetMaster([file("src/lib/config/modules.ts", "export const modules = {}\n")])
    expect(detection.detected).toBe(true)
    expect(detection.evidence.join(" ")).toContain("src/lib/config/modules.ts")
  })

  test("detects the puppetmaster-4 package name", () => {
    const detection = detectPuppetMaster([manifest({ name: "puppetmaster-4" })])
    expect(detection.detected).toBe(true)
    expect(detection.evidence.join(" ")).toContain("puppetmaster-4")
  })

  test("detects a renamed fork from the SvelteKit + Drizzle + infrastructure fingerprint", () => {
    const files = [
      file("svelte.config.js", "export default {}\n"),
      file("drizzle.config.ts", "export default {}\n"),
      file("capacitor.config.ts", "export default {}\n"),
    ]
    const detection = detectPuppetMaster(files)
    expect(detection.detected).toBe(true)
    expect(detection.evidence.join(" ")).toContain("stack fingerprint")
  })

  test("a lone Svelte config is not a PM4 project", () => {
    expect(detectPuppetMaster([file("svelte.config.js", "export default {}\n")]).detected).toBe(false)
  })

  test("a generic package is not a PM4 project", () => {
    const files = [manifest({ name: "generic", dependencies: { svelte: "^5.0.0" } }), file("src/app.ts", "export const x = 1\n")]
    expect(detectPuppetMaster(files).detected).toBe(false)
  })

  test("the automatic RISE scan is static: it never runs the native gates", async () => {
    const analysis = await analyzeRiseFiles([
      file("src/project/pm.config.ts", "export const project = {}\n"),
      manifest({ scripts: { check: "tsc" } }),
    ])
    const profile = analysis.profiles.find((entry) => entry.id === "puppetmaster")
    expect(profile?.status).toBe("checked")
    expect(profile?.ranChecks).not.toContain(PM4_RULE_IDS.gateFailed)
  })

  test("the RISE scan activates the profile automatically", async () => {
    const analysis = await analyzeRiseFiles([
      file("src/project/pm.config.ts", "export const project = { mode: 'production' }\n"),
      manifest({ name: "pm4-fork" }),
    ])
    const profile = analysis.profiles.find((entry) => entry.id === "puppetmaster")
    expect(profile?.status).toBe("checked")
    expect(profile?.ranChecks).toContain(PM4_RULE_IDS.mcpEntry)
    expect(profile?.checks).toEqual([PM4_RULE_IDS.gateFailed, PM4_RULE_IDS.mcpEntry, PM4_RULE_IDS.capacitorInsecure])
  })
})

describe("native PM4 gates", () => {
  const gateManifest = manifest({
    scripts: {
      check: "svelte-kit sync && tsc",
      lint: "eslint .",
      "validate:pm4": "tsx scripts/validate-pm4.ts",
    },
  })

  test("plans only declared scripts and marks the rest missing", () => {
    const plan = planPuppetMasterGates([gateManifest])
    expect(plan?.gates.map((gate) => gate.script)).toEqual(["check", "lint", "validate:pm4"])
    expect(plan?.missing).toContain("validate:ui")
    expect(plan?.missing).toContain("test:budgets")
    for (const gate of plan?.gates ?? []) expect(gate.command).toEqual(["pnpm", "run", gate.script])
  })

  test("plans gates from the package that declares them, not a bare monorepo root", () => {
    const files = [
      manifest({ scripts: { build: "vite build" } }),
      file("apps/web/package.json", JSON.stringify({ scripts: { check: "tsc", lint: "eslint" } })),
    ]
    const plan = planPuppetMasterGates(files)
    expect(plan?.source).toBe("apps/web/package.json")
    expect(plan?.gates.map((gate) => gate.script)).toEqual(["check", "lint"])
  })

  test("a failing gate becomes a confirmed finding with real evidence", async () => {
    const calls: string[] = []
    const runner: PuppetMasterGateRunner = async (input) => {
      calls.push(input.command.join(" "))
      if (input.script === "validate:pm4") {
        return { exitCode: 1, output: "\u001b[31mPM4 validation failed\u001b[0m: bad import\nsecond line" }
      }
      return { exitCode: 0, output: "ok" }
    }
    const report = await runPuppetMasterGates({ root: "/tmp/pm4", files: [gateManifest], runner })
    expect(calls.sort()).toEqual(["pnpm run check", "pnpm run lint", "pnpm run validate:pm4"])
    expect(report.outcomes.filter((outcome) => outcome.status === "pass")).toHaveLength(2)
    expect(report.outcomes.filter((outcome) => outcome.status === "fail")).toHaveLength(1)
    expect(report.findings).toHaveLength(1)
    const finding = report.findings[0]!
    expect(finding.ruleId).toBe(PM4_RULE_IDS.gateFailed)
    expect(finding.confidence).toBe("confirmed")
    expect(finding.path).toBe("package.json")
    expect(finding.evidence.join("\n")).toContain("PM4 validation failed: bad import")
    expect(finding.evidence.join("\n")).toContain("exit code 1")
    expect(finding.evidence.join("\n")).not.toContain("\u001b")
    expect(report.ranChecks).toEqual([PM4_RULE_IDS.gateFailed])
  })

  test("a missing gate is unchecked, never a pass and never a finding", async () => {
    const calls: string[] = []
    const report = await runPuppetMasterGates({
      root: "/tmp/pm4",
      files: [manifest({ scripts: { check: "tsc" } })],
      runner: passingRunner(calls),
    })
    expect(calls).toEqual(["pnpm run check"])
    expect(report.findings).toHaveLength(0)
    expect(report.outcomes.filter((outcome) => outcome.status === "missing")).toHaveLength(PM4_GATE_SCRIPTS.length - 1)
    expect(report.missing).toContain("lint")
  })

  test("a runner failure is unchecked, not a fabricated project defect", async () => {
    const report = await runPuppetMasterGates({
      root: "/tmp/pm4",
      files: [manifest({ scripts: { check: "tsc" } })],
      runner: async () => {
        throw new Error("spawn failed")
      },
    })
    expect(report.findings).toHaveLength(0)
    expect(report.outcomes.find((outcome) => outcome.script === "check")?.status).toBe("unchecked")
    expect(report.ranChecks).toEqual([])
  })

  test("no gate is declared: nothing is spawned", async () => {
    const calls: string[] = []
    const report = await runPuppetMasterGates({ root: "/tmp/pm4", files: [manifest({ name: "x" })], runner: passingRunner(calls) })
    expect(calls).toHaveLength(0)
    expect(report.outcomes.every((outcome) => outcome.status === "missing")).toBe(true)
  })
})

describe("gate execution honesty", () => {
  test("the default runner treats a missing binary as did-not-run, never a failed gate", async () => {
    const root = tree({ "package.json": JSON.stringify({ scripts: { check: "tsc" } }) })
    const report = await runPuppetMasterGates({
      root,
      files: [manifest({ scripts: { check: "tsc" } })],
      commandFor: () => ["nocowboy-missing-binary-definitely-not-installed"],
    })
    const outcome = report.outcomes.find((entry) => entry.script === "check")
    expect(outcome?.status).toBe("unchecked")
    expect(outcome?.evidence.join(" ")).toContain("did not run")
    expect(report.findings).toHaveLength(0)
  })

  test("an aborted signal is unchecked, never a failed gate", async () => {
    const root = tree({ "package.json": JSON.stringify({ scripts: { check: "tsc" } }) })
    const report = await runPuppetMasterGates({
      root,
      files: [manifest({ scripts: { check: "tsc" } })],
      signal: AbortSignal.abort(),
    })
    const outcome = report.outcomes.find((entry) => entry.script === "check")
    expect(outcome?.status).toBe("unchecked")
    expect(outcome?.evidence.join(" ")).toContain("aborted")
    expect(report.findings).toHaveLength(0)
  })

  test("a real non-zero exit from the default runner becomes fail with parsed evidence", async () => {
    const root = tree({ "package.json": JSON.stringify({ scripts: { check: "echo ok" } }) })
    const report = await runPuppetMasterGates({
      root,
      files: [manifest({ scripts: { check: "echo ok" } })],
      commandFor: () => ["sh", "-c", "echo gate-output; exit 2"],
    })
    const outcome = report.outcomes.find((entry) => entry.script === "check")
    expect(outcome?.status).toBe("fail")
    expect(outcome?.exitCode).toBe(2)
    expect(report.findings).toHaveLength(1)
    const finding = report.findings[0]!
    expect(finding.ruleId).toBe(PM4_RULE_IDS.gateFailed)
    expect(finding.confidence).toBe("confirmed")
    expect(finding.evidence.join("\n")).toContain("gate-output")
    expect(finding.evidence.join("\n")).toContain("exit code 2")
  })

  test("a deadline is enforced and maps to unchecked with a timeout reason", async () => {
    const root = tree({})
    await expect(
      defaultPuppetMasterGateRunner({
        script: "check",
        command: ["sleep", "5"],
        cwd: root,
        timeoutMs: 50,
      }),
    ).rejects.toBeInstanceOf(PuppetMasterGateDidNotRun)
    const report = await runPuppetMasterGates({
      root,
      files: [manifest({ scripts: { check: "sleep 5" } })],
      timeoutMs: 50,
      commandFor: () => ["sleep", "5"],
    })
    const outcome = report.outcomes.find((entry) => entry.script === "check")
    expect(outcome?.status).toBe("unchecked")
    expect(outcome?.evidence.join(" ")).toContain("deadline")
    expect(report.findings).toHaveLength(0)
  })
})

describe("A–G rulebook and RISE link", () => {
  test("every A–G letter maps to registered checks", () => {
    const registered = new Set(coreRegistry().rules().map((rule) => rule.id))
    expect(PM4_RULEBOOK.map((section) => section.id)).toEqual(["A", "B", "C", "D", "E", "F", "G"])
    for (const section of PM4_RULEBOOK) {
      expect(section.ruleIds.length).toBeGreaterThan(0)
      for (const ruleId of section.ruleIds) {
        expect(registered.has(ruleId) ? "registered" : `missing ${ruleId}`).toBe("registered")
      }
    }
  })

  test("the report links the rulebook to the RISE architecture domain", async () => {
    const files = [file("src/project/pm.config.ts", "export const project = {}\n"), file("svelte.config.js", "")]
    const result = await auditPuppetMaster({ root: "/tmp/pm4", files, runner: passingRunner() })
    const text = renderPuppetMasterSection(result).join("\n")
    expect(text).toContain(`RISE domain: \`${PM4_RISE_FEATURE}\``)
    expect(text).toContain("| A |")
    expect(text).toContain("| G |")
  })
})

describe("Capacitor shell", () => {
  const marker = file("src/project/pm.config.ts", "export const project = {}\n")

  test("config literals are checked; native checks are unchecked when the project is not built", () => {
    const files = [
      marker,
      file(
        "capacitor.config.ts",
        "export default { appId: 'ru.pm4', webDir: 'build', server: { androidScheme: 'http', allowMixedContent: true } }\n",
      ),
    ]
    const analysis = analyzePuppetMasterFiles(files)
    expect(analysis.capacitor.detected).toBe(true)
    expect(analysis.capacitor.nativeBuild).toBe("unchecked")
    const failed = analysis.capacitor.checks.filter((check) => check.status === "fail").map((check) => check.id)
    expect(failed).toEqual(["server.androidScheme", "server.allowMixedContent"])
    expect(analysis.capacitor.checks.find((check) => check.id === "appId")?.status).toBe("pass")
    expect(analysis.capacitor.checks.find((check) => check.id === "webDir")?.status).toBe("pass")
    expect(analysis.findings.filter((finding) => finding.ruleId === PM4_RULE_IDS.capacitorInsecure)).toHaveLength(2)
    const unchecked = analysis.capacitor.checks.filter((check) => check.status === "unchecked").map((check) => check.id)
    expect(unchecked).toContain("cookies-session-service-worker-parity")
    expect(unchecked).toContain("plugin-permissions")
    expect(unchecked).toContain("deep-links")
    expect(unchecked).toContain("secure-storage")
    expect(unchecked).toContain("store-signing")
  })

  test("a safe config produces no finding but unbuilt native is still unchecked", () => {
    const files = [
      marker,
      file(
        "capacitor.config.json",
        JSON.stringify({ appId: "ru.pm4", webDir: "build", server: { androidScheme: "https", allowMixedContent: false } }),
      ),
    ]
    const analysis = analyzePuppetMasterFiles(files)
    expect(analysis.findings.filter((finding) => finding.ruleId === PM4_RULE_IDS.capacitorInsecure)).toHaveLength(0)
    expect(analysis.capacitor.nativeBuild).toBe("unchecked")
  })

  test("a missing appId and webDir are confirmed config findings", () => {
    const files = [marker, file("capacitor.config.json", JSON.stringify({ server: { androidScheme: "https" } }))]
    const analysis = analyzePuppetMasterFiles(files)
    const failed = analysis.capacitor.checks.filter((check) => check.status === "fail").map((check) => check.id)
    expect(failed).toEqual(["appId", "webDir"])
    expect(analysis.findings).toHaveLength(2)
  })

  test("a computed TS config value is unchecked, not a false missing-field finding", () => {
    const files = [marker, file("capacitor.config.ts", "export default { appId: process.env.APP_ID, webDir: buildDir }\n")]
    const analysis = analyzePuppetMasterFiles(files)
    expect(analysis.findings).toHaveLength(0)
    expect(analysis.capacitor.checks.find((check) => check.id === "appId")?.status).toBe("unchecked")
    expect(analysis.capacitor.checks.find((check) => check.id === "webDir")?.status).toBe("unchecked")
  })

  test("an unparseable config is unchecked, not a fabricated finding", () => {
    const files = [marker, file("capacitor.config.json", "{ appId: 'broken' ")]
    const analysis = analyzePuppetMasterFiles(files)
    expect(analysis.findings).toHaveLength(0)
    expect(analysis.capacitor.checks.every((check) => check.status === "unchecked")).toBe(true)
    expect(analysis.capacitor.checks[0]?.evidence.join(" ")).toContain("not parseable")
  })

  test("a built native tree is reported built; native checks still need proof", () => {
    const files = [
      marker,
      file("capacitor.config.json", JSON.stringify({ appId: "ru.pm4", webDir: "build" })),
      file("android/app/src/main/AndroidManifest.xml", "<manifest />"),
    ]
    const analysis = analyzePuppetMasterFiles(files)
    expect(analysis.capacitor.nativeBuild).toBe("built")
    expect(analysis.capacitor.checks.find((check) => check.id === "secure-storage")?.status).toBe("unchecked")
  })
})

describe("no MCP or daemon", () => {
  test("a puppetmaster MCP entry is a confirmed finding", () => {
    const files = [
      file("src/project/pm.config.ts", "export const project = {}\n"),
      file("nocowboy.json", JSON.stringify({ mcp: { [RETIRED_PM4_MCP]: { type: "local", command: ["bun", "gone/index.js"] } } })),
    ]
    const analysis = analyzePuppetMasterFiles(files)
    const finding = analysis.findings.find((entry) => entry.ruleId === PM4_RULE_IDS.mcpEntry)
    expect(finding?.confidence).toBe("confirmed")
    expect(finding?.message).toContain(RETIRED_PM4_MCP)
  })

  test("a config without the entry is clean", () => {
    const files = [
      file("src/project/pm.config.ts", "export const project = {}\n"),
      file("nocowboy.json", JSON.stringify({ mcp: { other: { type: "remote", url: "https://example.test/mcp" } } })),
    ]
    const analysis = analyzePuppetMasterFiles(files)
    expect(analysis.findings.filter((finding) => finding.ruleId === PM4_RULE_IDS.mcpEntry)).toHaveLength(0)
  })

  test("the project-level reader sees the .nocowboy project config", async () => {
    const root = tree({
      "package.json": JSON.stringify({ name: "puppetmaster-4", scripts: { check: "tsc" } }),
      "src/project/pm.config.ts": "export const project = {}\n",
      ".nocowboy/nocowboy.jsonc": JSON.stringify({
        mcp: { [RETIRED_PM4_MCP]: { type: "local", command: ["bun", "gone/index.js"] } },
      }),
    })
    const result = await runPuppetMasterAudit({ root })
    expect(result?.findings.some((finding) => finding.ruleId === PM4_RULE_IDS.mcpEntry)).toBe(true)
  })

  test("the shipped PM4 config example declares no puppetmaster MCP entry", () => {
    const text = readFileSync(
      resolve(import.meta.dir, "../../../../../.nocowboy/skills/puppetmaster/config.example.jsonc"),
      "utf-8",
    )
    expect(text.includes(`"${RETIRED_PM4_MCP}"`)).toBe(false)
  })

  test("every planned gate is a pnpm run command; no daemon command exists", () => {
    const plan = planPuppetMasterGates([manifest({ scripts: { check: "tsc", lint: "eslint" } })])
    for (const gate of plan?.gates ?? []) {
      expect(gate.command).toEqual(["pnpm", "run", gate.script])
      expect(gate.command.join(" ")).not.toContain(RETIRED_PM4_MCP)
    }
  })
})

describe("stack packs and report", () => {
  test("declared stack packs carry versions and drift is visible", () => {
    const files = [
      manifest({
        dependencies: {
          svelte: "^5.1.0",
          "@sveltejs/kit": "^2.5.0",
          vite: "^6.0.0",
          tailwindcss: "^4.0.0",
          "@libsql/client": "^0.14.0",
          "drizzle-orm": "^0.40.0",
        },
        engines: { node: ">=26" },
      }),
    ]
    const packs = detectStackPacks(files)
    expect(packs.find((pack) => pack.id === "svelte5")?.status).toBe("detected")
    expect(packs.find((pack) => pack.id === "sveltekit2")?.status).toBe("detected")
    expect(packs.find((pack) => pack.id === "vite7")?.status).toBe("drift")
    expect(packs.find((pack) => pack.id === "node26")?.status).toBe("detected")
    expect(packs.find((pack) => pack.id === "postgres")?.status).toBe("planned")
  })

  test("the PM4 section covers gates, stack packs, Capacitor and RISE", async () => {
    const files = [
      file("src/project/pm.config.ts", "export const project = {}\n"),
      manifest({
        name: "puppetmaster-4",
        engines: { node: ">=26" },
        dependencies: {
          svelte: "^5.1.0",
          "@sveltejs/kit": "^2.5.0",
          vite: "^7.0.0",
          tailwindcss: "^4.0.0",
          "@libsql/client": "^0.14.0",
          "drizzle-orm": "^0.40.0",
        },
        scripts: { check: "tsc", lint: "eslint" },
      }),
      file("svelte.config.js", "export default {}\n"),
      file("drizzle.config.ts", "export default {}\n"),
      file("capacitor.config.ts", "export default { appId: 'ru.pm4', webDir: 'build' }\n"),
    ]
    const result = await auditPuppetMaster({ root: "/tmp/pm4", files, runner: passingRunner() })
    const text = renderPuppetMasterSection(result).join("\n")
    expect(text).toContain("## PuppetMaster 4 profile")
    expect(text).toContain("native gates: pass 2")
    expect(text).toContain("stack packs:")
    expect(text).toContain("svelte5=detected")
    expect(text).toContain("cookies-session-service-worker-parity")
    expect(text).toContain(PM4_RISE_FEATURE)
    expect(text).toContain("| gate | command | status | evidence |")
    expect(text).not.toContain("compliant")
  })

  test("a non-PM4 file set returns no PM4 audit and no PM4 report section", async () => {
    const result = await auditPuppetMaster({
      root: "/tmp/generic",
      files: [manifest({ name: "generic" }), file("src/app.ts", "export const x = 1\n")],
      runner: passingRunner(),
    })
    expect(result).toBeUndefined()
    expect(renderPuppetMasterSection(undefined)).toEqual([])
  })
})

describe("production wiring", () => {
  test("runAuditWorkflow joins PM4 findings only with the opt-in flag", async () => {
    const root = tree({
      "package.json": JSON.stringify({ name: "puppetmaster-4", scripts: { check: "echo ok" } }),
      "src/project/pm.config.ts": "export const project = {}\n",
      "src/app.ts": "export const a = 1\n",
    })
    writeBaseline(join(root, "scripts", "audit-workflow-baseline.json"), [])
    const off = await runAuditWorkflow({ root, mode: "full", seenPath: null })
    expect(off.puppetMaster).toBeUndefined()
    expect(off.findings.some((finding) => finding.ruleId.startsWith("pm4/"))).toBe(false)

    const on = await runAuditWorkflow({
      root,
      mode: "full",
      seenPath: null,
      puppetmaster: true,
      puppetMasterRunner: async () => ({ exitCode: 1, output: "gate boom" }),
    })
    expect(on.puppetMaster?.detection.detected).toBe(true)
    expect(on.findings.some((finding) => finding.ruleId === PM4_RULE_IDS.gateFailed)).toBe(true)
    expect(on.sections.confirmed.some((finding) => finding.ruleId === PM4_RULE_IDS.gateFailed)).toBe(true)
  })

  test("the merge gate never runs PM4 native gates", async () => {
    const sentinel = join(tmpdir(), `pm4-gate-ran-${process.pid}-${Date.now()}`)
    const root = tree({
      "package.json": JSON.stringify({ name: "puppetmaster-4", scripts: { check: `touch ${sentinel}` } }),
      "src/project/pm.config.ts": "export const project = {}\n",
      "src/app.ts": "export const a = 1\n",
    })
    writeBaseline(join(root, "scripts", "audit-workflow-baseline.json"), [])
    try {
      const result = await runMergeGate({ root, changed: ["src/app.ts"], cachePath: null })
      expect(existsSync(sentinel)).toBe(false)
      expect(result.blockers.every((blocker) => !blocker.ruleId.startsWith("pm4/"))).toBe(true)
    } finally {
      rmSync(sentinel, { force: true })
    }
  })
})

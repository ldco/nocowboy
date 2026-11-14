import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AUDIT_BASELINE_PATH, compareFindings, createBaseline, loadBaseline } from "@/nocowboy/audit/baseline"
import {
  GRAPH_LANGUAGE,
  GRAPH_RULE_IDS,
  isEntrypoint,
  runGraphAudit,
  type GraphAuditResult,
} from "@/nocowboy/audit/rules/graph"
import { blockingPolicyFor } from "@/nocowboy/audit/precision"
import { coreRegistry } from "@/nocowboy/audit/registry"
import { resolveFileCandidates } from "@/nocowboy/knowledge-graph/importer"

const FIXTURES = join(import.meta.dir, "fixtures")
const REPO = join(import.meta.dir, "../../../../../..")

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "audit-graph-"))
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(join(full, ".."), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

function findingsFor(result: GraphAuditResult, ruleId: string) {
  return result.findings.filter((finding) => finding.ruleId === ruleId)
}

describe("import-cycles", () => {
  test("A -> B -> A yields exactly one cycle finding", async () => {
    const result = await runGraphAudit(join(FIXTURES, "cycle"))
    const cycles = findingsFor(result, GRAPH_RULE_IDS.importCycles)

    expect(cycles).toHaveLength(1)
    expect(cycles[0]!.path).toBe("a/a.ts")
    expect(cycles[0]!.message).toContain("a/a.ts")
    expect(cycles[0]!.message).toContain("b/b.ts")
    expect(cycles[0]!.severity).toBe("error")
    expect(cycles[0]!.confidence).toBe("confirmed")
    expect(cycles[0]!.evidence.join("\n")).toContain("import cycle")
    // A real cycle is not a self re-export and must not be reclassified.
    expect(findingsFor(result, GRAPH_RULE_IDS.selfReexports)).toEqual([])
    expect(result.selfReexports.statements).toBe(0)
  })

  test("a non-cyclic tree has no cycle finding", async () => {
    const result = await runGraphAudit(join(FIXTURES, "dead-exports"))
    expect(findingsFor(result, GRAPH_RULE_IDS.importCycles)).toEqual([])
  })
})

describe("self re-exports", () => {
  test('`export * as X from "./stem"` is namespace coverage, not an import cycle', async () => {
    const root = project({
      "src/index.ts": 'import { self } from "./self"\nself()\n',
      "src/self.ts": 'export function self() {\n  return 1\n}\n\nexport * as Self from "./self"\n',
    })

    const result = await runGraphAudit(root)

    // The self loop never reaches the inter-module cycle rule.
    expect(findingsFor(result, GRAPH_RULE_IDS.importCycles)).toEqual([])

    const convention = findingsFor(result, GRAPH_RULE_IDS.selfReexports)
    expect(convention).toHaveLength(1)
    expect(convention[0]!.severity).toBe("info")
    expect(convention[0]!.confidence).toBe("hypothesis")
    expect(convention[0]!.path).toBe("src/self.ts")
    expect(convention[0]!.message).toContain("re-exports itself")
    expect(convention[0]!.message).toContain("Self")
    expect(convention[0]!.evidence.join("\n")).toContain("self re-export")

    // The convention is coverage, never accepted debt.
    expect(result.selfReexports).toEqual({ statements: 1, files: ["src/self.ts"] })
    expect(result.stats.selfReexports).toBe(1)
    const comparison = compareFindings(result.findings, createBaseline(result.findings))
    expect(comparison.newFindings).toEqual([])
  })

  test('`export * as X from "."` in an index file is coverage too', async () => {
    const root = project({
      "src/bus/index.ts": 'export const name = "bus"\n\nexport * as Bus from "."\n',
      "src/index.ts": 'import { Bus } from "./bus"\nexport const value = Bus.name\n',
    })

    const result = await runGraphAudit(root)
    expect(findingsFor(result, GRAPH_RULE_IDS.importCycles)).toEqual([])
    expect(result.selfReexports.files).toEqual(["src/bus/index.ts"])
  })

  test("prose containing the word import is not a self-import", async () => {
    // 2026-11-14: a message string in session/prompt.ts read "the import
    // control in the toolbar…" and the file ends with `export * as SessionPrompt
    // from "./prompt"`. With no semicolons between them the scan glued the prose
    // to that specifier and reported a confirmed self-import of a file that only
    // follows the namespace convention.
    const root = project({
      "src/note.ts": [
        'export const message = "the import control in the toolbar and chooses a unit."',
        'export * as Note from "./note"',
      ].join("\n"),
    })

    const result = await runGraphAudit(root)
    const findings = findingsFor(result, GRAPH_RULE_IDS.selfReexports)

    expect(findings.filter((finding) => finding.severity === "error")).toEqual([])
    expect(findings).toHaveLength(1)
    expect(findings[0]!.severity).toBe("info")
    expect(result.selfReexports.files).toEqual(["src/note.ts"])
  })

  test("a plain self-import is a confirmed defect, not a namespace re-export", async () => {
    const root = project({
      "src/loop.ts": 'import { loop } from "./loop"\nexport function loop() {\n  return loop()\n}\n',
    })

    const result = await runGraphAudit(root)
    expect(findingsFor(result, GRAPH_RULE_IDS.importCycles)).toEqual([])

    const defect = findingsFor(result, GRAPH_RULE_IDS.selfReexports)
    expect(defect).toHaveLength(1)
    expect(defect[0]!.severity).toBe("error")
    expect(defect[0]!.confidence).toBe("confirmed")
    // The report must never claim an import cycle; this is a self reference.
    expect(defect[0]!.message).not.toContain("imports itself")
    expect(result.selfReexports.statements).toBe(0)
  })
})

describe("layer-violations", () => {
  test("a UI file importing a Data file is caught", async () => {
    const result = await runGraphAudit(join(FIXTURES, "layer"))
    const violations = findingsFor(result, GRAPH_RULE_IDS.layerViolations)

    expect(violations.some((finding) => finding.path === "ui/screen.ts")).toBe(true)
    const violation = violations.find((finding) => finding.path === "ui/screen.ts")!
    expect(violation.message).toContain("UI layer imports Data layer")
    expect(violation.evidence.join("\n")).toContain("data/repo.ts")
  })
})

describe("dead-exports", () => {
  test("an unused export is a finding and a consumed export is not", async () => {
    const result = await runGraphAudit(join(FIXTURES, "dead-exports"))
    const dead = findingsFor(result, GRAPH_RULE_IDS.deadExports)

    expect(dead.some((finding) => finding.message.includes("`unused`"))).toBe(true)
    expect(dead.some((finding) => finding.message.includes("`used`"))).toBe(false)
    // The entrypoint's own export is public surface, not dead code.
    expect(dead.some((finding) => finding.path === "index.ts")).toBe(false)
  })
})

describe("ESM specifiers", () => {
  test("a .js specifier resolves to the .ts source for dead-export use", async () => {
    const result = await runGraphAudit(join(FIXTURES, "esm-specifier"))
    const dead = findingsFor(result, GRAPH_RULE_IDS.deadExports)

    expect(dead.some((finding) => finding.message.includes("`unused`"))).toBe(true)
    expect(dead.some((finding) => finding.message.includes("`used`"))).toBe(false)
  })

  test("resolveFileCandidates prefers source counterparts and keeps order", () => {
    const files = new Set([
      "lib.ts",
      "lib.js",
      "dir/index.ts",
      "dir/index.js",
      "x.tsx",
      "x.jsx",
      "x.mts",
      "x.mjs",
    ])

    expect(resolveFileCandidates("lib.js", files)).toEqual(["lib.ts", "lib.js"])
    expect(resolveFileCandidates("dir/index.js", files)).toEqual(["dir/index.ts", "dir/index.js"])
    expect(resolveFileCandidates("x.jsx", files)).toEqual(["x.tsx", "x.jsx"])
    expect(resolveFileCandidates("x.mjs", files)).toEqual(["x.mts", "x.mjs"])
    expect(resolveFileCandidates("lib", files)).toEqual(["lib.ts", "lib.js"])
  })
})

describe("unreachable-symbols", () => {
  test("a heuristic edge is not proof of reachability; an exact edge is", async () => {
    const result = await runGraphAudit(join(FIXTURES, "unreachable"))
    const unreachable = findingsFor(result, GRAPH_RULE_IDS.unreachableSymbols)

    // A heuristic call is not evidence, so the heuristic-only symbol is reported.
    expect(unreachable.some((finding) => finding.message.includes("`heuristicTarget`"))).toBe(true)
    // An exact call proves a path, so the exact-target symbol is not reported.
    expect(unreachable.some((finding) => finding.message.includes("`exactTarget`"))).toBe(false)
    const finding = unreachable.find((item) => item.message.includes("`heuristicTarget`"))!
    expect(finding.confidence).toBe("hypothesis")
    expect(finding.evidence.join("\n")).toContain("heuristic call edges are not proof")
  })

  test("a value reference makes a symbol reachable; an unreferenced sibling stays unreachable", async () => {
    const root = project({
      "src/use.ts":
        "export function remembered() {\n  return 1\n}\n\nfunction unused() {\n  return 2\n}\n",
      "src/index.ts":
        'import { remembered } from "./use"\n\nexport const handlers = { onChange: remembered }\n',
    })

    const result = await runGraphAudit(root)
    const unreachable = findingsFor(result, GRAPH_RULE_IDS.unreachableSymbols)

    // `remembered` is passed as a value, not called: still a use.
    expect(unreachable.some((finding) => finding.message.includes("`remembered`"))).toBe(false)
    // `unused` has no call and no value reference.
    expect(unreachable.some((finding) => finding.message.includes("`unused`"))).toBe(true)
  })
})

describe("unsupported-language coverage", () => {
  test("a Ruby file yields an explicit unsupported-language entry", async () => {
    const result = await runGraphAudit(join(FIXTURES, "unsupported"))
    expect(result.coverage.unsupported).toContainEqual({
      path: "main.rb",
      extension: "rb",
      language: "ruby",
      reason: "unsupported-language",
      parse: true,
    })
    expect(result.coverage.supported).toContain("src/app.ts")
  })
})

describe("ratchet", () => {
  test("a second run on an unchanged tree produces 0 new findings", async () => {
    const root = join(FIXTURES, "dead-exports")
    const first = await runGraphAudit(root)
    const baseline = createBaseline(first.findings)
    const second = await runGraphAudit(root)
    const comparison = compareFindings(second.findings, baseline)

    expect(comparison.newFindings).toEqual([])
    expect(comparison.fixed).toEqual([])
    expect(second.findings.map((finding) => finding.id)).toEqual(first.findings.map((finding) => finding.id))
  })
})

describe("repository run", () => {
  test(
    "full scan stays within the 60s budget, scans no .nocowboy worktree, and adds no finding above baseline",
    async () => {
      const cpuBefore = process.cpuUsage()
      const result = await runGraphAudit(REPO)
      const cpu = process.cpuUsage(cpuBefore)

      // The 60s budget is the work the scan owns, not the time it waits for a
      // CPU: a saturated shared runner inflates wall-clock without the scan
      // doing more work (35s of CPU for 60s of wall-clock here), which made a
      // correct scan fail. CPU time is load-independent; durationMs stays in
      // the result for reporting.
      expect((cpu.user + cpu.system) / 1000).toBeLessThan(60_000)
      expect(result.stats.durationMs).toBeGreaterThan(0)
      expect(result.findings.some((finding) => finding.path.startsWith(".nocowboy/"))).toBe(false)

      // No self record survives in the real repository: every cycle finding is
      // a component of at least two distinct files.
      for (const cycle of findingsFor(result, GRAPH_RULE_IDS.importCycles)) {
        const members = (cycle.evidence.find((line) => line.startsWith("cycle members: ")) ?? "")
          .slice("cycle members: ".length)
          .split(",")
          .map((member) => member.trim())
          .filter(Boolean)
        expect(new Set(members).size).toBeGreaterThanOrEqual(2)
      }

      const baseline = loadBaseline(join(REPO, AUDIT_BASELINE_PATH))
      expect(baseline.findings.length).toBeGreaterThan(0)
      const comparison = compareFindings(result.findings, baseline)

      expect(comparison.newFindings).toEqual([])
      // The critical rule: no new import cycle above the accepted baseline.
      expect(comparison.newFindings.filter((finding) => finding.ruleId === GRAPH_RULE_IDS.importCycles)).toEqual([])
      // Real layer violations are accepted only through the baseline.
      expect(comparison.newFindings.filter((finding) => finding.ruleId === GRAPH_RULE_IDS.layerViolations)).toEqual([])
    },
    120_000,
  )
})

describe("repository scope", () => {
  test("a .nocowboy/worktrees copy is not scanned by the graph audit", async () => {
    const root = mkdtempSync(join(tmpdir(), "audit-scope-"))
    mkdirSync(join(root, "src"), { recursive: true })
    mkdirSync(join(root, ".nocowboy/worktrees/copy/src"), { recursive: true })
    writeFileSync(join(root, "src/index.ts"), "export function root() {\n  return 1\n}\n")
    writeFileSync(
      join(root, ".nocowboy/worktrees/copy/src/evil.ts"),
      'import { evil } from "./evil"\nexport function evil(): number {\n  return evil()\n}\n',
    )

    const result = await runGraphAudit(root)
    expect(result.findings.every((finding) => !finding.path.startsWith(".nocowboy/"))).toBe(true)
    expect(result.findings).toEqual([])
  })
})

describe("entrypoint allowlist", () => {
  test("index, main, cli, tests and generated API files are entrypoints", () => {
    for (const path of [
      "packages/opencode/src/index.ts",
      "packages/opencode/src/cli/cmd/audit.ts",
      "packages/opencode/test/nocowboy/audit/graph/graph.test.ts",
      "packages/sdk/js/src/gen/types.gen.ts",
      "packages/ui/src/components/list.stories.tsx",
      "docs/adr/spikes/007-go-runtime-offload/s1-sidecar-ipc.ts",
      "src/main.ts",
    ]) {
      expect(isEntrypoint(path)).toBe(true)
    }
    expect(isEntrypoint("packages/opencode/src/nocowboy/review/cascade.ts")).toBe(false)
  })
})


describe("dead-exports precision", () => {
  test("an explicit package export target is public surface, an internal file is still audited", async () => {
    const root = project({
      "packages/lib/package.json": JSON.stringify({
        name: "@fixture/lib",
        exports: { ".": "./src/index.ts", "./public": "./src/public.ts" },
      }),
      "packages/lib/src/index.ts": 'export { published } from "./public"\n',
      "packages/lib/src/public.ts":
        "export function published() {\n  return 1\n}\n\nexport function alsoPublic() {\n  return 2\n}\n",
      "packages/lib/src/internal.ts": "export function unused() {\n  return 3\n}\n",
    })

    const result = await runGraphAudit(root)
    const dead = findingsFor(result, GRAPH_RULE_IDS.deadExports)

    // `public.ts` is declared in package.json#exports: an external consumer
    // may import every export, so neither is dead.
    expect(dead.some((finding) => finding.path === "packages/lib/src/public.ts")).toBe(false)
    // The internal sibling has no consumer and no export map entry.
    expect(dead.some((finding) => finding.path === "packages/lib/src/internal.ts" && finding.message.includes("`unused`"))).toBe(true)
  })

  test("a wildcard export map does not make the whole src tree public", async () => {
    const root = project({
      "packages/lib/package.json": JSON.stringify({
        name: "@fixture/lib",
        exports: { "./*": "./src/*.ts" },
      }),
      "packages/lib/src/index.ts": "export const entry = 1\n",
      "packages/lib/src/internal.ts": "export function unused() {\n  return 1\n}\n",
    })

    const result = await runGraphAudit(root)
    const dead = findingsFor(result, GRAPH_RULE_IDS.deadExports)
    expect(dead.some((finding) => finding.path === "packages/lib/src/internal.ts")).toBe(true)
  })
})

describe("namespace exports", () => {
  test("a member of a used namespace is reachable through it, not dead", async () => {
    const root = project({
      "src/models.ts":
        "export namespace Models {\n  export const used = 1\n  export const project = 2\n}\n",
      "src/index.ts": 'import { Models } from "./models"\n\nexport const first = Models.used\n',
    })

    const result = await runGraphAudit(root)
    const dead = findingsFor(result, GRAPH_RULE_IDS.deadExports)
    const models = dead.filter((finding) => finding.path === "src/models.ts")

    // `Models.used` is accessed by name; `Models.project` is the same member
    // space and is reachable the same way. Flagging either is a false positive.
    expect(models).toEqual([])
  })

  test("a member of an unused namespace stays a finding", async () => {
    const root = project({
      "src/models.ts": "export namespace Models {\n  export const unusedMember = 1\n}\n",
      "src/index.ts": "export const unrelated = 1\n",
    })

    const result = await runGraphAudit(root)
    const dead = findingsFor(result, GRAPH_RULE_IDS.deadExports)

    expect(dead.some((finding) => finding.message.includes("`Models`"))).toBe(true)
    expect(dead.some((finding) => finding.message.includes("`unusedMember`"))).toBe(true)
  })

  test("a member of a non-exported namespace is not a module export", async () => {
    const root = project({
      "src/internal.ts":
        "namespace Internal {\n  export const local = 1\n}\n\nexport const surface = Internal.local\n",
      "src/index.ts": "export const root = 1\n",
    })

    const result = await runGraphAudit(root)
    const dead = findingsFor(result, GRAPH_RULE_IDS.deadExports)

    expect(dead.some((finding) => finding.message.includes("`local`"))).toBe(false)
    expect(dead.some((finding) => finding.message.includes("`surface`"))).toBe(true)
  })
})

describe("source masking", () => {
  test("declarations in comments and strings are not exports", async () => {
    const root = project({
      "src/docs.ts": [
        "/**",
        " * @example",
        " *   export const CommentExample = 1",
        " */",
        'export const docs = "export const StringExample = 2"',
        "",
      ].join("\n"),
      "src/index.ts": "export const root = 1\n",
    })

    const result = await runGraphAudit(root)
    const dead = findingsFor(result, GRAPH_RULE_IDS.deadExports)

    expect(dead.some((finding) => finding.message.includes("CommentExample"))).toBe(false)
    expect(dead.some((finding) => finding.message.includes("StringExample"))).toBe(false)
    // The real export in the same file is still audited.
    expect(dead.some((finding) => finding.message.includes("`docs`"))).toBe(true)
  })

  test("a nested template literal in an interpolation does not swallow later exports", async () => {
    const root = project({
      // The inner backtick lives inside `${ … }` on the second interpolation.
      // A scanner that ends the outer template at the inner opening backtick
      // desynchronises and blanks everything after it — including the exports.
      "src/template.ts": [
        "const explain = (issues: readonly string[], message: string): string =>",
        "  `audit failed with ${issues",
        '    .map((issue) => `${issue}/${message}`)',
        '    .join("; ")}`',
        "",
        "export function unusedAfterTemplate() {",
        "  return explain",
        "}",
        "",
        "export function usedAfterTemplate() {",
        "  return explain",
        "}",
        "",
      ].join("\n"),
      "src/index.ts": 'import { usedAfterTemplate } from "./template"\n\nexport const root = usedAfterTemplate()\n',
    })

    const result = await runGraphAudit(root)
    const dead = findingsFor(result, GRAPH_RULE_IDS.deadExports)

    // The unused export after the template is still reported: masking stopped
    // at the real end of the literal instead of running to end-of-file.
    expect(dead.some((finding) => finding.message.includes("`unusedAfterTemplate`"))).toBe(true)
    // The consumed export after the template is not reported.
    expect(dead.some((finding) => finding.message.includes("`usedAfterTemplate`"))).toBe(false)
  })

  test("a regex literal inside an interpolation does not swallow later exports", async () => {
    const tick = "`"
    // `@` stands in for a backtick so the fixture stays readable. The first
    // regex matches a backtick, the second a backslash and a quote: a scanner
    // without a regex branch treats those characters as literal delimiters and
    // blanks the rest of the file.
    const source = [
      'const stripBacktick = (value: string) => @${value.replace(/@/g, "\'")}@',
      "",
      "export function unusedAfterRegexInInterpolation() {",
      "  return stripBacktick",
      "}",
      "",
      'const escapeJson = (value: string) => @${value.replace(/\\\\/g, "\\\\\\\\").replace(/"/g, \'\\\\"\')}@',
      "",
      "export function unusedAfterSecondRegexInInterpolation() {",
      "  return escapeJson",
      "}",
      "",
    ].join("\n").replaceAll("@", tick)

    const root = project({
      "src/regex-in-template.ts": source,
      "src/index.ts": "export const root = 1\n",
    })

    const result = await runGraphAudit(root)
    const dead = findingsFor(result, GRAPH_RULE_IDS.deadExports)

    expect(dead.some((finding) => finding.message.includes("`unusedAfterRegexInInterpolation`"))).toBe(true)
    expect(dead.some((finding) => finding.message.includes("`unusedAfterSecondRegexInInterpolation`"))).toBe(true)
  })
})

describe("policy", () => {
  test("graph dead-code rules stay hypothesis and are never blocking", async () => {
    const result = await runGraphAudit(join(FIXTURES, "dead-exports"))
    const dead = findingsFor(result, GRAPH_RULE_IDS.deadExports)
    expect(dead.length).toBeGreaterThan(0)
    expect(dead.every((finding) => finding.confidence === "hypothesis")).toBe(true)

    // Promotion to blocking requires a measured false-positive rate on a
    // clean corpus; until then no graph rule appears in the policy catalog.
    for (const id of Object.values(GRAPH_RULE_IDS)) {
      expect(blockingPolicyFor(GRAPH_LANGUAGE, id)).toBeUndefined()
    }
  })
})

describe("registration", () => {
  test("every graph rule is registered append-only in CORE_RULES", () => {
    const registry = coreRegistry()
    for (const id of Object.values(GRAPH_RULE_IDS)) {
      const rule = registry.get(GRAPH_LANGUAGE, id)
      expect(rule).toBeDefined()
      expect(rule?.detector).toBe("deterministic")
      expect(rule?.version).toBe("1.0.0")
    }
  })
})

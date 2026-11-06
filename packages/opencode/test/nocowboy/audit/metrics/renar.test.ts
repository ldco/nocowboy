import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { applyLanguageCoverage, coreRegistry } from "../../../../src/nocowboy/audit/registry"
import { createTempCopyMutationRunner, type MutantCopy } from "../../../../src/nocowboy/audit/rules/mutation-runner"
import {
  NEGATIVE_CASE_MARKERS,
  RENAR_LANGUAGE,
  RENAR_RULE_IDS,
  checkMutationSpotCheck,
  checkPosWithoutNeg,
  checkScopeCreep,
  classifyVerifyCase,
  globToRegExp,
  isInScope,
  isVerifyCase,
  type MutationRunner,
  type MutationVerdict,
} from "../../../../src/nocowboy/audit/rules/renar"
import { mutation, negativeVerify, positiveVerify, spec } from "./fixtures"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function runner(verdict: MutationVerdict, detail = ""): MutationRunner {
  return { run: (item) => ({ mutationId: item.id, verdict, detail }) }
}

function tempRepo(content = "const enabled = true\n") {
  const repo = mkdtempSync(join(tmpdir(), "nocowboy-mutant-repo-"))
  const temp = mkdtempSync(join(tmpdir(), "nocowboy-mutant-temp-"))
  roots.push(repo, temp)
  const relative = "packages/opencode/src/example.ts"
  const original = join(repo, relative)
  mkdirSync(dirname(original), { recursive: true })
  writeFileSync(original, content)
  return { repo, temp, original }
}

describe("RENAR Rule 4: positive verify set without a negative case", () => {
  test("a positive-only verify set is a critical finding", () => {
    const findings = checkPosWithoutNeg([spec({ verify: [positiveVerify()] })])
    expect(findings).toHaveLength(1)
    const finding = findings[0]!
    expect(finding.ruleId).toBe(RENAR_RULE_IDS.posWithoutNeg)
    expect(finding.language).toBe(RENAR_LANGUAGE)
    expect(finding.severity).toBe("critical")
    expect(finding.confidence).toBe("confirmed")
    expect(finding.message).toContain("no negative case")
    expect(finding.evidence.join(" ")).toContain("negative-case convention")
    expect(finding.evidence.join(" ")).toContain("happy-path.test.ts")
  })

  test("a positive + negative pair is clean", () => {
    expect(checkPosWithoutNeg([spec()])).toEqual([])
  })

  test("the negative marker convention covers all documented markers, case-insensitively", () => {
    for (const marker of [...NEGATIVE_CASE_MARKERS, "FAILURE"]) {
      const path = `test/${marker}-case.test.ts`
      expect(classifyVerifyCase({ type: "test", path })).toBe("negative")
      expect(checkPosWithoutNeg([spec({ verify: [positiveVerify(), { type: "test", path }] })])).toEqual([])
    }
  })

  test("the convention reads commands and patterns too", () => {
    expect(
      checkPosWithoutNeg([
        spec({ verify: [positiveVerify(), { type: "cmd", command: "bun test test/failure-case.test.ts" }] }),
      ]),
    ).toEqual([])
    expect(
      checkPosWithoutNeg([spec({ verify: [positiveVerify(), { type: "test", pattern: "reject" }] })]),
    ).toEqual([])
  })

  test("an explicit case marker overrides the name convention", () => {
    expect(
      checkPosWithoutNeg([
        spec({
          verify: [
            { type: "test", path: "test/rejects-input.test.ts", case: "positive" },
            { type: "test", path: "test/other.test.ts", case: "negative" },
          ],
        }),
      ]),
    ).toEqual([])
    expect(
      checkPosWithoutNeg([
        spec({ verify: [{ type: "test", path: "test/rejects-input.test.ts", case: "positive" }] }),
      ]),
    ).toHaveLength(1)
  })

  test("the legacy negative boolean marker is an explicit AC marker", () => {
    expect(
      checkPosWithoutNeg([
        spec({ verify: [positiveVerify(), { type: "test", path: "test/other.test.ts", negative: true }] }),
      ]),
    ).toEqual([])
    expect(
      checkPosWithoutNeg([
        spec({ verify: [{ type: "test", path: "test/rejects-input.test.ts", negative: false }] }),
      ]),
    ).toHaveLength(1)
  })

  test("a spec with no positive case is not a pos-without-neg finding", () => {
    expect(checkPosWithoutNeg([spec({ verify: [negativeVerify()] })])).toEqual([])
    expect(checkPosWithoutNeg([spec({ verify: [] })])).toEqual([])
    expect(checkPosWithoutNeg([spec({ verify: [{ type: "typecheck" }] })])).toEqual([])
  })

  test("cmd directives count only when they run a test", () => {
    expect(isVerifyCase({ type: "cmd", command: "bun run typecheck" })).toBe(false)
    expect(classifyVerifyCase({ type: "cmd", command: "bun run typecheck" })).toBeUndefined()
    expect(isVerifyCase({ type: "cmd", command: "bun test test/foo.test.ts" })).toBe(true)
    expect(classifyVerifyCase({ type: "cmd", command: "bun test test/foo.test.ts" })).toBe("positive")
    expect(isVerifyCase("bun test test/foo.test.ts")).toBe(true)
    expect(isVerifyCase("bun run typecheck")).toBe(false)
  })

  test("rejects a spec without an id or path", () => {
    expect(() => checkPosWithoutNeg([spec({ id: " " })])).toThrow("non-empty id")
    expect(() => checkPosWithoutNeg([spec({ path: " " })])).toThrow("non-empty path")
  })

  test("the rule is registered and survives language coverage as `any`", () => {
    const registry = coreRegistry()
    expect(registry.get(RENAR_LANGUAGE, RENAR_RULE_IDS.posWithoutNeg)?.version).toBe("1.0.0")
    const normalized = applyLanguageCoverage(checkPosWithoutNeg([spec({ verify: [positiveVerify()] })]), registry)
    expect(normalized.findings[0]!.language).toBe("any")
    expect(normalized.coverage.unknownLanguages).toEqual([])
    expect(normalized.coverage.languages.map((entry) => entry.language)).toContain("any")
  })
})

describe("RENAR Rule 5: mutation spot-check", () => {
  test("a surviving mutant is a critical finding", async () => {
    const files = [mutation().path]
    const findings = await checkMutationSpotCheck({
      changedFiles: files,
      mutations: [mutation()],
      runner: runner("survived", "mapped test exited 0"),
    })
    expect(findings).toHaveLength(1)
    const finding = findings[0]!
    expect(finding.ruleId).toBe(RENAR_RULE_IDS.survivingMutant)
    expect(finding.severity).toBe("critical")
    expect(finding.path).toBe(mutation().path)
    expect(finding.line).toBe(5)
    expect(finding.evidence.join(" ")).toContain("survived")
    expect(finding.evidence.join(" ")).toContain("boolean")
  })

  test("a killed mutant is clean", async () => {
    const findings = await checkMutationSpotCheck({
      changedFiles: [mutation().path],
      mutations: [mutation()],
      runner: runner("killed"),
    })
    expect(findings).toEqual([])
  })

  test("the runner is injectable: the fake is called once and nothing else runs", async () => {
    const calls: string[] = []
    const findings = await checkMutationSpotCheck({
      changedFiles: [mutation().path],
      mutations: [mutation()],
      runner: {
        run: (item) => {
          calls.push(item.id)
          return { mutationId: item.id, verdict: "killed", detail: "" }
        },
      },
    })
    expect(calls).toEqual(["m1"])
    expect(findings).toEqual([])
  })

  test("a changed file with no mutant is a spot-check gap", async () => {
    const findings = await checkMutationSpotCheck({
      changedFiles: [mutation().path, "packages/opencode/src/other.ts"],
      mutations: [mutation()],
      runner: runner("killed"),
    })
    expect(findings).toHaveLength(1)
    expect(findings[0]!.ruleId).toBe(RENAR_RULE_IDS.spotCheckMissing)
    expect(findings[0]!.path).toBe("packages/opencode/src/other.ts")
  })

  test("a manual attestation covers the changed files when no runner is injected", async () => {
    const findings = await checkMutationSpotCheck({
      changedFiles: [mutation().path],
      mutations: [mutation()],
      attestation: {
        by: "verification-engineer",
        at: "2026-11-06T20:00:00.000Z",
        files: [mutation().path],
        checked: 5,
      },
    })
    expect(findings).toEqual([])
  })

  test("without a runner or attestation every changed file is reported", async () => {
    const findings = await checkMutationSpotCheck({
      changedFiles: [mutation().path, "packages/opencode/src/other.ts"],
      mutations: [],
    })
    expect(findings.map((finding) => finding.path).sort()).toEqual(
      [mutation().path, "packages/opencode/src/other.ts"].sort(),
    )
    expect(findings.every((finding) => finding.ruleId === RENAR_RULE_IDS.spotCheckMissing)).toBe(true)
  })

  test("the attestation does not erase a concrete surviving mutant", async () => {
    const findings = await checkMutationSpotCheck({
      changedFiles: [mutation().path],
      mutations: [mutation()],
      runner: runner("survived"),
      attestation: {
        by: "verification-engineer",
        at: "2026-11-06T20:00:00.000Z",
        files: [mutation().path],
        checked: 5,
      },
    })
    expect(findings).toHaveLength(1)
    expect(findings[0]!.ruleId).toBe(RENAR_RULE_IDS.survivingMutant)
  })

  test("a runner exception becomes a spot-check finding instead of a crash", async () => {
    const findings = await checkMutationSpotCheck({
      changedFiles: [mutation().path],
      mutations: [mutation()],
      runner: {
        run: () => {
          throw new Error("test process crashed")
        },
      },
    })
    expect(findings).toHaveLength(1)
    expect(findings[0]!.ruleId).toBe(RENAR_RULE_IDS.spotCheckMissing)
    expect(findings[0]!.evidence.join(" ")).toContain("test process crashed")
  })

  test("a result for another mutation id is rejected", async () => {
    const findings = await checkMutationSpotCheck({
      changedFiles: [mutation().path],
      mutations: [mutation()],
      runner: { run: () => ({ mutationId: "other", verdict: "killed", detail: "" }) },
    })
    expect(findings).toHaveLength(1)
    expect(findings[0]!.ruleId).toBe(RENAR_RULE_IDS.spotCheckMissing)
    expect(findings[0]!.evidence.join(" ")).toContain("expected m1")
  })

  test("no-tests and invalid verdicts are spot-check gaps", async () => {
    for (const verdict of ["no-tests", "invalid"] as const) {
      const findings = await checkMutationSpotCheck({
        changedFiles: [mutation().path],
        mutations: [mutation()],
        runner: runner(verdict, "no coverage"),
      })
      expect(findings).toHaveLength(1)
      expect(findings[0]!.ruleId).toBe(RENAR_RULE_IDS.spotCheckMissing)
    }
  })

  test("mutations outside the changed files are ignored", async () => {
    const calls: string[] = []
    const findings = await checkMutationSpotCheck({
      changedFiles: ["packages/opencode/src/changed.ts"],
      mutations: [mutation()],
      runner: {
        run: (item) => {
          calls.push(item.id)
          return { mutationId: item.id, verdict: "survived", detail: "" }
        },
      },
    })
    expect(calls).toEqual([])
    expect(findings).toHaveLength(1)
    expect(findings[0]!.ruleId).toBe(RENAR_RULE_IDS.spotCheckMissing)
    expect(findings[0]!.path).toBe("packages/opencode/src/changed.ts")
  })

  test("rejects an invalid attestation", async () => {
    await expect(
      checkMutationSpotCheck({
        changedFiles: [mutation().path],
        mutations: [],
        attestation: { by: " ", at: "not-a-date", files: [], checked: 0 },
      }),
    ).rejects.toThrow("non-empty author")
  })
})

describe("RENAR Rule 5: temp-copy mutation runner", () => {
  test("applies the mutation to a temp copy and never writes the real tree", async () => {
    const { repo, temp, original } = tempRepo()
    let seen: MutantCopy | undefined
    const commandRunner = createTempCopyMutationRunner({
      root: repo,
      tempDir: temp,
      run: (copy) => {
        seen = copy
        expect(copy.tempPath.startsWith(temp)).toBe(true)
        expect(copy.tempPath).not.toBe(copy.originalPath)
        expect(copy.originalPath).toBe(original)
        expect(copy.testCommand).toBe(mutation().testCommand)
        expect(readFileSync(copy.tempPath, "utf-8")).toBe("const enabled = false\n")
        expect(readFileSync(original, "utf-8")).toBe("const enabled = true\n")
        return { exitCode: 1, output: "expected false, got true" }
      },
    })
    const result = await commandRunner.run(mutation())
    expect(result.verdict).toBe("killed")
    expect(seen).toBeDefined()
    expect(readFileSync(original, "utf-8")).toBe("const enabled = true\n")
    expect(readdirSync(temp)).toEqual([])
  })

  test("a passing mapped test means the mutant survived", async () => {
    const { repo, temp, original } = tempRepo()
    const commandRunner = createTempCopyMutationRunner({
      root: repo,
      tempDir: temp,
      run: () => ({ exitCode: 0, output: "1 pass" }),
    })
    const result = await commandRunner.run(mutation())
    expect(result.verdict).toBe("survived")
    expect(result.detail).toContain("1 pass")
    expect(readFileSync(original, "utf-8")).toBe("const enabled = true\n")
    expect(readdirSync(temp)).toEqual([])
  })

  test("accepts operator, boolean and literal swaps", async () => {
    const cases = [
      { kind: "operator" as const, content: "const x = a + b\n", find: "a + b", replace: "a - b" },
      { kind: "boolean" as const, content: "const enabled = true\n", find: "const enabled = true", replace: "const enabled = false" },
      { kind: "literal" as const, content: "function f() { return 42 }\n", find: "return 42", replace: "return 43" },
    ]
    for (const item of cases) {
      const { repo, temp } = tempRepo(item.content)
      const commandRunner = createTempCopyMutationRunner({
        root: repo,
        tempDir: temp,
        run: () => ({ exitCode: 1, output: "killed" }),
      })
      const result = await commandRunner.run(mutation(item.kind, { find: item.find, replace: item.replace }))
      expect(result.verdict).toBe("killed")
      expect(readdirSync(temp)).toEqual([])
    }
  })

  test("an ambiguous fragment is invalid and is never written", async () => {
    const { repo, temp } = tempRepo("const a = 1\nconst a = 1\n")
    let ran = false
    const commandRunner = createTempCopyMutationRunner({
      root: repo,
      tempDir: temp,
      run: () => {
        ran = true
        return { exitCode: 1, output: "should not run" }
      },
    })
    const result = await commandRunner.run(mutation("literal", { find: "const a = 1", replace: "const a = 2" }))
    expect(result.verdict).toBe("invalid")
    expect(result.detail).toContain("more than once")
    expect(ran).toBe(false)
    expect(readdirSync(temp)).toEqual([])
  })

  test("a path that escapes the repository root is invalid", async () => {
    const { repo, temp } = tempRepo()
    let ran = false
    const commandRunner = createTempCopyMutationRunner({
      root: repo,
      tempDir: temp,
      run: () => {
        ran = true
        return { exitCode: 0, output: "" }
      },
    })
    const result = await commandRunner.run(mutation("boolean", { path: "../outside.ts" }))
    expect(result.verdict).toBe("invalid")
    expect(result.detail).toContain("escapes the repository root")
    expect(ran).toBe(false)
    expect(readdirSync(temp)).toEqual([])
  })

  test("a missing fragment is invalid", async () => {
    const { repo, temp } = tempRepo()
    const commandRunner = createTempCopyMutationRunner({
      root: repo,
      tempDir: temp,
      run: () => ({ exitCode: 0, output: "" }),
    })
    const result = await commandRunner.run(mutation("literal", { find: "not present", replace: "x" }))
    expect(result.verdict).toBe("invalid")
    expect(result.detail).toContain("not found")
  })

  test("an invalid kind or identical swap is invalid before any write", async () => {
    const { repo, temp } = tempRepo()
    let ran = false
    const commandRunner = createTempCopyMutationRunner({
      root: repo,
      tempDir: temp,
      run: () => {
        ran = true
        return { exitCode: 0, output: "" }
      },
    })
    expect((await commandRunner.run(mutation("boolean", { kind: "bogus" as never }))).verdict).toBe("invalid")
    expect((await commandRunner.run(mutation("boolean", { find: "same", replace: "same" }))).verdict).toBe("invalid")
    expect((await commandRunner.run(mutation("boolean", { testCommand: " " }))).verdict).toBe("invalid")
    expect(ran).toBe(false)
    expect(readdirSync(temp)).toEqual([])
  })

  test("an executor crash is invalid and the temp copy is still removed", async () => {
    const { repo, temp, original } = tempRepo()
    const commandRunner = createTempCopyMutationRunner({
      root: repo,
      tempDir: temp,
      run: () => {
        throw new Error("sandbox failed")
      },
    })
    const result = await commandRunner.run(mutation())
    expect(result.verdict).toBe("invalid")
    expect(result.detail).toContain("sandbox failed")
    expect(readFileSync(original, "utf-8")).toBe("const enabled = true\n")
    expect(readdirSync(temp)).toEqual([])
  })
})

describe("SENAR scope boundaries", () => {
  const scope = {
    include: ["packages/opencode/src/nocowboy/audit/**", "packages/opencode/test/nocowboy/audit/**"],
  }

  test("a file inside the declared scope is clean", () => {
    expect(
      checkScopeCreep({
        changedFiles: ["packages/opencode/src/nocowboy/audit/rules/renar.ts"],
        scope,
      }),
    ).toEqual([])
  })

  test("a changed file outside the task scope is a finding", () => {
    const findings = checkScopeCreep({
      changedFiles: [
        "packages/opencode/src/nocowboy/audit/rules/renar.ts",
        "packages/opencode/src/tool/bash.ts",
      ],
      scope,
      taskId: "audit-renar-metrics",
    })
    expect(findings).toHaveLength(1)
    expect(findings[0]!.ruleId).toBe(RENAR_RULE_IDS.scopeCreep)
    expect(findings[0]!.severity).toBe("error")
    expect(findings[0]!.path).toBe("packages/opencode/src/tool/bash.ts")
    expect(findings[0]!.message).toContain("audit-renar-metrics")
  })

  test("exclude patterns carve files out of scope", () => {
    const findings = checkScopeCreep({
      changedFiles: ["docs/features/a.md", "docs/archive/b.md"],
      scope: { include: ["docs/**"], exclude: ["docs/archive/**"] },
    })
    expect(findings).toHaveLength(1)
    expect(findings[0]!.path).toBe("docs/archive/b.md")
  })

  test("normalizes Windows separators, leading ./, and duplicate files", () => {
    const findings = checkScopeCreep({
      changedFiles: ["./packages\\opencode\\src\\tool\\bash.ts", "packages/opencode/src/tool/bash.ts"],
      scope,
    })
    expect(findings).toHaveLength(1)
    expect(findings[0]!.path).toBe("packages/opencode/src/tool/bash.ts")
  })

  test("glob semantics: ** spans directories, * does not", () => {
    expect(globToRegExp("**/*.ts").test("deep/nested/file.ts")).toBe(true)
    expect(globToRegExp("src/*.ts").test("src/deep/file.ts")).toBe(false)
    expect(globToRegExp("src/**").test("src/deep/file.ts")).toBe(true)
    expect(isInScope("src/deep/file.ts", { include: ["src/**/file.ts"] })).toBe(true)
  })

  test("an empty include list is rejected instead of reporting every file", () => {
    expect(() => checkScopeCreep({ changedFiles: ["a.ts"], scope: { include: [" "] } })).toThrow(
      "at least one include pattern",
    )
  })

  test("the rule is registered", () => {
    expect(coreRegistry().get(RENAR_LANGUAGE, RENAR_RULE_IDS.scopeCreep)?.id).toBe(RENAR_RULE_IDS.scopeCreep)
  })
})

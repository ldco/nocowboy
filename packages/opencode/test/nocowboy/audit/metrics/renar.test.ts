import { describe, expect, test } from "bun:test"
import { applyLanguageCoverage, coreRegistry } from "../../../../src/nocowboy/audit/registry"
import { createCommandMutationRunner } from "../../../../src/nocowboy/audit/rules/mutation-runner"
import {
  RENAR_LANGUAGE,
  RENAR_RULE_IDS,
  checkMutationSpotCheck,
  checkScopeCreep,
  checkTestCasePairing,
  globToRegExp,
  isInScope,
  type MutationRunner,
  type MutationVerdict,
} from "../../../../src/nocowboy/audit/rules/renar"
import { mutation, negative, positive, spec } from "./fixtures"

function runner(verdict: MutationVerdict, detail = ""): MutationRunner {
  return { run: (item) => ({ mutationId: item.id, verdict, detail }) }
}

describe("RENAR Rule 4: positive/negative test-case pairing", () => {
  test("a positive-only spec is a critical finding", () => {
    const findings = checkTestCasePairing([spec({ cases: [positive("works")] })])
    expect(findings).toHaveLength(1)
    const finding = findings[0]!
    expect(finding.ruleId).toBe(RENAR_RULE_IDS.testCasePairing)
    expect(finding.language).toBe(RENAR_LANGUAGE)
    expect(finding.severity).toBe("critical")
    expect(finding.confidence).toBe("confirmed")
    expect(finding.message).toContain("no negative case")
    expect(finding.evidence.join(" ")).toContain("no negative case")
    expect(finding.evidence.join(" ")).toContain("works")
  })

  test("a positive + negative pair is clean", () => {
    expect(checkTestCasePairing([spec()])).toEqual([])
  })

  test("a negative-only spec reports the missing positive case as a warning", () => {
    const findings = checkTestCasePairing([spec({ cases: [negative()] })])
    expect(findings).toHaveLength(1)
    expect(findings[0]!.severity).toBe("warning")
    expect(findings[0]!.message).toContain("no positive case")
  })

  test("an empty spec is missing both halves", () => {
    const findings = checkTestCasePairing([spec({ cases: [] })])
    expect(findings[0]!.message).toContain("no negative case")
    expect(findings[1]!.message).toContain("no positive case")
  })

  test("rejects a spec without an id or path", () => {
    expect(() => checkTestCasePairing([spec({ id: " " })])).toThrow("non-empty id")
    expect(() => checkTestCasePairing([spec({ path: " " })])).toThrow("non-empty path")
  })

  test("the rule is registered and survives language coverage as `any`", () => {
    const registry = coreRegistry()
    expect(registry.get(RENAR_LANGUAGE, RENAR_RULE_IDS.testCasePairing)?.version).toBe("1.0.0")
    const normalized = applyLanguageCoverage(checkTestCasePairing([spec({ cases: [positive()] })]), registry)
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
      runner: runner("survived", "targeted test exited 0"),
    })
    expect(findings).toHaveLength(1)
    const finding = findings[0]!
    expect(finding.ruleId).toBe(RENAR_RULE_IDS.mutationSurvived)
    expect(finding.severity).toBe("critical")
    expect(finding.path).toBe(mutation().path)
    expect(finding.line).toBe(5)
    expect(finding.evidence.join(" ")).toContain("survived")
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
    expect(findings[0]!.ruleId).toBe(RENAR_RULE_IDS.mutationSurvived)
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

describe("RENAR Rule 5: command mutation runner", () => {
  test("applies the mutation, runs the test, and restores the file (killed)", async () => {
    let source = "const enabled = true\n"
    const seen: string[] = []
    const commandRunner = createCommandMutationRunner({
      root: "/repo",
      fs: {
        read: () => source,
        write: (_path, content) => {
          source = content
        },
      },
      run: () => {
        seen.push(source)
        return { exitCode: 1, output: "expected false, got true" }
      },
    })
    const result = await commandRunner.run(mutation())
    expect(result.verdict).toBe("killed")
    expect(seen).toEqual(["const enabled = false\n"])
    expect(source).toBe("const enabled = true\n")
  })

  test("a passing targeted test means the mutant survived", async () => {
    const commandRunner = createCommandMutationRunner({
      root: "/repo",
      fs: { read: () => "const enabled = true\n", write: () => {} },
      run: () => ({ exitCode: 0, output: "1 pass" }),
    })
    const result = await commandRunner.run(mutation())
    expect(result.verdict).toBe("survived")
    expect(result.detail).toContain("1 pass")
  })

  test("an ambiguous fragment is invalid and is never applied", async () => {
    let writes = 0
    const commandRunner = createCommandMutationRunner({
      root: "/repo",
      fs: {
        read: () => "const a = 1\nconst a = 1\n",
        write: () => {
          writes += 1
        },
      },
      run: () => ({ exitCode: 1, output: "should not run" }),
    })
    const result = await commandRunner.run(mutation({ find: "const a = 1", replace: "const a = 2" }))
    expect(result.verdict).toBe("invalid")
    expect(result.detail).toContain("more than once")
    expect(writes).toBe(0)
  })

  test("a missing fragment is invalid", async () => {
    const commandRunner = createCommandMutationRunner({
      root: "/repo",
      fs: { read: () => "const enabled = true\n", write: () => {} },
      run: () => ({ exitCode: 0, output: "" }),
    })
    const result = await commandRunner.run(mutation({ find: "not present", replace: "x" }))
    expect(result.verdict).toBe("invalid")
    expect(result.detail).toContain("not found")
  })

  test("a failed restore is surfaced as invalid, not swallowed", async () => {
    let source = "const enabled = true\n"
    let writes = 0
    const commandRunner = createCommandMutationRunner({
      root: "/repo",
      fs: {
        read: () => source,
        write: (_path, content) => {
          writes += 1
          if (writes === 2) throw new Error("disk full")
          source = content
        },
      },
      run: () => ({ exitCode: 1, output: "killed" }),
    })
    const result = await commandRunner.run(mutation())
    expect(result.verdict).toBe("invalid")
    expect(result.detail).toContain("failed to restore")
    expect(result.detail).toContain("disk full")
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

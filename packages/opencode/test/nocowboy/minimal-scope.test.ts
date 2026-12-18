import { describe, expect, it } from "bun:test"
import {
  extractScopeFlag,
  MINIMAL_SCOPE_DENIED_TOOLS,
  parseRunScope,
  resolveRunScope,
  scopeInstruction,
  scopePermissionRules,
} from "@/nocowboy/session/minimal-scope"

describe("minimal context scope", () => {
  it("treats only 'minimal' as the opt-in value", () => {
    expect(parseRunScope("minimal")).toBe("minimal")
    expect(parseRunScope("default")).toBe("default")
    expect(parseRunScope(undefined)).toBe("default")
    expect(parseRunScope("anything-else")).toBe("default")
  })

  it("enables minimal context for a plain prompt and a custom autopilot goal", () => {
    expect(resolveRunScope({ scope: "minimal" })).toEqual({ scope: "minimal" })
    expect(resolveRunScope({ scope: "minimal", command: "autopilot" })).toEqual({ scope: "minimal" })
  })

  it("disables minimal context for full-feature runs (T2+)", () => {
    for (const command of ["roadmap", "review", "project-audit", "completion-audit"]) {
      const result = resolveRunScope({ scope: "minimal", command })
      expect(result.scope).toBe("default")
      expect(result.disabled).toContain(`/${command}`)
      expect(result.disabled).toContain("T2+")
    }
  })

  it("keeps the default scope without a disabling reason when minimal was not requested", () => {
    expect(resolveRunScope({ scope: "default", command: "roadmap" })).toEqual({ scope: "default" })
    expect(resolveRunScope({})).toEqual({ scope: "default" })
  })

  it("denies repository-scanning tools in minimal context and leaves default untouched", () => {
    const rules = scopePermissionRules("minimal")
    for (const tool of ["glob", "grep", "codebase_search", "repo_overview", "task"]) {
      expect(rules).toContainEqual({ permission: tool, action: "deny", pattern: "*" })
    }
    expect(rules.map((rule) => rule.permission)).toEqual([...MINIMAL_SCOPE_DENIED_TOOLS])
    expect(scopePermissionRules("default")).toEqual([])
  })

  it("instructs the agent to edit only the target file without scanning the repo", () => {
    const text = scopeInstruction("minimal", ["src/app.tsx"])
    expect(text).toContain("Work only with the target file")
    expect(text).toContain("src/app.tsx")
    expect(text).toContain("ls -R")
    expect(text).toContain("src/**")
    expect(text).toContain("Verify that the target file exists")
    expect(scopeInstruction("default")).toBeUndefined()
  })

  it("extracts --scope minimal from autopilot arguments without touching the scope words", () => {
    expect(extractScopeFlag(["fix", "styles", "--scope", "minimal", "--max-turns", "5"])).toEqual({
      minimal: true,
      words: ["fix", "styles", "--max-turns", "5"],
    })
    expect(extractScopeFlag(["--scope=minimal", "fix"]).minimal).toBe(true)
    expect(extractScopeFlag(["--scope", "default", "fix"])).toEqual({ minimal: false, words: ["fix"] })
    expect(extractScopeFlag(["--scope", "unknown", "fix"])).toEqual({
      minimal: false,
      words: ["--scope", "unknown", "fix"],
    })
  })
})

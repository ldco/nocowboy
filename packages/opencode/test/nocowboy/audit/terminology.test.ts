import { describe, expect, test } from "bun:test"
import { entries } from "../../../src/cli/registry"
import { I18n } from "../../../src/cli/cmd/tui/context/i18n-catalog"
import { completionAuditCommand, projectAuditCommand } from "../../../src/nocowboy/autopilot/command"
import { formatResult } from "../../../src/nocowboy/roadmap/audit"
import { MERGED_STATUS, REVIEW_STATUS, normalizeStatus } from "../../../src/nocowboy/roadmap/status"
import { CompletionAuditTool } from "../../../src/nocowboy/tool/completion-audit"

describe("canonical CLI names", () => {
  const commands = entries()
  const describeOf = (command: string) => commands.find((entry) => entry.command === command)?.describe

  test("the 0-LLM scanner is `scan`, and it says so", () => {
    expect(describeOf("scan [mode]")).toContain("0 LLM")
    expect(describeOf("scan [mode]")).toContain("not an audit")
  })

  test("the project audit is `project-audit`", () => {
    expect(describeOf("project-audit")).toContain("project audit")
  })

  test("the whole-roadmap gate is `completion-audit` and is 0 LLM", () => {
    expect(describeOf("completion-audit")).toContain("completion audit")
    expect(describeOf("completion-audit")).toContain("0 LLM")
  })

  test("the deprecated alias lane still resolves to the same modules", async () => {
    const { AuditCommand } = await import("../../../src/cli/cmd/audit")
    expect(AuditCommand.command).toBe("audit")
  })
})

describe("slash commands", () => {
  test("project-audit and completion-audit are the canonical command names", () => {
    expect(projectAuditCommand().name).toBe("project-audit")
    expect(completionAuditCommand().name).toBe("completion-audit")
  })

  test("the slash aliases are not the canonical names any more", () => {
    expect(projectAuditCommand().name).not.toBe("audit")
    expect(completionAuditCommand().name).not.toBe("roadmap-audit")
  })
})

describe("agent tool", () => {
  test("the whole-roadmap gate tool is completion_audit", () => {
    expect(CompletionAuditTool.id).toBe("completion_audit")
  })
})

describe("roadmap statuses", () => {
  test("in_review is the item-review stage", () => {
    expect(REVIEW_STATUS).toBe("in_review")
  })

  test("merged means awaiting completion-audit; legacy review reads as merged", () => {
    expect(MERGED_STATUS).toBe("merged")
    expect(normalizeStatus("review")).toBe("merged")
  })
})

describe("completion audit verdict labels", () => {
  const base = {
    ok: true,
    head: "0".repeat(40),
    done: 3,
    total: 3,
    inProgress: [],
    output: "",
    durationMs: 10,
    promoted: [],
    returned: [],
    warnings: [],
  }

  test("a completion run names the completion audit", () => {
    const text = formatResult({ ...base, mode: "completion" })
    expect(text).toStartWith("Completion audit (scoped promotion) — PASS")
  })

  test("a scoped run says it is a dependency boundary, not a full gate", () => {
    const text = formatResult({ ...base, mode: "scoped" })
    expect(text).toStartWith("Scoped completion audit (dependency boundary) — PASS (early signal only)")
  })

  test("a full sweep names the whole roadmap", () => {
    const text = formatResult({ ...base, mode: "full" })
    expect(text).toStartWith("Completion audit (whole roadmap) — PASS")
  })
})

describe("TUI labels", () => {
  const en = I18n.getStrings("en")
  const ru = I18n.getStrings("ru")

  test("the merged section says it awaits the completion audit", () => {
    expect(en["roadmap.merged"]).toBe("Awaiting completion audit")
    expect(ru["roadmap.merged"]).toBe("Ждёт completion-audit")
  })

  test("in_review is rendered as the item review stage", () => {
    expect(en["roadmap.inReview"]).toBe("Item review")
  })

  test("no user-facing label keeps the old numbering or the full-audit name", () => {
    for (const strings of [en, ru]) {
      for (const value of Object.values(strings)) {
        expect(value).not.toMatch(/audit\s*#\s*[12]/i)
        expect(value).not.toContain("Full audit")
        expect(value).not.toContain("Полный аудит")
      }
    }
  })

  test("the system activity line names the completion audit", () => {
    expect(en["activity.systemCompletionAudit"]).toContain("completion audit")
  })
})

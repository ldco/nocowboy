import { describe, expect, test } from "bun:test"
import { isAuditArtifactTarget } from "../../../src/nocowboy/audit/artifacts"

describe("isAuditArtifactTarget", () => {
  test("matches exactly the report artifacts this engine writes", () => {
    for (const path of [
      "docs/audit/2026-11-11-project-audit.md",
      "docs/audit/2026-11-11-project-audit.json",
      "docs/audit/2026-11-11-project-audit.sarif.json",
      "docs/audit/2026-11-11-completion-audit.md",
      "docs/audit/2026-11-11-completion-audit.json",
      "docs/audit/2026-11-11-completion-audit.sarif.json",
      "docs/releases/v1.27.0-audit.md",
    ]) {
      expect(isAuditArtifactTarget(path), path).toBe(true)
    }
  })

  test("does not match a path the engine never writes", () => {
    for (const path of [
      // `<date>-project-audit.sarif.md` is not a file the writer produces.
      "docs/audit/2026-11-11-project-audit.sarif.md",
      "docs/audit/2026-11-11-project-notes.md",
      "docs/audit/2026-11-11-project-audit.yaml",
      "docs/audit/project-audit.md",
      "docs/releases/v1.27.0-audit.json",
      "packages/opencode/docs/audit/2026-11-11-project-audit.md",
      "docs/audit/2026-11-11-project-audit.md.bak",
    ]) {
      expect(isAuditArtifactTarget(path), path).toBe(false)
    }
  })
})

import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GRAPH_RULE_IDS, runGraphAudit, type GraphAuditResult } from "@/nocowboy/audit/rules/graph"

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "audit-graph-prose-"))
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

  test("a quoted `from \".\"` inside a message is text, not an edge to the barrel index", async () => {
    // 2026-11-19: the findings section of the audit report carries the sentence
    // '`export * as X from "."` convention'. Next to a render/index.ts barrel the
    // snapshot turned that prose into a real import of the barrel and reported an
    // import cycle between the section and the renderer that called it.
    const root = project({
      "src/render/findings.ts": [
        'export const note = \'`export * as X from "."` convention: not a cycle.\'',
        "export function findingsSection(): string[] {",
        "  return [note]",
        "}",
      ].join("\n"),
      "src/render/index.ts": 'import { findingsSection } from "./findings"\nexport function render(): string[] {\n  return findingsSection()\n}\n',
    })

    const result = await runGraphAudit(root)
    expect(findingsFor(result, GRAPH_RULE_IDS.importCycles)).toEqual([])
  })

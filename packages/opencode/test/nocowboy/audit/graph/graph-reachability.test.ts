// `ToolRegistry.register({ render() { … } })` invokes an object-literal method
// dynamically, so the components it renders have no exact call edge. The
// reachability exceptions name those symbols one by one; a symbol with no use
// at all must still be reported.

import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GRAPH_RULE_IDS, runGraphAudit } from "@/nocowboy/audit/rules/graph"

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "audit-graph-reachability-"))
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(join(full, ".."), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

describe("reachability exceptions", () => {
  test("suppress exactly the named path#symbol, never a sibling", async () => {
    const root = project({
      "packages/ui/src/components/message-part/tools/shell.tsx":
        "export function own() {\n  return 1\n}\n\nfunction ShellSubmessage() {\n  return 2\n}\n\nfunction unrelated() {\n  return 3\n}\n",
    })

    const result = await runGraphAudit(root)
    const unreachable = result.findings.filter((finding) => finding.ruleId === GRAPH_RULE_IDS.unreachableSymbols)

    expect(unreachable.some((finding) => finding.message.includes("`ShellSubmessage`"))).toBe(false)
    expect(unreachable.some((finding) => finding.message.includes("`unrelated`"))).toBe(true)
  })
})

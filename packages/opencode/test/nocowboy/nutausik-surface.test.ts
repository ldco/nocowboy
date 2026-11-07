import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const source = readFileSync(join(import.meta.dir, "../../../nutausik/src/mcp/tools.ts"), "utf8")
const names = [...source.matchAll(/^add\('([^']+)'/gm)].map((match) => match[1])

/**
 * The purge is a contract: the MCP surface only advertises tools that are
 * actually implemented and used. This test runs on bun (unlike the package's
 * vitest suite), so the roadmap verifier can enforce it.
 */
describe("nutausik MCP surface", () => {
  test("advertises exactly the kept tools and none of the stubs", () => {
    expect(names).toHaveLength(59)
    expect(names).toContain("nutausik_task_start")
    expect(names).toContain("nutausik_task_link")
    expect(names).toContain("nutausik_memory_add")
    expect(names).toContain("nutausik_handoff_save")
    expect(names).toContain("nutausik_escalate")
    expect(names).toContain("nutausik_escalation_list")
    expect(names).toContain("nutausik_escalation_ack")
    expect(names).not.toContain("nutausik_web_search")
    expect(names).not.toContain("nutausik_spec_add")
    expect(names).not.toContain("nutausik_adapt_add")
    expect(names).not.toContain("nutausik_run")
    expect(names).not.toContain("nutausik_skill_install")
    expect(names).not.toContain("nutausik_receipt_verify")
  })
})

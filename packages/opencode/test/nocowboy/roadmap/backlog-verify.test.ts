// ADR-025: the human-triggered backfill that gives an already-imported feature
// the proof its ticket carries. Idempotent, fill-missing-only, never overwrites.

import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { backfillVerify } from "@/nocowboy/roadmap/backlog-verify"

const roots: string[] = []

function tmpProject(features: unknown[], tickets: Record<string, string> = {}): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-backfill-verify-"))
  roots.push(root)
  mkdirSync(path.join(root, "docs"), { recursive: true })
  writeFileSync(path.join(root, "docs", "roadmap.json"), JSON.stringify({ features }, null, 2) + "\n")
  for (const [rel, body] of Object.entries(tickets)) {
    const file = path.join(root, rel)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, body)
  }
  return root
}

function roadmap(root: string): { features: Array<Record<string, unknown>> } {
  return JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const ticket = ["# OPS-03", "", "## 4. Verification", "", "```bash", "bash -n scripts/backup-db.sh", "pnpm run test:contract", "```"].join("\n")

describe("backfillVerify", () => {
  it("fills verify from the feature's source ticket and writes it", () => {
    const root = tmpProject(
      [{ id: "ops-03", status: "planned", source: "docs/backlog/working/1.0/ops-03.md" }],
      { "docs/backlog/working/1.0/ops-03.md": ticket },
    )
    const result = backfillVerify(root)
    expect(result.filled).toEqual([
      {
        id: "ops-03",
        verify: [
          { type: "cmd", command: "bash -n scripts/backup-db.sh" },
          { type: "cmd", command: "pnpm run test:contract" },
        ],
      },
    ])
    expect(result.skipped).toEqual([])
    expect(roadmap(root).features[0]?.verify).toEqual([
      { type: "cmd", command: "bash -n scripts/backup-db.sh" },
      { type: "cmd", command: "pnpm run test:contract" },
    ])
  })

  it("is idempotent: a second run fills nothing and never overwrites", () => {
    const root = tmpProject(
      [{ id: "ops-03", status: "planned", source: "docs/backlog/working/1.0/ops-03.md" }],
      { "docs/backlog/working/1.0/ops-03.md": ticket },
    )
    expect(backfillVerify(root).filled.length).toBe(1)
    const before = readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8")
    const second = backfillVerify(root)
    expect(second.filled).toEqual([])
    expect(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8")).toBe(before)
  })

  it("writes nothing under --dry-run", () => {
    const root = tmpProject(
      [{ id: "ops-03", status: "planned", source: "docs/backlog/working/1.0/ops-03.md" }],
      { "docs/backlog/working/1.0/ops-03.md": ticket },
    )
    const before = readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8")
    const result = backfillVerify(root, { dryRun: true })
    expect(result.filled.length).toBe(1)
    expect(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8")).toBe(before)
  })

  it("skips a feature whose ticket carries no runnable proof", () => {
    const root = tmpProject(
      [{ id: "idea", status: "planned", source: "docs/backlog/working/1.0/idea.md" }],
      { "docs/backlog/working/1.0/idea.md": ["# Idea", "## Verification", "ask the reviewer"].join("\n") },
    )
    const result = backfillVerify(root)
    expect(result.filled).toEqual([])
    expect(result.skipped).toEqual([{ id: "idea", reason: "the ticket has no runnable verification line" }])
  })

  it("falls back to the row's notes when the source file is gone", () => {
    const root = tmpProject([{ id: "ops-03", status: "planned", notes: ticket }])
    const result = backfillVerify(root)
    expect(result.filled[0]?.id).toBe("ops-03")
  })

  it("never touches a feature that already carries a runnable verify", () => {
    const root = tmpProject([
      {
        id: "done-one",
        status: "done",
        verify: [{ type: "cmd", command: "keep-me" }],
        source: "docs/backlog/working/1.0/ops-03.md",
      },
    ])
    expect(backfillVerify(root).filled).toEqual([])
    expect(roadmap(root).features[0]?.verify).toEqual([{ type: "cmd", command: "keep-me" }])
  })
})

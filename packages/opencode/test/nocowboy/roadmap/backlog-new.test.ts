// `nocowboy backlog new` scaffolds one ticket and never touches the roadmap.
//
// The scaffolder is the human's entry into the backlog-first workflow: it
// writes `docs/backlog/<release>/<slug>.md` from the canonical template. Import
// into docs/roadmap.json is a separate, deliberate step.

import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { createBacklogTicket } from "@/nocowboy/roadmap/backlog-new"

const REPO_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url))
const INDEX = join(REPO_ROOT, "packages", "opencode", "src", "index.ts")
const roots: string[] = []

function project(roadmap: unknown = { versions: [], features: [] }): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-backlog-new-"))
  roots.push(root)
  mkdirSync(join(root, "docs"), { recursive: true })
  writeFileSync(join(root, "docs", "roadmap.json"), JSON.stringify(roadmap, null, 2) + "\n")
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("createBacklogTicket", () => {
  it("creates the release folder and the template, and leaves the roadmap alone", () => {
    const roadmap = { versions: [{ tag: "v1.23.0" }], features: [{ id: "kept", title: "Kept", status: "planned" }] }
    const root = project(roadmap)
    const before = readFileSync(join(root, "docs", "roadmap.json"), "utf-8")

    const result = createBacklogTicket({ root, version: "1.24.0", title: "Audit adapter conformance" })

    expect(result.ok).toBe(true)
    expect(result.path).toBe("docs/backlog/1.24.0/audit-adapter-conformance.md")
    const file = join(root, "docs", "backlog", "1.24.0", "audit-adapter-conformance.md")
    expect(existsSync(file)).toBe(true)

    const text = readFileSync(file, "utf-8")
    expect(text.startsWith("# Audit adapter conformance\n")).toBe(true)
    for (const heading of ["## Контекст", "## Что делает", "## Точки кода", "## AC"]) {
      expect(text).toContain(heading)
    }
    expect(text).toContain("**Priority:** P1")
    expect(text).toContain("**Version при импорте:** v1.24.0")

    // The importer is the only writer of roadmap.json.
    expect(readFileSync(join(root, "docs", "roadmap.json"), "utf-8")).toBe(before)
  })

  it("normalizes a v-prefixed release and slugifies the title", () => {
    const root = project()
    const result = createBacklogTicket({ root, version: "v1.24.0", title: "YandexGPT / GigaChat провайдеры" })
    expect(result.ok).toBe(true)
    expect(result.path).toBe("docs/backlog/1.24.0/yandexgpt-gigachat-провайдеры.md")
  })

  it("refuses to overwrite an existing ticket", () => {
    const root = project()
    const first = createBacklogTicket({ root, version: "1.24.0", title: "Same idea" })
    expect(first.ok).toBe(true)

    const second = createBacklogTicket({ root, version: "1.24.0", title: "Same idea" })
    expect(second.ok).toBe(false)
    expect(second.error).toContain("docs/backlog/1.24.0/same-idea.md already exists")
  })

  it("rejects a folder name that is not a release", () => {
    const root = project()
    const result = createBacklogTicket({ root, version: "next", title: "Some idea" })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("is not a release version")
  })

  it("refuses a ticket for a release that already shipped", () => {
    const root = project({ versions: [{ tag: "v1.27.8", description: "shipped" }], features: [] })
    const result = createBacklogTicket({ root, version: "1.27.8", title: "Post-mortem leftover" })

    expect(result.ok).toBe(false)
    expect(result.error).toContain("v1.27.8 is already shipped")
    expect(result.error).toContain("docs/backlog/finished/1.27.8/")
    expect(existsSync(join(root, "docs", "backlog", "1.27.8"))).toBe(false)
  })

  it("creates the ticket through the real CLI tree", () => {
    const root = project()
    const spawned = Bun.spawnSync(
      ["bun", "run", "--conditions=browser", INDEX, "backlog", "new", "1.24.0", "CLI ticket"],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    )
    const stdout = new TextDecoder().decode(spawned.stdout)
    const stderr = new TextDecoder().decode(spawned.stderr)

    expect(stderr).toBe("")
    expect(spawned.exitCode).toBe(0)
    expect(stdout).toContain("Created docs/backlog/1.24.0/cli-ticket.md")
    expect(existsSync(join(root, "docs", "backlog", "1.24.0", "cli-ticket.md"))).toBe(true)

    const duplicate = Bun.spawnSync(
      ["bun", "run", "--conditions=browser", INDEX, "backlog", "new", "1.24.0", "CLI ticket"],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    )
    expect(duplicate.exitCode).toBe(1)
    expect(new TextDecoder().decode(duplicate.stderr)).toContain("already exists")
  }, 60000)
})

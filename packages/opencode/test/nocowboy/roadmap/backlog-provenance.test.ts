// Backlog provenance gate: a roadmap feature must come from the backlog.
//
// Every fixture is a throwaway tree so the gate is proven against the exact
// folder rules it enforces, not against this repository's current data. The
// last test runs the real command on the real tree, so a merge that adds a
// source-less feature fails here even before the pre-commit hook.

import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  checkBacklogProvenance,
  main,
  PROVENANCE_VERSION,
  renderBacklogProvenance,
} from "../../../../../scripts/backlog-provenance"

const REPO_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url))
const roots: string[] = []

interface FixtureFeature {
  id: string
  status: string
  version?: string
  source?: string
}

function fixture(input: {
  features?: FixtureFeature[]
  finished?: FixtureFeature[]
  files?: string[]
} = {}): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-backlog-provenance-"))
  roots.push(root)
  mkdirSync(join(root, "docs"), { recursive: true })
  writeFileSync(
    join(root, "docs", "roadmap.json"),
    JSON.stringify({ versions: [], features: input.features ?? [] }, null, 2) + "\n",
  )
  writeFileSync(
    join(root, "docs", "roadmap-finished.json"),
    JSON.stringify({ versions: [], features: input.finished ?? [] }, null, 2) + "\n",
  )
  for (const rel of input.files ?? []) {
    const file = join(root, rel)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, "# ticket\n")
  }
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("backlog provenance", () => {
  it("rejects an active feature with no source and names the exact ticket to create", () => {
    const root = fixture({ features: [{ id: "missing-source", status: "planned", version: "v1.24.0" }] })
    const result = checkBacklogProvenance(root)

    expect(result.ok).toBe(false)
    expect(result.checked).toBe(1)
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]!.message).toBe(
      `roadmap feature missing-source has no backlog source; create docs/backlog/1.24.0/missing-source.md ` +
        `and import it with the backlog button (nocowboy roadmap import)`,
    )
    expect(renderBacklogProvenance(root, result)).toContain("backlog provenance FAILED")
  })

  it("rejects a source that is still in the unimported inbox", () => {
    const source = "docs/backlog/1.24.0/unimported.md"
    const root = fixture({
      features: [{ id: "unimported", status: "planned", version: "v1.24.0", source }],
      files: [source],
    })
    const result = checkBacklogProvenance(root)

    expect(result.ok).toBe(false)
    expect(result.issues[0]!.message).toContain(
      `status "planned" requires it under docs/backlog/working/1.24.0/`,
    )
  })

  it("accepts an imported active feature under working/<release>/", () => {
    const source = "docs/backlog/working/1.24.0/imported.md"
    const root = fixture({
      features: [{ id: "imported", status: "in_progress", version: "v1.24.0", source }],
      files: [source],
    })
    expect(checkBacklogProvenance(root)).toEqual({ ok: true, checked: 1, working: 1, inbox: 0, issues: [] })
  })

  it("accepts a done feature under finished/<release>/", () => {
    const source = "docs/backlog/finished/1.24.0/done.md"
    const root = fixture({
      finished: [{ id: "done", status: "done", version: "v1.24.0", source }],
      files: [source],
    })
    expect(checkBacklogProvenance(root)).toEqual({ ok: true, checked: 1, working: 0, inbox: 0, issues: [] })
  })

  it("rejects a source that no longer exists on disk", () => {
    const root = fixture({
      features: [
        { id: "ghost", status: "planned", version: "v1.24.0", source: "docs/backlog/working/1.24.0/ghost.md" },
      ],
    })
    const result = checkBacklogProvenance(root)

    expect(result.ok).toBe(false)
    expect(result.issues[0]!.message).toContain("has a backlog source that does not exist")
    expect(result.issues[0]!.message).toContain("docs/backlog/working/1.24.0/ghost.md")
  })

  it("rejects two features pointing at one backlog file", () => {
    const source = "docs/backlog/working/1.24.0/shared.md"
    const root = fixture({
      features: [
        { id: "first", status: "planned", version: "v1.24.0", source },
        { id: "second", status: "planned", version: "v1.24.0", source },
      ],
      files: [source],
    })
    const result = checkBacklogProvenance(root)

    expect(result.ok).toBe(false)
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]!.message).toContain("reuses backlog source")
    expect(result.issues[0]!.message).toContain("already used by first")
  })

  it("rejects a ticket that sits in working/ with no roadmap feature", () => {
    // Moving a file past the import button is the desync the TUI cannot show:
    // the ticket exists, the plan does not know about it.
    const root = fixture({
      files: ["docs/backlog/working/1.24.0/ghost.md"],
    })
    const result = checkBacklogProvenance(root)

    expect(result.ok).toBe(false)
    expect(result.working).toBe(1)
    expect(result.issues[0]!.message).toContain("no roadmap feature points at it")
    expect(result.issues[0]!.message).toContain("docs/backlog/working/1.24.0/ghost.md")
  })

  it("rejects one ticket existing in the inbox and in working/ at the same time", () => {
    const source = "docs/backlog/working/1.24.0/dup.md"
    const root = fixture({
      features: [{ id: "dup", status: "planned", version: "v1.24.0", source }],
      files: [source, "docs/backlog/1.24.0/dup.md"],
    })
    const result = checkBacklogProvenance(root)

    expect(result.ok).toBe(false)
    expect(result.inbox).toBe(1)
    expect(result.issues.map((issue) => issue.message).join("\n")).toContain(
      "a ticket is either queued or imported, never both",
    )
  })

  it("treats every non-archive folder as the inbox, not just version-shaped ones", () => {
    // The importer reads every folder except working/finished, so a gate that
    // skips `ideas/` would miss tickets the button would happily import.
    const root = fixture({ files: ["docs/backlog/ideas/idea.md", "docs/backlog/1.24.0/release.md"] })
    const result = checkBacklogProvenance(root)

    expect(result.ok).toBe(true)
    expect(result.inbox).toBe(2)
  })

  it("counts tickets sitting in the backlog root", () => {
    const root = fixture({ files: ["docs/backlog/root-idea.md"] })
    const result = checkBacklogProvenance(root)

    expect(result.ok).toBe(true)
    expect(result.inbox).toBe(1)
  })

  it("does not count the folder legend as a ticket", () => {
    // README.md is the folder's legend; the importer skips it, so the gate must
    // not count it (or flag it as a duplicate of anything).
    const root = fixture({ files: ["docs/backlog/README.md", "docs/backlog/1.24.0/real.md"] })
    const result = checkBacklogProvenance(root)

    expect(result.ok).toBe(true)
    expect(result.inbox).toBe(1)
  })

  it("catches a duplicate by basename across the whole archive", () => {
    const source = "docs/backlog/working/1.24.0/dup.md"
    const root = fixture({
      features: [{ id: "dup", status: "planned", version: "v1.24.0", source }],
      files: [source, "docs/backlog/dup.md"],
    })
    const result = checkBacklogProvenance(root)

    expect(result.ok).toBe(false)
    expect(result.issues.map((issue) => issue.message).join("\n")).toContain("duplicates")
  })

  it("reports both sides of a consistent tree", () => {
    const source = "docs/backlog/working/1.24.0/imported.md"
    const root = fixture({
      features: [{ id: "imported", status: "planned", version: "v1.24.0", source }],
      files: [source, "docs/backlog/1.24.0/next.md"],
    })
    const result = checkBacklogProvenance(root)

    expect(result).toEqual({ ok: true, checked: 1, working: 1, inbox: 1, issues: [] })
    expect(renderBacklogProvenance(root, result)).toContain("1 file(s) in working/, 1 ticket(s) in the inbox")
  })

  it("exempts legacy features older than the provenance release", () => {
    const root = fixture({
      finished: [{ id: "legacy", status: "done", version: "v1.23.0" }],
    })
    expect(checkBacklogProvenance(root)).toEqual({ ok: true, checked: 0, working: 0, inbox: 0, issues: [] })
  })

  it("still validates a legacy feature's declared source", () => {
    const root = fixture({
      finished: [
        { id: "legacy", status: "done", version: "v1.23.0", source: "docs/backlog/finished/1.23.0/gone.md" },
      ],
    })
    const result = checkBacklogProvenance(root)
    expect(result.ok).toBe(false)
    expect(result.issues[0]!.feature).toBe("legacy")
  })

  it("passes on the current repository tree", () => {
    const result = checkBacklogProvenance(REPO_ROOT)
    expect(result.issues).toEqual([])
    expect(result.ok).toBe(true)
  })

  it("passes when the real command runs on the current repository", () => {
    const spawned = Bun.spawnSync(["bun", "scripts/backlog-provenance.ts", "--check"], {
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(spawned.exitCode).toBe(0)
    expect(new TextDecoder().decode(spawned.stdout)).toContain(`backlog provenance: OK`)
  })

  it("wires --root to a fixture tree and exits 1 on a violation", () => {
    const root = fixture({ features: [{ id: "x", status: "planned", version: "v1.24.0" }] })
    expect(main(["--check", "--root", root])).toBe(1)
    expect(main([`--root=${root}`, "--check"])).toBe(1)
    expect(PROVENANCE_VERSION).toBe("v1.24.0")
  })
})

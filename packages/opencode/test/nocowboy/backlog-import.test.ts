import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  BACKLOG_WORKING,
  commitBacklogImport,
  compareVersions,
  formatImportResult,
  importBacklog,
  mergeBacklogEntries,
  nextReleaseVersion,
  parseBacklogFile,
  regenerateRoadmapDocs,
  releaseDirName,
  slugifyTitle,
  versionTag,
} from "@/nocowboy/roadmap/backlog-import"

const roots: string[] = []

function tmpProject(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-backlog-"))
  roots.push(root)
  mkdirSync(path.join(root, "docs", "backlog"), { recursive: true })
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify({
      versions: [{ tag: "v1.0.0", description: "one" }],
      features: [{ id: "existing-idea", title: "Existing idea", status: "in_progress" }],
    }, null, 2) + "\n",
  )
  return root
}

function writeIdea(root: string, name: string, text: string): string {
  const file = path.join(root, "docs", "backlog", name)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
  return file
}

/** The current release the import patches forward from. */
function writePackageVersion(root: string, version: string): void {
  const dir = path.join(root, "packages", "opencode")
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "nocowboy-tui", version }, null, 2) + "\n")
}

function readRoadmap(root: string): any {
  return JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("slugifyTitle", () => {
  it("keeps unicode letters so Russian filenames get stable ids", () => {
    expect(slugifyTitle("YandexGPT / GigaChat провайдеры")).toBe("yandexgpt-gigachat-провайдеры")
    expect(slugifyTitle("  ")).toBe("")
  })
})

describe("release folders", () => {
  it("reads 1.8.6 and v1.8.6 as the same tag", () => {
    expect(versionTag("1.8.6")).toBe("v1.8.6")
    expect(versionTag("v1.8.6")).toBe("v1.8.6")
    expect(versionTag("notes")).toBeUndefined()
    expect(versionTag("1.8")).toBeUndefined()
    expect(releaseDirName("v1.8.6")).toBe("1.8.6")
  })

  it("orders versions numerically, prerelease before release", () => {
    expect(compareVersions("v1.9.0", "v1.10.0")).toBeLessThan(0)
    expect(compareVersions("v1.10.0", "v1.9.0")).toBeGreaterThan(0)
    expect(compareVersions("v2.0.0-rc.1", "v2.0.0")).toBeLessThan(0)
    expect(compareVersions("v2.0.0", "v2.0.0")).toBe(0)
  })

  it("sends root ideas to the earliest future folder, else a patch bump", () => {
    const root = tmpProject()
    writePackageVersion(root, "1.8.5")
    expect(nextReleaseVersion(root, [])).toBe("v1.8.6")
    expect(nextReleaseVersion(root, ["v1.9.0", "v1.8.6"])).toBe("v1.8.6")
    // A folder that is already released does not attract root ideas.
    expect(nextReleaseVersion(root, ["v1.8.4"])).toBe("v1.8.6")
    // Without a package there is no current release to patch.
    const bare = mkdtempSync(path.join(os.tmpdir(), "nocowboy-backlog-bare-"))
    roots.push(bare)
    expect(nextReleaseVersion(bare, [])).toBeUndefined()
  })

  it("schedules a folder's ideas for that release and mirrors it into working/", () => {
    const root = tmpProject()
    writeIdea(root, "1.8.6/dev-mode.md", "# Dev mode\nNotes.\n")
    writeIdea(root, "1.9.0/lancedb.md", "# LanceDB\nNotes.\n")

    const result = importBacklog(root)
    expect(result.added).toBe(2)
    expect(result.moved).toBe(2)
    expect(result.releases).toEqual([{ tag: "v1.8.6", count: 1 }, { tag: "v1.9.0", count: 1 }])

    const roadmap = readRoadmap(root)
    expect(roadmap.versions.map((v: any) => v.tag)).toContain("v1.8.6")
    expect(roadmap.versions.map((v: any) => v.tag)).toContain("v1.9.0")
    // An imported release is registered by tag only: tool prose in
    // `description` ends up as the release name in ROADMAP.md/CHANGELOG.md.
    expect(roadmap.versions.find((v: any) => v.tag === "v1.8.6")?.description).toBeUndefined()
    expect(JSON.stringify(roadmap.versions)).not.toContain("Imported from the backlog")
    expect(roadmap.features.find((f: any) => f.id === "dev-mode")).toMatchObject({
      status: "planned",
      version: "v1.8.6",
      source: "docs/backlog/working/1.8.6/dev-mode.md",
    })
    expect(readdirSync(path.join(root, "docs", "backlog", "working", "1.8.6"))).toEqual(["dev-mode.md"])
    expect(readdirSync(path.join(root, "docs", "backlog", "working", "1.9.0"))).toEqual(["lancedb.md"])
  })

  it("schedules a root idea for the next release", () => {
    const root = tmpProject()
    writePackageVersion(root, "1.8.5")
    writeIdea(root, "root-idea.md", "# Root idea\nNotes.\n")

    const result = importBacklog(root)
    expect(result.releases).toEqual([{ tag: "v1.8.6", count: 1 }])
    const feature = readRoadmap(root).features.find((f: any) => f.id === "root-idea")
    expect(feature).toMatchObject({ version: "v1.8.6", source: "docs/backlog/working/1.8.6/root-idea.md" })
  })

  it("skips a folder that is not a release and says so", () => {
    const root = tmpProject()
    writeIdea(root, "scratch/idea.md", "# Scratch idea\n")

    const result = importBacklog(root)
    expect(result.added).toBe(0)
    expect(result.warnings.join("\n")).toContain("docs/backlog/scratch/ is not a release folder")
    expect(existsSync(path.join(root, "docs", "backlog", "scratch", "idea.md"))).toBe(true)
  })
})

describe("parseBacklogFile", () => {
  it("uses the filename as the id and the first h1 as the title", () => {
    const entry = parseBacklogFile({
      name: "CM-00-EPIC-commerce.md",
      text: "# CM-00 — Commerce on the new system\n\nLong research notes.\n",
      source: "docs/backlog/CM-00-EPIC-commerce.md",
    })
    expect(entry?.id).toBe("cm-00-epic-commerce")
    expect(entry?.title).toBe("CM-00 — Commerce on the new system")
    expect(entry?.notes).toContain("Long research notes")
    expect(entry?.source).toBe(`${BACKLOG_WORKING}/cm-00-epic-commerce.md`)
  })

  it("keeps the whole idea — long notes are never capped mid-sentence", () => {
    // Regression: a 800-char cap cut the body at "packages/ope…", so every
    // long idea lost its "## Точки кода" and "## AC" sections on the way into
    // roadmap.json. The planner read a truncated plan and could not tell.
    const filler = "x".repeat(1200)
    const text = `# Long idea\n\n${filler}\n\n## AC\n- the criterion survives\n`
    const entry = parseBacklogFile({ name: "long-idea.md", text, source: "docs/backlog/long-idea.md" })
    expect(entry?.notes).toContain(filler)
    expect(entry?.notes).toContain("## AC")
    expect(entry?.notes).toContain("- the criterion survives")
    expect(entry?.notes).not.toContain("…")
  })

  it("skips README and falls back to the filename", () => {
    expect(parseBacklogFile({ name: "README.md", text: "# index\n", source: "docs/backlog/README.md" })).toBeUndefined()
    const entry = parseBacklogFile({ name: "offline_mode.md", text: "no heading\n", source: "docs/backlog/offline_mode.md" })
    expect(entry?.title).toBe("offline mode")
  })
})

describe("mergeBacklogEntries", () => {
  it("dedupes by title, never invents a version, and records the source", () => {
    const data = {
      versions: [{ tag: "v0.9.0", description: "old" }],
      features: [{ id: "existing", title: "Existing  idea!", status: "planned" }],
    }
    const merged = mergeBacklogEntries(data, [
      { id: "existing", title: "Existing idea", originalSource: "docs/backlog/a.md", source: "docs/backlog/working/a.md" },
      { id: "new-one", title: "New one", originalSource: "docs/backlog/new-one.md", source: "docs/backlog/working/new-one.md" },
    ])
    expect(merged.added.map((feature) => feature.id)).toEqual(["new-one"])
    expect(merged.skipped).toBe(1)
    expect(merged.added[0]).toMatchObject({
      status: "planned",
      source: "docs/backlog/working/new-one.md",
    })
    expect(merged.added[0].version).toBeUndefined()
  })

  it("namespaces colliding ids instead of overwriting", () => {
    const merged = mergeBacklogEntries(
      { versions: [], features: [{ id: "same", title: "Other", status: "planned" }] },
      [{ id: "same", title: "Different", originalSource: "docs/backlog/same.md", source: "docs/backlog/working/same.md" }],
    )
    expect(merged.added[0].id).toBe("same-2")
  })
})

describe("importBacklog", () => {
  it("plans the inbox, then moves the imported files to working/", () => {
    const root = tmpProject()
    writeIdea(root, "new-feature.md", "# New feature\nDo the thing.\n")
    writeIdea(root, "cm-01-ui.md", "# CM-01 — UI conformance\nNotes.\n")

    const first = importBacklog(root)
    expect(first.ok).toBe(true)
    expect(first.added).toBe(2)
    expect(first.moved).toBe(2)
    expect(first.sources).toEqual(["docs/backlog/cm-01-ui.md", "docs/backlog/new-feature.md"])

    const roadmap = readRoadmap(root)
    expect(roadmap.features.map((f: any) => [f.id, f.status, f.source])).toEqual([
      ["existing-idea", "in_progress", undefined],
      ["cm-01-ui", "planned", "docs/backlog/working/cm-01-ui.md"],
      ["new-feature", "planned", "docs/backlog/working/new-feature.md"],
    ])
    expect(readdirSync(path.join(root, "docs", "backlog")).filter((name) => name.endsWith(".md"))).toEqual([])
    expect(readdirSync(path.join(root, "docs", "backlog", "working")).sort()).toEqual(["cm-01-ui.md", "new-feature.md"])
    // Contents were not edited.
    expect(readFileSync(path.join(root, "docs", "backlog", "working", "new-feature.md"), "utf-8")).toBe("# New feature\nDo the thing.\n")

    const second = importBacklog(root)
    expect(second.added).toBe(0)
    expect(second.moved).toBe(0)
  })

  it("leaves a duplicate title in the inbox and reports the skip", () => {
    const root = tmpProject()
    writeIdea(root, "dup.md", "# Existing  idea!\n")
    const result = importBacklog(root)
    expect(result.added).toBe(0)
    expect(result.skipped).toBe(1)
    expect(result.moved).toBe(0)
    expect(existsSync(path.join(root, "docs", "backlog", "dup.md"))).toBe(true)
  })

  it("reports legacy BACKLOG.md and human_backlog without reading or deleting them", () => {
    const root = tmpProject()
    writeFileSync(path.join(root, "docs", "BACKLOG.md"), "## Old idea\n")
    mkdirSync(path.join(root, "docs", "human_backlog"), { recursive: true })
    writeFileSync(path.join(root, "docs", "human_backlog", "old.md"), "# Old\n")

    const result = importBacklog(root)
    expect(result.ok).toBe(true)
    expect(result.added).toBe(0)
    expect(result.warnings.join("\n")).toContain("docs/BACKLOG.md is no longer read")
    expect(result.warnings.join("\n")).toContain("docs/human_backlog is no longer read")
    // Legacy inputs are untouched.
    expect(existsSync(path.join(root, "docs", "BACKLOG.md"))).toBe(true)
    expect(existsSync(path.join(root, "docs", "human_backlog", "old.md"))).toBe(true)
    expect(readRoadmap(root).features).toHaveLength(1)
  })

  it("commits the transition so the next worktree finish is not blocked", () => {
    const root = tmpProject()
    writeIdea(root, "idea.md", "# Idea\n")
    const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: root }).exitCode
    expect(git("init", "-q", "-b", "main", ".")).toBe(0)
    expect(git("config", "user.email", "t@t")).toBe(0)
    expect(git("config", "user.name", "t")).toBe(0)
    expect(git("add", "-A")).toBe(0)
    expect(git("commit", "-qm", "init")).toBe(0)

    const result = importBacklog(root)
    expect(result.added).toBe(1)
    expect(result.movedSources).toEqual(result.sources)
    const commit = commitBacklogImport(root, result.movedSources)
    expect(commit).toEqual({ committed: true })

    // The trunk is clean again: nothing for `finish` to choke on.
    const status = Bun.spawnSync(["git", "status", "--porcelain", "--untracked-files=all"], { cwd: root })
    expect(new TextDecoder().decode(status.stdout).trim()).toBe("")
    // Re-running the commit is a no-op.
    expect(commitBacklogImport(root, result.movedSources)).toEqual({ committed: false })

    // A human's new uncommitted idea must never be swept into a harness commit.
    writeIdea(root, "human-private.md", "# private\n")
    expect(commitBacklogImport(root, [])).toEqual({ committed: false })
    expect(readFileSync(path.join(root, "docs", "backlog", "human-private.md"), "utf-8")).toBe("# private\n")
  })

  it("is a silent no-op outside git", () => {
    const root = tmpProject()
    expect(commitBacklogImport(root)).toEqual({ committed: false })
  })

  it("fails with a readable message when there is no roadmap", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-backlog-empty-"))
    roots.push(root)
    const result = importBacklog(root)
    expect(result.ok).toBe(false)
    expect(formatImportResult(result)).toContain("docs/roadmap.json not found")
  })

  it("regenerates docs only when the project ships a generator", () => {
    const root = tmpProject()
    expect(regenerateRoadmapDocs(root)).toEqual({ ok: true, skipped: true })

    mkdirSync(path.join(root, "scripts"), { recursive: true })
    writeFileSync(path.join(root, "scripts", "generate-docs.ts"), 'await Bun.write("generated.txt", "yes")\n')
    const result = regenerateRoadmapDocs(root)
    expect(result).toEqual({ ok: true, skipped: false })
    expect(readFileSync(path.join(root, "generated.txt"), "utf-8")).toBe("yes")
  })
})

describe("import scope", () => {
  it("imports one release folder and moves the files out of the inbox", () => {
    const root = tmpProject()
    const chosen = writeIdea(root, "1.8.6/dev-mode.md", "# Dev mode\n")
    const other = writeIdea(root, "1.9.0/lancedb.md", "# LanceDB\n")
    const loose = writeIdea(root, "root.md", "# Root idea\n")

    const result = importBacklog(root, { kind: "dir", name: "1.8.6" })
    expect(result.ok).toBe(true)
    expect(result.added).toBe(1)
    expect(result.moved).toBe(1)

    // A move, never a copy: the chosen ticket exists only in working/.
    expect(existsSync(chosen)).toBe(false)
    expect(existsSync(path.join(root, "docs/backlog/working/1.8.6/dev-mode.md"))).toBe(true)
    // The emptied release folder is pruned instead of lingering as a false inbox.
    expect(existsSync(path.join(root, "docs", "backlog", "1.8.6"))).toBe(false)
    // Nothing outside the selection was touched.
    expect(existsSync(other)).toBe(true)
    expect(existsSync(loose)).toBe(true)
  })

  it("imports only loose root files when that is the chosen scope", () => {
    const root = tmpProject()
    const loose = writeIdea(root, "root.md", "# Root idea\n")
    const nested = writeIdea(root, "1.8.6/dev-mode.md", "# Dev mode\n")

    const result = importBacklog(root, { kind: "files" })
    expect(result.added).toBe(1)
    expect(result.moved).toBe(1)

    expect(existsSync(loose)).toBe(false)
    expect(existsSync(path.join(root, "docs/backlog/working/root.md"))).toBe(true)
    expect(existsSync(nested)).toBe(true)
  })
})

describe("finished history dedupe", () => {
  it("does not plan a ticket again after it was archived as done", () => {
    const root = tmpProject()
    writeFileSync(
      path.join(root, "docs", "roadmap-finished.json"),
      JSON.stringify({ versions: [], features: [{ id: "old", title: "Old idea", status: "done" }] }, null, 2) + "\n",
    )
    const file = writeIdea(root, "old-idea.md", "# Old idea\n")

    const result = importBacklog(root)
    expect(result.added).toBe(0)
    expect(result.skipped).toBe(1)
    expect(result.moved).toBe(0)
    expect(existsSync(file)).toBe(true)
  })
})

describe("commit only moved files", () => {
  it("never stages a skipped duplicate that the human still owns", () => {
    const root = tmpProject()
    const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: root }).exitCode
    expect(git("init", "-q", "-b", "main", ".")).toBe(0)
    expect(git("config", "user.email", "t@t")).toBe(0)
    expect(git("config", "user.name", "t")).toBe(0)
    expect(git("add", "-A")).toBe(0)
    expect(git("commit", "-qm", "init")).toBe(0)

    // Added after the commit: a human's uncommitted duplicate.
    const dup = writeIdea(root, "dup.md", "# Existing  idea!\n")
    expect(dup).toContain("dup.md")

    const result = importBacklog(root)
    expect(result.added).toBe(0)
    expect(result.skipped).toBe(1)
    expect(result.movedSources).toEqual([])

    // `sources` includes the file that was read; only `movedSources` may be
    // staged, so the skipped human file is never swept into a harness commit.
    expect(commitBacklogImport(root, result.movedSources)).toEqual({ committed: false })
    const status = Bun.spawnSync(["git", "status", "--porcelain", "--untracked-files=all"], { cwd: root })
    expect(new TextDecoder().decode(status.stdout)).toContain("docs/backlog/dup.md")
  })
})

describe("verify derivation at import (ADR-025)", () => {
  const ticket = (extra: string[]) =>
    ["# OPS-03", "", "## 4. Verification", "", "```bash", ...extra, "```"].join("\n")

  it("carries a runnable verification block onto the parsed entry", () => {
    const entry = parseBacklogFile({
      name: "ops-03.md",
      source: "docs/backlog/ops-03.md",
      text: ticket(["bash -n scripts/backup-db.sh", "pnpm run test:contract"]),
    })
    expect(entry?.verify).toEqual([
      { type: "cmd", command: "bash -n scripts/backup-db.sh" },
      { type: "cmd", command: "pnpm run test:contract" },
    ])
  })

  it("leaves verify undefined when the ticket has no runnable proof", () => {
    const entry = parseBacklogFile({
      name: "idea.md",
      source: "docs/backlog/idea.md",
      text: ticket(['echo "done"']),
    })
    expect(entry?.verify).toBeUndefined()
  })

  it("copies the entry verify onto the roadmap feature", () => {
    const entry = parseBacklogFile({
      name: "ops-03.md",
      source: "docs/backlog/ops-03.md",
      text: ticket(["pnpm run test:contract"]),
    })
    expect(entry).toBeDefined()
    const merged = mergeBacklogEntries({ features: [] }, [entry!])
    expect(merged.added[0]?.verify).toEqual([{ type: "cmd", command: "pnpm run test:contract" }])
  })

  it("omits verify on a feature whose ticket has none", () => {
    const entry = parseBacklogFile({
      name: "idea.md",
      source: "docs/backlog/idea.md",
      text: ticket(['echo "x"']),
    })
    const merged = mergeBacklogEntries({ features: [] }, [entry!])
    expect(merged.added[0]?.verify).toBeUndefined()
  })

  it("names the unverifiable imports in the result text", () => {
    const text = formatImportResult({
      ok: true,
      added: 2,
      skipped: 0,
      moved: 2,
      sources: ["docs/backlog/a.md", "docs/backlog/b.md"],
      movedSources: ["docs/backlog/a.md", "docs/backlog/b.md"],
      features: ["A", "B"],
      unverifiable: ["b"],
      releases: [],
      warnings: [],
      message: "ok",
    })
    expect(text).toContain("1 imported without a runnable verify directive: b")
    expect(text).toContain("roadmap backfill-verify")
  })
})

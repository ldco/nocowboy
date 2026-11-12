import { afterEach, describe, expect, it } from "bun:test"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkVersionConsistency, newestVersionTag } from "../../../../scripts/version-check"

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url))
const roots: string[] = []

interface FixtureOptions {
  /** packages/opencode/package.json version */
  version: string
  /** finished release folders; undefined = no directory, [] = empty directory */
  finished?: string[]
  /** tag with a non-empty description in roadmap.json; null = no described tag */
  roadmap?: string | null
  /** newest CHANGELOG section; undefined = no CHANGELOG.md */
  changelog?: string
  /** explicit ordered CHANGELOG sections (oldest→newest), overrides `changelog` */
  changelogSections?: string[]
  /** active-plan features written into roadmap.json */
  features?: Array<Record<string, unknown>>
}

function fixture(options: FixtureOptions): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-version-check-"))
  roots.push(root)
  mkdirSync(join(root, "scripts"), { recursive: true })
  mkdirSync(join(root, "docs"), { recursive: true })
  mkdirSync(join(root, "packages", "opencode"), { recursive: true })
  cpSync(join(REPO_ROOT, "scripts", "version-check.ts"), join(root, "scripts", "version-check.ts"))
  cpSync(join(REPO_ROOT, "scripts", "lib"), join(root, "scripts", "lib"), { recursive: true })

  writeFileSync(
    join(root, "packages", "opencode", "package.json"),
    JSON.stringify({ name: "nocowboy-tui", version: options.version }),
    "utf-8",
  )

  if (options.finished !== undefined) {
    const dir = join(root, "docs", "backlog", "finished")
    mkdirSync(dir, { recursive: true })
    for (const version of options.finished) {
      mkdirSync(join(dir, version), { recursive: true })
    }
  }

  const versions = options.roadmap === null
    ? [{ tag: "v9.9.9" }]
    : [{ tag: `v${options.roadmap}`, description: "fixture release" }]
  writeFileSync(
    join(root, "docs", "roadmap.json"),
    JSON.stringify({ versions, features: options.features ?? [] }),
    "utf-8",
  )

  // Deliberately put an older section first: the generated changelog is
  // oldest→newest, so the gate must select the newest section by semver.
  const changelogSections = options.changelogSections
    ?? (options.changelog === undefined ? undefined : ["0.1.0", options.changelog])
  if (changelogSections !== undefined) {
    const body = changelogSections.map((version) => `## v${version} — section`).join("\n\n")
    writeFileSync(join(root, "docs", "CHANGELOG.md"), `# Changelog\n\n${body}\n`, "utf-8")
  }

  return root
}

function run(root: string) {
  return Bun.spawnSync(["bun", join(root, "scripts", "version-check.ts"), "--check"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  })
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("newestVersionTag", () => {
  it("orders by semver, not lexicographically", () => {
    expect(newestVersionTag(["1.9.0", "1.21.0"])).toBe("1.21.0")
  })

  it("treats a prerelease as older than its release", () => {
    expect(newestVersionTag(["1.0.0-alpha", "1.0.0"])).toBe("1.0.0")
    expect(newestVersionTag(["1.0.0", "1.0.0-rc"])).toBe("1.0.0")
  })

  it("ignores entries that are not versions", () => {
    expect(newestVersionTag(["not-a-version", "1.2.3"])).toBe("1.2.3")
    expect(newestVersionTag(["not-a-version"])).toBeNull()
  })
})

describe("checkVersionConsistency", () => {
  it("passes on the current repository tree", () => {
    const result = checkVersionConsistency(REPO_ROOT)
    expect(result.errors).toEqual([])
    expect(result.mismatches).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.reference).toBe(JSON.parse(
      readFileSync(join(REPO_ROOT, "packages", "opencode", "package.json"), "utf-8"),
    ).version)
  })

  it("passes when all sources agree", () => {
    const root = fixture({ version: "2.3.4", finished: ["1.9.0", "2.3.4"], roadmap: "2.3.4", changelog: "2.3.4" })
    expect(checkVersionConsistency(root)).toMatchObject({ ok: true, reference: "2.3.4", mismatches: [] })
    expect(run(root).exitCode).toBe(0)
  })

  it("fails with a machine-readable FAIL line when the package drifts", () => {
    const root = fixture({ version: "1.20.5", finished: ["1.21.0"], roadmap: "1.21.0", changelog: "1.21.0" })
    const result = checkVersionConsistency(root)
    expect(result.ok).toBe(false)
    expect(result.mismatches.map((m) => `${m.reference} != ${m.actual}`)).toEqual([
      "1.20.5 != 1.21.0",
      "1.20.5 != 1.21.0",
      "1.20.5 != 1.21.0",
    ])

    const spawned = run(root)
    expect(spawned.exitCode).toBe(1)
    const output = spawned.stdout.toString() + spawned.stderr.toString()
    expect(output).toContain("FAIL version 1.20.5 != 1.21.0")
  })

  it("does not fail when the finished folder is empty", () => {
    const root = fixture({ version: "2.0.0", finished: [], roadmap: "2.0.0", changelog: "2.0.0" })
    expect(checkVersionConsistency(root)).toMatchObject({ ok: true, reference: "2.0.0" })
    expect(run(root).exitCode).toBe(0)
  })

  it("does not fail when no finished folder exists", () => {
    const root = fixture({ version: "2.0.0", roadmap: "2.0.0", changelog: "2.0.0" })
    expect(checkVersionConsistency(root)).toMatchObject({ ok: true, reference: "2.0.0" })
  })

  it("picks the newest finished folder by semver", () => {
    const root = fixture({ version: "1.21.0", finished: ["1.9.0", "1.21.0"], roadmap: "1.21.0", changelog: "1.21.0" })
    const result = checkVersionConsistency(root)
    expect(result.sources.find((s) => s.name === "finished")?.version).toBe("1.21.0")
    expect(result.ok).toBe(true)
  })

  it("picks the newest CHANGELOG section even when it is not the first heading", () => {
    const root = fixture({ version: "1.21.0", finished: ["1.21.0"], roadmap: "1.21.0", changelog: "1.21.0" })
    expect(checkVersionConsistency(root).sources.find((s) => s.name === "changelog")?.version).toBe("1.21.0")
  })

  it("skips a trailing roadmap tag with no description", () => {
    const root = fixture({ version: "1.21.0", finished: ["1.21.0"], roadmap: "1.21.0", changelog: "1.21.0" })
    const path = join(root, "docs", "roadmap.json")
    writeFileSync(path, JSON.stringify({
      versions: [
        { tag: "v1.21.0", description: "current" },
        { tag: "v1.22.0" },
      ],
      features: [],
    }), "utf-8")
    expect(checkVersionConsistency(root).sources.find((s) => s.name === "roadmap")?.version).toBe("1.21.0")
  })

  it("passes mid-release: preview artifacts of a newer undescribed release are ignored", () => {
    // Regression for the release gate blocking every commit while 1.23.0 is
    // in progress: the roadmap archives the first finished items into
    // docs/backlog/finished/1.23.0/ and appends a ## v1.23.0 section, but the
    // package is still the last shipped release, 1.22.0.
    const root = fixture({
      version: "1.22.0",
      finished: ["1.22.0", "1.23.0"],
      roadmap: "1.22.0",
      changelogSections: ["1.22.0", "1.23.0"],
    })
    const result = checkVersionConsistency(root)
    expect(result.ok).toBe(true)
    expect(result.mismatches).toEqual([])
    expect(result.sources.find((s) => s.name === "finished")?.version).toBe("1.22.0")
    expect(result.sources.find((s) => s.name === "changelog")?.version).toBe("1.22.0")
    expect(run(root).exitCode).toBe(0)
  })

  it("still fails a drift against the described release when newer previews exist", () => {
    const root = fixture({
      version: "1.21.0",
      finished: ["1.23.0"],
      roadmap: "1.22.0",
      changelogSections: ["1.21.0", "1.22.0", "1.23.0"],
    })
    const result = checkVersionConsistency(root)
    expect(result.ok).toBe(false)
    expect(result.mismatches.map((m) => `${m.reference} != ${m.actual}`)).toContain("1.21.0 != 1.22.0")
    expect(result.sources.find((s) => s.name === "finished")?.version).toBeNull()
    expect(result.sources.find((s) => s.name === "changelog")?.version).toBe("1.22.0")

    const spawned = run(root)
    expect(spawned.exitCode).toBe(1)
    expect(spawned.stdout.toString() + spawned.stderr.toString()).toContain("FAIL version 1.21.0 != 1.22.0")
  })

  it("fails when the changelog has no section at or below the described release", () => {
    const root = fixture({
      version: "1.22.0",
      finished: ["1.22.0"],
      roadmap: "1.22.0",
      changelogSections: ["1.23.0"],
    })
    const result = checkVersionConsistency(root)
    expect(result.ok).toBe(false)
    expect(result.errors.join("\n")).toContain("CHANGELOG.md")
  })

  it("fails when pending work belongs to a released version", () => {
    // 2026-11-12: five imported items stayed `planned` under v1.27.0 after that
    // release was archived, and every gate stayed green. The TUI then showed
    // them as ordinary queued work of the next release.
    const root = fixture({
      version: "1.27.1",
      finished: ["1.27.0", "1.27.1"],
      roadmap: "1.27.1",
      changelog: "1.27.1",
      features: [{ id: "stale", status: "planned", version: "v1.27.0" }],
    })
    const result = checkVersionConsistency(root)
    expect(result.ok).toBe(false)
    expect(result.errors.join("\n")).toContain("active feature stale is planned in released v1.27.0")

    const spawned = run(root)
    expect(spawned.exitCode).toBe(1)
  })

  it("does not flag pending work of the release being assembled", () => {
    // Mid-release: the first finished item of 1.23.0 already archived itself
    // into finished/1.23.0/, while 1.23.0 has not shipped — the described
    // authority is still 1.22.0. The newest finished folder must not become the
    // "released" boundary, or every remaining planned item of the release is
    // flagged and the pre-commit gate blocks the rest of the run.
    const root = fixture({
      version: "1.22.0",
      finished: ["1.22.0", "1.23.0"],
      roadmap: "1.22.0",
      changelogSections: ["1.22.0", "1.23.0"],
      features: [{ id: "mid", status: "planned", version: "v1.23.0" }],
    })
    const result = checkVersionConsistency(root)
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
    expect(run(root).exitCode).toBe(0)
  })

  it("has nothing to enforce before the first release is claimed", () => {
    const root = fixture({
      version: "1.22.0",
      finished: ["1.22.0"],
      roadmap: null,
      changelog: "1.22.0",
      features: [{ id: "first", status: "planned", version: "v1.22.0" }],
    })
    const errors = checkVersionConsistency(root).errors.join("\n")
    expect(errors).not.toContain("released v1.22.0")
  })

  it("accepts pending work in a version newer than every release", () => {
    const root = fixture({
      version: "1.27.1",
      finished: ["1.27.0", "1.27.1"],
      roadmap: "1.27.1",
      changelog: "1.27.1",
      features: [{ id: "next", status: "planned", version: "v1.29.0" }],
    })
    const result = checkVersionConsistency(root)
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
  })

  it("skips terminal statuses and demands a version on pending work", () => {
    const root = fixture({
      version: "1.27.1",
      finished: ["1.27.1"],
      roadmap: "1.27.1",
      changelog: "1.27.1",
      features: [
        { id: "old-done", status: "done", version: "v1.20.0" },
        { id: "dropped", status: "abandoned", version: "v1.20.0" },
        { id: "untagged", status: "planned" },
      ],
    })
    const errors = checkVersionConsistency(root).errors.join("\n")
    expect(errors).not.toContain("old-done")
    expect(errors).not.toContain("dropped")
    expect(errors).toContain("active feature untagged has no release version")
  })

  it("fails when a required source is missing", () => {
    const root = fixture({ version: "1.21.0", finished: ["1.21.0"], roadmap: "1.21.0" })
    const result = checkVersionConsistency(root)
    expect(result.ok).toBe(false)
    expect(result.errors.join("\n")).toContain("CHANGELOG.md")
    expect(run(root).exitCode).toBe(1)
  })
})

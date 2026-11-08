import { afterEach, describe, expect, it } from "bun:test"
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkKnownIssuesVersion, extractClaimedVersion } from "../../../../scripts/lib/version-sync"

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url))

/**
 * The docs must never claim a version the code does not have. This guard runs in
 * `docs:check`; these tests prove BOTH directions: drift fails, a match passes.
 */

const roots: string[] = []

function fixture(claimed: string | null, actual = "9.9.9"): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-version-sync-"))
  roots.push(root)
  mkdirSync(join(root, "docs"), { recursive: true })
  mkdirSync(join(root, "packages", "opencode"), { recursive: true })
  const claimLine = claimed === null ? "Текущая версия не указана.\n" : `Текущая версия: **${claimed}** (\`packages/opencode/package.json\`).\n`
  writeFileSync(join(root, "docs", "known-issues.md"), `# Known Issues\n\n${claimLine}`, "utf-8")
  writeFileSync(join(root, "packages", "opencode", "package.json"), JSON.stringify({ name: "nocowboy-tui", version: actual }), "utf-8")
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("checkKnownIssuesVersion", () => {
  it("passes when the claimed version matches package.json", () => {
    const result = checkKnownIssuesVersion(fixture("9.9.9"))
    expect(result.error).toBeNull()
    expect(result.claimed).toBe("9.9.9")
    expect(result.actual).toBe("9.9.9")
  })

  it("fails when the claimed version drifts from package.json", () => {
    const result = checkKnownIssuesVersion(fixture("1.3.1", "9.9.9"))
    expect(result.error).toContain("claims 1.3.1")
    expect(result.error).toContain("9.9.9")
  })

  it("fails when the doc states no current version at all", () => {
    const result = checkKnownIssuesVersion(fixture(null))
    expect(result.error).toContain("no \"Текущая версия\" line")
  })

  it("fails when known-issues.md is missing", () => {
    const root = mkdtempSync(join(tmpdir(), "nocowboy-version-sync-"))
    roots.push(root)
    expect(checkKnownIssuesVersion(root).error).toContain("missing")
  })
})

describe("extractClaimedVersion", () => {
  it("parses the Russian bold form", () => {
    expect(extractClaimedVersion("Текущая версия: **1.8.8** (`packages/opencode/package.json`).")).toBe("1.8.8")
  })

  it("parses the English form and prerelease suffixes", () => {
    expect(extractClaimedVersion("Current version: 2.0.0-alpha.1")).toBe("2.0.0-alpha.1")
  })

  it("returns null when no current-version line exists", () => {
    expect(extractClaimedVersion("# Known Issues\n\nNothing here.")).toBeNull()
  })
})

describe("repository state", () => {
  it("keeps docs/known-issues.md in sync with packages/opencode/package.json", () => {
    const root = join(import.meta.dir, "../../../..")
    expect(checkKnownIssuesVersion(root).error).toBeNull()
  })
})

/**
 * Regression: a release bump edits `packages/opencode/package.json` but forgot
 * `docs/known-issues.md`. Pre-commit runs `generate-docs.ts` WITHOUT `--check`,
 * and the version gate used to live inside the `--check` branch only — so the
 * drift landed and only `git push` (which runs `--check`) blocked. Spawn the
 * real script in a throwaway tree to prove BOTH modes fail on drift.
 */
describe("generate-docs version gate", () => {
  function scriptFixture(claimed: string, actual: string): string {
    const root = mkdtempSync(join(tmpdir(), "nocowboy-generate-docs-"))
    roots.push(root)
    mkdirSync(join(root, "docs"), { recursive: true })
    mkdirSync(join(root, "packages", "opencode"), { recursive: true })
    cpSync(join(REPO_ROOT, "scripts", "generate-docs.ts"), join(root, "scripts", "generate-docs.ts"))
    cpSync(join(REPO_ROOT, "scripts", "lib"), join(root, "scripts", "lib"), { recursive: true })
    // The generator imports the feature-report writer, which imports the merge
    // proof reader and the shared markdown renderer. Copy exactly that chain:
    // the version gate has to run the real script, not a stub, and the audit
    // engine behind `release-report` is not part of it.
    for (const rel of [
      "packages/opencode/src/nocowboy/roadmap/evidence-report.ts",
      "packages/opencode/src/nocowboy/roadmap/merge-artifact.ts",
      "packages/opencode/src/nocowboy/audit/markdown.ts",
    ]) {
      mkdirSync(dirname(join(root, rel)), { recursive: true })
      cpSync(join(REPO_ROOT, rel), join(root, rel))
    }
    writeFileSync(
      join(root, "docs", "known-issues.md"),
      `# Known Issues\n\nТекущая версия: **${claimed}** (\`packages/opencode/package.json\`).\n`,
      "utf-8",
    )
    writeFileSync(
      join(root, "docs", "roadmap.json"),
      JSON.stringify({ versions: [{ tag: "v9.9.9", description: "fixture" }], features: [] }),
      "utf-8",
    )
    writeFileSync(join(root, "packages", "opencode", "package.json"), JSON.stringify({ name: "nocowboy-tui", version: actual }), "utf-8")
    return root
  }

  function run(root: string, check: boolean) {
    return Bun.spawnSync(["bun", join(root, "scripts", "generate-docs.ts"), ...(check ? ["--check"] : [])], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    })
  }

  it("fails on drift in the plain (pre-commit) mode", () => {
    const result = run(scriptFixture("1.19.1", "1.20.0"), false)
    expect(result.exitCode).toBe(1)
    expect(result.stderr.toString()).toContain("claims 1.19.1")
  })

  it("fails on drift in --check (pre-push) mode", () => {
    const result = run(scriptFixture("1.19.1", "1.20.0"), true)
    expect(result.exitCode).toBe(1)
    expect(result.stderr.toString()).toContain("claims 1.19.1")
  })

  it("passes in both modes when the doc matches", () => {
    const root = scriptFixture("1.20.0", "1.20.0")
    // Plain mode writes ROADMAP.md/CHANGELOG.md; --check then compares them.
    expect(run(root, false).exitCode).toBe(0)
    expect(run(root, true).exitCode).toBe(0)
  })
})

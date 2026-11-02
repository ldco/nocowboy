import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkKnownIssuesVersion, extractClaimedVersion } from "../../../../scripts/lib/version-sync"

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

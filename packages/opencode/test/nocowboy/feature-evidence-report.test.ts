import { afterEach, describe, expect, it } from "bun:test"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  MERGE_ARTIFACT_VERSION,
  writeMergeArtifact,
  type MergeArtifact,
} from "@/nocowboy/roadmap/merge-artifact"
import {
  FEATURE_DOC_MARKER,
  buildFeatureEvidenceReport,
  ensureReportVerify,
  renderFeatureEvidenceReport,
  reportContentVerifyDirective,
  reportRelativePath,
  reportVerifyDirective,
  writeFeatureReports,
} from "@/nocowboy/roadmap/evidence-report"
import { compileVerify } from "@/nocowboy/roadmap/verify"

const roots: string[] = []

function tmpRoot(prefix = "nocowboy-evidence-"): string {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix))
  roots.push(root)
  return root
}

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`)
  }
  return new TextDecoder().decode(result.stdout).trim()
}

function write(root: string, file: string, content: string): void {
  const full = path.join(root, file)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content, "utf-8")
}

/**
 * A repository whose HEAD is a feature commit: it adds `src/service.ts` and
 * `src/auth/login.ts`, changes `package.json` and deletes `src/old.ts`.
 */
function featureRepo(): { root: string; sha: string; tree: string } {
  const root = tmpRoot()
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  write(root, "README.md", "initial\n")
  write(root, "src/old.ts", "export const old = true\n")
  write(root, "package.json", JSON.stringify({ name: "fixture", version: "1.0.0" }) + "\n")
  git(root, "add", "-A")
  git(root, "commit", "-m", "initial")

  write(root, "src/service.ts", "export const answer = 42\n")
  write(root, "src/auth/login.ts", "export function login() {\n  return true\n}\n")
  write(root, "package.json", JSON.stringify({ name: "fixture", version: "1.1.0" }) + "\n")
  rmSync(path.join(root, "src/old.ts"))
  git(root, "add", "-A")
  git(root, "commit", "-m", "feat: item")
  return { root, sha: git(root, "rev-parse", "HEAD"), tree: git(root, "rev-parse", "HEAD^{tree}") }
}

function proof(input: {
  root: string
  feature: string
  sha: string
  tree: string
  ac?: MergeArtifact["review"]["ac"]
  checks?: MergeArtifact["review"]["checks"]
  commands?: MergeArtifact["verify"]["commands"]
}): MergeArtifact {
  return {
    version: MERGE_ARTIFACT_VERSION,
    feature: input.feature,
    review: {
      verdict: "APPROVED",
      reviewer: { agent: "reviewer", model: "vendor-b/reviewer" },
      author: { agent: "worker", model: "vendor-a/worker" },
      reviewed_tree: input.tree,
      ac: input.ac ?? [
        { id: "AC1", status: "pass", evidence: "EVIDENCE-FROM-PROOF: test asserts the report" },
        { id: "AC2", status: "pass", evidence: "the shared renderer produces the bytes" },
      ],
      checks: input.checks ?? [{ id: "security", status: "pass", evidence: "access control unchanged" }],
      at: "2026-01-01T00:00:00.000Z",
    },
    verify: {
      tree: input.tree,
      commands: input.commands ?? [
        { cmd: "bun test test/nocowboy/feature-evidence-report.test.ts", exit: 0, duration_ms: 12 },
        { cmd: "bun run typecheck", exit: 0, duration_ms: 3400 },
      ],
      at: "2026-01-01T00:00:00.000Z",
      source: "finish",
    },
    merge: {
      branch: `task/${input.feature}`,
      merged_sha: input.sha,
      head: input.sha,
      tree: input.tree,
      at: "2026-01-01T00:00:00.000Z",
      checks: [{ name: "tree-matches-branch", ok: true }],
    },
  }
}

function stillMissing(root: string, id: string): void {
  expect(existsSync(path.join(root, reportRelativePath(id)))).toBe(false)
}

function recorded(input: { root: string; feature: string; sha: string; tree: string }): void {
  const written = writeMergeArtifact(input.root, proof(input))
  if (!written.ok) throw new Error(written.error)
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("feature evidence report", () => {
  it("renders every required section from the proof, with no placeholder", () => {
    const { root, sha, tree } = featureRepo()
    recorded({ root, feature: "feat-1", sha, tree })

    const result = buildFeatureEvidenceReport({ root, id: "feat-1", title: "Feature one", date: "2026-01-01" })
    expect(result.ok).toBe(true)
    if (!result.ok) return

    for (const heading of [
      "## Summary",
      "## Changed files",
      "## Verify commands",
      "## Acceptance criteria",
      "## Reviewer verdict",
      "## Risks",
      "## Rollback",
      "## Unchecked zones",
    ]) {
      expect(result.markdown).toContain(heading)
    }
    expect(result.markdown).toContain("EVIDENCE-FROM-PROOF")
    expect(result.markdown).toContain("vendor-b/reviewer")
    expect(result.markdown).toContain("bun test test/nocowboy/feature-evidence-report.test.ts")
    expect(result.markdown).toContain("src/service.ts")
    expect(result.markdown).toContain("src/auth/login.ts")
    // Placeholders of the old generator must never come back.
    expect(result.markdown).not.toContain("not tracked")
    expect(result.markdown).not.toContain("No description available")
    expect(result.markdown).not.toContain("_No files tracked._")
  })

  it("is built from the proof artifact and never from roadmap notes", () => {
    const { root, sha, tree } = featureRepo()
    recorded({ root, feature: "feat-1", sha, tree })
    write(
      root,
      "docs/roadmap.json",
      JSON.stringify(
        {
          versions: [{ tag: "v1.0.0" }],
          features: [{ id: "feat-1", title: "Feature one", status: "done", version: "v1.0.0", notes: "NOTES_MUST_NOT_APPEAR" }],
        },
        null,
        2,
      ) + "\n",
    )

    const result = buildFeatureEvidenceReport({ root, id: "feat-1", date: "2026-01-01" })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.markdown).not.toContain("NOTES_MUST_NOT_APPEAR")
    expect(result.markdown).toContain("EVIDENCE-FROM-PROOF")
    expect(result.data.feature).toBe("feat-1")
  })

  it("is byte-identical for identical inputs and writes the JSON sidecar", () => {
    const { root, sha, tree } = featureRepo()
    recorded({ root, feature: "feat-1", sha, tree })

    const first = buildFeatureEvidenceReport({ root, id: "feat-1", date: "2026-01-01" })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const firstMarkdown = readFileSync(first.path, "utf-8")
    const firstSidecar = readFileSync(first.sidecar, "utf-8")

    const second = buildFeatureEvidenceReport({ root, id: "feat-1", date: "2026-01-01" })
    expect(second.ok).toBe(true)
    if (!second.ok) return

    expect(second.path).toBe(first.path)
    expect(second.sidecar).toBe(first.sidecar)
    expect(readFileSync(second.path, "utf-8")).toBe(firstMarkdown)
    expect(readFileSync(second.sidecar, "utf-8")).toBe(firstSidecar)
    expect(second.sidecar).toBe(path.join(root, "docs/features/feat-1.json"))
    const parsed = JSON.parse(firstSidecar) as { feature: string; commit: string; changed_files: unknown[] }
    expect(parsed.feature).toBe("feat-1")
    expect(parsed.commit).toBe(sha)
    expect(parsed.changed_files.length).toBeGreaterThan(0)
  })

  it("defaults the date to the proven commit's date", () => {
    const { root, sha, tree } = featureRepo()
    recorded({ root, feature: "feat-1", sha, tree })
    const result = buildFeatureEvidenceReport({ root, id: "feat-1" })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.date).toBe(git(root, "log", "-1", "--format=%cs", sha))
  })

  it("fails closed on a missing, malformed or foreign proof", () => {
    const { root, sha, tree } = featureRepo()
    const missing = buildFeatureEvidenceReport({ root, id: "feat-1", date: "2026-01-01" })
    expect(missing.ok).toBe(false)
    expect(existsSync(path.join(root, reportRelativePath("feat-1")))).toBe(false)

    write(root, "docs/attestations/merge-audits/feat-1.json", "{ not json")
    const broken = buildFeatureEvidenceReport({ root, id: "feat-1", date: "2026-01-01" })
    expect(broken.ok).toBe(false)
    expect(existsSync(path.join(root, reportRelativePath("feat-1")))).toBe(false)

    // A proof must never be rendered under another feature's name.
    write(
      root,
      "docs/attestations/merge-audits/feat-1.json",
      JSON.stringify({ version: 2, feature: "someone-else", merge: { merged_sha: sha, tree } }),
    )
    const foreign = buildFeatureEvidenceReport({ root, id: "feat-1", date: "2026-01-01" })
    expect(foreign.ok).toBe(false)
    stillMissing(root, "feat-1")
  })

  it("renders a v1 proof as a clearly marked INCOMPLETE report without inventing sections", () => {
    const { root, sha, tree } = featureRepo()
    write(
      root,
      "docs/attestations/merge-audits/feat-1.json",
      JSON.stringify({
        version: 1,
        feature: "feat-1",
        branch: "task/feat-1",
        merged_sha: sha,
        head: sha,
        tree,
        at: "2026-01-01T00:00:00.000Z",
        source: "finish",
        checks: [{ name: "tree-matches-branch", ok: true, detail: `${tree} matches ${tree}` }],
      }),
    )

    const result = buildFeatureEvidenceReport({ root, id: "feat-1", date: "2026-01-01" })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.status).toBe("incomplete")
    expect(result.data.incomplete_reasons.join(" ")).toContain("version 1")
    for (const heading of [
      "## Proof status",
      "## Summary",
      "## Changed files",
      "## Verify commands",
      "## Acceptance criteria",
      "## Reviewer verdict",
      "## Risks",
      "## Rollback",
      "## Unchecked zones",
    ]) {
      expect(result.markdown).toContain(heading)
    }
    expect(result.markdown).toContain("**INCOMPLETE**")
    expect(result.markdown).toContain("The proof records no reviewer verdict.")
    expect(result.markdown).toContain("The proof records no acceptance criteria.")
    expect(result.markdown).toContain("The proof records no verify commands.")
    // The merge section it does carry is rendered, never dropped.
    expect(result.markdown).toContain("Merge checks recorded by `finish`:")
    expect(result.markdown).toContain("tree-matches-branch")
    // No invented verdict or AC row.
    expect(result.markdown).not.toContain("**APPROVED**")
    expect(result.markdown).not.toContain("| `AC1` |")
    // Changed files still come from the proven commit.
    expect(result.markdown).toContain("src/service.ts")
  })

  it("renders a stale v2 proof as INCOMPLETE and names the failed invariant", () => {
    const { root, sha, tree } = featureRepo()
    const stale = proof({ root, feature: "feat-1", sha, tree })
    stale.verify.tree = "0".repeat(40)
    write(root, "docs/attestations/merge-audits/feat-1.json", JSON.stringify(stale, null, 2) + "\n")

    const result = buildFeatureEvidenceReport({ root, id: "feat-1", date: "2026-01-01" })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.status).toBe("incomplete")
    expect(result.markdown).toContain("stale proof")
    // The reviewer's recorded evidence is shown, under the INCOMPLETE banner.
    expect(result.markdown).toContain("EVIDENCE-FROM-PROOF")
    expect(result.markdown).toContain("**INCOMPLETE**")
  })

  it("names n/a criteria, n/a checks and missing required checks as risks and unchecked zones", () => {
    const { root, sha, tree } = featureRepo()
    const written = writeMergeArtifact(
      root,
      proof({
        root,
        feature: "feat-1",
        sha,
        tree,
        ac: [
          { id: "AC1", status: "pass", evidence: "covered" },
          { id: "AC2", status: "n/a", evidence: "not exercised by this change" },
        ],
        checks: [{ id: "security", status: "n/a", evidence: "reviewed, no secret added" }],
      }),
    )
    expect(written.ok).toBe(true)

    const result = buildFeatureEvidenceReport({ root, id: "feat-1", date: "2026-01-01" })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // package.json changed, so deps + architect_signoff were required; the
    // review recorded neither, and that gap must be stated, not hidden.
    expect(result.data.required_checks.map((check) => check.id)).toContain("architect_signoff")
    expect(result.markdown).toContain("`architect_signoff`")
    expect(result.markdown).toContain("Acceptance criterion `AC2` is marked n/a")
    expect(result.markdown).toContain("Domain `security`: reviewed, no secret added")
  })

  it("registers the report as a file verify directive that completion-audit can run", () => {
    expect(reportVerifyDirective("feat-1")).toEqual({ type: "file", path: "docs/features/feat-1.md" })
    expect(reportContentVerifyDirective("feat-1")).toEqual({
      type: "grep",
      path: "docs/features/feat-1.md",
      pattern: FEATURE_DOC_MARKER,
    })
    const feature: { id: string; verify: unknown[] } = { id: "feat-1", verify: [] }
    expect(ensureReportVerify(feature)).toBe(true)
    expect(feature.verify).toEqual([
      { type: "file", path: "docs/features/feat-1.md" },
      { type: "grep", path: "docs/features/feat-1.md", pattern: FEATURE_DOC_MARKER },
    ])
    expect(ensureReportVerify(feature)).toBe(false)
    expect(feature.verify).toHaveLength(2)

    const compiled = compileVerify(feature)
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return
    expect(compiled.commands.map((command) => command.cmd)).toEqual([
      "test -f 'docs/features/feat-1.md'",
      `grep -q -e 'Generated from docs/roadmap.json' 'docs/features/feat-1.md'`,
    ])
  })

  it("uses the shared markdown renderer instead of a second markdown renderer", () => {
    const source = readFileSync(
      path.join(import.meta.dir, "../../src/nocowboy/roadmap/evidence-report.ts"),
      "utf-8",
    )
    // The renderer lives in the dependency-free `audit/markdown` module (the
    // audit report re-exports it), so the docs generator can import the feature
    // report without pulling the whole audit engine in.
    expect(source).toContain('from "../audit/markdown"')
    expect(source).not.toContain("function renderMarkdownTable")
    expect(source).not.toContain("function renderMarkdownDocument")
    const { root, sha, tree } = featureRepo()
    recorded({ root, feature: "feat-1", sha, tree })
    const result = buildFeatureEvidenceReport({ root, id: "feat-1", write: false, date: "2026-01-01" })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.markdown).toBe(renderFeatureEvidenceReport(result.data))
    expect(result.markdown.endsWith("\n")).toBe(true)
    expect(result.markdown).toContain("> Generated from docs/roadmap.json and the merge proof.")
  })
})

describe("completion-audit report wiring", () => {
  it("fails the roadmap audit when the report is missing and passes once it exists", () => {
    const root = tmpRoot("nocowboy-audit-report-")
    const repoRoot = path.join(import.meta.dir, "../../../..")
    mkdirSync(path.join(root, "scripts", "lib"), { recursive: true })
    copyFileSync(path.join(repoRoot, "scripts/verify-roadmap.ts"), path.join(root, "scripts/verify-roadmap.ts"))
    copyFileSync(path.join(repoRoot, "scripts/lib/roadmap-types.ts"), path.join(root, "scripts/lib/roadmap-types.ts"))

    write(root, "docs/roadmap.json", JSON.stringify({ versions: [{ tag: "v1.0.0" }], features: [] }) + "\n")
    write(
      root,
      "docs/roadmap-finished.json",
      JSON.stringify({
        versions: [{ tag: "v1.0.0" }],
        features: [
          {
            id: "finish-report",
            title: "Finish report",
            status: "done",
            version: "v1.0.0",
            verify: [
              { type: "file", path: "docs/features/finish-report.md" },
              { type: "grep", path: "docs/features/finish-report.md", pattern: "Generated from docs/roadmap.json" },
            ],
          },
        ],
      }) + "\n",
    )

    const verify = () =>
      Bun.spawnSync(["bun", "scripts/verify-roadmap.ts", "--all"], {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
      })

    const missing = verify()
    expect(missing.exitCode).toBe(1)
    expect(missing.stderr.toString() + missing.stdout.toString()).toContain("FAIL finish-report")

    // Existence alone is not enough: an empty page carries no report.
    write(root, "docs/features/finish-report.md", "")
    const empty = verify()
    expect(empty.exitCode).toBe(1)
    expect(empty.stderr.toString() + empty.stdout.toString()).toContain("FAIL finish-report")

    write(
      root,
      "docs/features/finish-report.md",
      `# finish-report\n\n> Generated from docs/roadmap.json and the merge proof.\n\n${"evidence\n".repeat(20)}`,
    )
    const after = verify()
    expect(after.exitCode).toBe(0)
    expect(after.stdout.toString()).toContain("1 completed feature(s) verified")
  })
})

describe("writeFeatureReports", () => {
  it("writes the marked INCOMPLETE page only when incomplete reports are requested", () => {
    const { root, sha, tree } = featureRepo()
    write(
      root,
      "docs/attestations/merge-audits/feat-1.json",
      JSON.stringify({
        version: 1,
        feature: "feat-1",
        branch: "task/feat-1",
        merged_sha: sha,
        head: sha,
        tree,
        at: "2026-01-01T00:00:00.000Z",
        source: "finish",
        checks: [{ name: "tree-matches-branch", ok: true }],
      }),
    )

    const automatic = writeFeatureReports(root, [{ id: "feat-1" }], { date: "2026-01-01" })
    expect(automatic.written).toEqual([])
    expect(automatic.incomplete.map((entry) => entry.id)).toEqual(["feat-1"])
    stillMissing(root, "feat-1")

    const explicit = writeFeatureReports(root, [{ id: "feat-1", verify: [] }], {
      date: "2026-01-01",
      includeIncomplete: true,
      updateVerify: true,
    })
    expect(explicit.written).toEqual(["docs/features/feat-1.md"])
    expect(explicit.writtenIncomplete).toEqual(["docs/features/feat-1.md"])
    expect(explicit.verifyAdded).toEqual(["feat-1"])
    expect(readFileSync(path.join(root, "docs/features/feat-1.md"), "utf-8")).toContain("**INCOMPLETE**")
  })

  it("does not overwrite a hand-written page even when a proof exists", () => {
    const { root, sha, tree } = featureRepo()
    recorded({ root, feature: "feat-1", sha, tree })
    write(root, "docs/features/feat-1.md", `# Hand written\n\n${"prose ".repeat(40)}\n`)

    const summary = writeFeatureReports(root, [{ id: "feat-1", title: "Feature one" }], { date: "2026-01-01" })
    expect(summary.written).toEqual([])
    expect(summary.blocked.map((entry) => entry.id)).toEqual(["feat-1"])
    expect(readFileSync(path.join(root, "docs/features/feat-1.md"), "utf-8")).toContain("# Hand written")
  })

  it("preserves a hand-written page that quotes the marker and overwrites a generated page", () => {
    const { root, sha, tree } = featureRepo()
    recorded({ root, feature: "feat-1", sha, tree })
    const quoted = [
      "# Hand-written ticket",
      "",
      "The generator writes `Generated from docs/roadmap.json` into its note.",
      "",
      "```markdown",
      "> Generated from docs/roadmap.json and the merge proof. Do not edit manually.",
      "```",
      "",
      "Human prose stays here.",
      "",
    ].join("\n")
    write(root, "docs/features/feat-1.md", quoted)

    const preserved = writeFeatureReports(root, [{ id: "feat-1" }], { date: "2026-01-01" })
    expect(preserved.written).toEqual([])
    expect(preserved.blocked.map((entry) => entry.id)).toEqual(["feat-1"])
    expect(readFileSync(path.join(root, "docs/features/feat-1.md"), "utf-8")).toBe(quoted)

    // A page the generator owns is replaced with fresh evidence.
    const first = buildFeatureEvidenceReport({ root, id: "feat-1", title: "Old title", date: "2026-01-01" })
    expect(first.ok).toBe(true)
    expect(readFileSync(path.join(root, "docs/features/feat-1.md"), "utf-8")).toContain("Old title")

    const replaced = writeFeatureReports(root, [{ id: "feat-1", title: "New title" }], { date: "2026-01-01" })
    expect(replaced.written).toEqual(["docs/features/feat-1.md"])
    const refreshed = readFileSync(path.join(root, "docs/features/feat-1.md"), "utf-8")
    expect(refreshed).toContain("New title")
    expect(refreshed).not.toBe(quoted)
  })

  it("replaces a generated page with the proof report", () => {
    const { root, sha, tree } = featureRepo()
    recorded({ root, feature: "feat-1", sha, tree })
    write(
      root,
      "docs/features/feat-1.md",
      "# feat-1 — old placeholder\n\n> Generated from docs/roadmap.json — part of NoCowboy verification system.\n\nold body\n",
    )

    const summary = writeFeatureReports(root, [{ id: "feat-1", title: "Feature one" }], { date: "2026-01-01" })
    expect(summary.written).toEqual(["docs/features/feat-1.md"])
    expect(readFileSync(path.join(root, "docs/features/feat-1.md"), "utf-8")).toContain("## Reviewer verdict")
  })
})

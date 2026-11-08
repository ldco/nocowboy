import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { MERGE_ARTIFACT_VERSION, writeMergeArtifact } from "@/nocowboy/roadmap/merge-artifact"
import { generateFeatureDocs, renderLegacyFeatureDoc } from "../../../../scripts/generate-feature-docs"

const roots: string[] = []

function tmpRoot(prefix = "nocowboy-feature-docs-"): string {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix))
  roots.push(root)
  return root
}

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed`)
  return new TextDecoder().decode(result.stdout).trim()
}

function write(root: string, file: string, content: string): void {
  const full = path.join(root, file)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content, "utf-8")
}

/** A done feature in the roadmap plus (optionally) a complete proof for it. */
function fixture(options: { withProof: boolean | "v1"; notes?: string; verify?: unknown[] }): {
  root: string
  sha: string
  tree: string
} {
  const root = tmpRoot()
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  write(root, "README.md", "initial\n")
  git(root, "add", "-A")
  git(root, "commit", "-m", "initial")

  write(root, "src/feature.ts", "export const feature = true\n")
  git(root, "add", "-A")
  git(root, "commit", "-m", "feat: documented item")
  const sha = git(root, "rev-parse", "HEAD")
  const tree = git(root, "rev-parse", "HEAD^{tree}")

  write(
    root,
    "docs/roadmap.json",
    JSON.stringify(
      {
        versions: [{ tag: "v1.0.0" }],
        features: [
          {
            id: "documented",
            title: "Documented feature",
            status: "done",
            version: "v1.0.0",
            source: "docs/backlog/finished/1.0.0/documented.md",
            notes: options.notes ?? "Roadmap prose that must not drive a proof report.",
            verify: options.verify ?? [],
          },
        ],
      },
      null,
      2,
    ) + "\n",
  )

  if (options.withProof === "v1") {
    write(
      root,
      "docs/attestations/merge-audits/documented.json",
      JSON.stringify({
        version: 1,
        feature: "documented",
        branch: "task/documented",
        merged_sha: sha,
        head: sha,
        tree,
        at: "2026-01-01T00:00:00.000Z",
        source: "finish",
        checks: [{ name: "tree-matches-branch", ok: true }],
      }),
    )
  } else if (options.withProof) {
    const written = writeMergeArtifact(root, {
      version: MERGE_ARTIFACT_VERSION,
      feature: "documented",
      review: {
        verdict: "APPROVED",
        reviewer: { agent: "reviewer", model: "vendor-b/reviewer" },
        author: { agent: "worker", model: "vendor-a/worker" },
        reviewed_tree: tree,
        ac: [{ id: "AC1", status: "pass", evidence: "PROOF-EVIDENCE: the test asserts the report" }],
        checks: [],
        at: "2026-01-01T00:00:00.000Z",
      },
      verify: {
        tree,
        commands: [{ cmd: "bun test test/nocowboy/docs-gen.test.ts", exit: 0, duration_ms: 9 }],
        at: "2026-01-01T00:00:00.000Z",
        source: "finish",
      },
      merge: {
        branch: "task/documented",
        merged_sha: sha,
        head: sha,
        tree,
        at: "2026-01-01T00:00:00.000Z",
        checks: [{ name: "tree-matches-branch", ok: true }],
      },
    })
    if (!written.ok) throw new Error(written.error)
  }
  return { root, sha, tree }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("generate-feature-docs", () => {
  it("builds the page from the proof and registers it as verify:file", () => {
    const { root } = fixture({ withProof: true })
    const result = generateFeatureDocs({ root, date: "2026-01-01" })

    expect(result.reports).toEqual(["docs/features/documented.md"])
    expect(result.legacy).toEqual([])
    expect(result.verifyAdded).toEqual(["documented"])

    const markdown = readFileSync(path.join(root, "docs/features/documented.md"), "utf-8")
    expect(markdown).toContain("## Reviewer verdict")
    expect(markdown).toContain("PROOF-EVIDENCE")
    expect(markdown).not.toContain("Roadmap prose that must not drive a proof report.")
    expect(readFileSync(path.join(root, "docs/features/documented.json"), "utf-8")).toContain('"feature": "documented"')

    const roadmap = JSON.parse(readFileSync(path.join(root, "docs/roadmap.json"), "utf-8")) as {
      features: Array<{ verify: Array<{ type: string; path: string }> }>
    }
    expect(roadmap.features[0]?.verify).toContainEqual({ type: "file", path: "docs/features/documented.md" })
  })

  it("writes a marked INCOMPLETE page for a v1 proof instead of the placeholder", () => {
    const { root } = fixture({ withProof: "v1" })
    const result = generateFeatureDocs({ root, date: "2026-01-01" })

    expect(result.reports).toEqual(["docs/features/documented.md"])
    expect(result.incomplete).toEqual(["docs/features/documented.md"])
    expect(result.legacy).toEqual([])
    expect(result.verifyAdded).toEqual(["documented"])

    const markdown = readFileSync(path.join(root, "docs/features/documented.md"), "utf-8")
    expect(markdown).toContain("## Proof status")
    expect(markdown).toContain("**INCOMPLETE**")
    expect(markdown).toContain("version 1")
    expect(markdown).not.toContain("not tracked")
  })

  it("falls back to the roadmap page without the old placeholder when no proof exists", () => {
    const { root } = fixture({ withProof: false, notes: "A human-readable description." })
    const result = generateFeatureDocs({ root, date: "2026-01-01" })

    expect(result.reports).toEqual([])
    expect(result.legacy).toEqual(["docs/features/documented.md"])
    expect(result.unsupported.map((entry) => entry.id)).toEqual(["documented"])
    expect(result.verifyAdded).toEqual(["documented"])

    const markdown = readFileSync(path.join(root, "docs/features/documented.md"), "utf-8")
    expect(markdown).toContain("A human-readable description.")
    expect(markdown).toContain("no complete merge proof is recorded")
    expect(markdown).not.toContain("not tracked")
    expect(markdown).not.toContain("_No files tracked._")
  })

  it("keeps a hand-written page and still reports the missing proof", () => {
    const { root } = fixture({ withProof: false })
    write(root, "docs/features/documented.md", `# Human ticket\n\n${"prose ".repeat(40)}\n`)
    const result = generateFeatureDocs({ root, date: "2026-01-01", updateRoadmap: false })
    expect(result.skipped).toEqual(["docs/features/documented.md"])
    expect(readFileSync(path.join(root, "docs/features/documented.md"), "utf-8")).toContain("# Human ticket")
  })

  it("preserves a hand-written page that quotes the marker", () => {
    const { root } = fixture({ withProof: true })
    const quoted = [
      "# Human ticket",
      "",
      "The marker `Generated from docs/roadmap.json` is quoted in prose here.",
      "",
      "```markdown",
      "> Generated from docs/roadmap.json and the merge proof. Do not edit manually.",
      "```",
      "",
      "Human prose stays here.",
      "",
    ].join("\n")
    write(root, "docs/features/documented.md", quoted)

    const result = generateFeatureDocs({ root, date: "2026-01-01" })
    expect(result.skipped).toEqual(["docs/features/documented.md"])
    expect(readFileSync(path.join(root, "docs/features/documented.md"), "utf-8")).toBe(quoted)
  })

  it("is idempotent: a second run produces the same bytes", () => {
    const { root } = fixture({ withProof: true })
    generateFeatureDocs({ root, date: "2026-01-01" })
    const first = readFileSync(path.join(root, "docs/features/documented.md"), "utf-8")
    generateFeatureDocs({ root, date: "2026-01-01" })
    expect(readFileSync(path.join(root, "docs/features/documented.md"), "utf-8")).toBe(first)
  })

  it("refuses an invalid --date instead of silently falling back", () => {
    const { root } = fixture({ withProof: true })
    expect(() => generateFeatureDocs({ root, date: "08.11.2026" })).toThrow(/YYYY-MM-DD/)
  })

  it("renders every legacy verify directive without claiming a proof", () => {
    const doc = renderLegacyFeatureDoc({
      id: "x",
      title: "X",
      notes: "body",
      verify: [
        { type: "file", path: "src/x.ts" },
        { type: "grep", path: "src/x.ts", pattern: "export" },
        { type: "test", path: "test/x.test.ts" },
        { type: "cmd", command: "bun run typecheck" },
      ],
    })
    expect(doc).toContain("file `src/x.ts`")
    expect(doc).toContain("grep `src/x.ts` for `export`")
    expect(doc).toContain("test `test/x.test.ts`")
    expect(doc).toContain("cmd `bun run typecheck`")
    expect(doc).toContain("Merge proof: none recorded")
    expect(doc).not.toContain("not tracked")
  })
})

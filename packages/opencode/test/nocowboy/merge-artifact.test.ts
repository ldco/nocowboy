import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  MERGE_ARTIFACT_VERSION,
  mergeArtifactPath,
  readMergeArtifact,
  readReviewSection,
  verifyMergeArtifact,
  readVerifySection,
  requiredDomainChecks,
  validateArtifactProof,
  validateDomainChecks,
  validateReviewForApproval,
  writeMergeArtifact,
  writeReviewSection,
  writeVerifySection,
  type DomainCheck,
  type MergeArtifact,
  type ReviewSection,
  type VerifySection,
} from "@/nocowboy/roadmap/merge-artifact"

const roots: string[] = []

function tmpRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-merge-proof-"))
  roots.push(root)
  return root
}

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`)
  return new TextDecoder().decode(result.stdout).trim()
}

function repo(): { root: string; head: string; tree: string } {
  const root = tmpRoot()
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  writeFileSync(path.join(root, "README.md"), "initial\n")
  git(root, "add", "-A")
  git(root, "commit", "-m", "initial")
  return { root, head: git(root, "rev-parse", "HEAD"), tree: git(root, "rev-parse", "HEAD^{tree}") }
}

function approved(tree: string, overrides: Partial<ReviewSection> = {}): ReviewSection {
  return {
    verdict: "APPROVED",
    reviewer: { agent: "reviewer", model: "vendor-b/model" },
    author: { agent: "worker", model: "vendor-a/model" },
    reviewed_tree: tree,
    ac: [{ id: "AC1", status: "pass", evidence: "tests pass" }],
    checks: [],
    at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  }
}

function verify(tree: string): VerifySection {
  return { tree, commands: [{ cmd: "true", exit: 0, duration_ms: 1 }], at: "2026-01-01T00:00:00.000Z", source: "finish" }
}

function artifact(input: { head: string; tree: string; review?: ReviewSection; verifyTree?: string }): MergeArtifact {
  return {
    version: MERGE_ARTIFACT_VERSION,
    feature: "item-1",
    review: input.review ?? approved(input.tree),
    verify: verify(input.verifyTree ?? input.tree),
    merge: {
      branch: "task/item-1",
      merged_sha: input.head,
      head: input.head,
      tree: input.tree,
      at: "2026-01-01T00:00:00.000Z",
      checks: [{ name: "tree-matches-branch", ok: true }],
    },
  }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("review approval", () => {
  it("accepts an APPROVED cross-model review with covered AC", () => {
    expect(validateReviewForApproval(approved("abc123")).ok).toBe(true)
  })

  it("refuses a REJECTED verdict", () => {
    const result = validateReviewForApproval(approved("abc123", { verdict: "REJECTED" }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("REJECTED")
  })

  it("refuses self-review across structurally identical models", () => {
    const result = validateReviewForApproval(
      approved("abc123", { reviewer: { agent: "reviewer", model: "same/model" }, author: { agent: "worker", model: "same/model" } }),
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("self-review")
  })

  it("refuses a review written by a non-reviewer agent", () => {
    const result = validateReviewForApproval(approved("abc123", { reviewer: { agent: "worker", model: "vendor-b/model" } }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("reviewer agent")
  })

  it("refuses an empty or failing AC list", () => {
    const empty = validateReviewForApproval(approved("abc123", { ac: [] }))
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.error).toContain("no acceptance criteria")
    const failing = validateReviewForApproval(approved("abc123", { ac: [{ id: "AC1", status: "fail", evidence: "boom" }] }))
    expect(failing.ok).toBe(false)
    if (!failing.ok) expect(failing.error).toContain("failed")
  })

  it("refuses an acceptance criterion with blank evidence", () => {
    const result = validateReviewForApproval(
      approved("abc123", { ac: [{ id: "AC1", status: "pass", evidence: "   " }] }),
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("malformed")
  })

  it("refuses an APPROVED verdict whose criteria are all n/a", () => {
    const result = validateReviewForApproval(
      approved("abc123", { ac: [{ id: "AC1", status: "n/a", evidence: "out of scope" }] }),
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("no acceptance criterion is marked pass")
  })
})

describe("domain checklist", () => {
  it("requires only the domains the changed paths touch", () => {
    expect(requiredDomainChecks(["packages/app/src/Button.svelte"]).map((item) => item.id)).toEqual(["ui"])
    expect(requiredDomainChecks(["docs/readme.md"])).toEqual([])
    expect(requiredDomainChecks(["packages/opencode/src/auth/token.ts"]).map((item) => item.id)).toEqual(["security"])
  })

  it("adds architect_signoff for a new dependency, schema or public API", () => {
    expect(requiredDomainChecks(["package.json"]).map((item) => item.id)).toEqual(["deps", "architect_signoff"])
    expect(requiredDomainChecks(["db/migrations/001.sql"]).map((item) => item.id)).toEqual(["data", "architect_signoff"])
    expect(requiredDomainChecks(["packages/sdk/index.ts"]).map((item) => item.id)).toEqual(["architect_signoff"])
  })

  it("refuses a missing domain check and an empty architect sign-off", () => {
    const required = requiredDomainChecks(["package.json"])
    const missing = validateDomainChecks([], required)
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error).toContain('"deps"')

    const empty: DomainCheck[] = [
      { id: "deps", status: "pass", evidence: "reviewed" },
      { id: "architect_signoff", status: "pass", evidence: "looks fine" },
    ]
    const refused = validateDomainChecks(empty, required)
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.error).toContain("alternatives")

    const ok: DomainCheck[] = [
      { id: "deps", status: "pass", evidence: "reviewed" },
      {
        id: "architect_signoff",
        status: "pass",
        evidence: "alternatives: reuse the existing parser; rollback: revert the lockfile change",
      },
    ]
    expect(validateDomainChecks(ok, required).ok).toBe(true)
  })
})

describe("proof chain", () => {
  it("accepts a complete artifact where review, verify and merge agree", () => {
    const { head, tree } = repo()
    expect(validateArtifactProof(artifact({ head, tree })).ok).toBe(true)
  })

  it("refuses a proof whose verify tree differs from the reviewed tree", () => {
    const { head, tree } = repo()
    const result = validateArtifactProof(artifact({ head, tree, verifyTree: "0".repeat(40) }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("stale proof")
  })

  it("refuses an empty verify result", () => {
    const { head, tree } = repo()
    const proof = artifact({ head, tree })
    proof.verify.commands = []
    expect(validateArtifactProof(proof).ok).toBe(false)
  })

  it("refuses a red verify command", () => {
    const { head, tree } = repo()
    const proof = artifact({ head, tree })
    proof.verify.commands = [{ cmd: "false", exit: 1, duration_ms: 1 }]
    expect(validateArtifactProof(proof).ok).toBe(false)
  })

  it("accepts a version-1 artifact as history only, never as a transition", () => {
    const { root, head, tree } = repo()
    const file = mergeArtifactPath(root, "item-1")
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        feature: "item-1",
        branch: "task/item-1",
        merged_sha: head,
        head,
        tree,
        at: "2026-01-01T00:00:00.000Z",
        source: "finish",
        checks: [{ name: "tree-matches-branch", ok: true }],
      }) + "\n",
    )
    // Readable so completion-audit can keep accepting historical merges...
    expect(readMergeArtifact(root, "item-1").ok).toBe(true)
    const history = verifyMergeArtifact(root, "item-1", { mode: "history", mergedSha: head })
    expect(history.ok).toBe(true)
    if (history.ok) expect(history.legacy).toBe(true)
    // ...but it can never authorize a new `merged` transition.
    const transition = verifyMergeArtifact(root, "item-1", { mode: "transition", mergedSha: head })
    expect(transition.ok).toBe(false)
    if (!transition.ok) expect(transition.error).toContain("version 1")
  })
})

describe("staging", () => {
  it("records the review and verify sections for the same tree", () => {
    const { root, tree } = repo()
    expect(writeReviewSection(root, "item-1", approved(tree)).ok).toBe(true)
    expect(writeVerifySection(root, "item-1", verify(tree)).ok).toBe(true)
    expect(readReviewSection(root, "item-1").ok).toBe(true)
    const staged = readVerifySection(root, "item-1")
    expect(staged.ok).toBe(true)
    if (staged.ok) expect(staged.section.tree).toBe(tree)
  })

  it("refuses verify for a tree the review did not cover", () => {
    const { root, tree } = repo()
    expect(writeReviewSection(root, "item-1", approved(tree)).ok).toBe(true)
    const written = writeVerifySection(root, "item-1", verify("0".repeat(40)))
    expect(written.ok).toBe(false)
    if (!written.ok) expect(written.error).toContain("review covered tree")
  })

  it("drops a verify result when a new review covers a different tree", () => {
    const { root, tree } = repo()
    expect(writeReviewSection(root, "item-1", approved(tree)).ok).toBe(true)
    expect(writeVerifySection(root, "item-1", verify(tree)).ok).toBe(true)
    const next = "1".repeat(40)
    expect(writeReviewSection(root, "item-1", approved(next)).ok).toBe(true)
    expect(readVerifySection(root, "item-1").ok).toBe(false)
  })

  it("refuses a self-review at write time", () => {
    const { root, tree } = repo()
    const written = writeReviewSection(
      root,
      "item-1",
      approved(tree, { reviewer: { agent: "reviewer", model: "same/model" }, author: { agent: "worker", model: "same/model" } }),
    )
    expect(written.ok).toBe(false)
    if (!written.ok) expect(written.error).toContain("self-review")
  })

  it("refuses a review written by a non-reviewer agent", () => {
    const { root, tree } = repo()
    const written = writeReviewSection(root, "item-1", approved(tree, { reviewer: { agent: "worker", model: "vendor-b/model" } }))
    expect(written.ok).toBe(false)
    if (!written.ok) expect(written.error).toContain("only the reviewer agent")
  })
})

describe("writeMergeArtifact", () => {
  it("refuses an incomplete proof", () => {
    const { root, head, tree } = repo()
    const proof = artifact({ head, tree }) as unknown as Record<string, unknown>
    delete proof.review
    const written = writeMergeArtifact(root, proof as unknown as MergeArtifact)
    expect(written.ok).toBe(false)
  })

  it("writes a complete proof to the single documented path", () => {
    const { root, head, tree } = repo()
    const written = writeMergeArtifact(root, artifact({ head, tree }))
    expect(written.ok).toBe(true)
    const parsed = JSON.parse(readFileSync(mergeArtifactPath(root, "item-1"), "utf-8"))
    expect(parsed.version).toBe(2)
    expect(parsed.review.verdict).toBe("APPROVED")
    expect(parsed.verify.commands[0].exit).toBe(0)
    expect(parsed.merge.tree).toBe(tree)
  })
})

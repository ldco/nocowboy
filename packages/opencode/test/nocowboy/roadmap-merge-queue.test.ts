import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  bisectFailingPrefix,
  formatQueueFailure,
  runMergeQueue,
  stackCommandsFor,
  stackVerifyCommands,
  type PrefixVerdict,
} from "@/nocowboy/roadmap/merge-queue"
import { classifyFailure, parseFailureBlocks } from "@/nocowboy/roadmap/remediation"
import { finish, finishQueue, start, worktreePath } from "@/nocowboy/roadmap/task-worktree"
import { readFeatureStatus } from "@/nocowboy/roadmap/archive"
import {
  mergeArtifactPath,
  readReviewSection,
  writeReviewSection,
  worktreeTree,
} from "@/nocowboy/roadmap/merge-artifact"

const roots: string[] = []

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`)
  }
  return new TextDecoder().decode(result.stdout).trim()
}

function tmpRepo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-merge-queue-"))
  roots.push(root)
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  writeFileSync(path.join(root, "README.md"), "initial\n")
  mkdirSync(path.join(root, "docs"), { recursive: true })
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify({
      features: [
        { id: "a", title: "A", status: "in_review", verify: ["test -f a.txt"] },
        { id: "b", title: "B", status: "in_review", verify: ["test -f b.txt"] },
        { id: "c", title: "C", status: "in_review", verify: ["test -f c.txt"] },
        { id: "solo", title: "Solo", status: "in_review", verify: ["test -f solo.txt"] },
      ],
    }),
  )
  writeFileSync(path.join(root, "docs", "ROADMAP.md"), "# Roadmap\n")
  writeFileSync(path.join(root, ".gitignore"), ".nocowboy/\n")
  git(root, "add", "-A")
  git(root, "commit", "-m", "initial")
  return root
}

async function startReviewed(root: string, id: string): Promise<string> {
  const started = await start({ root, id })
  expect(started.ok).toBe(true)
  if (!started.ok) throw new Error(started.error)
  return started.info.directory
}

/** Record the reviewer's structured verdict for the worktree's current tree. */
function recordReview(root: string, id: string): void {
  const tree = worktreeTree(worktreePath(root, id))
  if (!tree.ok) throw new Error(tree.error)
  const written = writeReviewSection(root, id, {
    verdict: "APPROVED",
    reviewer: { agent: "reviewer", model: "reviewer-vendor/model-b" },
    author: { agent: "worker", model: "worker-vendor/model-a" },
    reviewed_tree: tree.tree,
    ac: [{ id: "AC1", status: "pass", evidence: "covered by the queue tests" }],
    checks: [],
    at: "2026-01-01T00:00:00.000Z",
  })
  if (!written.ok) throw new Error(written.error)
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("merge queue bisection", () => {
  it("finds the first failing prefix in O(log N) verifier runs", async () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"]
    const bad = ids[5]
    let runs = 0
    const verify = async (prefix: string[]): Promise<PrefixVerdict> => {
      runs++
      return prefix.includes(bad) ? { ok: false, output: "boom" } : { ok: true }
    }

    const found = await bisectFailingPrefix({ ids, verify })

    expect(ids[found.index]).toBe(bad)
    expect(found.runs).toBe(runs)
    expect(found.verdict.output).toBe("boom")
    // One full-stack probe plus ceil(log2 8) = 3 prefix probes.
    expect(runs).toBeLessThanOrEqual(Math.ceil(Math.log2(ids.length)) + 1)
  })

  it("merges N-1 branches and isolates the failing one with its verifier output", async () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"]
    const bad = ids[5]
    let runs = 0
    const verify = async (prefix: string[]): Promise<PrefixVerdict> => {
      runs++
      return prefix.includes(bad) ? { ok: false, output: "regression: broken branch" } : { ok: true }
    }
    const merged: string[] = []

    const result = await runMergeQueue({
      ids,
      verify,
      merge: async (id) => {
        merged.push(id)
        return { ok: true }
      },
    })

    expect(result.ok).toBe(false)
    expect(merged).toEqual(ids.filter((id) => id !== bad))
    expect(result.merged).toEqual(ids.filter((id) => id !== bad))
    expect(result.failed.map((failure) => failure.id)).toEqual([bad])
    expect(result.failed[0]?.output).toContain("regression: broken branch")
    expect(result.failed[0]?.report).toContain(`FAIL ${bad}`)
    expect(result.runs).toBe(runs)
    // Bisection itself costs at most ceil(log2 N) probes; the extra run is the
    // post-isolation re-check of the remaining stack.
    expect(result.bisectionRuns).toBeLessThanOrEqual(Math.ceil(Math.log2(ids.length)))
    expect(runs).toBeLessThanOrEqual(Math.ceil(Math.log2(ids.length)) + 2)
  })

  it("stays O(log N) for every possible failing position", async () => {
    for (const size of [4, 8, 16]) {
      const ids = Array.from({ length: size }, (_, index) => `v${index}`)
      for (const badIndex of ids.keys()) {
        const bad = ids[badIndex]
        let runs = 0
        const verify = async (prefix: string[]): Promise<PrefixVerdict> => {
          runs++
          return prefix.includes(bad) ? { ok: false, output: `boom ${bad}` } : { ok: true }
        }
        const merged: string[] = []
        const result = await runMergeQueue({
          ids,
          verify,
          merge: async (id) => {
            merged.push(id)
            return { ok: true }
          },
        })

        expect(result.failed.map((failure) => failure.id)).toEqual([bad])
        expect(merged).toEqual(ids.filter((_, index) => index !== badIndex))
        expect(result.bisectionRuns).toBeLessThanOrEqual(Math.ceil(Math.log2(size)))
        expect(runs).toBeLessThanOrEqual(Math.ceil(Math.log2(size)) + 2)
      }
    }
  })

  it("never force-merges after a conflict: it stops and returns the conflicted files", async () => {
    const attempted: string[] = []
    const result = await runMergeQueue({
      ids: ["a", "b", "c"],
      verify: async () => ({ ok: true }),
      merge: async (id) => {
        attempted.push(id)
        if (id === "b") return { ok: false, error: "merge failed", conflicts: ["README.md"] }
        return { ok: true }
      },
    })

    expect(result.ok).toBe(false)
    expect(attempted).toEqual(["a", "b"])
    expect(result.merged).toEqual(["a"])
    expect(result.conflicts).toEqual(["README.md"])
    expect(result.error).toContain("merge failed")
  })

  it("stops before merging anything when the stack cannot be rebuilt", async () => {
    const merged: string[] = []
    const result = await runMergeQueue({
      ids: ["a", "b"],
      prepare: async () => ({ ok: false, error: "rebase conflict", conflicts: ["src/a.ts"] }),
      verify: async () => ({ ok: true }),
      merge: async (id) => {
        merged.push(id)
        return { ok: true }
      },
    })

    expect(result.ok).toBe(false)
    expect(merged).toEqual([])
    expect(result.conflicts).toEqual(["src/a.ts"])
    expect(result.runs).toBe(0)
  })

  it("emits a FAIL block remediation can parse and route", () => {
    const block = formatQueueFailure("item-b", "AssertionError: expected 1 to be 2")
    const parsed = parseFailureBlocks(block)
    const directives = parsed.get("item-b")

    expect(directives).toHaveLength(1)
    expect(directives?.[0]?.type).toBe("cmd")
    if (!directives?.[0]) return
    expect(classifyFailure(directives[0])).toBe("test-failure")
  })
})

describe("finishQueue", () => {
  it("merges the green branches in order and leaves the failing one isolated with output", async () => {
    const root = tmpRepo()
    const a = await startReviewed(root, "a")
    const b = await startReviewed(root, "b")
    const c = await startReviewed(root, "c")

    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "bad.txt"), "broken\n")
    writeFileSync(path.join(c, "c.txt"), "c\n")
    recordReview(root, "a")
    recordReview(root, "b")
    recordReview(root, "c")

    const result = await finishQueue({
      root,
      ids: ["a", "b", "c"],
      verify: ["test ! -f bad.txt || (echo 'regression: bad.txt present' && exit 1)"],
    })

    expect(result.ok).toBe(false)
    expect(result.single).toBe(false)
    expect(result.merged).toEqual(["a", "c"])
    expect(result.failed).toHaveLength(1)
    expect(result.failed[0]?.id).toBe("b")
    expect(result.failed[0]?.output).toContain("regression: bad.txt present")
    expect(result.failed[0]?.report).toContain("FAIL b")
    expect(result.bisectionRuns).toBeLessThanOrEqual(Math.ceil(Math.log2(3)))
    expect(result.runs).toBeLessThanOrEqual(Math.ceil(Math.log2(3)) + 2)

    // The green branches really landed; the failing one did not.
    expect(existsSync(path.join(root, "a.txt"))).toBe(true)
    expect(existsSync(path.join(root, "c.txt"))).toBe(true)
    expect(existsSync(path.join(root, "bad.txt"))).toBe(false)

    // The failing branch keeps its worktree and branch for a retry.
    expect(existsSync(b)).toBe(true)
    expect(Bun.spawnSync(["git", "show-ref", "--verify", "--quiet", "refs/heads/task/b"], { cwd: root }).exitCode).toBe(0)
    expect(existsSync(a)).toBe(false)
    expect(existsSync(c)).toBe(false)

    const roadmap = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
    const status = Object.fromEntries(roadmap.features.map((feature: { id: string; status: string }) => [feature.id, feature.status]))
    expect(status.a).toBe("merged")
    expect(status.c).toBe("merged")
    expect(status.b).toBe("in_review")
  })

  it("stops the queue on a conflict and leaves every worktree and branch intact", async () => {
    const root = tmpRepo()
    const a = await startReviewed(root, "a")
    const b = await startReviewed(root, "b")
    writeFileSync(path.join(a, "README.md"), "from a\n")
    writeFileSync(path.join(b, "README.md"), "from b\n")
    recordReview(root, "a")
    recordReview(root, "b")

    // The trunk moves under both branches, so the stack rebase conflicts.
    writeFileSync(path.join(root, "README.md"), "trunk change\n")
    git(root, "add", "README.md")
    git(root, "commit", "-m", "trunk competes")

    const result = await finishQueue({ root, ids: ["a", "b"], verify: ["test 1 -eq 1"] })

    expect(result.ok).toBe(false)
    expect(result.merged).toEqual([])
    expect(result.conflicts).toContain("README.md")
    expect(result.error).toContain("README.md")
    expect(existsSync(a)).toBe(true)
    expect(existsSync(b)).toBe(true)
    expect(Bun.spawnSync(["git", "show-ref", "--verify", "--quiet", "refs/heads/task/a"], { cwd: root }).exitCode).toBe(0)
    expect(Bun.spawnSync(["git", "show-ref", "--verify", "--quiet", "refs/heads/task/b"], { cwd: root }).exitCode).toBe(0)
    // Nothing was force-merged: the trunk still has its own content.
    expect(readFileSync(path.join(root, "README.md"), "utf-8")).toBe("trunk change\n")
  })

  it("merges the whole queue with one verifier run when the stack is green", async () => {
    const root = tmpRepo()
    const a = await startReviewed(root, "a")
    const b = await startReviewed(root, "b")
    const c = await startReviewed(root, "c")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    writeFileSync(path.join(c, "c.txt"), "c\n")
    recordReview(root, "a")
    recordReview(root, "b")
    recordReview(root, "c")

    const result = await finishQueue({
      root,
      ids: ["a", "b", "c"],
      verify: ["test -f a.txt && test -f b.txt && test -f c.txt"],
    })

    expect(result.ok).toBe(true)
    expect(result.merged).toEqual(["a", "b", "c"])
    expect(result.failed).toEqual([])
    expect(result.runs).toBe(1)
    expect(existsSync(path.join(root, "a.txt"))).toBe(true)
    expect(existsSync(path.join(root, "b.txt"))).toBe(true)
    expect(existsSync(path.join(root, "c.txt"))).toBe(true)
  })

  it("delegates a single branch to finish unchanged", async () => {
    const root = tmpRepo()
    const solo = await startReviewed(root, "solo")
    writeFileSync(path.join(solo, "solo.txt"), "solo\n")
    recordReview(root, "solo")

    const result = await finishQueue({ root, ids: ["solo"] })

    expect(result.ok).toBe(true)
    expect(result.single).toBe(true)
    expect(result.runs).toBe(0)
    expect(result.merged).toEqual(["solo"])
    expect(existsSync(path.join(root, "solo.txt"))).toBe(true)
    expect(existsSync(solo)).toBe(false)
  })

  it("reports the single-branch gate error exactly as finish does", async () => {
    const root = tmpRepo()
    // No worktree started: finish refuses, and so must the one-branch queue.
    const result = await finishQueue({ root, ids: ["solo"] })

    expect(result.ok).toBe(false)
    expect(result.single).toBe(true)
    expect(result.error).toContain("no worktree for \"solo\"")
  })
})

/** A repo whose items form a cross-item contract break when stacked. */
function tmpContractRepo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-merge-contract-"))
  roots.push(root)
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  writeFileSync(path.join(root, "contract.ts"), "export const api = 1\n")
  mkdirSync(path.join(root, "docs"), { recursive: true })
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify({
      features: [
        // A changes the contract; B still uses the old name. Each passes alone.
        { id: "a", title: "A", status: "in_review", verify: ["grep -qw api2 contract.ts || (echo 'A: api2 missing from contract.ts' && exit 1)"] },
        {
          id: "b",
          title: "B",
          status: "in_review",
          verify: ["grep -qw api user.ts && grep -qw api contract.ts || (echo 'B: the old api contract is gone' && exit 1)"],
        },
      ],
    }),
  )
  writeFileSync(path.join(root, "docs", "ROADMAP.md"), "# Roadmap\n")
  writeFileSync(path.join(root, ".gitignore"), ".nocowboy/\n")
  git(root, "add", "-A")
  git(root, "commit", "-m", "initial")
  return root
}

/** A repo whose items declare no runnable verify directives at all. */
function tmpNoVerifyRepo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-merge-noverify-"))
  roots.push(root)
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  writeFileSync(path.join(root, "README.md"), "initial\n")
  mkdirSync(path.join(root, "docs"), { recursive: true })
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify({
      features: [
        { id: "x", title: "X", status: "in_review", verify: [] },
        { id: "y", title: "Y", status: "in_review" },
      ],
    }),
  )
  writeFileSync(path.join(root, "docs", "ROADMAP.md"), "# Roadmap\n")
  writeFileSync(path.join(root, ".gitignore"), ".nocowboy/\n")
  git(root, "add", "-A")
  git(root, "commit", "-m", "initial")
  return root
}

function branchTip(root: string, id: string): string {
  return git(root, "rev-parse", `refs/heads/task/${id}`)
}

function statuses(root: string): Record<string, string> {
  const roadmap = JSON.parse(readFileSync(path.join(root, "docs", "roadmap.json"), "utf-8"))
  return Object.fromEntries(roadmap.features.map((feature: { id: string; status: string }) => [feature.id, feature.status]))
}

/** Run one shell command inside a worktree and report its exit code. */
function runIn(directory: string, command: string): number {
  return Bun.spawnSync(["bash", "-lc", command], { cwd: directory, stdout: "pipe", stderr: "pipe" }).exitCode
}

describe("stack verifier resolution", () => {
  it("compiles the items' own directives and puts the project verifier first", () => {
    const features = new Map<string, unknown>([
      ["a", { id: "a", verify: ["test -f a.txt"] }],
      ["b", { id: "b", verify: [{ type: "file", path: "b.txt" }] }],
    ])

    const resolved = stackVerifyCommands({ ids: ["a", "b"], features, override: ["bun run typecheck"] })

    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    expect(resolved.commands).toEqual(["bun run typecheck", "test -f a.txt", "test -f 'b.txt'"])
    // The prefix probe includes every item in the prefix, in order.
    expect(stackCommandsFor(resolved, ["a", "b"])).toEqual(resolved.commands)
    expect(stackCommandsFor(resolved, ["b"])).toEqual(["bun run typecheck", "test -f 'b.txt'"])
  })

  it("refuses an empty verifier: no item directives and no project verifier", () => {
    const features = new Map<string, unknown>([["x", { id: "x", verify: [] }]])

    const without = stackVerifyCommands({ ids: ["x"], features })
    const withEmptyOverride = stackVerifyCommands({ ids: ["x"], features, override: [] })

    expect(without.ok).toBe(false)
    if (!without.ok) expect(without.error).toContain("no runnable verify directives")
    expect(withEmptyOverride.ok).toBe(false)
    if (!withEmptyOverride.ok) expect(withEmptyOverride.error).toContain("no runnable verify directives")
  })

  it("refuses an item that is not in the roadmap, and an uncompileable directive", () => {
    const missing = stackVerifyCommands({ ids: ["ghost"], features: new Map() })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error).toContain('"ghost" is not in docs/roadmap.json')

    const agentOnly = stackVerifyCommands({
      ids: ["a"],
      features: new Map([["a", { id: "a", verify: [{ type: "agent", path: "x" }] }]]),
    })
    expect(agentOnly.ok).toBe(false)
    if (!agentOnly.ok) expect(agentOnly.error).toContain("cannot verify")
  })
})

describe("queue is the default merge path", () => {
  it("verifies the stack ONCE and merges N approved items", async () => {
    const root = tmpRepo()
    const a = await startReviewed(root, "a")
    const b = await startReviewed(root, "b")
    const c = await startReviewed(root, "c")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    writeFileSync(path.join(c, "c.txt"), "c\n")
    recordReview(root, "a")
    recordReview(root, "b")
    recordReview(root, "c")

    // The project verifier is a counter only the STACK run executes: `finish`
    // never sees the caller's override, so one line proves one stack run.
    const markDir = mkdtempSync(path.join(os.tmpdir(), "nocowboy-stack-mark-"))
    roots.push(markDir)
    const mark = path.join(markDir, "runs.txt")
    const result = await finishQueue({
      root,
      ids: ["a", "b", "c"],
      verify: [`echo stack >> ${JSON.stringify(mark)}`],
    })

    expect(result.ok).toBe(true)
    expect(result.merged).toEqual(["a", "b", "c"])
    expect(result.runs).toBe(1)
    expect(result.stackVerify).toEqual([
      `echo stack >> ${JSON.stringify(mark)}`,
      "test -f a.txt",
      "test -f b.txt",
      "test -f c.txt",
    ])
    expect(readFileSync(mark, "utf8").trim().split("\n")).toHaveLength(1)

    // Every merge proof chain agrees on ONE tree: the re-anchored review, the
    // verify run and the merge carried the same content.
    for (const id of ["a", "b", "c"]) {
      const artifact = JSON.parse(readFileSync(mergeArtifactPath(root, id), "utf8"))
      expect(artifact.review.reviewed_tree).toBe(artifact.merge.tree)
      expect(artifact.verify.tree).toBe(artifact.merge.tree)
    }
    expect(existsSync(path.join(root, "a.txt"))).toBe(true)
    expect(existsSync(path.join(root, "b.txt"))).toBe(true)
    expect(existsSync(path.join(root, "c.txt"))).toBe(true)
    expect(statuses(root)).toMatchObject({ a: "merged", b: "merged", c: "merged" })
  })

  it("refuses a batch whose items declare no runnable verify directives", async () => {
    const root = tmpNoVerifyRepo()
    const x = await startReviewed(root, "x")
    const y = await startReviewed(root, "y")
    writeFileSync(path.join(x, "x.txt"), "x\n")
    writeFileSync(path.join(y, "y.txt"), "y\n")
    recordReview(root, "x")
    recordReview(root, "y")
    const xTip = branchTip(root, "x")

    const explicitEmpty = await finishQueue({ root, ids: ["x", "y"], verify: [] })
    const derived = await finishQueue({ root, ids: ["x", "y"] })

    for (const result of [explicitEmpty, derived]) {
      expect(result.ok).toBe(false)
      expect(result.merged).toEqual([])
      expect(result.runs).toBe(0)
      expect(result.error).toContain("cannot verify")
      expect(result.error).toContain("no runnable verify directives")
    }
    // Nothing was touched: both worktrees, branches and roadmap rows survive.
    expect(existsSync(x)).toBe(true)
    expect(existsSync(y)).toBe(true)
    expect(branchTip(root, "x")).toBe(xTip)
    expect(existsSync(path.join(root, "x.txt"))).toBe(false)
    expect(statuses(root)).toMatchObject({ x: "in_review", y: "in_review" })
  })

  it("fails a cross-item break, bisects to the culprit, merges the green prefix, and keeps the FAIL proof", async () => {
    const root = tmpContractRepo()
    const a = await startReviewed(root, "a")
    const b = await startReviewed(root, "b")
    writeFileSync(path.join(a, "contract.ts"), "export const api2 = 1\n")
    writeFileSync(path.join(b, "user.ts"), 'import { api } from "./contract"\nexport const used = api\n')
    recordReview(root, "a")
    recordReview(root, "b")
    const reviewedB = worktreeTree(b)
    if (!reviewedB.ok) throw new Error(reviewedB.error)

    // Each branch is green on its OWN tree: the break only exists in the stack.
    expect(runIn(a, "grep -qw api2 contract.ts")).toBe(0)
    expect(runIn(b, "grep -qw api user.ts && grep -qw api contract.ts")).toBe(0)

    const result = await finishQueue({ root, ids: ["a", "b"] })

    expect(result.ok).toBe(false)
    expect(result.merged).toEqual(["a"])
    expect(result.failed).toHaveLength(1)
    expect(result.failed[0]?.id).toBe("b")
    // The FAIL block carries the verifier's own output as proof.
    expect(result.failed[0]?.output).toContain("B: the old api contract is gone")
    expect(result.failed[0]?.report).toContain("B: the old api contract is gone")
    expect(result.failed[0]?.report).toContain("FAIL b")
    expect(parseFailureBlocks(result.failed[0]?.report ?? "").get("b")).toHaveLength(1)

    // Green prefix landed, culprit did not, and its worktree/branch survived.
    expect(readFileSync(path.join(root, "contract.ts"), "utf8")).toBe("export const api2 = 1\n")
    expect(existsSync(path.join(root, "user.ts"))).toBe(false)
    expect(existsSync(b)).toBe(true)
    expect(Bun.spawnSync(["git", "show-ref", "--verify", "--quiet", "refs/heads/task/b"], { cwd: root }).exitCode).toBe(0)
    expect(statuses(root)).toMatchObject({ a: "merged", b: "in_review" })

    // A red stack never re-anchors the culprit's verdict: its review still
    // describes the tree the reviewer actually read, so it needs a re-review.
    const staged = readReviewSection(root, "b")
    expect(staged.ok).toBe(true)
    if (staged.ok) expect(staged.section.reviewed_tree).toBe(reviewedB.tree)
  })

  it("stops a conflict and keeps every worktree, branch and roadmap status", async () => {
    const root = tmpRepo()
    const a = await startReviewed(root, "a")
    const b = await startReviewed(root, "b")
    writeFileSync(path.join(a, "README.md"), "from a\n")
    writeFileSync(path.join(b, "README.md"), "from b\n")
    recordReview(root, "a")
    recordReview(root, "b")
    writeFileSync(path.join(root, "README.md"), "trunk change\n")
    git(root, "add", "README.md")
    git(root, "commit", "-m", "trunk competes")

    const result = await finishQueue({ root, ids: ["a", "b"] })

    expect(result.ok).toBe(false)
    expect(result.merged).toEqual([])
    expect(result.conflicts).toContain("README.md")
    expect(result.error).toContain("README.md")
    // No worktree, branch, review or roadmap row was lost.
    expect(existsSync(a)).toBe(true)
    expect(existsSync(b)).toBe(true)
    // Both branches still carry their own work, so a retry loses nothing.
    expect(git(root, "show", "task/a:README.md")).toBe("from a")
    // `b` never reached its rebase, so its work is still uncommitted in place.
    expect(readFileSync(path.join(b, "README.md"), "utf8")).toBe("from b\n")
    expect(readReviewSection(root, "a").ok).toBe(true)
    expect(readReviewSection(root, "b").ok).toBe(true)
    expect(statuses(root)).toMatchObject({ a: "in_review", b: "in_review" })
    expect(readFileSync(path.join(root, "README.md"), "utf-8")).toBe("trunk change\n")

    // The failed stack build restored the branch it had already rebased, so a
    // retry reports the SAME conflict instead of a stale review of "a".
    const retry = await finishQueue({ root, ids: ["a", "b"] })
    expect(retry.ok).toBe(false)
    expect(retry.error).toContain("README.md")
    expect(retry.error).not.toContain("stale review")
  })
})

describe("verdict re-anchoring: queue vs single-item finish", () => {
  it("single-item finish refuses code drift that landed after the review", async () => {
    const root = tmpRepo()
    const a = await startReviewed(root, "a")
    const b = await startReviewed(root, "b")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    recordReview(root, "a")
    recordReview(root, "b")

    // A merges real CODE after B's verdict was recorded.
    expect((await finishQueue({ root, ids: ["a"] })).ok).toBe(true)

    const strict = await finish({ root, id: "b" })

    expect(strict.ok).toBe(false)
    if (!strict.ok) {
      expect(strict.error).toContain("stale review")
      expect(strict.error).toContain("changed code since review: a.txt")
      expect(strict.error).toContain("Re-run the reviewer")
    }
    // Nothing was merged silently; B still needs a re-review.
    expect(existsSync(path.join(root, "b.txt"))).toBe(false)
    expect(readFeatureStatus(root, "b")).toBe("in_review")
    expect(existsSync(b)).toBe(true)
  })

  it("the queue re-anchors the verdict on the verified stack tree (B review -> A merge -> B finish)", async () => {
    const root = tmpRepo()
    const a = await startReviewed(root, "a")
    const b = await startReviewed(root, "b")
    writeFileSync(path.join(a, "a.txt"), "a\n")
    writeFileSync(path.join(b, "b.txt"), "b\n")
    recordReview(root, "a")
    recordReview(root, "b")
    const reviewedB = worktreeTree(b)
    if (!reviewedB.ok) throw new Error(reviewedB.error)

    expect((await finishQueue({ root, ids: ["a"] })).ok).toBe(true)
    const result = await finishQueue({ root, ids: ["b"], reanchor: true })

    expect(result.ok).toBe(true)
    expect(result.merged).toEqual(["b"])
    expect(result.runs).toBe(1)
    expect(existsSync(path.join(root, "a.txt"))).toBe(true)
    expect(existsSync(path.join(root, "b.txt"))).toBe(true)
    expect(statuses(root)).toMatchObject({ a: "merged", b: "merged" })

    // The verdict moved to the stacked tree ONLY after the stack verifier
    // accepted it, and the proof chain still names one tree.
    const artifact = JSON.parse(readFileSync(mergeArtifactPath(root, "b"), "utf8"))
    expect(artifact.review.reviewed_tree).toBe(artifact.merge.tree)
    expect(artifact.verify.tree).toBe(artifact.merge.tree)
    expect(artifact.merge.tree).not.toBe(reviewedB.tree)
  })
})

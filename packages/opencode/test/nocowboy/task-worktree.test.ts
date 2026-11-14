import { afterEach, describe, expect, it } from "bun:test"
import { chmodSync, mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  TASK_BRANCH_PREFIX,
  WORKTREE_DIR,
  abort,
  approve,
  classifyTrunkChanges,
  conflictsFromOutput,
  ensure,
  finish,
  humanBacklogDestroyed,
  humanBacklogGuard,
  isHumanBacklogPath,
  isTaskWorktreeRoot,
  normalizeID,
  parseNameStatus,
  parseStatus,
  parseWorktreeList,
  planCreate,
  planFinish,
  evaluateMergeAudit,
  reconcile,
  review,
  start,
  status,
  taskBranch,
  trunkChanges,
  taskWorktrees,
  worktreePath,
} from "@/nocowboy/roadmap/task-worktree"
import { clearWorkerSession, hasApproval } from "@/nocowboy/roadmap/worker-session"
import { markFeatureDone, markFeatureMerged } from "@/nocowboy/roadmap/archive"
import { isCommittableTrunkPath } from "@/nocowboy/roadmap/metadata"
import {
  MERGE_ARTIFACT_VERSION,
  mergeArtifactPath,
  writeMergeArtifact,
  writeReviewSection,
  worktreeTree,
  type MergeArtifact,
  type ReviewSection,
} from "@/nocowboy/roadmap/merge-artifact"

const roots: string[] = []

function tmpRepo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-task-wt-"))
  roots.push(root)
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  writeFileSync(path.join(root, "README.md"), "initial\n")
  mkdirSync(path.join(root, "docs"), { recursive: true })
  mkdirSync(path.join(root, "docs", "backlog"), { recursive: true })
  writeFileSync(path.join(root, "docs", "backlog", "TASK-human-idea.md"), "# human idea\n")
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify(
      {
        features: [
          {
            id: "item-1",
            title: "Item 1",
            status: "in_review",
            verify: ["test -f feature.ts"],
            review: { started_at: "2026-01-01T00:00:00.000Z" },
          },
        ],
      },
      null,
      2,
    ) + "\n",
  )
  writeFileSync(path.join(root, "docs", "ROADMAP.md"), "# Roadmap\n")
  writeFileSync(path.join(root, "docs", "CHANGELOG.md"), "# Changelog\n")
  writeFileSync(path.join(root, ".gitignore"), ".nocowboy/\n")
  git(root, "add", "-A")
  git(root, "commit", "-m", "initial")
  return root
}

/** Start the fixture item (id defaults to item-1). */
async function startReviewed(root: string, id = "item-1") {
  return start({ root, id })
}

/** Overwrite the roadmap with one item; commit it so the worktree sees it. */
function seedFeature(
  root: string,
  options: { id?: string; status?: string; verify?: string[]; extra?: Record<string, unknown> } = {},
): void {
  const id = options.id ?? "item-1"
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify(
      {
        features: [
          {
            id,
            title: id,
            status: options.status ?? "in_review",
            verify: options.verify ?? ["test -f feature.ts"],
            review: { started_at: "2026-01-01T00:00:00.000Z" },
            ...(options.extra ?? {}),
          },
        ],
      },
      null,
      2,
    ) + "\n",
  )
  git(root, "add", "docs/roadmap.json")
  git(root, "commit", "-m", `seed ${id}`)
}

/** Record the reviewer's structured verdict against the worktree's current tree. */
function recordReview(
  root: string,
  id = "item-1",
  overrides: Partial<ReviewSection> = {},
): ReviewSection {
  const tree = worktreeTree(worktreePath(root, id))
  if (!tree.ok) throw new Error(tree.error)
  const review: ReviewSection = {
    verdict: "APPROVED",
    reviewer: { agent: "reviewer", model: "reviewer-vendor/model-b" },
    author: { agent: "worker", model: "worker-vendor/model-a" },
    reviewed_tree: tree.tree,
    ac: [{ id: "AC1", status: "pass", evidence: "the stage tests pass" }],
    checks: [],
    at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  }
  const written = writeReviewSection(root, id, review)
  if (!written.ok) throw new Error(written.error)
  return review
}

/** The real flow: review (rebase to the trunk), record the verdict, finish. */
async function finishReviewed(
  root: string,
  id = "item-1",
  options: {
    message?: string
    signal?: AbortSignal
    verifyTimeoutMs?: number
    review?: Partial<ReviewSection>
    roadmap?: { paths: string[]; generate?: string }
  } = {},
) {
  const reviewed = await review({ root, id })
  if (!reviewed.ok) return { ok: false as const, error: reviewed.error ?? "review failed" }
  recordReview(root, id, options.review ?? {})
  return finish({ root, id, ...options })
}

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`)
  }
  return new TextDecoder().decode(result.stdout).trim()
}

function read(cwd: string, file: string): string {
  return readFileSync(path.join(cwd, file), "utf-8")
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("normalizeID", () => {
  it("sanitizes a roadmap id into a safe path and ref segment", () => {
    expect(normalizeID(" Roadmap Isolated Worktrees ")).toBe("roadmap-isolated-worktrees")
    expect(normalizeID("P2-A3: branch-per-task")).toBe("p2-a3-branch-per-task")
  })

  it("rejects empty and git-invalid ids instead of mangling them", () => {
    expect(normalizeID("")).toBeUndefined()
    expect(normalizeID("..")).toBeUndefined()
    expect(normalizeID("a..b")).toBeUndefined()
    expect(normalizeID("foo.lock")).toBeUndefined()
    expect(normalizeID("...")).toBeUndefined()
  })
})

describe("plans", () => {
  it("puts every task worktree under .nocowboy/worktrees and branches task/<id>", () => {
    const plan = planCreate({ root: "/repo", id: "item", base: "main" })
    expect(plan.info.directory).toBe(path.join("/repo", WORKTREE_DIR, "item"))
    expect(plan.info.branch).toBe(`${TASK_BRANCH_PREFIX}item`)
    expect(taskBranch("item")).toBe("task/item")
    expect(worktreePath("/repo", "item")).toBe(path.join("/repo", WORKTREE_DIR, "item"))
    expect(plan.steps[0].args).toEqual(["worktree", "add", "-b", "task/item", plan.info.directory, "main"])
    expect(plan.steps[1].args).toContain("branch.task/item.nocowboyBase")
  })

  it("rebases onto the trunk's current HEAD, then fast-forward merges and cleans up", () => {
    const plan = planFinish({ root: "/repo", id: "item", rebaseOnto: "abc123" })
    expect(plan.steps.map((step) => step.args[0])).toEqual(["rebase", "merge", "worktree", "branch"])
    expect(plan.steps[0].args).toEqual(["rebase", "abc123"])
    expect(plan.steps[1].args).toEqual(["merge", "--ff-only", "task/item"])
  })
})

describe("parsers", () => {
  it("recognises only task worktrees inside the managed directory", () => {
    const text = [
      "worktree /repo",
      "HEAD abc",
      "branch refs/heads/main",
      "",
      "worktree /repo/.nocowboy/worktrees/item-1",
      "HEAD def",
      "branch refs/heads/task/item-1",
      "",
      "worktree /repo/.nocowboy/worktrees/other",
      "HEAD 123",
      "branch refs/heads/feature/other",
      "",
      "worktree /tmp/linked",
      "HEAD 456",
      "branch refs/heads/task/outside",
    ].join("\n")
    const listed = parseWorktreeList(text)
    expect(listed).toHaveLength(4)
    expect(taskWorktrees("/repo", listed).map((item) => item.id)).toEqual(["item-1"])
    expect(isTaskWorktreeRoot("/repo", "/repo/.nocowboy/worktrees/item-1")).toBe(true)
    expect(isTaskWorktreeRoot("/repo", "/repo/src")).toBe(false)
  })

  it("classifies trunk changes: roadmap metadata may be committed, code may not", () => {
    const entries = parseStatus(
      [" M docs/roadmap.json", "?? docs/features/item.md", " M src/app.ts", "R  old.ts -> docs/features/moved.md"].join("\n"),
    )
    const classified = classifyTrunkChanges(entries)
    expect(classified.allowed.map((entry) => entry.path)).toEqual(["docs/roadmap.json", "docs/features/item.md"])
    expect(classified.blocked.map((entry) => entry.path)).toEqual(["src/app.ts", "docs/features/moved.md"])
    expect(classifyTrunkChanges(parseStatus("R  src/a.ts -> src/b.ts")).blocked).toHaveLength(1)
    // Harness state the gates write themselves (the batch-review ledger) is
    // neither committed nor allowed to block a merge.
    expect(classifyTrunkChanges(parseStatus("?? .nocowboy/audit/batch-review.json")).blocked).toEqual([])
    expect(classifyTrunkChanges(parseStatus("?? .nocowboy/audit/batch-review.json")).allowed).toEqual([])
    // A real change that only moves into that directory still blocks.
    expect(classifyTrunkChanges(parseStatus("R  .nocowboy/audit/x.json -> src/a.ts")).blocked).toHaveLength(1)
    // A project-declared generated doc is committable metadata (ADR-018); an
    // undeclared one is not.
    const contract = (file: string) => isCommittableTrunkPath(file, { paths: ["docs/README.md", "public"] })
    const declared = classifyTrunkChanges(
      parseStatus(" M docs/README.md\n?? public/llms.txt\n M .gitignore"),
      contract,
    )
    expect(declared.allowed.map((entry) => entry.path)).toEqual(["docs/README.md", "public/llms.txt"])
    expect(declared.blocked.map((entry) => entry.path)).toEqual([".gitignore"])
  })

  it("recognises the one backlog folder and its archives", () => {
    expect(isHumanBacklogPath("docs/backlog")).toBe(true)
    expect(isHumanBacklogPath("docs/backlog/TASK idea.md")).toBe(true)
    expect(isHumanBacklogPath("docs/backlog/working/idea.md")).toBe(true)
    expect(isHumanBacklogPath("docs/backlog/finished/idea.md")).toBe(true)
    expect(isHumanBacklogPath("./docs/backlog/idea.md")).toBe(true)
    expect(isHumanBacklogPath("docs/BACKLOG.md")).toBe(false)
    expect(isHumanBacklogPath("docs/backlogs/idea.md")).toBe(false)
    expect(isHumanBacklogPath("docs/legacy/backlog/x.md")).toBe(false)
  })

  it("flags deletion and rename-away of backlog entries, not additions", () => {
    const deleted = parseStatus(" D docs/backlog/TASK idea.md")
    const renamedAway = parseStatus("R  docs/backlog/TASK idea.md -> docs/legacy/TASK idea.md")
    const renamedIn = parseStatus("R  docs/notes.md -> docs/backlog/note.md")
    const appended = parseStatus(" M docs/backlog/working/idea.md\n?? docs/backlog/new.md")
    expect(humanBacklogDestroyed(deleted)).toHaveLength(1)
    expect(humanBacklogDestroyed(renamedAway)).toHaveLength(1)
    expect(humanBacklogDestroyed(renamedIn)).toHaveLength(0)
    expect(humanBacklogDestroyed(appended)).toHaveLength(0)
  })

  it("parses git diff --name-status, including rename arrows", () => {
    const entries = parseNameStatus(["D\tdocs/backlog/TASK idea.md", "R100\tdocs/a.md\tdocs/b.md", "M\tREADME.md"].join("\n"))
    expect(entries).toEqual([
      { code: "D", path: "docs/backlog/TASK idea.md" },
      { code: "R100", path: "docs/b.md", from: "docs/a.md" },
      { code: "M", path: "README.md" },
    ])
  })

  it("extracts conflicted files from rebase output", () => {
    const text = [
      "CONFLICT (content): Merge conflict in src/a.ts",
      "CONFLICT (modify/delete): docs/roadmap.json deleted in HEAD and modified in task/item.",
      "some unrelated line",
    ].join("\n")
    expect(conflictsFromOutput(text)).toEqual(["src/a.ts", "docs/roadmap.json"])
  })
})

describe("evaluateMergeAudit", () => {
  it("passes only when HEAD is the branch tip, in history, with the same tree and a clean trunk", () => {
    const ok = evaluateMergeAudit({
      head: "abc",
      branchTip: "abc",
      ancestor: true,
      treeEqual: true,
      trunkDirty: [],
    })
    expect(ok.ok).toBe(true)

    const mismatch = evaluateMergeAudit({
      head: "def",
      branchTip: "abc",
      ancestor: true,
      treeEqual: true,
      trunkDirty: [],
    })
    expect(mismatch.ok).toBe(false)
    expect(mismatch.checks.find((check) => check.name === "head-is-branch-tip")?.ok).toBe(false)

    const dirty = evaluateMergeAudit({
      head: "abc",
      branchTip: "abc",
      ancestor: true,
      treeEqual: true,
      trunkDirty: ["src/a.ts"],
    })
    expect(dirty.ok).toBe(false)

    // A retry after an interrupted cleanup: the trunk moved on, but the branch
    // is already in its history, so that is not a failed merge.
    const retry = evaluateMergeAudit({
      head: "def",
      branchTip: "abc",
      ancestor: true,
      treeEqual: false,
      trunkDirty: [],
      alreadyMerged: true,
    })
    expect(retry.ok).toBe(true)
    expect(retry.checks.map((check) => check.name)).toEqual([
      "branch-in-trunk-history",
      "trunk-clean-after-merge",
    ])
  })
})

describe("trunkChanges", () => {
  it("reports code changes but not roadmap metadata", async () => {
    const root = tmpRepo()
    mkdirSync(path.join(root, "docs"), { recursive: true })
    writeFileSync(path.join(root, "docs", "roadmap.json"), "{}\n")
    writeFileSync(path.join(root, "src.ts"), "x\n")
    const changes = await trunkChanges(root)
    expect(changes.ok).toBe(true)
    if (changes.ok) expect(changes.blocked).toEqual(["src.ts"])

    rmSync(path.join(root, "src.ts"), { force: true })
    const clean = await trunkChanges(root)
    expect(clean.ok).toBe(true)
    if (clean.ok) expect(clean.blocked).toEqual([])
  })
})

describe("task worktree lifecycle", () => {
  it("starts, re-attaches idempotently, and is listed", async () => {
    const root = tmpRepo()
    const first = await startReviewed(root)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.created).toBe(true)
    expect(existsSync(first.info.directory)).toBe(true)
    expect(git(root, "rev-parse", "--abbrev-ref", first.info.branch)).toBe("task/item-1")

    const again = await ensure({ root, id: "item-1" })
    expect(again.ok).toBe(true)
    if (again.ok) expect(again.created).toBe(false)

    const listed = await status({ root })
    expect(listed.ok).toBe(true)
    if (listed.ok) {
      expect(listed.items.map((item) => item.id)).toEqual(["item-1"])
      expect(listed.items[0].base).toBe("main")
    }
  })

  it("reports uncommitted files and branch commits for a resumable stage", async () => {
    const root = tmpRepo()
    writeFileSync(path.join(root, "docs", "roadmap.json"), '{"features":[{"id":"item-1","status":"in_progress"}]}\n')
    git(root, "add", "docs/roadmap.json")
    git(root, "commit", "-m", "start item-1")

    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const wip = 1\n")

    const dirty = await status({ root })
    expect(dirty.ok).toBe(true)
    if (!dirty.ok) return
    expect(dirty.items[0]?.dirty).toEqual(["feature.ts"])
    expect(dirty.items[0]?.commits).toBe(0)

    git(started.info.directory, "add", "-A")
    git(started.info.directory, "commit", "-m", "feat(item-1): work")

    const committed = await status({ root })
    expect(committed.ok).toBe(true)
    if (!committed.ok) return
    expect(committed.items[0]?.dirty).toEqual([])
    expect(committed.items[0]?.commits).toBe(1)
  })

  it("commits the work, rebases, fast-forward merges, and removes the worktree", async () => {
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return

    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    mkdirSync(path.join(root, "docs"), { recursive: true })
    writeFileSync(
      path.join(root, "docs", "roadmap.json"),
      '{"features":[{"id":"item-1","status":"done","verify":["test -f feature.ts"]}]}\n',
    )

    const result = await finishReviewed(root, "item-1", { message: "feat(item-1): value" })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.audit.ok).toBe(true)
    expect(result.audit.checks.map((check) => check.name)).toContain("head-is-branch-tip")
    expect(read(root, "feature.ts")).toBe("export const value = 1\n")
    // A finished implementation lands in review, never done: only completion-audit may
    // promote it, so the item stays in the active roadmap with its trail.
    const active = JSON.parse(read(root, "docs/roadmap.json"))
    expect(active.features).toHaveLength(1)
    expect(active.features[0].status).toBe("merged")
    expect(typeof active.features[0].review.started_at).toBe("string")
    const mergedSha = active.features[0].review.merged_sha
    expect(typeof mergedSha).toBe("string")
    expect(Bun.spawnSync(["git", "merge-base", "--is-ancestor", mergedSha, "HEAD"], { cwd: root }).exitCode).toBe(0)
    expect(existsSync(path.join(root, "docs", "roadmap-finished.json"))).toBe(false)
    expect(existsSync(started.info.directory)).toBe(false)
    expect(Bun.spawnSync(["git", "show-ref", "--verify", "--quiet", "refs/heads/task/item-1"], { cwd: root }).exitCode).not.toBe(0)
    expect(git(root, "log", "--oneline", "--max-count=4")).toContain("move item-1 to review")
  })

  it("commits tracked generated roadmap docs with their real paths", async () => {
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    // Tracked modifications produce a leading-space porcelain line. This is the
    // exact shape that used to be corrupted by trimming.
    writeFileSync(path.join(root, "docs", "ROADMAP.md"), "# Roadmap\nv1.5.0\n")
    writeFileSync(path.join(root, "docs", "CHANGELOG.md"), "# Changelog\nnews\n")

    const result = await finishReviewed(root, "item-1")
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(read(root, "docs/ROADMAP.md")).toContain("v1.5.0")
    expect(read(root, "docs/CHANGELOG.md")).toContain("news")
  })

  it("never auto-commits a human file in the backlog inbox", async () => {
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    writeFileSync(path.join(root, "docs", "backlog", "my-idea.md"), "# My idea\n")

    const result = await finishReviewed(root, "item-1")
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain("outside roadmap metadata")
    // The human's file is untouched and uncommitted.
    expect(read(root, "docs/backlog/my-idea.md")).toContain("My idea")
    expect(git(root, "log", "--oneline", "--max-count=1")).not.toContain("stage metadata")
  })

  it("commits a project-declared generated doc only when the contract names it (ADR-018)", async () => {
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    const reviewed = await review({ root, id: "item-1" })
    expect(reviewed.ok).toBe(true)
    recordReview(root)
    mkdirSync(path.join(root, "public"), { recursive: true })
    writeFileSync(path.join(root, "public", "llms.txt"), "index\n")

    // Not declared: the file is foreign drift and the stage must not swallow it.
    const refused = await finish({ root, id: "item-1" })
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.error).toContain("public/llms.txt")
    expect(git(root, "log", "--oneline", "--max-count=1")).not.toContain("stage metadata")
    expect(read(root, "public/llms.txt")).toBe("index\n")

    // Declared by the project: it rides the stage metadata commit.
    recordReview(root)
    const accepted = await finish({ root, id: "item-1", roadmap: { paths: ["public/llms.txt"] } })
    if (!accepted.ok) throw new Error(`declared finish failed: ${accepted.error}`)
    expect(accepted.ok).toBe(true)
    expect(existsSync(path.join(root, "public", "llms.txt"))).toBe(true)
    const history = git(root, "log", "--oneline", "--max-count=8")
    expect(history).toContain("stage metadata")
    // Tracked = it rode the stage metadata commit, not a stray untracked file.
    expect(git(root, "ls-files", "public/llms.txt")).toBe("public/llms.txt")
  })

  it("does not mistake a trunk backlog addition for a stage deletion", async () => {
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    // The human commits a new idea to the trunk while the stage is open. The
    // branch simply does not have it yet — that is not a deletion.
    writeFileSync(path.join(root, "docs", "backlog", "trunk-idea.md"), "# trunk idea\n")
    git(root, "add", "docs/backlog/trunk-idea.md")
    git(root, "commit", "-m", "docs(backlog): human adds an idea")

    const result = await finishReviewed(root, "item-1")
    expect(result.ok).toBe(true)
    if (!result.ok) expect(result.error).toBe("")
    expect(read(root, "docs/backlog/trunk-idea.md")).toBe("# trunk idea\n")
  })

  it("refuses to finish a stage that deletes the human backlog", async () => {
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    rmSync(path.join(started.info.directory, "docs", "backlog"), { recursive: true, force: true })
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")

    const before = git(root, "rev-parse", "HEAD")
    const result = await finishReviewed(root, "item-1")
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain("human-owned backlog")
    // Nothing was committed anywhere: trunk and branch are untouched, the
    // worktree is kept for the user to restore the archive.
    expect(git(root, "rev-parse", "HEAD")).toBe(before)
    expect(existsSync(started.info.directory)).toBe(true)
    expect(read(root, "docs/backlog/TASK-human-idea.md")).toBe("# human idea\n")
  })

  it("rolls the trunk back when merge-gate fails and preserves uncommitted trunk edits", async () => {
    const root = tmpRepo()
    // A post-merge hook dirties the trunk after the ff merge, so merge-gate fails.
    // Override any global core.hooksPath so this repo's hook is the one git runs.
    git(root, "config", "core.hooksPath", ".git/hooks")
    mkdirSync(path.join(root, ".git", "hooks"), { recursive: true })
    const hook = path.join(root, ".git", "hooks", "post-merge")
    writeFileSync(hook, "#!/bin/sh\ntouch post-merge-dirt\n")
    chmodSync(hook, 0o755)

    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    writeFileSync(
      path.join(root, "docs", "roadmap.json"),
      '{"features":[{"id":"item-1","status":"in_review","verify":["test -f feature.ts"]}]}\n',
    )

    const result = await finishReviewed(root, "item-1")
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.audit?.ok).toBe(false)
    expect(result.rolledBack).toBe(true)
    expect(result.error).toContain("trunk was rolled back")

    // The merge is undone, the branch/worktree survive for a retry...
    expect(existsSync(path.join(root, "feature.ts"))).toBe(false)
    expect(existsSync(started.info.directory)).toBe(true)
    expect(Bun.spawnSync(["git", "show-ref", "--verify", "--quiet", "refs/heads/task/item-1"], { cwd: root }).exitCode).toBe(0)
    // ...the metadata commit is gone, and its content is back as a dirty file...
    expect(git(root, "log", "--oneline", "--max-count=5")).not.toContain("record item-1 stage metadata")
    expect(read(root, "docs/roadmap.json")).toContain('"status":"in_review"')
    // ...and the edit the audit detected is preserved, not destroyed by reset --hard.
    expect(existsSync(path.join(root, "post-merge-dirt"))).toBe(true)
  })

  it("runs the feature's verify directives in the worktree and refuses to merge on failure", async () => {
    const root = tmpRepo()
    seedFeature(root, { verify: ["test -f missing.txt"] })
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")

    const failed = await finishReviewed(root)
    expect(failed.ok).toBe(false)
    if (!failed.ok) expect(failed.error).toContain("verification failed")
    expect(existsSync(path.join(root, "feature.ts"))).toBe(false)
    expect(existsSync(started.info.directory)).toBe(true)

    // The roadmap now asks for a runnable proof; the retry runs it once on the
    // rebased tree and merges.
    seedFeature(root, { verify: ["test -f feature.ts"] })
    const passed = await finishReviewed(root)
    expect(passed.ok).toBe(true)
    expect(existsSync(path.join(root, "feature.ts"))).toBe(true)
  })

  it("runs the audit diff gate and blocks a merge that adds a confirmed finding", async () => {
    const root = tmpRepo()
    // Tracking the workflow baseline is how a repository adopts the audit.
    mkdirSync(path.join(root, "scripts"), { recursive: true })
    writeFileSync(
      path.join(root, "scripts", "audit-workflow-baseline.json"),
      JSON.stringify({ version: 1, findings: [] }) + "\n",
    )
    git(root, "add", "-A")
    git(root, "commit", "-m", "adopt the audit baseline")

    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    const conflict = path.join(started.info.directory, "packages", "app", "src")
    mkdirSync(conflict, { recursive: true })
    // The defect source is assembled at runtime: a literal dynamic-evaluation
    // call in a test source is itself a finding for the TypeScript rule, and
    // the gate would (correctly) reject this very change.
    writeFileSync(path.join(conflict, "load.py"), ["def load(raw):", "    return ev" + "al(raw)"].join("\n") + "\n")

    const blocked = await finishReviewed(root)
    expect(blocked.ok).toBe(false)
    if (blocked.ok) return
    expect(blocked.error).toContain("audit diff gate failed")
    expect(blocked.error).toContain("load.py:2")
    expect(blocked.error).toContain("language/python/py-dynamic-eval")
    expect(blocked.auditGate).toEqual({ ran: true, ok: false, exitCode: 1 })
    // Nothing merged; the worktree and branch survive for a retry.
    expect(existsSync(path.join(root, "packages", "app", "src", "load.py"))).toBe(false)
    expect(existsSync(started.info.directory)).toBe(true)

    writeFileSync(path.join(conflict, "load.py"), "import json\n\n\ndef load(raw):\n    return json.loads(raw)\n")
    const passed = await finishReviewed(root)
    expect(passed.ok).toBe(true)
    if (!passed.ok) return
    expect(passed.auditGate).toEqual({ ran: true, ok: true, exitCode: 0 })
    expect(read(root, "packages/app/src/load.py")).toContain("json.loads")
  })

  it("uses the repository's audit-ci script as the merge gate when present", async () => {
    const root = tmpRepo()
    mkdirSync(path.join(root, "scripts"), { recursive: true })
    writeFileSync(
      path.join(root, "scripts", "audit-ci.ts"),
      [
        'import { writeFileSync } from "node:fs"',
        "const marker = process.env.AUDIT_GATE_MARKER",
        "if (marker) writeFileSync(marker, JSON.stringify(process.argv.slice(2)))",
        'process.exit(Number(process.env.AUDIT_GATE_EXIT ?? "0"))',
        "",
      ].join("\n"),
    )
    // The trunk baseline is authoritative: the gate must name it, not the
    // branch's copy (a branch could otherwise accept its own defect).
    writeFileSync(
      path.join(root, "scripts", "audit-workflow-baseline.json"),
      JSON.stringify({ version: 1, findings: [] }) + "\n",
    )
    git(root, "add", "-A")
    git(root, "commit", "-m", "add the audit CI entry point")

    const marker = path.join(mkdtempSync(path.join(os.tmpdir(), "nocowboy-gate-marker-")), "args.json")
    roots.push(marker)
    const originalMarker = process.env.AUDIT_GATE_MARKER
    const originalExit = process.env.AUDIT_GATE_EXIT
    process.env.AUDIT_GATE_MARKER = marker
    process.env.AUDIT_GATE_EXIT = "1"
    try {
      const started = await startReviewed(root)
      expect(started.ok).toBe(true)
      if (!started.ok) return
      writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")

      const blocked = await finishReviewed(root)
      expect(blocked.ok).toBe(false)
      if (blocked.ok) return
      expect(blocked.error).toContain("audit diff gate failed (exit 1)")
      expect(blocked.auditGate).toEqual({ ran: true, ok: false, exitCode: 1 })
      expect(existsSync(marker)).toBe(true)
      const args = JSON.parse(readFileSync(marker, "utf-8")) as string[]
      // The gate audits the WORKTREE (the code being merged), not the trunk.
      expect(args[args.indexOf("--root") + 1]).toBe(started.info.directory)
      expect(args[args.indexOf("--changed") + 1]).toContain("feature.ts")
      expect(args[args.indexOf("--baseline") + 1]).toBe(
        path.join(root, "scripts", "audit-workflow-baseline.json"),
      )

      process.env.AUDIT_GATE_EXIT = "0"
      const passed = await finishReviewed(root)
      expect(passed.ok).toBe(true)
      if (!passed.ok) return
      expect(passed.auditGate).toEqual({ ran: true, ok: true, exitCode: 0 })
      expect(read(root, "feature.ts")).toBe("export const value = 1\n")
    } finally {
      if (originalMarker === undefined) delete process.env.AUDIT_GATE_MARKER
      else process.env.AUDIT_GATE_MARKER = originalMarker
      if (originalExit === undefined) delete process.env.AUDIT_GATE_EXIT
      else process.env.AUDIT_GATE_EXIT = originalExit
    }
  })

  it("approves only an in_review item with a current APPROVED verdict, and finish consumes the approval", async () => {
    const root = tmpRepo()
    seedFeature(root, { status: "planned" })
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")

    const denied = await approve({ root, id: "item-1" })
    expect(denied.ok).toBe(false)
    if (!denied.ok) expect(denied.error).toContain("not in_review")

    const reviewed = await review({ root, id: "item-1" })
    expect(reviewed.ok).toBe(true)

    // A stage in review is not a verdict: without review_verdict there is no proof.
    clearWorkerSession(root, "item-1")
    const unreviewed = await approve({ root, id: "item-1" })
    expect(unreviewed.ok).toBe(false)
    if (!unreviewed.ok) expect(unreviewed.error).toContain("no review verdict")
    const unreviewedFinish = await finish({ root, id: "item-1" })
    expect(unreviewedFinish.ok).toBe(false)
    if (!unreviewedFinish.ok) expect(unreviewedFinish.error).toContain("no review verdict")

    recordReview(root, "item-1")
    const approved = await approve({ root, id: "item-1" })
    expect(approved.ok).toBe(true)
    expect(hasApproval(root, "item-1")).toBe(true)

    const finished = await finish({ root, id: "item-1" })
    expect(finished.ok).toBe(true)
    expect(hasApproval(root, "item-1")).toBe(false)
  })

  it("carries a moved file's verify paths into the merge", async () => {
    const root = tmpRepo()
    mkdirSync(path.join(root, "src", "old"), { recursive: true })
    writeFileSync(path.join(root, "src", "old", "Old.svelte"), "<div/>\n")
    writeFileSync(
      path.join(root, "docs", "roadmap.json"),
      JSON.stringify(
        { features: [{ id: "item-1", status: "in_review", verify: [{ type: "file", path: "./src/old/Old.svelte" }] }] },
        null,
        2,
      ) + "\n",
    )
    git(root, "add", "-A")
    git(root, "commit", "-m", "seed item-1")

    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    mkdirSync(path.join(started.info.directory, "src", "new"), { recursive: true })
    git(started.info.directory, "mv", "src/old/Old.svelte", "src/new/New.svelte")
    git(started.info.directory, "commit", "-m", "refactor(item-1): move Old to New")

    const result = await finishReviewed(root, "item-1", {
      // A moved .svelte file is a UI change: the evidence chain needs the ui
      // domain check before the merge gate accepts it.
      review: { checks: [{ id: "ui", status: "pass", evidence: "the moved component renders unchanged" }] },
    })
    expect(result.ok).toBe(true)
    const written = JSON.parse(read(root, "docs/roadmap.json"))
    const item = written.features.find((feature: { id: string }) => feature.id === "item-1")
    expect(item.status).toBe("merged")
    expect(item.verify[0].path).toBe("./src/new/New.svelte")
    expect(existsSync(path.join(root, "src", "new", "New.svelte"))).toBe(true)
  })

  it("aborts a directory left behind before git registered the worktree", async () => {
    const root = tmpRepo()
    const leftover = path.join(root, WORKTREE_DIR, "item-leftover")
    mkdirSync(leftover, { recursive: true })
    writeFileSync(path.join(leftover, "partial.txt"), "partial\n")

    const result = await abort({ root, id: "item-leftover" })
    expect(result.ok).toBe(true)
    expect(existsSync(leftover)).toBe(false)
  })

  it("refuses to abort over a STAGED change and names the files", async () => {
    // 2026-11-14: a `git add`-ed stage was wiped by a force removal. Abort is
    // still a discard, but prepared work needs an explicit force.
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "prepared.ts"), "export const x = 1\n")
    git(started.info.directory, "add", "prepared.ts")

    const result = await abort({ root, id: "item-1" })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toContain("staged")
      expect(result.error).toContain("prepared.ts")
      expect(result.error).toContain("force=true")
    }
    expect(existsSync(started.info.directory)).toBe(true)
    expect(existsSync(path.join(started.info.directory, "prepared.ts"))).toBe(true)

    const forced = await abort({ root, id: "item-1", force: true })
    expect(forced.ok).toBe(true)
    if (forced.ok) expect((forced.warnings ?? []).join("\n")).toContain("discarded uncommitted changes")
    expect(existsSync(started.info.directory)).toBe(false)
  })

  it("aborts an unstaged edit but reports what it discarded", async () => {
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "scratch.ts"), "scratch\n")

    const result = await abort({ root, id: "item-1" })
    expect(result.ok).toBe(true)
    if (result.ok) expect((result.warnings ?? []).join("\n")).toContain("scratch.ts")
    expect(existsSync(started.info.directory)).toBe(false)
  })

  it("refuses to finish over unrelated trunk changes and leaves the worktree intact", async () => {
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "x\n")
    writeFileSync(path.join(root, "README.md"), "human work in progress\n")

    const result = await finishReviewed(root, "item-1")
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("outside roadmap metadata")
    expect(existsSync(started.info.directory)).toBe(true)
    expect(existsSync(path.join(root, "feature.ts"))).toBe(false)
  })

  it("returns the conflicted files on rebase conflict and can be aborted cleanly", async () => {
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "README.md"), "task branch\n")
    writeFileSync(path.join(root, "README.md"), "trunk change\n")
    writeFileSync(
      path.join(root, "docs", "roadmap.json"),
      '{"features":[{"id":"item-1","status":"in_review","verify":["test -f feature.ts"]}]}\n',
    )
    git(root, "add", "README.md")
    git(root, "commit", "-m", "trunk competes")
    recordReview(root, "item-1")

    const result = await finish({ root, id: "item-1" })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.conflicts).toContain("README.md")
      expect(result.error).toContain("README.md")
    }
    // The metadata commit for a stage that did not merge must be rolled back.
    expect(git(root, "log", "--oneline", "--max-count=5")).not.toContain("record item-1 stage metadata")
    expect(read(root, "docs/roadmap.json")).toContain("in_review")

    const cleaned = await abort({ root, id: "item-1" })
    expect(cleaned.ok).toBe(true)
    expect(existsSync(started.info.directory)).toBe(false)
    expect(read(root, "README.md")).toBe("trunk change\n")
  })

  it("does not run the repository pre-commit chain inside finish", async () => {
    const root = tmpRepo()
    // The hook chain (typecheck, ratchet, i18n tests, roadmap verify) used to
    // run silently inside `finish` and was the multi-minute freeze. `verify` is
    // the explicit, streamed, timed gate instead.
    git(root, "config", "core.hooksPath", ".git/hooks")
    mkdirSync(path.join(root, ".git", "hooks"), { recursive: true })
    const marker = path.join(root, "hook-ran")
    const hook = path.join(root, ".git", "hooks", "pre-commit")
    writeFileSync(hook, `#!/bin/sh\ntouch ${marker}\n`)
    chmodSync(hook, 0o755)

    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")

    const result = await finishReviewed(root, "item-1")
    expect(result.ok).toBe(true)
    expect(existsSync(marker)).toBe(false)
    expect(read(root, "feature.ts")).toBe("export const value = 1\n")
  })

  it("finishes a retry whose branch was already merged without rolling the trunk back", async () => {
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    const reviewed = await review({ root, id: "item-1" })
    expect(reviewed.ok).toBe(true)
    recordReview(root, "item-1")
    // Simulate a previous finish that merged but was interrupted before cleanup.
    git(root, "merge", "--ff-only", "task/item-1")

    const result = await finish({ root, id: "item-1" })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.audit.ok).toBe(true)
    expect(result.audit.checks.map((check) => check.name)).not.toContain("head-is-branch-tip")
    expect(read(root, "feature.ts")).toBe("export const value = 1\n")
    expect(existsSync(started.info.directory)).toBe(false)
  })

  it("times out a hung verification command, keeps the worktree, and writes a log", async () => {
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")

    seedFeature(root, { verify: ["sleep 30"] })
    const result = await finishReviewed(root, "item-1", { verifyTimeoutMs: 300 })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.timedOut).toBe(true)
    expect(result.error).toContain("время ожидания")
    expect(existsSync(started.info.directory)).toBe(true)
    // Nothing reached the trunk, so the stage can be retried.
    expect(existsSync(path.join(root, "feature.ts"))).toBe(false)
    expect(result.logPath).toBeTruthy()
    expect(existsSync(result.logPath!)).toBe(true)
    expect(readFileSync(result.logPath!, "utf-8")).toContain("Проверка: sleep 30")
  })

  it("cancels a hung verification, keeps the worktree and the branch", async () => {
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")

    seedFeature(root, { verify: ["sleep 30"] })
    const reviewed = await review({ root, id: "item-1" })
    expect(reviewed.ok).toBe(true)
    recordReview(root, "item-1")
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 200)
    const result = await finish({
      root,
      id: "item-1",
      signal: controller.signal,
      verifyTimeoutMs: 60_000,
    })
    clearTimeout(timer)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.cancelled).toBe(true)
    expect(result.worktreeKept).toBe(true)
    expect(existsSync(started.info.directory)).toBe(true)
    expect(
      Bun.spawnSync(["git", "show-ref", "--verify", "--quiet", "refs/heads/task/item-1"], { cwd: root }).exitCode,
    ).toBe(0)
    // The trunk was not merged and stays clean.
    expect(existsSync(path.join(root, "feature.ts"))).toBe(false)
  })
})

describe("merge proof gates", () => {
  it("refuses a REJECTED verdict at approve and finish", async () => {
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    const reviewed = await review({ root, id: "item-1" })
    expect(reviewed.ok).toBe(true)
    recordReview(root, "item-1", { verdict: "REJECTED" })

    const approved = await approve({ root, id: "item-1" })
    expect(approved.ok).toBe(false)
    if (!approved.ok) expect(approved.error).toContain("REJECTED")
    const finished = await finish({ root, id: "item-1" })
    expect(finished.ok).toBe(false)
    if (!finished.ok) expect(finished.error).toContain("REJECTED")
    expect(existsSync(path.join(root, "feature.ts"))).toBe(false)
  })

  it("refuses a stale verdict when the code changed after review", async () => {
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    const reviewed = await review({ root, id: "item-1" })
    expect(reviewed.ok).toBe(true)
    recordReview(root, "item-1")
    // The worker edits after the verdict: the reviewer saw different code.
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 2\n")
    git(started.info.directory, "add", "-A")
    git(started.info.directory, "commit", "-m", "fix after review")

    const approved = await approve({ root, id: "item-1" })
    expect(approved.ok).toBe(false)
    if (!approved.ok) expect(approved.error).toContain("stale review")
    const finished = await finish({ root, id: "item-1" })
    expect(finished.ok).toBe(false)
    if (!finished.ok) expect(finished.error).toContain("stale review")
    expect(existsSync(path.join(root, "feature.ts"))).toBe(false)
  })

  it("refuses a self-review at the tool boundary", async () => {
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    const tree = worktreeTree(started.info.directory)
    expect(tree.ok).toBe(true)
    if (!tree.ok) return
    const written = writeReviewSection(root, "item-1", {
      verdict: "APPROVED",
      reviewer: { agent: "reviewer", model: "same/model" },
      author: { agent: "worker", model: "same/model" },
      reviewed_tree: tree.tree,
      ac: [{ id: "AC1", status: "pass", evidence: "looks fine" }],
      checks: [],
      at: "2026-01-01T00:00:00.000Z",
    })
    expect(written.ok).toBe(false)
    if (!written.ok) expect(written.error).toContain("self-review")
  })

  it("refuses to merge a feature with no runnable verify directive", async () => {
    const root = tmpRepo()
    seedFeature(root, { verify: [] })
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    const before = git(root, "rev-parse", "HEAD")
    const result = await finishReviewed(root)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("no runnable verify")
    expect(git(root, "rev-parse", "HEAD")).toBe(before)
    expect(existsSync(started.info.directory)).toBe(true)
  })

  it("reuses the verify result when the rebased tree is unchanged", async () => {
    const root = tmpRepo()
    seedFeature(root, { verify: ["true"] })
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    const reviewed = await review({ root, id: "item-1" })
    expect(reviewed.ok).toBe(true)
    recordReview(root, "item-1")

    // Fail AFTER verify (merge-gate sees a dirty trunk) to force a retry.
    git(root, "config", "core.hooksPath", ".git/hooks")
    mkdirSync(path.join(root, ".git", "hooks"), { recursive: true })
    const hook = path.join(root, ".git", "hooks", "post-merge")
    writeFileSync(hook, "#!/bin/sh\ntouch post-merge-dirt\n")
    chmodSync(hook, 0o755)
    const first = await finish({ root, id: "item-1" })
    expect(first.ok).toBe(false)

    // Remove the hook and the dirt it left, then retry: the same tree reuses
    // the recorded verify instead of running it again.
    writeFileSync(hook, "#!/bin/sh\nexit 0\n")
    rmSync(path.join(root, "post-merge-dirt"), { force: true })
    const second = await finish({ root, id: "item-1" })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.verify.commands).toHaveLength(1)
    expect(second.verify.commands[0]?.cmd).toBe("true")
    expect(second.warnings.join("\n")).toContain("verify reused")
  })
})

describe("merged-but-unrecorded reconciliation", () => {
  it("repairs a branch that is already in the trunk while the roadmap still says planned", async () => {
    const root = tmpRepo()
    writeFileSync(path.join(root, "docs", "roadmap.json"), '{"features":[{"id":"item-1","status":"planned"}]}\n')
    git(root, "add", "docs/roadmap.json")
    git(root, "commit", "-m", "plan item-1")

    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    git(started.info.directory, "add", "-A")
    git(started.info.directory, "commit", "-m", "feat(item-1): work")
    // Simulate a process death between `merge --ff-only` and the metadata write.
    git(root, "merge", "--ff-only", "task/item-1")
    expect(read(root, "docs/roadmap.json")).toContain('"planned"')

    // Detected, but NOT repaired: a raw git merge carries no review/verify
    // proof, and reconcile may not invent one. `finish` is the only path that
    // can record it (the branch is already merged, so it takes the retry path).
    const repaired = await reconcile({ root })
    expect(repaired.ok).toBe(true)
    expect(repaired.unrecorded).toEqual(["item-1"])
    expect(repaired.repaired).toEqual([])
    expect(read(root, "docs/roadmap.json")).toContain('"planned"')
    expect(repaired.warnings.join("\n")).toContain("no review verdict")

    const again = await reconcile({ root })
    expect(again.unrecorded).toEqual(["item-1"])
    expect(again.repaired).toEqual([])
  })

  it("worktree(status) reports and repairs the same state", async () => {
    const root = tmpRepo()
    writeFileSync(path.join(root, "docs", "roadmap.json"), '{"features":[{"id":"item-1","status":"in_progress"}]}\n')
    git(root, "add", "docs/roadmap.json")
    git(root, "commit", "-m", "start item-1")

    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "x\n")
    git(started.info.directory, "add", "-A")
    git(started.info.directory, "commit", "-m", "work")
    git(root, "merge", "--ff-only", "task/item-1")

    const listed = await status({ root })
    expect(listed.ok).toBe(true)
    if (!listed.ok) return
    expect(listed.unrecorded).toEqual(["item-1"])
    expect(listed.repaired).toEqual([])
    expect(read(root, "docs/roadmap.json")).toContain('"in_progress"')
    expect(listed.warnings.join("\n")).toContain("no review verdict")
  })

  it("does not repair a started branch that has no commits yet (work is still uncommitted)", async () => {
    const root = tmpRepo()
    writeFileSync(path.join(root, "docs", "roadmap.json"), '{"features":[{"id":"item-1","status":"in_progress"}]}\n')
    git(root, "add", "docs/roadmap.json")
    git(root, "commit", "-m", "start item-1")

    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    // The worker edited files but the process was killed before `finish`
    // committed them. The branch is still at its base, which is already an
    // ancestor of HEAD — that must never be read as "merged".
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const wip = 1\n")

    const result = await reconcile({ root })
    expect(result.ok).toBe(true)
    expect(result.unrecorded).toEqual([])
    expect(result.repaired).toEqual([])
    expect(result.reverted).toEqual([])
    expect(read(root, "docs/roadmap.json")).toContain('"in_progress"')
  })

  it("does not repair an untouched branch after the trunk moved", async () => {
    const root = tmpRepo()
    writeFileSync(path.join(root, "docs", "roadmap.json"), '{"features":[{"id":"item-1","status":"planned"}]}\n')
    git(root, "add", "docs/roadmap.json")
    git(root, "commit", "-m", "plan item-1")

    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    // Another stage merges into the trunk while this one is idle. The task
    // branch stays at its base and is therefore still "contained" in HEAD.
    writeFileSync(path.join(root, "docs", "CHANGELOG.md"), "# Changelog\n\n- another stage\n")
    git(root, "add", "-A")
    git(root, "commit", "-m", "docs: another stage")

    const listed = await status({ root })
    expect(listed.ok).toBe(true)
    if (!listed.ok) return
    expect(listed.unrecorded).toEqual([])
    expect(listed.repaired).toEqual([])
    expect(read(root, "docs/roadmap.json")).toContain('"planned"')
  })

  it("backfills the merge commit for an item merged before the SHA was recorded", async () => {
    const root = tmpRepo()
    writeFileSync(path.join(root, "docs", "roadmap.json"), '{"features":[{"id":"item-1","status":"planned"}]}\n')
    git(root, "add", "docs/roadmap.json")
    git(root, "commit", "-m", "plan item-1")

    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    git(started.info.directory, "add", "-A")
    git(started.info.directory, "commit", "-m", "feat(item-1): work")
    const tip = git(started.info.directory, "rev-parse", "HEAD")

    // Simulate an old build: the code is merged and the roadmap says merged,
    // but no merged_sha was recorded.
    git(root, "merge", "--ff-only", "task/item-1")
    writeFileSync(
      path.join(root, "docs", "roadmap.json"),
      '{"features":[{"id":"item-1","status":"merged","review":{"started_at":"2026-01-01T00:00:00.000Z","merged_at":"2026-01-01T00:00:00.000Z"}}]}\n',
    )

    const result = await reconcile({ root })
    expect(result.ok).toBe(true)
    // No staged proof exists, so reconcile refuses to fabricate a merge_sha.
    expect(result.proven).toEqual([])
    expect(result.warnings.join("\n")).toContain("no review verdict")
    const feature = JSON.parse(read(root, "docs/roadmap.json")).features[0]
    expect(feature.status).toBe("merged")
    expect(feature.review.merged_sha).toBeUndefined()
    // The branch tip is still the merge the item claims.
    expect(tip).toBe(git(root, "rev-parse", "HEAD"))
  })

  it("returns an item to in_progress when its recorded merge commit is not in HEAD", async () => {
    const root = tmpRepo()
    writeFileSync(path.join(root, "docs", "roadmap.json"), '{"features":[{"id":"item-1","status":"planned"}]}\n')
    git(root, "add", "docs/roadmap.json")
    git(root, "commit", "-m", "plan item-1")

    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    git(started.info.directory, "add", "-A")
    git(started.info.directory, "commit", "-m", "feat(item-1): work")

    writeFileSync(
      path.join(root, "docs", "roadmap.json"),
      '{"features":[{"id":"item-1","status":"merged","review":{"started_at":"2026-01-01T00:00:00.000Z","merged_at":"2026-01-01T00:00:00.000Z","merged_sha":"0000000000000000000000000000000000000001"}}]}\n',
    )

    const result = await reconcile({ root })
    expect(result.ok).toBe(true)
    expect(result.reverted).toEqual(["item-1"])
    const feature = JSON.parse(read(root, "docs/roadmap.json")).features[0]
    expect(feature.status).toBe("in_progress")
    expect(feature.notes).toContain("is not in HEAD")
  })

  it("returns a falsely merged item to in_progress when its branch carries no work", async () => {
    const root = tmpRepo()
    writeFileSync(
      path.join(root, "docs", "roadmap.json"),
      '{"features":[{"id":"item-1","status":"merged","review":{"started_at":"2026-01-01T00:00:00.000Z","merged_at":"2026-01-01T00:00:00.000Z"}}]}\n',
    )
    git(root, "add", "docs/roadmap.json")
    git(root, "commit", "-m", "false merge")

    const started = await startReviewed(root)
    expect(started.ok).toBe(true)

    const result = await reconcile({ root })
    expect(result.ok).toBe(true)
    expect(result.reverted).toEqual(["item-1"])
    const roadmap = read(root, "docs/roadmap.json")
    expect(roadmap).toContain('"in_progress"')
    expect(roadmap).toContain("Merge proof missing")
  })

  it("recovers the branch point from the reflog when an older worktree has no base SHA", async () => {
    const root = tmpRepo()
    writeFileSync(path.join(root, "docs", "roadmap.json"), '{"features":[{"id":"item-1","status":"in_progress"}]}\n')
    git(root, "add", "docs/roadmap.json")
    git(root, "commit", "-m", "start item-1")

    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    // Simulate a worktree created before `nocowboyBaseSha` existed.
    git(root, "config", "--unset", "branch.task/item-1.nocowboyBaseSha")

    const result = await reconcile({ root })
    expect(result.ok).toBe(true)
    expect(result.unrecorded).toEqual([])
    expect(result.repaired).toEqual([])
    expect(read(root, "docs/roadmap.json")).toContain('"in_progress"')
  })

  it("does not touch an unmerged branch", async () => {
    const root = tmpRepo()
    writeFileSync(path.join(root, "docs", "roadmap.json"), '{"features":[{"id":"item-1","status":"planned"}]}\n')
    git(root, "add", "docs/roadmap.json")
    git(root, "commit", "-m", "plan item-1")
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "x\n")
    git(started.info.directory, "add", "-A")
    git(started.info.directory, "commit", "-m", "work")

    const result = await reconcile({ root })
    expect(result.ok).toBe(true)
    expect(result.unrecorded).toEqual([])
    expect(read(root, "docs/roadmap.json")).toContain('"planned"')
  })
})

describe("merge state integrity", () => {
  it("records a merge-audit artifact and commits it with the merged status", async () => {
    const root = tmpRepo()
    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")

    const result = await finishReviewed(root, "item-1", { message: "feat(item-1): value" })
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const artifact = JSON.parse(read(root, "docs/attestations/merge-audits/item-1.json"))
    expect(artifact.version).toBe(MERGE_ARTIFACT_VERSION)
    expect(artifact.feature).toBe("item-1")
    expect(artifact.review.verdict).toBe("APPROVED")
    expect(artifact.review.reviewer.model).not.toBe(artifact.review.author.model)
    expect(artifact.review.ac[0].status).toBe("pass")
    expect(artifact.verify.commands[0].cmd).toBe("test -f feature.ts")
    expect(artifact.verify.commands[0].exit).toBe(0)
    expect(artifact.merge.branch).toBe("task/item-1")
    expect(artifact.merge.merged_sha).toBe(result.sha)
    // A fast-forward merge leaves HEAD exactly on the branch tip, so the
    // audited head IS the merged commit; the tree is that commit's tree.
    expect(artifact.merge.head).toBe(result.sha)
    expect(artifact.merge.tree).toBe(git(root, "rev-parse", `${result.sha}^{tree}`))
    // One proof chain: the reviewed, verified and merged tree are the same.
    expect(artifact.review.reviewed_tree).toBe(artifact.verify.tree)
    expect(artifact.verify.tree).toBe(artifact.merge.tree)
    expect(artifact.merge.checks.map((check: { name: string }) => check.name)).toEqual(
      expect.arrayContaining(["head-is-branch-tip", "branch-in-trunk-history", "tree-matches-branch", "trunk-clean-after-merge"]),
    )
    // The proof rides the same metadata commit as the status it authorizes.
    expect(Bun.spawnSync(["git", "ls-files", "--error-unmatch", "docs/attestations/merge-audits/item-1.json"], { cwd: root }).exitCode).toBe(0)
  })

  it("refuses a status-only merged write: no artifact, no transition, no commit", async () => {
    const root = tmpRepo()
    writeFileSync(
      path.join(root, "docs", "roadmap.json"),
      '{"features":[{"id":"item-1","status":"in_review","verify":["test -f feature.ts"],"review":{"started_at":"2026-01-01T00:00:00.000Z"}}]}\n',
    )
    git(root, "add", "docs/roadmap.json")
    git(root, "commit", "-m", "start item-1")

    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    // The branch carries real work, but it was never merged into the trunk.
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    git(started.info.directory, "add", "-A")
    git(started.info.directory, "commit", "-m", "feat(item-1): work")

    const before = git(root, "rev-parse", "HEAD")
    const refused = markFeatureMerged(root, "item-1")
    expect(refused.ok).toBe(false)
    expect(refused.error).toContain("complete proof")
    expect(git(root, "rev-parse", "HEAD")).toBe(before)
    expect(JSON.parse(read(root, "docs/roadmap.json")).features[0].status).toBe("in_review")
    expect(existsSync(mergeArtifactPath(root, "item-1"))).toBe(false)

    // The sidebar's direct "mark done" takes the same gate.
    const done = markFeatureDone(root, "item-1")
    expect(done.ok).toBe(false)
    expect(git(root, "rev-parse", "HEAD")).toBe(before)
  })

  function fullProof(root: string, id: string, overrides: { head?: string; tree?: string } = {}): MergeArtifact {
    const head = git(root, "rev-parse", "HEAD")
    const tree = git(root, "rev-parse", "HEAD^{tree}")
    return {
      version: MERGE_ARTIFACT_VERSION,
      feature: id,
      review: {
        verdict: "APPROVED",
        reviewer: { agent: "reviewer", model: "vendor-b/model" },
        author: { agent: "worker", model: "vendor-a/model" },
        reviewed_tree: overrides.tree ?? tree,
        ac: [{ id: "AC1", status: "pass", evidence: "proved by the stage tests" }],
        checks: [],
        at: "2026-01-01T00:00:00.000Z",
      },
      verify: {
        tree: overrides.tree ?? tree,
        commands: [{ cmd: "true", exit: 0, duration_ms: 1 }],
        at: "2026-01-01T00:00:00.000Z",
        source: "finish",
      },
      merge: {
        branch: `task/${id}`,
        merged_sha: head,
        head: overrides.head ?? head,
        tree: overrides.tree ?? tree,
        at: "2026-01-01T00:00:00.000Z",
        checks: [
          { name: "head-is-branch-tip", ok: true },
          { name: "branch-in-trunk-history", ok: true },
          { name: "tree-matches-branch", ok: true },
        ],
      },
    }
  }

  it("accepts merged only with a complete proof matching HEAD and the tree", () => {
    const root = tmpRepo()
    seedFeature(root, { status: "planned" })
    const head = git(root, "rev-parse", "HEAD")
    const tree = git(root, "rev-parse", "HEAD^{tree}")

    // No artifact: refused.
    expect(markFeatureMerged(root, "item-1").ok).toBe(false)

    // An artifact for a different HEAD cannot authorize this transition.
    const stale = writeMergeArtifact(root, fullProof(root, "item-1", { head: "0000000000000000000000000000000000000000" }))
    expect(stale.ok).toBe(true)
    const mismatch = markFeatureMerged(root, "item-1")
    expect(mismatch.ok).toBe(false)
    expect(mismatch.error).toContain("audited HEAD")

    // A proof whose merge tree differs from the trunk is stale; the writer
    // cannot know the real tree, so the transition is what refuses it.
    const staleTree = writeMergeArtifact(root, fullProof(root, "item-1", { tree: "0000000000000000000000000000000000000000" }))
    expect(staleTree.ok).toBe(true)
    const treeMismatch = markFeatureMerged(root, "item-1")
    expect(treeMismatch.ok).toBe(false)
    expect(treeMismatch.error).toContain("trunk tree")

    // The matching complete proof passes the transition.
    const matching = writeMergeArtifact(root, fullProof(root, "item-1"))
    expect(matching.ok).toBe(true)
    const merged = markFeatureMerged(root, "item-1", undefined, head)
    expect(merged.ok).toBe(true)
    expect(merged.changed).toBe(true)
    const feature = JSON.parse(read(root, "docs/roadmap.json")).features[0]
    expect(feature.status).toBe("merged")
    expect(feature.review.merged_sha).toBe(head)
  })

  it("fails closed on a version-1 artifact", () => {
    const root = tmpRepo()
    seedFeature(root, { status: "planned" })
    const head = git(root, "rev-parse", "HEAD")
    const tree = git(root, "rev-parse", "HEAD^{tree}")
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
    const refused = markFeatureMerged(root, "item-1", undefined, head)
    expect(refused.ok).toBe(false)
    expect(refused.error).toContain("version 1")
  })

  it("simulated metadata-only merge leaves the item in review and rolls the merge commit back", async () => {
    const root = tmpRepo()
    // A post-merge hook undoes the fast-forward, simulating the 1.24.0 failure:
    // the status was about to be written, but the branch content never reached
    // the trunk.
    git(root, "config", "core.hooksPath", ".git/hooks")
    mkdirSync(path.join(root, ".git", "hooks"), { recursive: true })
    const hook = path.join(root, ".git", "hooks", "post-merge")
    writeFileSync(hook, "#!/bin/sh\ngit reset --hard HEAD@{1}\n")
    chmodSync(hook, 0o755)

    const started = await startReviewed(root)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    writeFileSync(path.join(started.info.directory, "feature.ts"), "export const value = 1\n")
    writeFileSync(
      path.join(root, "docs", "roadmap.json"),
      '{"features":[{"id":"item-1","status":"in_review","verify":["test -f feature.ts"],"review":{"started_at":"2026-01-01T00:00:00.000Z"}}]}\n',
    )

    const result = await finishReviewed(root, "item-1", { message: "feat(item-1): value" })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.audit?.ok).toBe(false)
    expect(result.rolledBack).toBe(true)
    expect(result.error).toContain("trunk was rolled back")

    // The metadata-only claim never happened and the merge commit is gone.
    expect(JSON.parse(read(root, "docs/roadmap.json")).features[0].status).toBe("in_review")
    expect(existsSync(path.join(root, "feature.ts"))).toBe(false)
    expect(git(root, "log", "--oneline", "--max-count=10")).not.toContain("feat(item-1): value")
    expect(existsSync(mergeArtifactPath(root, "item-1"))).toBe(false)
    // The work itself survives for a retry.
    expect(existsSync(started.info.directory)).toBe(true)
    expect(Bun.spawnSync(["git", "show-ref", "--verify", "--quiet", "refs/heads/task/item-1"], { cwd: root }).exitCode).toBe(0)
  })
})

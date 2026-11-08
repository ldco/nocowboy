import { afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { approve, finish, review, start, worktreePath } from "@/nocowboy/roadmap/task-worktree"
import { hasApproval } from "@/nocowboy/roadmap/worker-session"
import { worktreeTree, writeReviewSection } from "@/nocowboy/roadmap/merge-artifact"
import * as RoadmapAudit from "@/nocowboy/roadmap/audit"

const roots: string[] = []

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`)
  }
  return new TextDecoder().decode(result.stdout).trim()
}

function tmpRepo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-lifecycle-"))
  roots.push(root)
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  mkdirSync(path.join(root, "docs"), { recursive: true })
  mkdirSync(path.join(root, "scripts"), { recursive: true })
  mkdirSync(path.join(root, "src", "old"), { recursive: true })
  writeFileSync(path.join(root, "README.md"), "initial\n")
  writeFileSync(path.join(root, ".gitignore"), ".nocowboy/\n")
  writeFileSync(path.join(root, "docs", "ROADMAP.md"), "# Roadmap\n")
  writeFileSync(path.join(root, "docs", "CHANGELOG.md"), "# Changelog\n")
  // The project's verifier: this fixture only proves the state machine, so the
  // verifier passes. The real PM4 verifier is exercised by the roadmap audit.
  writeFileSync(path.join(root, "scripts", "verify-roadmap.ts"), "process.exit(0)\n")
  // The project ships a docs generator: the harness must run it before the
  // metadata commit, or ROADMAP.md/CHANGELOG.md lag the audit.
  writeFileSync(
    path.join(root, "scripts", "generate-docs.ts"),
    'import { writeFileSync } from "node:fs"\nwriteFileSync("docs/ROADMAP.md", "# Roadmap\\n\\n<!-- generated -->\\n")\n',
  )
  writeFileSync(path.join(root, "src", "old", "Old.svelte"), "<div>old</div>\n")
  writeFileSync(
    path.join(root, "docs", "roadmap.json"),
    JSON.stringify(
      {
        features: [
          {
            id: "item-1",
            title: "Fixture item",
            status: "planned",
            verify: [{ type: "file", path: "./src/old/Old.svelte" }],
          },
        ],
      },
      null,
      2,
    ) + "\n",
  )
  git(root, "add", "-A")
  git(root, "commit", "-m", "seed fixture")
  return root
}

function read(root: string, file: string): string {
  return readFileSync(path.join(root, file), "utf8")
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("roadmap lifecycle — fixture conductor", () => {
  it("takes a planned item through worktree, review, rename-aware finish and audit to done", async () => {
    const root = tmpRepo()
    const started = await start({ root, id: "item-1" })
    expect(started.ok).toBe(true)
    if (!started.ok) return

    mkdirSync(path.join(started.info.directory, "src", "new"), { recursive: true })
    git(started.info.directory, "mv", "src/old/Old.svelte", "src/new/New.svelte")
    git(started.info.directory, "commit", "-m", "refactor(item-1): move Old to New")

    const reviewed = await review({ root, id: "item-1" })
    expect(reviewed.ok).toBe(true)
    expect(JSON.parse(read(root, "docs/roadmap.json")).features[0].status).toBe("in_review")

    // The reviewer records its structured verdict; approve and finish demand it.
    const tree = worktreeTree(worktreePath(root, "item-1"))
    expect(tree.ok).toBe(true)
    if (!tree.ok) return
    const verdict = writeReviewSection(root, "item-1", {
      verdict: "APPROVED",
      reviewer: { agent: "reviewer", model: "reviewer-vendor/model-b" },
      author: { agent: "worker", model: "worker-vendor/model-a" },
      reviewed_tree: tree.tree,
      ac: [{ id: "AC1", status: "pass", evidence: "the moved file exists at the new path" }],
      checks: [{ id: "ui", status: "pass", evidence: "the moved component renders unchanged" }],
      at: "2026-01-01T00:00:00.000Z",
    })
    expect(verdict.ok).toBe(true)
    const approved = await approve({ root, id: "item-1" })
    expect(approved.ok).toBe(true)
    expect(hasApproval(root, "item-1")).toBe(true)

    const finished = await finish({ root, id: "item-1" })
    expect(finished.ok).toBe(true)
    expect(hasApproval(root, "item-1")).toBe(false)
    if (!finished.ok) return
    const mergedItem = JSON.parse(read(root, "docs/roadmap.json")).features.find(
      (feature: { id: string }) => feature.id === "item-1",
    )
    expect(mergedItem.status).toBe("merged")
    // The move carried its proof: the old path no longer exists.
    expect(mergedItem.verify[0].path).toBe("./src/new/New.svelte")

    // The state machine is under test; the full report artifact is covered by
    // its own suite and would otherwise leave docs/audit/ untracked here.
    const audit = await RoadmapAudit.run({ root, scope: "all", fullReport: false })
    expect(audit.ok).toBe(true)
    expect(audit.promoted).toContain("item-1")
    const finishedArchive = JSON.parse(read(root, "docs/roadmap-finished.json"))
    const archived = finishedArchive.features.find((feature: { id: string }) => feature.id === "item-1")
    expect(archived.status).toBe("done")

    // The generated view moved with the JSON and the metadata commits left a clean tree.
    expect(read(root, "docs/ROADMAP.md")).toContain("generated")
    expect(git(root, "status", "--porcelain")).toBe("")
  })

  it("turns an audit failure into an ordered repair plan, not a forgotten note", async () => {
    const root = tmpRepo()
    writeFileSync(path.join(root, "docs", "roadmap.json"), JSON.stringify({ features: [] }, null, 2) + "\n")
    writeFileSync(
      path.join(root, "docs", "roadmap-finished.json"),
      JSON.stringify(
        {
          features: [
            {
              id: "old-item",
              title: "Old surface",
              status: "done",
              verify: [{ type: "cmd", command: "false" }],
            },
          ],
        },
        null,
        2,
      ) + "\n",
    )
    // The project verifier reports the failed directive and the feature id.
    writeFileSync(
      path.join(root, "scripts", "verify-roadmap.ts"),
      "console.log('  Old surface [v1.0.0]\\n    ❌ cmd false\\nFAIL old-item')\nprocess.exit(1)\n",
    )
    git(root, "add", "-A")
    git(root, "commit", "-m", "seed a failing done feature")

    const audit = await RoadmapAudit.run({ root, scope: "all", fullReport: false })
    expect(audit.ok).toBe(false)
    expect(audit.reopened).toContain("old-item")
    const item = JSON.parse(read(root, "docs/roadmap.json")).features.find(
      (feature: { id: string }) => feature.id === "old-item",
    )
    expect(item.status).toBe("in_progress")
    expect(item.remediation.attempts).toBe(1)
    // `cmd false` carries no test/type/build evidence, so the router fails OPEN
    // to the full diagnosis rather than guessing a short route.
    expect(item.remediation.agents).toEqual(["architect", "planner", "worker", "reviewer"])
    expect(item.remediation.failed[0].target).toBe("false")
    expect(item.notes).toContain("re-opened for a fix")
    expect(read(root, "docs/ROADMAP.md")).toContain("generated")
    expect(git(root, "status", "--porcelain")).toBe("")
  })
})

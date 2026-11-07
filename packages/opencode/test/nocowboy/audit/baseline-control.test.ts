import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  AUDIT_BASELINES,
  createBaseline,
  loadBaseline,
  type AuditBaseline,
} from "../../../src/nocowboy/audit/baseline"
import { runBaselineCommand, type BaselineIO } from "../../../src/nocowboy/audit/baseline-command"
import { loadBaselineNotes } from "../../../src/nocowboy/audit/baseline-notes"
import type { AuditFinding } from "../../../src/nocowboy/audit/finding"
import { resolveRepositoryAuthority } from "../../../src/nocowboy/audit/repository"
import { finding } from "./fixtures"

const roots: string[] = []

afterEach(() => {
  process.exitCode = 0
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempRoot(prefix = "audit-baseline-"): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

function io(): { sink: BaselineIO; out: string[]; err: string[] } {
  const out: string[] = []
  const err: string[] = []
  return { sink: { out: (text) => out.push(text), err: (text) => err.push(text) }, out, err }
}

function touch(root: string, path: string): void {
  const full = join(root, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, "export const x = 1\n", "utf-8")
}

function baselinePath(root: string, kind: keyof typeof AUDIT_BASELINES = "graph"): string {
  return join(root, AUDIT_BASELINES[kind])
}

/** The reviewed annotations are mandatory; a temp root needs its own store. */
function writeNotes(root: string, overrides: Record<string, unknown> = {}): string {
  const path = join(root, "scripts/audit-baseline-notes.json")
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(
    path,
    JSON.stringify(
      {
        version: 1,
        defaults: { owner: "test-owner", reason: "legacy fixture entry", expires: "2027-01-01", introduced: "2026-01-01" },
        rules: {},
        paths: {},
        ids: {},
        updates: [],
        prunes: [],
        ...overrides,
      },
      null,
      2,
    ) + "\n",
    "utf-8",
  )
  return path
}

function writeInitial(path: string, findings: readonly AuditFinding[]): AuditBaseline {
  const baseline = createBaseline(findings)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(baseline, null, 2) + "\n", "utf-8")
  return baseline
}

describe("audit baseline --update is a union", () => {
  test("adds new ids and preserves entries for files absent from the scan root", async () => {
    const root = tempRoot()
    const old = finding({ ruleId: "graph/dead-exports", path: "src/old.ts", symbol: "old" })
    const packaging = finding({
      ruleId: "graph/dead-exports",
      path: "packaging/mcp-servers/git/src/prompts.ts",
      symbol: "prompts",
    })
    const fresh = finding({ ruleId: "graph/dead-exports", path: "src/fresh.ts", symbol: "fresh" })
    touch(root, "src/old.ts")
    touch(root, "src/fresh.ts")
    writeNotes(root)
    writeInitial(baselinePath(root), [old, packaging])

    const { sink, out } = io()
    const code = await runBaselineCommand(
      { root, kinds: ["graph"], update: true, reason: "test growth" },
      sink,
      { scan: async () => [fresh] },
    )

    expect(code).toBe(0)
    const after = loadBaseline(baselinePath(root))
    expect(after.findings.map((entry) => entry.id).sort()).toEqual([old.id, packaging.id, fresh.id].sort())
    expect(out.join("\n")).toContain("added 1")
    expect(out.join("\n")).toContain("preserved 2")
  })

  test("prune without ids removes fixed entries but never entries whose file is absent", async () => {
    const root = tempRoot()
    const fixed = finding({ ruleId: "graph/dead-exports", path: "src/fixed.ts", symbol: "fixed" })
    const invisible = finding({
      ruleId: "graph/dead-exports",
      path: "packaging/mcp-servers/git/src/prompts.ts",
      symbol: "prompts",
    })
    touch(root, "src/fixed.ts")
    writeNotes(root)
    writeInitial(baselinePath(root), [fixed, invisible])

    const { sink } = io()
    const code = await runBaselineCommand(
      { root, kinds: ["graph"], prune: true },
      sink,
      { scan: async () => [] },
    )

    expect(code).toBe(0)
    const after = loadBaseline(baselinePath(root))
    expect(after.findings.map((entry) => entry.id)).toEqual([invisible.id])
  })
})

describe("audit baseline --prune", () => {
  test("removes only explicitly listed ids and reports them", async () => {
    const root = tempRoot()
    const keep = finding({ ruleId: "graph/dead-exports", path: "src/keep.ts", symbol: "keep" })
    const drop = finding({ ruleId: "graph/dead-exports", path: "src/drop.ts", symbol: "drop" })
    const other = finding({ ruleId: "graph/dead-exports", path: "src/other.ts", symbol: "other" })
    for (const path of ["src/keep.ts", "src/drop.ts", "src/other.ts"]) touch(root, path)
    writeNotes(root)
    writeInitial(baselinePath(root), [keep, drop, other])

    const { sink, out } = io()
    const code = await runBaselineCommand(
      { root, kinds: ["graph"], prune: true, ids: [drop.id] },
      sink,
      { scan: async () => [keep, other] },
    )

    expect(code).toBe(0)
    const after = loadBaseline(baselinePath(root))
    expect(after.findings.map((entry) => entry.id).sort()).toEqual([keep.id, other.id].sort())
    expect(out.join("\n")).toContain(`removed: ${drop.id}`)
    expect(out.join("\n")).not.toContain(`removed: ${keep.id}`)
  })

  test("records every pruned id and the reason in the notes store", async () => {
    const root = tempRoot()
    const dropped = finding({ ruleId: "graph/dead-exports", path: "src/dropped.ts", symbol: "dropped" })
    touch(root, "src/dropped.ts")
    const notesPath = writeNotes(root)
    writeInitial(baselinePath(root), [dropped])

    const { sink } = io()
    const code = await runBaselineCommand(
      {
        root,
        kinds: ["graph"],
        prune: true,
        reason: "precision: a member of a used namespace is reachable through it",
      },
      sink,
      { scan: async () => [] },
    )

    expect(code).toBe(0)
    const notes = loadBaselineNotes(notesPath)
    expect(notes.prunes).toHaveLength(1)
    expect(notes.prunes[0]!.kind).toBe("graph")
    expect(notes.prunes[0]!.reason).toContain("namespace")
    expect(notes.prunes[0]!.removed).toEqual([dropped.id])
  })

  test("refuses to prune an id the scan still reports", async () => {
    const root = tempRoot()
    const live = finding({ ruleId: "graph/dead-exports", path: "src/live.ts", symbol: "live" })
    touch(root, "src/live.ts")
    writeNotes(root)
    writeInitial(baselinePath(root), [live])

    const { sink, err } = io()
    const code = await runBaselineCommand(
      { root, kinds: ["graph"], prune: true, ids: [live.id] },
      sink,
      { scan: async () => [live] },
    )

    expect(code).toBe(1)
    expect(err.join("\n")).toContain("still reports it")
    expect(loadBaseline(baselinePath(root)).findings.map((entry) => entry.id)).toEqual([live.id])
  })
})

describe("audit baseline authority", () => {
  function initRepo(): { repo: string; linked: string } {
    const repo = tempRoot("audit-trunk-")
    const git = (args: string[], cwd = repo) => execFileSync("git", args, { cwd, encoding: "utf-8" })
    git(["init", "-b", "main"])
    git(["config", "user.email", "test@example.com"])
    git(["config", "user.name", "Test"])
    writeFileSync(join(repo, ".gitignore"), "packaging/\n", "utf-8")
    writeFileSync(join(repo, "README.md"), "trunk\n", "utf-8")
    git(["add", "."])
    git(["commit", "-m", "init"])
    // An ignored source root that only the trunk has: a linked worktree never
    // checks it out, which is exactly the 1.23.0 failure.
    touch(repo, "packaging/mcp-servers/git/src/index.ts")
    const linked = join(tempRoot("audit-linked-"), "wt")
    git(["worktree", "add", "-b", "task/test", linked])
    return { repo: realpathSync(repo), linked: realpathSync(linked) }
  }

  test("detects a linked worktree, names the trunk and the source roots it cannot see", () => {
    const { repo, linked } = initRepo()
    const authority = resolveRepositoryAuthority(linked)
    expect(authority.linkedWorktree).toBe(true)
    expect(authority.trunk).toBe(repo)
    expect(authority.untrackedRoots).toContain("packaging/mcp-servers")
  })

  test("refuses to run in a linked worktree before scanning", async () => {
    const { linked } = initRepo()
    const { sink, err } = io()
    let scanned = false
    const code = await runBaselineCommand(
      { root: linked, kinds: ["graph"], check: true },
      sink,
      {
        scan: async () => {
          scanned = true
          return []
        },
      },
    )

    expect(code).toBe(1)
    expect(scanned).toBe(false)
    expect(err.join("\n")).toContain("linked worktree")
    expect(err.join("\n")).toContain("packaging/mcp-servers")
  })

  test("allows a linked worktree once its ignored source roots are materialized", async () => {
    const { linked } = initRepo()
    // Materialize the ignored root the trunk has; now the worktree describes
    // the same tree and a complete scan is safe.
    mkdirSync(join(linked, "packaging/mcp-servers/git/src"), { recursive: true })
    writeFileSync(join(linked, "packaging/mcp-servers/git/src/index.ts"), "export const x = 1\n", "utf-8")
    writeNotes(linked)
    const { sink, err } = io()
    let scanned = false
    const code = await runBaselineCommand(
      { root: linked, kinds: ["graph"], check: true },
      sink,
      {
        scan: async () => {
          scanned = true
          return []
        },
      },
    )

    expect(err.join("\n")).toBe("")
    expect(scanned).toBe(true)
    expect(code).toBe(0)
  })

  test("an explicit trunk root is a legitimate trunk run", async () => {
    const { repo } = initRepo()
    const output = tempRoot("audit-output-")
    writeNotes(output)
    const { sink, err } = io()
    const code = await runBaselineCommand(
      { root: repo, outputRoot: output, kinds: ["graph"], check: true },
      sink,
      { scan: async () => [] },
    )
    expect(err.join("\n")).toBe("")
    expect(code).toBe(0)
  })

  test("a non-repository root (temporary test tree) is allowed", () => {
    const root = tempRoot()
    const authority = resolveRepositoryAuthority(root)
    expect(authority.linkedWorktree).toBe(false)
    expect(authority.untrackedRoots).toEqual([])
  })
})

describe("audit baseline notes prune kinds", () => {
  test("accepts a structure prune", () => {
    const root = tempRoot()
    const path = writeNotes(root, {
      prunes: [
        {
          at: "2026-11-07T00:00:00.000Z",
          kind: "structure",
          reason: "structure entries no longer occur after the 1.25.0 rebase",
          removed: ["af_structure_dead"],
        },
      ],
    })
    const notes = loadBaselineNotes(path)
    expect(notes.prunes).toHaveLength(1)
    expect(notes.prunes[0]!.kind).toBe("structure")
  })

  test("rejects an unknown prune kind", () => {
    const root = tempRoot()
    const path = writeNotes(root, {
      prunes: [{ at: "2026-11-07T00:00:00.000Z", kind: "nonsense", reason: "x", removed: [] }],
    })
    expect(() => loadBaselineNotes(path)).toThrow("prunes[0].kind")
  })
})

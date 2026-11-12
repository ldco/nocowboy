// Workspace lease: the trunk belongs to an active roadmap run.
//
// The second-instance cases are real child processes: the lease is a
// cross-process flock, so a test that shares one process could not prove the
// guarantee. Waits poll with a short deadline instead of sleeping on a fixed
// clock; the stale window is minutes long, so a passing acquire after a kill
// proves the dead-owner path (pid + boot id), not the timeout.

import { afterEach, describe, expect, it } from "bun:test"
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import { mkdtempSync, rmSync } from "node:fs"
import { hostname, tmpdir } from "node:os"
import path from "node:path"
import { Flock } from "@nocowboy/core/util/flock"
import * as WorkspaceLease from "@/nocowboy/workspace/lease"
import { isAllowedTrunkPath } from "@/nocowboy/roadmap/metadata"

const pkgRoot = path.resolve(import.meta.dir, "../..")
const worker = path.join(import.meta.dir, "../fixture/workspace-lease-worker.ts")
const stateDir = mkdtempSync(path.join(tmpdir(), "workspace-lease-state-"))
Flock.setGlobal({ state: stateDir })

const roots: string[] = []
const children: ChildProcess[] = []

afterEach(async () => {
  for (const proc of children.splice(0)) {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL")
  }
  for (const root of roots.splice(0)) {
    await WorkspaceLease.release(root).catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  }
  WorkspaceLease.resetForTests()
})

function git(root: string, ...args: string[]) {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
}

function repo(): string {
  const root = mkdtempSync(path.join(tmpdir(), "workspace-lease-"))
  roots.push(root)
  execFileSync("git", ["init", "-q", "-b", "main", root])
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  fs.mkdirSync(path.join(root, "src"), { recursive: true })
  fs.mkdirSync(path.join(root, "docs"), { recursive: true })
  fs.writeFileSync(path.join(root, "src", "a.ts"), "export const a = 1\n")
  fs.writeFileSync(path.join(root, "docs", "roadmap.json"), '{"features":[]}\n')
  git(root, "add", "-A")
  git(root, "commit", "-qm", "init")
  return root
}

function launch(msg: {
  mode: "hold" | "try" | "peek"
  root: string
  sessionID: string
  runId?: string
}): { proc: ChildProcess; ready: Promise<any> } {
  const proc = spawn(process.execPath, [worker, JSON.stringify(msg)], {
    cwd: pkgRoot,
    env: { ...process.env, FLOCK_STATE: stateDir },
    stdio: ["ignore", "pipe", "pipe"],
  })
  children.push(proc)
  let buffer = ""
  let stderr = ""
  proc.stderr?.on("data", (data) => (stderr += String(data)))
  const ready = new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`worker did not answer in 10s: ${buffer}${stderr}`)), 10_000)
    proc.stdout?.on("data", (data) => {
      buffer += String(data)
      const line = buffer.indexOf("\n")
      if (line < 0) return
      clearTimeout(timer)
      try {
        resolve(JSON.parse(buffer.slice(0, line)))
      } catch (error) {
        reject(error)
      }
    })
    proc.once("exit", (code) => {
      clearTimeout(timer)
      reject(new Error(`worker exited before answering (code ${code}): ${stderr}`))
    })
  })
  return { proc, ready }
}

async function stop(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return
  const closed = new Promise<void>((resolve) => proc.once("close", () => resolve()))
  proc.kill("SIGKILL")
  await closed
}

async function caught(fn: () => Promise<unknown> | unknown): Promise<any> {
  try {
    await fn()
  } catch (error) {
    return error
  }
  throw new Error("expected the call to be refused, but it succeeded")
}

function gate(
  root: string,
  tool: string,
  args: Record<string, unknown>,
  sessionID = "contender",
  directory = root,
) {
  WorkspaceLease.assertToolAllowed({ root, sessionID, tool, args, directory })
}

async function pollAcquire(root: string, sessionID: string, deadlineMs = 3_000) {
  const stopAt = Date.now() + deadlineMs
  let last: unknown
  while (Date.now() < stopAt) {
    try {
      const lease = await WorkspaceLease.acquire({ root, sessionID })
      return lease
    } catch (error) {
      last = error
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  throw last instanceof Error ? last : new Error("acquire never succeeded")
}

describe("workspace lease", () => {
  it("refuses a second process with a typed WorkspaceLocked and keeps read-only working", async () => {
    const root = repo()
    const holder = launch({ mode: "hold", root, sessionID: "holder-session", runId: "run-1" })
    const ready = await holder.ready
    expect(ready.ok).toBe(true)

    const error = await caught(() =>
      WorkspaceLease.acquire({ root, sessionID: "second-process", runId: "run-2" }),
    )
    expect(error.code).toBe("workspace_locked")
    expect(error.owner.sessionID).toBe("holder-session")
    expect(error.owner.runId).toBe("run-1")
    expect(error.message).toContain("owner session holder-session")

    const view = WorkspaceLease.peek(root)
    expect(view.held).toBe(true)
    expect(view.ours).toBe(false)
    expect(view.owner?.sessionID).toBe("holder-session")

    // A second instance reads the same owner/read-only state for its UI.
    const peeker = launch({ mode: "peek", root, sessionID: "viewer" })
    const seen = await peeker.ready
    expect(seen.held).toBe(true)
    expect(seen.ours).toBe(false)
    expect(seen.owner.sessionID).toBe("holder-session")
    await stop(peeker.proc)

    // Regression: a ghost metadata file with a dead pid must not clear a live
    // lease. The lock directory is the authority; metadata only names an owner.
    const ghostMeta = path.join(root, ".git", "nocowboy-state", "workspace-lease.json")
    fs.mkdirSync(path.dirname(ghostMeta), { recursive: true })
    fs.writeFileSync(
      ghostMeta,
      JSON.stringify({ sessionID: "ghost", pid: 999_999, host: "", bootId: "", since: "old", heartbeatAt: "old" }),
    )
    expect(WorkspaceLease.peek(root).held).toBe(true)
    expect(await caught(() => gate(root, "edit", { filePath: path.join(root, "src", "a.ts") }))).toMatchObject({
      code: "workspace_locked",
    })

    // The mutation matrix: every write is refused, reads and read-only commands pass.
    for (const tool of ["write", "edit", "apply_patch", "search_replace", "completion_audit"]) {
      const refused = await caught(() => gate(root, tool, { filePath: path.join(root, "src", "a.ts") }))
      expect(refused.code).toBe("workspace_locked")
    }
    for (const action of ["start", "finish", "abort", "queue"]) {
      const refused = await caught(() => gate(root, "worktree", { action, id: "item" }))
      expect(refused.code).toBe("workspace_locked")
    }
    expect(await caught(() => gate(root, "bash", { command: "rm -rf src" }))).toMatchObject({
      code: "workspace_locked",
    })
    // Unknown commands count as writes.
    expect(await caught(() => gate(root, "bash", { command: "pnpm install" }))).toMatchObject({
      code: "workspace_locked",
    })
    // A worker without a directory would write the trunk.
    expect(await caught(() => gate(root, "task", { subagent_type: "worker" }))).toMatchObject({
      code: "workspace_locked",
    })
    // The refusal names the argument that fixes it instead of leaving the
    // conductor to guess (2026-11-12, DOC-03/SEC-01 resume).
    expect((await caught(() => gate(root, "task", { subagent_type: "worker" }))).message).toContain(
      path.join(".nocowboy", "worktrees", "<item>"),
    )
    // background_process `start` is a mutating command; the other actions only
    // inspect or signal this session's own processes.
    expect(
      await caught(() => gate(root, "background_process", { action: "start", command: "bun run dev" })),
    ).toMatchObject({ code: "workspace_locked" })
    for (const action of ["list", "status", "logs", "stop", "restart"]) {
      gate(root, "background_process", { action, id: "bgp-1" })
    }

    // Read-only tools are not gated at all.
    for (const tool of ["read", "grep", "glob"]) gate(root, tool, { filePath: path.join(root, "src", "a.ts") })
    // Read-only bash and worktree status pass.
    gate(root, "bash", { command: "git status --short" })
    gate(root, "bash", { command: "bun run typecheck" })
    gate(root, "worktree", { action: "status" })
    // A read-only agent may be spawned without a directory.
    gate(root, "task", { subagent_type: "architect" })

    await stop(holder.proc)
    const lease = await pollAcquire(root, "after-crash")
    expect(lease.owner.sessionID).toBe("after-crash")
  }, 30_000)

  it("clears metadata left by a dead owner and lets a mutation through", async () => {
    const root = repo()
    const meta = path.join(root, ".git", "nocowboy-state", "workspace-lease.json")
    fs.mkdirSync(path.dirname(meta), { recursive: true })
    fs.writeFileSync(
      meta,
      JSON.stringify({
        sessionID: "dead-run",
        pid: 999_999,
        host: hostname(),
        bootId: "",
        since: "2026-11-09T12:14:32.493Z",
        heartbeatAt: "2026-11-09T12:14:32.493Z",
      }),
    )

    // No flock is held, so the recorded owner is the only thing claiming a run.
    expect(WorkspaceLease.peek(root)).toMatchObject({ held: false, ours: false })
    expect(fs.existsSync(meta)).toBe(false)
    // A dead owner's leftover metadata never blocks a write (it never granted
    // authority either): the gate consults the lock directory, and it is free.
    gate(root, "edit", { filePath: path.join(root, "src", "a.ts") }, "stranger")

    // The async view takes the same path.
    fs.writeFileSync(meta, JSON.stringify({ sessionID: "dead-run", pid: 999_999, host: hostname(), since: "old" }))
    expect(await WorkspaceLease.status(root)).toMatchObject({ held: false, ours: false })
    expect(fs.existsSync(meta)).toBe(false)
  })

  it("names a dead recorded owner instead of claiming an active run", async () => {
    const root = repo()
    const meta = path.join(root, ".git", "nocowboy-state", "workspace-lease.json")
    fs.mkdirSync(path.dirname(meta), { recursive: true })
    fs.writeFileSync(meta, JSON.stringify({ sessionID: "dead-run", pid: 999_999, host: hostname(), since: "old" }))

    // The flock itself is held (by this live test process) while the workspace
    // metadata names a dead pid. The refusal must not send a human to stop a
    // run that does not exist — that is what the field report hit.
    const key = WorkspaceLease.lockKey(root)
    expect(key).toBeDefined()
    const flock = await Flock.tryAcquire(key as string, { staleMs: 60_000 })
    expect(flock).toBeDefined()
    try {
      const error = await caught(() => gate(root, "edit", { filePath: path.join(root, "src", "a.ts") }, "stranger"))
      expect(error.message).not.toContain("active roadmap run")
      expect(error.message).toContain("recorded owner is gone")
    } finally {
      await flock?.release()
    }
  })

  it("releases the flock when the owner dies and ignores stale metadata", async () => {
    const root = repo()
    const holder = launch({ mode: "hold", root, sessionID: "crashed-owner", runId: "run-crash" })
    await holder.ready

    // Stale metadata that must never block a new run or allow two owners.
    const meta = path.join(root, ".git", "nocowboy-state", "workspace-lease.json")
    fs.mkdirSync(path.dirname(meta), { recursive: true })
    fs.writeFileSync(meta, JSON.stringify({ sessionID: "ghost", pid: 999_999, host: "", since: "old" }))

    await stop(holder.proc)
    const lease = await pollAcquire(root, "new-owner")
    expect(lease.owner.sessionID).toBe("new-owner")

    // The recovered lease is exclusive: a second process is still refused.
    const second = launch({ mode: "try", root, sessionID: "other" })
    const result = await second.ready
    expect(result.ok).toBe(false)
    expect(result.code).toBe("workspace_locked")
    await lease.release()
  }, 30_000)

  it("confines a subagent to its item worktree and refuses a worker without one", async () => {
    const root = repo()
    const lease = await WorkspaceLease.acquire({ root, sessionID: "owner" })
    const worktree = path.join(root, ".nocowboy", "worktrees", "item-1")
    fs.mkdirSync(worktree, { recursive: true })

    // The owner writes the trunk.
    gate(root, "edit", { filePath: path.join(root, "src", "a.ts") }, "owner")
    // A session that is not part of the run does not.
    expect(await caught(() => gate(root, "write", { filePath: path.join(root, "src", "a.ts") }, "stranger"))).toMatchObject({
      code: "workspace_locked",
    })

    WorkspaceLease.registerSubagent("child-1", worktree)
    // Inside its worktree: allowed.
    gate(root, "edit", { filePath: path.join(worktree, "src", "a.ts") }, "child-1", worktree)
    gate(
      root,
      "apply_patch",
      { patchText: "*** Begin Patch\n*** Update File: src/a.ts\n*** End Patch" },
      "child-1",
      worktree,
    )
    // Outside it, including the trunk: refused.
    expect(await caught(() => gate(root, "edit", { filePath: path.join(root, "src", "a.ts") }, "child-1"))).toMatchObject({
      code: "workspace_locked",
    })
    expect(await caught(() => gate(root, "apply_patch", { patchText: "*** Begin Patch\n*** Update File: /etc/passwd\n*** End Patch" }, "child-1", worktree))).toMatchObject({
      code: "workspace_locked",
    })
    // A mutating bash command carries no paths to prove, so its confinement is
    // the cwd the child was given: the worktree protocol runs tests, builds and
    // commits through it. The same command from another directory is refused,
    // and an unregistered session cannot use the worktree at all.
    gate(root, "bash", { command: "bun run script/test-runner.ts" }, "child-1", worktree)
    gate(root, "bash", { command: "git add -A && git commit -m x" }, "child-1", path.join(worktree, "src"))
    expect(await caught(() => gate(root, "bash", { command: "rm -rf src" }, "child-1", root))).toMatchObject({
      code: "workspace_locked",
    })
    expect(await caught(() => gate(root, "bash", { command: "bun install" }, "stranger", worktree))).toMatchObject({
      code: "workspace_locked",
    })
    // Read-only bash still passes for the child.
    gate(root, "bash", { command: "git status --short" }, "child-1", worktree)
    // A write whose path cannot be parsed is refused for the same reason.
    expect(await caught(() => gate(root, "write", { filePath: "" }, "child-1", worktree))).toMatchObject({
      code: "workspace_locked",
    })
    // A second process confined to its own item worktree may write there: the
    // trunk is what the lease protects.
    const otherWorktree = path.join(root, ".nocowboy", "worktrees", "item-2")
    fs.mkdirSync(otherWorktree, { recursive: true })
    gate(root, "edit", { filePath: path.join(otherWorktree, "src", "b.ts") }, "second-instance", otherWorktree)
    // A worker without a directory is refused even for the owner; a directory
    // outside the task-worktree root is refused too.
    expect(await caught(() => gate(root, "task", { subagent_type: "worker" }, "owner"))).toMatchObject({
      code: "workspace_locked",
    })
    expect(await caught(() => gate(root, "task", { subagent_type: "worker", directory: root }, "owner"))).toMatchObject({
      code: "workspace_locked",
    })
    gate(root, "task", { subagent_type: "worker", directory: worktree }, "owner")
    await lease.release()
  })

  it("confines command tools to the subagent worktree and refuses provable escapes", async () => {
    const root = repo()
    const lease = await WorkspaceLease.acquire({ root, sessionID: "owner" })
    const worktree = path.join(root, ".nocowboy", "worktrees", "item-1")
    const src = path.join(worktree, "src")
    fs.mkdirSync(src, { recursive: true })
    WorkspaceLease.registerSubagent("child-1", worktree)

    // Inside its own worktree the worktree protocol itself runs through bash:
    // `rm`/`mkdir`/`git add` must pass, or the worker cannot clean up, build or
    // commit.
    for (const command of ["rm -rf .tmp-*", "mkdir -p out", "git add -A", "git commit -m x", "bun run test"]) {
      gate(root, "bash", { command }, "child-1", worktree)
    }
    gate(root, "bash", { command: "git add -A", workdir: "src" }, "child-1", worktree)
    // An absolute path is allowed when it resolves inside the worktree.
    gate(root, "bash", { command: `rm -rf ${path.join(worktree, ".tmp-x")}` }, "child-1", worktree)
    gate(root, "bash", { command: `cd ${src} && git add -A` }, "child-1", worktree)

    // The isolation root is `workdir` ?? the instance directory: a workdir in
    // the trunk is refused even though the command itself looks local.
    expect(
      await caught(() => gate(root, "bash", { command: "rm -rf src", workdir: root }, "child-1", worktree)),
    ).toMatchObject({ code: "workspace_locked" })
    expect(
      await caught(() => gate(root, "bash", { command: "rm -rf src", workdir: path.join(root, "src") }, "child-1", worktree)),
    ).toMatchObject({ code: "workspace_locked" })
    // An absolute argument outside the worktree is refused...
    expect(
      await caught(() => gate(root, "bash", { command: `rm -rf ${path.join(root, "src")}` }, "child-1", worktree)),
    ).toMatchObject({ code: "workspace_locked" })
    // ...and so is a `cd` that leaves it, absolute or relative.
    expect(
      await caught(() => gate(root, "bash", { command: `cd ${root} && rm -rf src` }, "child-1", worktree)),
    ).toMatchObject({ code: "workspace_locked" })
    expect(
      await caught(() => gate(root, "bash", { command: "cd .. && rm -rf item-2" }, "child-1", worktree)),
    ).toMatchObject({ code: "workspace_locked" })

    // background_process `start` takes the same rule as a mutating command.
    expect(
      await caught(() =>
        gate(root, "background_process", { action: "start", command: "bun run dev", workdir: root }, "child-1", worktree),
      ),
    ).toMatchObject({ code: "workspace_locked" })
    expect(
      await caught(() =>
        gate(
          root,
          "background_process",
          { action: "start", command: `rm -rf ${path.join(root, "src")}`, workdir: worktree },
          "child-1",
          worktree,
        ),
      ),
    ).toMatchObject({ code: "workspace_locked" })
    gate(root, "background_process", { action: "start", command: "bun run dev" }, "child-1", worktree)
    gate(root, "background_process", { action: "start", command: "bun run dev", workdir: "src" }, "child-1", worktree)
    for (const action of ["list", "status", "logs", "stop", "restart"]) {
      gate(root, "background_process", { action, id: "bgp-1" }, "child-1", worktree)
    }
    // Started from the trunk directory, the same start is refused and the
    // read-only actions still pass.
    expect(
      await caught(() => gate(root, "background_process", { action: "start", command: "bun run dev" }, "child-1", root)),
    ).toMatchObject({ code: "workspace_locked" })
    for (const action of ["list", "status", "logs", "stop", "restart"]) {
      gate(root, "background_process", { action, id: "bgp-1" }, "child-1", root)
    }
    await lease.release()
  })

  it("classifies write-hiding command forms as mutating and confines them", async () => {
    const root = repo()
    const lease = await WorkspaceLease.acquire({ root, sessionID: "owner" })
    const worktree = path.join(root, ".nocowboy", "worktrees", "item-1")
    fs.mkdirSync(worktree, { recursive: true })
    WorkspaceLease.registerSubagent("child-1", worktree)

    // `find` that executes or deletes is a write with a read-only-looking name:
    // classified mutating, refused for a session that is not part of the run.
    for (const command of ["find . -exec rm {} \;", "find . -delete", "find . -execdir rm {} \;", "find . -ok rm {} \;"]) {
      expect(WorkspaceLease.isReadOnlyCommand(command)).toBe(false)
      expect(await caught(() => gate(root, "bash", { command }, "stranger", worktree))).toMatchObject({
        code: "workspace_locked",
      })
    }
    // Negative control: a plain walk is a read and passes for anyone.
    for (const command of ["find . -name '*.ts' -print", "find . -type f -maxdepth 2"]) {
      expect(WorkspaceLease.isReadOnlyCommand(command)).toBe(true)
      gate(root, "bash", { command }, "stranger", worktree)
    }

    // A redirect through a descriptor prefix (`2>`) is a write whose target is
    // judged like any other; attached to the word, it is the same redirect.
    // The target is the trunk here, not /tmp: whether /tmp counts as an escape
    // depends on where the checkout lives, and this case must not.
    const trunkOut = path.join(root, "src", "outside.log")
    for (const command of [`echo hi 2>${trunkOut}`, `echo hi>${trunkOut}`, `echo hi 2>${trunkOut}.1`]) {
      expect(WorkspaceLease.isReadOnlyCommand(command)).toBe(false)
      expect(await caught(() => gate(root, "bash", { command }, "child-1", worktree))).toMatchObject({
        code: "workspace_locked",
      })
    }
    // Negative controls: descriptor duplication and a quoted `>` are not writes,
    // and a redirect inside the worktree is allowed.
    for (const command of ["echo hi 2>&1", "echo 'a > b'", "echo hi > /dev/null"]) {
      expect(WorkspaceLease.isReadOnlyCommand(command)).toBe(true)
      gate(root, "bash", { command }, "stranger", worktree)
    }
    gate(root, "bash", { command: `echo hi > ${path.join(worktree, "out")}` }, "child-1", worktree)

    // A global git config lives outside every worktree and is refused; the
    // read-only query and the repository-local write are not escapes.
    expect(await caught(() => gate(root, "bash", { command: "git config --global user.name x" }, "child-1", worktree))).toMatchObject(
      { code: "workspace_locked" },
    )
    expect(
      await caught(() => gate(root, "bash", { command: "git config --system core.pager cat" }, "child-1", worktree)),
    ).toMatchObject({ code: "workspace_locked" })
    gate(root, "bash", { command: "git config --global --get user.name" }, "child-1", worktree)
    gate(root, "bash", { command: "git config --local user.name x" }, "child-1", worktree)

    // Device nodes are not workspace files: `dd` reading /dev/zero inside the
    // worktree passes, writing a file outside does not. The outside target is
    // the trunk, so the case does not depend on where the checkout lives.
    gate(root, "bash", { command: "dd if=/dev/zero of=.tmp-zeros bs=1k count=1" }, "child-1", worktree)
    expect(
      await caught(() =>
        gate(root, "bash", { command: `dd if=/dev/zero of=${path.join(root, "src", "zeros")}` }, "child-1", worktree),
      ),
    ).toMatchObject({ code: "workspace_locked" })

    // The same mutating forms are allowed inside the worktree: the rule is the
    // root and the targets, not the command name.
    gate(root, "bash", { command: "find . -delete" }, "child-1", worktree)
    await lease.release()
  })

  it("proves only the command escapes it can read", () => {
    const worktree = path.join(path.sep, "repo", ".nocowboy", "worktrees", "item")
    const scope = { root: worktree, confinement: worktree }

    // Local work, and absolute paths that resolve inside the worktree.
    expect(WorkspaceLease.commandEscapes("rm -rf .tmp-*", scope)).toEqual([])
    expect(WorkspaceLease.commandEscapes(`rm -rf ${path.join(worktree, "out")}`, scope)).toEqual([])
    expect(WorkspaceLease.commandEscapes("cd src && git add -A", scope)).toEqual([])
    expect(WorkspaceLease.commandEscapes("bun test 2>/dev/null && rm -rf x > /dev/null", scope)).toEqual([])
    // Provable escapes.
    expect(WorkspaceLease.commandEscapes("cd .. && rm -rf item-2", scope)).toEqual([".."])
    expect(WorkspaceLease.commandEscapes(`cd ${path.join(path.sep, "repo")} && rm -rf src`, scope)).toEqual([
      path.join(path.sep, "repo"),
    ])
    expect(WorkspaceLease.commandEscapes(`rm -rf ${path.join(path.sep, "repo", "src")}`, scope)).toEqual([
      path.join(path.sep, "repo", "src"),
    ])
    // `--output=/abs` and `git -C <abs>` name targets too.
    expect(WorkspaceLease.commandEscapes(`bun run build --outdir=${path.join(path.sep, "repo", "out")}`, scope)).toEqual([
      path.join(path.sep, "repo", "out"),
    ])
    expect(WorkspaceLease.commandEscapes(`git -C ${path.join(path.sep, "repo")} add -A`, scope)).toEqual([
      path.join(path.sep, "repo"),
    ])
    // A scratch file under the system temp area is not the trunk and not
    // another item's worktree, so a confined command may write it (2026-11-12:
    // reviewers were refused `/tmp/gov02-ui.log` and could not capture output).
    expect(WorkspaceLease.commandEscapes(`bun run build --outdir=${path.join(path.sep, "tmp", "x")}`, scope)).toEqual(
      [],
    )
    expect(WorkspaceLease.commandEscapes(`rm -rf x > ${path.join(path.sep, "tmp", "log")}`, scope)).toEqual([])
    expect(WorkspaceLease.commandEscapes("echo hi>/tmp/outside", scope)).toEqual([])
    expect(WorkspaceLease.commandEscapes("echo hi 2>/tmp/outside", scope)).toEqual([])
    expect(WorkspaceLease.commandEscapes("echo hi 2>/tmp/outside.log; rm -rf /repo/src", scope)).toEqual(["/repo/src"])
    expect(WorkspaceLease.commandEscapes("echo hi 2>&1", scope)).toEqual([])
    // A global/system git config is outside every worktree.
    expect(WorkspaceLease.commandEscapes("git config --global user.name x", scope)).toEqual(["git config --global"])
    expect(WorkspaceLease.commandEscapes("git config --local user.name x", scope)).toEqual([])
    // Device nodes are read-only inputs, not escapes; a device outside the
    // allowlist is still refused.
    expect(WorkspaceLease.commandEscapes("dd if=/dev/zero of=.tmp-zeros", scope)).toEqual([])
    expect(WorkspaceLease.commandEscapes("dd if=/dev/zero of=/tmp/zeros", scope)).toEqual([])
    // The temp exception is not a hole for a repository that itself lives in
    // the temp area (CI and these tests create checkouts in os.tmpdir()): there
    // the neighbours are real worktrees, so every outside path is an escape.
    // The confinement is spelled inside `/tmp` explicitly: `tmpdir()` follows
    // TMPDIR and would make this case depend on the environment.
    const inTemp = path.join(path.sep, "tmp", "confined-repo", ".nocowboy", "worktrees", "item")
    expect(
      WorkspaceLease.commandEscapes("echo hi > /tmp/outside", { root: inTemp, confinement: inTemp }),
    ).toEqual(["/tmp/outside"])
    // A regex argument is a pattern, not a path: reading `/` as an absolute
    // path refused a legitimate `rg` search inside the item worktree
    // (2026-11-12, DOC-03 worker).
    expect(WorkspaceLease.commandEscapes("rg -n '/\\*\\*(\\d+)' AGENTS.md && printf ok", scope)).toEqual([])
    // Anchors are pattern syntax too: a reviewer grepping `/^export` was read
    // as addressing a root-level path and refused (2026-11-12, PM4).
    expect(WorkspaceLease.commandEscapes("grep -rn '/^export ' src", scope)).toEqual([])
    // A glob can still address the filesystem outside the worktree.
    expect(WorkspaceLease.commandEscapes("cat /*", scope)).toEqual(["/*"])
  })

  it("resumes a subagent recorded in an item worktree without a directory", async () => {
    const root = repo()
    const lease = await WorkspaceLease.acquire({ root, sessionID: "owner" })
    try {
      const item = "item-a"
      const worktree = path.join(root, ".nocowboy", "worktrees", item)
      fs.mkdirSync(worktree, { recursive: true })
      // Same process: the live registration already names the worktree.
      WorkspaceLease.registerSubagent("ses-live", worktree)
      gate(root, "task", { subagent_type: "worker", task_id: "ses-live" }, "owner")

      // A restarted process has an empty registration map; the durable item
      // record still places the resume in its worktree.
      const sessions = path.join(root, ".nocowboy", "worktrees", ".sessions")
      fs.mkdirSync(sessions, { recursive: true })
      fs.writeFileSync(path.join(sessions, `${item}.worker.id`), "ses-recorded\n")
      gate(root, "task", { subagent_type: "worker", task_id: "ses-recorded" }, "owner")

      // An unknown resume is refused and names the directory to pass.
      const unknown = await caught(() =>
        gate(root, "task", { subagent_type: "worker", task_id: "ses-unknown" }, "owner"),
      )
      expect(unknown).toMatchObject({ code: "workspace_locked" })
      expect(unknown.message).toContain(path.join(".nocowboy", "worktrees", "<item>"))

      // A worktree that was finished and removed cannot host the resume.
      const gone = path.join(root, ".nocowboy", "worktrees", "item-gone")
      WorkspaceLease.registerSubagent("ses-gone", gone)
      const removed = await caught(() =>
        gate(root, "task", { subagent_type: "worker", task_id: "ses-gone" }, "owner"),
      )
      expect(removed).toMatchObject({ code: "workspace_locked" })
      expect(removed.message).toContain("no longer exists")
    } finally {
      await lease.release()
    }
  })

  it("stops the run before releasing the lease on force unlock", async () => {
    const root = repo()
    const lease = await WorkspaceLease.acquire({ root, sessionID: "owner" })
    expect(WorkspaceLease.heldByThisProcess(root)).toBe(true)

    let stoppedWhileHeld = false
    const result = await WorkspaceLease.forceUnlock(root, () => {
      stoppedWhileHeld = WorkspaceLease.heldByThisProcess(root)
    })
    expect(result).toMatchObject({ ok: true, stopped: "local" })
    expect(stoppedWhileHeld).toBe(true)
    expect(WorkspaceLease.heldByThisProcess(root)).toBe(false)
    expect(WorkspaceLease.peek(root).held).toBe(false)
    await lease.release()
  })

  it("force unlock stops a live foreign owner first, then releases the lock", async () => {
    const root = repo()
    const holder = launch({ mode: "hold", root, sessionID: "foreign-owner", runId: "run-live" })
    const ready = await holder.ready
    expect(ready.ok).toBe(true)

    const result = await WorkspaceLease.forceUnlock(root)
    expect(result).toMatchObject({ ok: true, stopped: "signal" })
    expect(holder.proc.exitCode !== null || holder.proc.signalCode !== null).toBe(true)
    expect(WorkspaceLease.peek(root).held).toBe(false)

    // Exactly one writer after the unlock: the next acquire succeeds.
    const lease = await WorkspaceLease.acquire({ root, sessionID: "next-owner" })
    expect(lease.owner.sessionID).toBe("next-owner")
    await lease.release()
  }, 30_000)

  it("refuses to SIGTERM a live harness owner instead of restarting its product", async () => {
    const root = repo()
    const holder = launch({ mode: "hold", root, sessionID: "harness-owner", runId: "run-live" })
    const ready = await holder.ready
    expect(ready.ok).toBe(true)

    // The owner here is a harness product: SIGTERM would be read by its CLI as a
    // graceful restart, killing the running turn and every subagent with it.
    // The unlock must refuse and leave the owner alive.
    const signalled: number[] = []
    const result = await WorkspaceLease.forceUnlock(root, undefined, {
      kill: (pid) => signalled.push(pid),
      isHarnessProduct: () => true,
    })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error("expected the unlock to refuse a live harness owner")
    expect(result.error).toContain("live harness instance")
    expect(signalled).toEqual([])
    expect(holder.proc.exitCode === null && holder.proc.signalCode === null).toBe(true)
    expect(WorkspaceLease.peek(root).held).toBe(true)

    // A non-harness owner still takes the signal: the unlock contract is intact.
    const forced = await WorkspaceLease.forceUnlock(root, undefined, {
      kill: (pid) => {
        signalled.push(pid)
        process.kill(pid, "SIGTERM")
      },
      isHarnessProduct: () => false,
    })
    expect(forced.ok).toBe(true)
    const ownerPid = holder.proc.pid
    if (ownerPid === undefined) throw new Error("holder did not start")
    expect(signalled).toEqual([ownerPid])
    await WorkspaceLease.release(root).catch(() => undefined)
  }, 30_000)

  it("stops a merge when the trunk drifted outside the roadmap paths", async () => {
    const root = repo()
    const lease = await WorkspaceLease.acquire({ root, sessionID: "owner" })

    fs.writeFileSync(path.join(root, "src", "a.ts"), "export const a = 2\n")
    const drift = WorkspaceLease.assertTrunkStable(root)
    expect(drift.ok).toBe(false)
    if (drift.ok) throw new Error("expected drift")
    expect(drift.files).toContain("src/a.ts")

    // Roadmap metadata is not drift.
    git(root, "checkout", "--", "src/a.ts")
    fs.writeFileSync(path.join(root, "docs", "roadmap.json"), '{"features":[{"id":"x"}]}\n')
    expect(WorkspaceLease.assertTrunkStable(root).ok).toBe(true)

    // A foreign commit is drift too, until the run observes its own movement.
    fs.writeFileSync(path.join(root, "src", "b.ts"), "export const b = 1\n")
    git(root, "add", "src/b.ts")
    git(root, "commit", "-qm", "foreign commit")
    const committed = WorkspaceLease.assertTrunkStable(root)
    expect(committed.ok).toBe(false)
    if (committed.ok) throw new Error("expected drift")
    expect(committed.files).toContain("src/b.ts")

    WorkspaceLease.noteTrunk(root)
    expect(WorkspaceLease.assertTrunkStable(root).ok).toBe(true)
    await lease.release()
  })

  it("admits harness runtime state and declared generated docs, never foreign code (ADR-018)", async () => {
    const root = repo()
    const lease = await WorkspaceLease.acquire({ root, sessionID: "owner" })
    const allowed = (file: string) => isAllowedTrunkPath(file, { paths: ["docs/README.md", "public"] })

    // The harness writes its runtime state during the merge itself: it is not
    // human work and must not block the merge in a project without an ignore.
    fs.mkdirSync(path.join(root, ".nocowboy", "audit"), { recursive: true })
    fs.writeFileSync(path.join(root, ".nocowboy", "audit", "batch-review.json"), "{}\n")
    fs.writeFileSync(path.join(root, ".nocowboy", "audit", "batch-review-cache.json"), "{}\n")
    expect(WorkspaceLease.assertTrunkStable(root, allowed).ok).toBe(true)
    // The default predicate still refuses it: the caller opts in explicitly.
    expect(WorkspaceLease.assertTrunkStable(root).ok).toBe(false)

    // A project-declared generated doc joins the contract.
    fs.writeFileSync(path.join(root, "docs", "README.md"), "# docs\n")
    expect(WorkspaceLease.assertTrunkStable(root, allowed).ok).toBe(true)

    // Foreign code is drift even under the project contract.
    fs.writeFileSync(path.join(root, "src", "a.ts"), "export const a = 2\n")
    const drift = WorkspaceLease.assertTrunkStable(root, allowed)
    expect(drift.ok).toBe(false)
    if (drift.ok) throw new Error("expected drift")
    expect(drift.files).toEqual(["src/a.ts"])
    await lease.release()
  })

  it("keeps the bash allowlist conservative", () => {
    for (const command of [
      "git status",
      "git log --oneline -5",
      "git diff --stat",
      "git rev-parse HEAD",
      "git worktree list",
      "ls -la",
      "rg foo src",
      "bun test test/a.test.ts",
      "bun run typecheck",
      "bun run lint",
      "cat package.json",
      "grep -n foo bar.ts",
      "echo hi > /dev/null",
      "echo hi 2>&1",
      "echo 'a > b'",
      "find . -name '*.ts' -print",
      "git remote -v",
      "git reflog show",
      "git config --global --get user.name",
    ]) {
      expect(WorkspaceLease.isReadOnlyCommand(command)).toBe(true)
    }
    for (const command of [
      "rm -rf src",
      "git commit -m x",
      "git checkout main",
      "git reset --hard",
      "git branch -D main",
      "git worktree add x",
      "git stash",
      "bun run build",
      "bun x tsc --noEmit",
      "bun pm ls",
      "bun install",
      "pnpm add left-pad",
      "node -e 'require(\"fs\").writeFileSync(\"x\",\"y\")'",
      "echo hi > src/a.ts",
      "echo hi 2>/tmp/outside",
      "echo hi>/tmp/outside",
      "find . -exec rm {} \\;",
      "find . -delete",
      "git remote add origin /x",
      "git reflog expire --all",
      "git config --global user.name x",
      "ls && rm -rf src",
      "unsafe-command --write",
    ]) {
      expect(WorkspaceLease.isReadOnlyCommand(command)).toBe(false)
    }
  })
})

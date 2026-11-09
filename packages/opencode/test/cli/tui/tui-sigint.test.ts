/**
 * Ctrl-C must not leave orphans.
 *
 * The TUI spawns detached process groups (background commands, worktree runner
 * groups, audit verifiers) so a whole group can be killed at once. A detached
 * group survives its parent by definition, so the only thing that stops it on
 * exit is the app's own shutdown. SIGINT (Ctrl-C) used to have no handler: the
 * default disposition killed the thread before the worker's `shutdown` RPC ran,
 * and every group it owned stayed alive with ppid 1.
 *
 * This test spawns the real TUI on a pty, registers a detached group owned by
 * that exact pid, sends SIGINT directly to the app, and asserts the group and
 * its registry record are gone. The harness never signals anything here: the
 * group is in its own session, so only the app's shutdown can reap it.
 */
import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { resolve } from "node:path"
import { registerChild } from "../../../src/nocowboy/child-registry"
import { processAlive } from "../../../src/nocowboy/process-tree"
import { captureTui, type PtyRender } from "./pty-harness"

const TEST_TIMEOUT = 120_000

function findProjectRoot(startDir: string): string {
  let dir = startDir
  while (dir !== "/") {
    if (existsSync(resolve(dir, "package.json"))) return dir
    dir = resolve(dir, "..")
  }
  throw new Error("Cannot find project root")
}
const PROJECT_ROOT = findProjectRoot(import.meta.dirname)

let render: PtyRender | undefined
let registryDir: string | undefined
const groups: number[] = []
const savedRegistry = process.env.NOCOWBOY_CHILD_REGISTRY_DIR

afterAll(async () => {
  for (const pgid of groups.splice(0)) {
    try {
      process.kill(-pgid, "SIGKILL")
    } catch {
      try {
        process.kill(pgid, "SIGKILL")
      } catch {
        // Already gone.
      }
    }
  }
  await render?.stop()
  if (savedRegistry === undefined) delete process.env.NOCOWBOY_CHILD_REGISTRY_DIR
  else process.env.NOCOWBOY_CHILD_REGISTRY_DIR = savedRegistry
  if (registryDir) rmSync(registryDir, { recursive: true, force: true })
})

function detachGroup(command: string): number {
  const [bin, ...args] = command.split(" ")
  const proc = Bun.spawn([bin!, ...args], { stdout: "ignore", stderr: "ignore", detached: true })
  groups.push(proc.pid)
  return proc.pid
}

async function waitUntil(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await Bun.sleep(100)
  }
  return predicate()
}

test(
  "SIGINT stops every detached group the TUI owns",
  async () => {
    registryDir = mkdtempSync(path.join(os.tmpdir(), "nocowboy-sigint-"))
    process.env.NOCOWBOY_CHILD_REGISTRY_DIR = registryDir
    render = await captureTui({
      cwd: PROJECT_ROOT,
      // No `run` wrapper: the spawned pid IS the TUI, so the registry entries
      // below are owned by exactly the process that receives SIGINT.
      command: "bun",
      args: ["--conditions=browser", resolve(PROJECT_ROOT, "src/index.ts")],
      env: {
        NOCOWBOY_NO_DAEMON: "1",
        NOCOWBOY_NO_TELEMETRY: "true",
        NOCOWBOY_CHILD_REGISTRY_DIR: registryDir,
      },
      ready: (text) => text.includes("NoCowboy") && text.length > 5_000,
      hold: true,
      timeoutMs: 90_000,
    })
    const owner = render.pid
    expect(owner).toBeGreaterThan(0)

    // One background command group and one worktree runner group, both owned by
    // the live TUI. Kinds are distinct so the test covers both spawn paths.
    const background = detachGroup("sleep 60")
    const runner = detachGroup("sleep 60")
    expect(registerChild({ pgid: background, command: "sleep 60", kind: "background", ownerPid: owner })).toBeDefined()
    expect(registerChild({ pgid: runner, command: "sleep 60", kind: "worktree", ownerPid: owner })).toBeDefined()
    expect(processAlive(background)).toBe(true)
    expect(processAlive(runner)).toBe(true)

    // Ctrl-C outside the TUI's raw key handling: a signal delivered to the app.
    process.kill(owner!, "SIGINT")

    expect(await waitUntil(() => !processAlive(owner!), 30_000)).toBe(true)
    // The app's shutdown reaped its own groups. Nothing else signals them: they
    // are in their own session, outside the pty's process group.
    expect(await waitUntil(() => !processAlive(background) && !processAlive(runner), 10_000)).toBe(true)
    expect(existsSync(path.join(registryDir!, `${background}.json`))).toBe(false)
    expect(existsSync(path.join(registryDir!, `${runner}.json`))).toBe(false)
  },
  TEST_TIMEOUT,
)
